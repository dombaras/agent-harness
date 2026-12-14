#!/usr/bin/env node
"use strict";
/*
 * test:product — product/UX-first gate (harness-shipped).
 *
 * Enforces "product & UX first" at the PLANNING phase, the same way test:qa-plan
 * enforces coverage at the VERIFY phase. A feature that reaches the planning or
 * implementation stage must have defined its user (actor), their need, the
 * outcome, and the acceptance criteria — and a plan (plan.md) must sequence the
 * work value-first and name the product concepts it honors. Tech-first features
 * (a plan with no intent, or an intent that never names a user/need/outcome) fail.
 *
 * Shared placeholder + skeleton validation lives in artifact-verify-lib.js so
 * the build-time gate and the runtime orchestrator verifier can never drift;
 * untouched feature-scaffold skeletons are rejected here too.
 *
 *   node scripts/qa/check-product.js
 *
 * Exit 0 on: no feature docs, or every feature doc satisfying its contract.
 * Exit 1 on: any feature doc missing a required product section.
 */
const fs = require("fs");
const path = require("path");
const artifactVerify = require("./artifact-verify-lib");

const root = path.resolve(__dirname, "..", "..");
const FEATURES_DIR = path.join(root, ".agents", "features");

const failures = [];
const pass = (m) => console.log("  \u2713 " + m);
const fail = (m) => {
  failures.push(m);
  console.log("  \u2717 " + m);
};
const warn = (m) => console.log("  \u26a0 " + m);

console.log("product gate \u2014 planning is product/UX-first (intent \u2192 value-led plan)");

function readMd(p) {
  return fs.readFileSync(p, "utf8");
}

function readMeta(dir, fallbackId) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
    if (meta && typeof meta === "object") return meta;
  } catch (_) {
    /* legacy feature */
  }
  return { id: fallbackId, kind: "feature", risk: "low" };
}

/* Forward-only: features already archived on the canonical board are legacy
 * history and never retro-failed by a new planning contract. */
function archivedIds() {
  const board = path.join(root, "BACKLOG.md");
  if (!fs.existsSync(board)) return new Set();
  const ids = new Set();
  let inArchive = false;
  for (const line of fs.readFileSync(board, "utf8").split(/\r?\n/)) {
    if (/^#{1,6}\s*Archive\b/i.test(line)) {
      inArchive = true;
      continue;
    }
    if (inArchive && /^#{1,6}\s/.test(line)) inArchive = false;
    if (!inArchive) continue;
    const m = line.match(/^\|\s*(F-\d+)\s*\|/i);
    if (m) ids.add(m[1].toUpperCase());
  }
  return ids;
}

function checkIntent(slug, src, opts) {
  const errors = artifactVerify.validateIntent(src, opts);
  if (errors.length) {
    for (const e of errors) fail(`${slug}/intent.md: ${e.message}`);
  } else {
    pass(`${slug}/intent.md: actor \u2192 need \u2192 outcome \u2192 acceptance criteria present`);
  }
}

function checkPlan(slug, src, opts) {
  const errors = artifactVerify.validatePlan(src, { ...opts, requireOwned: false });
  if (errors.length) {
    for (const e of errors) fail(`${slug}/plan.md: ${e.message}`);
  } else {
    pass(`${slug}/plan.md: value-first sequence + product concepts applied present`);
  }
}

// ---- feature tree -----------------------------------------------------------
if (!fs.existsSync(FEATURES_DIR)) {
  warn("no .agents/features/ tree \u2014 nothing to enforce");
  console.log("\nRESULT: green (no feature docs)");
  process.exit(0);
}

const dirs = fs
  .readdirSync(FEATURES_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== "archive" && !d.name.startsWith("."))
  .map((d) => d.name)
  .sort();

if (dirs.length === 0) {
  warn("no live feature docs \u2014 nothing to enforce");
  console.log("\nRESULT: green (no feature docs)");
  process.exit(0);
}

const archived = archivedIds();
for (const slug of dirs) {
  const dir = path.join(FEATURES_DIR, slug);
  const intentPath = path.join(dir, "intent.md");
  const planPath = path.join(dir, "plan.md");
  const hasIntent = fs.existsSync(intentPath);
  const hasPlan = fs.existsSync(planPath);
  const meta = readMeta(dir, slug);
  if (archived.has(String(meta.id || "").toUpperCase())) continue;
  const skeletonFiles = artifactVerify.skeletonFilesFor({
    id: meta.id || slug,
    slug,
    risk: meta.risk || "low",
    kind: meta.kind || "feature",
  });

  if (!hasIntent && !hasPlan) {
    pass(`${slug}: no intent.md/plan.md yet \u2014 not at the planning stage`);
    continue;
  }

  // 1. plan without intent = tech-first
  if (hasPlan && !hasIntent) {
    fail(`${slug}: has plan.md but no intent.md \u2014 never plan around an undefined user need`);
    continue;
  }

  if (hasIntent) {
    checkIntent(slug, readMd(intentPath), {
      path: path.posix.join(".agents", "features", slug, "intent.md"),
      skeletonFiles,
    });
  }
  if (hasPlan) {
    checkPlan(slug, readMd(planPath), {
      path: path.posix.join(".agents", "features", slug, "plan.md"),
      skeletonFiles,
      allowAgents: true,
    });
  }
}

const principlesPath = path.join(root, ".agents", "memory", "product-principles.md");
if (!fs.existsSync(principlesPath)) {
  warn(
    "no .agents/memory/product-principles.md \u2014 fill it in so plans are led by the project's product concepts"
  );
}

console.log(
  "\nRESULT: " +
    (failures.length
      ? `${failures.length} FAILURE(S) \u2014 every feature doc must define its user (actor/need/outcome/acceptance) and plan value-first`
      : "green \u2014 planning is product/UX-first")
);
process.exit(failures.length ? 1 : 0);
