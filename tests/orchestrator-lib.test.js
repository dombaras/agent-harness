"use strict";
/* Pure scheduler rules for the parallel feature orchestrator (F-068). */
const test = require("node:test");
const assert = require("node:assert/strict");
const lib = require("../templates/scripts/qa/orchestrator-lib");
const board = require("../templates/scripts/qa/board-lib");

const NOW = 1_700_000_000_000;
function job(over = {}) {
  return {
    id: "F-1:implement",
    feature: "F-1",
    phase: "implement",
    state: "queued",
    priority: "P3",
    enqueuedAt: NOW,
    readyAt: NOW,
    owned: [],
    contracts: [],
    ...over,
  };
}
function ctx(over = {}) {
  return {
    jobs: [],
    limits: {},
    capacity: { ok: true, reasons: [] },
    heavyLock: { held: false, holder: null },
    pause: null,
    now: NOW,
    ...over,
  };
}

test("state machine allows legal transitions and names illegal ones", () => {
  assert.equal(lib.canTransition("queued", "admitted"), true);
  assert.equal(lib.canTransition("running", "ready"), true);
  assert.equal(lib.canTransition("running", "retry_wait"), true);
  assert.equal(lib.canTransition("quarantined", "retry_wait"), true);
  assert.equal(lib.canTransition("ready", "landing"), true);
  assert.equal(lib.canTransition("done", "queued"), false);
  const bad = lib.checkTransition("landed", "running");
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /landed -> running/);
});

test("designSteps sizes T0/T1 via spec, inserts diagnose for bug kinds, keeps T2/T3 chain", () => {
  assert.deepEqual(lib.designSteps("low", { kind: "feature", tier: "T1" }), ["spec"]);
  assert.deepEqual(lib.designSteps("low", { kind: "feature", tier: "T0" }), ["spec"]);
  assert.deepEqual(lib.designSteps("low", { kind: "bug", tier: "T1" }), ["diagnose", "spec"]);
  assert.deepEqual(lib.designSteps("low", { kind: "fix", tier: "T1" }), ["diagnose", "spec"]);
  assert.deepEqual(lib.designSteps("high", { kind: "feature", tier: "T3" }), ["product", "scope", "plan", "qa"]);
  assert.deepEqual(lib.designSteps("low", { kind: "feature", tier: "T2" }), ["product", "plan", "qa"]);
  assert.deepEqual(lib.designSteps("high", { kind: "incident", tier: "T3" }), ["product", "diagnose", "scope", "plan", "qa"]);
  assert.equal(lib.designPersona("spec"), "planner");
  assert.equal(lib.designPersona("diagnose"), "diagnostics-expert");
});

test("picomatch globs handle braces, character classes, root files and T3 floor", () => {
  assert.equal(lib.globMatches("src/{a,b}.js", "src/b.js"), true);
  assert.equal(lib.globMatches("src/[ab].js", "src/a.js"), true);
  assert.equal(lib.globMatches("src/[ab].js", "src/c.js"), false);
  assert.equal(lib.globMatches("README.md", "README.md"), true);
  assert.equal(lib.isHardcodedT3Path("scripts/qa/orchestrator-lib.js"), true);
  assert.equal(lib.isHardcodedT3Path(".github/workflows/ci.yml"), true);
  assert.equal(lib.isHardcodedT3Path("src/a.js"), false);
  assert.equal(lib.isHardcodedT3Path(".agents/features/f-1/plan.md", { featureId: "F-1", slug: "f-1" }), false);
  const grade = lib.classifyEffectiveTier({ feature: "F-1", risk: "low", tier: "T1", owned: ["src/a.js"] }, ["src/a.js", ".github/workflows/ci.yml"]);
  assert.equal(grade.tier, "T3");
  assert.equal(grade.risk, "high");
  assert.equal(lib.canAutoLand({ risk: "low", tier: "T1" }, ["src/a.js"]), true);
  assert.equal(lib.canAutoLand({ risk: "low", tier: "T1" }, [".github/workflows/ci.yml"]), false);
});

test("queue is FIFO by ready time, with a priority jump", () => {
  const a = job({ id: "A", readyAt: NOW + 20 });
  const b = job({ id: "B", readyAt: NOW + 10 });
  const hot = job({ id: "HOT", readyAt: NOW + 30, priority: "P1" });
  assert.deepEqual(
    lib.queueOrder([a, b, hot]).map((j) => j.id),
    ["HOT", "B", "A"]
  );
});

