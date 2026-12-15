"use strict";
/*
 * F-081 corrective gates (postmortem of the self-healing blind loop):
 *
 *  6. A high-risk feature may not close on unit fixtures alone — its QA plan
 *     must carry a real `## Live proof` (command, observation, timestamp,
 *     environment, proves).
 *  7. Every repo-relative path named in a CHANGED feature doc / QA plan must
 *     exist at land time (the referenced-but-never-committed QA plan lesson).
 *  8. A high-risk feature must record the strongest falsification and the
 *     discriminating test that answered it.
 *
 * The gate is forward-only: only features whose docs / QA plan are in the diff
 * are checked, so legacy high-risk features are not retro-failed.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SOURCE = path.join(__dirname, "..", "templates", "scripts", "qa");

const LIVE = `
## Live proof

- command: node tests/real.test.js
- observation: exit 0, fixture green
- timestamp: 2026-12-06T22:00:00Z
- environment: temp git fixture
- proves: the high-risk gate exercises the real gate script
`;

const FALSIFICATION = `
## Falsification

- strongest-alternative: the gate is green because it checks nothing
- discriminating-test: remove a live-proof key and assert exit 1
- outcome: red without the section, green with it
`;

function fixture({ live = LIVE, falsification = FALSIFICATION, reference = "tests/real.test.js" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-proof-"));
  fs.mkdirSync(path.join(root, "scripts", "qa"), { recursive: true });
  fs.copyFileSync(path.join(SOURCE, "check-qa-plan.js"), path.join(root, "scripts/qa/check-qa-plan.js"));
  fs.copyFileSync(path.join(SOURCE, "diagnosis-lib.js"), path.join(root, "scripts/qa/diagnosis-lib.js"));
  fs.copyFileSync(path.join(SOURCE, "artifact-verify-lib.js"), path.join(root, "scripts/qa/artifact-verify-lib.js"));
  fs.copyFileSync(path.join(SOURCE, "feature-scaffold.js"), path.join(root, "scripts/qa/feature-scaffold.js"));
  fs.mkdirSync(path.join(root, "scripts/qa/vendor"), { recursive: true });
  fs.copyFileSync(path.join(SOURCE, "vendor/picomatch.cjs"), path.join(root, "scripts/qa/vendor/picomatch.cjs"));
  fs.writeFileSync(path.join(root, ".gitkeep"), "");

  spawnSync("git", ["init", "-q", "."], { cwd: root });
  spawnSync("git", ["add", "-A"], { cwd: root });
  spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: root });

  // Changed after the baseline commit so the diff-scoped gate sees them.
  fs.mkdirSync(path.join(root, ".agents", "features", "f-200"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".agents/features/f-200/meta.json"),
    JSON.stringify({ id: "F-200", kind: "feature", risk: "high" })
  );
  fs.mkdirSync(path.join(root, "tests"), { recursive: true });
  fs.writeFileSync(path.join(root, "tests", "real.test.js"), "// real oracle surfaced by the fixture\n");
  fs.writeFileSync(
    path.join(root, ".agents/features/f-200/intent.md"),
    `# F-200 — intent\n\nOracle: \`${reference}\`\n`
  );
  fs.mkdirSync(path.join(root, ".agents", "qa-plans"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".agents/qa-plans/f-200.md"),
    `# QA plan — F-200\n\n## Coverage map\n\n- tests/real.test.js -> test:quick::fixture\n${live}${falsification}`
  );
  return root;
}

function run(root) {
  return spawnSync(process.execPath, ["scripts/qa/check-qa-plan.js", "--base", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
}

test("high-risk feature with live proof, falsification and real references passes", () => {
  const res = run(fixture());
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /referenced paths exist/);
});

test("high-risk feature missing ## Live proof fails", () => {
  const res = run(fixture({ live: "" }));
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /missing real "- command:" in ## Live proof/);
});

test("high-risk feature missing ## Falsification fails", () => {
  const res = run(fixture({ falsification: "" }));
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /missing real "- strongest-alternative:" in ## Falsification/);
});

test("a changed doc that names a missing path fails reference integrity", () => {
  const res = run(fixture({ reference: "tests/never-shipped.test.js" }));
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /references missing path `tests\/never-shipped\.test\.js`/);
});
