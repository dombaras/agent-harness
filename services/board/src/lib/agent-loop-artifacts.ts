/**
 * Bounded, path-traversal-safe feature artifact reader for the console (F-173).
 *
 * Server-only. Validates every feature id against `^F-\d+$`, checks the active
 * sibling worktree (strictly contained under `../.worktrees/<repoName>/`)
 * before falling back to the project root, verifies `realpathSync` containment
 * for every directory and file read, reads only a fixed allowlist of markdown
 * documents, and caps each file read at 24 KB.
 */

import fs from "node:fs";
import path from "node:path";
import { normalizeFeatureId } from "./console-orchestrator";
import type { FactoryArtifactChecklist } from "./agent-loop-factory";

export const MAX_ARTIFACT_BYTES = 24_576;

export const ARTIFACT_KEYS = [
  "intent",
  "scope",
  "diagnosis",
  "plan",
  "tests",
  "qaPlan",
  "handoff",
] as const;

export type ArtifactKey = (typeof ARTIFACT_KEYS)[number];

export interface ArtifactEntry {
  key: ArtifactKey;
  label: string;
  exists: boolean;
  path: string | null;
  bytes: number;
  truncated: boolean;
  updatedAt: string | null;
  content: string | null;
}

export interface FeatureArtifactsResponse {
  feature: string;
  slug: string | null;
  source: "worktree" | "root" | "none";
  artifacts: ArtifactEntry[];
}

export interface ReadFeatureArtifactOptions {
  worktreeHint?: string | null;
}

const ARTIFACT_LABELS: Record<ArtifactKey, string> = {
  intent: "Intent",
  scope: "Scope",
  diagnosis: "Diagnosis",
  plan: "Plan",
  tests: "Tests",
  qaPlan: "QA plan",
  handoff: "Handoff",
};

const FEATURE_DOC_FILES: ReadonlyArray<{ key: Exclude<ArtifactKey, "qaPlan" | "handoff">; file: string }> = [
  { key: "intent", file: "intent.md" },
  { key: "scope", file: "scope.md" },
  { key: "diagnosis", file: "diagnosis.md" },
  { key: "plan", file: "plan.md" },
  { key: "tests", file: "tests.md" },
];

function safeRealpath(target: string): string | null {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

function isContained(realBase: string, realTarget: string): boolean {
  return realTarget === realBase || realTarget.startsWith(realBase + path.sep);
}

function isDir(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isRegularFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

/** Drop a trailing incomplete UTF-8 sequence when slicing at a byte ceiling. */
function trimIncompleteUtf8(buf: Buffer): Buffer {
  if (buf.length === 0) return buf;
  let end = buf.length;
  // Walk back over continuation bytes (10xxxxxx), at most 3 bytes.
  let cont = 0;
  while (end > 0 && cont < 3 && (buf[end - 1] & 0xc0) === 0x80) {
    end -= 1;
    cont += 1;
  }
  if (end === 0) return buf;
  const lead = buf[end - 1];
  let expected = 1;
  if ((lead & 0x80) === 0) expected = 1;
  else if ((lead & 0xe0) === 0xc0) expected = 2;
  else if ((lead & 0xf0) === 0xe0) expected = 3;
  else if ((lead & 0xf8) === 0xf0) expected = 4;
  const actual = buf.length - (end - 1);
  return actual < expected ? buf.subarray(0, end - 1) : buf;
}

function emptyChecklist(): FactoryArtifactChecklist {
  return {
    intent: false,
    scope: false,
    diagnosis: false,
    plan: false,
    tests: false,
    qaPlan: false,
    handoff: false,
  };
}

function emptyEntry(key: ArtifactKey, relPath: string | null = null): ArtifactEntry {
  return {
    key,
    label: ARTIFACT_LABELS[key],
    exists: false,
    path: relPath,
    bytes: 0,
    truncated: false,
    updatedAt: null,
    content: null,
  };
}

interface ResolvedSlug {
  slug: string;
  realDir: string;
}

/** Index `.agents/features/` subdirectories safely inside `realBase`. */
function indexFeatureDirs(realBase: string): {
  realAgents: string | null;
  byFeatureId: Map<string, ResolvedSlug>;
  dirs: ResolvedSlug[];
} {
  const realAgents = safeRealpath(path.join(realBase, ".agents"));
  if (!realAgents || !isContained(realBase, realAgents) || !isDir(realAgents)) {
    return { realAgents: null, byFeatureId: new Map(), dirs: [] };
  }

  const realFeatures = safeRealpath(path.join(realAgents, "features"));
  if (!realFeatures || !isContained(realAgents, realFeatures) || !isDir(realFeatures)) {
    return { realAgents, byFeatureId: new Map(), dirs: [] };
  }

  let names: string[];
  try {
    names = fs.readdirSync(realFeatures).sort();
  } catch {
    return { realAgents, byFeatureId: new Map(), dirs: [] };
  }

  const byFeatureId = new Map<string, ResolvedSlug>();
  const dirs: ResolvedSlug[] = [];

  for (const name of names) {
    if (name.startsWith(".")) continue;
    const realDir = safeRealpath(path.join(realFeatures, name));
    if (!realDir || !isContained(realFeatures, realDir) || !isDir(realDir)) continue;
    const resolved: ResolvedSlug = { slug: name, realDir };
    dirs.push(resolved);

    const realMeta = safeRealpath(path.join(realDir, "meta.json"));
    if (realMeta && isContained(realDir, realMeta) && isRegularFile(realMeta)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(realMeta, "utf8")) as Record<string, unknown>;
        const metaId = normalizeFeatureId(parsed?.id ?? parsed?.feature);
        if (metaId && !byFeatureId.has(metaId)) {
          byFeatureId.set(metaId, resolved);
        }
      } catch {
        /* ignore malformed meta.json */
      }
    }
  }

  return { realAgents, byFeatureId, dirs };
}

