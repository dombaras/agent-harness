#!/usr/bin/env node
"use strict";
/*
 * feedback — the operator/agent CLI for the feedback loop (F-050).
 *
 * Phase 0 is the deterministic contract: capture/normalize/dedupe/classify/route
 * an offline signal, list/show/classify it, enforce the attempt budgets and the
 * state machine, and report the inbox. Live `gh`/UAT adapters and autonomous
 * landing arrive in later phases; every command here is safe to run offline.
 *
 * Ledger: local machine state under the MAIN checkout (shared by every worktree
 * through the git common dir): `.agents/qa-runs/feedback/`, one JSON item per
 * signature plus `audit.jsonl`. The board row remains the durable summary.
 *
 * Exit contract: 0 handled/benign, 1 needs work/escalation, 2 invalid
 * invocation or policy refusal. `--json` is stable for automation.
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const lib = require("./qa/feedback-lib.js");
const adapters = require("./qa/feedback-adapters.js");
const triage = require("./qa/ci-triage.js");
const playbook = require("./qa/feedback-playbook.js");
const feedbackEval = require("./qa/feedback-eval.js");

const BOOLEAN = new Set(["json", "start", "end", "help", "once", "open", "force", "no-board", "auto"]);
const USAGE = `Usage: node scripts/feedback.js <command> [flags]

  add --source ci|nightly|uat|gate|human --title "..." [--error "..."]
      [--test ...] [--repro ...] [--paths a,b] [--severity P1..P4]
      [--evidence-file <path>] [--sha ...] [--run ...] [--url ...]
  ingest --report <file.json> [--source <source>] [--no-board]
  ingest --source ci|uat [--run <id> | --sha <sha>] [--limit N]
         [--runs-json <file>] [--jobs-json <file>] [--no-board]
  list [--state <state>] [--json]
  show <id> [--json]
  classify <id> [--json]
  next [--auto] [--json]
  guard --diff <file|-> [--json]      # block a fix that deletes/skips/weakens tests
  attempt <id> --start --strategy "..." [--feature F-1] | --end --outcome pass|fail-same|fail-different|blocked
  rerun <id> --result pass|fail [--evidence ...] [--owner <name>] [--days N] [--no-board]
  quarantine <id> --owner <name> [--days N] [--reason ...] [--no-board]
  approve <id> --by <who> --diff <verified-diff> [--evidence ...]
  prepare <id> [--slug <slug>] [--force]
  rollback <id> --plan "..." [--evidence ...]   # required before a UAT/deploy item can land
  verify <id> --signal ci|nightly|uat-health|gate --result pass|fail [--evidence ...]
         [--cause "..." --fix "..." --guard <test|gate> [--regression-test <path>]]
  lesson <id> --cause "..." --fix "..." --guard <test|gate> [--regression-test <path>] [--confidence low|medium|high]
  resolve <id> --evidence "..." --cause "..." --fix "..." --guard <test|gate> [--regression-test <path>]
  escalate <id> --reason "..."
  playbook list|show <id>|promote <id> [--by <reviewer>]|validate [--json]
  eval [--json]                         # triage truth table + regression probes
  report [--since 14d] [--json]
  policy [--json]
  watch [--once] [--interval 5m] [--max-polls N] [--source ci|uat] [--json]
`;

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (eq !== -1) out.flags[key] = a.slice(eq + 1);
    else if (BOOLEAN.has(key)) out.flags[key] = true;
    else out.flags[key] = argv[++i];
  }
  return out;
}

function projectRoot(flags) {
  return path.resolve(flags.root || process.cwd());
}

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return r.status === 0 ? String(r.stdout || "").trim() : null;
}

/* The main checkout that owns the shared git dir: the board and the ledger both
 * live there, never in a disposable feature worktree. */
function mainCheckout(root) {
  const common = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common) {
    const clean = common.replace(/[\\/]+$/, "");
    return path.basename(clean) === ".git" ? path.dirname(clean) : clean;
  }
  return git(root, ["rev-parse", "--show-toplevel"]) || root;
}

/* One ledger for every worktree: resolve the shared git common dir, then the
 * main checkout that owns it. `--ledger` and AGENT_HARNESS_FEEDBACK_DIR are
 * test/operator overrides and never change classification or policy. */
function ledgerDir(root, flags) {
  if (flags.ledger) return path.resolve(flags.ledger);
  if (process.env.AGENT_HARNESS_FEEDBACK_DIR) return path.resolve(process.env.AGENT_HARNESS_FEEDBACK_DIR);
  return path.join(mainCheckout(root), ".agents", "qa-runs", "feedback");
}

function tailText(text, lines = 3) {
  return String(text || "").trim().split("\n").slice(-lines).join(" ");
}

function readJsonFile(file, label) {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(String(file)), "utf8"));
  } catch (e) {
    throw new Error(`${label}: ${e.message}`);
  }
}

/* Board rows for dedupe. The CLI is the canonical board writer (ADR 0001), so it
 * runs from this harness copy against the MAIN checkout; an explicit --root
 * pins the legacy file backend for tests and never reaches the shared service. */
function boardRows(root) {
  const script = path.join(__dirname, "backlog.js");
  if (!fs.existsSync(script)) return { ok: false, rows: [], error: "scripts/backlog.js not found" };
  const r = spawnSync(process.execPath, [script, "list", "--all", "--json", "--root", root], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 20000,
  });
  if (r.status !== 0) return { ok: false, rows: [], error: tailText(r.stderr) || `exit ${r.status}` };
  try {
    const doc = JSON.parse(r.stdout || "[]");
    // `list --all --json` returns the board as sections; the planner wants one
    // flat row list (id/section/task) exactly like nightly's reconcile snapshot.
    if (Array.isArray(doc)) return { ok: true, rows: doc, error: null };
    const rows = [];
    for (const section of ["inprogress", "queued", "open", "frozen", "archive"]) {
      for (const row of doc[section] || []) {
        rows.push({ id: row.id, section, task: row.task || "", closed: row.closed || row.handoff || "" });
      }
    }
    return { ok: true, rows, error: null };
  } catch (e) {
    return { ok: false, rows: [], error: `unreadable board: ${e.message}` };
  }
}

/* Project one captured batch onto the board: one row per active signature. A
 * board failure is reported, never allowed to mask the captured signal. */
