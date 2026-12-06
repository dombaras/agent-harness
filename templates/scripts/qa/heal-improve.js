"use strict";
/*
 * heal improve — Phase 4 continuous-improvement proposal (F-076).
 *
 * Pure decision helper. Given a health report, it selects the single KPI whose
 * shortfall costs the most, computes the expected movement if that KPI reaches
 * its target, and emits an eval-backed proposal. A human must approve and
 * promote it: this module never edits code, policy, thresholds, or versions.
 */

const kpiLib = require("./kpi-lib.js");

const SCHEMA = "heal-improve/1";
const EVAL_K = 3;
const DEFAULT_MIN_HHI_DELTA = 0.5;

function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function round(v, digits = 4) {
  if (!isNum(v)) return null;
  const factor = 10 ** digits;
  return Math.round(v * factor) / factor;
}

/* Recompute HHI with one KPI moved to its target and every other observation
 * held fixed. This is a bounded counterfactual, not a promise: the proposal
 * reports the delta so a human can judge whether the candidate is worth it. */
function counterfactual(report, row) {
  const rows = (report.rows || []).map((r) => {
    if (r.id !== row.id) return r;
    const value = r.target;
    return {
      ...r,
      value,
      delta: isNum(value) && isNum(r.baseline) ? round(value - r.baseline) : null,
      normalized: kpiLib.normalizeSubscore(value, {
        baseline: r.baseline,
        target: r.target,
        direction: r.direction,
      }),
    };
  });
  const subscores = kpiLib.subScores(rows);
  const hhi = kpiLib.hhi(subscores, { safetyViolation: report.safety_violation === true });
  return { rows, subscores, hhi };
}

/* Pick the row that most deserves a weekly improvement slot. Preference order:
 * the report's top burn driver (it already encodes "how far past the allowed
 * bad rate"), then the lowest normalized target attainment among observed rows.
 * A row without a target or a value cannot be improved against an oracle. */
function selectCandidate(report) {
  const rows = (report.rows || []).filter((r) => isNum(r.value) && isNum(r.target));
  if (!rows.length) return null;
  const driver = report.top_driver;
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (driver && byId.has(driver.id)) return byId.get(driver.id);
  return rows
    .slice()
    .sort((a, b) => (isNum(a.normalized) ? a.normalized : 1) - (isNum(b.normalized) ? b.normalized : 1))
    .find((r) => r.normalized != null && r.normalized < 1) || null;
}

function evidenceFor(report, row) {
  const direction = row.direction === "down" ? "lower is better" : "higher is better";
  const targetMet = row.direction === "down" ? row.value <= row.target : row.value >= row.target;
  return {
    kpi: row.id,
    label: row.label,
    unit: row.unit,
    direction: row.direction,
    direction_note: direction,
    value: row.value,
    baseline: row.baseline,
    target: row.target,
    gap: round(row.direction === "down" ? row.value - row.target : row.target - row.value),
    gap_pct: isNum(row.target) && row.target !== 0
      ? round((row.direction === "down" ? row.value - row.target : row.target - row.value) / Math.abs(row.target))
      : null,
    target_met: targetMet,
    source: row.source,
    top_driver: report.top_driver && report.top_driver.id === row.id ? report.top_driver : null,
  };
}

/* A deterministic, human-readable candidate id. No clock in the decision
 * output: the caller may stamp the artifact path, but two identical reports
 * always name the same candidate. */
function candidateId(kpi) {
  return `imp-${String(kpi || "unknown").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`;
}

