import { AsyncResource } from "node:async_hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowStep } from "cloudflare:workers";
import { currentWorkspaceId } from "@/server/lib/workspace-scope";
import { AiVisibilityWorkflow } from "./AiVisibilityWorkflow";
import { LocalRankWorkflow } from "./LocalRankWorkflow";
import { RankCheckWorkflow } from "./RankCheckWorkflow";
import { SiteAuditWorkflow } from "./SiteAuditWorkflow";

const mocks = vi.hoisted(() => ({
  scopes: [] as Array<string | null>,
  savedKey: null as string | null,
  failPoint: vi.fn(),
  failRunIfActive: vi.fn(),
  fetch: vi.fn<typeof fetch>(),
}));

// Records whose workspace a step body runs for.
const seen = vi.hoisted(() => async () => {
  const { currentWorkspaceId: current } =
    await import("@/server/lib/workspace-scope");
  mocks.scopes.push(current());
});

// The shared setup stubs this resolver; here the real one is under test.
vi.unmock("@/server/lib/workspace-provider-key");
vi.mock("cloudflare:workers", () => ({
  env: { DATAFORSEO_API_KEY: "deployment-key", AUTH_MODE: "password" },
  WorkflowEntrypoint: vi.fn(),
  DurableObject: vi.fn(),
  WorkerEntrypoint: vi.fn(),
}));
vi.mock("cloudflare:workflows", () => ({
  NonRetryableError: class extends Error {},
}));
vi.mock("@/db", () => ({ db: {}, withPgClient: (fn: () => unknown) => fn() }));
// A workspace on its own keys, with none saved unless a test sets one.
vi.mock("@/server/features/workspace/credentials", () => ({
  getWorkspaceMode: async () => "byok",
  getCredential: async () =>
    mocks.savedKey ? { apiKey: mocks.savedKey } : null,
  setWorkspaceMode: vi.fn(),
}));
vi.mock("@/server/lib/posthog", () => ({
  captureServerEvent: vi.fn(),
  captureServerError: vi.fn(),
}));
vi.mock("@/server/features/local-seo/repositories/LocalSeoRepository", () => {
  const scan = { id: "scan", keywordId: "kw", status: "running" };
  return {
    LocalSeoRepository: {
      getCheck: async () => ({ status: "queued", trackerId: "tracker" }),
      getTracker: async () => ({
        spacingKm: 1,
        latitude: 1,
        languageCode: "en",
      }),
      getKeywords: async () => [{ id: "kw", keyword: "plumber" }],
      getScansForCheck: async () => [scan],
      getPoints: async () => [
        { id: "point", scanId: "scan", latitude: 1, longitude: 1 },
      ],
      updateScan: vi.fn(),
      updateCheck: vi.fn(),
      failPoint: mocks.failPoint,
      failPendingPoints: vi.fn(),
    },
  };
});
vi.mock(
  "@/server/features/rank-tracking/repositories/RankTrackingRepository",
  () => ({
    RankTrackingRepository: {
      getConfigById: async () => ({ isActive: true }),
      updateRun: async () => true,
      getSnapshotsForRun: async () => [],
      getRunById: async () => ({ status: "running", keywordsTotal: 1 }),
      updateConfig: vi.fn(),
      getKeywordsForConfig: async () => [{ id: "kw", keyword: "plumber" }],
    },
  }),
);
vi.mock("@/server/features/rank-tracking/services/rankCheckRunGuards", () => ({
  failRunIfActive: mocks.failRunIfActive,
}));
vi.mock("@/server/features/audit/repositories/AuditRepository", () => ({
  AuditRepository: {
    getAuditForWorkflow: async () => {
      await seen();
      return { projectId: "project" };
    },
  },
}));
vi.mock("@/server/features/audit/services/CrawlerCredentialService", () => ({
  CrawlerCredentialService: { openCrawlerAccess: async () => null },
}));
vi.mock("@/server/workflows/siteAuditStart", () => ({
  resolveAuditStart: async () => {
    await seen();
    return { config: {} };
  },
}));
vi.mock("@/server/workflows/siteAuditWorkflowPhases", () => ({
  runAuditPhases: async (step: WorkflowStep) => {
    await step.do("lighthouse", async () => {
      await seen();
      return true;
    });
  },
}));
vi.mock("@/server/features/ai-visibility/services/aiResearchKeywords", () => ({
  runAiResearchSetup: async () => {
    await seen();
    return { review: null };
  },
}));
// The engine calls step bodies back from its own execution context, so nothing
// run() put in AsyncLocalStorage is there (checked on local workerd).
const engine = new AsyncResource("workflow-engine");
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the members these workflows call
const step = {
  do: (_name: string, ...rest: unknown[]) => {
    const body = rest.find((arg) => typeof arg === "function");
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the one function argument is the step body
    return engine.runInAsyncScope(body as () => Promise<unknown>);
  },
  sleep: async () => {},
  sleepUntil: async () => {},
} as unknown as WorkflowStep;

const customer = {
  organizationId: "byok-org",
  userId: "user",
  userEmail: "user@example.com",
  projectId: "project",
};

function run(
  Workflow: new (ctx: ExecutionContext, env: Env) => unknown,
  payload: unknown,
) {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the workflows read neither argument here
  const workflow = new Workflow({} as ExecutionContext, {} as Env) as {
    run(event: unknown, step: WorkflowStep): Promise<unknown>;
  };
  return workflow.run(
    { payload, instanceId: "instance", timestamp: new Date() },
    step,
  );
}

beforeEach(() => {
  mocks.scopes.length = 0;
  mocks.savedKey = null;
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.fetch.mockResolvedValue(Response.json({}));
});

describe("provider keys inside workflow steps", () => {
  it("never searches a BYOK workspace's local grid on the deployment key", async () => {
    await run(LocalRankWorkflow, { checkId: "check", customer });

    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.failPoint).toHaveBeenCalledWith(
      "point",
      "Add your DataForSEO key in Settings to run research.",
    );
    expect(currentWorkspaceId()).toBeNull();
  });

  it("searches the local grid on the key the workspace saved", async () => {
    mocks.savedKey = "workspace-key";

    await run(LocalRankWorkflow, { checkId: "check", customer });

    const headers = new Headers(mocks.fetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get("Authorization")).toBe("Basic workspace-key");
    expect(currentWorkspaceId()).toBeNull();
  });

  it("refuses a BYOK rank check with no key, saying why", async () => {
    await expect(
      run(RankCheckWorkflow, {
        runId: "run",
        configId: "config",
        projectId: "project",
        billingCustomer: customer,
        devices: "desktop",
        serpDepth: 10,
        trigger: "manual",
      }),
    ).rejects.toThrow("Add your DataForSEO key in Settings");

    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.failRunIfActive).toHaveBeenCalledWith(
      "run",
      expect.stringContaining("Add your DataForSEO key in Settings"),
    );
  });

  it.each([
    [
      "site audit",
      SiteAuditWorkflow,
      {
        auditId: "audit",
        projectId: "project",
        billingCustomer: customer,
        config: {},
      },
    ],
    [
      "AI research setup",
      AiVisibilityWorkflow,
      { setupProjectId: "project", customer },
    ],
  ])(
    "runs every %s step as its workspace",
    async (_name, Workflow, payload) => {
      await run(Workflow, payload);

      expect(mocks.scopes.length).toBeGreaterThan(0);
      expect(new Set(mocks.scopes)).toEqual(new Set(["byok-org"]));
    },
  );
});