function applyBoard(results, ctx, flags) {
  if (flags["no-board"]) return [];
  const root = ctx.boardRoot;
  const script = path.join(__dirname, "backlog.js");
  const snapshot = boardRows(root);
  if (!snapshot.ok) {
    console.warn(`feedback: board unavailable (${snapshot.error}) — the ledger still holds the item(s)`);
    return [];
  }
  const rows = snapshot.rows;
  const applied = [];
  for (const result of results) {
    if (!result || !result.enabled || !result.item) continue;
    const item = result.item;
    const decision = adapters.boardActionFor(item, rows);
    if (decision.action === "link" || decision.action === "none") {
      applied.push({ ...decision, item: item.id });
      continue;
    }
    const args =
      decision.action === "add"
        ? ["add", decision.task, "--p", decision.priority, "--evidence", decision.evidence]
        : ["reopen", decision.id, "--reason", decision.reason, "--p", decision.priority || "P1"];
    const r = spawnSync(process.execPath, [script, ...args, "--root", root], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    });
    const ok = r.status === 0;
    const out = ok ? tailText(r.stdout, 2) : tailText(r.stderr, 3) || `exit ${r.status}`;
    applied.push({ ...decision, ok, out, item: item.id });
    if (ok && decision.action === "add") {
      const id = (/(F-\d+)/.exec(out) || [])[1];
      if (id) rows.push({ id, section: "open", task: decision.task });
    }
  }
  return applied;
}

/* Live run reader for the CI/UAT adapters. The offline seams (--runs-json /
 * --jobs-json) use the exact `ci-triage` row shape, so the mapping is tested
 * without a network or a GitHub account. */
function loadCiRows(flags, root) {
  if (flags["runs-json"]) {
    const doc = readJsonFile(flags["runs-json"], "ingest --runs-json");
    const runs = Array.isArray(doc) ? doc : doc.runs || [];
    const jobs = flags["jobs-json"] ? readJsonFile(flags["jobs-json"], "ingest --jobs-json") : {};
    let rows = triage.triageRuns(runs, jobs);
    if (flags.sha) rows = rows.filter((r) => String(r.sha || "").startsWith(String(flags.sha)));
    return rows;
  }
  if (flags.run) {
    const got = triage.fetchJobs(root, flags.run);
    if (!got.ok) throw new Error(`ingest: could not read run ${flags.run} (${got.error})`);
    const run = { databaseId: flags.run, name: flags.workflow || null, conclusion: "failure" };
    return [triage.triageRun(run, got.jobs)];
  }
  const got = triage.fetchRuns(root, Number(flags.limit) || 10, flags.workflow);
  if (!got.ok) throw new Error(`ingest: could not read CI runs (${got.error})`);
  let rows = triage.triageRuns(got.runs, {});
  if (flags.sha) rows = rows.filter((r) => String(r.sha || "").startsWith(String(flags.sha)));
  return rows;
}


function loadPolicy(root) {
  const file = path.join(root, ".agents", "feedback.json");
  if (!fs.existsSync(file)) return lib.defaultPolicy();
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`.agents/feedback.json is not valid JSON: ${e.message}`);
  }
  const checked = lib.validatePolicy(doc);
  if (!checked.ok) throw new Error(`invalid feedback policy: ${checked.errors.join("; ")}`);
  return checked.policy;
}

function readItems(dir) {
  if (!fs.existsSync(dir)) return [];
  const items = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue;
    try {
      const item = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
      if (item && item.schema === lib.SCHEMA) items.push(item);
    } catch (e) {
      throw new Error(`unreadable feedback ledger item ${file}: ${e.message}`);
    }
  }
  return items;
}

function writeItem(dir, item) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${item.id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(item, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

function audit(dir, entry) {
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, "audit.jsonl"), JSON.stringify(entry) + "\n");
}

function nowIso() {
  return new Date().toISOString();
}

function historyFor(item, policy) {
  const at = item.last_seen;
  return [
    { at, by: "feedback", to: "normalized", reason: "ingest + sanitize" },
    { at, by: "feedback", to: "deduped", reason: "no duplicate signature" },
    { at, by: "feedback", to: "classified", reason: `${item.class}/${item.risk}: ${item.classification_reason}` },
    { at, by: "feedback", to: "routed", reason: `route=${item.route} mode=${policy.mode}` },
    { at, by: "feedback", to: item.state, reason: item.next_action },
  ];
}

function capture(signal, ctx) {
  const { dir, policy } = ctx;
  if (!lib.loopEnabled(policy, process.env)) {
    return { enabled: false, item: null, duplicate: false };
  }
  const normalized = lib.normalizeSignal(signal, { now: ctx.now });
  const items = readItems(dir);
  const duplicate = lib.findDuplicate(items, normalized);
  if (duplicate) {
    const merged = lib.mergeObservation(duplicate, normalized);
    writeItem(dir, merged);
    audit(dir, {
      at: normalized.last_seen,
      actor: "feedback",
      action: "observation",
      item_id: merged.id,
      signature: merged.signature,
      policy: { mode: policy.mode },
      evidence_hash: normalized.evidence[0] ? normalized.evidence[0].sha256 : null,
    });
    return { enabled: true, item: merged, duplicate: true };
  }
  let item = lib.applyClassification(normalized, policy);
  let id = normalized.id;
  if (items.some((i) => i.id === id && i.signature !== normalized.signature)) {
    id = `fb-${normalized.source}-${normalized.signature}`;
  }
  item = { ...item, id, history: historyFor(item, policy) };
  writeItem(dir, item);
  audit(dir, {
    at: item.last_seen,
    actor: "feedback",
    action: "capture",
    item_id: item.id,
    signature: item.signature,
    policy: { mode: policy.mode, route: item.route, class: item.class, risk: item.risk },
    evidence_hash: item.evidence[0] ? item.evidence[0].sha256 : null,
  });
  return { enabled: true, item, duplicate: false };
}

function printItem(item) {
  console.log(
    `${item.id}  ${item.severity}  ${item.class}/${item.risk}  ${item.state}  [${item.source}] ${item.title} (${item.occurrences}x)`
  );
  if (item.route) console.log(`  route: ${item.route}`);
  if (item.next_action) console.log(`  next: ${item.next_action}`);
  if (item.evidence && item.evidence[0] && item.evidence[0].pointer) console.log(`  evidence: ${item.evidence[0].pointer}`);
}

function idMatch(items, id) {
  const exact = items.find((i) => i.id === id);
  if (exact) return exact;
  const hits = items.filter((i) => i.id.startsWith(id));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new Error(`ambiguous feedback id prefix "${id}": ${hits.map((i) => i.id).join(", ")}`);
  throw new Error(`no feedback item matches "${id}"`);
}

