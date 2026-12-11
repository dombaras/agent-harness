// test-wiring-waived: imported reference test from LibraryOS (F-135); executed by the F-136 UI port
// Phase 4 (ADR 0001) — the superadmin backlog route reads/writes the external
// board service when it is configured, and falls back to the legacy file CLI
// otherwise. This exercises `lib/board-service.ts` against a real mock HTTP
// server, so no live service or database is needed.
//
//   - serviceConfigured() reflects BACKLOG_API_URL + BACKLOG_API_TOKEN.
//   - readBoard() proxies GET /api/board and returns the board shape.
//   - applyAction("queue", …) POSTs /api/items/<id>/queue and returns
//     { result, board }.
//   - a service error status surfaces as a thrown Error (the route maps it to a
//     400/500 JSON body).
//   - with no service configured, applyAction drives the real scripts/backlog.js
//     file path (verified against a temp BACKLOG.md via BACKLOG_BACKEND=file is
//     NOT set — the module shells the script in cwd, so we only assert the
//     serviceConfigured() gate and skip a cwd-dependent file write).

import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';

let server: http.Server;
let port = 0;
let lastRequest: { method: string; url: string; auth?: string; project?: string; body: string } | null = null;
let respondWith: { status: number; body: unknown } = { status: 200, body: {} };

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      lastRequest = {
        method: req.method || '',
        url: req.url || '',
        auth: req.headers.authorization,
        project: req.headers['x-project'] as string | undefined,
        body,
      };
      res.writeHead(respondWith.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(respondWith.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  port = (server.address() as { port: number }).port;
});

after(() => {
  server.close();
});

beforeEach(() => {
  lastRequest = null;
  respondWith = { status: 200, body: {} };
});

// Dynamic import so env changes are read at call time (the module reads
// process.env inside each function, not at module load).
async function load() {
  return import('../../../lib/board-service');
}

test('BOARD-SERVICE: serviceConfigured() is false without URL/token, true with both', async () => {
  delete process.env.BACKLOG_API_URL;
  delete process.env.BACKLOG_API_TOKEN;
  let mod = await load();
  assert.strictEqual(mod.serviceConfigured(), false);

  process.env.BACKLOG_API_URL = `http://127.0.0.1:${port}/`;
  process.env.BACKLOG_API_TOKEN = 'tok';
  mod = await load();
  assert.strictEqual(mod.serviceConfigured(), true);
});

test('BOARD-SERVICE: readBoard() proxies GET /api/board with auth + project', async () => {
  process.env.BACKLOG_API_URL = `http://127.0.0.1:${port}/`;
  process.env.BACKLOG_API_TOKEN = 'tok';
  process.env.BACKLOG_PROJECT = 'LibraryOS';
  respondWith = { status: 200, body: { epics: [], open: [{ id: 'F-1', priority: 'P1', epic: '?', task: 't', evidence: '?', dependsOn: '' }], queued: [], inprogress: [], frozen: [], archive: [], active: [] } };
  const mod = await load();
  const board = (await mod.readBoard()) as { open: { id: string }[] };
  assert.strictEqual(board.open[0].id, 'F-1');
  assert.strictEqual(lastRequest?.method, 'GET');
  assert.strictEqual(lastRequest?.url, '/api/board');
  assert.strictEqual(lastRequest?.auth, 'Bearer tok');
  assert.strictEqual(lastRequest?.project, 'LibraryOS');
});

test('BOARD-SERVICE: applyAction("queue") POSTs the row transition and returns board', async () => {
  process.env.BACKLOG_API_URL = `http://127.0.0.1:${port}/`;
  process.env.BACKLOG_API_TOKEN = 'tok';
  process.env.BACKLOG_PROJECT = 'LibraryOS';
  respondWith = { status: 200, body: { ok: true, result: { id: 'F-9', queued: true }, board: { epics: [], open: [], queued: [{ id: 'F-9', priority: 'P2', epic: '?', task: 't', evidence: '?', dependsOn: '' }], inprogress: [], frozen: [], archive: [], active: [] } } };
  const mod = await load();
  const out = await mod.applyAction('queue', { id: 'F-9' });
  assert.strictEqual(lastRequest?.method, 'POST');
  assert.strictEqual(lastRequest?.url, '/api/items/F-9/queue');
  assert.deepStrictEqual(out.result, { id: 'F-9', queued: true });
  assert.strictEqual((out.board as { queued: { id: string }[] }).queued[0].id, 'F-9');
});

test('BOARD-SERVICE: a service 4xx surfaces as a thrown Error', async () => {
  process.env.BACKLOG_API_URL = `http://127.0.0.1:${port}/`;
  process.env.BACKLOG_API_TOKEN = 'tok';
  respondWith = { status: 409, body: { error: 'queue: F-9 is inprogress — only Open rows can be queued' } };
  const mod = await load();
  await assert.rejects(() => mod.applyAction('queue', { id: 'F-9' }), /only Open rows can be queued/);
});

test('BOARD-SERVICE: add forwards priority/evidence/epic', async () => {
  process.env.BACKLOG_API_URL = `http://127.0.0.1:${port}/`;
  process.env.BACKLOG_API_TOKEN = 'tok';
  process.env.BACKLOG_PROJECT = 'LibraryOS';
  respondWith = { status: 200, body: { ok: true, result: { id: 'F-10' }, board: {} } };
  const mod = await load();
  await mod.applyAction('add', { task: 'thing', priority: 'P2', evidence: 'file.js', epic: 'devops' });
  assert.strictEqual(lastRequest?.url, '/api/items');
  const sent = JSON.parse(lastRequest?.body || '{}');
  assert.deepStrictEqual(sent, { task: 'thing', priority: 'P2', evidence: 'file.js', epic: 'devops' });
});
