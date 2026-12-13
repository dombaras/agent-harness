/**
 * Process-liveness helpers shared by the agent-loop reader and its factory
 * view-model. Server-only: reads `/proc` and sends signal 0; never spawns.
 */

import fs from "node:fs";
import path from "node:path";

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    // EPERM means the pid exists but belongs to another user — still alive.
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
  if (process.platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const close = stat.lastIndexOf(")");
      const state = close >= 0 ? stat.slice(close + 2).split(" ")[0] : "";
      if (state === "Z") return false;
    } catch {
      /* /proc unavailable — kill(0) remains authoritative */
    }
  }
  return true;
}

export function readBootId(): string | null {
  try {
    return fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null;
  } catch {
    return null;
  }
}

export function readProcessStart(pid: number): string | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    if (close < 0) return null;
    return stat.slice(close + 2).split(" ")[19] || null;
  } catch {
    return null;
  }
}

/** Upper bound on `/proc` entries inspected in one status read. */
const MAX_PROC_PIDS = 4096;

/**
 * Find a live `scripts/orchestrator.js run` process for this checkout (F-178).
 *
 * A runner can advance the queue without writing a runner record (e.g. started
 * by hand), which left the console reporting "idle" and inviting a duplicate
 * loop. Scan `/proc` for a numeric pid whose cmdline runs the orchestrator's
 * `run` command and whose cwd is this project root; return the lowest pid so the
 * answer is stable. Linux-only: return null elsewhere. Every read is guarded so
 * a racing exit or an unreadable entry is skipped, never thrown.
 */
export function findLiveOrchestrator(root: string): number | null {
  if (process.platform !== "linux" || !root) return null;
  let wantedCwd: string;
  try {
    wantedCwd = fs.realpathSync(path.resolve(root));
  } catch {
    return null;
  }
  let entries: string[];
  try {
    entries = fs.readdirSync("/proc");
  } catch {
    return null;
  }
  const pids = entries
    .filter((entry) => /^\d+$/.test(entry))
    .map(Number)
    .filter((pid) => Number.isInteger(pid) && pid > 1 && pid !== process.pid)
    .sort((a, b) => a - b)
    .slice(0, MAX_PROC_PIDS);

  const matches: number[] = [];
  for (const pid of pids) {
    try {
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
      const args = cmdline.split("\0").filter(Boolean);
      const runsOrchestrator = args.some((arg) => arg.endsWith("scripts/orchestrator.js"));
      if (!runsOrchestrator) continue;
      /* Only the `run` command advances the queue; `take`/`plan` exit at once. */
      if (!args.includes("run")) continue;
      const cwd = fs.realpathSync(`/proc/${pid}/cwd`);
      if (cwd !== wantedCwd) continue;
      if (!isProcessAlive(pid)) continue;
      matches.push(pid);
    } catch {
      /* Process exited mid-scan or /proc entry unreadable — skip it. */
    }
  }
  return matches.length > 0 ? Math.min(...matches) : null;
}
