// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import assert from "node:assert/strict";
import { test } from "node:test";
import { findFailedJob, retryFailedJob, type RetryJob, type RetryStore } from "./console-retry";

/** F-176 — retry moves the failed job back to the queue through the store. */

interface FakeStore extends RetryStore {
  calls: Array<{ id: string; to: string }>;
}

function fakeStore(
  jobs: Record<string, RetryJob>,
  options: { failAt?: "retry_wait" | "queued"; controlRoot?: string } = {},
): FakeStore {
  const calls: Array<{ id: string; to: string }> = [];
  return {
    calls,
    ...(options.controlRoot ? { controlRoot: () => options.controlRoot as string } : {}),
    readState: () => ({ jobs }),
    transitionJob: (_root, id, to) => {
      calls.push({ id, to });
      if (options.failAt === to) return { ok: false, reason: "illegal transition" };
      return { ok: true, job: { ...jobs[id], id, state: to } };
    },
  };
}

test("F-176 retry transitions the failed job failed → retry_wait → queued", () => {
  const store = fakeStore({ "F-397:verify": { id: "F-397:verify", feature: "F-397", state: "failed" } });
  const out = retryFailedJob(store, "/repo", "F-397");

  assert.equal(out.ok, true);
  assert.deepEqual(
    store.calls.map((call) => call.to),
    ["retry_wait", "queued"],
  );
  assert.equal(store.calls[0].id, "F-397:verify");
  if (out.ok) {
    assert.equal(out.from, "failed");
    assert.equal(out.job.state, "queued");
  }
});

test("F-176 retry refuses plainly when the feature has no failed job", () => {
  const store = fakeStore({
    "F-397:implement": { id: "F-397:implement", feature: "F-397", state: "ready" },
  });
  const out = retryFailedJob(store, "/repo", "F-397");

  assert.equal(out.ok, false);
  if (!out.ok) {
    assert.equal(out.status, 422);
    assert.equal(out.error, "F-397 has no failed job to retry.");
  }
  assert.equal(store.calls.length, 0);
});

test("F-176 retry targets the newest failed job for the feature", () => {
  const job = findFailedJob(
    {
      "F-1:implement": { id: "F-1:implement", feature: "F-1", state: "failed", updatedAt: 10 },
      "F-1:verify": { id: "F-1:verify", feature: "F-1", state: "failed", updatedAt: 20 },
      "F-2:verify": { id: "F-2:verify", feature: "F-2", state: "failed", updatedAt: 30 },
    },
    "f-1",
  );
  assert.equal(job?.id, "F-1:verify");
});

test("F-176 retry surfaces a readable refusal when the first transition is illegal", () => {
  const store = fakeStore(
    { "F-1:verify": { id: "F-1:verify", feature: "F-1", state: "failed" } },
    { failAt: "retry_wait" },
  );
  const out = retryFailedJob(store, "/repo", "F-1");

  assert.equal(out.ok, false);
  if (!out.ok) {
    assert.equal(out.status, 422);
    assert.equal(out.error, "F-1 could not be retried: illegal transition.");
  }
});

test("F-176 retry reports a partial transition when queuing fails after retry_wait", () => {
  const store = fakeStore(
    { "F-1:verify": { id: "F-1:verify", feature: "F-1", state: "failed" } },
    { failAt: "queued" },
  );
  const out = retryFailedJob(store, "/repo", "F-1");

  assert.equal(out.ok, false);
  if (!out.ok) {
    assert.equal(out.status, 500);
    assert.match(out.error, /moved to retry_wait but could not be queued/);
  }
});

test("F-176 retry writes the shared control root, not the asking worktree", () => {
  const store = fakeStore(
    { "F-1:verify": { id: "F-1:verify", feature: "F-1", state: "failed" } },
    { controlRoot: "/main" },
  );
  const roots: string[] = [];
  const original = store.readState;
  store.readState = (root) => {
    roots.push(root);
    return original(root);
  };
  store.transitionJob = (_root, id, to) => {
    roots.push(_root);
    return { ok: true, job: { id, state: to } };
  };

  retryFailedJob(store, "/worktree", "F-1");
  assert.ok(roots.every((root) => root === "/main"));
});