function need(flags, key, command) {
  if (!flags[key]) throw new Error(`${command}: --${key} is required`);
  return String(flags[key]);
}

function targetId(flags, command) {
  const id = flags.id || flags._[1];
  if (!id) throw new Error(`${command}: missing <id>`);
  return String(id);
}

function cmdAdd(flags, ctx) {
  const signal = {
    source: need(flags, "source", "add"),
    title: flags.title,
    environment: flags.environment,
    kind: flags.kind,
    error: flags.error,
    test: flags.test,
    journey: flags.journey,
    workflow: flags.workflow,
    job: flags.job,
    repro: flags.repro,
    sha: flags.sha,
    run: flags.run,
    url: flags.url,
    paths: flags.paths ? String(flags.paths).split(",").map((p) => p.trim()).filter(Boolean) : [],
    severity: flags.severity,
    verdict: flags.verdict,
    side: flags.side,
    rerun: flags.rerun,
    category: flags.category,
    http_status: flags["http-status"],
    evidence_pointer: flags.evidence,
  };
  if (flags["evidence-file"]) {
    const file = path.resolve(String(flags["evidence-file"]));
    signal.log = fs.readFileSync(file, "utf8").slice(0, 20000);
    signal.evidence_pointer = signal.evidence_pointer || file;
  }
  const outcome = capture(signal, ctx);
  if (flags.json) {
    console.log(JSON.stringify({ schema: "feedback-cli/1", command: "add", enabled: outcome.enabled, duplicate: outcome.duplicate, item: outcome.item }, null, 2));
  } else if (!outcome.enabled) {
    console.log("feedback: loop disabled (mode off or AGENT_HARNESS_FEEDBACK=off) — nothing captured");
  } else {
    console.log(`feedback: ${outcome.duplicate ? "updated" : "captured"}`);
    printItem(outcome.item);
  }
  if (!outcome.enabled) return 0;
  return ["queued", "escalated", "quarantined"].includes(outcome.item.state) ? 1 : 0;
}

function cmdIngest(flags, ctx) {
  const source = flags.source ? String(flags.source) : null;
  let signals = [];
  if (flags.report) {
    const doc = readJsonFile(flags.report, "ingest --report");
    if (doc && doc.schema === "nightly/1") {
      // One adapter, one shape: a nightly report is a capture artifact, not a
      // hand-written signal list. Product journeys link to the reconcile row;
      // harness-side failures become infra items and get the ops row.
      signals = adapters.nightlySignals(doc, {
        evidencePointer: path.relative(ctx.root, path.resolve(String(flags.report))) || null,
      });
    } else {
      const list = Array.isArray(doc) ? doc : Array.isArray(doc.signals) ? doc.signals : [doc];
      signals = list.map((signal) => ({ source: source || signal.source, ...signal }));
    }
  } else if (flags.run || flags.sha || flags["runs-json"] || source === "ci" || source === "uat") {
    const rows = loadCiRows(flags, ctx.root);
    signals = adapters.ciSignals(rows, { source: source === "uat" ? "uat" : "ci", sha: flags.sha });
    if (!signals.length) {
      if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "ingest", results: [], board: [] }, null, 2));
      else console.log(`feedback ingest: no failing runs to capture${flags.sha ? ` for ${flags.sha}` : ""} (green or incomplete)`);
      return 0;
    }
  } else {
    throw new Error("ingest: pass --report <file>, --run <id>, --sha <sha>, or --runs-json <file>");
  }
  const results = signals.map((signal) => capture(signal, ctx));
  const board = applyBoard(results, ctx, flags);
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "ingest", results, board }, null, 2));
  else {
    for (const r of results) {
      if (!r.enabled) console.log("feedback: loop disabled — nothing captured");
      else printItem(r.item);
    }
    for (const b of board) {
      if (b.action === "link") console.log(`  board: ${b.item} -> ${b.id} (already tracked)`);
      else if (b.action === "add" || b.action === "reopen") {
        console.log(`  board: ${b.action} ${b.id || ""} ${b.ok ? "ok" : "FAILED"}${b.out ? ` — ${b.out}` : ""}`.replace(/\s+$/, ""));
      }
    }
  }
  return results.some((r) => r.enabled && ["queued", "escalated", "quarantined"].includes(r.item.state)) ? 1 : 0;
}

function cmdList(flags, ctx) {
  let items = readItems(ctx.dir);
  if (flags.state) items = items.filter((i) => i.state === flags.state);
  if (flags.open) items = items.filter((i) => !["resolved", "ignored"].includes(i.state));
  const rank = (s) => lib.SEVERITIES.indexOf(s);
  items.sort((a, b) => rank(a.severity) - rank(b.severity) || String(a.last_seen).localeCompare(String(b.last_seen)));
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "list", items }, null, 2));
  else if (!items.length) console.log("feedback inbox: empty");
  else {
    console.log(`feedback inbox — ${items.length} item(s)`);
    for (const item of items) printItem(item);
  }
  return 0;
}

function cmdShow(flags, ctx) {
  const item = idMatch(readItems(ctx.dir), targetId(flags, "show"));
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "show", item }, null, 2));
  else {
    printItem(item);
    console.log(`  signature: ${item.signature}`);
    console.log(`  first seen: ${item.first_seen}  last seen: ${item.last_seen}`);
    if (item.evidence && item.evidence[0] && item.evidence[0].text) {
      console.log("  evidence (untrusted, sanitized):");
      for (const line of String(item.evidence[0].text).split("\n").slice(0, 12)) console.log(`    ${line}`);
    }
  }
  return 0;
}

function cmdClassify(flags, ctx) {
  const items = readItems(ctx.dir);
  const item = idMatch(items, targetId(flags, "classify"));
  const parsed = lib.classifySignal(item, ctx.policy);
  const route = lib.routeFor(parsed.class, parsed.risk, ctx.policy);
  const result = { class: parsed.class, risk: parsed.risk, risk_reason: parsed.risk_reason, route, state: lib.stateForRoute(route), next_action: lib.nextActionFor(route, item.id, item) };
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "classify", id: item.id, ...result }, null, 2));
  else console.log(`${item.id}: class=${result.class} risk=${result.risk} route=${result.route} state=${result.state}\n  why: ${parsed.reason}\n  risk: ${result.risk_reason}\n  next: ${result.next_action}`);
  return 0;
}

