/* Preview-run view-model (F-138).
 *
 * `orchestrator-preview` maps to `node scripts/orchestrator.js plan --json`,
 * which prints `{ enabled, rows: [{ feature, priority, phases }] }`. The shape
 * is parsed defensively because the CLI is a separate process; an unparsable
 * payload degrades to `{ raw }` and is rendered as plain text.
 */

export interface PreviewRow {
  feature: string;
  priority: string | null;
}

export interface PreviewSummary {
  enabled: boolean | null;
  rows: PreviewRow[];
  raw: string | null;
}

export interface PreviewState {
  loading: boolean;
  summary: PreviewSummary | null;
  error: string | null;
}

export const EMPTY_PREVIEW_STATE: PreviewState = { loading: false, summary: null, error: null };

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function summarizePreview(result: Record<string, unknown>): PreviewSummary {
  const rows: PreviewRow[] = [];
  const rawRows = Array.isArray(result.rows) ? result.rows : [];
  for (const entry of rawRows) {
    const row = asRecord(entry);
    if (!row) continue;
    const feature = asText(row.feature) ?? asText(row.id);
    if (!feature) continue;
    rows.push({ feature, priority: asText(row.priority) });
  }
  return {
    enabled: typeof result.enabled === "boolean" ? result.enabled : null,
    rows,
    raw: asText(result.raw),
  };
}