test("owned paths conflict on exact, nested and glob overlaps", () => {
  assert.equal(lib.overlapsOwned("src/a.js", "src/a.js"), true);
  assert.equal(lib.overlapsOwned("src/components", "src/components/button.tsx"), true);
  assert.equal(lib.overlapsOwned("src/**/*.ts", "src/lib/x.ts"), true);
  assert.equal(lib.overlapsOwned("src/a.js", "src/b.js"), false);
  assert.equal(lib.overlapsOwned("docs/**", "src/app.ts"), false);
});

test("conflicts report owned files and shared contracts", () => {
  const a = job({ owned: ["src/a.js"], contracts: ["UserSchema"] });
  const b = job({ owned: ["src/a.js"], contracts: ["userschema"] });
  const hit = lib.conflicts(a, b);
  assert.equal(hit.owned.length, 1);
  assert.deepEqual(hit.contracts, ["UserSchema"]);
  assert.deepEqual(lib.conflicts(a, job({ owned: ["src/b.js"], contracts: [] })), {
    owned: [],
    contracts: [],
  });
});

test("admission enforces one builder, one lander and disjoint owned files", () => {
  const running = job({ id: "A:implement", feature: "A", state: "running", owned: ["src/a.js"] });
  const waiting = job({ id: "B:implement", feature: "B", owned: ["src/b.js"] });
  const decision = lib.admission([running, waiting], ctx());
  assert.deepEqual(decision.admitted, []);
  assert.equal(decision.blocked.find((b) => b.id === "B:implement").code, "max_builders");

  const disjoint = job({ id: "C:implement", feature: "C", owned: ["src/c.js"] });
  const overlap = job({ id: "D:implement", feature: "D", owned: ["src/c.js"] });
  const free = lib.admission([disjoint, overlap], ctx({ limits: { maxBuilders: 2 } }));
  assert.deepEqual(free.admitted, [{ id: "C:implement", resource: "code" }]);
  assert.equal(free.blocked.find((b) => b.id === "D:implement").code, "conflict_owned");
});

test("admission allows light prep beside a builder and blocks heavy on the lock", () => {
  const running = job({ id: "A:implement", state: "running" });
  const prep = job({ id: "B:prep", feature: "B", phase: "prep", state: "queued" });
  const heavy = job({ id: "C:verify", feature: "C", phase: "verify", state: "queued" });
  const decision = lib.admission([running, prep, heavy], ctx({ heavyLock: { held: true, holder: "x" } }));
  assert.ok(decision.admitted.some((a) => a.id === "B:prep"));
  assert.equal(decision.blocked.find((b) => b.id === "C:verify").code, "heavy_lock");
});

test("scouts are read-only, capped by maxScouts, and overlap a builder freely", () => {
  const builder = job({ id: "A:implement", feature: "A", state: "running", owned: ["src/a.js"] });
  const scouts = ["B", "C", "D"].map((f) =>
    job({ id: `${f}:prep`, feature: f, phase: "prep", worker: "scout", owned: [`.agents/features/${f.toLowerCase()}/**`] })
  );
  const decision = lib.admission([builder, ...scouts], ctx({ limits: { maxScouts: 2 } }));
  assert.deepEqual(
    decision.admitted.map((a) => a.id),
    ["B:prep", "C:prep"]
  );
  assert.equal(decision.blocked.find((b) => b.id === "D:prep").code, "max_scouts");

  const off = lib.admission([scouts[0]], ctx({ limits: { maxScouts: 0 } }));
  assert.equal(off.admitted.length, 0);
  assert.equal(off.blocked[0].code, "max_scouts");
});

test("a scout cannot declare code writes", () => {
  const bad = job({ id: "B:prep", feature: "B", phase: "prep", worker: "scout", owned: ["src/a.js"] });
  const decision = lib.admission([bad], ctx());
  assert.equal(decision.blocked[0].code, "scout_write_scope");
  assert.equal(lib.scoutScopeOk(bad), false);
  assert.equal(lib.scoutScopeOk(job({ phase: "prep", owned: [".agents/features/b/plan.md"] })), true);
});

test("an implement job waits for its own prep until the scout completes", () => {
  const prep = job({
    id: "B:prep",
    feature: "B",
    phase: "prep",
    worker: "scout",
    state: "running",
    owned: [".agents/features/b/**"],
  });
  const impl = job({ id: "B:implement", feature: "B", phase: "implement", state: "queued", owned: ["src/b.js"] });
  const blocked = lib.admission([prep, impl], ctx());
  assert.equal(blocked.blocked.find((b) => b.id === "B:implement").code, "waiting_for_prep");

  const completed = { ...prep, state: "ready" };
  const ok = lib.admission([completed, impl], ctx());
  assert.deepEqual(ok.admitted, [{ id: "B:implement", resource: "code" }]);
});

