import {
  assertTrialBudget,
  recordTrialSpend,
  reserveTrialSpend,
} from "./trial";
import type { CustomerContext } from "@/server/lib/customer-context";
import { AppError } from "@/server/lib/errors";
import { llmCostUsd } from "@/server/lib/llmCost";

export type ResearchSpend = {
  provider: "openrouter" | "dataforseo" | "tinyfish";
  operation: string;
  costUsd: number;
};

/** Runs paid research once a trial workspace is known to have budget left. */
export async function withResearchAdmission<T>(
  customer: CustomerContext,
  work: () => Promise<T>,
): Promise<T> {
  await assertTrialBudget(customer.organizationId);
  return work();
}

/** Adds the research's cost to a trial workspace's spend, after it finished. */
export async function recordResearchSpend(
  customer: CustomerContext,
  spend: ResearchSpend[],
) {
  const costUsd = spend.reduce((sum, item) => sum + item.costUsd, 0);
  try {
    await recordTrialSpend(customer.organizationId, costUsd);
  } catch (error) {
    // A metering failure must not discard completed research.
    console.error("Research spend not recorded", {
      organizationId: customer.organizationId,
      spend,
      error,
    });
  }
}

// Model errors that come after the model answered, or may have: the tokens were
// most likely billed though no result came back.
const BILLED_MODEL_ERRORS = new Set([
  "AI_NoObjectGeneratedError",
  "AbortError",
  "TimeoutError",
]);

export function modelMayHaveBilled(error: unknown) {
  return error instanceof Error && BILLED_MODEL_ERRORS.has(error.name);
}

export function isTrialRefusal(error: unknown) {
  return error instanceof AppError && error.code === "TRIAL_ENDED";
}

/**
 * One model call that a trial workspace pays for: the estimate is held before
 * the call and replaced by the reported cost after it.
 */
export async function meterModelCall<
  T extends Parameters<typeof llmCostUsd>[0],
>(
  organizationId: string,
  estimatedUsd: number,
  call: () => Promise<T>,
): Promise<{ result: T; costUsd: number }> {
  const settle = await reserveTrialSpend(organizationId, estimatedUsd);
  let result: T;
  try {
    result = await call();
  } catch (error) {
    await settle(modelMayHaveBilled(error) ? estimatedUsd : 0);
    throw error;
  }
  const costUsd = llmCostUsd(result);
  await settle(costUsd);
  return { result, costUsd };
}