function cmdNext(flags, ctx) {
  const items = readItems(ctx.dir);
  const maybe = lib.nextEligible(items, ctx.policy, ctx.now);
  if (flags.auto) {
    const decision = maybe ? lib.autoDecision(maybe.item, ctx.policy, items, ctx.now) : null;
    if (!maybe || !decision.allowed) {
      const rule = maybe ? decision.rule : "empty";
      const reason = maybe ? decision.reason : "no eligible item";
      if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "next", auto: true, eligible: false, item: maybe ? maybe.item : null, decision }, null, 2));
      else console.log(`feedback: not auto-eligible (${rule}): ${reason}`);
      return 1;
    }
    const prompt = lib.triagePrompt(maybe.item, ctx.policy, decision);
    if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "next", auto: true, eligible: true, prompt, item: maybe.item, decision }, null, 2));
    else {
      printItem(maybe.item);
      console.log(`  auto: ${decision.reason}`);
      console.log("  prompt:");
      for (const line of prompt.split("\n")) console.log(`    ${line}`);
    }
    return 1;
  }
  const prompt = maybe ? lib.triagePrompt(maybe.item, ctx.policy, maybe.decision) : null;
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "next", eligible: !!maybe, prompt, ...(maybe || {}) }, null, 2));
  else if (!maybe) console.log("feedback: no eligible item (empty inbox, or every open item is escalated/budget-blocked)");
  else {
    printItem(maybe.item);
    console.log(`  attempts: ${maybe.decision.stats.bySignature}/${ctx.policy.max_attempts_per_signature}, today ${maybe.decision.stats.today}/${ctx.policy.max_attempts_per_day}`);
    console.log("  prompt:");
    for (const line of prompt.split("\n")) console.log(`    ${line}`);
  }
  return maybe ? 1 : 0;
}

/* Test-integrity guard: run before committing a fix. Exit 2 blocks the patch. */
function cmdGuard(flags, ctx) {
  if (!flags.diff) throw new Error("guard: --diff <file|-> is required");
  const text = flags.diff === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(path.resolve(flags.diff), "utf8");
  const result = lib.testIntegrity(text);
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "guard", ...result }, null, 2));
  else if (result.ok) console.log("guard: diff preserves test coverage");
  else {
    console.log("guard: diff is blocked");
    for (const v of result.violations) console.log(`  x ${v.rule} ${v.file} — ${v.detail}`);
  }
  return result.ok ? 0 : 2;
}

/* Rollback-first: a deploy/UAT item records how to undo the change before it can
 * close. The plan is evidence, not an executed action. */
function cmdRollback(flags, ctx) {
  const items = readItems(ctx.dir);
  const item = idMatch(items, targetId(flags, "rollback"));
  const at = nowIso();
  const next = lib.rollbackRecord(item, {
    plan: need(flags, "plan", "rollback"),
    by: flags.by || "feedback",
    at,
    evidence: flags.evidence,
  });
  next.next_action = "rollback plan recorded — verify the original signal, then resolve";
  writeItem(ctx.dir, next);
  audit(ctx.dir, { at, actor: "feedback", action: "rollback", item_id: item.id, signature: item.signature, policy: {}, evidence_hash: null });
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "rollback", item: next }, null, 2));
  else console.log(`${item.id}: rollback plan recorded`);
  return 0;
}

/* File a single additive board row (the quarantine hardening row). A board
 * failure is reported, never allowed to mask the ledger transition. */
function fileBoardTask(ctx, flags, task, priority, evidence) {
  if (flags["no-board"]) return { ok: true, skipped: true };
  const script = path.join(__dirname, "backlog.js");
  const root = ctx.boardRoot;
  const r = spawnSync(process.execPath, [script, "add", task, "--p", priority || "P2", "--evidence", evidence || "", "--root", root], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30000,
  });
  const ok = r.status === 0;
  return { ok, out: ok ? tailText(r.stdout, 2) : tailText(r.stderr, 3) || `exit ${r.status}` };
}

function cmdRerun(flags, ctx) {
  const items = readItems(ctx.dir);
  const item = idMatch(items, targetId(flags, "rerun"));
  const result = need(flags, "result", "rerun");
  if (!["pass", "fail"].includes(result)) throw new Error("rerun: --result must be pass|fail");
  const decision = lib.rerunDecision(item, ctx.policy);
  if (!decision.allowed) throw new Error(`rerun refused (${decision.rule}): ${decision.reason}`);
  const at = nowIso();
  const recorded = lib.rerunRecord(item, result, { at, by: "feedback:rerun", evidence: flags.evidence });
  let next;
  let board = null;
  if (result === "pass") {
    const base = {
      ...item,
      class: recorded.class,
      route: recorded.route,
      classification_reason: recorded.classification_reason,
    };
    next = lib.transition(base, "quarantined", { at, by: "feedback", reason: "clean rerun passed — flake" });
    const plan = lib.quarantinePlan(next, ctx.policy, { owner: flags.owner, days: flags.days ? Number(flags.days) : undefined, at });
    next.quarantine = { owner: plan.owner, at, expires_at: plan.expires_at, hardening_row: plan.marker, reason: flags.reason || "clean rerun passed" };
    next.next_action = `quarantined until ${plan.expires_at.slice(0, 10)} (owner ${plan.owner}) — harden the flaky check; recurrence reopens this item`;
    board = fileBoardTask(ctx, flags, plan.hardening_task, plan.priority, `feedback ${next.id} · ${lib.evidencePointer(next) || "no pointer"}`);
  } else {
    next = { ...recorded, state: item.state };
    board = null;
  }
  next.reruns = recorded.reruns;
  writeItem(ctx.dir, next);
  audit(ctx.dir, {
    at,
    actor: "feedback",
    action: result === "pass" ? "rerun-flake-quarantine" : "rerun-fail",
    item_id: item.id,
    signature: item.signature,
    policy: { result, rule: decision.rule, owner: next.quarantine ? next.quarantine.owner : null, expires_at: next.quarantine ? next.quarantine.expires_at : null },
    evidence_hash: next.evidence[0] ? next.evidence[0].sha256 : null,
  });
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "rerun", item: next, board }, null, 2));
  else {
    console.log(`${item.id}: rerun ${result} — state ${next.state}`);
    if (next.quarantine) console.log(`  quarantine: owner ${next.quarantine.owner}, expires ${next.quarantine.expires_at.slice(0, 10)}`);
    if (board && !board.skipped) console.log(`  board: ${board.ok ? "hardening row filed" : "FAILED — " + board.out}`);
    console.log(`  next: ${next.next_action}`);
  }
  return 0;
}

