/**
 * Console → board-service rebuild + restart (F-180).
 *
 * The console is served by a production Next.js build (`next start`), so code
 * updates only take effect after the app is rebuilt and restarted. A browser
 * request must never host that lifecycle, so a click spawns one detached
 * `board-service.sh rebuild` and returns immediately.
 *
 * Server-only: spawns a child and appends to `.serve/board-service-restart.log`.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type ServiceRestartReason = "started" | "not_found" | "spawn_failed";

export interface ServiceRestart {
  started: boolean;
  reason: ServiceRestartReason;
  log?: string;
  detail?: string;
}

export interface ServiceRestartChild {
  pid?: number;
  unref: () => void;
}

export interface ServiceRestartDeps {
  spawn?: (
    file: string,
    args: string[],
    options: {
      cwd: string;
      detached: boolean;
      env: NodeJS.ProcessEnv;
      stdio: Array<number | "ignore">;
    },
  ) => ServiceRestartChild;
  exists?: (file: string) => boolean;
}

/** The harness checkout that owns the running board app (`services/board`). */
export function harnessRootOf(appDir: string = process.cwd()): string {
  return path.resolve(appDir, "..", "..");
}

export function serviceRestartLogPath(root: string): string {
  return path.join(root, ".serve", "board-service-restart.log");
}

/**
 * Spawn the console's own rebuild+restart detached so the HTTP response can
 * return before the server is stopped. Always a fixed script + argv; the
 * operator supplies no input.
 */
export function restartBoardService(
  appDir: string = process.cwd(),
  deps: ServiceRestartDeps = {},
): ServiceRestart {
  const root = harnessRootOf(appDir);
  const script = path.join(root, "scripts", "board-service.sh");
  const appPackage = path.join(root, "services", "board", "package.json");
  const exists = deps.exists ?? fs.existsSync;
  if (!exists(script) || !exists(appPackage)) {
    return {
      started: false,
      reason: "not_found",
      detail: `The board-service script is not available at ${script}.`,
    };
  }

  const logPath = serviceRestartLogPath(root);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  let logFd: number | "ignore" = "ignore";
  try {
    logFd = fs.openSync(logPath, "a");
  } catch {
    /* an unwritable log must not block the restart */
  }

  const spawnImpl = deps.spawn ?? ((file, args, options) => spawn(file, args, options));
  try {
    const child = spawnImpl("bash", [script, "rebuild"], {
      cwd: root,
      detached: true,
      env: {
        ...process.env,
        AGENT_HARNESS_HOME: root,
        BOARD_SERVICE_DIR: path.join(root, "services", "board"),
      },
      stdio: ["ignore", logFd, logFd],
    });
    if (logFd !== "ignore") fs.closeSync(logFd);

    const pid = Number(child.pid) || 0;
    if (pid <= 0) {
      return {
        started: false,
        reason: "spawn_failed",
        detail: "The restart script did not report a pid.",
      };
    }
    child.unref();
    return { started: true, reason: "started", log: logPath };
  } catch (error) {
    if (logFd !== "ignore") fs.closeSync(logFd);
    return { started: false, reason: "spawn_failed", detail: (error as Error).message };
  }
}
