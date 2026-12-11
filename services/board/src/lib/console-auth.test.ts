// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextResponse } from "next/server";
import { projectForToken, requireConsoleProject } from "./console-auth";

const env = process.env as Record<string, string | undefined>;

function withTokens(run: () => void): void {
  const previous = env.BOARD_TOKENS;
  env.BOARD_TOKENS = "tok-alpha:Alpha,tok-beta:Beta";
  try {
    run();
  } finally {
    if (previous === undefined) delete env.BOARD_TOKENS;
    else env.BOARD_TOKENS = previous;
  }
}

test("CONSOLE-AUTH: a known token resolves its project, an unknown one resolves null", () => {
  withTokens(() => {
    assert.equal(projectForToken("tok-alpha"), "Alpha");
    assert.equal(projectForToken("unknown"), null);
    assert.equal(projectForToken(""), null);
  });
});

test("CONSOLE-AUTH: token accepted from query, bearer, explicit header and cookie", () => {
  withTokens(() => {
    const cases = [
      new Request("http://127.0.0.1/api/console/agent-loop?token=tok-beta"),
      new Request("http://127.0.0.1/api/console/agent-loop", { headers: { authorization: "Bearer tok-beta" } }),
      new Request("http://127.0.0.1/api/console/agent-loop", { headers: { "x-console-token": "tok-beta" } }),
      new Request("http://127.0.0.1/api/console/agent-loop", { headers: { cookie: "theme=dark; board_token=tok-beta" } }),
    ];
    for (const request of cases) {
      const auth = requireConsoleProject(request);
      assert.ok(!(auth instanceof NextResponse));
      assert.equal(auth.project, "Beta");
    }
  });
});

test("CONSOLE-AUTH: a missing token is 401 and an unknown token is 403", () => {
  withTokens(() => {
    const missing = requireConsoleProject(new Request("http://127.0.0.1/api/console/agent-loop"));
    assert.ok(missing instanceof NextResponse);
    assert.equal(missing.status, 401);

    const unknown = requireConsoleProject(
      new Request("http://127.0.0.1/api/console/agent-loop", { headers: { authorization: "Bearer nope" } })
    );
    assert.ok(unknown instanceof NextResponse);
    assert.equal(unknown.status, 403);
  });
});