test("statusSummary exposes scout slots separately from builders", () => {
  const running = job({
    id: "B:prep",
    feature: "B",
    phase: "prep",
    worker: "scout",
    state: "running",
    owned: [".agents/features/b/**"],
    readOnly: true,
    artifacts: [".agents/features/b/**"],
  });
  const queued = job({ id: "C:prep", feature: "C", phase: "prep", worker: "scout", state: "queued" });
  const summary = lib.statusSummary([running, queued], ctx({ limits: { maxScouts: 1 } }));
  assert.equal(summary.scouts.used, 1);
  assert.equal(summary.scouts.max, 1);
  assert.equal(summary.scouts.active[0].id, "B:prep");
  assert.equal(summary.scouts.active[0].readOnly, true);
  assert.equal(summary.scouts.queued[0].id, "C:prep");
});

test("the shared board parser flattens sections and keeps legacy shapes", () => {
  const doc = {
    epics: [{ key: "e" }],
    active: [],
    inprogress: [{ id: "F-1", epic: "e", task: "one", handoff: ".agents/handoffs/F-1.md" }],
    queued: [{ id: "F-2", priority: "P1", epic: "e", task: "two", evidence: "ev", dependsOn: "F-1" }],
    open: [{ id: "F-3", priority: "P3", epic: "e", task: "three", evidence: "?", dependsOn: "?" }],
    frozen: [{ id: "F-4", epic: "e", task: "four", condition: "later" }],
    archive: [{ id: "F-5", epic: "e", task: "five", closed: "shipped" }],
  };
  const live = board.parseBoardList(doc);
  assert.deepEqual(live.map((r) => r.id), ["F-1", "F-2", "F-3"]);
  assert.deepEqual(live.map((r) => r.section), ["inprogress", "queued", "open"]);
  assert.equal(live[0].closed, ".agents/handoffs/F-1.md");
  assert.equal(live[1].priority, "P1");
  assert.equal(live[1].dependsOn, "F-1");
  assert.equal(live[1].evidence, "ev");

  const all = board.parseBoardList(doc, { includeFrozen: true, includeArchive: true });
  assert.deepEqual(all.map((r) => r.id), ["F-1", "F-2", "F-3", "F-4", "F-5"]);
  assert.equal(all.find((r) => r.id === "F-5").closed, "shipped");

  assert.deepEqual(board.parseBoardList([{ id: "A" }]), [{ id: "A" }]);
  assert.deepEqual(board.parseBoardList({ rows: [{ id: "B" }] }), [{ id: "B" }]);
  assert.deepEqual(board.parseBoardList(null), []);
  assert.deepEqual(board.parseBoardList("not json"), []);
  assert.deepEqual(board.parseBoardList({ open: "oops" }), []);
});

test("capacity pause blocks builders but not light scouts; legacy ready jobs are explicit", () => {
  const builder = job({ id: "A:implement" });
  const scout = job({ id: "B:prep", feature: "B", phase: "prep", worker: "scout" });
  const decision = lib.admission([builder, scout], ctx({ pause: { reason: "capacity", detail: "low mem" } }));
  assert.equal(decision.blocked.find((b) => b.id === "A:implement").code, "capacity");
  assert.ok(decision.admitted.some((a) => a.id === "B:prep"));

  const legacy = job({ state: "ready", phase: "ready" });
  const workerDone = job({ state: "ready", phase: "implement", worker_attempts: [{}] });
  assert.deepEqual(lib.legacyReadyJobs([legacy, workerDone]).map((j) => j.id), ["F-1:implement"]);
  assert.deepEqual(lib.legacyReadyJobs([workerDone]), []);
});

test("provider funds pause stops every admission; red main stops landings only", () => {
  const queued = job({ id: "A:implement" });
  const ready = job({ id: "B:ready", feature: "B", phase: "ready", state: "ready" });
  const funds = lib.admission([queued, ready], ctx({ pause: { reason: "provider_funds" } }));
  assert.equal(funds.admitted.length, 0);
  assert.ok(funds.blocked.every((b) => b.code === "provider_funds"));

  const red = lib.admission([queued, ready], ctx({ pause: { reason: "red_main", detail: "sha" } }));
  assert.ok(red.admitted.some((a) => a.id === "A:implement"));
  assert.equal(red.blocked.find((b) => b.id === "B:ready").code, "red_main");
});

