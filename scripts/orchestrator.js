#!/usr/bin/env node
"use strict";
/*
 * orchestrator — deterministic control plane for parallel feature work (F-068).
 *
 *   node scripts/orchestrator.js plan [--json]
 *   node scripts/orchestrator.js status [--json]
 *   node scripts/orchestrator.js why <id|feature> [--json]
 *   node scripts/orchestrator.js enqueue --feature <id> --owns "glob, ..." [--contracts "..."]
 *   node scripts/orchestrator.js work --feature <id> [--runtime opencode|agy|auto]
 *   node scripts/orchestrator.js land [--feature <id>] [--dry-run]
 *   node scripts/orchestrator.js pause --reason funds|red-main|capacity|operator [--detail "..."]
 *   node scripts/orchestrator.js resume
 *
 * Exit codes: 0 success/ok, 2 refused/blocked (actionable), 1 technical failure.
 * The feature flag (`enabled` in `.agents/orchestrator.json`, or
 * AGENT_HARNESS_ORCHESTRATOR=1) defaults OFF, so the queue is inert and
 * `finalize` keeps behaving exactly as before until the pilot.
 *
 * Workers enqueue; exactly one lander calls `finalize --defer-archive`, which
 * archives the board row only after CI is green.
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const lib = require("./qa/orchestrator-lib");
const boardLib = require("./qa/board-lib");
const store = require("./qa/orchestrator-store");
const capacityLib = require("./qa/capacity-lib");
const worker = require("./qa/orchestrator-worker");
const featureScaffold = require("./qa/feature-scaffold");
const factoryView = require("./qa/factory-view");

const LAND_TTL_MS = 2 * 60 * 60 * 1000;
const ENV_FLAG = "AGENT_HARNESS_ORCHESTRATOR";

function findRoot(start) {
  let dir = path.resolve(start || process.cwd());
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 20000 });
  return { ok: r.status === 0, out: (r.stdout || "").trim(), err: (r.stderr || "").trim(), status: r.status };
}

function readConfig(root) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, ".agents", "orchestrator.json"), "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function isEnabled(root, config) {
  if (process.env[ENV_FLAG] === "1") return true;
  return !!(config && config.enabled === true);
}

function featureId(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  if (/^f[-_ ]?\d+$/i.test(value)) return value.toUpperCase().replace(/[_\s]/g, "-").replace(/^F-?/, "F-");
  return value.toUpperCase();
}

function handoffFor(root, id) {
  const dir = path.join(root, ".agents", "handoffs");
  try {
    const hit = fs.readdirSync(dir).find((name) => name.toUpperCase() === `${id}.MD`);
    return hit ? path.join(dir, hit) : null;
  } catch {
    return null;
  }
}

function qaPlanFor(root, id) {
  const p = path.join(root, ".agents", "qa-plans", `${id}.md`);
  return fs.existsSync(p) ? p : null;
}

/* Read the canonical board document. A warning line on stdout must not make the
 * sectioned JSON unreadable, so retry once from the first JSON delimiter. */
