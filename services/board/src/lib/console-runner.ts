/**
 * Console → detached orchestrator runner (F-157).
 *
 * Taking a board row only journals a queued design job; the orchestrator CLI's
 * bounded `run` loop is what advances it. A browser request must never host
 * that loop, so the console starts one detached, single-flight runner and
 * returns immediately. The lock is a journal-adjacent pid/start record, not a
 * serve record: the runner is a bounded one-shot, not a long-lived server.
 *
 * Server-only: reads/writes `.serve/orchestrator/` and spawns a child.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isProcessAlive, readBootId, readProcessStart } from "./agent-loop-process";
import { ORCHESTRATOR_RUN_STEPS } from "./console-orchestrator";

export type RunnerStartReason =
  | "started"
  | "already_running"
  | "no_jobs"
  | "disabled"
  | "paused"
  | "spawn_failed";

export interface RunnerStart {
  started: boolean;
  reason: RunnerStartReason;
  pid?: number;
  log?: string;
  detail?: string;
}

export interface RunnerLockRecord {
  pid: number;
  start: string | null;
  bootId: string | null;
  startedAt: number;
  log: string;
  cmd: string;
}

export interface RunnerChild {
  pid?: number;
  unref: () => void;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
}

export interface RunnerDeps {
  spawn?: (file: string, args: string[], options: { cwd: string; detached: boolean; stdio: Array<number | "ignore"> }) => RunnerChild;
  isAlive?: (pid: number) => boolean;
  bootId?: () => string | null;
  processStart?: (pid: number) => string | null;
  now?: () => number;
}

/** States the bounded loop can still act on; anything else means "nothing to do". */
const FINISHED_STATES = new Set(["done", "quarantined", "failed", "cancelled", "archived", "landed"]);

export function runnerLockPath(root: string): string {
  return path.join(root, ".serve", "orchestrator", "runner.json");
}

export function runnerLogPath(root: string): string {
  return path.join(root, ".serve", "orchestrator", "runner.log");
}

/** A shell-safe single argv element for `serve run --cmd`. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function readJson(filePath: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readLock(root: string): RunnerLockRecord | null {
  const parsed = readJson(runnerLockPath(root));
  if (!parsed || !Number.isInteger(parsed.pid)) return null;
  return {
    pid: Number(parsed.pid),
    start: typeof parsed.start === "string" ? parsed.start : null,
    bootId: typeof parsed.bootId === "string" ? parsed.bootId : null,
    startedAt: Number(parsed.startedAt) || 0,
    log: typeof parsed.log === "string" ? parsed.log : "",
    cmd: typeof parsed.cmd === "string" ? parsed.cmd : "",
  };
}

/** True only for a still-live process recorded against this boot + start time. */
export function isRunnerLive(root: string, deps: RunnerDeps = {}): boolean {
  const record = readLock(root);
  if (!record || record.pid <= 1) return false;
  const alive = deps.isAlive ?? isProcessAlive;
  if (!alive(record.pid)) return false;
  const bootId = (deps.bootId ?? readBootId)();
  if (record.bootId && bootId && record.bootId !== bootId) return false;
  const start = (deps.processStart ?? readProcessStart)(record.pid);
  if (record.start && start && record.start !== start) return false;
  return true;
}

function isEnabled(root: string): boolean {
  if (process.env.AGENT_HARNESS_ORCHESTRATOR === "1") return true;
  return readJson(path.join(root, ".agents", "orchestrator.json"))?.enabled === true;
}

function hasRunnableJob(root: string): boolean {
  const state = readJson(path.join(root, ".serve", "orchestrator", "state.json"));
  const jobs = state?.jobs;
  if (!jobs || typeof jobs !== "object" || Array.isArray(jobs)) return false;
  return Object.values(jobs as Record<string, unknown>).some((job) => {
    if (!job || typeof job !== "object") return false;
    return !FINISHED_STATES.has(String((job as { state?: unknown }).state ?? ""));
  });
}

function isPaused(root: string): boolean {
  return readJson(path.join(root, ".serve", "orchestrator", "state.json"))?.paused != null;
}

