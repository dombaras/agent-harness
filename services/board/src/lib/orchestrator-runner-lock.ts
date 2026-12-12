/**
 * Bounded orchestrator runner lock (F-157).
 *
 * The console starts a detached, single-flight one-shot of `orchestrator run`
 * and records it in `.serve/orchestrator/runner.json` (pid + boot + process
 * start), with output appended to `runner.log`. This is deliberately separate
 * from a `.serve/*.pid` serve record: the runner is a bounded one-shot, not a
 * long-lived server.
 *
 * Both the starter (`console-runner`) and the read-only status reader
 * (`agent-loop`) share this contract, so a live one-shot is visible in the UI
 * without inventing a serve record.
 *
 * Server-only: reads `/proc` and sends signal 0; never spawns.
 */

import fs from "node:fs";
import path from "node:path";
import { isProcessAlive, readBootId, readProcessStart } from "./agent-loop-process";

export interface RunnerLockRecord {
  pid: number;
  start: string | null;
  bootId: string | null;
  startedAt: number;
  log: string;
  cmd: string;
}

export interface RunnerLockProbeDeps {
  isAlive?: (pid: number) => boolean;
  bootId?: () => string | null;
  processStart?: (pid: number) => string | null;
}

export function runnerLockPath(root: string): string {
  return path.join(root, ".serve", "orchestrator", "runner.json");
}

export function runnerLogPath(root: string): string {
  return path.join(root, ".serve", "orchestrator", "runner.log");
}

/** Read the lock defensively; a missing or malformed file is simply "no runner". */
export function readRunnerLock(root: string): RunnerLockRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(runnerLockPath(root), "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (!Number.isInteger(record.pid)) return null;
  return {
    pid: Number(record.pid),
    start: typeof record.start === "string" ? record.start : null,
    bootId: typeof record.bootId === "string" ? record.bootId : null,
    startedAt: Number(record.startedAt) || 0,
    log: typeof record.log === "string" ? record.log : "",
    cmd: typeof record.cmd === "string" ? record.cmd : "",
  };
}

/** True only for a still-live process recorded against this boot + start time. */
export function isRunnerRecordLive(
  record: RunnerLockRecord | null,
  deps: RunnerLockProbeDeps = {},
): boolean {
  if (!record || record.pid <= 1) return false;
  const alive = deps.isAlive ?? isProcessAlive;
  if (!alive(record.pid)) return false;
  const bootId = (deps.bootId ?? readBootId)();
  if (record.bootId && bootId && record.bootId !== bootId) return false;
  const start = (deps.processStart ?? readProcessStart)(record.pid);
  if (record.start && start && record.start !== start) return false;
  return true;
}

export function isRunnerLive(root: string, deps: RunnerLockProbeDeps = {}): boolean {
  return isRunnerRecordLive(readRunnerLock(root), deps);
}