function parseBoardOutput(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.search(/[\[{]/);
    if (start < 0) return null;
    const end = Math.max(raw.lastIndexOf("}"), raw.lastIndexOf("]"));
    if (end <= start) return null;
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function boardRows(root) {
  try {
    const r = spawnSync(process.execPath, [path.join(root, "scripts", "backlog.js"), "list", "--json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 30000,
    });
    if (r.status !== 0 || !r.stdout) return [];
    return boardLib.parseBoardList(parseBoardOutput(r.stdout));
  } catch {
    return [];
  }
}

/* Board read with an explicit status. `boardRows` collapses a read failure to
 * `[]`, which would render an unreadable board as an empty factory; the view
 * must tell those apart, so it asks for `ok` separately. */
function readBoard(root) {
  try {
    const r = spawnSync(process.execPath, [path.join(root, "scripts", "backlog.js"), "list", "--json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 30000,
    });
    if (r.status !== 0 || !r.stdout) return { rows: [], ok: false };
    const doc = parseBoardOutput(r.stdout);
    if (!doc) return { rows: [], ok: false };
    return { rows: boardLib.parseBoardList(doc), ok: true };
  } catch {
    return { rows: [], ok: false };
  }
}

function capacityContext(root, pending) {
  try {
    const sample = capacityLib.sample(root);
    const ev = capacityLib.evaluate(sample, pending ? { pendingHeavy: 1 } : {});
    return { ok: ev.ok, reasons: ev.reasons, warnings: ev.warnings, sample };
  } catch (err) {
    return { ok: true, reasons: [], warnings: [`capacity sample unavailable: ${err.message}`], sample: null };
  }
}

function lockContext(root) {
  const rec = store.readLandLock(root);
  if (!rec) return { held: false, holder: null };
  const status = store.landLockStatus(rec);
  return { held: status.live, holder: rec.holder || "unknown", feature: rec.feature || null, status };
}

function schedulerContext(root) {
  const state = store.readState(root);
  const jobs = Object.values(state.jobs);
  return {
    jobs,
    pause: state.paused,
    limits: readConfig(root).limits || {},
    capacity: capacityContext(root),
    heavyLock: lockContext(root),
    now: Date.now(),
  };
}

function print(obj, asJson) {
  if (asJson) console.log(JSON.stringify(obj, null, 2));
  else console.log(JSON.stringify(obj, null, 2));
}

function usage() {
  console.log(
    "orchestrator — resource-aware parallel feature control plane (F-068)\n\n" +
      "  plan [--json]                 dry-run: phase pipeline for board rows\n" +
      "  status [--json]               queue, lander lease, pause, capacity\n" +
      "  view [--json] [--watch]       read-only factory board: stations, attention, 7d health\n" +
      "  why <id|feature> [--json]     one reason code + sentence\n" +
      "  take --feature <id> [--worktree path] [--slug s] [--risk low|high]\n" +
      "                                 claim the row, create worktree, scaffold docs, enqueue design\n" +
      "  check --feature <id> [--json] read-only readiness: worktree/docs/QA/owned\n" +
      "  enqueue --feature <id> --owns \"glob, ...\" [--contracts \"...\"] [--worktree path] [--phase design]\n" +
      "                                 validate + journal a queued job\n" +
      "  advance [--feature <id>] [--dry-run]  create the next phase job or report what is missing\n" +
      "  approve --feature <id> [--kind plan] [--by who]  record a high-risk plan approval\n" +
      "  run [--feature <id>] [--max-steps N] [--dry-run]  bounded advance/admit/work/land/deploy loop\n" +
      "  deploy --feature <id> [--dry-run]  observe the UAT deploy (production is human-gated)\n" +
      "  admit [--feature <id>] [--dry-run]  queued/retry_wait -> admitted\n" +
      "  scout --feature <id> [--owns \".agents/features/<slug>/**\"]\n" +
      "                                 journal a read-only prep job (light slot)\n" +
      "  work --feature <id> [--runtime opencode|agy|auto]\n" +
      "                                 run one admitted job on a runtime worker\n" +
      "  land [--feature <id>] [--dry-run]  single lander: finalize, CI, archive\n" +
      "  requeue --feature <id>        migrate a legacy ready-enqueue job to queued\n" +
      "  pause --reason funds|red-main|capacity|operator [--detail \"...\"]\n" +
      "  resume\n\n" +
      "Feature flag: enabled in .agents/orchestrator.json (default off) or\n" +
      "AGENT_HARNESS_ORCHESTRATOR=1. Workers never push; only the lander lands."
  );
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--feature") args.feature = argv[++i];
    else if (a === "--owns") args.owns = argv[++i];
    else if (a === "--contracts") args.contracts = argv[++i];
    else if (a === "--depends-on") args.dependsOn = argv[++i];
    else if (a === "--phase") args.phase = argv[++i];
    else if (a === "--priority") args.priority = argv[++i];
    else if (a === "--reason") args.reason = argv[++i];
    else if (a === "--detail") args.detail = argv[++i];
    else if (a === "--runtime") args.runtime = argv[++i];
    else if (a === "--worktree") args.worktree = argv[++i];
    else if (a === "--kind") args.kind = argv[++i];
    else if (a === "--risk") args.risk = argv[++i];
    else if (a === "--slug") args.slug = argv[++i];
    else if (a === "--title") args.title = argv[++i];
    else if (a === "--by") args.by = argv[++i];
    else if (a === "--max-steps") args.maxSteps = Number(argv[++i]);
    else if (a === "--unattended") args.unattended = true;
    else if (a === "--json") args.json = true;
    else if (a === "--watch") args.watch = true;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else args._.push(a);
  }
  return args;
}

function cmdPlan(root, args) {
  const enabled = isEnabled(root, readConfig(root));
  const rows = boardRows(root);
  const planned = lib.dryRunPlan(rows, { limit: 12 });
  if (args.json) return print({ enabled, rows: planned }, true);
  console.log(`orchestrator plan (flag ${enabled ? "ON" : "OFF"}) — ${planned.length} feature(s)\n`);
  for (const row of planned) {
    console.log(`${row.feature} (${row.priority})`);
    console.log(
      "  " +
        row.phases
          .map((p) => `${p.phase}[${p.resource}${p.parallel ? "+" : ""}]`)
          .join(" -> ")
    );
  }
  if (!planned.length) console.log("  (no non-archived board rows visible)");
  return 0;
}

/* Read-only factory view. Every source is read through the store's read paths;
 * the builder never writes, so `view` is safe to run while the factory works. */
function viewSnapshot(root, now) {
  const state = store.readState(root);
  const board = readBoard(root);
  const rec = store.readLandLock(root);
  const status = rec ? store.landLockStatus(rec, { now }) : null;
  return factoryView.buildView({
    rows: board.rows,
    jobs: Object.values(state.jobs),
    pause: state.paused,
    approvals: state.approvals,
    landLock: rec ? { ...rec, live: status.live, status } : null,
    events: store.readEvents(root),
    cost: null,
    now,
    sources: { board: board.ok ? "ok" : "error" },
  });
}

function cmdView(root, args) {
  if (args.watch) return watchView(root, args);
  const view = viewSnapshot(root, Date.now());
  if (args.json) console.log(JSON.stringify(view, null, 2));
  else console.log(factoryView.render(view, { ansi: true }));
  return 0;
}

function watchView(root, args) {
  const draw = () => {
    const view = viewSnapshot(root, Date.now());
    if (args.json) console.log(JSON.stringify(view));
    else process.stdout.write("\u001b[2J\u001b[H" + factoryView.render(view, { ansi: true }) + "\n");
  };
  draw();
  const timer = setInterval(draw, 2000);
  const stop = () => {
    clearInterval(timer);
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return new Promise(() => {});
}

function cmdStatus(root, args) {
  const cfg = readConfig(root);
  const ctx = schedulerContext(root);
  const summary = lib.statusSummary(ctx.jobs, ctx);
  const events = store.readEvents(root, 5);
  const warnings = lib.legacyReadyJobs(ctx.jobs).map((job) => ({
    code: "legacy_ready_job",
    id: job.id,
    feature: job.feature,
    sentence: `${job.id} was enqueued as ready by an older harness; run orchestrator requeue --feature ${job.feature} if no worker completed it`,
  }));
  const payload = {
    enabled: isEnabled(root, cfg),
    paused: ctx.pause,
    lander: ctx.heavyLock.held ? ctx.heavyLock : null,
    counts: summary.counts,
    queue: summary.queue,
    ready: summary.ready,
    warnings,
    scouts: summary.scouts,
    starved: summary.starved,
    capacity: {
      ok: ctx.capacity.ok,
      reasons: ctx.capacity.reasons,
      summary: ctx.capacity.sample ? capacityLib.formatSummary(ctx.capacity.sample) : null,
    },
    lastEvents: events,
  };
  print(payload, args.json);
  return 0;
}

function findJob(ctx, key, phase) {
  if (!key) return null;
  const id = featureId(key);
  const byPhase = (list) => (phase ? list.find((j) => j.phase === phase) : undefined);
  return (
    ctx.jobs.find((j) => j.id === String(key) || j.id === id) ||
    byPhase(ctx.jobs.filter((j) => j.feature === id)) ||
    ctx.jobs.find((j) => j.feature === id) ||
    null
  );
}

function cmdWhy(root, args) {
  const key = args._[0];
  const ctx = schedulerContext(root);
  const job = findJob(ctx, key);
  if (!job) {
    const payload = { id: featureId(key), code: "not_found", sentence: `no job for ${key}` };
    print(payload, args.json);
    return 2;
  }
  const verdict = lib.blockingReason(job, ctx);
  print({ id: job.id, state: job.state, ...verdict }, args.json);
  return 0;
}

/* Phase-aware enqueue preconditions. Design only needs a clean worktree and a
 * handoff (the docs it is about to author do not exist yet); implement needs all
 * four — clean tree, handoff, QA plan and a non-empty owned surface. Validation
 * happens in the target worktree, not whichever checkout ran the command. */
function validateEnqueue(root, id, args = {}, opts = {}) {
  const worktree = path.resolve(opts.worktree || args.worktree || root);
  const phase = opts.phase || args.phase || "implement";
  const design = phase === "design";
  const failures = [];
  /* Intake writes the feature docs before the design job exists, so take must
   * not flag those same paths as pre-existing dirt. Everything else counts. */
  const ignore = (opts.ignore || []).map(lib.normalizePath).filter(Boolean);
  const ignored = (p) =>
    ignore.some((glob) => {
      const base = glob.endsWith("/**") ? glob.slice(0, -3) : null;
      return Boolean(base && (p === base || p.startsWith(base + "/"))) || lib.globMatches(glob, p);
    });
  /* `all` (not `normal`) so a brand-new docs tree reports each file instead of
   * one collapsed parent directory the ignore globs cannot attribute. */
  const dirty = git(worktree, ["status", "--porcelain", "--untracked-files=all"]);
  const dirtyPaths = dirty.ok
    ? dirty.out
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => lib.normalizePath(line.slice(3).replace(/^"|"$/g, "")))
        .filter((p) => p && !ignored(p))
    : [];
  if (!dirty.ok) failures.push(`not a git checkout: ${worktree}`);
  else if (dirtyPaths.length) failures.push(`working tree is not clean (${dirtyPaths.length} path(s))`);
  if (!git(worktree, ["rev-parse", "--verify", "HEAD"]).ok) failures.push("no commit on HEAD");
  if (!handoffFor(worktree, id)) failures.push(`missing handoff .agents/handoffs/${id}.md`);
  if (!design && !qaPlanFor(worktree, id)) failures.push(`missing QA plan .agents/qa-plans/${id}.md`);
  const owned = lib
    .normalizePath(String(args.owns || "").split(",").join("\n"))
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  if (!design && !owned.length) failures.push('missing owned files; pass --owns "glob, ..."');
  if (design && owned.length && !lib.designScopeOk({ owned })) {
    failures.push("design jobs may only write .agents/features/**, .agents/qa-plans/** and .agents/handoffs/**");
  }
  return { failures, owned, worktree, phase };
}

function cmdEnqueue(root, args) {
  const cfg = readConfig(root);
  const enabled = isEnabled(root, cfg);
  const id = featureId(args.feature);
  if (!id) {
    console.error("orchestrator enqueue: --feature <id> is required.");
    return 2;
  }
  const worktree = path.resolve(args.worktree || root);
  const validation = validateEnqueue(root, id, args, { worktree, phase: args.phase || "implement" });
  const branch = git(worktree, ["rev-parse", "--abbrev-ref", "HEAD"]).out;
  const baseSha = git(worktree, ["rev-parse", "--verify", "origin/main"]).out || git(worktree, ["rev-parse", "HEAD"]).out;
  const plan = {
    feature: id,
    phase: args.phase || "implement",
    state: "queued",
    enabled,
    branch,
    worktree,
    owned: validation.owned,
    contracts: lib
      .normalizePath(args.contracts || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
    dependsOn: lib
      .normalizePath(args.dependsOn || "")
      .split(",")
      .map((x) => x.trim().toUpperCase())
      .filter(Boolean),
    priority: args.priority || "P3",
    failures: validation.failures,
  };
  if (args.dryRun) {
    print({ dryRun: true, ...plan }, args.json);
    return validation.failures.length ? 2 : 0;
  }
  if (!enabled) {
    console.error("orchestrator enqueue: flag is OFF (set enabled in .agents/orchestrator.json or AGENT_HARNESS_ORCHESTRATOR=1).");
    return 2;
  }
  const paused = store.readState(root).paused;
  if (paused) {
    console.error(`orchestrator enqueue: scheduler paused (${paused.reason || "paused"})${paused.detail ? ` — ${paused.detail}` : ""}.`);
    return 2;
  }
  if (validation.failures.length) {
    for (const f of validation.failures) console.error(`  - ${f}`);
    return 2;
  }
  const design = plan.phase === "design";
  const { job, created } = store.createJob(
    root,
    {
      feature: id,
      phase: plan.phase,
      state: "queued",
      priority: plan.priority,
      branch,
      worktree,
      baseSha,
      owned: plan.owned,
      contracts: plan.contracts,
      dependsOn: plan.dependsOn,
      worker: design ? "design" : undefined,
      risk: args.risk || null,
      steps: design ? lib.designSteps(args.risk || "low") : null,
      step: design ? 0 : 0,
    },
    { now: Date.now() }
  );
  print({ created, job }, args.json);
  return 0;
}

/* Resolve the feature-doc write surface for a scout. The slug is not derivable
 * from the id alone, so prefer the folder whose meta.json names the feature and
 * fall back to the lower-cased id. */
function featureDocsGlob(root, id) {
  const base = path.join(root, ".agents", "features");
  try {
    for (const name of fs.readdirSync(base)) {
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(base, name, "meta.json"), "utf8"));
        const value = String(meta.id || meta.feature || "").toUpperCase();
        if (value === id) return `.agents/features/${name}/**`;
      } catch {
        /* not a feature folder */
      }
    }
  } catch {
    /* no features dir yet */
  }
  return `.agents/features/${id.toLowerCase()}/**`;
}

