import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Project-root registry for the harness console (ADR 0002).
 *
 * The board API is project-scoped by token, but the console also needs to read
 * the selected checkout's `.agents/` and `.serve/` artifacts. Roots come from
 * two places, env taking precedence over the registry file:
 *
 *   BOARD_PROJECT_ROOTS="LibraryOS:/home/me/libraryos,FamilyBudget:/srv/budget"
 *   ~/.config/agent-harness/projects.json  { "LibraryOS": "/home/me/libraryos" }
 *
 * Only a valid project name and an existing absolute directory are accepted, so
 * a malformed entry is ignored instead of routing reads at the wrong tree.
 */

const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function expandTilde(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
  return value;
}

function addRoot(out: Map<string, string>, project: unknown, value: unknown): void {
  if (typeof project !== "string" || !PROJECT_NAME.test(project)) return;
  if (typeof value !== "string" || !value.trim()) return;
  const root = path.resolve(expandTilde(value.trim()));
  if (!path.isAbsolute(root)) return;
  try {
    if (!fs.statSync(root).isDirectory()) return;
  } catch {
    return;
  }
  out.set(project, root);
}

/** Parse `BOARD_PROJECT_ROOTS` (`Project:/absolute/root,...`). Invalid pairs are skipped. */
export function parseRootsEnv(raw: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const pair of (raw ?? "").split(",")) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(":");
    if (idx === -1) continue;
    addRoot(out, trimmed.slice(0, idx).trim(), trimmed.slice(idx + 1).trim());
  }
  return out;
}

/** Read the JSON registry file; a missing or malformed file yields no roots. */
export function readRegistryFile(filePath: string = defaultRegistryPath()): Map<string, string> {
  const out = new Map<string, string>();
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return out;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  for (const [project, root] of Object.entries(parsed as Record<string, unknown>)) {
    addRoot(out, project, root);
  }
  return out;
}

export function defaultRegistryPath(): string {
  return path.join(os.homedir(), ".config", "agent-harness", "projects.json");
}

/** Merge the registry file with the env override (env wins per project). */
export function projectRoots(
  env: Record<string, string | undefined> = process.env,
  registryFile: string = defaultRegistryPath()
): Map<string, string> {
  const out = readRegistryFile(registryFile);
  for (const [project, root] of parseRootsEnv(env.BOARD_PROJECT_ROOTS)) {
    out.set(project, root);
  }
  return out;
}

/** The configured root for `project`, or `null` when it has no valid entry. */
export function projectRoot(
  project: string,
  env: Record<string, string | undefined> = process.env,
  registryFile: string = defaultRegistryPath()
): string | null {
  if (!PROJECT_NAME.test(project)) return null;
  return projectRoots(env, registryFile).get(project) ?? null;
}