function cmdQuarantine(flags, ctx) {
  const items = readItems(ctx.dir);
  const item = idMatch(items, targetId(flags, "quarantine"));
  if (item.class !== "flake") throw new Error(`quarantine: ${item.id} is class ${item.class}, not a flake — rerun first or escalate`);
  const owner = need(flags, "owner", "quarantine");
  const at = nowIso();
  let next = item.state === "quarantined" ? { ...item } : lib.transition(item, "quarantined", { at, by: "feedback", reason: flags.reason || "manual quarantine" });
  const plan = lib.quarantinePlan(next, ctx.policy, { owner, days: flags.days ? Number(flags.days) : undefined, at });
  next.quarantine = { owner: plan.owner, at, expires_at: plan.expires_at, hardening_row: plan.marker, reason: flags.reason || "manual quarantine" };
  next.next_action = `quarantined until ${plan.expires_at.slice(0, 10)} (owner ${plan.owner}) — harden the flaky check; recurrence reopens this item`;
  const board = fileBoardTask(ctx, flags, plan.hardening_task, plan.priority, `feedback ${next.id} · ${lib.evidencePointer(next) || "no pointer"}`);
  writeItem(ctx.dir, next);
  audit(ctx.dir, { at, actor: "feedback", action: "quarantine", item_id: item.id, signature: item.signature, policy: { owner: plan.owner, expires_at: plan.expires_at }, evidence_hash: null });
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "quarantine", item: next, board }, null, 2));
  else {
    console.log(`${item.id}: quarantined — owner ${plan.owner}, expires ${plan.expires_at.slice(0, 10)}`);
    if (board && !board.skipped) console.log(`  board: ${board.ok ? "hardening row filed" : "FAILED — " + board.out}`);
  }
  return 0;
}

function cmdApprove(flags, ctx) {
  const items = readItems(ctx.dir);
  const item = idMatch(items, targetId(flags, "approve"));
  if (!lib.approvalRequired(item)) throw new Error(`approve: ${item.id} is ${item.risk} risk — no approval gate to satisfy`);
  if (item.state !== "verifying") throw new Error(`approve: ${item.id} is ${item.state}, not verifying — approve only a verified patch`);
  const at = nowIso();
  const approval = lib.approvalRecord(item, { by: need(flags, "by", "approve"), diff: need(flags, "diff", "approve"), evidence: flags.evidence, at });
  const next = { ...item, approval, next_action: "approved — proceed to finalize with the recorded artifact" };
  writeItem(ctx.dir, next);
  audit(ctx.dir, { at, actor: `human:${approval.by}`, action: "approve", item_id: item.id, signature: item.signature, policy: { risk: item.risk, diff_sha256: approval.diff_sha256 }, evidence_hash: approval.evidence ? lib.sha256(approval.evidence).slice(0, 16) : null });
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "approve", item: next }, null, 2));
  else console.log(`${item.id}: approved by ${approval.by} — diff ${approval.diff_sha256}\n  next: ${next.next_action}`);
  return 0;
}

function cmdPrepare(flags, ctx) {
  const items = readItems(ctx.dir);
  const item = idMatch(items, targetId(flags, "prepare"));
  const slug = String(flags.slug || `feedback-${item.sig8}`).replace(/[^a-z0-9-]/gi, "-").toLowerCase();
  const dir = path.join(ctx.root, ".agents", "features", slug);
  const file = path.join(dir, "diagnosis.md");
  let written = false;
  if (!fs.existsSync(file) || flags.force) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, lib.diagnosisScaffold(item));
    written = true;
  }
  const at = nowIso();
  const next = { ...item, work_feature: slug };
  writeItem(ctx.dir, next);
  audit(ctx.dir, { at, actor: "feedback", action: "prepare", item_id: item.id, signature: item.signature, policy: { slug, written }, evidence_hash: null });
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "prepare", id: item.id, slug, file, written, item: next }, null, 2));
  else console.log(`${item.id}: diagnosis scaffold ${written ? "written" : "already exists"} — ${file}`);
  return 0;
}

function cmdAttempt(flags, ctx) {
  const items = readItems(ctx.dir);
  const item = idMatch(items, targetId(flags, "attempt"));
  if (flags.start) {
    const strategy = need(flags, "strategy", "attempt --start");
    if (lib.sameStrategy(item, strategy)) throw new Error("attempt: identical strategy already failed this signature — change the hypothesis or escalate");
    const decision = lib.attemptDecision(item, ctx.policy, items, ctx.now);
    if (!decision.allowed) throw new Error(`attempt refused (${decision.rule}): ${decision.reason}`);
    const at = nowIso();
    const started = lib.transition(item, "reproducing", { at, by: "feedback", reason: `start: ${strategy}` });
    started.attempts = [
      ...(item.attempts || []),
      {
        n: (item.attempts || []).length + 1,
        signature: item.signature,
        strategy: String(strategy).slice(0, 300),
        strategy_hash: lib.shortHash(strategy),
        feature: flags.feature || null,
        started_at: at,
        ended_at: null,
        outcome: null,
        cost_usd: null,
      },
    ];
    writeItem(ctx.dir, started);
    audit(ctx.dir, { at, actor: "feedback", action: "attempt-start", item_id: item.id, signature: item.signature, policy: { rule: decision.rule }, evidence_hash: null });
    if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "attempt", item: started }, null, 2));
    else console.log(`attempt ${started.attempts.length} started for ${item.id} (strategy ${started.attempts[started.attempts.length - 1].strategy_hash})`);
    return 0;
  }
  if (flags.end) {
    const outcome = need(flags, "outcome", "attempt --end");
    if (!["pass", "fail-same", "fail-different", "blocked"].includes(outcome)) throw new Error("attempt --end: outcome must be pass|fail-same|fail-different|blocked");
    const attempts = (item.attempts || []).slice();
    const idx = [...attempts.keys()].reverse().find((i) => attempts[i].outcome == null);
    if (idx == null) throw new Error("attempt --end: no active attempt");
    const at = nowIso();
    attempts[idx] = { ...attempts[idx], ended_at: at, outcome, cost_usd: flags.cost ? Number(flags.cost) : null };
    let nextState = "escalated";
    let nextAction = "";
    if (outcome === "pass") {
      nextState = "verifying";
      nextAction = `verify the original signal: feedback verify ${item.id} --signal ${item.source === "uat" ? "uat-health" : item.source} --result pass`;
    } else if (outcome === "fail-same") {
      const used = attempts.filter((a) => a.signature === item.signature).length;
      nextState = used < ctx.policy.max_attempts_per_signature ? "queued" : "escalated";
      nextAction = nextState === "queued" ? "retry only with a different strategy" : "attempt budget exhausted — escalate P1 with the attempt table";
    } else if (outcome === "fail-different") {
      nextState = "queued";
      nextAction = "retry: failure changed — re-triage and link the new signature";
    } else {
      nextAction = "blocked — escalate with the exact missing capability";
    }
    let ended = { ...item, attempts };
    if (outcome === "pass") {
      /* One bounded attempt covers reproduce -> diagnose -> fix. Walk the
       * declared state machine instead of jumping straight to verifying, so a
       * fix cannot bypass the diagnosis step it is supposed to prove. */
      for (const step of ["diagnosing", "fixing", "verifying"]) {
        ended = lib.transition(ended, step, { at, by: "feedback", reason: `attempt end: pass (${step})` });
      }
    } else {
      ended = lib.transition(ended, nextState, { at, by: "feedback", reason: `attempt end: ${outcome}` });
    }
    ended.next_action = nextAction;
    writeItem(ctx.dir, ended);
    audit(ctx.dir, { at, actor: "feedback", action: "attempt-end", item_id: item.id, signature: item.signature, policy: { outcome }, evidence_hash: null });
    if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "attempt", item: ended }, null, 2));
    else console.log(`attempt ${idx + 1} ended ${outcome} — ${item.id} is ${ended.state}\n  next: ${nextAction}`);
    return 0;
  }
  throw new Error("attempt: pass --start or --end");
}