function proposeImprovement(report, policy = {}, opts = {}) {
  if (!report || typeof report !== "object") {
    return { ok: false, reason: "no health report — run `heal run` first" };
  }
  if (report.schema !== "heal-report/1") {
    return { ok: false, reason: `unsupported report schema: ${report.schema || "(missing)"}` };
  }
  if (report.safety_violation === true) {
    return { ok: false, reason: "a safety violation is open — improve is blocked until it is resolved" };
  }
  if (report.unobserved === true) {
    return { ok: false, reason: "no KPI samples in the window — run `heal run` for 14 days before proposing an improvement" };
  }
  const row = selectCandidate(report);
  if (!row) {
    return { ok: false, reason: "no observed KPI with a target — collect samples or calibrate targets first" };
  }

  const now = opts.now || Date.now();
  const before = {
    hhi: report.hhi,
    subscores: report.subscores || {},
  };
  const after = counterfactual(report, row);
  const hhiDelta = isNum(before.hhi) && isNum(after.hhi) ? round(after.hhi - before.hhi, 2) : null;
  const minHhiDelta = isNum(opts.minHhiDelta) ? opts.minHhiDelta : DEFAULT_MIN_HHI_DELTA;
  const expected = {
    kpi_delta: round(row.direction === "down" ? row.target - row.value : row.target - row.value),
    kpi_to: row.target,
    hhi_from: isNum(before.hhi) ? before.hhi : null,
    hhi_to: isNum(after.hhi) ? after.hhi : null,
    hhi_delta: hhiDelta,
  };
  const evalGain = hhiDelta == null ? null : hhiDelta;
  const worthIt = evalGain == null ? false : evalGain >= minHhiDelta;

  return {
    ok: true,
    proposal: {
      schema: SCHEMA,
      id: candidateId(row.id),
      generated_at: new Date(now).toISOString(),
      status: "proposed",
      mode: policy.mode || "observe",
      candidate: {
        kpi: row.id,
        title: `Move ${row.label} toward target`,
        rationale: report.top_driver && report.top_driver.id === row.id
          ? `${row.label} is the top burn driver; reaching the target is the largest single health gain in this window.`
          : `${row.label} has the lowest target attainment among observed KPIs; it is the one bounded change most likely to move HHI.`,
      },
      evidence: evidenceFor(report, row),
      expected: {
        ...expected,
        improve: worthIt,
        min_hhi_delta: minHhiDelta,
      },
      eval: {
        regression: ["npm run test:quick", "npm run test:verify"],
        capability: {
          k: EVAL_K,
          rule: "the candidate's capability fixture must pass all k trials and improve on the baseline; a flat or noisy result is rejected",
        },
        hard_regression: "any regression failure rejects the candidate",
        soft_regression: "a drop beyond the measured noise band rejects the candidate",
        independent: true,
        oracle: "regression suite + capability suite, never the candidate's own new tests alone",
      },
      approval: {
        required: true,
        approver: "human",
        state: "proposed",
        auto_promote: false,
        promotion: "human-approved version bump + changelog entry + canary; keep the prior version and a one-command rollback",
      },
      guardrails: {
        edits_code: false,
        edits_evaluator: false,
        edits_thresholds: false,
        may_promote: false,
        reason: "Phase 4 proposes; a human evaluates and promotes.",
      },
      next_actions: [
        "author the candidate on a branch with its eval fixture",
        "run the regression suite and the capability suite at k=3",
        "request human approval before any version bump or canary",
      ],
    },
  };
}

function formatGap(row) {
  if (!row || !isNum(row.gap)) return "—";
  return `${row.gap > 0 ? "+" : ""}${row.gap}`;
}

function renderProposal(proposal) {
  if (!proposal || !proposal.candidate) return "";
  const e = proposal.evidence || {};
  const x = proposal.expected || {};
  const lines = [];
  lines.push(`heal improve — ${proposal.status} (${proposal.id})`);
  lines.push(`  candidate: ${proposal.candidate.title}`);
  lines.push(`  why: ${proposal.candidate.rationale}`);
  lines.push(`  evidence: ${e.label} ${e.value} vs target ${e.target} (gap ${formatGap(e)}, ${e.direction_note})`);
  lines.push(`  expected: HHI ${x.hhi_from == null ? "unobserved" : x.hhi_from} → ${x.hhi_to == null ? "unobserved" : x.hhi_to} (${x.hhi_delta == null ? "unobserved" : `${x.hhi_delta >= 0 ? "+" : ""}${x.hhi_delta}`}); ${x.improve ? "above" : "below"} the ${x.min_hhi_delta} point bar`);
  lines.push(`  eval: regression + capability k=${proposal.eval.capability.k}, independent oracle`);
  lines.push("  approval: human required — no auto-promotion, no code/evaluator/threshold edits");
  lines.push("  next: author the candidate + fixture, run the eval, then request approval for a version bump");
  return lines.join("\n");
}

module.exports = {
  SCHEMA,
  EVAL_K,
  DEFAULT_MIN_HHI_DELTA,
  selectCandidate,
  counterfactual,
  proposeImprovement,
  renderProposal,
};
