import { NonRetryableError } from "cloudflare:workflows";
import { assertTrialBudget } from "@/server/features/workspace/trial";
import { AppError } from "@/server/lib/errors";
import { getDataforseoFetch } from "@/server/lib/provider-access";

/**
 * What must hold before a rank check posts anything. Refusals are not retried:
 * a retry would only repeat them.
 */
export async function assertRankCheckAdmitted(
  organizationId: string,
  estimatedUsd: number,
) {
  // A workspace on its own keys with none saved stops here, saying why. Left
  // to the paid post, the run would only report keywords as not checked.
  try {
    await getDataforseoFetch();
  } catch (error) {
    if (error instanceof AppError) throw new NonRetryableError(error.message);
    throw error;
  }

  // A trial workspace needs budget for the full check before it starts. The
  // estimate is the worst case, so it covers every read.
  try {
    await assertTrialBudget(organizationId, estimatedUsd);
  } catch (error) {
    // The code alone, so the run's saved error shows the trial card.
    if (error instanceof AppError && error.code === "TRIAL_ENDED")
      throw new NonRetryableError("TRIAL_ENDED");
    throw error;
  }
}
