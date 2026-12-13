/**
 * Console → orchestrator allocation contract (pure, unit-testable).
 *
 * The console may hand a board row to the software factory or inspect the next
 * autonomous pick. Every action is a fixed argv for `scripts/orchestrator.js`;
 * the only operator input is a validated feature id. No free text, no shell.
 */

export const ORCHESTRATOR_ACTIONS = [
  "orchestrator-take",
  "orchestrator-approve",
  "orchestrator-requeue",
  "orchestrator-preview",
  "orchestrator-run",
  "orchestrator-retry",
] as const;

/** Bounded steps for one console-triggered runner invocation. */
export const ORCHESTRATOR_RUN_STEPS = 10;

export type OrchestratorAction = (typeof ORCHESTRATOR_ACTIONS)[number];

/** Board ids are F-<digits> (the CLI's own `featureId` contract). */
const FEATURE_ID = /^F-\d+$/;

export function isOrchestratorAction(value: unknown): value is OrchestratorAction {
  return typeof value === "string" && (ORCHESTRATOR_ACTIONS as readonly string[]).includes(value);
}

/** Uppercase + validate an operator-supplied feature id; null when invalid. */
export function normalizeFeatureId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim().toUpperCase();
  return FEATURE_ID.test(id) ? id : null;
}

/**
 * The argv tail for `node scripts/orchestrator.js …`. `preview` maps to the
 * read-only `plan --json` command and ignores any feature id.
 */
export function buildOrchestratorArgv(action: OrchestratorAction, feature: string | null): string[] {
  if (action === "orchestrator-preview") return ["plan", "--json"];
  if (action === "orchestrator-run") return ["run", "--max-steps", String(ORCHESTRATOR_RUN_STEPS), "--json"];
  if (!feature) throw new Error(`${action} requires a feature id`);
  switch (action) {
    case "orchestrator-take":
    case "orchestrator-retry":
      /* `take` replaces a failed design job via `createJob`, so it is the
       * supported reset for a failed design run (F-178). */
      return ["take", "--feature", feature, "--json"];
    case "orchestrator-approve":
      return ["approve", "--feature", feature, "--kind", "plan", "--json"];
    case "orchestrator-requeue":
      return ["requeue", "--feature", feature, "--json"];
  }
}

/** Parse the CLI's `--json` payload without trusting its shape. */
export function parseOrchestratorOutput(stdout: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(stdout);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { result: parsed };
  } catch {
    return { raw: stdout.trim() };
  }
}

/** Bounded so a wedged CLI can never hold the request open. */
export const ORCHESTRATOR_TIMEOUT_MS = 60_000;