function cmdScout(root, args) {
  const cfg = readConfig(root);
  const enabled = isEnabled(root, cfg);
  const id = featureId(args.feature);
  if (!id) {
    console.error("orchestrator scout: --feature <id> is required.");
    return 2;
  }
  const owned = (
    args.owns
      ? lib.normalizePath(args.owns).split(",")
      : [featureDocsGlob(root, id)]
  )
    .map((x) => x.trim())
    .filter(Boolean);
  const plan = {
    feature: id,
    worker: "scout",
    phase: "prep",
    state: "queued",
    readOnly: true,
    writes: "feature docs",
    artifacts: owned,
    owned,
    priority: args.priority || "P3",
    enabled,
  };
  if (!lib.scoutScopeOk(plan)) {
    console.error("orchestrator scout: a scout may only write feature docs (.agents/features/**).");
    return 2;
  }
  if (args.dryRun) {
    print({ dryRun: true, ...plan }, args.json);
    return 0;
  }
  if (!enabled) {
    console.error("orchestrator scout: flag is OFF (set enabled in .agents/orchestrator.json or AGENT_HARNESS_ORCHESTRATOR=1).");
    return 2;
  }
  const { job, created } = store.createJob(
    root,
    {
      feature: id,
      phase: "prep",
      state: "queued",
      priority: plan.priority,
      worker: "scout",
      readOnly: true,
      writes: "feature docs",
      artifacts: owned,
      owned,
    },
    { now: Date.now() }
  );
  print({ created, job }, args.json);
  return 0;
}

/* --------------------------------------------------------------- intake */

/* Feature slug: prefer the folder whose meta.json names the feature, else the
 * lower-cased id. Pure read of the feature tree. */
function featureSlug(root, id, args = {}) {
  if (args.slug) return String(args.slug);
  const match = featureDocsGlob(root, id).match(/features\/([^/]+)\//);
  return match ? match[1] : id.toLowerCase();
}

/* Which design artifacts exist in the worktree. `nextPhase` consumes this map. */
function designArtifacts(root, id, slug) {
  const base = path.join(root, ".agents", "features", slug);
  return {
    product: fs.existsSync(path.join(base, "intent.md")),
    scope: fs.existsSync(path.join(base, "scope.md")),
    plan: fs.existsSync(path.join(base, "plan.md")),
    tests: fs.existsSync(path.join(base, "tests.md")),
    qa: fs.existsSync(path.join(root, ".agents", "qa-plans", `${id}.md`)),
  };
}

/* Derive the implement write surface from the plan's owned table. Backticked
 * repo paths outside `.agents/` are the owned files; `--owns` overrides. */
function deriveOwned(root, id, slug, args = {}) {
  if (args.owns) {
    return String(args.owns)
      .split(",")
      .map((x) => lib.normalizePath(x))
      .filter(Boolean);
  }
  try {
    const plan = fs.readFileSync(path.join(root, ".agents", "features", slug, "plan.md"), "utf8");
    const seen = new Set();
    for (const m of plan.matchAll(/`([^`]+\/[^`]*)`/g)) {
      const p = lib.normalizePath(m[1]);
      if (!p || p.startsWith(".agents/") || p.includes("://") || p.includes(" ")) continue;
      seen.add(p);
    }
    return [...seen];
  } catch {
    return [];
  }
}

/* Create or reuse the feature worktree. Default path is a sibling
 * `.worktrees/<repo>/<id>` checked out from origin/main (fallback HEAD). */
function ensureWorktree(root, id, opts = {}) {
  if (opts.worktree) {
    const dir = path.resolve(root, opts.worktree);
    return { path: dir, branch: git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]).out || null, created: false };
  }
  const dir = path.join(path.dirname(root), ".worktrees", path.basename(root), id.toLowerCase());
  if (fs.existsSync(path.join(dir, ".git"))) {
    return { path: dir, branch: git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]).out || null, created: false };
  }
  const branch = `f-${(id.match(/\d+/) || [id.toLowerCase()])[0]}`;
  const ref = git(root, ["rev-parse", "--verify", "origin/main"]).ok ? "origin/main" : "HEAD";
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  let r = git(root, ["worktree", "add", "-b", branch, dir, ref]);
  if (!r.ok && /already exists/i.test(r.err)) r = git(root, ["worktree", "add", dir, branch]);
  return { path: dir, branch, created: r.ok, error: r.ok ? null : r.err || "git worktree add failed" };
}

