"use strict";
/* F-181 Phase 0/1 — deterministic verifier, vendored libraries, artifact
 * contracts, owned-path containment, T3 floor, and test-integrity audit. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const artifact = require("../templates/scripts/qa/artifact-verify-lib");
const verifier = require("../templates/scripts/qa/orchestrator-verify");
const scaffold = require("../templates/scripts/qa/feature-scaffold");
const runtimeLib = require("../templates/scripts/qa/runtime-invocation-lib");
const lib = require("../templates/scripts/qa/orchestrator-lib");
const cli = require("../templates/scripts/orchestrator");

function tmp(prefix = "orch-verify-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0 && !args.includes("--dry-run")) {
    if (!/nothing to commit|not a git/i.test(r.stdout + r.stderr)) {
      // tests assert exit codes explicitly where needed
    }
  }
  return r;
}
function initRepo() {
  const dir = tmp();
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "test"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# fixture\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "init"]);
  return dir;
}

function intentDoc(id = "F-1") {
  return `# ${id} — Greeting

status: proposed

## Actor(s)

Operators who run the greeting command.

## Need

They need one deterministic greeting output.

## Outcome

The greeting command prints a fixed message.

## Acceptance criteria

- Running the command prints the expected greeting.
- The change stays inside src/a.js.
`;
}
function planDoc(id = "F-1", owned = ["src/a.js"]) {
  return `# ${id} — plan

status: planned

## Value-first sequence

1. Add the greeting output in src/a.js and verify it.

## Owned files

${owned.map((p) => `- \`${p}\``).join("\n")}

## Read-only files

- \`README.md\`

## Product concepts applied

- Trust from evidence: the deterministic verifier checks the changed file.
`;
}
function qaDoc(id = "F-1", pathName = "src/a.js") {
  return `# QA plan — ${id}

## Coverage map

- ${pathName} -> tests/a.test.js (greeting assertion)

## Parallel-surface & variant audit

- audited: single-surface CLI script; no sibling surface.

## Test budget

- wall-clock: under 30s
- teardown: temp repo removed by test runner
- tier: test:quick

## Oracle & owner

- independent oracle: command output assertion
- single owner: tests/orchestrator-verify.test.js

## Test-design self-check

- [x] T1 bounded wall-clock and hermetic temp dirs
- [x] T7 wired via package.json scripts
`;
}
function writeDocs(root, id = "F-1", opts = {}) {
  const slug = opts.slug || id.toLowerCase();
  const base = path.join(root, ".agents", "features", slug);
  fs.mkdirSync(base, { recursive: true });
  fs.mkdirSync(path.join(root, ".agents", "qa-plans"), { recursive: true });
  fs.mkdirSync(path.join(root, ".agents", "handoffs"), { recursive: true });
  fs.writeFileSync(path.join(base, "intent.md"), opts.intent || intentDoc(id));
  fs.writeFileSync(path.join(base, "plan.md"), opts.plan || planDoc(id, opts.owned || ["src/a.js"]));
  fs.writeFileSync(path.join(root, ".agents", "qa-plans", `${id}.md`), opts.qa || qaDoc(id, (opts.owned || ["src/a.js"])[0]));
  fs.writeFileSync(path.join(root, ".agents", "handoffs", `${id}.md`), `# ${id} — handoff\n`);
  if (opts.scope) fs.writeFileSync(path.join(base, "scope.md"), opts.scope);
  if (opts.diagnosis) fs.writeFileSync(path.join(base, "diagnosis.md"), opts.diagnosis);
  return slug;
}
function designJob(over = {}) {
  return {
    id: "F-1:design",
    feature: "F-1",
    phase: "design",
    state: "running",
    worker: "design",
    risk: "low",
    tier: "T1",
    kind: "feature",
    slug: "f-1",
    owned: [".agents/features/f-1/**", ".agents/qa-plans/F-1.md", ".agents/handoffs/F-1.md"],
    ...over,
  };
}

test("vendored zod/picomatch work and emit Draft 2020-12 schema", () => {
  assert.equal(runtimeLib.WORKER_RESULT_SCHEMA.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.ok(runtimeLib.WORKER_RESULT_SCHEMA.properties.result.enum.includes("needs_input"));
  const parsed = runtimeLib.WorkerResultSchema.safeParse({
    result: "needs_input",
    files_changed: ["src/a.js"],
    evidence: "inspected src/a.js",
    deferred_risks: [],
    blocker: { kind: "missing_context", question: "Which prefix?", attempted: ["src/a.js"] },
  });
  assert.equal(parsed.success, true);
  const bad = runtimeLib.validateWorkerResult({ result: "nope" });
  assert.equal(bad.ok, false);
  assert.match(bad.pretty, /Invalid option|result/i);
  assert.equal(lib.globMatches("src/{a,b}.js", "src/b.js"), true);
  assert.equal(lib.globMatches("src/[ab].js", "src/a.js"), true);
  assert.equal(lib.globMatches("src/[ab].js", "src/c.js"), false);
  assert.equal(lib.globMatches("README.md", "README.md"), true);
});

test("T3 floor classifies sensitive paths and leaves the feature doc chain exempt", () => {
  assert.equal(lib.isHardcodedT3Path("templates/scripts/qa/orchestrator.js"), true);
  assert.equal(lib.isHardcodedT3Path(".github/workflows/ci.yml"), true);
  assert.equal(lib.isHardcodedT3Path("services/app/auth/session.ts"), true);
  assert.equal(lib.isHardcodedT3Path("src/a.js"), false);
  assert.equal(lib.isHardcodedT3Path(".agents/features/f-1/plan.md", { featureId: "F-1", slug: "f-1" }), false);
  assert.equal(lib.isHardcodedT3Path(".agents/qa-plans/F-1.md", { featureId: "F-1" }), false);
  const grade = lib.classifyEffectiveTier({ feature: "F-1", risk: "low", tier: "T1", owned: ["src/a.js"] }, ["src/a.js", ".github/workflows/ci.yml"]);
  assert.equal(grade.tier, "T3");
  assert.equal(grade.risk, "high");
  assert.equal(lib.canAutoLand({ risk: "low", tier: "T1" }, ["src/a.js"]), true);
  assert.equal(lib.canAutoLand({ risk: "low", tier: "T1" }, [".github/workflows/ci.yml"]), false);
});

test("untouched feature-scaffold artifacts are rejected by shared validation and check-product", () => {
  const id = "F-9";
  const files = scaffold.skeletons(id, { slug: "f-9", title: "test", risk: "low", kind: "feature" });
  const opts = { skeletonFiles: files, path: ".agents/features/f-9/intent.md" };
  const intent = files[".agents/features/f-9/intent.md"];
  const plan = files[".agents/features/f-9/plan.md"];
  const qa = files[".agents/qa-plans/F-9.md"];
  assert.ok(artifact.validateIntent(intent, opts).length > 0);
  assert.ok(artifact.validatePlan(plan, { ...opts, path: ".agents/features/f-9/plan.md" }).length > 0);
  assert.ok(artifact.validateQaPlan(qa, { ...opts, path: ".agents/qa-plans/F-9.md" }).length > 0);

  // end-to-end check-product on a temp tree with only the untouched scaffold
  const dir = tmp();
  const qaDir = path.join(dir, "scripts", "qa");
  fs.mkdirSync(qaDir, { recursive: true });
  for (const rel of ["check-product.js", "artifact-verify-lib.js", "feature-scaffold.js", "diagnosis-lib.js"]) {
    fs.copyFileSync(path.join(ROOT, "templates/scripts/qa", rel), path.join(qaDir, rel));
  }
  fs.mkdirSync(path.join(qaDir, "vendor"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "templates/scripts/qa/vendor/picomatch.cjs"), path.join(qaDir, "vendor", "picomatch.cjs"));
  scaffold.scaffold(dir, { id, slug: "f-9", title: "test", risk: "low", kind: "feature" });
  const r = spawnSync(process.execPath, [path.join(qaDir, "check-product.js")], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /placeholder|scaffold|missing/i);
});

test("valid authored artifacts pass the deterministic design verifier", () => {
  const dir = initRepo();
  writeDocs(dir, "F-1");
  const res = verifier.verifyDesign(dir, designJob());
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.effectiveTier, "T1");
});

test("design verifier rejects placeholders, missing owned files and incomplete QA plans", () => {
  const dir = initRepo();
  writeDocs(dir, "F-1", {
    intent: `# F-1 — Greeting\n\n## Actor(s)\n\n(Who has the need.)\n\n## Need\n\n? \n\n## Outcome\n\nReal outcome.\n\n## Acceptance criteria\n\n- ?\n`,
    plan: `# F-1 — plan\n\n## Value-first sequence\n\n1. Real step.\n\n## Owned files\n\n- ?\n\n## Product concepts applied\n\n- Trust.\n`,
    qa: `# QA\n\n## Coverage map\n\n| ? | ? |\n|---|---|\n\n## Parallel-surface & variant audit\n\n- ?\n\n## Test budget\n\n- wall-clock:\n- teardown:\n- tier:\n`,
  });
  const res = verifier.verifyDesign(dir, designJob());
  assert.equal(res.ok, false);
  const codes = res.failures.map((f) => f.code);
  assert.ok(codes.includes("missing_acceptance") || codes.includes("missing_section"));
  assert.ok(codes.includes("missing_owned"));
  assert.ok(codes.includes("missing_section"));
});

test("bug design requires a valid diagnosis and high-risk requires scope", () => {
  const dir = initRepo();
  writeDocs(dir, "F-1", { owned: ["src/a.js"], intent: intentDoc(), plan: planDoc(), qa: qaDoc() });
  const bug = verifier.verifyDesign(dir, designJob({ kind: "bug", tier: "T1", steps: ["diagnose", "spec"] }));
  assert.equal(bug.ok, false);
  assert.ok(bug.failures.some((f) => /diagnosis/i.test(f.message)));

  const high = verifier.verifyDesign(dir, designJob({ risk: "high", tier: "T3", kind: "feature" }));
  assert.equal(high.ok, false);
  assert.ok(high.failures.some((f) => /scope\.md/i.test(f.path || f.message)));
});

test("deriveOwned parses ## Owned files only, accepts root files and excludes Read-only", () => {
  const dir = initRepo();
  const slug = writeDocs(dir, "F-1", {
    plan: `# F-1 — plan\n\n## Value-first sequence\n\n1. Step.\n\n## Owned files\n\n- \`README.md\`\n- \`src/a.js\`\n- \`src/**/*.ts\`\n\n## Read-only files\n\n- \`src/secret.js\`\n\n## Product concepts applied\n\n- Trust.\n`,
  });
  const owned = cli.deriveOwned(dir, "F-1", slug);
  assert.deepEqual(owned.sort(), ["README.md", "src/**/*.ts", "src/a.js"]);
  const derived = artifact.parseOwnedFiles(`# plan\n\n## Read-only files\n\n- \`src/read-only.js\`\n`);
  assert.deepEqual(derived, []);
});

