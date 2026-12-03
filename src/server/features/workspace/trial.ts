import { usesAiWallet } from "@/server/lib/ai-wallet-scope";
import { env } from "cloudflare:workers";
import { and, eq, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { workspaceSettings } from "@/db/schema";
import { AppError } from "@/server/lib/errors";
import { getEnvValueSync } from "@/server/lib/runtime-env";
import { getWorkspaceMode, setWorkspaceMode } from "./credentials";

// A new signup runs on the deployment's keys until it has spent this much, then
// it must bring its own keys or upgrade. Override with TRIAL_BUDGET_USD.
const DEFAULT_TRIAL_BUDGET_USD = 2;

// A trial this close to its budget is over: nothing useful fits in the rest.
const TRIAL_END_MARGIN_USD = 0.05;

// Postgres stores the spend as a four-byte float, so sums that should land
// exactly on the budget can come out a hair over it.
const ROUNDING_USD = 0.0001;

function trialBudgetUsd(): number {
  const value = Number(getEnvValueSync(env, "TRIAL_BUDGET_USD")?.trim());
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TRIAL_BUDGET_USD;
}

async function readSpentUsd(organizationId: string): Promise<number> {
  const [row] = await db
    .select({ spent: workspaceSettings.trialSpentUsd })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, organizationId))
    .limit(1);
  return row?.spent ?? 0;
}

type TrialState =
  | { phase: "none" }
  | { phase: "active"; spentUsd: number; budgetUsd: number }
  | { phase: "ended"; spentUsd: number; budgetUsd: number };

export async function getTrialState(
  organizationId: string,
): Promise<TrialState> {
  const mode = await getWorkspaceMode(organizationId);
  if (mode === "cloud") return { phase: "none" };
  const spentUsd = await readSpentUsd(organizationId);
  const budgetUsd = trialBudgetUsd();
  if (mode === "trial") return { phase: "active", spentUsd, budgetUsd };
  return spentUsd > 0
    ? { phase: "ended", spentUsd, budgetUsd }
    : { phase: "none" };
}

/**
 * Call before spending the deployment's keys for a workspace. A workspace that
 * is not on trial passes: its mode already decides whose keys it uses. A trial
 * that cannot cover the estimate is refused; the trial stays open for smaller
 * work unless the budget is spent.
 */
export async function assertTrialBudget(
  organizationId: string,
  estimatedUsd = 0,
): Promise<void> {
  if (
    usesAiWallet(organizationId) ||
    (await getWorkspaceMode(organizationId)) !== "trial"
  )
    return;
  const spentUsd = await readSpentUsd(organizationId);
  if (spentUsd + estimatedUsd > trialBudgetUsd()) throw trialRefusal();
}

function trialRefusal() {
  return new AppError(
    "TRIAL_ENDED",
    "This is more than your free test run covers.",
  );
}

async function endTrialIfSpent(organizationId: string, spentUsd: number) {
  if (spentUsd >= trialBudgetUsd() - TRIAL_END_MARGIN_USD) {
    await setWorkspaceMode(organizationId, "byok");
  }
}

const settleNothing = async () => {};

/**
 * Call before spending the deployment's keys. Holds the estimate against a
 * trial's budget in one statement, so calls running at once cannot all pass on
 * the same balance. Call the returned function once with what was really spent:
 * 0 when nothing was billed, the estimate when that is unknown. A workspace
 * that is not on trial holds nothing.
 */
export async function reserveTrialSpend(
  organizationId: string,
  estimatedUsd: number,
): Promise<(actualUsd: number) => Promise<void>> {
  if (
    usesAiWallet(organizationId) ||
    (await getWorkspaceMode(organizationId)) !== "trial"
  )
    return settleNothing;
  const spent = workspaceSettings.trialSpentUsd;
  const [held] = await db
    .update(workspaceSettings)
    .set({ trialSpentUsd: sql`${spent} + ${estimatedUsd}` })
    .where(
      and(
        eq(workspaceSettings.organizationId, organizationId),
        eq(workspaceSettings.mode, "trial"),
        lte(sql`${spent} + ${estimatedUsd}`, trialBudgetUsd() + ROUNDING_USD),
      ),
    )
    .returning({ spent });
  if (!held) {
    // The cached mode can be stale: the workspace may have just upgraded.
    const mode = await getWorkspaceMode(organizationId, { fresh: true });
    if (mode === "cloud") return settleNothing;
    throw trialRefusal();
  }
  return async (actualUsd) => {
    const [row] = await db
      .update(workspaceSettings)
      .set({ trialSpentUsd: sql`${spent} + ${actualUsd - estimatedUsd}` })
      .where(eq(workspaceSettings.organizationId, organizationId))
      .returning({ spent, mode: workspaceSettings.mode });
    if (actualUsd > 0 && row?.mode === "trial")
      await endTrialIfSpent(organizationId, row.spent);
  };
}

/** Adds what a trial workspace actually spent; ends the trial when it is used up. */
export async function recordTrialSpend(
  organizationId: string,
  usd: number,
): Promise<void> {
  if (usd <= 0) return;
  if (
    usesAiWallet(organizationId) ||
    (await getWorkspaceMode(organizationId)) !== "trial"
  )
    return;
  const [row] = await db
    .update(workspaceSettings)
    .set({ trialSpentUsd: sql`${workspaceSettings.trialSpentUsd} + ${usd}` })
    .where(
      and(
        eq(workspaceSettings.organizationId, organizationId),
        eq(workspaceSettings.mode, "trial"),
      ),
    )
    .returning({ spent: workspaceSettings.trialSpentUsd });
  if (row) await endTrialIfSpent(organizationId, row.spent);
}