function writeHandoff(root, id) {
  const file = path.join(root, ".agents", "handoffs", `${id}.md`);
  if (fs.existsSync(file)) return { path: file, created: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `# ${id} — handoff\n\n## Completed\n\n- intake: worktree + doc scaffold (` +
      "orchestrator take)\n\n## Next action\n\n- design worker: fill intent -> scope (high risk) -> plan -> QA plan\n",
    "utf8"
  );
  return { path: file, created: true };
}

/* Claim the board row through the canonical board CLI. Never hand-edit it. */
function claimRow(root, id) {
  const cli = path.join(root, "scripts", "backlog.js");
  if (!fs.existsSync(cli)) return { ok: false, code: "board_cli_missing", reason: "scripts/backlog.js not found" };
  const r = spawnSync(process.execPath, [cli, "take", id, "--handoff", `.agents/handoffs/${id}.md`], {
    cwd: root,
    encoding: "utf8",
    timeout: 30000,
  });
  return { ok: r.status === 0, code: r.status === 0 ? "ok" : "board_take_failed", reason: (r.stderr || r.stdout || "").trim() };
}

function cmdTake(root, args) {
  const cfg = readConfig(root);
  const enabled = isEnabled(root, cfg);
  const id = featureId(args.feature);
  if (!id) {
    console.error("orchestrator take: --feature <id> is required.");
    return 2;
  }
  const rows = boardRows(root);
  const row = rows.find((r) => String(r.id || "").toUpperCase() === id);
  if (!row) {
    console.error(`orchestrator take: ${id} is not an eligible board row (missing, archived or frozen).`);
    return 2;
  }
  const byFeature = new Map();
  for (const job of Object.values(store.readState(root).jobs)) byFeature.set(job.feature, job);
  const blocked = lib.dependencyBlocked({ dependsOn: lib.asList ? lib.asList(row.dependsOn) : row.dependsOn }, byFeature);
  if (blocked.length) {
    console.error(`orchestrator take: ${id} waits for ${blocked.join(", ")}.`);
    return 2;
  }
  const slug = featureSlug(root, id, args);
  const risk = args.risk || String(row.risk || "low").toLowerCase();
  const kind = args.kind || row.kind || "feature";
  const steps = lib.designSteps(risk);
  const docsOwned = [`.agents/features/${slug}/**`, `.agents/qa-plans/${id}.md`, `.agents/handoffs/${id}.md`];
  const plan = { feature: id, slug, risk, kind, steps, worktree: args.worktree || null, docs: docsOwned };
  if (args.dryRun) {
    print({ dryRun: true, enabled, ...plan }, args.json);
    return 0;
  }
  if (!enabled) {
    console.error("orchestrator take: flag is OFF (set enabled in .agents/orchestrator.json or AGENT_HARNESS_ORCHESTRATOR=1).");
    return 2;
  }
  const paused = store.readState(root).paused;
  if (paused) {
    console.error(`orchestrator take: scheduler paused (${paused.reason || "paused"})${paused.detail ? ` — ${paused.detail}` : ""}.`);
    return 2;
  }
  const wt = ensureWorktree(root, id, { worktree: args.worktree });
  if (!fs.existsSync(wt.path)) {
    console.error(`orchestrator take: could not create worktree ${wt.path}${wt.error ? ` — ${wt.error}` : ""}.`);
    return 1;
  }
  featureScaffold.scaffold(wt.path, { id, slug, title: args.title || row.task || "", risk, kind });
  const handoff = writeHandoff(wt.path, id);
  const validation = validateEnqueue(
    root,
    id,
    { owns: docsOwned.join(",") },
    { worktree: wt.path, phase: "design", ignore: docsOwned }
  );
  if (validation.failures.length) {
    console.error(`orchestrator take: ${validation.failures.join("; ")}.`);
    print({ taken: false, feature: id, worktree: wt.path, failures: validation.failures }, args.json);
    return 2;
  }
  const claim = claimRow(root, id);
  if (!claim.ok) console.error(`orchestrator take: board claim failed (${claim.code})${claim.reason ? ` — ${claim.reason}` : ""}; continuing.`);
  const baseSha = git(wt.path, ["rev-parse", "HEAD"]).out;
  const { job, created } = store.createJob(
    root,
    {
      feature: id,
      phase: "design",
      state: "queued",
      priority: args.priority || row.priority || "P3",
      branch: wt.branch,
      worktree: wt.path,
      baseSha,
      owned: docsOwned,
      worker: "design",
      risk,
      steps,
      step: 0,
    },
    { now: Date.now() }
  );
  print({ taken: true, created, handoff, claim, worktree: wt.path, job }, args.json);
  return 0;
}

/* Read-only readiness report: worktree, handoff, docs, QA plan, owned globs. */
function cmdCheck(root, args) {
  const id = featureId(args.feature);
  if (!id) {
    console.error("orchestrator check: --feature <id> is required.");
    return 2;
  }
  const ctx = schedulerContext(root);
  const job = findJob(ctx, id);
  const worktree = job && job.worktree && fs.existsSync(job.worktree) ? job.worktree : root;
  const slug = featureSlug(worktree, id, args);
  const artifacts = designArtifacts(worktree, id, slug);
  const owned = deriveOwned(worktree, id, slug, args);
  const risk = (job && job.risk) || args.risk || "low";
  const approvals = store.readState(root).approvals || {};
  const clean = git(worktree, ["status", "--porcelain", "--untracked-files=normal"]).out === "";
  const reasons = [];
  if (!clean) reasons.push("worktree_dirty");
  if (!handoffFor(worktree, id)) reasons.push("handoff_missing");
  for (const step of lib.designSteps(risk)) if (!artifacts[step]) reasons.push(`missing_${step}`);
  if (lib.approvalRequired(risk, approvals, id)) reasons.push("approval_required");
  if (!owned.length) reasons.push("missing_owned");
  const payload = {
    feature: id,
    worktree,
    slug,
    risk,
    job: job ? { id: job.id, phase: job.phase, state: job.state } : null,
    clean,
    handoff: Boolean(handoffFor(worktree, id)),
    docs: artifacts,
    qaPlan: artifacts.qa,
    owned,
    implementReady: reasons.length === 0,
    reasons,
  };
  print(payload, args.json);
  return 0;
}

/* Bind the pure phase decision to real files and the journal. One step: create
 * the next job, or report exactly which artifact/approval is missing. */
