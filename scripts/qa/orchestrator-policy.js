"use strict";
/*
 * orchestrator-policy — pure scheduling policy extracted from orchestrator-lib:
 * design-step sizing, the hardcoded T3 / auto-land path floor, tier elevation,
 * and deterministic outcome routing. No fs, git, clock, network, or children.
 */
const picomatch = require("./vendor/picomatch.cjs");

const DIAGNOSIS_KINDS = new Set(["bug", "incident", "fix"]);
const TIER_ORDER = Object.freeze({ T0: 0, T1: 1, T2: 2, T3: 3 });

function normalizePath(value) {
  return String(value || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "");
}

function asList(value) {
  if (Array.isArray(value)) return value.map((x) => String(x || "").trim()).filter(Boolean);
  if (typeof value === "string") {
    return value
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  }
  return [];
}

function needsDiagnosisKind(kind) {
  return DIAGNOSIS_KINDS.has(String(kind || "").toLowerCase());
}

/* Ordered author steps, sized by risk/tier/kind:
 * - low-risk T0/T1 non-bug features use one consolidated `spec` session;
 * - bug/incident/fix work prepends a `diagnose` step for diagnosis.md;
 * - T2/T3 or high-risk work keeps the full multi-persona chain. */
function designSteps(risk, opts = {}) {
  const job = opts.job || {};
  const kind = String(opts.kind || job.kind || job.brief?.kind || "feature").toLowerCase();
  const rawTier = opts.tier || job.tier || job.brief?.tier || (String(risk || "").toLowerCase() === "high" ? "T3" : "T1");
  const tier = String(rawTier).toUpperCase();
  const highRisk = String(risk || "").toLowerCase() === "high";
  const diagnose = needsDiagnosisKind(kind);
  const small = !highRisk && ["T0", "T1"].includes(tier);
  if (small) return diagnose ? ["diagnose", "spec"] : ["spec"];
  const steps = ["product"];
  if (diagnose) steps.push("diagnose");
  if (highRisk) steps.push("scope");
  steps.push("plan", "qa");
  return steps;
}

/* Hardcoded T3 / auto-land deny path floor (shared with the autonomous-agent
 * upgrade contracts). A change touching any of these paths can never auto-land;
 * the effective tier is deterministically elevated to T3/high. The feature's
 * own doc chain (.agents/features/<slug>/**, QA plan, handoff) is exempt. */
const HARDCODED_T3_FLOOR = Object.freeze([
  "AGENTS.md",
  "GEMINI.md",
  ".agents/**",
  ".opencode/**",
  "templates/**",
  "scripts/qa/**",
  "scripts/*.js",
  "bin/**",
  "contrib/**",
  ".github/workflows/**",
  "**/migrations/**",
  "prisma/schema.prisma",
  "*package*.json",
  "**/package.json",
  "*lock*",
  "**/package-lock.json",
  "tsconfig*.json",
  "eslint*",
  "vitest*",
  "jest*",
  "playwright.config.*",
  "**/auth/**",
  "**/secrets/**",
  "**/payments/**",
  "**/billing/**",
  "Dockerfile*",
  "**/Dockerfile*",
  "infra/**",
  ".env*",
  "**/.env*",
]);

function featureDocChainExempt(pathName, opts = {}) {
  const p = normalizePath(pathName);
  const id = String(opts.featureId || opts.feature || opts.id || "").toUpperCase();
  const slug = String(opts.slug || (id ? id.toLowerCase() : "")).toLowerCase();
  if (slug && (p === `.agents/features/${slug}` || p.startsWith(`.agents/features/${slug}/`))) return true;
  if (/^\.agents\/features\/[^/]+\/meta\.json$/i.test(p)) return true;
  if (id && p.toUpperCase() === `.agents/QA-PLANS/${id}.MD`.toUpperCase()) return true;
  if (id && p.toUpperCase() === `.agents/HANDOFFS/${id}.MD`.toUpperCase()) return true;
  return false;
}

function isHardcodedT3Path(pathName, opts = {}) {
  const p = normalizePath(pathName);
  if (!p) return false;
  if (featureDocChainExempt(p, opts)) return false;
  return HARDCODED_T3_FLOOR.some((pattern) => {
    try {
      return picomatch.isMatch(p, pattern, { dot: true, posixSlashes: true });
    } catch (_) {
      return false;
    }
  });
}

function hardcodedFloorHits(paths, opts = {}) {
  return asList(paths).map(normalizePath).filter((p) => isHardcodedT3Path(p, opts));
}