function resolveSlugFromIndex(
  index: { byFeatureId: Map<string, ResolvedSlug>; dirs: ResolvedSlug[] },
  featureId: string,
): ResolvedSlug | null {
  const byMeta = index.byFeatureId.get(featureId);
  if (byMeta) return byMeta;
  const lower = featureId.toLowerCase();
  const prefix = `${lower}-`;
  return (
    index.dirs.find((entry) => {
      const name = entry.slug.toLowerCase();
      return name === lower || name.startsWith(prefix);
    }) ?? null
  );
}

/** Resolve an optional safe worktree directory strictly inside sibling `.worktrees/<repoName>/`. */
function resolveSafeWorktree(
  realRoot: string,
  featureId: string,
  worktreeHint?: string | null,
): string | null {
  const repoWorktreesRoot = path.resolve(realRoot, "..", ".worktrees", path.basename(realRoot));
  const realWorktreesRoot = safeRealpath(repoWorktreesRoot);
  if (!realWorktreesRoot || !isDir(realWorktreesRoot)) return null;

  if (typeof worktreeHint === "string" && worktreeHint.trim()) {
    const candidate = path.resolve(realRoot, worktreeHint.trim());
    const realHint = safeRealpath(candidate);
    if (
      realHint &&
      realHint !== realRoot &&
      isContained(realWorktreesRoot, realHint) &&
      isDir(realHint)
    ) {
      return realHint;
    }
  }

  const standardCandidate = path.join(realWorktreesRoot, featureId.toLowerCase());
  const realStandard = safeRealpath(standardCandidate);
  if (
    realStandard &&
    realStandard !== realRoot &&
    isContained(realWorktreesRoot, realStandard) &&
    isDir(realStandard)
  ) {
    return realStandard;
  }

  return null;
}

function resolveContainedFile(
  candidate: string,
  realAgents: string,
  extraContainer?: string,
): string | null {
  const realFile = safeRealpath(candidate);
  if (!realFile) return null;
  if (!isContained(realAgents, realFile)) return null;
  if (extraContainer && !isContained(extraContainer, realFile)) return null;
  return isRegularFile(realFile) ? realFile : null;
}