function advanceOnce(root, args, opts = {}) {
  const cfg = readConfig(root);
  const ctx = schedulerContext(root);
  const state = store.readState(root);
  const focus = args.feature ? featureId(args.feature) : null;
  const jobs = ctx.jobs.filter((j) => !focus || j.feature === focus);
  const actions = [];
  const gate = (cfg.verify && cfg.verify.gate) || "test:quick";

  for (const job of jobs.filter((j) => j.phase === "design" && j.state === "ready")) {
    const wt = job.worktree && fs.existsSync(job.worktree) ? job.worktree : root;
    const slug = featureSlug(wt, job.feature);
    const artifacts = designArtifacts(wt, job.feature, slug);
    const owned = deriveOwned(wt, job.feature, slug);
    const d = lib.nextPhase(job, artifacts, { risk: job.risk, approvals: state.approvals, owned, verify: false });
    if (d.action !== "run" || d.phase !== "implement") {
      actions.push({ id: job.id, ...d });
      continue;
    }
    /* Design artifacts are legitimately uncommitted at the design->implement
     * handoff; ignore the design job's own docs so they don't read as dirt. */
    const v = validateEnqueue(
      wt,
      job.feature,
      { owns: owned.join(",") },
      { worktree: wt, phase: "implement", ignore: job.owned }
    );
    if (v.failures.length) {
      actions.push({ id: job.id, action: "wait", code: "missing_enqueue_precondition", reasons: v.failures });
      continue;
    }
    if (opts.dryRun) {
      actions.push({ id: job.id, action: "run", phase: "implement", dryRun: true });
      continue;
    }
    const created = store.createJob(
      root,
      {
        feature: job.feature,
        phase: "implement",
        state: "queued",
        priority: job.priority,
        worktree: wt,
        branch: job.branch,
        baseSha: job.baseSha,
        owned,
        contracts: job.contracts,
        dependsOn: job.dependsOn,
        risk: job.risk,
      },
      { now: Date.now() }
    );
    store.transitionJob(root, job.id, "done", { code: "design_complete", reason: "implement job created" });
    actions.push({ id: job.id, action: "created", job: created.job.id, created: created.created });
  }

  for (const job of jobs.filter((j) => j.phase === "implement" && j.state === "ready")) {
    if (opts.dryRun) {
      actions.push({ id: job.id, action: "run", phase: "verify", dryRun: true });
      continue;
    }
    const created = store.createJob(
      root,
      {
        feature: job.feature,
        phase: "verify",
        state: "queued",
        priority: job.priority,
        worktree: job.worktree,
        branch: job.branch,
        baseSha: job.baseSha,
        owned: job.owned,
        gate,
      },
      { now: Date.now() }
    );
    actions.push({ id: job.id, action: "created", job: created.job.id, created: created.created });
  }

  for (const job of jobs.filter((j) => j.phase === "verify" && j.state === "ready")) {
    actions.push({ id: job.id, action: "land", feature: job.feature });
  }

  for (const job of jobs.filter((j) => j.state === "landed")) {
    if (!deployEnabled(cfg)) {
      if (!opts.dryRun) store.transitionJob(root, job.id, "done", { code: "deployed", reason: "deploy disabled" });
      actions.push({ id: job.id, action: "done", reason: "deploy disabled" });
      continue;
    }
    if (opts.dryRun) {
      actions.push({ id: job.id, action: "run", phase: "deploy", dryRun: true });
      continue;
    }
    const created = store.createJob(
      root,
      {
        feature: job.feature,
        phase: "deploy",
        state: "queued",
        priority: job.priority,
        worktree: job.worktree,
        landedSha: job.landedSha || null,
        deploy: { target: (cfg.deploy && cfg.deploy.target) || "uat" },
      },
      { now: Date.now() }
    );
    actions.push({ id: job.id, action: "created", job: created.job.id, created: created.created });
  }

  for (const job of jobs.filter((j) => j.phase === "deploy" && j.state === "ready")) {
    if (!opts.dryRun) store.transitionJob(root, job.id, "done", { code: "deploy_confirmed", reason: "UAT confirmed" });
    actions.push({ id: job.id, action: "done" });
  }

  return { actions, enabled: isEnabled(root, cfg) };
}

function cmdAdvance(root, args) {
  const result = advanceOnce(root, args, { dryRun: Boolean(args.dryRun) });
  print({ dryRun: Boolean(args.dryRun), enabled: result.enabled, actions: result.actions }, args.json || args.dryRun);
  const refused = result.actions.find((a) => a.action === "refuse");
  return refused ? 2 : 0;
}

function cmdApprove(root, args) {
  const cfg = readConfig(root);
  const id = featureId(args.feature);
  if (!id) {
    console.error("orchestrator approve: --feature <id> is required.");
    return 2;
  }
  if (!isEnabled(root, cfg)) {
    console.error("orchestrator approve: flag is OFF (set enabled in .agents/orchestrator.json or AGENT_HARNESS_ORCHESTRATOR=1).");
    return 2;
  }
  const approval = store.recordApproval(root, id, args.kind || "plan", args.by || "operator");
  print({ approved: true, approval }, args.json);
  return 0;
}

/* Deterministic admission step: compute the same decision `status`/`why`
 * observe, then atomically claim only queued/retry_wait jobs. A dry run never
 * writes, so tests and operators can inspect the decision first. */
function cmdAdmit(root, args) {
  const cfg = readConfig(root);
  const enabled = isEnabled(root, cfg);
  const ctx = schedulerContext(root);
  const focus = args.feature ? featureId(args.feature) : null;
  if (focus && !findJob(ctx, focus)) {
    console.error(`orchestrator admit: no job for ${focus}.`);
    return 2;
  }
  const candidates = ctx.jobs.filter((j) => j && ["queued", "retry_wait"].includes(j.state));
  if (focus && !candidates.some((j) => j.feature === focus || j.id === focus)) {
    console.error(`orchestrator admit: ${focus} is not queued or retry_wait.`);
    return 2;
  }
  const decision = lib.admission(ctx.jobs, ctx);
  const candidateIds = new Set(candidates.map((j) => j.id));
  const selected = decision.admitted.filter((item) => candidateIds.has(item.id));
  const blocked = decision.blocked.slice();
  const admitted = selected.map((item) => {
    const job = ctx.jobs.find((j) => j.id === item.id);
    return { id: item.id, feature: job ? job.feature : null, resource: item.resource };
  });
  const payload = { enabled, admitted, blocked, limits: decision.limits };
  if (args.dryRun) {
    print({ dryRun: true, ...payload }, args.json);
    return 0;
  }
  if (!enabled) {
    console.error("orchestrator admit: flag is OFF (set enabled in .agents/orchestrator.json or AGENT_HARNESS_ORCHESTRATOR=1).");
    return 2;
  }
  const pauseReason = (ctx.pause && ctx.pause.reason) || null;
  if (pauseReason) {
    print(payload, args.json);
    console.error(`orchestrator admit: scheduler paused (${pauseReason})${ctx.pause.detail ? ` — ${ctx.pause.detail}` : ""}.`);
    return 2;
  }

  const claimed = [];
  for (const item of selected) {
    const job = ctx.jobs.find((j) => j.id === item.id);
    if (!job) continue;
    if (focus && job.feature !== focus && job.id !== focus) continue;
    const moved = store.transitionJob(root, job.id, "admitted", {
      code: "admit",
      reason: `admission: ${item.resource}`,
    });
    if (moved.ok) {
      claimed.push({ id: job.id, feature: job.feature, resource: item.resource });
    } else {
      blocked.push({ id: job.id, code: moved.code, reason: moved.reason });
    }
  }
  payload.admitted = claimed;
  print(payload, args.json);
  if (!claimed.length && !ctx.capacity.ok) return 2;
  return 0;
}

