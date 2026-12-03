import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ContentService } from "@/server/features/content/services/ContentService";
import { draftBrandVoiceGuide } from "@/server/features/content/services/brandVoice";
import { writeEditorialDraft } from "@/server/features/content/services/writeEditorialDraft";
import { ContextDraftService } from "@/server/features/project-context/services/ContextDraftService";
import { setWorkspaceMode } from "./credentials";

const { testDb, site } = await vi.hoisted(async () => {
  const { createAiVisibilityTestDb } =
    await import("../ai-visibility/aiVisibilityTestDb");
  return {
    testDb: await createAiVisibilityTestDb(),
    site: {
      pages: ["one", "two"].map((title) => ({
        url: `https://example.com/blog/${title}`,
        title,
        text: "We write about search.",
      })),
      blocked: false,
    },
  };
});
vi.mock("cloudflare:workers", () => ({
  env: { DATABASE_PROVIDER: "d1", AUTH_MODE: "password" },
  DurableObject: vi.fn(),
  WorkflowEntrypoint: vi.fn(),
  WorkerEntrypoint: vi.fn(),
}));
vi.mock("@/db", () => ({ db: testDb.db }));
vi.mock("@/db/runBatch", () => ({ runBatch: testDb.runBatch }));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: vi.fn(),
}));
vi.mock("@/server/lib/llmCost", () => ({ llmCostUsd: () => 0.16 }));
vi.mock("@/server/lib/openrouter", () => ({
  buildChatAgentModel: vi.fn(),
  requireOpenRouterAccess: async () => ({ apiKey: "deployment-key" }),
}));
vi.mock("@/server/lib/scrape", () => ({
  readSite: async () => site,
  readPages: async () => site,
  discoverSiteUrls: async () => ({ urls: site.pages.map((page) => page.url) }),
}));
vi.mock("@/server/features/audit/repositories/AuditRepository", () => ({
  AuditRepository: { getLatestAuditForProject: async () => null },
}));
vi.mock("@/server/features/keywords/services/research/serp", () => ({
  getStoredSerp: async () => null,
  getSerpAnalysis: vi.fn(),
}));

const scope = {
  projectId: "project",
  organizationId: "organization",
  userId: "user",
  userEmail: "user@example.com",
};

async function spentUsd() {
  const { rows } = await testDb.client.execute(
    "SELECT trial_spent_usd AS spent FROM workspace_settings",
  );
  return Number(rows[0]?.spent);
}

async function seedOpportunity() {
  await ContentService.connectSimulatedShop(scope);
  await testDb.client.execute(`INSERT INTO content_opportunities
    (id, project_id, organization_id, dedupe_key, query, impressions, clicks, ctr, position, window_start, window_end, recommended_action, reason, data_source)
    VALUES ('opportunity', 'project', 'organization', 'toys', 'ride on toys', 20, 1, 0.05, 11, '2026-11-01', '2026-11-23', 'new_article', 'A buyer question', 'simulated')`);
}

const drafts = {
  "context draft": {
    prepare: async () => {},
    write: () =>
      ContextDraftService.draft(scope, { fields: ["business_overview"] }),
  },
  "brand voice guide": {
    prepare: async () => {},
    write: () => draftBrandVoiceGuide(scope),
  },
  "brief draft": {
    prepare: seedOpportunity,
    write: () =>
      ContentService.createBriefAndDraft(scope, "opportunity", "llm"),
  },
  "editorial draft": {
    prepare: async () => {
      await seedOpportunity();
      await ContentService.createBriefAndDraft(scope, "opportunity");
    },
    write: async () => {
      const { rows } = await testDb.client.execute(
        "SELECT id, revision FROM content_assets",
      );
      return writeEditorialDraft(
        scope,
        {
          assetId: z.string().parse(rows[0]?.id),
          expectedRevision: Number(rows[0]?.revision),
          query: "ride on toys",
          bodyHtml: "<p>Draft</p>",
          searchWeb: false,
        },
        { domain: "example.com", locationCode: 2840, languageCode: "en" },
      );
    },
  },
};

beforeEach(async () => {
  await testDb.seedProject();
  vi.mocked(generateText).mockResolvedValue({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the structured output is read
    output: {
      business_overview: "Search software.",
      guide: "Plain and direct.",
      title: "Ride on toys",
      bodyHtml: "<p>Copy</p>",
      metaTitle: "Ride on toys",
      metaDescription: "Copy",
    },
  } as unknown as Awaited<ReturnType<typeof generateText>>);
});

describe("model drafts on the deployment key", () => {
  it.each(Object.entries(drafts))(
    "charges a trial for the %s and stops when the next one will not fit",
    async (_name, { prepare, write }) => {
      await prepare();
      await setWorkspaceMode("organization", "trial");
      await testDb.client.execute(
        "UPDATE workspace_settings SET trial_spent_usd = 1.7",
      );

      await write();
      expect(await spentUsd()).toBeCloseTo(1.86);

      await expect(write()).rejects.toMatchObject({ code: "TRIAL_ENDED" });
      expect(generateText).toHaveBeenCalledTimes(1);
    },
  );
});