function cmdVerify(flags, ctx) {
  const items = readItems(ctx.dir);
  const item = idMatch(items, targetId(flags, "verify"));
  const result = need(flags, "result", "verify");
  if (!["pass", "fail"].includes(result)) throw new Error("verify: --result must be pass|fail");
  const at = nowIso();
  const window = lib.verifyDecision(item, ctx.policy, ctx.now);
  if (!window.allowed) throw new Error(`verify refused (${window.rule}): ${window.reason}`);
  let next;
  if (result === "pass") {
    const lesson = item.lesson || lessonFromFlags(flags, ctx, item);
    next = lib.transition(item, "resolved", { at, by: "feedback", reason: "original signal green" });
    next.lesson = lesson;
    next.resolution = { at, signal: flags.signal || item.source, evidence: String(flags.evidence || "").slice(0, 500), lesson: lesson ? lesson.schema : null };
    next.next_action = lib.playbookReady(next)
      ? `closed — promote the lesson: feedback playbook promote ${item.id}`
      : "closed — lesson and guard recorded";
    if (!item.lesson) recordLesson(ctx, item, lesson);
  } else {
    next = lib.transition(item, "queued", { at, by: "feedback", reason: "verification failed" });
    next.next_action = "still red — retry only with a new hypothesis, or escalate";
  }
  writeItem(ctx.dir, next);
  audit(ctx.dir, { at, actor: "feedback", action: "verify", item_id: item.id, signature: item.signature, policy: { result }, evidence_hash: null });
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "verify", item: next }, null, 2));
  else console.log(`${item.id}: verify ${result} — state ${next.state}`);
  return 0;
}

function cmdResolve(flags, ctx) {
  const items = readItems(ctx.dir);
  const item = idMatch(items, targetId(flags, "resolve"));
  if (item.state !== "verifying") throw new Error(`resolve: ${item.id} is ${item.state}, not verifying — a fix is not done until the original signal is green`);
  if (!lib.loopEnabled(ctx.policy)) throw new Error("resolve: feedback loop is off — an in-flight attempt cannot land");
  if (lib.rollbackRequired(item) && !lib.rollbackSatisfied(item)) {
    throw new Error(`resolve: ${item.id} is a UAT/deploy signal — record the rollback plan first: feedback rollback ${item.id} --plan "..."`);
  }
  if (!lib.approvalSatisfied(item)) throw new Error(`resolve: high-risk item requires an approval artifact — run ${lib.approvalCommand(item)}`);
  const at = nowIso();
  const lesson = item.lesson || lessonFromFlags(flags, ctx, item);
  const next = lib.transition(item, "resolved", { at, by: "feedback", reason: "resolved with evidence" });
  next.lesson = lesson;
  next.resolution = { at, signal: item.source, evidence: need(flags, "evidence", "resolve").slice(0, 500), lesson: lesson ? lesson.schema : null };
  next.next_action = lib.playbookReady(next)
    ? `closed — promote the lesson: feedback playbook promote ${item.id}`
    : "closed — lesson and guard recorded";
  if (!item.lesson) recordLesson(ctx, item, lesson);
  writeItem(ctx.dir, next);
  audit(ctx.dir, { at, actor: "feedback", action: "resolve", item_id: item.id, signature: item.signature, policy: { state: "resolved" }, evidence_hash: lib.sha256(String(flags.evidence)).slice(0, 16) });
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "resolve", item: next }, null, 2));
  else console.log(`${item.id}: resolved`);
  return 0;
}

function cmdEscalate(flags, ctx) {
  const items = readItems(ctx.dir);
  const item = idMatch(items, targetId(flags, "escalate"));
  const reason = need(flags, "reason", "escalate");
  const at = nowIso();
  const next = lib.transition(item, "escalated", { at, by: "feedback", reason });
  next.next_action = `escalated: ${reason}`;
  next.escalation = { at, by: "feedback", reason, template: lib.escalationTemplate(item, ctx.policy) };
  writeItem(ctx.dir, next);
  audit(ctx.dir, { at, actor: "feedback", action: "escalate", item_id: item.id, signature: item.signature, policy: { reason }, evidence_hash: null });
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "escalate", item: next }, null, 2));
  else {
    console.log(`${item.id}: escalated — ${reason}`);
    for (const line of next.escalation.template.split("\n")) console.log(`  ${line}`);
  }
  return 0;
}

/* ------------------------------------------------------- lessons & playbook */

function lessonsFile(ctx) {
  return path.join(ctx.dir, "lessons.jsonl");
}

function recordLesson(ctx, item, lesson) {
  fs.mkdirSync(ctx.dir, { recursive: true });
  fs.appendFileSync(lessonsFile(ctx), JSON.stringify({ at: lesson.at, item_id: item.id, ...lesson }) + "\n");
}

