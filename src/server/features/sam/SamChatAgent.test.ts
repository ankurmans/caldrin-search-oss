import { createCompactFunction } from "agents/sessions";
import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setWorkspaceMode } from "@/server/features/workspace/credentials";
import { SamChatAgent } from "./SamChatAgent";

const { testDb } = await vi.hoisted(async () => {
  const { createAiVisibilityTestDb } =
    await import("../ai-visibility/aiVisibilityTestDb");
  return { testDb: await createAiVisibilityTestDb() };
});
vi.mock("cloudflare:workers", () => ({
  env: { DATABASE_PROVIDER: "d1", AUTH_MODE: "password" },
  DurableObject: vi.fn(),
  WorkerEntrypoint: vi.fn(),
  WorkflowEntrypoint: vi.fn(),
}));
vi.mock("@/db", () => ({
  db: testDb.db,
  withPgClient: (fn: () => unknown) => fn(),
}));
// Only the compaction path is under test, so the Durable Object host is a stub.
vi.mock("@cloudflare/think", () => ({
  Think: class {
    name = "session";
    env = {};
    ctx = { waitUntil: () => {} };
  },
}));
vi.mock("agents/chat", () => ({ clearChatTerminal: vi.fn() }));
vi.mock("agents/sessions", () => ({ createCompactFunction: vi.fn() }));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: vi.fn(),
}));
vi.mock("@/server/lib/openrouter", () => ({ buildWorkspaceSamModel: vi.fn() }));
vi.mock("@/server/lib/llmCost", () => ({ llmCostUsd: () => 0 }));
vi.mock("@/server/features/sam/samSkills", () => ({
  buildSamSkillSource: vi.fn(),
}));

/** Runs the summarizer SAM hands the session's compaction. */
function compact() {
  const session = {
    withContext: () => session,
    onCompaction: () => session,
    compactAfter: () => session,
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the stub host takes nothing
  const agent = new SamChatAgent(...([] as unknown as [never, never]));
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the builder chain is used
  agent.configureSession(session as unknown as never);
  const options = vi.mocked(createCompactFunction).mock.calls[0]?.[0];
  if (!options) throw new Error("compaction was not configured");
  return options.summarize("the whole transcript");
}

beforeEach(async () => {
  await testDb.seedProject();
  await testDb.client.executeMultiple(`
    INSERT OR IGNORE INTO user (id, name, email) VALUES ('user', 'User', 'user@example.com');
    INSERT INTO member (id, organization_id, user_id, role, created_at)
      VALUES ('member', 'organization', 'user', 'owner', 0);
    INSERT INTO sam_sessions (id, project_id, user_id) VALUES ('session', 'project', 'user');
  `);
  await setWorkspaceMode("organization", "byok");
  vi.mocked(generateText).mockResolvedValue(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the text is read
    { text: "Summary." } as Awaited<ReturnType<typeof generateText>>,
  );
});

describe("SAM history compaction", () => {
  it.each([
    ["a free test run", () => setWorkspaceMode("organization", "trial")],
    ["a removed member", () => testDb.client.execute("DELETE FROM member")],
  ])("calls no model for %s", async (_name, arrange) => {
    await arrange();

    // An empty summary leaves the history as it is.
    await expect(compact()).resolves.toBe("");
    expect(generateText).not.toHaveBeenCalled();
  });

  it("summarizes for a member, with the reply capped", async () => {
    await expect(compact()).resolves.toBe("Summary.");
    expect(vi.mocked(generateText).mock.calls[0]?.[0]).toMatchObject({
      maxOutputTokens: 16_000,
    });
  });
});
