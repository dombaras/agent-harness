/**
 * Testing-health reader (server-only contract owner).
 *
 * Aggregates the superadmin "Testing health" pane from developer-machine
 * artifacts: the nightly QA batch report (`.agents/qa-runs/nightly/latest.json`),
 * the mobile device-E2E report (`.serve/mobile-e2e-last-run.json`), and the live
 * `serve.js` process records (`.serve/<name>.pid`). It separates what is running
 * now from the last recorded result per layer and never fabricates a verdict.
 *
 * All paths resolve from `process.cwd()` — never `__dirname`, which under the
 * Next app router points into `.next/server/…`. Every filesystem read is
 * defensive: a missing or malformed artifact degrades that layer to `unknown`,
 * it never throws. When the process is not a local development server (or this
 * is a checkout without `.agents/`), the reader returns an explicit deployed
 * response instead of a 500.
 *
 * The client page/panel import the response *type only* (`import type`), so a
 * node:fs module is safe to reference from a `"use client"` component.
 */

import fs from "node:fs";
import path from "node:path";

export const TESTING_LAYERS = [
  "static-unit",
  "api",
  "routes",
  "web-e2e",
  "device-e2e",
] as const;

export type TestingLayerKey = (typeof TESTING_LAYERS)[number];

export type TestingVerdict = "pass" | "fail" | "unknown";

export type TestingRunningKind = "dev-server" | "nightly" | "device" | "web-e2e";

export interface TestingLayerRunning {
  active: boolean;
  startedAt?: string;
  kind?: TestingRunningKind;
}

export interface TestingLayerFailure {
  name: string;
  signature: string;
  reason: string;
}

export interface TestingLayerLast {
  verdict: TestingVerdict;
  recordedAt?: string;
  durationMs?: number;
  failures: TestingLayerFailure[];
}

export interface TestingLayer {
  layer: TestingLayerKey;
  running: TestingLayerRunning;
  last: TestingLayerLast;
}

export interface TestingHealthLimitation {
  code: "local-telemetry-unavailable";
  message: string;
}

export interface TestingHealthSummary {
  layersTotal: number;
  layersWithData: number;
  runningCount: number;
  lastFailCount: number;
  attention: TestingLayerKey[];
}

export interface TestingHealthResponse {
  environment: "development" | "deployed";
  localArtifactsAvailable: boolean;
  limitation: TestingHealthLimitation | null;
  generatedAt: string;
  summary: TestingHealthSummary;
  layers: TestingLayer[];
}

/* ------------------------------------------------------------------ */
/* Internal artifact shapes (loose on purpose — artifacts may drift).  */
/* ------------------------------------------------------------------ */

interface NightlyPhase {
  name?: string;
  status?: string;
  ms?: number;
}

interface NightlyFailure {
  flow?: string;
  phase?: string;
  signature?: string;
  reason?: string;
}

interface NightlyReport {
  verdict?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  phases?: NightlyPhase[];
  failures?: NightlyFailure[];
}

interface MobileFlow {
  name?: string;
  status?: string;
  reason?: string;
  durationMs?: number;
}

interface MobileRunReport {
  startedAt?: string;
  finishedAt?: string;
  matrixDurationMs?: number;
  invocationDurationMs?: number;
  flows?: MobileFlow[];
}