function readBoundedFile(
  realFile: string,
  key: ArtifactKey,
  relPath: string,
): ArtifactEntry {
  let fd: number | null = null;
  try {
    fd = fs.openSync(realFile, "r");
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return emptyEntry(key, relPath);
    const toRead = Math.min(stat.size, MAX_ARTIFACT_BYTES);
    const buf = Buffer.allocUnsafe(toRead);
    let offset = 0;
    while (offset < toRead) {
      const n = fs.readSync(fd, buf, offset, toRead - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    const truncated = stat.size > MAX_ARTIFACT_BYTES;
    const rawSlice = buf.subarray(0, offset);
    const safeSlice = truncated ? trimIncompleteUtf8(rawSlice) : rawSlice;
    return {
      key,
      label: ARTIFACT_LABELS[key],
      exists: true,
      path: relPath,
      bytes: stat.size,
      truncated,
      updatedAt: stat.mtime.toISOString(),
      content: safeSlice.toString("utf8"),
    };
  } catch {
    return emptyEntry(key, relPath);
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore close errors */
      }
    }
  }
}

interface BaseInspection {
  slug: ResolvedSlug | null;
  realAgents: string | null;
  hasAny: boolean;
  resolvedFiles: Record<ArtifactKey, { relPath: string | null; realFile: string | null }>;
}

function inspectBase(
  realBase: string,
  featureId: string,
  precomputedIndex?: ReturnType<typeof indexFeatureDirs>,
): BaseInspection {
  const index = precomputedIndex ?? indexFeatureDirs(realBase);
  const { realAgents } = index;
  const resolvedFiles: Record<ArtifactKey, { relPath: string | null; realFile: string | null }> = {
    intent: { relPath: null, realFile: null },
    scope: { relPath: null, realFile: null },
    diagnosis: { relPath: null, realFile: null },
    plan: { relPath: null, realFile: null },
    tests: { relPath: null, realFile: null },
    qaPlan: { relPath: `.agents/qa-plans/${featureId}.md`, realFile: null },
    handoff: { relPath: `.agents/handoffs/${featureId}.md`, realFile: null },
  };

  if (!realAgents) {
    return { slug: null, realAgents: null, hasAny: false, resolvedFiles };
  }

  const slug = resolveSlugFromIndex(index, featureId);
  let hasAny = slug !== null;

  if (slug) {
    for (const { key, file } of FEATURE_DOC_FILES) {
      const relPath = `.agents/features/${slug.slug}/${file}`;
      const realFile = resolveContainedFile(path.join(slug.realDir, file), realAgents, slug.realDir);
      resolvedFiles[key] = { relPath, realFile };
      if (realFile) hasAny = true;
    }
  }

  const qaReal = resolveContainedFile(path.join(realAgents, "qa-plans", `${featureId}.md`), realAgents);
  resolvedFiles.qaPlan.realFile = qaReal;
  if (qaReal) hasAny = true;

  const handoffReal = resolveContainedFile(path.join(realAgents, "handoffs", `${featureId}.md`), realAgents);
  resolvedFiles.handoff.realFile = handoffReal;
  if (handoffReal) hasAny = true;

  return { slug, realAgents, hasAny, resolvedFiles };
}

/**
 * Read all allowlisted markdown artifacts for a validated feature id.
 * Returns `null` when `feature` does not match `^F-\d+$`.
 */
export function readFeatureArtifacts(
  root: string,
  feature: string,
  options: ReadFeatureArtifactOptions = {},
): FeatureArtifactsResponse | null {
  const featureId = normalizeFeatureId(feature);
  if (!featureId) return null;

  const realRoot = safeRealpath(root);
  if (!realRoot || !isDir(realRoot)) {
    return {
      feature: featureId,
      slug: null,
      source: "none",
      artifacts: ARTIFACT_KEYS.map((key) => emptyEntry(key)),
    };
  }

  const worktreeDir = resolveSafeWorktree(realRoot, featureId, options.worktreeHint);
  let chosen: BaseInspection | null = null;
  let source: "worktree" | "root" | "none" = "none";

  if (worktreeDir) {
    const wtInspect = inspectBase(worktreeDir, featureId);
    if (wtInspect.hasAny) {
      chosen = wtInspect;
      source = "worktree";
    }
  }

  if (!chosen) {
    const rootInspect = inspectBase(realRoot, featureId);
    if (rootInspect.hasAny) {
      chosen = rootInspect;
      source = "root";
    }
  }

  if (!chosen) {
    return {
      feature: featureId,
      slug: null,
      source: "none",
      artifacts: ARTIFACT_KEYS.map((key) =>
        emptyEntry(
          key,
          key === "qaPlan"
            ? `.agents/qa-plans/${featureId}.md`
            : key === "handoff"
              ? `.agents/handoffs/${featureId}.md`
              : null,
        ),
      ),
    };
  }

  const artifacts: ArtifactEntry[] = ARTIFACT_KEYS.map((key) => {
    const info = chosen.resolvedFiles[key];
    if (!info.realFile || !info.relPath) return emptyEntry(key, info.relPath);
    return readBoundedFile(info.realFile, key, info.relPath);
  });

  return {
    feature: featureId,
    slug: chosen.slug?.slug ?? null,
    source,
    artifacts,
  };
}