/* Phase 4 closes the learning half of the loop: a resolved item must leave a
 * structured lesson and a guard. A product/security fix additionally needs an
 * existing regression-test file; the guard may be that file or an executable
 * gate command. Everything is flattened to one line by lib.buildLesson so a
 * lesson cannot forge a playbook heading. */
function lessonFromFlags(flags, ctx, item) {
  if (!ctx.policy.lesson_required) return item.lesson || null;
  const built = lib.buildLesson(item, {
    cause: flags.cause,
    fix: flags.fix,
    guard: flags.guard,
    regression_test: flags["regression-test"],
    confidence: flags.confidence,
    at: nowIso(),
  });
  if (built.errors.length) {
    throw new Error(`lesson required — ${built.errors.join("; ")}\n  pass --cause "..." --fix "..." --guard <test-or-gate>`);
  }
  const guard = built.lesson.guard;
  const command = /^(npm|node|npx|pnpm|yarn|gh|bash|sh)\b/.test(guard);
  if (!command && !fs.existsSync(path.resolve(ctx.root, guard))) {
    throw new Error(`guard must be an existing regression test/gate path or a command: ${guard}`);
  }
  if (["product", "security"].includes(item.class)) {
    const test = built.lesson.regression_test || (!command ? guard : null);
    if (!test) throw new Error("product/security fixes need --regression-test <existing test file>");
    if (!fs.existsSync(path.resolve(ctx.root, test))) throw new Error(`regression test not found: ${test}`);
    built.lesson.regression_test = test;
  } else if (built.lesson.regression_test && !fs.existsSync(path.resolve(ctx.root, built.lesson.regression_test))) {
    throw new Error(`regression test not found: ${built.lesson.regression_test}`);
  }
  return built.lesson;
}

function cmdLesson(flags, ctx) {
  const item = idMatch(readItems(ctx.dir), targetId(flags, "lesson"));
  if (item.state !== "verifying") throw new Error(`lesson: ${item.id} is ${item.state}, not verifying`);
  const lesson = lessonFromFlags(flags, ctx, item);
  const at = nowIso();
  const next = { ...item, lesson, next_action: `lesson recorded — resolve with the green evidence: feedback resolve ${item.id} --evidence "..."` };
  writeItem(ctx.dir, next);
  recordLesson(ctx, item, lesson);
  audit(ctx.dir, { at, actor: "feedback", action: "lesson", item_id: item.id, signature: item.signature, policy: { guard: lesson.guard, regression_test: lesson.regression_test }, evidence_hash: null });
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "lesson", item: next }, null, 2));
  else console.log(`${item.id}: lesson recorded (guard ${lesson.guard}) — next: ${next.next_action}`);
  return 0;
}

function cmdPlaybook(flags, ctx) {
  const sub = flags._[1] || "list";
  const file = flags.playbook ? path.resolve(flags.playbook) : path.join(ctx.boardRoot, ".agents", "memory", "feedback-playbook.md");
  const text = playbook.load(file);
  const doc = playbook.parse(text);
  if (sub === "validate") {
    const errors = playbook.validate({ entries: doc.entries, cap: ctx.policy.playbook_cap });
    const expiredCount = doc.entries.filter((e) => playbook.expired(e, ctx.now)).length;
    if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "playbook", sub, file, entries: doc.entries.length, expired: expiredCount, errors }, null, 2));
    else {
      console.log(`playbook: ${doc.entries.length} entr${doc.entries.length === 1 ? "y" : "ies"} (cap ${ctx.policy.playbook_cap}), ${expiredCount} expired`);
      for (const e of errors) console.log(`  x ${e}`);
    }
    return errors.length ? 1 : 0;
  }
  if (sub === "list" || sub === "show") {
    const id = flags._[2];
    const entries = id ? [playbook.find(doc, id)].filter(Boolean) : doc.entries;
    if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "playbook", sub, file, entries }, null, 2));
    else if (!entries.length) console.log("playbook: empty");
    else for (const e of entries) console.log(`${e.marker} ${e.title}\n  guard: ${e.fields.guard} · reviewed_by ${e.fields.reviewed_by} · expires ${e.fields.expires_at}`);
    return entries.length ? 0 : 1;
  }
  if (sub === "promote") {
    const id = flags._[2] || flags.id;
    if (!id) throw new Error("playbook promote: pass an item id");
    const item = idMatch(readItems(ctx.dir), id);
    if (!item.lesson) throw new Error(`playbook promote: ${item.id} has no lesson — resolve it with --cause/--fix/--guard first`);
    if (!flags.by && !lib.playbookReady(item)) {
      throw new Error(`playbook promote: ${item.id} has one occurrence — needs a human reviewer (--by <who>) or a second confirming occurrence`);
    }
    const entry = playbook.entryFromLesson(item.lesson, {
      reviewedBy: flags.by || "recurrence",
      expiryDays: ctx.policy.playbook_expiry_days,
      now: ctx.now,
      title: item.title,
    });
    const result = playbook.upsert(text, entry, { cap: ctx.policy.playbook_cap, now: ctx.now });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, result.text);
    const at = nowIso();
    audit(ctx.dir, { at, actor: flags.by ? `human:${flags.by}` : "feedback:recurrence", action: "playbook-promote", item_id: item.id, signature: item.signature, policy: { replaced: result.replaced, pruned: result.pruned, entries: result.entries }, evidence_hash: null });
    if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "playbook", sub, file, entry, ...result }, null, 2));
    else console.log(`${item.id}: ${result.replaced ? "updated" : "promoted"} in ${file} (${result.entries} entries)`);
    return 0;
  }
  throw new Error(`playbook: unknown subcommand "${sub}" (list|show|promote|validate)`);
}

function cmdEval(flags, ctx) {
  const doc = readJsonFile(path.join(__dirname, "qa", "feedback-fixtures.json"), "eval fixtures");
  const result = feedbackEval.evaluate(doc, lib, ctx.now);
  const probes = feedbackEval.probes(doc, lib, ctx.now);
  const missed = probes.filter((p) => !p.caught);
  const ok = result.ok && missed.length === 0;
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "eval", ok, checked: result.checked, failures: result.failures, probes }, null, 2));
  else {
    console.log(`feedback eval: ${result.checked} fixture(s) ${result.ok ? "pass" : "FAIL"}`);
    for (const f of result.failures.slice(0, 8)) console.log(`  x ${f.id} ${f.key}: expected ${f.want}, got ${f.got}`);
    for (const p of probes) console.log(`  probe ${p.name}: ${p.caught ? "caught" : "MISSED"} (${p.failures} failure(s))`);
  }
  return ok ? 0 : 1;
}

