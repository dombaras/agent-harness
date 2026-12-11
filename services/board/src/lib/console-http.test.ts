// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextResponse } from "next/server";
import {
  CONSOLE_ACTIONS,
  handleConsoleWrite,
  isConsoleAction,
  parseConsoleAction,
} from "./console-http";
import { BoardError } from "./errors";

const env = process.env as Record<string, string | undefined>;

async function withTokens(run: () => Promise<void>): Promise<void> {
  const previous = env.BOARD_TOKENS;
  env.BOARD_TOKENS = "tok-alpha:Alpha,tok-beta:Beta";
  try {
    await run();
  } finally {
    if (previous === undefined) delete env.BOARD_TOKENS;
    else env.BOARD_TOKENS = previous;
  }
}

const noopDeps = {
  ensure: async () => undefined,
  snapshot: async () => ({ marker: "snapshot" }),
  publish: () => undefined,
};

test("CONSOLE-HTTP: the allowlist covers exactly the seven row transitions", () => {
  assert.deepEqual([...CONSOLE_ACTIONS], ["queue", "take", "archive", "freeze", "reopen", "priority", "epic"]);
  for (const action of CONSOLE_ACTIONS) assert.ok(isConsoleAction(action));
  assert.equal(isConsoleAction("depends"), false);
  assert.equal(isConsoleAction("owns"), false);
  assert.equal(isConsoleAction(""), false);
});

test("CONSOLE-HTTP: queue/take/archive map to ordered command args", () => {
  assert.deepEqual(parseConsoleAction("queue", {}), { ok: true, args: [] });
  assert.deepEqual(parseConsoleAction("take", { handoff: ".agents/handoffs/F-1.md" }), {
    ok: true,
    args: [".agents/handoffs/F-1.md"],
  });
  assert.deepEqual(parseConsoleAction("archive", { closed: "shipped" }), { ok: true, args: ["shipped"] });
  assert.deepEqual(parseConsoleAction("reopen", { reason: "regressed", priority: "P0" }), {
    ok: true,
    args: ["regressed", "P0"],
  });
  assert.deepEqual(parseConsoleAction("reopen", {}), { ok: true, args: ["", "P2"] });
});

test("CONSOLE-HTTP: freeze/priority/epic reject malformed input", () => {
  const emptyFreeze = parseConsoleAction("freeze", {});
  assert.equal(emptyFreeze.ok, false);
  assert.deepEqual(parseConsoleAction("freeze", { why: "waiting on CI" }), {
    ok: true,
    args: ["waiting on CI", ""],
  });

  assert.equal(parseConsoleAction("priority", {}).ok, false);
  assert.deepEqual(parseConsoleAction("priority", { priority: "P1" }), { ok: true, args: ["P1"] });

  assert.equal(parseConsoleAction("epic", {}).ok, false);
  assert.deepEqual(parseConsoleAction("epic", { to: "runtime" }), { ok: true, args: ["runtime"] });
});

test("CONSOLE-HTTP: no token is 401 and an unknown token is 403 before any write", async () => {
  await withTokens(async () => {
    const missing = await handleConsoleWrite(
      new Request("http://127.0.0.1/api/console/items/F-1/queue", { method: "POST" }),
      "queue",
      async () => {
        throw new Error("must not run");
      },
      noopDeps
    );
    assert.ok(missing instanceof NextResponse);
    assert.equal(missing.status, 401);

    const unknown = await handleConsoleWrite(
      new Request("http://127.0.0.1/api/console/items/F-1/queue", {
        method: "POST",
        headers: { authorization: "Bearer nope" },
      }),
      "queue",
      async () => {
        throw new Error("must not run");
      },
      noopDeps
    );
    assert.ok(unknown instanceof NextResponse);
    assert.equal(unknown.status, 403);
  });
});

test("CONSOLE-HTTP: the token re-derives the project and refreshes the board", async () => {
  await withTokens(async () => {
    const calls: string[] = [];
    const response = await handleConsoleWrite(
      new Request("http://127.0.0.1/api/console/items/F-1/queue", {
        method: "POST",
        headers: { cookie: "board_token=tok-alpha", "x-project": "Other", "x-actor": "operator" },
      }),
      "queue",
      async (ctx) => {
        calls.push(`run:${ctx.project}:${ctx.actor}`);
        return { id: "F-1" };
      },
      {
        ensure: async (project) => {
          calls.push(`ensure:${project}`);
        },
        snapshot: async (project) => ({ marker: project }),
        publish: (project, action, _id, actor) => {
          calls.push(`publish:${project}:${action}:${actor}`);
        },
      }
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, result: { id: "F-1" }, board: { marker: "Alpha" } });
    assert.deepEqual(calls, ["ensure:Alpha", "run:Alpha:operator", "publish:Alpha:queue:operator"]);
  });
});

test("CONSOLE-HTTP: board-rule failures keep their status and message", async () => {
  await withTokens(async () => {
    const response = await handleConsoleWrite(
      new Request("http://127.0.0.1/api/console/items/F-1/priority", {
        method: "POST",
        headers: { authorization: "Bearer tok-beta" },
      }),
      "priority",
      async () => {
        throw new BoardError("bad priority", 400);
      },
      noopDeps
    );
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "bad priority" });
  });
});