/** Fast existence-only checklist for one feature (no content reads). */
export function readFeatureArtifactChecklist(
  root: string,
  feature: string,
  options: ReadFeatureArtifactOptions = {},
): FactoryArtifactChecklist {
  const featureId = normalizeFeatureId(feature);
  if (!featureId) return emptyChecklist();
  const realRoot = safeRealpath(root);
  if (!realRoot || !isDir(realRoot)) return emptyChecklist();

  const worktreeDir = resolveSafeWorktree(realRoot, featureId, options.worktreeHint);
  let chosen: BaseInspection | null = null;
  if (worktreeDir) {
    const wtInspect = inspectBase(worktreeDir, featureId);
    if (wtInspect.hasAny) chosen = wtInspect;
  }
  if (!chosen) {
    const rootInspect = inspectBase(realRoot, featureId);
    if (rootInspect.hasAny) chosen = rootInspect;
  }
  if (!chosen) return emptyChecklist();

  return {
    intent: Boolean(chosen.resolvedFiles.intent.realFile),
    scope: Boolean(chosen.resolvedFiles.scope.realFile),
    diagnosis: Boolean(chosen.resolvedFiles.diagnosis.realFile),
    plan: Boolean(chosen.resolvedFiles.plan.realFile),
    tests: Boolean(chosen.resolvedFiles.tests.realFile),
    qaPlan: Boolean(chosen.resolvedFiles.qaPlan.realFile),
    handoff: Boolean(chosen.resolvedFiles.handoff.realFile),
  };
}

/** Batch checklist lookup sharing one root `.agents/features/` directory index. */
export function readFeatureArtifactChecklists(
  root: string,
  features: ReadonlyArray<{ feature: string; worktreeHint?: string | null }>,
): Record<string, FactoryArtifactChecklist> {
  const out: Record<string, FactoryArtifactChecklist> = {};
  const realRoot = safeRealpath(root);
  if (!realRoot || !isDir(realRoot)) return out;
  const rootIndex = indexFeatureDirs(realRoot);

  for (const entry of features) {
    const featureId = normalizeFeatureId(entry.feature);
    if (!featureId || out[featureId]) continue;

    const worktreeDir = resolveSafeWorktree(realRoot, featureId, entry.worktreeHint);
    let chosen: BaseInspection | null = null;
    if (worktreeDir) {
      const wtInspect = inspectBase(worktreeDir, featureId);
      if (wtInspect.hasAny) chosen = wtInspect;
    }
    if (!chosen) {
      const rootInspect = inspectBase(realRoot, featureId, rootIndex);
      if (rootInspect.hasAny) chosen = rootInspect;
    }
    if (!chosen) {
      out[featureId] = emptyChecklist();
      continue;
    }
    out[featureId] = {
      intent: Boolean(chosen.resolvedFiles.intent.realFile),
      scope: Boolean(chosen.resolvedFiles.scope.realFile),
      diagnosis: Boolean(chosen.resolvedFiles.diagnosis.realFile),
      plan: Boolean(chosen.resolvedFiles.plan.realFile),
      tests: Boolean(chosen.resolvedFiles.tests.realFile),
      qaPlan: Boolean(chosen.resolvedFiles.qaPlan.realFile),
      handoff: Boolean(chosen.resolvedFiles.handoff.realFile),
    };
  }

  return out;
}
