"use strict";
/*
 * Checkout freshness in orient (stale-checkout postmortem, W7).
 *
 * A session that starts on a behind or diverged primary checkout reads an older
 * tree. orient must report ahead/behind and tell the agent to reconcile before
 * starting feature work; silence is what let a checkout stay stale for ~23h.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const orient = require("../templates/scripts/orient.js");
const ship = require("../templates/scripts/ship.js");

const git = (cwd, args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "orient-checkout-"));

function fixture() {
  const origin = tmp();
  git(origin, ["init", "--bare", "-q", "-b", "main"]);
  const target = tmp();
  git(target, ["init", "-q", "-b", "main"]);
  git(target, ["config", "user.email", "t@t.t"]);
  git(target, ["config", "user.name", "t"]);
  fs.writeFileSync(path.join(target, "README.md"), "seed\n", "utf8");
  git(target, ["add", "-A"]);
  git(target, ["commit", "-q", "-m", "seed"]);
  git(target, ["remote", "add", "origin", origin]);
  git(target, ["push", "-q", "-u", "origin", "main"]);
  const advance = (file) => {
    const other = tmp();
    execFileSync("git", ["clone", "-q", origin, other], { encoding: "utf8" });
    git(other, ["config", "user.email", "o@o.o"]);
    git(other, ["config", "user.name", "o"]);
    fs.writeFileSync(path.join(other, file), "upstream\n", "utf8");
    git(other, ["add", "-A"]);
    git(other, ["commit", "-q", "-m", `advance ${file}`]);
    git(other, ["push", "-q", "origin", "main"]);
  };
  return { target, advance };
}

test("orient reports a behind checkout and blocks feature work", () => {
  const { target, advance } = fixture();
  advance("upstream.txt");
  git(target, ["fetch", "-q", "origin"]);

  const o = orient.collectOrient({ root: target });
  assert.equal(o.repo.checkoutState, "behind");
  assert.equal(o.repo.behind, 1);
  assert.equal(o.repo.ahead, 0);
  const human = orient.printHuman(o);
  assert.match(human, /sync:\s+main\.\.\.origin\/main · behind/);
  assert.match(human, /CHECKOUT STALE — do not start feature work/);
  const brief = orient.printBrief(o);
  assert.match(brief, /sync main\.\.\.origin\/main: behind/);
  assert.match(brief, /DO NOT start feature work until reconciled/);
});

test("orient names a diverged checkout with both counts", () => {
  const { target, advance } = fixture();
  advance("upstream.txt");
  git(target, ["fetch", "-q", "origin"]);
  fs.writeFileSync(path.join(target, "local.txt"), "local\n", "utf8");
  git(target, ["add", "-A"]);
  git(target, ["commit", "-q", "-m", "local work"]);

  const o = orient.collectOrient({ root: target });
  assert.equal(o.repo.checkoutState, "diverged");
  assert.equal(o.repo.ahead, 1);
  assert.equal(o.repo.behind, 1);
  const human = orient.printHuman(o);
  assert.match(human, /sync:\s+main\.\.\.origin\/main · diverged \(1 ahead, 1 behind\)/);
  assert.match(human, /CHECKOUT DIVERGED/);
});

test("orient leaves a current checkout unflagged", () => {
  const { target } = fixture();
  const o = orient.collectOrient({ root: target });
  assert.equal(o.repo.checkoutState, "current");
  assert.doesNotMatch(orient.printHuman(o), /CHECKOUT (STALE|DIVERGED)/);
});

test("orient blocks on a landed-unconverged record that ship wrote", () => {
  const dir = tmp();
  ship.writeLandingState(dir, {
    sha: "882ba3b",
    base: "main",
    upstream: "origin/main",
    reason: "main is diverged",
    command: "git -C /repo pull --rebase",
  });

  const o = orient.collectOrient({ root: dir });
  assert.equal(o.landing.status, "landed-unconverged");
  assert.match(
    orient.printHuman(o),
    /LANDING UNCONVERGED — 882ba3b landed on origin\/main but this checkout is not current \(main is diverged\)/
  );
  assert.match(orient.printHuman(o), /Run: git -C \/repo pull --rebase/);
  assert.match(orient.printBrief(o), /LANDING UNCONVERGED/);

  ship.clearLandingState(dir);
  assert.equal(orient.collectOrient({ root: dir }).landing, null);
  assert.doesNotMatch(orient.printHuman(orient.collectOrient({ root: dir })), /LANDING UNCONVERGED/);
});
