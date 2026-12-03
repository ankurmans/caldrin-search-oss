import { beforeEach, describe, expect, it, vi } from "vitest";
import { meterDataforseoCall } from "@/server/lib/dataforseo/client";
import { AppError } from "@/server/lib/errors";
import { getWorkspaceMode, setWorkspaceMode } from "./credentials";

const { testDb } = await vi.hoisted(async () => {
  const { createAiVisibilityTestDb } =
    await import("../ai-visibility/aiVisibilityTestDb");
  return { testDb: await createAiVisibilityTestDb() };
});
vi.mock("cloudflare:workers", () => ({
  env: { DATABASE_PROVIDER: "d1", AUTH_MODE: "password" },
}));
vi.mock("@/db", () => ({ db: testDb.db }));

const customer = {
  organizationId: "organization",
  userId: "user",
  userEmail: "user@example.com",
  projectId: "project",
};

const billed = {
  data: "rows",
  billing: { path: ["serp"], costUsd: 0.05, resultCount: 1 },
};

async function spentUsd() {
  const { rows } = await testDb.client.execute(
    "SELECT trial_spent_usd AS spent FROM workspace_settings",
  );
  return Number(rows[0]?.spent);
}

async function startTrial(spent: number) {
  await setWorkspaceMode("organization", "trial");
  await testDb.client.execute(
    `UPDATE workspace_settings SET trial_spent_usd = ${spent}`,
  );
}

beforeEach(async () => {
  await testDb.seedProject();
});

describe("trial budget", () => {
  it("admits concurrent calls only up to what is left", async () => {
    await startTrial(1.9);
    // Every call is still waiting on the provider while the others are admitted.
    const provider = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return billed;
    });

    await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        meterDataforseoCall(customer, provider, 0.05),
      ),
    );

    expect(provider).toHaveBeenCalledTimes(2);
    expect(await spentUsd()).toBeCloseTo(2);
    expect(await getWorkspaceMode("organization")).toBe("byok");
  });

  it("gives the estimate back when a call fails unbilled", async () => {
    await startTrial(1);

    await expect(
      meterDataforseoCall(
        customer,
        async () => {
          throw new AppError("VALIDATION_ERROR", "Bad request");
        },
        0.4,
      ),
    ).rejects.toThrow("Bad request");

    expect(await spentUsd()).toBeCloseTo(1);
  });

  it("keeps the estimate when a call may have been billed", async () => {
    await startTrial(1);

    await expect(
      meterDataforseoCall(
        customer,
        async () => {
          throw new AppError("UPSTREAM_UNAVAILABLE", "Timed out");
        },
        0.4,
      ),
    ).rejects.toThrow("Timed out");

    expect(await spentUsd()).toBeCloseTo(1.4);
  });
});
