/* Pure view logic for the superadmin Development backlog triage board.
 *
 * Kept framework-free so the search/filter/sort/recently-opened behavior can be
 * unit-tested headlessly (the UI in components/superadmin/DevelopmentPanel.tsx
 * is a thin render over these functions). No DB, no React.
 */

export type BacklogRowKind = "open" | "queued" | "inprogress" | "frozen" | "archive";

export interface TriageRow {
  id: string;
  epic: string;
  task: string;
  priority: string;
  evidence: string;
  handoff: string;
  closed: string;
  condition: string;
  kind: BacklogRowKind;
}

export interface BoardEpic {
  key: string;
  label: string;
  goal: string;
}

export interface BoardLike {
  epics: BoardEpic[];
  inprogress: { id: string; epic: string; task: string; handoff: string }[];
  queued: { id: string; priority: string; epic: string; task: string; evidence: string }[];
  open: { id: string; priority: string; epic: string; task: string; evidence: string }[];
  frozen: { id: string; epic: string; task: string; condition: string }[];
  archive: { id: string; epic: string; task: string; closed: string }[];
}

export type SortKey = "priority" | "recent" | "id" | "epic";

export interface TriageOptions {
  query: string;
  epic: string;
  priority: string;
  status: BacklogRowKind | "";
  continuationOnly: boolean;
  sort: SortKey;
}

export const EMPTY_OPTIONS: TriageOptions = {
  query: "",
  epic: "",
  priority: "",
  status: "",
  continuationOnly: false,
  sort: "priority",
};

export const RECENT_STORAGE_KEY = "libraryos.backlog.recent";
export const RECENT_MAX = 8;

const PRIORITY_RANK: Record<string, number> = { P1: 1, P2: 2, P3: 3, P4: 4 };
const KIND_RANK: Record<BacklogRowKind, number> = {
  inprogress: 0,
  queued: 1,
  open: 2,
  frozen: 3,
  archive: 4,
};

function priorityRank(p: string): number {
  return PRIORITY_RANK[p] ?? 5;
}

/* Merge every board section into one row list, carrying the section as `kind`. */
export function flattenBoard(board: BoardLike): TriageRow[] {
  const base = (kind: BacklogRowKind) =>
    (row: Partial<TriageRow>): TriageRow => ({
      id: row.id ?? "",
      epic: row.epic ?? "?",
      task: row.task ?? "",
      priority: row.priority ?? "?",
      evidence: row.evidence ?? "",
      handoff: row.handoff ?? "",
      closed: row.closed ?? "",
      condition: row.condition ?? "",
      kind,
    });
  return [
    ...board.inprogress.map(base("inprogress")),
    ...board.queued.map(base("queued")),
    ...board.open.map(base("open")),
    ...board.frozen.map(base("frozen")),
    ...board.archive.map(base("archive")),
  ];
}

export function epicLabel(epicKey: string, epics: BoardEpic[]): string {
  if (!epicKey || epicKey === "?") return "";
  return epics.find((e) => e.key === epicKey)?.label ?? epicKey;
}

/* Rows sharing the same epic as `row`, excluding the row itself. Drives the
 * "related items" panel so a triager can see what else lives in this area. */
export function relatedByEpic(row: TriageRow, rows: TriageRow[]): TriageRow[] {
  if (!row.epic || row.epic === "?") return [];
  return rows.filter((r) => r.id !== row.id && r.epic === row.epic);
}

function matchesQuery(row: TriageRow, query: string, epics: BoardEpic[]): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    row.id,
    row.task,
    row.evidence,
    row.closed,
    row.condition,
    row.epic,
    epicLabel(row.epic, epics),
  ]
    .join(" ")
    .toLowerCase();
  return q.split(/\s+/).every((term) => haystack.includes(term));
}

/* Apply every active filter, then order. Pure — given the same inputs it is
 * deterministic, which is what the progression test pins. */
export function triageRows(
  rows: TriageRow[],
  options: TriageOptions,
  epics: BoardEpic[],
  recents: string[] = []
): TriageRow[] {
  const filtered = rows.filter((row) => {
    if (options.epic && row.epic !== options.epic) return false;
    if (options.priority && row.priority !== options.priority) return false;
    if (options.status && row.kind !== options.status) return false;
    if (options.continuationOnly && row.kind !== "inprogress" && row.kind !== "queued") return false;
    return matchesQuery(row, options.query, epics);
  });

  const recentIndex = new Map(recents.map((id, i) => [id, i]));
  const byPriority = (a: TriageRow, b: TriageRow) =>
    priorityRank(a.priority) - priorityRank(b.priority) ||
    KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
    a.id.localeCompare(b.id, undefined, { numeric: true });
  const byId = (a: TriageRow, b: TriageRow) => a.id.localeCompare(b.id, undefined, { numeric: true });
  const byEpic = (a: TriageRow, b: TriageRow) =>
    a.epic.localeCompare(b.epic) || byPriority(a, b) || byId(a, b);
  const byRecent = (a: TriageRow, b: TriageRow) => {
    const ai = recentIndex.has(a.id) ? recentIndex.get(a.id)! : Infinity;
    const bi = recentIndex.has(b.id) ? recentIndex.get(b.id)! : Infinity;
    if (ai !== bi) return ai - bi;
    return byPriority(a, b);
  };

  const comparators: Record<SortKey, (a: TriageRow, b: TriageRow) => number> = {
    priority: byPriority,
    id: byId,
    epic: byEpic,
    recent: byRecent,
  };
  return [...filtered].sort(comparators[options.sort] ?? byPriority);
}

/* ---- recently opened (per-browser, localStorage) -------------------------- */

export function parseRecent(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string").slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

/* Move `id` to the front, de-duplicated and capped. Returns a new array. */
export function pushRecent(list: string[], id: string, max = RECENT_MAX): string[] {
  if (!id) return list;
  return [id, ...list.filter((x) => x !== id)].slice(0, max);
}
