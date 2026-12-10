/**
 * Process-liveness helpers shared by the agent-loop reader and its factory
 * view-model. Server-only: reads `/proc` and sends signal 0; never spawns.
 */

import fs from "node:fs";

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
