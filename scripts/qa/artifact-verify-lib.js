"use strict";
/*
 * artifact-verify-lib — shared deterministic artifact contracts.
 *
 * Both the build-time gates (`test:product`) and the runtime orchestrator
 * verifier consume this module, so "filled" means exactly one thing. It rejects
 * untouched feature-scaffold skeletons and parenthetical/table placeholders,
 * and parses the structured `## Owned files` section.
 */

const path = require("path");
const featureScaffold = require("./feature-scaffold");
const diagnosisLib = require("./diagnosis-lib");
const picomatch = require("./vendor/picomatch.cjs");

const HEADINGS = Object.freeze({
  actor: /^#{1,6}\s*(Actors?|Who)\b/i,
  need: /^#{1,6}\s*(Need|Why)\b/i,
  outcome: /^#{1,6}\s*Outcome\b/i,
  acceptance: /^#{1,6}\s*Acceptance\s+criteria\b/i,
  assumptions: /^#{1,6}\s*Assumptions\b/i,
  sequence: /^#{1,6}\s*(Value[ -]first\s+(sequence|order)|Sequence)\b/i,
  concepts: /^#{1,6}\s*Product\s+concepts\s+applied\b/i,
  owned: /^#{1,6}\s*Owned\s+files\b/i,
  readOnly: /^#{1,6}\s*Read[- ]only(\s+files)?\b/i,
  constraints: /^#{1,6}\s*Technical\s+constraints\b/i,
  blast: /^#{1,6}\s*Blast\s+radius\b/i,
  api: /^#{1,6}\s*Data-model\s*\/\s*API\s+impact\b/i,
  coverage: /^#{1,6}\s*Coverage\s+map\b/i,
  parallel: /^#{1,6}\s*Parallel-surface\s*&\s*variant\s+audit\b/i,
  budget: /^#{1,6}\s*Test\s+budget\b/i,
  oracle: /^#{1,6}\s*Oracle\s*&\s*owner\b/i,
  selfCheck: /^#{1,6}\s*Test-design\s+self-check\b/i,
});

function normalizeContent(src) {
  return String(src || "")
    .replace(/\r\n/g, "\n")
    .trim();
}

/* A line is placeholder-only when it carries no authored content. Keep this
 * deliberately shared: a parenthetical scaffold prompt, `?`, an empty `- key:`
 * bullet or an all-empty table row never counts as filled. */
function isPlaceholderLine(raw) {
  const line = String(raw == null ? "" : raw).trim();
  if (!line) return true;
  if (/^<!--/.test(line) || /-->$/.test(line)) return true;
  if (/_TODO:/.test(line)) return true;
  if (/^\([^)]*\)$/.test(line)) return true;
  if (/^[-*+]\s+\([^)]*\)\s*$/.test(line)) return true;
  if (/^\d+[.)]\s+\([^)]*\)\s*$/.test(line)) return true;
  if (/^(?:[-*+]\s+)?\?\s*$/.test(line)) return true;
  if (/^[-*+]\s+?`?\?\s*`?\s*$/.test(line)) return true;
  if (/^[-*+]\s+[^:]+:\s*$/.test(line)) return true;
  if (/^#{1,6}\s+\?+\s*$/.test(line)) return true;
  if (line.startsWith("|") && line.endsWith("|")) {
    const cells = line
      .slice(1, -1)
      .split("|")
      .map((c) => c.trim());
    if (!cells.length) return true;
    if (cells.every((c) => !c || /^:?-{2,}:?$/.test(c))) return true;
    if (cells.every((c) => !c || /^:?-{2,}:?$/.test(c) || /^(?:\?+|_?TODO:?.*|\([^)]*\))$/i.test(c))) {
      return true;
    }
  }
  return false;
}

function isFilled(line) {
  return !isPlaceholderLine(line);
}

/* Filled body lines of the first section whose heading matches `re`. */
function sectionLines(src, re) {
  const lines = String(src || "").split(/\r?\n/);
  let inSec = false;
  const body = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!inSec) {
      if (re.test(line)) inSec = true;
      continue;
    }
    if (/^#{1,6}\s/.test(line)) break;
    if (isFilled(line)) body.push(line);
  }
  return body;
}

