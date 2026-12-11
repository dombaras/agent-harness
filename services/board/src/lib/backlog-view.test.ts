// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from 'node:test';
import assert from 'node:assert';
import {
  flattenBoard,
  triageRows,
  relatedByEpic,
  epicLabel,
  parseRecent,
  pushRecent,
  EMPTY_OPTIONS,
  RECENT_MAX,
  type BoardLike,
  type TriageOptions,
} from './backlog-view';

const epics = [
  { key: 'devops', label: 'DevOps & platform ops', goal: 'ops' },
  { key: 'testing', label: 'Testing & QA', goal: 'qa' },
  { key: 'metrics', label: 'Metrics & observability', goal: 'metrics' },
];

const board: BoardLike = {
  epics,
  inprogress: [{ id: 'F-2', epic: 'devops', task: 'wire deploy', handoff: '.agents/handoffs/F-2.md' }],
  queued: [{ id: 'F-3', priority: 'P2', epic: 'testing', task: 'add coverage', evidence: 'CI run 42' }],
  open: [
    { id: 'F-1', priority: 'P1', epic: 'testing', task: 'fix flaky e2e', evidence: 'screenshot' },
    { id: 'F-4', priority: 'P3', epic: '?', task: 'typo in docs', evidence: '?' },
  ],
  frozen: [{ id: 'F-5', epic: 'metrics', task: 'parked idea', condition: 'when volume grows' }],
  archive: [{ id: 'F-0', epic: 'devops', task: 'shipped thing', closed: 'shipped' }],
};

const opts = (over: Partial<TriageOptions> = {}): TriageOptions => ({ ...EMPTY_OPTIONS, ...over });

test('BACKLOG-VIEW: flattenBoard carries every section with its kind', () => {
  const rows = flattenBoard(board);
  assert.strictEqual(rows.length, 6);
  assert.deepStrictEqual(
    rows.map((r) => r.kind).sort(),
    ['archive', 'frozen', 'inprogress', 'open', 'open', 'queued']
  );
  const inprog = rows.find((r) => r.id === 'F-2')!;
  assert.strictEqual(inprog.handoff, '.agents/handoffs/F-2.md');
  assert.strictEqual(rows.find((r) => r.id === 'F-5')!.condition, 'when volume grows');
});

test('BACKLOG-VIEW: epicLabel resolves a key, falls back to the raw key, blanks unassigned', () => {
  assert.strictEqual(epicLabel('devops', epics), 'DevOps & platform ops');
  assert.strictEqual(epicLabel('unknown', epics), 'unknown');
  assert.strictEqual(epicLabel('?', epics), '');
});

test('BACKLOG-VIEW: triageRows default sort orders by priority then queued-kind', () => {
  const rows = flattenBoard(board);
  const ids = triageRows(rows, opts({ status: '' }), epics).map((r) => r.id);
  assert.deepStrictEqual(ids, ['F-1', 'F-3', 'F-4', 'F-2', 'F-5', 'F-0']);
});

test('BACKLOG-VIEW: query matches id, task, evidence, and epic label, ANDing terms', () => {
  const rows = flattenBoard(board);
  assert.deepStrictEqual(triageRows(rows, opts({ query: 'F-1' }), epics).map((r) => r.id), ['F-1']);
  assert.deepStrictEqual(triageRows(rows, opts({ query: 'flaky' }), epics).map((r) => r.id), ['F-1']);
  assert.deepStrictEqual(triageRows(rows, opts({ query: 'CI 42' }), epics).map((r) => r.id), ['F-3']);
  assert.deepStrictEqual(triageRows(rows, opts({ query: 'DevOps' }), epics).map((r) => r.id).sort(), ['F-0', 'F-2']);
  assert.strictEqual(triageRows(rows, opts({ query: 'flaky coverage' }), epics).length, 0);
});

test('BACKLOG-VIEW: epic, priority and status filters intersect', () => {
  const rows = flattenBoard(board);
  assert.deepStrictEqual(triageRows(rows, opts({ epic: 'testing' }), epics).map((r) => r.id).sort(), ['F-1', 'F-3']);
  assert.deepStrictEqual(triageRows(rows, opts({ priority: 'P1' }), epics).map((r) => r.id), ['F-1']);
  assert.deepStrictEqual(triageRows(rows, opts({ status: 'frozen' }), epics).map((r) => r.id), ['F-5']);
  assert.deepStrictEqual(
    triageRows(rows, opts({ epic: 'testing', priority: 'P1' }), epics).map((r) => r.id),
    ['F-1']
  );
});

test('BACKLOG-VIEW: continuation focus keeps only in-progress and queued rows', () => {
  const rows = flattenBoard(board);
  const ids = triageRows(rows, opts({ continuationOnly: true }), epics).map((r) => r.id);
  assert.deepStrictEqual(ids.sort(), ['F-2', 'F-3']);
});

test('BACKLOG-VIEW: id and epic sorts are deterministic; recent sort leads with viewed rows', () => {
  const rows = flattenBoard(board);
  assert.deepStrictEqual(triageRows(rows, opts({ sort: 'id' }), epics).map((r) => r.id), ['F-0', 'F-1', 'F-2', 'F-3', 'F-4', 'F-5']);
  const epicSorted = triageRows(rows, opts({ sort: 'epic' }), epics).map((r) => r.epic);
  assert.deepStrictEqual(epicSorted, [...epicSorted].sort());
  const recent = triageRows(rows, opts({ sort: 'recent' }), epics, ['F-4', 'F-0']).map((r) => r.id);
  assert.deepStrictEqual(recent.slice(0, 2), ['F-4', 'F-0']);
});

test('BACKLOG-VIEW: relatedByEpic excludes self and unassigned rows', () => {
  const rows = flattenBoard(board);
  const f1 = rows.find((r) => r.id === 'F-1')!;
  assert.deepStrictEqual(relatedByEpic(f1, rows).map((r) => r.id).sort(), ['F-3']);
  const unassigned = rows.find((r) => r.id === 'F-4')!;
  assert.deepStrictEqual(relatedByEpic(unassigned, rows), []);
});

test('BACKLOG-VIEW: parseRecent tolerates junk and caps; pushRecent dedupes to front', () => {
  assert.deepStrictEqual(parseRecent(null), []);
  assert.deepStrictEqual(parseRecent('not json'), []);
  assert.deepStrictEqual(parseRecent('{"a":1}'), []);
  assert.deepStrictEqual(parseRecent('["F-1",2,"F-2"]'), ['F-1', 'F-2']);
  assert.deepStrictEqual(pushRecent(['F-1', 'F-2'], 'F-2'), ['F-2', 'F-1']);
  assert.deepStrictEqual(pushRecent([], 'F-1'), ['F-1']);
  assert.strictEqual(pushRecent([], 'F-1', 0).length, 0);
  const capped = pushRecent(Array.from({ length: 20 }, (_, i) => `F-${i}`), 'F-99');
  assert.strictEqual(capped.length, RECENT_MAX);
  assert.strictEqual(capped[0], 'F-99');
});
