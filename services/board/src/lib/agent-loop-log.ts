/**
 * Bounded, path-traversal-safe tail reader for `.serve/orchestrator/runner.log` (F-173).
 *
 * Server-only. Verifies `realpathSync` containment inside `<root>/.serve/orchestrator/`,
 * clamps requested line counts to `[1, 500]`, and reads at most the trailing 128 KB
 * via positioned `fs.readSync` so multi-megabyte logs never blow up memory or responses.
 */

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_RUNNER_LOG_LINES = 200;
export const MAX_RUNNER_LOG_LINES = 500;
export const MAX_RUNNER_LOG_BYTES = 131_072;
export const RUNNER_LOG_REL_PATH = ".serve/orchestrator/runner.log";

export interface RunnerLogResponse {
  available: boolean;
  path: string;
  lines: string[];
  totalLines: number;
  truncated: boolean;
  sizeBytes: number;
  updatedAt: string | null;
}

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

/** Clamp an untrusted `lines` parameter into `[1, 500]` (default `200`). */
export function clampRunnerLogLines(raw: unknown): number {
  const parsed =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : Number.NaN;
  if (!Number.isFinite(parsed)) return DEFAULT_RUNNER_LOG_LINES;
  return Math.min(MAX_RUNNER_LOG_LINES, Math.max(1, Math.trunc(parsed)));
}

function unavailableLog(): RunnerLogResponse {
  return {
    available: false,
    path: RUNNER_LOG_REL_PATH,
    lines: [],
    totalLines: 0,
    truncated: false,
    sizeBytes: 0,
    updatedAt: null,
  };
}

/** Read the bounded tail of `<root>/.serve/orchestrator/runner.log`. Never throws. */
export function readRunnerLogTail(
  root: string,
  requestedLines: unknown = DEFAULT_RUNNER_LOG_LINES,
): RunnerLogResponse {
  const limit = clampRunnerLogLines(requestedLines);
  const realRoot = safeRealpath(root);
  if (!realRoot) return unavailableLog();

  const orchDir = path.join(realRoot, ".serve", "orchestrator");
  const realOrchDir = safeRealpath(orchDir);
  if (!realOrchDir || !isContained(realRoot, realOrchDir)) return unavailableLog();

  const logFile = path.join(realOrchDir, "runner.log");
  const realLog = safeRealpath(logFile);
  if (!realLog || !isContained(realOrchDir, realLog)) return unavailableLog();

  let fd: number | null = null;
  try {
    fd = fs.openSync(realLog, "r");
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return unavailableLog();

    const sizeBytes = stat.size;
    const updatedAt = stat.mtime.toISOString();
    if (sizeBytes === 0) {
      return {
        available: true,
        path: RUNNER_LOG_REL_PATH,
        lines: [],
        totalLines: 0,
        truncated: false,
        sizeBytes: 0,
        updatedAt,
      };
    }

    const startOffset = Math.max(0, sizeBytes - MAX_RUNNER_LOG_BYTES);
    const toRead = sizeBytes - startOffset;
    const buf = Buffer.allocUnsafe(toRead);
    let offset = 0;
    while (offset < toRead) {
      const n = fs.readSync(fd, buf, offset, toRead - offset, startOffset + offset);
      if (n <= 0) break;
      offset += n;
    }

    const bytesTruncated = startOffset > 0;
    let text = buf.subarray(0, offset).toString("utf8");
    if (bytesTruncated) {
      const firstNewline = text.indexOf("\n");
      text = firstNewline >= 0 ? text.slice(firstNewline + 1) : "";
    }

    if (text.endsWith("\r\n")) text = text.slice(0, -2);
    else if (text.endsWith("\n")) text = text.slice(0, -1);

    const allLines = text.length === 0 ? [] : text.split(/\r?\n/);
    const lines = allLines.slice(-limit);
    const truncated = bytesTruncated || allLines.length > lines.length;

    return {
      available: true,
      path: RUNNER_LOG_REL_PATH,
      lines,
      totalLines: allLines.length,
      truncated,
      sizeBytes,
      updatedAt,
    };
  } catch {
    return unavailableLog();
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