interface ServeRecord {
  pid?: number | string;
  name?: string;
  group?: string;
  cmd?: string;
  heavy?: boolean;
  unit?: string | null;
  startedAt?: string;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function devRoot(root: string, ...segments: string[]): string {
  return path.join(root, ...segments);
}

function readJsonFile(filePath: string): unknown {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

/**
 * True only when `pid` belongs to a live process. A pid that fails `kill(0)` —
 * or, on Linux, that is a zombie — is stale and does not count as running.
 */
function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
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

function readLiveServes(root: string): ServeRecord[] {
  const dir = devRoot(root, ".serve");
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const live: ServeRecord[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(".pid")) continue;
    const raw = readJsonFile(path.join(dir, entry));
    if (!raw || typeof raw !== "object") continue;
    const record = raw as ServeRecord;
    if (!isProcessAlive(Number(record.pid))) continue;
    live.push(record);
  }
  return live;
}

/** Map a serve record to the testing layer kind it represents. */
function classifyServe(record: ServeRecord): TestingRunningKind {
  const hay = `${record.name ?? ""} ${record.cmd ?? ""} ${record.group ?? ""}`.toLowerCase();
  if (record.group?.toLowerCase() === "mobile" || /emulator|maestro|device|mobile/.test(hay)) {
    return "device";
  }
  if (/playwright|web-e2e|e2e/.test(hay)) return "web-e2e";
  if (/nightly|test:/.test(hay)) return "nightly";
  if (/dev|next/.test(hay)) return "dev-server";
  return record.heavy ? "dev-server" : "nightly";
}

const RUNNING_KINDS: Record<TestingLayerKey, TestingRunningKind[]> = {
  "static-unit": ["nightly"],
  api: ["dev-server", "nightly"],
  routes: ["dev-server", "nightly"],
  "web-e2e": ["web-e2e"],
  "device-e2e": ["device"],
};

function runningFor(layer: TestingLayerKey, serves: ServeRecord[]): TestingLayerRunning {
  const wanted = RUNNING_KINDS[layer];
  const matches = serves.filter((record) => wanted.includes(classifyServe(record)));
  if (matches.length === 0) return { active: false };
  const startedAt = matches
    .map((record) => record.startedAt)
    .filter((value): value is string => typeof value === "string")
    .sort()
    .pop();
  const kind = classifyServe(matches[0]);
  return startedAt ? { active: true, startedAt, kind } : { active: true, kind };
}

function unknownLast(): TestingLayerLast {
  return { verdict: "unknown", failures: [] };
}

function normalizeVerdict(value: unknown): TestingVerdict {
  return value === "pass" ? "pass" : value === "fail" ? "fail" : "unknown";
}

function lastFromNightly(report: NightlyReport | null, layer: TestingLayerKey): TestingLayerLast {
  const phase = report?.phases?.find((item) => item.name === layer);
  if (!phase) return unknownLast();
  const failures = (report?.failures ?? [])
    .filter((failure) => failure.phase === layer || failure.flow === layer)
    .map((failure) => ({
      name: failure.flow ?? failure.phase ?? layer,
      signature: failure.signature ?? "",
      reason: failure.reason ?? "",
    }));
  const recordedAt = report?.finishedAt ?? report?.startedAt;
  return {
    verdict: normalizeVerdict(phase.status),
    ...(recordedAt ? { recordedAt } : {}),
    ...(typeof phase.ms === "number" ? { durationMs: phase.ms } : {}),
    failures,
  };
}

/** device-e2e enrichment from the mobile device-E2E report when present. */
function lastFromMobileRun(report: MobileRunReport | null): TestingLayerLast | null {
  const flows = report?.flows;
  if (!Array.isArray(flows) || flows.length === 0) return null;
  const failures = flows
    .filter((flow) => flow.status !== "pass")
    .map((flow) => ({
      name: flow.name ?? "device-e2e",
      signature: "",
      reason: flow.reason ?? "",
    }));
  const verdict: TestingVerdict = failures.length > 0 ? "fail" : "pass";
  const recordedAt = report?.finishedAt ?? report?.startedAt;
  const durationMs =
    typeof report?.matrixDurationMs === "number"
      ? report.matrixDurationMs
      : typeof report?.invocationDurationMs === "number"
        ? report.invocationDurationMs
        : undefined;
  return {
    verdict,
    ...(recordedAt ? { recordedAt } : {}),
    ...(typeof durationMs === "number" ? { durationMs } : {}),
    failures,
  };
}

function lastForDevice(nightly: NightlyReport | null, mobile: MobileRunReport | null): TestingLayerLast {
  const fromMobile = lastFromMobileRun(mobile);
  if (fromMobile) return fromMobile;
  return lastFromNightly(nightly, "device-e2e");
}

function buildSummary(layers: TestingLayer[]): TestingHealthSummary {
  return {
    layersTotal: layers.length,
    layersWithData: layers.filter((layer) => layer.last.verdict !== "unknown" || layer.running.active).length,
    runningCount: layers.filter((layer) => layer.running.active).length,
    lastFailCount: layers.filter((layer) => layer.last.verdict === "fail").length,
    attention: layers.filter((layer) => layer.last.verdict === "fail").map((layer) => layer.layer),
  };
}

/* ------------------------------------------------------------------ */
/* Public reader                                                       */
/* ------------------------------------------------------------------ */

const LIMITATION_MESSAGE =
  "Local testing telemetry is not available in this deployed environment.";

function deployedResponse(generatedAt: string): TestingHealthResponse {
  const layers: TestingLayer[] = TESTING_LAYERS.map((layer) => ({
    layer,
    running: { active: false },
    last: unknownLast(),
  }));
  return {
    environment: "deployed",
    localArtifactsAvailable: false,
    limitation: { code: "local-telemetry-unavailable", message: LIMITATION_MESSAGE },
    generatedAt,
    summary: buildSummary(layers),
    layers,
  };
}

/**
 * Read the current testing-health snapshot. Never throws: a missing artifact
 * yields `unknown`/inactive for its layer, and a non-development or
 * artifact-less checkout yields the explicit deployed response.
 */
export async function readTestingHealth(root: string = process.cwd()): Promise<TestingHealthResponse> {
  const generatedAt = new Date().toISOString();

  let hasAgentsDir = false;
  try {
    hasAgentsDir = fs.existsSync(devRoot(root, ".agents"));
  } catch {
    hasAgentsDir = false;
  }

  // The console is a local surface even when served by a production build
  // (`next start` sets NODE_ENV=production). `BOARD_CONSOLE_LOCAL=1` is the
  // explicit opt-in the board-service unit sets on a developer machine; a
  // deployed/Vercel service still degrades.
  const localConsole =
    !process.env.VERCEL &&
    (process.env.NODE_ENV === "development" || process.env.BOARD_CONSOLE_LOCAL === "1");
  if (!localConsole || !hasAgentsDir) {
    return deployedResponse(generatedAt);
  }

  const nightly = readJsonFile(devRoot(root, ".agents", "qa-runs", "nightly", "latest.json")) as NightlyReport | null;
  const mobile = readJsonFile(devRoot(root, ".serve", "mobile-e2e-last-run.json")) as MobileRunReport | null;
  const serves = readLiveServes(root);

  const layers: TestingLayer[] = TESTING_LAYERS.map((layer) => ({
    layer,
    running: runningFor(layer, serves),
    last: layer === "device-e2e" ? lastForDevice(nightly, mobile) : lastFromNightly(nightly, layer),
  }));

  return {
    environment: "development",
    localArtifactsAvailable: true,
    limitation: null,
    generatedAt,
    summary: buildSummary(layers),
    layers,
  };
}
