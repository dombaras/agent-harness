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
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const lib = require("./qa/orchestrator-lib");
const boardLib = require("./qa/board-lib");
const store = require("./qa/orchestrator-store");
const capacityLib = require("./qa/capacity-lib");
const worker = require("./qa/orchestrator-worker");
const verifier = require("./qa/orchestrator-verify");
const preflight = require("./qa/orchestrator-preflight");
const artifactVerify = require("./qa/artifact-verify-lib");
const featureScaffold = require("./qa/feature-scaffold");
const factoryView = require("./qa/factory-view");
const dispatchTier = require("./qa/dispatch-tier");
const lease = require("./qa/lease-lib");
const runtimeLib = require("./qa/runtime-invocation-lib");

const LAND_TTL_MS = 2 * 60 * 60 * 1000;
const ENV_FLAG = "AGENT_HARNESS_ORCHESTRATOR";
const MAX_REPAIR_ATTEMPTS = 2;
const MAX_VERIFY_REPAIR_CYCLES = 2;
const MAX_CONFLICT_REPAIR = 1;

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
  return { ok: r.status === 0, out: (r.stdout || "").trim(), raw: r.stdout || "", err: (r.stderr || "").trim(), status: r.status };
}

function porcelainPaths(rawText) {
  const out = [];
  for (const raw of String(rawText || "").split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const p = raw.slice(3).replace(/^"|"$/g, "").trim();
    if (p) out.push(lib.normalizePath(p));
  }
  return out;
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

function readBoardOnce(root) {
  try {
    const r = spawnSync(process.execPath, [path.join(root, "scripts", "backlog.js"), "list", "--json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 30000,
    });
    if (r.status !== 0 || !r.stdout) {
      return { rows: [], allRows: [], ok: false, code: "board_read_failed", reason: (r.stderr || r.stdout || `exit ${r.status}`).trim() };
    }
    const doc = parseBoardOutput(r.stdout);
    if (!doc) return { rows: [], allRows: [], ok: false, code: "board_read_failed", reason: "unreadable board output" };
    return {
      rows: boardLib.parseBoardList(doc),
      allRows: boardLib.parseBoardList(doc, { includeArchive: true, includeFrozen: true }),
      ok: true,
    };
  } catch (err) {
    return { rows: [], allRows: [], ok: false, code: "board_read_failed", reason: err.message };
  }
}

/* Board read with an explicit status and one retry on a transient failure. */
function readBoard(root, opts = {}) {
  const attempts = Number.isInteger(opts.attempts) ? Math.max(1, opts.attempts) : 2;
  let last = null;
  for (let i = 0; i < attempts; i++) {
    last = readBoardOnce(root);
    if (last.ok) return last;
  }
  return last || { rows: [], allRows: [], ok: false, code: "board_read_failed", reason: "no board read" };
}

function boardRows(root) {
  const res = readBoard(root);
  return res.ok ? res.rows : [];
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

function heavyLockContext(root) {
  try {
    const rec = capacityLib.readLock();
    if (!rec) return { held: false, holder: null, feature: null };
    const env = capacityLib.readEnvelope ? capacityLib.readEnvelope(root) : {};
    if (capacityLib.lockIsStale(rec, env && env.heavyLockTtlMinutes)) return { held: false, holder: null, feature: null };
    const members = capacityLib.lockMembers ? capacityLib.lockMembers(rec) : [];
    return {
      held: true,
      holder: rec.name || (members[0] && members[0].name) || "heavy",
      feature: null,
      members,
    };
  } catch (_) {
    return { held: false, holder: null, feature: null };
  }
}

function schedulerContext(root) {
  const state = store.readState(root);
  const jobs = Object.values(state.jobs);
  return {
    jobs,
    pause: state.paused,
    limits: readConfig(root).limits || {},
    capacity: capacityContext(root),
    heavyLock: heavyLockContext(root),
    landLock: lockContext(root),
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
      "  run [--feature <id>] [--max-steps N] [--unattended] [--daemon [--interval N]] [--dry-run]\n" +
      "                                 bounded or daemon factory loop (auto-intake, verify, auto-land)\n" +
      "  deploy --feature <id> [--dry-run]  observe the UAT deploy (production is human-gated)\n" +
      "  admit [--feature <id>] [--dry-run]  queued/retry_wait -> admitted\n" +
      "  scout --feature <id> [--owns \".agents/features/<slug>/**\"]\n" +
      "                                 journal a read-only prep job (light slot)\n" +
      "  work --feature <id> [--runtime opencode|agy|auto]\n" +
      "                                 run one admitted job on a runtime worker\n" +
      "  land [--feature <id>] [--dry-run]  single lander: finalize, CI, archive\n" +
      "  requeue --feature <id>        migrate a legacy ready-enqueue job to queued\n" +
      "  retry --feature <id> [--phase p] [--answer \"...\"] [--reason \"...\"] [--immediate]\n" +
      "                                 resume a failed/quarantined job or answer needs_input\n" +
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
    else if (a === "--daemon") args.daemon = true;
    else if (a === "--interval") args.interval = Number(argv[++i]);
    else if (a === "--answer") args.answer = argv[++i];
    else if (a === "--immediate") args.immediate = true;
    else if (a === "--accept-empty-brief") args.acceptEmptyBrief = true;
    else if (a === "--no-claim") args.noClaim = true;
    else if (a === "--defer-archive") args.deferArchive = true;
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
  const daemonRec = readDaemonLease(root);
  const daemonStatus = daemonRec ? lease.leaseStatus(daemonRec, { now, maxAgeMs: daemonRec.ttlMs || 60 * 1000 }) : null;
  return factoryView.buildView({
    rows: board.rows,
    jobs: Object.values(state.jobs),
    pause: state.paused,
    approvals: state.approvals,
    landLock: rec ? { ...rec, live: status.live, status } : null,
    daemon: daemonRec ? { ...daemonRec, live: daemonStatus.live, status: daemonStatus } : null,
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
    lander: ctx.landLock && ctx.landLock.held ? ctx.landLock : null,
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
    ? porcelainPaths(dirty.raw || dirty.out).filter((p) => p && !ignored(p))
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
  const kind = args.kind || "feature";
  const risk = args.risk || "low";
  const tier = args.tier || (String(risk).toLowerCase() === "high" ? "T3" : "T1");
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
      risk,
      kind,
      tier,
      steps: design ? lib.designSteps(risk, { kind, tier }) : null,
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
  const intent = fs.existsSync(path.join(base, "intent.md"));
  const scope = fs.existsSync(path.join(base, "scope.md"));
  const plan = fs.existsSync(path.join(base, "plan.md"));
  const tests = fs.existsSync(path.join(base, "tests.md"));
  const diagnosis = fs.existsSync(path.join(base, "diagnosis.md"));
  const qa = fs.existsSync(path.join(root, ".agents", "qa-plans", `${id}.md`));
  return {
    product: intent,
    diagnose: diagnosis,
    scope,
    plan,
    tests,
    qa,
    spec: intent && plan && qa,
  };
}

/* Derive the implement write surface from plan.md `## Owned files` (legacy
 * backticked paths outside Read-only as a compatibility fallback); `--owns`
 * overrides. Root-level files are accepted; `..`/absolute/URLs are rejected. */
function deriveOwned(root, id, slug, args = {}) {
  if (args.owns) {
    return String(args.owns)
      .split(",")
      .map((x) => lib.normalizePath(x))
      .filter(Boolean);
  }
  try {
    const plan = fs.readFileSync(path.join(root, ".agents", "features", slug, "plan.md"), "utf8");
    return artifactVerify.parseOwnedFiles(plan);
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

function isRowEligible(row) {
  if (!row || !row.id) return false;
  const section = String(row.section || "").toLowerCase();
  if (section === "archive" || section === "frozen") return false;
  const status = String(row.status || section || "").toLowerCase();
  return !["archived", "frozen", "closed", "done", "shipped", "deleted"].includes(status);
}

function briefTaskOf(row) {
  return String((row && (row.task || row.title)) || "").trim();
}

function hasUsableBrief(row) {
  const task = briefTaskOf(row);
  if (!task) return false;
  if (/^_?TODO:?/i.test(task)) return false;
  if (/^[?\-_\s]+$/.test(task)) return false;
  return true;
}

function classifyRowTier(row, risk) {
  if (row && /^T[0-3]$/i.test(String(row.tier || ""))) return String(row.tier).toUpperCase();
  if (String(risk || "").toLowerCase() === "high") return "T3";
  try {
    const res = dispatchTier.classify({ objective: [row && row.task, row && row.evidence].filter(Boolean).join(" ") });
    if (res && res.tier >= 2) return `T${res.tier}`;
  } catch (_) {
    /* fall through to T1 */
  }
  return "T1";
}

function rowBrief(row, id, { risk, tier, kind }) {
  return {
    title: String((row && (row.title || row.task)) || id),
    task: briefTaskOf(row),
    acceptance: row && (row.evidence || row.acceptance) ? String(row.evidence || row.acceptance) : null,
    risk,
    tier,
    kind,
    capturedAt: Date.now(),
    rowId: id,
    rowStatus: String((row && (row.status || row.section)) || "open"),
  };
}

function worktreeTargetPath(root, id, args) {
  if (args.worktree) return path.resolve(root, args.worktree);
  return path.join(path.dirname(root), ".worktrees", path.basename(root), id.toLowerCase());
}

function precheckExistingWorktree(worktree, docsOwned) {
  if (!fs.existsSync(path.join(worktree, ".git"))) return [];
  const failures = [];
  const dirty = git(worktree, ["status", "--porcelain", "--untracked-files=all"]);
  const ignored = (p) => docsOwned.some((glob) => lib.globMatches(glob, p));
  const dirtyPaths = dirty.ok
    ? porcelainPaths(dirty.raw || dirty.out).filter((p) => p && !ignored(p))
    : [];
  if (!dirty.ok) failures.push(`not a git checkout: ${worktree}`);
  else if (dirtyPaths.length) failures.push(`working tree is not clean (${dirtyPaths.length} path(s))`);
  if (!git(worktree, ["rev-parse", "--verify", "HEAD"]).ok) failures.push("no commit on HEAD");
  return failures;
}

function unclaimRow(root, id) {
  const cli = path.join(root, "scripts", "backlog.js");
  if (!fs.existsSync(cli)) return { ok: false };
  try {
    const r = spawnSync(process.execPath, [cli, "reopen", id, "--reason", "orchestrator take rollback"], {
      cwd: root,
      encoding: "utf8",
      timeout: 30000,
    });
    return { ok: r.status === 0, reason: (r.stderr || r.stdout || "").trim() };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

function takeFeature(root, args = {}) {
  const cfg = readConfig(root);
  const enabled = isEnabled(root, cfg);
  const id = featureId(args.feature);
  if (!id) return { code: 2, error: "orchestrator take: --feature <id> is required." };
  const board = readBoard(root);
  if (!board.ok) {
    return { code: 1, codeName: "board_read_failed", error: `orchestrator take: board read failed (${board.reason || "unknown"})` };
  }
  const row = board.rows.find((r) => String(r.id || "").toUpperCase() === id);
  if (!row || !isRowEligible(row)) {
    return { code: 2, codeName: "row_not_eligible", error: `orchestrator take: ${id} is not an eligible board row (missing, archived or frozen).` };
  }
  const state = store.readState(root);
  const byFeature = new Map();
  for (const job of Object.values(state.jobs)) byFeature.set(job.feature, job);
  const blocked = lib.dependencyBlocked({ dependsOn: lib.asList(row.dependsOn) }, byFeature);
  if (blocked.length) {
    return { code: 2, codeName: "dependency_blocked", error: `orchestrator take: ${id} waits for ${blocked.join(", ")}.` };
  }
  if (!args.acceptEmptyBrief && !hasUsableBrief(row)) {
    return { code: 2, codeName: "empty_brief", error: `orchestrator take: ${id} has an empty brief (use --accept-empty-brief only to override deliberately).` };
  }
  const slug = featureSlug(root, id, args);
  const risk = args.risk || String(row.risk || "low").toLowerCase();
  const kind = args.kind || row.kind || "feature";
  const tier = args.tier || classifyRowTier(row, risk);
  const steps = lib.designSteps(risk, { kind, tier });
  const designMode = steps.every((s) => s === "spec" || s === "diagnose") ? "spec" : "chain";
  const docsOwned = [`.agents/features/${slug}/**`, `.agents/qa-plans/${id}.md`, `.agents/handoffs/${id}.md`];
  const brief = rowBrief(row, id, { risk, tier, kind });
  const briefCheck = runtimeLib.validateJobBrief(brief);
  if (!briefCheck.ok) {
    return {
      code: 2,
      codeName: "invalid_brief",
      error: `orchestrator take: ${id} brief failed schema validation — ${briefCheck.errors.join("; ")}`,
    };
  }
  const plan = { feature: id, slug, risk, kind, tier, steps, designMode, brief, worktree: args.worktree || null, docs: docsOwned };
  if (args.dryRun) {
    return { code: 0, payload: { dryRun: true, enabled, ...plan } };
  }
  if (!enabled) {
    return { code: 2, codeName: "flag_off", error: "orchestrator take: flag is OFF (set enabled in .agents/orchestrator.json or AGENT_HARNESS_ORCHESTRATOR=1)." };
  }
  const paused = state.paused;
  if (paused) {
    return {
      code: 2,
      codeName: "paused",
      error: `orchestrator take: scheduler paused (${paused.reason || "paused"})${paused.detail ? ` — ${paused.detail}` : ""}.`,
    };
  }
  const targetPath = worktreeTargetPath(root, id, args);
  const preFailures = precheckExistingWorktree(targetPath, docsOwned);
  if (preFailures.length) {
    return {
      code: 2,
      codeName: "precondition_failed",
      error: `orchestrator take: ${preFailures.join("; ")}.`,
      payload: { taken: false, feature: id, worktree: targetPath, failures: preFailures },
    };
  }
  const dirtySet = (wtPath) => {
    if (!fs.existsSync(path.join(wtPath, ".git"))) return new Set();
    const st = git(wtPath, ["status", "--porcelain", "--untracked-files=all"]);
    if (!st.ok) return new Set();
    return new Set(porcelainPaths(st.raw || st.out));
  };
  const preClaimDirty = new Set(dirtySet(targetPath));
  let claim = { ok: true, code: "skipped" };
  if (!args.noClaim) {
    claim = claimRow(root, id);
    if (!claim.ok) {
      return {
        code: 2,
        codeName: "board_take_failed",
        error: `orchestrator take: board claim failed (${claim.code})${claim.reason ? ` — ${claim.reason}` : ""}`,
        payload: { taken: false, feature: id, claim },
      };
    }
  }
  const claimTouched = [...dirtySet(targetPath)].filter((p) => !preClaimDirty.has(p));
  const validationIgnore = [...docsOwned, ...claimTouched];
  const rollback = (result) => {
    if (!args.noClaim && claim.ok) {
      const released = unclaimRow(root, id);
      if (!released.ok) console.error(`orchestrator take: best-effort board unclaim failed${released.reason ? ` — ${released.reason}` : ""}`);
    }
    return result;
  };
  const wt = ensureWorktree(root, id, { worktree: args.worktree });
  if (!fs.existsSync(wt.path)) {
    return rollback({
      code: 1,
      codeName: "worktree_failed",
      error: `orchestrator take: could not create worktree ${wt.path}${wt.error ? ` — ${wt.error}` : ""}.`,
    });
  }
  featureScaffold.scaffold(wt.path, { id, slug, title: args.title || row.task || "", risk, kind });
  const handoff = writeHandoff(wt.path, id);
  const validation = validateEnqueue(
    root,
    id,
    { owns: docsOwned.join(",") },
    { worktree: wt.path, phase: "design", ignore: validationIgnore }
  );
  if (validation.failures.length) {
    return rollback({
      code: 2,
      codeName: "precondition_failed",
      error: `orchestrator take: ${validation.failures.join("; ")}.`,
      payload: { taken: false, feature: id, worktree: wt.path, failures: validation.failures },
    });
  }
  const baseSha = git(wt.path, ["rev-parse", "HEAD"]).out;
  let { job, created } = store.createJob(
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
      slug,
      kind,
      tier,
      designMode,
      brief,
      steps,
      step: 0,
    },
    { now: Date.now() }
  );
  if (created === false && job && !job.brief) {
    const updated = store.updateJob(root, job.id, { brief, kind, tier, designMode, steps: job.steps || steps });
    if (updated.ok) job = updated.job;
  }
  return {
    code: 0,
    payload: { taken: true, created, handoff, claim, worktree: wt.path, job },
  };
}

function cmdTake(root, args) {
  const res = takeFeature(root, args);
  if (res.error) console.error(res.error);
  if (res.payload) print(res.payload, args.json);
  return res.code;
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
  const steps = lib.designSteps(risk, {
    kind: (job && job.kind) || args.kind || "feature",
    tier: (job && (job.tier || job.brief?.tier)) || args.tier,
  });
  for (const step of steps) if (!artifacts[step]) reasons.push(`missing_${step}`);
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
    const d = lib.nextPhase(job, artifacts, {
      risk: job.risk,
      kind: job.kind,
      tier: job.tier || job.brief?.tier,
      approvals: state.approvals,
      owned,
      verify: false,
    });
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
        slug: job.slug || slug,
        kind: job.kind || job.brief?.kind || "feature",
        tier: job.tier || job.brief?.tier || null,
        brief: job.brief || null,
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
        risk: job.risk,
        slug: job.slug,
        kind: job.kind,
        tier: job.tier || job.brief?.tier,
        brief: job.brief || null,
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

function markLanded(root, job, landedSha, opts = {}) {
  const live = store.readState(root).jobs[job.id] || job;
  let current = live;
  if (current.state === "ready") {
    const moved = store.transitionJob(root, job.id, "landing", { code: opts.code || "land", reason: opts.reason || "landing" });
    if (moved.ok) current = moved.job;
  }
  if (current.state === "landing") {
    const moved = store.transitionJob(root, job.id, "landed", {
      code: opts.code || "ci_green",
      reason: opts.reason || "finalize landed + CI green",
      landedSha,
    });
    if (moved.ok) current = moved.job;
  } else if (current.state === "landed") {
    store.updateJob(root, job.id, { landedSha });
  }
  return current;
}

async function rebaseConflictRepair(root, job, cfg, opts = {}) {
  const wt = job.worktree && fs.existsSync(job.worktree) ? job.worktree : root;
  const mainRef = opts.mainRef || "origin/main";
  if (opts.skipRebase) return { ok: true, skipped: true };
  if (!fs.existsSync(path.join(wt, ".git"))) return { ok: true, skipped: true };
  const remotes = git(wt, ["remote"]);
  if (remotes.ok && remotes.out.split(/\r?\n/).includes("origin") && !opts.skipFetch) {
    let f = git(wt, ["fetch", "origin", "main"]);
    if (!f.ok) f = git(wt, ["fetch", "origin", "main"]);
  }
  if (!git(wt, ["rev-parse", "--verify", mainRef]).ok) return { ok: true, skipped: true };
  if (git(wt, ["merge-base", "--is-ancestor", mainRef, "HEAD"]).ok) return { ok: true, upToDate: true };
  const dirty = git(wt, ["status", "--porcelain", "--untracked-files=no"]);
  if (dirty.out) return { ok: true, skipped: "dirty" };
  const r = git(wt, ["rebase", mainRef]);
  if (r.status === 0) {
    return { ok: true, repaired: true, action: "rebase_onto_main", baseSha: git(wt, ["rev-parse", mainRef]).out || null };
  }
  const conflictsRes = git(wt, ["diff", "--name-only", "--diff-filter=U"]);
  const conflicts = conflictsRes.ok ? conflictsRes.out.split(/\r?\n/).filter(Boolean) : [];
  const owned = lib.asList(job.owned);
  const allowed =
    conflicts.length > 0 &&
    conflicts.every(
      (p) =>
        owned.some((g) => lib.globMatches(g, p)) &&
        !lib.isHardcodedT3Path(p, { featureId: job.feature })
    );
  if (!allowed) {
    git(wt, ["rebase", "--abort"]);
    return {
      ok: false,
      code: "rebase_conflict",
      conflicts,
      reason: `rebase conflict outside owned surface: ${conflicts.join(", ") || "unknown"}`,
    };
  }
  for (let attempt = 0; attempt < MAX_CONFLICT_REPAIR; attempt++) {
    const repairJob = { ...job, phase: "implement", worker: "builder", state: "running" };
    const prompt = worker.repairPrompt(repairJob, {
      gateFailure: `Resolve the git rebase conflict markers in these owned files: ${conflicts.join(", ")}. Do not touch other files.`,
      gateCommand: "git rebase",
    });
    const out = await worker.runWorker(root, repairJob, {
      runtime: cfg.repair?.agent || "opencode",
      worktree: wt,
      model: cfg.repair?.model,
      policy: cfg,
      claimed: true,
      prompt,
      ...(opts.workerOpts || {}),
    });
    if (!out.ok) {
      git(wt, ["rebase", "--abort"]);
      return { ok: false, code: "conflict_repair_failed", conflicts, reason: out.final?.reason || out.refused || "conflict repair failed" };
    }
    const markers = [];
    for (const p of conflicts) {
      const abs = path.join(wt, p);
      if (fs.existsSync(abs) && /^(<<<<<<<|=======$|>>>>>>>)/m.test(fs.readFileSync(abs, "utf8"))) markers.push(p);
    }
    if (markers.length) {
      git(wt, ["rebase", "--abort"]);
      return { ok: false, code: "conflict_markers_remain", conflicts: markers };
    }
    git(wt, ["add", "--", ...conflicts]);
    const cont = spawnSync("git", ["rebase", "--continue"], {
      cwd: wt,
      encoding: "utf8",
      timeout: 60000,
      env: { ...process.env, GIT_EDITOR: "true" },
    });
    if (cont.status !== 0) {
      git(wt, ["rebase", "--abort"]);
      return { ok: false, code: "rebase_continue_failed", conflicts, reason: (cont.stderr || "").trim() };
    }
    const newBase = git(wt, ["rev-parse", mainRef]).out || null;
    const v = verifier.verifyImplement(wt, repairJob, { baseSha: newBase });
    if (!v.ok || v.policyViolation) {
      return { ok: false, code: "conflict_verify_failed", conflicts, verifier: v };
    }
    const gate = await worker.runVerify(root, job, { worktree: wt, ...(opts.workerOpts || {}) });
    if (!gate.ok) {
      return { ok: false, code: "conflict_gate_failed", conflicts, output: gate.outputTail };
    }
    return { ok: true, repaired: true, conflicts, baseSha: newBase };
  }
  git(wt, ["rebase", "--abort"]);
  return { ok: false, code: "rebase_conflict", conflicts };
}

async function landJob(root, job, cfg, opts = {}) {
  const reconcile = store.reconcileJob(root, job);
  if (reconcile.state === "unknown_push") {
    return { ok: false, code: "unknown_push", reason: reconcile.reason, exitCode: 2 };
  }
  const holder = `lander-${process.pid}`;
  const lock = store.acquireLandLock(root, { holder, feature: job.feature }, { ttlMs: LAND_TTL_MS });
  if (!lock.acquired) {
    return { ok: false, code: lock.code || "lander_held", reason: lock.reason, exitCode: 2 };
  }
  try {
    if (reconcile.state === "landed") {
      const current = markLanded(root, job, job.landedSha || git(job.worktree || root, ["rev-parse", "HEAD"]).out || null, {
        code: "reconciled",
        reason: "already on main",
      });
      if (current.state === "landed") {
        store.transitionJob(root, job.id, "done", { code: "reconciled", reason: "archive after CI" });
      }
      return { ok: true, state: "landed", reconciled: true, job: current };
    }
    const live = store.readState(root).jobs[job.id] || job;
    let landing = { ok: true, job: live };
    if (live.state !== "landing") {
      landing = store.transitionJob(root, job.id, "landing", { code: "land", reason: `lander ${holder}` });
      if (!landing.ok) return { ok: false, code: landing.code, reason: landing.reason, exitCode: 2 };
    }
    const wt = job.worktree && fs.existsSync(job.worktree) ? job.worktree : root;
    const pre = await rebaseConflictRepair(root, job, cfg, opts);
    if (!pre.ok) {
      store.transitionJob(root, job.id, "failed", {
        code: pre.code || "rebase_conflict",
        reason: pre.reason || `pre-land rebase failed (${pre.code})`,
        outcome: "rebase_conflict",
        conflicts: pre.conflicts || [],
        verifier: pre.verifier || null,
      });
      return { ok: false, code: pre.code || "rebase_conflict", reason: pre.reason || "rebase conflict", exitCode: 2, job: { ...landing.job, state: "failed" } };
    }
    if (pre.repaired && pre.baseSha) store.updateJob(root, job.id, { baseSha: pre.baseSha });
    const finalize = path.join(wt, "scripts", "finalize.js");
    if (!fs.existsSync(finalize)) {
      store.transitionJob(root, job.id, "failed", { code: "missing_finalize", reason: finalize });
      return { ok: false, code: "missing_finalize", reason: `${finalize} not found`, exitCode: 1 };
    }
    let status = 0;
    if (typeof opts.finalizeRunner === "function") {
      const res = await opts.finalizeRunner({ wt, feature: job.feature, finalize });
      status = typeof res === "number" ? res : res && typeof res.status === "number" ? res.status : res && res.ok ? 0 : 1;
    } else {
      const r = spawnSync(process.execPath, [finalize, "--feature", job.feature, "--defer-archive"], {
        cwd: wt,
        stdio: opts.stdio || "inherit",
      });
      status = r.status;
    }
    if (status === 0) {
      const landedSha = git(wt, ["rev-parse", "HEAD"]).out || null;
      store.transitionJob(root, job.id, "landed", {
        code: "ci_green",
        reason: "finalize landed + CI green",
        landedSha,
        outcome: "landed",
        awaiting_land_approval: false,
        operator_attention: false,
      });
      for (const sibling of Object.values(store.readState(root).jobs)) {
        if (sibling.feature === job.feature && sibling.phase === "implement" && sibling.state === "ready") {
          const moved = store.transitionJob(root, sibling.id, "landing", { code: "ci_green", reason: "sibling verify landed" });
          if (moved.ok) {
            store.transitionJob(root, sibling.id, "landed", { code: "ci_green", reason: "sibling verify landed", landedSha });
            store.transitionJob(root, sibling.id, "done", { code: "archived", reason: "board row archived after CI" });
          }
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
        return { ok: true, state: "landed", landedSha, deployQueued: true, job: { ...landing.job, state: "landed", landedSha } };
      }
      store.transitionJob(root, job.id, "done", { code: "archived", reason: "board row archived after CI" });
      return { ok: true, state: "landed", landedSha, deployQueued: false, archived: true, job: { ...landing.job, state: "done", landedSha } };
    }
    store.transitionJob(root, job.id, "failed", { code: "land_failed", reason: `finalize exit ${status}` });
    return { ok: false, code: "land_failed", reason: `finalize exited ${status}`, exitCode: status === 2 ? 2 : 1 };
  } finally {
    store.releaseLandLock(root, holder);
  }
}

async function cmdLand(root, args) {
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
  const res = await landJob(root, job, cfg, { stdio: "inherit", workerOpts: args.workerOpts });
  if (res.ok) {
    if (res.reconciled) console.log(`orchestrator land: ${job.feature} is already on main — reconciled, no replay.`);
    else if (res.deployQueued) console.log(`orchestrator land: ${job.feature} landed, CI green; deploy job queued (UAT).`);
    else console.log(`orchestrator land: ${job.feature} landed, CI green, archived.`);
    return 0;
  }
  if (res.code === "missing_finalize") console.error(`orchestrator land: ${res.reason}.`);
  else if (res.code === "land_failed") console.error(`orchestrator land: finalize exited ${res.exitCode === 2 ? 2 : 1}; job marked failed, row untouched.`);
  else console.error(`orchestrator land: ${res.reason || res.code}`);
  return res.exitCode || (res.code === "land_failed" ? 1 : 2);
}

function snapshotWorktree(root) {
  const map = new Map();
  const skip = new Set([".git", ".serve", "node_modules"]);
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      if (skip.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        const rel = lib.normalizePath(path.relative(root, abs));
        try {
          const data = fs.readFileSync(abs);
          map.set(rel, crypto.createHash("sha256").update(data).digest("hex"));
        } catch (_) {
          /* raced file */
        }
      }
    }
  };
  walk(root);
  return map;
}

function snapshotDelta(before, after) {
  const paths = new Set([...before.keys(), ...after.keys()]);
  const changed = [];
  for (const p of paths) {
    if (before.get(p) !== after.get(p)) changed.push(p);
  }
  return changed.sort();
}

function worktreeDiffHash(worktree) {
  const hash = crypto.createHash("sha256");
  const head = git(worktree, ["rev-parse", "HEAD"]);
  hash.update(head.out || "");
  const diff = git(worktree, ["diff", "--binary", "HEAD"]);
  hash.update(diff.out || "");
  const status = git(worktree, ["status", "--porcelain", "--untracked-files=all"]);
  const untracked = (status.out || "")
    .split(/\r?\n/)
    .filter((l) => l.startsWith("?? "))
    .map((l) => l.slice(3).replace(/^"|"$/g, ""))
    .sort();
  for (const rel of untracked) {
    try {
      hash.update(rel);
      hash.update(fs.readFileSync(path.join(worktree, rel)));
    } catch (_) {
      /* ignore raced */
    }
  }
  return hash.digest("hex");
}

function ensureRunning(root, job, meta) {
  const live = store.readState(root).jobs[job.id] || job;
  if (live.state === "running") return { ok: true, job: live };
  const moved = store.transitionJob(root, job.id, "running", meta);
  return moved.ok ? moved : { ok: false, code: moved.code, reason: moved.reason, job: moved.job || live };
}

function needsInputPayload(out) {
  const payload = (out && (out.agentResult || out.final?.worker_result || out.final?.agent_result)) || null;
  if (!payload || typeof payload !== "object" || payload.result !== "needs_input") return null;
  const attempted = payload.blocker && Array.isArray(payload.blocker.attempted) ? payload.blocker.attempted : [];
  return attempted.length > 0 ? payload : null;
}

function incompleteNeedsInput(out) {
  const payload = (out && (out.agentResult || out.final?.worker_result || out.final?.agent_result)) || null;
  return Boolean(payload && payload.result === "needs_input" && (!payload.blocker || !Array.isArray(payload.blocker.attempted) || !payload.blocker.attempted.length));
}

function appendHandoffNote(root, job, text) {
  const worktree = job.worktree && fs.existsSync(job.worktree) ? job.worktree : root;
  const file = path.join(worktree, ".agents", "handoffs", `${job.feature}.md`);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const prefix = fs.existsSync(file) ? "\n\n" : `# ${job.feature} — handoff\n\n`;
    fs.appendFileSync(file, `${prefix}${text}\n`, "utf8");
    return file;
  } catch (_) {
    return null;
  }
}

function handleNeedsInput(root, job, payload, extra = {}) {
  const question = (payload.blocker && payload.blocker.question) || payload.evidence || "operator input required";
  const blocker = { ...(payload.blocker || {}), question, attempted: (payload.blocker && payload.blocker.attempted) || [] };
  appendHandoffNote(
    root,
    job,
    `## Needs input — ${new Date().toISOString()}\n- Question: ${question}\n- Attempted: ${blocker.attempted.join(", ")}`
  );
  const meta = {
    ...extra,
    code: "needs_input",
    reason: question,
    blocker,
    operator_attention: true,
    outcome: "needs_input",
  };
  const live = store.readState(root).jobs[job.id] || job;
  const moved = ["running", "admitted"].includes(live.state)
    ? store.transitionJob(root, job.id, "failed", meta)
    : store.updateJob(root, job.id, meta);
  store.appendEvent(root, { type: "needs_input", id: job.id, feature: job.feature, question, attempted: blocker.attempted });
  return { ok: false, state: "failed", code: "needs_input", reason: question, blocker, job: (moved && moved.job) || job, ...extra };
}

function revertPolicyPaths(worktree, failures, changedPaths) {
  const failedPaths = (failures || []).map((f) => f.path).filter(Boolean);
  const paths = [...new Set(failedPaths.length ? failedPaths : changedPaths || [])];
  for (const p of paths) {
    const abs = path.join(worktree, p);
    const tracked = git(worktree, ["ls-files", "--error-unmatch", "--", p]).ok;
    if (tracked) git(worktree, ["checkout", "HEAD", "--", p]);
    else {
      try {
        fs.rmSync(abs, { recursive: true, force: true });
      } catch (_) {
        /* best-effort */
      }
    }
  }
  return paths;
}

function handlePolicyViolation(root, job, worktree, verifyResult, extra = {}) {
  const reverted = revertPolicyPaths(worktree, verifyResult.failures, verifyResult.changedPaths);
  const reason = (verifyResult.failures && verifyResult.failures[0] && verifyResult.failures[0].message) || "policy violation";
  const meta = {
    ...extra,
    code: "policy_violation",
    reason,
    outcome: "policy_violation",
    verifier_failures: verifyResult.failures,
    reverted_paths: reverted,
  };
  const live = store.readState(root).jobs[job.id] || job;
  const moved = ["running", "admitted"].includes(live.state)
    ? store.transitionJob(root, job.id, "quarantined", meta)
    : store.updateJob(root, job.id, meta);
  store.appendEvent(root, {
    type: "policy_violation",
    id: job.id,
    feature: job.feature,
    paths: reverted,
    failures: verifyResult.failures,
  });
  return {
    ok: false,
    state: "quarantined",
    code: "policy_violation",
    reason,
    reverted,
    verifier: verifyResult,
    job: (moved && moved.job) || job,
    ...extra,
  };
}

function handleQuota(root, job, reason, extra = {}) {
  const detail = String(reason || "quota/funds failure");
  store.setPause(root, "provider_funds", detail);
  const live = store.readState(root).jobs[job.id] || job;
  const meta = { ...extra, code: "quota", reason: detail, outcome: "quota", quota: true };
  const moved = ["running", "admitted"].includes(live.state)
    ? store.transitionJob(root, job.id, "failed", meta)
    : store.updateJob(root, job.id, meta);
  return { ok: false, state: "failed", code: "quota", reason: detail, quota: true, job: (moved && moved.job) || job, ...extra };
}

function handleTransient(root, job, reason, extra = {}) {
  const live = store.readState(root).jobs[job.id] || job;
  const decision = lib.retryDecision({ ...live, attempts: Number(live.attempts || 0) }, { hypothesisChanged: true });
  if (decision.action === "retry") {
    const meta = {
      ...extra,
      code: "retry_scheduled",
      reason,
      outcome: "transient",
      attempts: decision.attempt,
      nextAttemptAt: Date.now() + decision.delayMs,
    };
    const moved = ["running", "admitted"].includes(live.state)
      ? store.transitionJob(root, job.id, "retry_wait", meta)
      : store.updateJob(root, job.id, meta);
    return { ok: false, state: "retry_wait", code: "retry_scheduled", reason, retry: decision, job: (moved && moved.job) || job, ...extra };
  }
  const meta = { ...extra, code: decision.code || "retry_budget", reason: reason || decision.reason, outcome: "quarantined" };
  const moved = ["running", "admitted"].includes(live.state)
    ? store.transitionJob(root, job.id, "quarantined", meta)
    : store.updateJob(root, job.id, meta);
  return { ok: false, state: "quarantined", code: meta.code, reason: meta.reason, retry: decision, job: (moved && moved.job) || job, ...extra };
}

function failJob(root, job, code, reason, extra = {}) {
  const live = store.readState(root).jobs[job.id] || job;
  const meta = { ...extra, code, reason, outcome: code };
  const moved = ["running", "admitted"].includes(live.state)
    ? store.transitionJob(root, job.id, "failed", meta)
    : store.updateJob(root, job.id, meta);
  return { ok: false, state: "failed", code, reason, job: (moved && moved.job) || job, ...extra };
}

function traceAttempt(root, job, attempt, extra = {}) {
  try {
    store.writeAttempt(root, job, { ...attempt, ...extra }, { prompt: extra.prompt });
  } catch (_) {
    /* traces are diagnostics, never a blocker */
  }
}

async function workDesignJob(root, job, cfg, args, worktree, pf, runtime) {
  const started = ensureRunning(root, job, {
    code: "design",
    reason: `runtime ${runtime}`,
    worker: "design",
    runtime,
  });
  if (!started.ok) return { ok: false, code: started.code, reason: started.reason, job: started.job || job };
  const steps = worker.designStepsFor(started.job);
  const allAttempts = [];
  let current = started.job;
  for (let i = Number(started.job.step) || 0; i < steps.length; i++) {
    store.updateJob(root, job.id, { step: i, step_name: steps[i] });
    current = { ...current, step: i, step_name: steps[i] };
    let stepDone = false;
    let repairTurn = 0;
    let lastVerify = null;
    let lastPretty = "";
    let lastSessionId = null;
    while (!stepDone) {
      const before = snapshotWorktree(worktree);
      const runOpts = {
        runtime,
        worktree,
        model: cfg.repair?.model,
        policy: cfg,
        claimed: true,
        ...(args.workerOpts || {}),
      };
      if (repairTurn > 0) {
        runOpts.prompt = worker.repairPrompt(current, { verifier: lastVerify, prettyError: lastPretty, worktree });
        if (lastSessionId) runOpts.sessionId = lastSessionId;
      }
      const out = await worker.runWorker(root, current, runOpts);
      if (out.sessionId) lastSessionId = out.sessionId;
      allAttempts.push(...(out.attempts || []));
      for (const att of out.attempts || []) traceAttempt(root, current, att, { step: steps[i], preflight: pf, prompt: runOpts.prompt || "<prompt>" });
      if (out.refused) return failJob(root, current, out.code || "worker_failed", out.refused, { attempts: [...allAttempts] });
      if (out.final?.aborted) return failJob(root, current, "aborted", "kill switch engaged", { attempts: [...allAttempts] });
      if (out.final?.quota) return handleQuota(root, current, out.final.reason || "quota/funds failure", { attempts: [...allAttempts] });
      const after = snapshotWorktree(worktree);
      const changedPaths = snapshotDelta(before, after);
      const stepVerify = verifier.verifyDesignStep(worktree, current, steps[i], {
        changedPaths,
        feature: current.feature,
        slug: current.slug || current.feature.toLowerCase(),
        kind: current.kind || current.brief?.kind,
        risk: current.risk || current.brief?.risk,
        tier: current.tier || current.brief?.tier,
        title: current.brief?.title || "",
      });
      traceAttempt(
        root,
        current,
        {
          id: `verify-${current.id}-${steps[i]}-${Date.now()}`,
          runtime: "deterministic",
          surface: "verifier",
          step: steps[i],
          ok: stepVerify.ok,
          verifier: stepVerify,
        },
        { step: steps[i], preflight: pf }
      );
      if (stepVerify.ok) {
        stepDone = true;
        break;
      }
      if (stepVerify.policyViolation) {
        return handlePolicyViolation(root, current, worktree, stepVerify, { step_name: steps[i], attempts: [...allAttempts] });
      }
      const needs = needsInputPayload(out);
      if (needs) return handleNeedsInput(root, current, needs, { step_name: steps[i], attempts: [...allAttempts] });
      if (out.final?.stalled || out.final?.timed_out) {
        return handleTransient(root, current, out.final.reason || "transient worker failure", { step_name: steps[i], attempts: [...allAttempts] });
      }
      if (repairTurn >= MAX_REPAIR_ATTEMPTS) {
        const reason = `design verifier failed at step ${steps[i]}: ${(stepVerify.failures[0] && stepVerify.failures[0].message) || "red"}`;
        return failJob(root, current, "verification_failed", reason, {
          failed_step: steps[i],
          verifier_failures: stepVerify.failures,
          attempts: [...allAttempts],
          repairs: { ...(current.repairs || {}), design: repairTurn },
        });
      }
      repairTurn++;
      lastVerify = stepVerify;
      lastPretty =
        (out.final?.result_validation && out.final.result_validation.pretty) ||
        (incompleteNeedsInput(out) ? "needs_input rejected: blocker.attempted must list inspected repo files/commands" : "");
      const repairs = { ...(current.repairs || {}), design: repairTurn };
      store.updateJob(root, job.id, { repairs, step: i });
      current = { ...current, repairs };
    }
  }
  const meta = {
    runtime: "persona",
    surface: "headless",
    worker: "design",
    attempts: Number(job.attempts || 0) + allAttempts.length,
    worker_attempts: [...(job.worker_attempts || []), ...allAttempts],
    last_attempt: allAttempts[allAttempts.length - 1] || null,
    outcome: "ready",
  };
  const moved = store.transitionJob(root, job.id, "ready", {
    code: "verifier_green",
    reason: "deterministic design verifier green",
    ...meta,
  });
  return { ok: true, state: "ready", ...meta, job: (moved && moved.job) || current, attempts: allAttempts };
}

async function workImplementJob(root, job, cfg, args, worktree, pf, runtime) {
  const started = ensureRunning(root, job, {
    code: "worker",
    reason: `runtime ${runtime}`,
    worker: "builder",
    runtime,
  });
  if (!started.ok) return { ok: false, code: started.code, reason: started.reason, job: started.job || job };
  let current = started.job;
  const allAttempts = [];
  const baseSha = pf.baseSha || current.baseSha || git(worktree, ["rev-parse", "HEAD"]).out || null;
  let repairTurn = 0;
  let lastVerify = null;
  let lastPretty = "";
  let lastSessionId = null;
  for (;;) {
    const runOpts = {
      runtime,
      worktree,
      model: cfg.repair?.model,
      policy: cfg,
      claimed: true,
      ...(args.workerOpts || {}),
    };
    if (repairTurn > 0) {
      runOpts.prompt = worker.repairPrompt(current, { verifier: lastVerify, prettyError: lastPretty, worktree });
      if (lastSessionId) runOpts.sessionId = lastSessionId;
    }
    const out = await worker.runWorker(root, current, runOpts);
    if (out.sessionId) lastSessionId = out.sessionId;
    allAttempts.push(...(out.attempts || []));
    for (const att of out.attempts || []) traceAttempt(root, current, att, { preflight: pf, prompt: runOpts.prompt || "<prompt>" });
    if (out.refused) return failJob(root, current, out.code || "worker_failed", out.refused, { attempts: [...allAttempts] });
    if (out.final?.aborted) return failJob(root, current, "aborted", "kill switch engaged", { attempts: [...allAttempts] });
    if (out.final?.quota) return handleQuota(root, current, out.final.reason || "quota/funds failure", { attempts: [...allAttempts] });
    const v = verifier.verifyImplement(worktree, current, { baseSha });
    traceAttempt(
      root,
      current,
      {
        id: `verify-${current.id}-implement-${Date.now()}`,
        runtime: "deterministic",
        surface: "verifier",
        ok: v.ok,
        verifier: v,
      },
      { preflight: pf }
    );
    if (v.policyViolation) return handlePolicyViolation(root, current, worktree, v, { baseSha, attempts: [...allAttempts] });
    if (v.ok) {
      const meta = {
        runtime,
        surface: "headless",
        worker: "builder",
        attempts: Number(job.attempts || 0) + allAttempts.length,
        worker_attempts: [...(job.worker_attempts || []), ...allAttempts],
        last_attempt: allAttempts[allAttempts.length - 1] || null,
        verifier: { ok: true, changedPaths: v.changedPaths, effectiveTier: v.effectiveTier },
        effectiveTier: v.effectiveTier,
        outcome: "ready",
        repairs: { ...(current.repairs || {}), implement: repairTurn },
      };
      const moved = store.transitionJob(root, current.id, "ready", {
        code: "verifier_green",
        reason: "deterministic implement verifier green",
        ...meta,
      });
      return { ok: true, state: "ready", ...meta, job: (moved && moved.job) || current, attempts: allAttempts };
    }
    const needs = needsInputPayload(out);
    if (needs) return handleNeedsInput(root, current, needs, { attempts: [...allAttempts] });
    if (out.final?.stalled || out.final?.timed_out) {
      return handleTransient(root, current, out.final.reason || "transient worker failure", { attempts: [...allAttempts] });
    }
    if (repairTurn >= MAX_REPAIR_ATTEMPTS) {
      const reason = `implement verifier failed: ${(v.failures[0] && v.failures[0].message) || "red"}`;
      return failJob(root, current, "verification_failed", reason, {
        verifier_failures: v.failures,
        attempts: [...allAttempts],
        repairs: { ...(current.repairs || {}), implement: repairTurn },
      });
    }
    repairTurn++;
    lastVerify = v;
    lastPretty =
      (out.final?.result_validation && out.final.result_validation.pretty) ||
      (incompleteNeedsInput(out) ? "needs_input rejected: blocker.attempted must list inspected repo files/commands" : "");
    const repairs = { ...(current.repairs || {}), implement: repairTurn };
    store.updateJob(root, current.id, { repairs });
    current = { ...current, repairs };
  }
}

async function workVerifyJob(root, job, cfg, args, worktree, pf) {
  const started = ensureRunning(root, job, { code: "verify", reason: `gate ${job.gate || "test:quick"}` });
  if (!started.ok) return { ok: false, code: started.code, reason: started.reason, job: started.job || job };
  let current = started.job;
  const allAttempts = [];
  const baseSha = pf.baseSha || current.baseSha || null;
  let cycles = 0;
  for (;;) {
    const out = await worker.runVerify(root, current, { worktree, ...(args.workerOpts || {}) });
    allAttempts.push(...(out.attempts || []));
    for (const att of out.attempts || []) traceAttempt(root, current, att, { preflight: pf });
    const metaBase = {
      runtime: "local",
      surface: "deterministic",
      worker: "verifier",
      attempts: Number(job.attempts || 0) + allAttempts.length,
      worker_attempts: [...(job.worker_attempts || []), ...allAttempts],
      last_attempt: out.final || null,
    };
    if (out.ok) {
      const moved = store.transitionJob(root, current.id, "ready", {
        code: "verify_green",
        reason: "gate green",
        outcome: "ready",
        repairs: { ...(current.repairs || {}), verify: cycles },
        ...metaBase,
      });
      return { ok: true, state: "ready", ...metaBase, job: (moved && moved.job) || current, attempts: allAttempts };
    }
    if (cycles >= MAX_VERIFY_REPAIR_CYCLES) {
      const reason = `gate ${current.gate || "test:quick"} failed after ${cycles} repair cycle(s)`;
      return failJob(root, current, "verify_failed", reason, {
        gate_output: out.outputTail,
        attempts: [...allAttempts],
        repairs: { ...(current.repairs || {}), verify: cycles },
        ...metaBase,
      });
    }
    const preHash = worktreeDiffHash(worktree);
    const repairJob = { ...current, phase: "implement", worker: "builder", state: "running" };
    const prompt = worker.repairPrompt(repairJob, {
      gateFailure: out.outputTail,
      gateCommand: `npm run ${current.gate || "test:quick"}`,
      priorDiffHash: preHash,
    });
    const repairOut = await worker.runWorker(root, repairJob, {
      runtime: args.runtime || cfg.repair?.agent || "opencode",
      worktree,
      model: cfg.repair?.model,
      policy: cfg,
      claimed: true,
      prompt,
      ...(args.workerOpts || {}),
    });
    allAttempts.push(...(repairOut.attempts || []));
    for (const att of repairOut.attempts || []) traceAttempt(root, current, att, { preflight: pf, prompt });
    if (repairOut.refused) return failJob(root, current, repairOut.code || "worker_failed", repairOut.refused, { attempts: [...allAttempts] });
    if (repairOut.final?.aborted) return failJob(root, current, "aborted", "kill switch engaged", { attempts: [...allAttempts] });
    if (repairOut.final?.quota) return handleQuota(root, current, repairOut.final.reason || "quota/funds failure", { attempts: [...allAttempts] });
    const postHash = worktreeDiffHash(worktree);
    if (preHash === postHash) {
      const reason = `verify repair produced an identical diff hash (${postHash || "empty"})`;
      return failJob(root, current, "verify_failed", reason, {
        gate_output: out.outputTail,
        attempts: [...allAttempts],
        repairs: { ...(current.repairs || {}), verify: cycles + 1 },
        ...metaBase,
      });
    }
    const v = verifier.verifyImplement(worktree, repairJob, { baseSha });
    if (v.policyViolation) return handlePolicyViolation(root, current, worktree, v, { attempts: [...allAttempts] });
    if (!v.ok) {
      const reason = `verify repair failed containment: ${(v.failures[0] && v.failures[0].message) || "red"}`;
      return failJob(root, current, "verify_failed", reason, {
        verifier_failures: v.failures,
        attempts: [...allAttempts],
        repairs: { ...(current.repairs || {}), verify: cycles + 1 },
        ...metaBase,
      });
    }
    cycles++;
    const repairs = { ...(current.repairs || {}), verify: cycles };
    store.updateJob(root, current.id, { repairs });
    current = { ...current, repairs };
  }
}

/* Run one admitted job. Preflight + lease happen before any spawn; the
 * deterministic verifier is the sole ready oracle; failures route to bounded
 * repairs, needs_input, policy revert/quarantine, quota pause or retry_wait. */
async function workJob(root, job, cfg, args = {}) {
  let current = job;
  const worktree = job.worktree && fs.existsSync(job.worktree) ? job.worktree : root;
  const runtime = args.runtime || cfg.repair?.agent || "opencode";
  let pf;
  if (args.workerOpts && args.workerOpts.skipPreflight) {
    pf = { ok: true, worktree, baseSha: job.baseSha || null, repairs: [], failures: [] };
  } else {
    pf = preflight.preflight(root, job, {
      worktree,
      ignore: job.phase === "design" ? [] : job.owned || [],
      ...(args.workerOpts?.preflightOpts || {}),
    });
  }
  const pfSchema = runtimeLib.PreflightSchema.safeParse(pf);
  if (pf.ok && !pfSchema.success) {
    pf = {
      ...pf,
      ok: false,
      code: "preflight_schema_invalid",
      reason: `preflight verdict failed schema validation: ${pfSchema.error.message}`,
    };
  }
  if (!pf.ok) {
    const live = store.readState(root).jobs[job.id] || job;
    const meta = {
      code: "environment_blocked",
      reason: pf.reason || pf.code || "preflight failed",
      outcome: "environment_blocked",
      preflight: pf,
    };
    const moved = ["admitted", "running"].includes(live.state)
      ? store.transitionJob(root, job.id, "failed", meta)
      : store.updateJob(root, job.id, meta);
    return {
      ok: false,
      state: "failed",
      code: "environment_blocked",
      reason: meta.reason,
      preflight: pf,
      job: (moved && moved.job) || live,
    };
  }
  if (pf.baseSha && pf.baseSha !== job.baseSha) {
    store.updateJob(root, job.id, { baseSha: pf.baseSha });
    current = { ...current, baseSha: pf.baseSha };
  }
  preflight.acquireWorkerLease(root, current, { worktree });
  const heartbeat = setInterval(() => {
    try {
      preflight.heartbeatWorkerLease(root, current);
    } catch (_) {
      /* best-effort */
    }
  }, preflight.WORKER_HEARTBEAT_MS);
  if (heartbeat.unref) heartbeat.unref();
  try {
    if (current.phase === "verify") return await workVerifyJob(root, current, cfg, args, worktree, pf);
    if (lib.isDesign(current)) return await workDesignJob(root, current, cfg, args, worktree, pf, runtime);
    return await workImplementJob(root, current, cfg, args, worktree, pf, runtime);
  } finally {
    clearInterval(heartbeat);
    preflight.releaseWorkerLease(root, current);
  }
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
    const live = store.readState(root).jobs[job.id] || job;
    const state = live.state;
    if (state === "queued") {
      store.transitionJob(root, job.id, "admitted", { code: "deploy", reason: `inspect target ${target}` });
    }
    store.transitionJob(root, job.id, "failed", {
      code: "deploy_failed",
      reason: `production deploy is human-gated (target ${target})`,
    });
    return { ok: false, code: "deploy_failed", reason: `target ${target} is not allowed` };
  }
  let current = store.readState(root).jobs[job.id] || job;
  const rank = { queued: 0, admitted: 1, running: 2, ready: 3 };
  for (const to of ["admitted", "running", "ready"]) {
    if ((rank[current.state] == null ? -1 : rank[current.state]) >= rank[to]) continue;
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

function isUnattended(args, cfg) {
  if (args && (args.unattended || args.daemon)) return true;
  if (!cfg) return false;
  if (cfg.intake && cfg.intake.autoTakeQueued === true) return true;
  if (cfg.autonomy === true) return true;
  if (cfg.autonomy && typeof cfg.autonomy === "object" && cfg.autonomy.unattended === true) return true;
  return false;
}

function featureHasLiveJob(state, id) {
  return Object.values(state.jobs || {}).some(
    (j) => j && String(j.feature || "").toUpperCase() === id && !["done", "quarantined"].includes(j.state)
  );
}

function dependenciesSatisfied(row, state, board) {
  const deps = lib.asList(row && row.dependsOn);
  for (const dep of deps) {
    const upper = String(dep).toUpperCase();
    const doneJob = Object.values(state.jobs || {}).some(
      (j) => j && String(j.feature || "").toUpperCase() === upper && ["done", "landed", "deployed"].includes(j.state)
    );
    if (doneJob) continue;
    const depRow = (board.allRows || board.rows || []).find((r) => String(r.id || "").toUpperCase() === upper);
    if (depRow) {
      const section = String(depRow.section || "").toLowerCase();
      const status = String(depRow.status || depRow.closed || "").toLowerCase();
      if (section === "archive" || ["archived", "done", "shipped", "closed"].includes(status)) continue;
    }
    return false;
  }
  return true;
}

function autoIntake(root, args, cfg, step) {
  const log = [];
  let progressed = false;
  if (!isUnattended(args, cfg)) return { log, progressed };
  const state = store.readState(root);
  if (state.paused) return { log, progressed };
  const limits = { ...lib.DEFAULT_LIMITS, ...(cfg.limits || {}) };
  const maxActive = Number(cfg.intake?.maxActiveFeatures) || (limits.maxBuilders || 1) + (limits.maxScouts || 2);
  const activeFeatures = new Set(
    Object.values(state.jobs || {})
      .filter((j) => j && !["done", "quarantined", "failed"].includes(j.state))
      .map((j) => String(j.feature || "").toUpperCase())
  );
  let slots = maxActive - activeFeatures.size;
  if (slots <= 0) return { log, progressed };
  const board = readBoard(root);
  if (!board.ok) {
    log.push({ step, intake: { ok: false, code: "board_read_failed", reason: board.reason } });
    return { log, progressed };
  }
  const queued = board.rows
    .filter(
      (r) =>
        isRowEligible(r) &&
        String(r.section || r.status || "").toLowerCase() === "queued" &&
        !activeFeatures.has(String(r.id || "").toUpperCase()) &&
        !featureHasLiveJob(state, String(r.id || "").toUpperCase()) &&
        dependenciesSatisfied(r, state, board)
    )
    .sort((a, b) => lib.priorityRank(b.priority) - lib.priorityRank(a.priority) || String(a.id).localeCompare(String(b.id)));
  for (const row of queued) {
    if (slots <= 0) break;
    const res = takeFeature(root, { ...args, feature: row.id, acceptEmptyBrief: false });
    if (res.code === 0) {
      progressed = true;
      slots--;
      activeFeatures.add(String(row.id).toUpperCase());
      log.push({ step, intake: { feature: String(row.id).toUpperCase(), taken: true, job: res.payload && res.payload.job && res.payload.job.id } });
    } else {
      log.push({
        step,
        intake: { feature: String(row.id).toUpperCase(), taken: false, code: res.codeName || res.code, reason: res.error || null },
      });
    }
  }
  return { log, progressed };
}

function blockingFor(ctx) {
  const items = [];
  for (const job of ctx.jobs || []) {
    if (!job || ["done", "quarantined"].includes(job.state)) continue;
    if (job.awaiting_land_approval) {
      items.push({
        id: job.id,
        feature: job.feature,
        phase: job.phase,
        state: job.state,
        code: "awaiting_land_approval",
        reason: `waiting for land approval: orchestrator approve --feature ${job.feature} --kind land`,
      });
      continue;
    }
    if (job.state === "failed") {
      items.push({
        id: job.id,
        feature: job.feature,
        phase: job.phase,
        state: job.state,
        code: job.code || "failed",
        reason: job.reason || job.code || "job failed",
      });
      continue;
    }
    const verdict = lib.blockingReason(job, ctx);
    items.push({
      id: job.id,
      feature: job.feature,
      phase: job.phase,
      state: job.state,
      code: verdict.code,
      reason: verdict.sentence,
    });
  }
  return items;
}

async function runIteration(root, args, cfg, opts = {}) {
  const maxSteps = Number.isFinite(opts.maxSteps) && opts.maxSteps > 0 ? opts.maxSteps : 10;
  const log = [];
  let progressedAny = false;
  for (let step = 0; step < maxSteps; step++) {
    let progressed = false;
    let ctx = schedulerContext(root);
    if (ctx.pause && ctx.pause.reason) {
      log.push({ step, action: "stop", code: "paused", reason: ctx.pause.reason });
      return { log, code: 0, stopped: "paused", progressedAny };
    }
    const reconciled = store.reconcileJournal(root);
    if (reconciled.length) {
      log.push({ step, reconcile: reconciled });
      progressed = true;
    }
    const intake = autoIntake(root, args, cfg, step);
    if (intake.log.length) log.push(...intake.log);
    if (intake.progressed) progressed = true;

    const plan = advanceOnce(root, args, { dryRun: false });
    if (plan.actions.length) log.push({ step, advance: plan.actions });
    if (plan.actions.some((a) => ["created", "done"].includes(a.action))) progressed = true;

    ctx = schedulerContext(root);
    const decisions = lib.admission(ctx.jobs, ctx);
    const eligible = decisions.admitted.filter((a) => {
      const job = ctx.jobs.find((j) => j.id === a.id);
      return job && job.phase !== "deploy" && ["queued", "retry_wait"].includes(job.state);
    });
    for (const item of eligible) {
      const job = ctx.jobs.find((j) => j.id === item.id);
      if (!job) continue;
      const moved = store.transitionJob(root, job.id, "admitted", { code: "admit", reason: `admission: ${item.resource}` });
      if (!moved.ok) continue;
      const result = await workJob(root, moved.job, cfg, {
        runtime: args.runtime,
        workerOpts: args.workerOpts,
      });
      progressed = true;
      log.push({
        step,
        work: {
          id: job.id,
          phase: job.phase,
          ok: result.ok,
          state: result.state,
          code: result.code || null,
          reason: result.reason || null,
        },
      });
      if (result.code === "policy_violation" || result.code === "needs_input" || result.code === "verification_failed" || result.code === "verify_failed" || result.code === "environment_blocked") {
        continue; // job-local failure: siblings continue
      }
    }

    const afterWork = schedulerContext(root);
    for (const landCandidate of afterWork.jobs.filter((j) => j.phase === "verify" && j.state === "ready")) {
      const wt = landCandidate.worktree && fs.existsSync(landCandidate.worktree) ? landCandidate.worktree : root;
      const changed = verifier.gitChangedPaths(wt, landCandidate.baseSha);
      const grade = lib.classifyEffectiveTier(landCandidate, changed);
      const autoAllowed = lib.canAutoLand(landCandidate, changed);
      const autoLandPolicy = cfg.autonomy?.autoLandLowRisk !== false;
      const landApproved = store.readApproval(root, landCandidate.feature, "land");
      if (autoAllowed && (isUnattended(args, cfg) || autoLandPolicy)) {
        const res = await landJob(root, landCandidate, cfg, {
          workerOpts: args.workerOpts,
          finalizeRunner: args.finalizeRunner,
          skipRebase: args.skipRebase,
        });
        if (res.ok) {
          progressed = true;
          log.push({ step, land: { feature: landCandidate.feature, ok: true, state: res.state, sha: res.landedSha || null } });
        } else {
          log.push({ step, land: { feature: landCandidate.feature, ok: false, code: res.code, reason: res.reason || null } });
        }
      } else if (landApproved) {
        const res = await landJob(root, landCandidate, cfg, {
          workerOpts: args.workerOpts,
          finalizeRunner: args.finalizeRunner,
          skipRebase: args.skipRebase,
        });
        if (res.ok) {
          progressed = true;
          log.push({ step, land: { feature: landCandidate.feature, ok: true, state: res.state, sha: res.landedSha || null } });
        } else {
          log.push({ step, land: { feature: landCandidate.feature, ok: false, code: res.code, reason: res.reason || null } });
        }
      } else {
        const live = store.readState(root).jobs[landCandidate.id];
        if (live && !live.awaiting_land_approval) {
          store.updateJob(root, landCandidate.id, {
            awaiting_land_approval: true,
            operator_attention: true,
            outcome: "awaiting_land_approval",
            effectiveTier: grade.tier,
          });
          store.appendEvent(root, {
            type: "awaiting_land_approval",
            id: landCandidate.id,
            feature: landCandidate.feature,
            tier: grade.tier,
            hits: grade.hits,
          });
        }
        log.push({
          step,
          land: {
            feature: landCandidate.feature,
            ok: false,
            code: "awaiting_land_approval",
            tier: grade.tier,
            hits: grade.hits,
          },
        });
      }
    }

    const deployCandidates = schedulerContext(root).jobs.filter(
      (j) => j.phase === "deploy" && ["queued", "admitted", "ready"].includes(j.state)
    );
    for (const deployable of deployCandidates) {
      const res = await deployJob(root, deployable, cfg);
      if (res.ok) {
        progressed = true;
        log.push({ step, deploy: { feature: deployable.feature, ok: true } });
      } else {
        log.push({ step, deploy: { feature: deployable.feature, ok: false, reason: res.reason || null } });
      }
    }

    if (progressed) progressedAny = true;
    if (!progressed) {
      return { log, code: 0, stopped: "no_progress", progressedAny };
    }
  }
  return { log, code: 0, stopped: "max_steps", progressedAny };
}

function daemonLeasePath(root) {
  return path.join(store.orchestratorDir(root), "daemon.lease.json");
}

function readDaemonLease(root) {
  try {
    return JSON.parse(fs.readFileSync(daemonLeasePath(root), "utf8"));
  } catch (_) {
    return null;
  }
}

function acquireDaemonLease(root, opts = {}) {
  const existing = readDaemonLease(root);
  const now = typeof opts.now === "number" ? opts.now : Date.now();
  if (existing && lease.leaseStatus(existing, { now, maxAgeMs: existing.ttlMs || 60 * 1000 }).live) {
    return { ok: false, code: "daemon_already_running", holder: existing, reason: `daemon lease held by pid ${existing.pid}` };
  }
  const dir = store.orchestratorDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const tok = lease.birthToken(process.pid);
  const rec = {
    pid: process.pid,
    bootId: tok.bootId,
    procStart: tok.procStart,
    startedAt: now,
    heartbeatAt: now,
    ttlMs: opts.ttlMs || 60 * 1000,
  };
  fs.writeFileSync(daemonLeasePath(root), JSON.stringify(rec), "utf8");
  return { ok: true, lease: rec };
}

function heartbeatDaemonLease(root) {
  const rec = readDaemonLease(root);
  if (!rec || rec.pid !== process.pid) return { ok: false };
  rec.heartbeatAt = Date.now();
  try {
    fs.writeFileSync(daemonLeasePath(root), JSON.stringify(rec), "utf8");
    return { ok: true };
  } catch (_) {
    return { ok: false };
  }
}

function releaseDaemonLease(root) {
  const rec = readDaemonLease(root);
  if (rec && rec.pid !== process.pid) return { ok: false };
  try {
    fs.rmSync(daemonLeasePath(root), { force: true });
  } catch (_) {
    /* best-effort */
  }
  return { ok: true };
}

function maybeResumeQuota(root, cfg, now) {
  const state = store.readState(root);
  const pause = state.paused;
  if (!pause || pause.reason !== "provider_funds") return false;
  const detail = String(pause.detail || "");
  if (/insufficient\s+(?:funds|balance|credits?|quota)|http\s*402|\b402\b|hard[-\s]?funds/i.test(detail)) {
    return false; // hard funds stop: never auto-resume
  }
  let resetAt = Number(pause.resetAt || pause.reset_time || pause.resetTime) || null;
  if (!resetAt) {
    const m = detail.match(/reset[^0-9]*(\d{10,13})/i);
    if (m) resetAt = Number(m[1]);
  }
  if (!resetAt) {
    try {
      const r = spawnSync("agy", ["usage", "--json"], { encoding: "utf8", timeout: 5000 });
      if (r.status === 0 && r.stdout) {
        const doc = JSON.parse(r.stdout);
        const t = doc.reset_time || doc.resetTime || doc.reset_at || (doc.quota && doc.quota.reset_time);
        if (t) resetAt = typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(String(t));
      }
    } catch (_) {
      /* optional provider probe */
    }
  }
  if (resetAt && now >= resetAt) {
    store.setPause(root, null, null);
    return true;
  }
  return false;
}

async function runDaemon(root, args, cfg) {
  const intervalSec = Number.isFinite(args.interval) && args.interval > 0 ? args.interval : 30;
  const acquired = acquireDaemonLease(root);
  if (!acquired.ok) {
    console.error(`orchestrator run: ${acquired.reason || acquired.code}`);
    return 2;
  }
  let stopping = false;
  let wake = null;
  const onSignal = () => {
    stopping = true;
    if (wake) wake();
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const heartbeat = setInterval(() => heartbeatDaemonLease(root), 10 * 1000);
  if (heartbeat.unref) heartbeat.unref();
  const log = [];
  try {
    while (!stopping) {
      maybeResumeQuota(root, cfg, Date.now());
      if (stopping) break;
      const res = await runIteration(root, args, cfg, { maxSteps: 50 });
      for (const entry of res.log) {
        log.push(entry);
        if (log.length > 500) log.shift();
      }
      if (stopping) break;
      const until = Date.now() + intervalSec * 1000;
      while (!stopping && Date.now() < until) {
        await new Promise((resolve) => {
          wake = () => {
            wake = null;
            resolve();
          };
          setTimeout(() => {
            if (wake) wake();
          }, Math.min(100, Math.max(10, until - Date.now())));
        });
      }
    }
  } finally {
    clearInterval(heartbeat);
    releaseDaemonLease(root);
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
  print({ daemon: true, steps: log.length, log }, args.json);
  return 0;
}

/* Bounded resumable loop: reconcile -> auto-intake -> advance -> admit -> work
 * -> policy-gated land -> deploy, continuing siblings on job-local failures and
 * exiting 2 on no progress. `--daemon` polls continuously under a lease. */
async function cmdRun(root, args) {
  const cfg = readConfig(root);
  const enabled = isEnabled(root, cfg);
  if (!enabled && !args.dryRun) {
    console.error("orchestrator run: flag is OFF (set enabled in .agents/orchestrator.json or AGENT_HARNESS_ORCHESTRATOR=1).");
    return 2;
  }
  if (args.dryRun) {
    const plan = advanceOnce(root, args, { dryRun: true });
    print({ dryRun: true, enabled, actions: plan.actions }, args.json);
    return 0;
  }
  if (args.daemon) return runDaemon(root, args, cfg);
  const maxSteps = Number.isFinite(args.maxSteps) && args.maxSteps > 0 ? args.maxSteps : 10;
  const res = await runIteration(root, args, cfg, { maxSteps });
  if (res.stopped === "paused") {
    printRun(res.log, args, 0);
    return 0;
  }
  const ctx = schedulerContext(root);
  const blocking = blockingFor(ctx);
  const anyActive = ctx.jobs.some((j) => j && !["done", "quarantined"].includes(j.state));
  if (!res.progressedAny && anyActive && res.stopped === "no_progress") {
    print({ code: "no_progress", steps: res.log.length, log: res.log, blocking }, args.json);
    return 2;
  }
  return printRun(res.log, args, 0);
}

function printRun(log, args, code) {
  print({ steps: log.length, log }, args.json);
  return code;
}

function cmdRetry(root, args) {
  const cfg = readConfig(root);
  if (!isEnabled(root, cfg)) {
    console.error("orchestrator retry: flag is OFF (set enabled in .agents/orchestrator.json or AGENT_HARNESS_ORCHESTRATOR=1).");
    return 2;
  }
  const id = featureId(args.feature);
  if (!id) {
    console.error("orchestrator retry: --feature <id> is required.");
    return 2;
  }
  const ctx = schedulerContext(root);
  const candidates = ctx.jobs.filter(
    (j) => j && j.feature === id && (!args.phase || j.phase === String(args.phase))
  );
  let target = null;
  if (args.answer) {
    target =
      candidates.find((j) => j.state === "failed" && (j.code === "needs_input" || j.blocker)) ||
      candidates.find((j) => j.state === "failed");
  } else {
    target =
      candidates.find((j) => j.state === "failed") ||
      (args.reason ? candidates.find((j) => j.state === "quarantined") : null);
  }
  if (!target) {
    const hint = args.answer ? "no failed needs_input job" : args.reason ? "no failed or quarantined job" : "no failed job (use --reason to reopen a quarantined job)";
    console.error(`orchestrator retry: ${id}: ${hint}.`);
    return 2;
  }
  if (args.answer) {
    if (target.state !== "failed") {
      console.error(`orchestrator retry: ${target.id} is ${target.state}; --answer requires a failed needs_input job.`);
      return 2;
    }
    const question = (target.blocker && target.blocker.question) || target.reason || "operator input";
    const answer = String(args.answer);
    const answers = [
      ...(Array.isArray(target.answers) ? target.answers : []),
      { question, answer, answeredAt: Date.now(), by: args.by || "operator" },
    ];
    appendHandoffNote(
      root,
      target,
      `## Operator answer — ${new Date().toISOString()}\n- Question: ${question}\n- Answer: ${answer}`
    );
    const moved = store.transitionJob(root, target.id, "queued", {
      code: "operator_answer",
      reason: `operator answered: ${answer}`,
      answers,
      operator_attention: false,
      blocker: null,
      outcome: null,
      step: target.step,
    });
    if (!moved.ok) {
      console.error(`orchestrator retry: ${moved.reason}`);
      return 2;
    }
    print({ retried: true, mode: "answer", job: moved.job }, args.json);
    return 0;
  }
  if (target.state === "quarantined" && !args.immediate && !args.reason) {
    console.error(`orchestrator retry: ${target.id} is quarantined; pass --reason with a new hypothesis.`);
    return 2;
  }
  const decision = lib.retryDecision(
    { ...target, attempts: Number(target.attempts || 0) },
    { hypothesisChanged: Boolean(args.reason) || target.state === "quarantined" && Boolean(args.reason) }
  );
  if (decision.action === "refuse") {
    const moved = store.updateJob(root, target.id, { code: decision.code, reason: decision.reason });
    print({ retried: false, decision, job: (moved && moved.job) || target }, args.json);
    console.error(`orchestrator retry: ${decision.reason}`);
    return 2;
  }
  if (decision.action === "quarantine") {
    const moved = store.transitionJob(root, target.id, "quarantined", {
      code: decision.code,
      reason: decision.reason,
    });
    print({ retried: false, decision, job: (moved && moved.job) || target }, args.json);
    console.error(`orchestrator retry: ${decision.reason}`);
    return 2;
  }
  const immediate = Boolean(args.immediate);
  const to = immediate ? "queued" : "retry_wait";
  const moved = store.transitionJob(root, target.id, to, {
    code: immediate ? "retry_immediate" : "retry_scheduled",
    reason: args.reason || decision.reason,
    hypothesis: args.reason || null,
    attempts: decision.attempt,
    nextAttemptAt: immediate ? null : Date.now() + decision.delayMs,
    operator_attention: false,
    outcome: null,
  });
  if (!moved.ok) {
    console.error(`orchestrator retry: ${moved.reason}`);
    return 2;
  }
  print({ retried: true, mode: immediate ? "immediate" : "scheduled", decision, job: moved.job }, args.json);
  return 0;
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
    case "retry":
      return cmdRetry(root, args);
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
  takeFeature,
  landJob,
  workJob,
  autoIntake,
  runIteration,
  runDaemon,
  cmdTake,
  cmdCheck,
  cmdAdvance,
  cmdApprove,
  cmdAdmit,
  cmdRequeue,
  cmdRetry,
  cmdWork,
  cmdRun,
  cmdDeploy,
  cmdLand,
};
