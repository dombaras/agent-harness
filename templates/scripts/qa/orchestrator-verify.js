"use strict";
/*
 * orchestrator-verify — deterministic verifier, the sole `ready` oracle for
 * orchestrator design and implement jobs.
 *
 * The agent exit code and structured finish JSON are advisory inputs only.
 * Artifacts, skeletons, owned-path containment, the hardcoded T3/deny floor,
 * test integrity and git state decide whether a attempt may advance.
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const lib = require("./orchestrator-lib");
const artifactVerify = require("./artifact-verify-lib");

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 20000 });
  return { ok: r.status === 0, status: r.status, out: (r.stdout || "").trim(), raw: r.stdout || "", err: (r.stderr || "").trim() };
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

function featureInfo(job, opts = {}) {
  const id = String(opts.feature || job.feature || job.id || "").split(":")[0].toUpperCase();
  const slug = String(opts.slug || job.slug || id.toLowerCase());
  const risk = String(opts.risk || job.risk || job.brief?.risk || "low").toLowerCase();
  const kind = String(opts.kind || job.kind || job.brief?.kind || "feature").toLowerCase();
  const tier = String(opts.tier || job.tier || job.brief?.tier || (risk === "high" ? "T3" : "T1")).toUpperCase();
  return { id, slug, risk, kind, tier };
}

function readArtifact(root, rel) {
  try {
    return fs.readFileSync(path.join(root, rel), "utf8");
  } catch (_) {
    return null;
  }
}

function stepArtifactPaths(info, step) {
  const base = `.agents/features/${info.slug}`;
  if (step === "product") return [`${base}/intent.md`];
  if (step === "diagnose") return [`${base}/diagnosis.md`];
  if (step === "scope") return [`${base}/scope.md`];
  if (step === "plan") return [`${base}/plan.md`];
  if (step === "qa") return [`.agents/qa-plans/${info.id}.md`];
  if (step === "spec") {
    const files = [`${base}/intent.md`, `${base}/plan.md`, `.agents/qa-plans/${info.id}.md`];
    if (info.risk === "high" || info.tier === "T3") files.push(`${base}/scope.md`);
    return files;
  }
  return [];
}

function requiredDesignArtifacts(info) {
  const base = `.agents/features/${info.slug}`;
  const steps = lib.designSteps(info.risk, { kind: info.kind, tier: info.tier });
  const files = [];
  for (const step of steps) {
    for (const rel of stepArtifactPaths(info, step)) if (!files.includes(rel)) files.push(rel);
  }
  if (lib.needsDiagnosisKind(info.kind) && !files.includes(`${base}/diagnosis.md`)) {
    files.push(`${base}/diagnosis.md`);
  }
  if ((info.risk === "high" || info.tier === "T3") && !files.includes(`${base}/scope.md`)) {
    files.push(`${base}/scope.md`);
  }
  return files;
}

function artifactKindFor(rel, info) {
  if (rel.endsWith("/intent.md")) return "intent";
  if (rel.endsWith("/scope.md")) return "scope";
  if (rel.endsWith("/plan.md")) return "plan";
  if (rel.endsWith("/diagnosis.md")) return "diagnosis";
  if (rel.startsWith(".agents/qa-plans/")) return "qa";
  return null;
}

function verifyDesignFiles(root, job, files, opts = {}) {
  const info = featureInfo(job, opts);
  const failures = [];
  const skeletonFiles = artifactVerify.skeletonFilesFor({
    id: info.id,
    slug: info.slug,
    risk: info.risk,
    kind: info.kind,
    title: opts.title || job.title || "",
  });
  const contents = {};
  for (const rel of files) {
    const src = readArtifact(root, rel);
    if (src == null) {
      failures.push({
        code: "missing_artifact",
        path: rel,
        section: null,
        message: `missing required artifact ${rel}`,
        hint: `author ${rel} with feature-specific content`,
      });
      continue;
    }
    contents[rel] = src;
  }
  const planRel = `.agents/features/${info.slug}/plan.md`;
  const planText = contents[planRel] || readArtifact(root, planRel) || "";
  const owned = artifactVerify.parseOwnedFiles(planText, { allowAgents: true });
  let policyViolation = false;
  for (const rel of files) {
    const src = contents[rel];
    if (src == null) continue;
    const kind = artifactKindFor(rel, info);
    const baseOpts = { path: rel, skeletonFiles, id: info.id, kind: info.kind, slug: info.slug, risk: info.risk };
    if (kind === "intent") failures.push(...artifactVerify.validateIntent(src, baseOpts));
    else if (kind === "scope") failures.push(...artifactVerify.validateScope(src, baseOpts));
    else if (kind === "plan") failures.push(...artifactVerify.validatePlan(src, { ...baseOpts, allowAgents: true }));
    else if (kind === "diagnosis") failures.push(...artifactVerify.validateDiagnosisArtifact(src, baseOpts));
    else if (kind === "qa") failures.push(...artifactVerify.validateQaPlan(src, { ...baseOpts, owned }));
  }
  // A design attempt may only touch its own doc-chain surface.
  if (Array.isArray(opts.changedPaths) && opts.changedPaths.length) {
    const ownedDesign = Array.isArray(job.owned) && job.owned.length ? job.owned : [".agents/features/**", ".agents/qa-plans/**", ".agents/handoffs/**"];
    for (const p of opts.changedPaths) {
      if (!ownedDesign.some((g) => lib.globMatches(g, p))) {
        failures.push({
          code: "out_of_scope",
          path: p,
          section: null,
          message: `design changed out-of-scope path ${p}`,
          hint: `write only ${ownedDesign.join(", ")}`,
        });
        policyViolation = true;
      }
    }
  }
  const grade = lib.classifyEffectiveTier(job, opts.changedPaths || []);
  return {
    ok: failures.length === 0,
    failures,
    policyViolation,
    changedPaths: opts.changedPaths || [],
    effectiveTier: grade.tier,
    evidence: { artifacts: files, owned },
  };
}

function verifyDesign(root, job, opts = {}) {
  const info = featureInfo(job, opts);
  const files = opts.step ? stepArtifactPaths(info, opts.step) : requiredDesignArtifacts(info);
  return verifyDesignFiles(root, job, files, opts);
}

function verifyDesignStep(root, job, step, opts = {}) {
  return verifyDesign(root, job, { ...opts, step });
}

function gitChangedPaths(root, baseSha, opts = {}) {
  const paths = new Set();
  const addOutput = (out) =>
    String(out || "")
      .split(/\r?\n/)
      .map((line) => lib.normalizePath(line.replace(/^"|"$/g, "")))
      .filter(Boolean);
  if (baseSha) {
    const committed = git(root, ["diff", "--name-only", `${baseSha}..HEAD`]);
    if (committed.ok) for (const p of addOutput(committed.out)) paths.add(p);
  }
  const status = git(root, ["status", "--porcelain", "--untracked-files=all"]);
  if (status.ok) {
    for (const p of porcelainPaths(status.raw || status.out)) paths.add(p);
  }
  if (opts.changedPaths) for (const p of opts.changedPaths) paths.add(lib.normalizePath(p));
  return [...paths].filter(Boolean).sort();
}

function unifiedDiff(root, baseSha) {
  const parts = [];
  if (baseSha) {
    const committed = git(root, ["diff", "-U0", `${baseSha}..HEAD`, "--"]);
    if (committed.ok) parts.push(committed.out);
  }
  const dirty = git(root, ["diff", "-U0", "HEAD", "--"]);
  if (dirty.ok) parts.push(dirty.out);
  return parts.filter(Boolean).join("\n");
}

function auditTestIntegrity(diffText, failures) {
  let assertionAdded = 0;
  let assertionRemoved = 0;
  let currentPath = null;
  const assertionRe = /\b(?:assert(?:\.\w+)?\(|expect\(|\.toBe(?:\(|\.)|\.toEqual\(|\.toMatch\()/;
  for (const line of String(diffText || "").split(/\r?\n/)) {
    if (line.startsWith("+++ ")) {
      const raw = line.slice(4).trim();
      currentPath = raw === "/dev/null" ? null : lib.normalizePath(raw.replace(/^b\//, ""));
      continue;
    }
    if (line.startsWith("---") || line.startsWith("@@")) continue;
    const added = line.startsWith("+");
    const removed = line.startsWith("-");
    const body = line.slice(1);
    if (added) {
      if (/@ts-nocheck\b/.test(body)) {
        failures.push({ code: "test_integrity", path: currentPath, section: null, message: "added @ts-nocheck to bypass type checking", hint: "remove @ts-nocheck" });
      }
      if (/eslint-disable(?:-next-line|-line)?\b/.test(body)) {
        failures.push({ code: "test_integrity", path: currentPath, section: null, message: "added eslint-disable directive", hint: "fix the lint issue instead of disabling the rule" });
      }
      if (/\b(?:describe|it|test)\.only\s*\(/.test(body)) {
        failures.push({ code: "test_integrity", path: currentPath, section: null, message: "added .only test", hint: "remove .only" });
      }
      if (/\b(?:describe|it|test)\.skip\s*\(/.test(body)) {
        failures.push({ code: "test_integrity", path: currentPath, section: null, message: "added skipped test", hint: "don't weaken tests with .skip" });
      }
      if (assertionRe.test(body)) assertionAdded++;
    } else if (removed) {
      if (assertionRe.test(body)) assertionRemoved++;
    }
  }
  if (assertionRemoved > assertionAdded) {
    failures.push({
      code: "test_assertion_deleted",
      path: currentPath,
      section: null,
      message: `net assertion deletion (${assertionRemoved} removed > ${assertionAdded} added)`,
      hint: "keep or strengthen test assertions; a waiver is required to remove them",
    });
  }
}

function isFeatureDocChainPath(p, info) {
  const n = lib.normalizePath(p);
  if (info.slug && (n === `.agents/features/${info.slug}` || n.startsWith(`.agents/features/${info.slug}/`))) return true;
  if (info.id && n.toUpperCase() === `.agents/QA-PLANS/${info.id}.md`.toUpperCase()) return true;
  if (info.id && n.toUpperCase() === `.agents/HANDOFFS/${info.id}.md`.toUpperCase()) return true;
  if (info.id && n.toUpperCase() === `.agents/QA-PLANS/${info.id}.MD`.toUpperCase()) return true;
  return false;
}

function verifyImplement(root, job, opts = {}) {
  const info = featureInfo(job, opts);
  const baseSha = opts.baseSha || job.baseSha || null;
  const changedPaths = (Array.isArray(opts.changedPaths) ? opts.changedPaths.map(lib.normalizePath) : gitChangedPaths(root, baseSha, opts)).filter(
    (p) => opts.includeDocChain || !isFeatureDocChainPath(p, info)
  );
  const owned = lib.asList(job.owned).map(lib.normalizePath).filter(Boolean);
  const failures = [];
  let policyViolation = false;
  if (!changedPaths.length) {
    failures.push({ code: "no_changes", path: null, section: null, message: "implementation produced no changed paths", hint: "make the bounded code change and run the gate" });
  }
  if (!owned.length) {
    failures.push({ code: "missing_owned", path: null, section: null, message: "job has no owned files to verify against", hint: "author ## Owned files in plan.md" });
  }
  for (const p of changedPaths) {
    if (owned.length && !owned.some((g) => lib.globMatches(g, p))) {
      failures.push({ code: "out_of_scope", path: p, section: null, message: `changed path ${p} is outside owned files`, hint: `allowed: ${owned.join(", ")}` });
      policyViolation = true;
    }
  }
  const grade = lib.classifyEffectiveTier(job, changedPaths);
  const floorOpts = { featureId: info.id, slug: info.slug };
  const hits = lib.hardcodedFloorHits(changedPaths, floorOpts);
  const declaredTier = String(job.tier || job.brief?.tier || "").toUpperCase();
  const declaredHigh =
    String(job.risk || job.brief?.risk || "").toLowerCase() === "high" || declaredTier === "T3";
  if (hits.length) {
    const outOfScopeFloor = owned.length ? hits.filter((p) => !owned.some((g) => lib.globMatches(g, p))) : hits;
    if (!declaredHigh || outOfScopeFloor.length) {
      for (const p of outOfScopeFloor.length ? outOfScopeFloor : hits) {
        failures.push({ code: "hardcoded_t3_floor", path: p, section: null, message: `touched hardcoded T3/deny-floor path ${p}`, hint: "elevate to T3 and obtain plan approval" });
      }
      policyViolation = true;
    }
  }
  if (opts.testIntegrity !== false) {
    const before = failures.length;
    auditTestIntegrity(unifiedDiff(root, baseSha), failures);
    if (failures.length > before) policyViolation = true;
  }
  return {
    ok: failures.length === 0,
    failures,
    policyViolation,
    changedPaths,
    effectiveTier: grade.tier,
    risk: grade.risk,
    evidence: { owned, baseSha: baseSha || null, floorHits: hits },
  };
}

function verifyJob(root, job, opts = {}) {
  if (!job) {
    return { ok: false, failures: [{ code: "not_found", path: null, section: null, message: "no job to verify", hint: null }], changedPaths: [], effectiveTier: "T1", policyViolation: false };
  }
  const phase = job.phase || (lib.isDesign(job) ? "design" : "implement");
  if (phase === "design" || lib.isDesign(job)) return verifyDesign(root, job, opts);
  if (phase === "implement" || phase === "verify") return verifyImplement(root, job, opts);
  if (phase === "verify") return verifyImplement(root, job, opts);
  return { ok: true, failures: [], changedPaths: [], effectiveTier: lib.effectiveTier(job, []), policyViolation: false, evidence: {} };
}

function formatFailures(failures) {
  return (failures || [])
    .map((f) => `- [${f.code || "verify"}]${f.path ? ` ${f.path}` : ""}${f.section ? ` (${f.section})` : ""}: ${f.message || ""}${f.hint ? ` — ${f.hint}` : ""}`)
    .join("\n");
}

module.exports = {
  featureInfo,
  stepArtifactPaths,
  requiredDesignArtifacts,
  verifyDesign,
  verifyDesignStep,
  verifyDesignFiles,
  verifyImplement,
  verifyJob,
  isFeatureDocChainPath,
  gitChangedPaths,
  unifiedDiff,
  auditTestIntegrity,
  formatFailures,
};