/* Explicit migration for a job created by harness <= 0.9.5. `ready` is
 * ambiguous (worker-complete looks identical), so this never runs implicitly:
 * the operator names the feature and status warns first. */
function cmdRequeue(root, args) {
  const cfg = readConfig(root);
  const enabled = isEnabled(root, cfg);
  const id = featureId(args.feature);
  if (!id) {
    console.error("orchestrator requeue: --feature <id> is required.");
    return 2;
  }
  const ctx = schedulerContext(root);
  const job = findJob(ctx, id);
  if (!job) {
    console.error(`orchestrator requeue: no job for ${id}.`);
    return 2;
  }
  if (!lib.legacyReadyJobs([job]).length) {
    console.error(
      `orchestrator requeue: ${job.id} is ${job.state}/${job.phase}, not a legacy ready-enqueue job; refusing to reinterpret it.`
    );
    return 2;
  }
  if (args.dryRun) {
    print(
      {
        dryRun: true,
        enabled,
        job: { id: job.id, feature: job.feature, state: job.state, phase: job.phase },
        transitions: ["ready", "retry_wait", "queued"],
      },
      args.json
    );
    return 0;
  }
  if (!enabled) {
    console.error("orchestrator requeue: flag is OFF (set enabled in .agents/orchestrator.json or AGENT_HARNESS_ORCHESTRATOR=1).");
    return 2;
  }
  const first = store.transitionJob(root, job.id, "retry_wait", {
    code: "migration_requeue",
    reason: "legacy ready-enqueue job",
  });
  if (!first.ok) {
    console.error(`orchestrator requeue: ${first.reason}`);
    return 2;
  }
  const second = store.transitionJob(root, job.id, "queued", {
    code: "migration_requeue",
    reason: "ready for a real admission",
  });
  if (!second.ok) {
    console.error(`orchestrator requeue: ${second.reason}`);
    return 2;
  }
  print({ requeued: true, job: second.job }, args.json);
  return 0;
}

/* Only code-bearing phases may land. A design job waits for `advance`; a deploy
 * job is observed after landing, never landed itself. The phase list lives in
 * the scheduler lib so `why` reports the same truth (F-165). */
function deployEnabled(cfg) {
  if (cfg && cfg.deploy === false) return false;
  if (cfg && cfg.deploy && cfg.deploy.enabled === false) return false;
  return true;
}

function chooseLandJob(ctx, feature) {
  const ready = lib.queueOrder(
    ctx.jobs.filter((j) => j.state === "ready" && lib.LANDABLE_PHASES.includes(j.phase))
  );
  if (feature) {
    const id = featureId(feature);
    return ready.find((j) => j.feature === id || j.id === id) || null;
  }
  return ready[0] || null;
}

function cmdLand(root, args) {
  const cfg = readConfig(root);
  const enabled = isEnabled(root, cfg);
  const ctx = schedulerContext(root);
  const job = chooseLandJob(ctx, args.feature);
  if (!job && !args.feature) {
    console.error("orchestrator land: no ready job in the journal (enqueue a feature first).");
    return 2;
  }
  if (!job) {
    console.error(`orchestrator land: no ready job for ${featureId(args.feature)}.`);
    return 2;
  }
  const reconcile = store.reconcileJob(root, job);
  if (args.dryRun) {
    print(
      {
        dryRun: true,
        enabled,
        job: { id: job.id, feature: job.feature, state: job.state, branch: job.branch, worktree: job.worktree },
        lander: lockContext(root),
        reconcile,
        command: `finalize --feature ${job.feature} --defer-archive`,
      },
      args.json
    );
    return 0;
  }
  if (!enabled) {
    console.error("orchestrator land: flag is OFF — finalize directly, or enable the orchestrator for the pilot.");
    return 2;
  }
  if (reconcile.state === "unknown_push") {
    console.error(`orchestrator land: ${reconcile.reason}`);
    return 2;
  }
  const holder = `lander-${process.pid}`;
  const lock = store.acquireLandLock(root, { holder, feature: job.feature }, { ttlMs: LAND_TTL_MS });
  if (!lock.acquired) {
    console.error(`orchestrator land: ${lock.reason}`);
    return 2;
  }
  try {
    if (reconcile.state === "landed") {
      const moved = store.transitionJob(root, job.id, "landed", { code: "reconciled", reason: "already on main" });
      if (moved.ok) store.transitionJob(root, job.id, "done", { code: "reconciled", reason: "archive after CI" });
      console.log(`orchestrator land: ${job.feature} is already on main — reconciled, no replay.`);
      return 0;
    }
    const landing = store.transitionJob(root, job.id, "landing", { code: "land", reason: `lander ${holder}` });
    if (!landing.ok) {
      console.error(`orchestrator land: ${landing.reason}`);
      return 2;
    }
    const wt = job.worktree && fs.existsSync(job.worktree) ? job.worktree : root;
    const finalize = path.join(wt, "scripts", "finalize.js");
    if (!fs.existsSync(finalize)) {
      store.transitionJob(root, job.id, "failed", { code: "missing_finalize", reason: finalize });
      console.error(`orchestrator land: ${finalize} not found.`);
      return 1;
    }
    const r = spawnSync(process.execPath, [finalize, "--feature", job.feature, "--defer-archive"], {
      cwd: wt,
      stdio: "inherit",
    });
    if (r.status === 0) {
      const landedSha = git(wt, ["rev-parse", "HEAD"]).out || null;
      store.transitionJob(root, job.id, "landed", {
        code: "ci_green",
        reason: "finalize landed + CI green",
        landedSha,
      });
      // The sibling implement job is the same change; close it with the land.
      for (const sibling of Object.values(store.readState(root).jobs)) {
        if (sibling.feature === job.feature && sibling.phase === "implement" && sibling.state === "ready") {
          store.transitionJob(root, sibling.id, "landed", { code: "ci_green", reason: "sibling verify landed", landedSha });
          store.transitionJob(root, sibling.id, "done", { code: "archived", reason: "board row archived after CI" });
        }
      }
      if (deployEnabled(readConfig(root))) {
        store.createJob(
          root,
          {
            feature: job.feature,
            phase: "deploy",
            state: "queued",
            priority: job.priority,
            worktree: wt,
            landedSha,
            deploy: { target: (readConfig(root).deploy && readConfig(root).deploy.target) || "uat" },
          },
          { now: Date.now() }
        );
        console.log(`orchestrator land: ${job.feature} landed, CI green; deploy job queued (UAT).`);
      } else {
        store.transitionJob(root, job.id, "done", { code: "archived", reason: "board row archived after CI" });
        console.log(`orchestrator land: ${job.feature} landed, CI green, archived.`);
      }
      return 0;
    }
    store.transitionJob(root, job.id, "failed", { code: "land_failed", reason: `finalize exit ${r.status}` });
    console.error(`orchestrator land: finalize exited ${r.status}; job marked failed, row untouched.`);
    return r.status === 2 ? 2 : 1;
  } finally {
    store.releaseLandLock(root, holder);
  }
}