function hasSection(src, re) {
  return sectionLines(src, re).length > 0;
}

function hasListItems(src, re) {
  return sectionLines(src, re).some((l) => /^[-*+]\s+\S/.test(l) || /^\d+[.)]\s+\S/.test(l));
}

function skeletonFor(id, opts) {
  const files = featureScaffold.skeletons(String(id || "").toUpperCase(), {
    slug: opts.slug || String(id || "").toLowerCase(),
    title: opts.title || "",
    risk: opts.risk || "low",
    kind: opts.kind || "feature",
    symptom: opts.symptom || "",
  });
  return files;
}

function skeletonMap(id, opts = {}) {
  return skeletonFor(id, opts);
}

function matchesSkeleton(src, skeletonSrc) {
  if (!skeletonSrc) return false;
  return normalizeContent(src) === normalizeContent(skeletonSrc);
}

function sectionMatchesSkeleton(src, skeletonSrc, re) {
  if (!skeletonSrc) return false;
  const a = sectionLines(src, re);
  const b = sectionLines(skeletonSrc, re);
  if (!a.length || !b.length) return false;
  return a.join("\n") === b.join("\n");
}

function fail(failures, code, pathName, section, message, hint) {
  failures.push({ code, path: pathName, section: section || null, message, hint: hint || null });
}

function checkSkeletonFailures(src, rel, skeletonFiles, failures) {
  const skel = skeletonFiles[rel];
  if (!skel) return;
  if (matchesSkeleton(src, skel)) {
    fail(failures, "untouched_scaffold", rel, null, `${rel} still matches the untouched scaffold`, "author every section with feature-specific content");
    return;
  }
  for (const [name, re] of Object.entries(HEADINGS)) {
    if (sectionMatchesSkeleton(src, skel, re)) {
      fail(failures, "untouched_section", rel, name, `${rel} section "${name}" matches the scaffold skeleton`, "replace the scaffold prompt with real content");
    }
  }
}

function validateIntent(src, opts = {}) {
  const rel = opts.path || ".agents/features/intent.md";
  const failures = [];
  if (opts.skeletonFiles) checkSkeletonFailures(src, rel, opts.skeletonFiles, failures);
  const required = [
    ["actor", HEADINGS.actor, "## Actor(s)"],
    ["need", HEADINGS.need, "## Need"],
    ["outcome", HEADINGS.outcome, "## Outcome"],
  ];
  for (const [name, re, label] of required) {
    if (!hasSection(src, re)) fail(failures, "missing_section", rel, name, `${rel}: missing non-placeholder ${label} section`);
  }
  if (!hasListItems(src, HEADINGS.acceptance)) {
    fail(failures, "missing_acceptance", rel, "acceptance", `${rel}: ## Acceptance criteria needs at least one real criterion`);
  }
  if (
    String(src || "")
      .split(/\r?\n/)
      .some((l) => HEADINGS.assumptions.test(l.trim())) &&
    !hasSection(src, HEADINGS.assumptions)
  ) {
    fail(failures, "empty_assumptions", rel, "assumptions", `${rel}: ## Assumptions is empty`);
  }
  return failures;
}

function validateScope(src, opts = {}) {
  const rel = opts.path || ".agents/features/scope.md";
  const failures = [];
  if (opts.skeletonFiles) checkSkeletonFailures(src, rel, opts.skeletonFiles, failures);
  const required = [
    ["constraints", HEADINGS.constraints, "## Technical constraints"],
    ["blast", HEADINGS.blast, "## Blast radius"],
    ["api", HEADINGS.api, "## Data-model / API impact"],
  ];
  for (const [name, re, label] of required) {
    if (!hasSection(src, re)) fail(failures, "missing_section", rel, name, `${rel}: missing non-placeholder ${label} section`);
  }
  return failures;
}