test("an operator pause (or any unrecognised reason) stops every admission and is named", () => {
  const queued = job({ id: "A:implement" });
  const ready = job({ id: "B:ready", feature: "B", phase: "ready", state: "ready" });
  const operator = lib.admission(
    [queued, ready],
    ctx({ pause: { reason: "operator", detail: "paused from the tab" } })
  );
  assert.equal(operator.admitted.length, 0);
  assert.ok(operator.blocked.every((b) => b.code === "paused"));
  assert.equal(operator.blocked.find((b) => b.id === "A:implement").reason, "paused from the tab");

  const unknown = lib.admission([queued], ctx({ pause: { reason: "something-new" } }));
  assert.equal(unknown.blocked[0].code, "paused");
  assert.equal(lib.isOperatorPause({ reason: "operator" }), true);
  assert.equal(lib.isOperatorPause({ reason: "red_main" }), false);
  assert.equal(lib.isOperatorPause(null), false);
});

test("AIMD decreases on pressure, cools down, then increases after two healthy ticks", () => {
  const down = lib.aimd({ limit: 2 }, { now: NOW, swapUsedPct: 70 });
  assert.equal(down.action, "decrease");
  assert.equal(down.limit, 1);
  assert.equal(down.cooldownUntil, NOW + lib.DEFAULT_AIMD.cooldownMs);

  const cooled = lib.aimd({ limit: 1, cooldownUntil: NOW + 1000, healthyTicks: 0 }, { now: NOW });
  assert.equal(cooled.action, "hold");
  assert.equal(cooled.healthyTicks, 0);

  const one = lib.aimd({ limit: 1, cooldownUntil: 0, healthyTicks: 0 }, { now: NOW });
  assert.equal(one.action, "hold");
  const two = lib.aimd({ limit: 1, cooldownUntil: 0, healthyTicks: one.healthyTicks }, { now: NOW + 1 });
  assert.equal(two.action, "increase");
  assert.equal(two.limit, 2);
});

test("retry requires a changed hypothesis and quarantines at budget", () => {
  assert.equal(lib.retryDecision(job(), { attempts: 0, hypothesisChanged: false }).action, "refuse");
  const retry = lib.retryDecision(job(), { attempts: 0, hypothesisChanged: true });
  assert.equal(retry.action, "retry");
  assert.equal(retry.delayMs, 30000);
  assert.equal(lib.retryDecision(job(), { attempts: 2, hypothesisChanged: true }).action, "quarantine");
});

test("blockingReason names the exact blocker", () => {
  const ready = job({ id: "F-1:ready", phase: "ready", state: "ready" });
  assert.equal(
    lib.blockingReason(ready, ctx({ pause: { reason: "red_main" } })).code,
    "red_main"
  );
  const dep = job({ id: "F-2:implement", feature: "F-2", dependsOn: ["F-1"] });
  assert.equal(
    lib.blockingReason(dep, ctx({ jobs: [dep], limits: {}, now: NOW })).code,
    "waiting_for_dependency"
  );

  const queued = job({ id: "A:implement" });
  const paused = lib.blockingReason(
    queued,
    ctx({ jobs: [queued], pause: { reason: "operator", detail: "tab" } })
  );
  assert.equal(paused.code, "paused");
  assert.match(paused.sentence, /operator/);
});

test("a ready design job names advance, not the lander", () => {
  const design = job({ id: "F-3:design", feature: "F-3", phase: "design", state: "ready" });
  const impl = job({ id: "F-4:implement", feature: "F-4", phase: "implement", state: "ready" });
  const c = ctx({ jobs: [design, impl], limits: {}, now: NOW });

  const designHit = lib.admission(c.jobs, c).blocked.find((b) => b.id === design.id);
  assert.equal(designHit.code, "ready_to_advance");
  assert.match(designHit.reason, /advance/);

  assert.equal(lib.blockingReason(design, c).code, "ready_to_advance");
  assert.equal(lib.blockingReason(impl, c).code, "ready_to_land");
});

test("dry-run planner is bounded and emits the phase pipeline", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: `F-${i}`, status: "todo", priority: "P3" }));
  const plan = lib.dryRunPlan(rows, { limit: 5 });
  assert.equal(plan.length, 5);
  assert.deepEqual(
    plan[0].phases.map((p) => p.phase),
    ["design", "prep", "implement", "verify", "ready", "land", "deploy", "done"]
  );
  assert.equal(lib.dryRunPlan([{ id: "F-9", status: "archived" }]).length, 0);
});
