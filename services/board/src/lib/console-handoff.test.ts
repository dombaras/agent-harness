// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { consoleHandoff } from "./console-handoff";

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

function request(query: string, headers: Record<string, string> = {}): Request {
  return new Request(`http://127.0.0.1:3021/console/handoff${query}`, { headers });
}

/**
 * The redirect must stay on the caller's host, so `board_token` (host-only)
 * travels with it. A relative Location is the contract; assert it on every
 * redirect rather than only parsing it.
 */
function locationOf(response: Response): URL {
  const raw = response.headers.get("location") ?? "";
  assert.ok(raw.startsWith("/"), `expected a relative Location, got "${raw}"`);
  return new URL(raw, "http://127.0.0.1:3021");
}

test("CONSOLE-HANDOFF: a valid token lands on the agentic loop with an HttpOnly cookie", async () => {
  await withTokens(async () => {
    const response = consoleHandoff(request("?token=tok-alpha"));
    assert.equal(response.status, 303);
    assert.equal(locationOf(response).pathname, "/console");
    assert.equal(locationOf(response).searchParams.get("view"), "loop");
    const cookie = response.headers.get("set-cookie") ?? "";
    assert.match(cookie, /board_token=tok-alpha/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=lax/i);
    assert.equal(response.headers.get("cache-control"), "no-store");
  });
});

test("CONSOLE-HANDOFF: a whitelisted view is honored and the token leaves the URL", async () => {
  await withTokens(async () => {
    const response = consoleHandoff(request("?token=tok-beta&view=board"));
    const location = locationOf(response);
    assert.equal(location.searchParams.get("view"), "board");
    assert.equal(location.searchParams.get("token"), null);
  });
});

test("CONSOLE-HANDOFF: an unknown view falls back to the loop", async () => {
  await withTokens(async () => {
    const response = consoleHandoff(request("?token=tok-alpha&view=/etc/passwd"));
    assert.equal(locationOf(response).searchParams.get("view"), "loop");
  });
});

test("CONSOLE-HANDOFF: an unknown token returns to the gate with an error, no cookie", async () => {
  await withTokens(async () => {
    const response = consoleHandoff(request("?token=nope"));
    const location = locationOf(response);
    assert.equal(location.pathname, "/console");
    assert.equal(location.searchParams.get("error"), "unknown-token");
    assert.equal(response.headers.get("set-cookie"), null);
  });
});

test("CONSOLE-HANDOFF: HTTPS sets a Secure cookie and HTTP does not", async () => {
  await withTokens(async () => {
    const https = consoleHandoff(request("?token=tok-alpha", { "x-forwarded-proto": "https" }));
    assert.match(https.headers.get("set-cookie") ?? "", /Secure/i);
    const http = consoleHandoff(request("?token=tok-alpha"));
    assert.doesNotMatch(http.headers.get("set-cookie") ?? "", /Secure/i);
  });
});

test("F-173 CONSOLE-HANDOFF: dev, heal, and loop views are whitelisted case-insensitively", async () => {
  await withTokens(async () => {
    for (const [requested, expected] of [
      ["dev", "dev"],
      ["DEV", "dev"],
      ["heal", "heal"],
      ["HEAL", "heal"],
      ["loop", "loop"],
      ["testing", "testing"],
    ] as const) {
      const response = consoleHandoff(request(`?token=tok-alpha&view=${requested}`));
      assert.equal(response.status, 303);
      const location = locationOf(response);
      assert.equal(location.pathname, "/console");
      assert.equal(location.searchParams.get("view"), expected);
      assert.equal(location.searchParams.get("token"), null);
    }
  });
});

test("F-175 CONSOLE-HANDOFF: a loop item survives the exchange; board/testing items are dropped", async () => {
  await withTokens(async () => {
    const dev = locationOf(consoleHandoff(request("?token=tok-alpha&view=dev&item=F-175")));
    assert.equal(dev.searchParams.get("view"), "dev");
    assert.equal(dev.searchParams.get("item"), "F-175");

    const heal = locationOf(
      consoleHandoff(request("?token=tok-alpha&view=heal&item=heal-gate-3e3fc377")),
    );
    assert.equal(heal.searchParams.get("item"), "heal-gate-3e3fc377");

    const board = locationOf(consoleHandoff(request("?token=tok-alpha&view=board&item=F-175")));
    assert.equal(board.searchParams.get("item"), null);
  });
});