/* Run one admitted job on the resolved runtime. The flag must be ON, the job
 * must already be admitted, and capacity is sampled immediately before the
 * single-flight `admitted -> running` claim. The worker never pushes: exit 0
 * moves the job to `ready` for the single lander, anything else to `failed`. */
async function workJob(root, job, cfg, args = {}) {
  const worktree = job.worktree && fs.existsSync(job.worktree) ? job.worktree : root;
  const runtime = args.runtime || cfg.repair?.agent || "opencode";

  // Verification is deterministic: the declared gate runs, no model is spawned.
  if (job.phase === "verify") {
    const running = store.transitionJob(root, job.id, "running", { code: "verify", reason: `gate ${job.gate || "test:quick"}` });
    if (!running.ok) return { ok: false, code: running.code, reason: running.reason, job };
    const out = await worker.runVerify(root, running.job, { worktree, ...(args.workerOpts || {}) });
    const meta = {
      runtime: "local",
      surface: "deterministic",
      worker: "verifier",
      attempts: Number(job.attempts || 0) + out.attempts.length,
      worker_attempts: [...(job.worker_attempts || []), ...out.attempts],
      last_attempt: out.final,
    };
    if (out.ok) {
      store.transitionJob(root, job.id, "ready", { code: "verify_green", reason: "gate green", ...meta });
      return { ok: true, state: "ready", ...meta, job };
    }
    store.transitionJob(root, job.id, "failed", { code: "verify_failed", reason: out.final.reason, ...meta });
    return { ok: false, state: "failed", reason: out.final.reason, ...meta, job };
  }

  // Design jobs author one artifact per bounded step; the step pointer is
  // journaled before each spawn so a crash resumes at the same author.
  const design = lib.isDesign(job);
  const running = store.transitionJob(root, job.id, "running", {
    code: design ? "design" : "worker",
    reason: `runtime ${runtime}`,
    worker: design ? "design" : "builder",
    runtime,
  });
  if (!running.ok) return { ok: false, code: running.code, reason: running.reason, job };

  const attempts = [];
  let current = running.job;
  if (design) {
    const steps = worker.designStepsFor(running.job);
    for (let i = Number(running.job.step) || 0; i < steps.length; i++) {
      store.updateJob(root, job.id, { step: i, step_name: steps[i] });
      current = { ...running.job, step: i };
      const out = await worker.runWorker(root, current, {
        runtime,
        worktree,
        model: cfg.repair?.model,
        policy: cfg,
        claimed: true,
        ...(args.workerOpts || {}),
      });
      attempts.push(...(out.attempts || []));
      if (!out.ok) {
        const reason = out.refused || (out.final && out.final.reason) || `design step ${steps[i]} failed`;
        store.transitionJob(root, job.id, "failed", {
          code: "worker_failed",
          reason,
          failed_step: steps[i],
          worker_attempts: [...(job.worker_attempts || []), ...attempts],
        });
        return { ok: false, state: "failed", reason, attempts, job: current };
      }
    }
  } else {
    const out = await worker.runWorker(root, running.job, {
      runtime,
      worktree,
      model: cfg.repair?.model,
      policy: cfg,
      claimed: true,
      ...(args.workerOpts || {}),
    });
    attempts.push(...(out.attempts || []));
    if (!out.ok) {
      const reason = out.refused || (out.final && out.final.reason) || "worker failed";
      store.transitionJob(root, job.id, "failed", { code: "worker_failed", reason, worker_attempts: [...(job.worker_attempts || []), ...attempts] });
      return { ok: false, state: "failed", reason, attempts, job: running.job };
    }
  }

  const meta = {
    runtime: design ? "persona" : runtime,
    surface: "headless",
    worker: design ? "design" : "builder",
    attempts: Number(job.attempts || 0) + attempts.length,
    worker_attempts: [...(job.worker_attempts || []), ...attempts],
    last_attempt: attempts[attempts.length - 1] || null,
  };
  store.transitionJob(root, job.id, "ready", { code: "worker_done", reason: "runtime exit 0", ...meta });
  return { ok: true, state: "ready", ...meta, job: current };
}

async function cmdWork(root, args) {
  const cfg = readConfig(root);
  const enabled = isEnabled(root, cfg);
  const id = featureId(args.feature);
  if (!id) {
    console.error("orchestrator work: --feature <id> is required.");
    return 2;
  }
  if (!enabled) {
    console.error("orchestrator work: flag is OFF (set enabled in .agents/orchestrator.json or AGENT_HARNESS_ORCHESTRATOR=1).");
    return 2;
  }
  const paused = store.readState(root).paused;
  if (paused) {
    console.error(`orchestrator work: scheduler paused (${paused.reason || "paused"})${paused.detail ? ` — ${paused.detail}` : ""}.`);
    return 2;
  }
  const ctx = schedulerContext(root);
  const job = findJob(ctx, id, args.phase);
  if (!job) {
    console.error(`orchestrator work: no job for ${id}.`);
    return 2;
  }
  if (job.state !== "admitted") {
    const hint = job.state === "queued" || job.state === "retry_wait" ? " — run orchestrator admit first" : "";
    console.error(`orchestrator work: ${job.id} is ${job.state}, not admitted${hint}.`);
    return 2;
  }
  const capacity = capacityContext(root, true);
  if (!capacity.ok) {
    console.error(`orchestrator work: capacity refused — ${(capacity.reasons && capacity.reasons[0]) || "envelope exhausted"}.`);
    return 2;
  }
  const result = await workJob(root, job, cfg, args);
  print({ ok: result.ok, feature: job.feature, state: result.state, ...result }, args.json);
  return result.ok ? 0 : 2;
}

/* Deploy is observed, never reinvented: UAT only, and a failure pauses the
 * scheduler instead of looping. Production is refused outright. */
async function deployJob(root, job, cfg, opts = {}) {
  const target = (job.deploy && job.deploy.target) || (cfg.deploy && cfg.deploy.target) || "uat";
  if (target !== "uat") {
    // `queued` has no direct `failed` edge; admit first so the refusal is a
    // legal transition and the journal records the human-gate decision.
    const live = store.readState(root).jobs[job.id];
    if (live && live.state === "queued") {
      store.transitionJob(root, job.id, "admitted", { code: "deploy", reason: `inspect target ${target}` });
    }
    store.transitionJob(root, job.id, "failed", {
      code: "deploy_failed",
      reason: `production deploy is human-gated (target ${target})`,
    });
    return { ok: false, code: "deploy_failed", reason: `target ${target} is not allowed` };
  }
  let current = job;
  for (const to of ["admitted", "running", "ready"]) {
    const moved = store.transitionJob(root, current.id, to, { code: "deploy", reason: `UAT ${to}` });
    if (!moved.ok) return { ok: false, code: moved.code, reason: moved.reason };
    current = moved.job;
  }
  if (opts.dryRun) return { ok: true, dryRun: true, target };
  const hygiene = path.join(root, "scripts", "qa", "check-data-hygiene.js");
  if (fs.existsSync(hygiene)) {
    const r = spawnSync(process.execPath, [hygiene, "--env", "uat"], { cwd: root, encoding: "utf8", timeout: 10 * 60 * 1000 });
    if (r.status !== 0) {
      store.transitionJob(root, job.id, "failed", { code: "deploy_failed", reason: `data hygiene failed (${(r.stderr || r.stdout || "").trim().slice(0, 200)})` });
      store.setPause(root, "deploy_failed", "UAT data hygiene failed");
      return { ok: false, code: "deploy_failed", reason: "data hygiene failed" };
    }
  }
  store.transitionJob(root, job.id, "done", { code: "deploy_confirmed", reason: `UAT ${target} confirmed` });
  return { ok: true, target };
}