test("implement verifier enforces diff containment, T3 floor and test integrity", () => {
  const dir = initRepo();
  writeDocs(dir, "F-1");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tests", "a.test.js"), "const a = 1;\nassert.equal(a, 1);\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "docs+tests"]);
  const baseSha = git(dir, ["rev-parse", "HEAD"]).stdout.trim();
  const job = {
    id: "F-1:implement",
    feature: "F-1",
    phase: "implement",
    state: "running",
    risk: "low",
    tier: "T1",
    kind: "feature",
    slug: "f-1",
    owned: ["src/a.js", "tests/a.test.js"],
    baseSha,
  };

  // no changes -> red
  let res = verifier.verifyImplement(dir, job, { baseSha });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.code === "no_changes"));

  // in-scope change -> green
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "a.js"), "module.exports = 1;\n");
  res = verifier.verifyImplement(dir, job, { baseSha });
  assert.equal(res.ok, true, JSON.stringify(res.failures));

  // out-of-scope change -> policy violation
  fs.writeFileSync(path.join(dir, "src", "other.js"), "module.exports = 2;\n");
  res = verifier.verifyImplement(dir, job, { baseSha });
  assert.equal(res.ok, false);
  assert.equal(res.policyViolation, true);
  assert.ok(res.failures.some((f) => f.code === "out_of_scope" && f.path === "src/other.js"));
  fs.rmSync(path.join(dir, "src", "other.js"));

  // assertion deletion -> policy violation
  fs.writeFileSync(path.join(dir, "tests", "a.test.js"), "const a = 1;\n");
  res = verifier.verifyImplement(dir, job, { baseSha });
  assert.equal(res.policyViolation, true);
  assert.ok(res.failures.some((f) => f.code === "test_assertion_deleted"));

  // added .only -> policy violation
  fs.writeFileSync(path.join(dir, "tests", "a.test.js"), "test.only('x', () => {});\n");
  res = verifier.verifyImplement(dir, job, { baseSha });
  assert.equal(res.policyViolation, true);
  assert.ok(res.failures.some((f) => f.code === "test_integrity"));
});

test("malformed worker JSON stays advisory: valid deterministic artifact still passes verification", () => {
  const dir = initRepo();
  writeDocs(dir, "F-1");
  const res = verifier.verifyDesign(dir, designJob());
  const junk = runtimeLib.validateWorkerResult(null);
  assert.equal(junk.ok, false);
  assert.equal(res.ok, true);
});

test("deployed F-181 QA modules and vendor bundles are byte-identical to templates", () => {
  for (const rel of [
    "scripts/qa/artifact-verify-lib.js",
    "scripts/qa/orchestrator-policy.js",
    "scripts/qa/orchestrator-preflight.js",
    "scripts/qa/orchestrator-verify.js",
    "scripts/qa/worker-adapter.js",
    "scripts/qa/vendor/zod.cjs",
    "scripts/qa/vendor/picomatch.cjs",
  ]) {
    const template = fs.readFileSync(path.join(ROOT, "templates", rel), "utf8");
    const deployed = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.equal(deployed, template, `${rel} deployed copy matches template`);
  }
});