function stripBackticks(line) {
  return String(line || "").replace(/`/g, "");
}

function pathTokensFromLine(line) {
  const raw = String(line || "").trim();
  const ticked = [...raw.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  if (ticked.length) return ticked;
  const cleaned = raw
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/\s+\(\w[^)]*\)\s*$/, "")
    .trim();
  if (!cleaned) return [];
  const first = cleaned.split(/\s+/)[0];
  return [first];
}

function isValidOwnedPath(value) {
  const raw = String(value || "").trim();
  if (!raw) return false;
  if (/^[-*+]\s/.test(raw)) return false;
  if (raw.includes("://") || /\s/.test(raw)) return false;
  if (raw.startsWith("/") || raw.startsWith("~") || raw.startsWith("..")) return false;
  if (/^[A-Za-z]:[\\/]/.test(raw)) return false;
  if (raw.split(/[\\/]/).includes("..")) return false;
  if (/^<.*>$/.test(raw) || /^\(.*\)$/.test(raw)) return false;
  if (isPlaceholderLine(raw)) return false;
  if (raw.startsWith("|") || raw === ")") return false;
  return true;
}

function normalizeOwned(value) {
  return String(value || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "");
}

/* Parse the explicit `## Owned files` section. When absent, fall back to the
 * legacy plan format (backticked paths across plan.md, excluding Read-only). */
function parseOwnedFiles(planText, opts = {}) {
  const text = String(planText || "");
  const lines = text.split(/\r?\n/);
  const ownedHeadingAt = lines.findIndex((l) => HEADINGS.owned.test(l.trim()));
  const seen = new Set();
  if (ownedHeadingAt !== -1) {
    for (let i = ownedHeadingAt + 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (/^#{1,6}\s/.test(line)) break;
      if (!line) continue;
      if (isPlaceholderLine(line)) continue;
      const tokens = pathTokensFromLine(line);
      for (const token of tokens) {
        if (!isValidOwnedPath(token)) continue;
        const p = normalizeOwned(token);
        if (!p) continue;
        if (p.startsWith(".agents/") && !opts.allowAgents) continue;
        seen.add(p);
      }
    }
    return [...seen];
  }
  let inReadOnly = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^#{1,6}\s/.test(line)) {
      inReadOnly = HEADINGS.readOnly.test(line);
      continue;
    }
    if (inReadOnly) continue;
    for (const m of line.matchAll(/`([^`]+)`/g)) {
      const token = m[1];
      if (!isValidOwnedPath(token)) continue;
      const p = normalizeOwned(token);
      if (!p || p.startsWith(".agents/") || p.includes(" ")) continue;
      seen.add(p);
    }
  }
  return [...seen];
}

function validatePlan(src, opts = {}) {
  const rel = opts.path || ".agents/features/plan.md";
  const failures = [];
  if (opts.skeletonFiles) checkSkeletonFailures(src, rel, opts.skeletonFiles, failures);
  if (!hasSection(src, HEADINGS.sequence)) {
    fail(failures, "missing_section", rel, "sequence", `${rel}: missing non-placeholder ## Value-first sequence`);
  }
  if (!hasSection(src, HEADINGS.concepts)) {
    fail(failures, "missing_section", rel, "concepts", `${rel}: missing non-placeholder ## Product concepts applied`);
  }
  const hasOwnedHeading = String(src || "")
    .split(/\r?\n/)
    .some((line) => HEADINGS.owned.test(line.trim()));
  if (!hasOwnedHeading) {
    if (opts.requireOwned !== false) {
      fail(failures, "missing_owned_section", rel, "owned", `${rel}: missing ## Owned files section`);
    }
  } else {
    const owned = parseOwnedFiles(src, { allowAgents: opts.allowAgents });
    if (!owned.length) {
      fail(failures, "missing_owned", rel, "owned", `${rel}: ## Owned files lists no valid repo-relative path or glob`);
    }
  }
  return failures;
}

function coverageIntersectsOwned(src, owned) {
  const lines = sectionLines(src, HEADINGS.coverage);
  const candidates = [];
  for (const line of lines) {
    for (const token of pathTokensFromLine(line)) {
      const p = normalizeOwned(token.replace(/[),;]+$/, ""));
      if (p && !p.startsWith("+")) candidates.push(p);
    }
  }
  for (const candidate of candidates) {
    for (const pattern of owned || []) {
      const g = normalizeOwned(pattern);
      if (!g) continue;
      try {
        if (picomatch.isMatch(candidate, g, { dot: true })) return true;
        if (picomatch.isMatch(g, candidate, { dot: true })) return true;
      } catch (_) {
        /* invalid pattern — ignore */
      }
      if (candidate === g || candidate.startsWith(g.replace(/\/\*\*$/, "") + "/") || g.startsWith(candidate.replace(/\/\*\*$/, "") + "/")) {
        return true;
      }
    }
  }
  return false;
}

