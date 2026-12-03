import type { WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { withPgClient } from "@/db";
import { runInWorkspace } from "@/server/lib/workspace-scope";

/**
 * `step.do` with a request-scoped Postgres client active inside the step body.
 *
 * Cloudflare Workflows invoke each step callback in its own execution context —
 * steps are independently persisted and can resume in a fresh invocation, so the
 * `AsyncLocalStorage` scope opened by `withPgClient` around `run()` does NOT
 * propagate into a step. Each DB-touching step must therefore open its own
 * client. In D1 mode `withPgClient` is a no-op, so this is just a plain
 * `step.do`. The client is lazy (postgres-js only connects on first query), so
 * wrapping a step that happens not to touch the DB costs nothing.
 *
 * `T` mirrors `step.do`'s own `Rpc.Serializable<T>` bound so step results stay
 * serializable (the workflow engine persists and replays them). Pass `undefined`
 * for `config` to use the engine's default step config (matches the 2-arg
 * `step.do(name, fn)` form).
 */
export function pgStep<T extends Rpc.Serializable<T>>(
  step: WorkflowStep,
  name: string,
  config: WorkflowStepConfig | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  return config
    ? step.do(name, config, () => withPgClient(fn))
    : step.do(name, () => withPgClient(fn));
}

/**
 * The engine's `step`, with every step body running as the workspace. Step
 * bodies do not inherit the `AsyncLocalStorage` scope opened around `run()`,
 * and provider key lookups read an absent scope as the deployment's own work.
 * A workflow that spends provider money must pass this on, never the raw step.
 */
export function workspaceStep(
  step: WorkflowStep,
  organizationId: string,
): WorkflowStep {
  const scoped =
    <T>(fn: () => Promise<T>) =>
    () =>
      runInWorkspace(organizationId, fn);
  return {
    do: <T extends Rpc.Serializable<T>>(
      name: string,
      second: WorkflowStepConfig | (() => Promise<T>),
      third?: () => Promise<T>,
    ) =>
      typeof second === "function"
        ? step.do(name, scoped(second))
        : step.do(name, second, scoped(third!)),
    sleep: (name, duration) => step.sleep(name, duration),
    sleepUntil: (name, timestamp) => step.sleepUntil(name, timestamp),
    waitForEvent: (name, options) => step.waitForEvent(name, options),
  };
}