function tierRank(tier) {
  return TIER_ORDER[String(tier || "").toUpperCase()] != null ? TIER_ORDER[String(tier || "").toUpperCase()] : -1;
}

function classifyEffectiveTier(job, changedPaths = []) {
  const j = job || {};
  const declaredRisk = String(j.risk || j.brief?.risk || "low").toLowerCase();
  let tier = String(j.tier || j.brief?.tier || (declaredRisk === "high" ? "T3" : "T1")).toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(TIER_ORDER, tier)) tier = declaredRisk === "high" ? "T3" : "T1";
  const opts = { featureId: j.feature || j.id, slug: j.slug };
  const plannedHits = hardcodedFloorHits(j.owned || [], opts);
  const diffHits = hardcodedFloorHits(changedPaths || [], opts);
  const hits = [...new Set([...plannedHits, ...diffHits])];
  let elevated = false;
  if (declaredRisk === "high" && tierRank(tier) < tierRank("T3")) {
    tier = "T3";
    elevated = true;
  }
  if (hits.length && tierRank(tier) < tierRank("T3")) {
    tier = "T3";
    elevated = true;
  }
  const risk = declaredRisk === "high" || tier === "T3" ? "high" : declaredRisk || "low";
  return { tier, risk, declaredRisk, elevated, hits };
}

function effectiveTier(job, changedPaths = []) {
  return classifyEffectiveTier(job, changedPaths).tier;
}

function canAutoLand(job, changedPaths = []) {
  const t = classifyEffectiveTier(job, changedPaths);
  return (t.tier === "T0" || t.tier === "T1") && t.risk !== "high" && t.hits.length === 0;
}

/* Deterministic outcome taxonomy for a worker/verifier attempt. The verifier is
 * the sole `ready` oracle; a missing/invalid agent payload never overrides it. */
function routeOutcome(input = {}) {
  const {
    ok,
    verifier,
    payload,
    quota,
    transient,
    policyViolation,
    timedOut,
    aborted,
    gateFailed,
    environmentBlocked,
    outcome: explicitOutcome,
  } = input;
  if (explicitOutcome) {
    return { outcome: String(explicitOutcome), code: String(explicitOutcome), reason: input.reason || String(explicitOutcome) };
  }
  if (environmentBlocked || (verifier && verifier.code === "environment_blocked")) {
    return { outcome: "environment_blocked", code: "environment_blocked", reason: input.reason || "preflight/workspace environment blocked" };
  }
  if (policyViolation || (verifier && verifier.policyViolation)) {
    return { outcome: "policy_violation", code: "policy_violation", reason: "diff or test integrity violated policy" };
  }
  if (aborted) return { outcome: "aborted", code: "aborted", reason: "kill switch engaged" };
  if (quota) return { outcome: "quota", code: "quota", reason: "quota/funds failure" };
  if (timedOut || transient) return { outcome: "transient", code: "transient", reason: "transient worker failure" };
  if (gateFailed) return { outcome: "verify_gate_failed", code: "verify_failed", reason: "declared verification gate failed" };
  if (verifier && verifier.ok === true) return { outcome: "ready", code: "ready", reason: "deterministic verifier green" };
  const result = payload && typeof payload === "object" ? String(payload.result || "").toLowerCase() : "";
  if (result === "needs_input") {
    const attempted = payload.blocker && Array.isArray(payload.blocker.attempted) ? payload.blocker.attempted : [];
    if (attempted.length > 0) {
      return { outcome: "needs_input", code: "needs_input", reason: "operator input required" };
    }
    return { outcome: "needs_input_incomplete", code: "needs_input", reason: "needs_input payload lacks blocker.attempted; self-discovery repair required" };
  }
  if (verifier && verifier.ok === false) {
    return { outcome: "verification_failed", code: "verification_failed", reason: "deterministic verifier failed" };
  }
  if (ok === false) {
    if (result === "blocked" || result === "needs_input") {
      return { outcome: result === "blocked" ? "blocked" : "needs_input", code: result, reason: "worker reported blocked" };
    }
    return { outcome: "agent_failed", code: "agent_failed", reason: "worker failed" };
  }
  return { outcome: "ready", code: "ready", reason: "attempt completed" };
}

module.exports = {
  needsDiagnosisKind,
  designSteps,
  HARDCODED_T3_FLOOR,
  isHardcodedT3Path,
  hardcodedFloorHits,
  classifyEffectiveTier,
  effectiveTier,
  canAutoLand,
  routeOutcome,
  tierRank,
  normalizePath,
  asList,
};