function writeLockExclusive(file: string, record: RunnerLockRecord): boolean {
  let fd: number;
  try {
    fd = fs.openSync(file, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    fs.writeFileSync(fd, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

/**
 * The runner is wrapped in `serve.js run` when that helper exists: it joins the
 * machine capacity envelope and caps the one-shot. Without it, spawn the CLI
 * directly so the console still works on an older checkout.
 */
function runnerInvocation(root: string): { file: string; args: string[]; cmd: string } {
  const cli = path.join(root, "scripts", "orchestrator.js");
  const argv = [cli, "run", "--max-steps", String(ORCHESTRATOR_RUN_STEPS), "--json"];
  const direct = [process.execPath, ...argv].map(shellQuote).join(" ");
  const serve = path.join(root, "scripts", "serve.js");
  if (fs.existsSync(serve)) {
    return {
      file: process.execPath,
      args: [serve, "run", "--name", "agent-loop", "--cmd", direct],
      cmd: direct,
    };
  }
  return { file: process.execPath, args: argv, cmd: direct };
}

/**
 * Start one detached bounded runner. Returns immediately; callers report the
 * reason instead of waiting for the loop. Single-flight is enforced by an
 * exclusive lock whose liveness survives stale pids via boot + start markers.
 */
export function startRunner(root: string, deps: RunnerDeps = {}): RunnerStart {
  try {
    if (!isEnabled(root)) return { started: false, reason: "disabled" };
    if (isPaused(root)) return { started: false, reason: "paused" };
    if (!hasRunnableJob(root)) return { started: false, reason: "no_jobs" };
    if (isRunnerLive(root, deps)) return { started: false, reason: "already_running" };

    const lockPath = runnerLockPath(root);
    const logPath = runnerLogPath(root);
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });

    // A lock that failed the liveness probe is stale: remove it, then race for
    // the exclusive create so two clicks can never spawn two loops.
    try {
      fs.rmSync(lockPath, { force: true });
    } catch {
      /* the exclusive create below remains authoritative */
    }

    const now = deps.now ?? Date.now;
    const placeholder: RunnerLockRecord = {
      pid: 0,
      start: null,
      bootId: null,
      startedAt: now(),
      log: logPath,
      cmd: "",
    };
    if (!writeLockExclusive(lockPath, placeholder)) {
      return isRunnerLive(root, deps)
        ? { started: false, reason: "already_running" }
        : { started: false, reason: "spawn_failed", detail: "Could not acquire the runner lock." };
    }

    let logFd: number | "ignore" = "ignore";
    try {
      logFd = fs.openSync(logPath, "a");
    } catch {
      /* an unwritable log must not block the runner */
    }

    const { file, args, cmd } = runnerInvocation(root);
    const spawnImpl = deps.spawn ?? ((command, argv, options) => spawn(command, argv, options));
    let child: RunnerChild;
    try {
      child = spawnImpl(file, args, {
        cwd: root,
        detached: true,
        stdio: ["ignore", logFd, logFd],
      });
    } catch (error) {
      if (logFd !== "ignore") fs.closeSync(logFd);
      fs.rmSync(lockPath, { force: true });
      return { started: false, reason: "spawn_failed", detail: (error as Error).message };
    }
    if (logFd !== "ignore") fs.closeSync(logFd);

    const pid = Number(child.pid) || 0;
    if (pid <= 0) {
      fs.rmSync(lockPath, { force: true });
      return { started: false, reason: "spawn_failed", detail: "The runner did not report a pid." };
    }

    const record: RunnerLockRecord = {
      pid,
      start: (deps.processStart ?? readProcessStart)(pid),
      bootId: (deps.bootId ?? readBootId)(),
      startedAt: now(),
      log: logPath,
      cmd,
    };
    try {
      fs.writeFileSync(lockPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    } catch {
      /* the child is already running; a lost record only costs single-flight */
    }
    child.unref();
    child.on?.("error", () => {
      try {
        fs.rmSync(lockPath, { force: true });
      } catch {
        /* best effort */
      }
    });

    return { started: true, reason: "started", pid, log: logPath };
  } catch (error) {
    return { started: false, reason: "spawn_failed", detail: (error as Error).message };
  }
}