function validateQaPlan(src, opts = {}) {
  const rel = opts.path || ".agents/qa-plans/QA.md";
  const failures = [];
  if (opts.skeletonFiles) checkSkeletonFailures(src, rel, opts.skeletonFiles, failures);
  const required = [
    ["coverage", HEADINGS.coverage, "## Coverage map"],
    ["parallel", HEADINGS.parallel, "## Parallel-surface & variant audit"],
    ["budget", HEADINGS.budget, "## Test budget"],
    ["oracle", HEADINGS.oracle, "## Oracle & owner"],
    ["self_check", HEADINGS.selfCheck, "## Test-design self-check"],
  ];
  for (const [name, re, label] of required) {
    if (!hasSection(src, re)) fail(failures, "missing_section", rel, name, `${rel}: missing non-placeholder ${label} section`);
  }
  if (!failures.some((f) => f.section === "budget")) {
    const budget = sectionLines(src, HEADINGS.budget).join("\n").toLowerCase();
    for (const key of ["wall-clock", "teardown", "tier"]) {
      if (!new RegExp(`(?:^|\\n)[-*+]\\s*${key}\\s*:\\s*\\S`).test(budget)) {
        fail(failures, "missing_budget_field", rel, "budget", `${rel}: ## Test budget needs a filled ${key} value`);
      }
    }
  }
  if (!failures.some((f) => f.section === "oracle")) {
    const oracle = sectionLines(src, HEADINGS.oracle).join("\n").toLowerCase();
    for (const key of ["independent oracle", "single owner"]) {
      if (!new RegExp(`(?:^|\\n)[-*+]\\s*${key}\\s*:\\s*\\S`).test(oracle)) {
        fail(failures, "missing_oracle_field", rel, "oracle", `${rel}: ## Oracle & owner needs a filled ${key} value`);
      }
    }
  }
  if (!failures.some((f) => f.section === "coverage")) {
    const coverage = sectionLines(src, HEADINGS.coverage).join("\n");
    if (opts.owned && opts.owned.length && !coverageIntersectsOwned(src, opts.owned)) {
      fail(failures, "coverage_does_not_intersect_owned", rel, "coverage", `${rel}: ## Coverage map does not name any owned path`);
    }
  }
  return failures;
}

function validateDiagnosisArtifact(src, opts = {}) {
  const rel = opts.path || ".agents/features/diagnosis.md";
  const failures = [];
  if (opts.skeletonFiles) checkSkeletonFailures(src, rel, opts.skeletonFiles, failures);
  const meta = { id: String(opts.id || "F-0").toUpperCase(), kind: opts.kind || "bug" };
  if (typeof opts.requiresDiagnosis === "boolean") meta.requiresDiagnosis = opts.requiresDiagnosis;
  const v = diagnosisLib.validateDiagnosis({ meta, diagnosisText: src, id: meta.id });
  for (const e of v.errors || []) {
    fail(failures, e.code || "diagnosis", rel, null, e.message);
  }
  return failures;
}

function skeletonFilesFor(opts = {}) {
  const id = String(opts.id || "").toUpperCase();
  if (!id) return null;
  const slug = opts.slug || id.toLowerCase();
  return featureScaffold.skeletons(id, {
    slug,
    title: opts.title || "",
    risk: opts.risk || "low",
    kind: opts.kind || "feature",
    symptom: opts.symptom || "",
  });
}

module.exports = {
  HEADINGS,
  PLACEHOLDER_KINDS: ["untouched_scaffold", "placeholder"],
  normalizeContent,
  isPlaceholderLine,
  isFilled,
  isFilledLine: isFilled,
  sectionLines,
  hasSection,
  hasListItems,
  skeletonMap,
  skeletonFilesFor,
  matchesSkeleton,
  sectionMatchesSkeleton,
  validateIntent,
  validateScope,
  validatePlan,
  validateQaPlan,
  validateDiagnosisArtifact,
  parseOwnedFiles,
  coverageIntersectsOwned,
  pathTokensFromLine,
  isValidOwnedPath,
  normalizeOwned,
};
