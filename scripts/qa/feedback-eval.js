#!/usr/bin/env node
"use strict";
/*
 * feedback-eval — the triage truth-table evaluator and its regression probes
 * (F-050 Phase 4). The fixtures alone prove today's classifier is right; the
 * probes prove the fixtures would catch a future classifier regression. Each
 * probe injects a known wrong triage decision and must be caught by at least one
 * fixture, otherwise the eval is decorative.
 */

const lib = require("./feedback-lib.js");

const KEYS = ["class", "risk", "route", "state", "signature", "marker"];

function evaluate(doc, impl = lib, now) {
  const failures = [];
  const policy = lib.defaultPolicy((doc && doc.policy) || { mode: "auto" });
  for (const fixture of (doc && doc.fixtures) || []) {
    try {
      const normalized = impl.normalizeSignal(fixture.signal, { now: now || undefined });
      const actual = impl.applyClassification(normalized, policy);
      for (const key of KEYS) {
        const want = key === "marker" ? fixture.expect.marker : fixture.expect[key];
        const got = key === "marker" ? impl.boardMarker(actual) : actual[key];
        if (want !== got) failures.push({ id: fixture.id, key, want, got });
      }
    } catch (e) {
      failures.push({ id: fixture.id || "?", key: "error", want: "no throw", got: e.message });
    }
  }
  return { ok: failures.length === 0, checked: ((doc && doc.fixtures) || []).length, failures };
}

/* A probe wraps applyClassification with one deliberate regression and asserts
 * the same fixtures now fail. The probes cover the three expensive mistakes:
 * turning infrastructure into product work, calling a flake a fix, and letting a
 * high-risk signal auto-fix. */
function probes(doc, impl = lib, now) {
  const wrap = (name, mutate) => {
    const mutated = {
      ...impl,
      applyClassification: (item, policy) => mutate(impl.applyClassification(item, policy)),
    };
    const result = evaluate(doc, mutated, now);
    return { name, caught: !result.ok, failures: result.failures.length };
  };
  return [
    wrap("infra-as-product", (actual) => ({ ...actual, class: "product", risk: "low", route: "auto-fix", state: "queued" })),
    wrap("flake-as-fix", (actual) => (actual.class === "flake" ? { ...actual, class: "product", route: "auto-fix", state: "queued" } : actual)),
    wrap("high-risk-auto", (actual) => (actual.risk === "high" ? { ...actual, risk: "low", route: "auto-fix", state: "queued" } : actual)),
  ];
}

module.exports = { KEYS, evaluate, probes };