function sinceStart(value, now) {
  const m = /^(\d+)([dh])$/.exec(String(value || ""));
  if (!m) return null;
  const ms = Number(m[1]) * (m[2] === "d" ? 86400000 : 3600000);
  return Date.parse(now || new Date().toISOString()) - ms;
}

function cmdReport(flags, ctx) {
  let items = readItems(ctx.dir);
  const since = sinceStart(flags.since, ctx.now);
  if (since) items = items.filter((i) => Date.parse(i.last_seen) >= since);
  const m = lib.metrics(items, ctx.now, ctx.policy);
  if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "report", since: flags.since || null, ...m }, null, 2));
  else {
    const pct = (v) => (v == null ? "n/a" : v + "%");
    console.log(`feedback report${flags.since ? ` (since ${flags.since})` : ""}`);
    console.log(`  inbox: ${m.open} open / ${m.total} item(s), ${m.observations} observation(s)`);
    console.log(`  classes: ${Object.entries(m.by_class).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(" ") || "none"}`);
    console.log(`  resolved: ${m.resolved}, escalated: ${m.escalated}, quarantined: ${m.quarantined}, recurrence: ${m.recurrence} (7d ${m.recurrence_7d}, 30d ${m.recurrence_30d})`);
    console.log(`  attempts: ${m.attempts}, first-attempt success: ${pct(m.first_attempt_success)}, MTTR: ${m.mttr_hours == null ? "n/a" : m.mttr_hours + "h"}, oldest open: ${m.oldest_open_hours == null ? "n/a" : m.oldest_open_hours + "h"}`);
    console.log(`  outcome: auto-fix ${pct(m.auto_fix_rate)}, false-fix ${pct(m.false_fix_rate)}, escalation ${pct(m.escalation_rate)}, capture ${pct(m.capture_rate)}`);
    console.log(`  learning: ${m.lessons} lesson(s), ${m.playbook_ready} playbook-ready`);
    if (m.top_signatures.length) console.log(`  top: ${m.top_signatures.map((s) => `${s.sig8}×${s.occurrences}`).join(" ")}`);
    console.log(`  cost: $${m.cost_usd} ($${m.cost_per_fix == null ? "n/a" : m.cost_per_fix}/fix)`);
  }
  return 0;
}

/* Bounded poller: `--once` captures the current failing runs and exits; the
 * loop form re-reads at most `--max-polls` times with a fixed interval, so a
 * watch never becomes an unbounded background agent. */
function parseInterval(value) {
  const m = /^(\d+)([smh])$/.exec(String(value || "5m"));
  if (!m) throw new Error(`watch: invalid --interval "${value}" (use 30s, 5m, 1h)`);
  return Number(m[1]) * ({ s: 1000, m: 60000, h: 3600000 }[m[2]]);
}

function cmdWatch(flags, ctx) {
  const interval = parseInterval(flags.interval || "5m");
  const polls = flags.once ? 1 : Math.max(1, Number(flags["max-polls"]) || 12);
  const source = flags.source === "uat" ? "uat" : "ci";
  let needsWork = false;
  for (let i = 0; i < polls; i++) {
    const rows = loadCiRows(flags, ctx.root);
    const signals = adapters.ciSignals(rows, { source });
    const results = signals.map((signal) => capture(signal, ctx));
    const board = applyBoard(results, ctx, flags);
    if (results.some((r) => r.enabled && ["queued", "escalated", "quarantined"].includes(r.item.state))) needsWork = true;
    if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "watch", poll: i + 1, results, board }, null, 2));
    else {
      console.log(`feedback watch ${i + 1}/${polls}: ${results.length} failing run(s)`);
      for (const r of results) if (r.enabled) printItem(r.item);
      for (const b of board) if (b.action !== "link" && b.action !== "none") console.log(`  board: ${b.action} ${b.id || ""} ${b.ok ? "ok" : "FAILED"}`);
    }
    if (i + 1 < polls) spawnSync(process.execPath, ["-e", `setTimeout(()=>{},${interval})`], { timeout: interval + 5000 });
  }
  return needsWork ? 1 : 0;
}

function main(argv) {
  const parsed = parseArgs(argv);
  const flags = parsed.flags;
  flags._ = parsed._;
  const command = parsed._[0];
  if (!command || flags.help) {
    console.log(USAGE);
    return flags.help ? 0 : 2;
  }
  if (command === "watch" && flags.help) {
    console.log(USAGE);
    return 0;
  }
  const root = projectRoot(flags);
  const ctx = {
    root,
    dir: ledgerDir(root, flags),
    boardRoot: flags["board-root"] ? path.resolve(flags["board-root"]) : mainCheckout(root),
    policy: loadPolicy(root),
    now: nowIso(),
  };
  switch (command) {
    case "watch":
      return cmdWatch(flags, ctx);
    case "add":
      return cmdAdd(flags, ctx);
    case "ingest":
      return cmdIngest(flags, ctx);
    case "list":
      return cmdList(flags, ctx);
    case "show":
      return cmdShow(flags, ctx);
    case "classify":
      return cmdClassify(flags, ctx);
    case "next":
      return cmdNext(flags, ctx);
    case "guard":
      return cmdGuard(flags, ctx);
    case "rollback":
      return cmdRollback(flags, ctx);
    case "attempt":
      return cmdAttempt(flags, ctx);
    case "rerun":
      return cmdRerun(flags, ctx);
    case "quarantine":
      return cmdQuarantine(flags, ctx);
    case "approve":
      return cmdApprove(flags, ctx);
    case "prepare":
      return cmdPrepare(flags, ctx);
    case "verify":
      return cmdVerify(flags, ctx);
    case "lesson":
      return cmdLesson(flags, ctx);
    case "resolve":
      return cmdResolve(flags, ctx);
    case "escalate":
      return cmdEscalate(flags, ctx);
    case "playbook":
      return cmdPlaybook(flags, ctx);
    case "eval":
      return cmdEval(flags, ctx);
    case "report":
      return cmdReport(flags, ctx);
    case "policy": {
      if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "policy", policy: ctx.policy }, null, 2));
      else console.log(JSON.stringify(ctx.policy, null, 2));
      return 0;
    }
    default:
      console.error(`feedback: unknown command "${command}"\n\n${USAGE}`);
      return 2;
  }
}

if (require.main === module) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error("feedback: " + (e && e.message ? e.message : e));
    process.exit(2);
  }
}

module.exports = { main, parseArgs, ledgerDir, loadPolicy, readItems, capture };