async function cmdDeploy(root, args) {
  const cfg = readConfig(root);
  const id = featureId(args.feature);
  if (!id) {
    console.error("orchestrator deploy: --feature <id> is required.");
    return 2;
  }
  const ctx = schedulerContext(root);
  const job = ctx.jobs.find((j) => j.feature === id && j.phase === "deploy") || null;
  if (!job) {
    console.error(`orchestrator deploy: no deploy job for ${id}.`);
    return 2;
  }
  if (args.dryRun) {
    print({ dryRun: true, enabled: isEnabled(root, cfg), job: { id: job.id, feature: job.feature, state: job.state }, target: (job.deploy && job.deploy.target) || "uat" }, args.json);
    return 0;
  }
  if (!isEnabled(root, cfg)) {
    console.error("orchestrator deploy: flag is OFF.");
    return 2;
  }
  const res = await deployJob(root, job, cfg);
  print(res, args.json);
  return res.ok ? 0 : 2;
}

/* Bounded resumable loop: advance -> admit -> work -> advance, stopping on an
 * approval, a pause, a quarantine, capacity pressure or --max-steps. A dry run
 * returns the first decision set and writes nothing. */
async function cmdRun(root, args) {
  const cfg = readConfig(root);
  const enabled = isEnabled(root, cfg);
  if (!enabled && !args.dryRun) {
    console.error("orchestrator run: flag is OFF (set enabled in .agents/orchestrator.json or AGENT_HARNESS_ORCHESTRATOR=1).");
    return 2;
  }
  const maxSteps = Number.isFinite(args.maxSteps) && args.maxSteps > 0 ? args.maxSteps : 10;
  if (args.dryRun) {
    const plan = advanceOnce(root, args, { dryRun: true });
    print({ dryRun: true, enabled, actions: plan.actions }, args.json);
    return 0;
  }
  const log = [];
  for (let step = 0; step < maxSteps; step++) {
    const ctx = schedulerContext(root);
    if (ctx.pause && ctx.pause.reason) {
      log.push({ step, action: "stop", code: "paused", reason: ctx.pause.reason });
      break;
    }
    const plan = advanceOnce(root, args, { dryRun: false });
    log.push({ step, advance: plan.actions });
    const decisions = lib.admission(ctx.jobs, ctx);
    const admitted = decisions.admitted.filter((a) => {
      const job = ctx.jobs.find((j) => j.id === a.id);
      return job && ["queued", "retry_wait"].includes(job.state);
    });
    let progressed = plan.actions.some((a) => ["created", "done"].includes(a.action));
    for (const item of admitted) {
      const job = ctx.jobs.find((j) => j.id === item.id);
      const moved = store.transitionJob(root, job.id, "admitted", { code: "admit", reason: `admission: ${item.resource}` });
      if (!moved.ok) continue;
      const result = await workJob(root, moved.job, cfg, { runtime: args.runtime });
      progressed = true;
      log.push({ step, work: { id: job.id, phase: job.phase, ok: result.ok, state: result.state, reason: result.reason || null } });
      if (!result.ok) return printRun(log, args, 2);
    }
    const landable = schedulerContext(root).jobs.find((j) => j.phase === "verify" && j.state === "ready");
    const deployed = schedulerContext(root).jobs.find((j) => j.phase === "deploy" && j.state === "ready");
    if (landable) {
      progressed = true;
      log.push({ step, land: { feature: landable.feature } });
    } else if (deployed) {
      const res = await deployJob(root, deployed, cfg);
      progressed = true;
      log.push({ step, deploy: { feature: deployed.feature, ok: res.ok } });
      if (!res.ok) return printRun(log, args, 2);
    }
    const approval = plan.actions.find((a) => a.code === "approval_required");
    if (approval) {
      log.push({ step, action: "stop", code: "approval_required" });
      break;
    }
    if (!progressed) break;
  }
  return printRun(log, args, 0);
}

function printRun(log, args, code) {
  print({ steps: log.length, log }, args.json);
  return code;
}

function cmdPause(root, args) {
  const map = { funds: "provider_funds", "red-main": "red_main", capacity: "capacity", operator: "operator" };
  const reason = map[args.reason];
  if (!reason) {
    console.error("orchestrator pause: --reason funds|red-main|capacity|operator");
    return 2;
  }
  const paused = store.setPause(root, reason, args.detail || null);
  print({ paused }, args.json);
  return 0;
}

function cmdResume(root, args) {
  const paused = store.setPause(root, null, null);
  print({ paused }, args.json);
  return 0;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args._.length) {
    usage();
    return args.help ? 0 : 2;
  }
  const found = findRoot(process.cwd());
  if (!found) {
    console.error("orchestrator: no git repository found.");
    return 1;
  }
  const root = store.controlRoot(found);
  const cmd = args._.shift();
  switch (cmd) {
    case "plan":
      return cmdPlan(root, args);
    case "status":
      return cmdStatus(root, args);
    case "view":
      return cmdView(root, args);
    case "why":
      return cmdWhy(root, args);
    case "take":
      return cmdTake(root, args);
    case "check":
      return cmdCheck(root, args);
    case "enqueue":
      return cmdEnqueue(root, args);
    case "advance":
      return cmdAdvance(root, args);
    case "approve":
      return cmdApprove(root, args);
    case "scout":
      return cmdScout(root, args);
    case "admit":
      return cmdAdmit(root, args);
    case "requeue":
      return cmdRequeue(root, args);
    case "work":
      return cmdWork(root, args);
    case "run":
      return cmdRun(root, args);
    case "deploy":
      return cmdDeploy(root, args);
    case "land":
      return cmdLand(root, args);
    case "pause":
      return cmdPause(root, args);
    case "resume":
      return cmdResume(root, args);
    default:
      console.error(`orchestrator: unknown command "${cmd}".`);
      usage();
      return 2;
  }
}

if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error("orchestrator: " + (err && err.message ? err.message : err));
      process.exitCode = 1;
    });
}

module.exports = {
  featureId,
  findRoot,
  readConfig,
  isEnabled,
  validateEnqueue,
  featureDocsGlob,
  featureSlug,
  designArtifacts,
  deriveOwned,
  ensureWorktree,
  parseBoardOutput,
  boardRows,
  readBoard,
  cmdView,
  chooseLandJob,
  advanceOnce,
  deployEnabled,
  cmdTake,
  cmdCheck,
  cmdAdvance,
  cmdApprove,
  cmdAdmit,
  cmdRequeue,
  cmdWork,
  cmdRun,
  cmdDeploy,
};
