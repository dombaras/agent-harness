// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  harnessRootOf,
  restartBoardService,
  serviceRestartLogPath,
  type ServiceRestartDeps,
} from "./console-service";

function fixture(): { root: string; appDir: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "board-service-restart-"));
  const appDir = path.join(root, "services", "board");
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(path.join(root, "scripts", "board-service.sh"), "#!/usr/bin/env bash\nexit 0\n");
  fs.writeFileSync(path.join(appDir, "package.json"), "{}");
  return { root, appDir, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("F-180 service restart: spawns the fixed rebuild argv detached from the app dir", () => {
  const { root, appDir, cleanup } = fixture();
  try {
    let calls: Array<{ file: string; args: string[]; options: Parameters<NonNullable<ServiceRestartDeps["spawn"]>>[2] }> = [];
    const result = restartBoardService(appDir, {
      spawn: (file, args, options) => {
        calls.push({ file, args, options });
        return { pid: 4242, unref: () => undefined };
      },
    });

    assert.equal(result.started, true);
    assert.equal(result.reason, "started");
    assert.equal(result.log, serviceRestartLogPath(root));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].file, "bash");
    assert.deepEqual(calls[0].args, [path.join(root, "scripts", "board-service.sh"), "rebuild"]);
    assert.equal(calls[0].options.cwd, root);
    assert.equal(calls[0].options.detached, true);
    assert.equal(calls[0].options.env.BOARD_SERVICE_DIR, path.join(root, "services", "board"));
    assert.equal(calls[0].options.env.AGENT_HARNESS_HOME, root);
    assert.deepEqual(calls[0].options.stdio.slice(0, 1), ["ignore"]);
    assert.ok(fs.existsSync(result.log ?? ""));
  } finally {
    cleanup();
  }
});

test("F-180 service restart: a checkout without the service script is refused before spawn", () => {
  const { root, appDir, cleanup } = fixture();
  try {
    fs.rmSync(path.join(root, "scripts", "board-service.sh"));
    let spawned = 0;
    const result = restartBoardService(appDir, {
      spawn: () => {
        spawned += 1;
        return { pid: 1, unref: () => undefined };
      },
    });
    assert.equal(result.started, false);
    assert.equal(result.reason, "not_found");
    assert.match(result.detail ?? "", /board-service\.sh/);
    assert.equal(spawned, 0);
  } finally {
    cleanup();
  }
});

test("F-180 service restart: a spawn failure is reported, never thrown", () => {
  const { appDir, cleanup } = fixture();
  try {
    const result = restartBoardService(appDir, {
      spawn: () => {
        throw new Error("spawn EACCES");
      },
    });
    assert.equal(result.started, false);
    assert.equal(result.reason, "spawn_failed");
    assert.match(result.detail ?? "", /EACCES/);
  } finally {
    cleanup();
  }
});

test("F-180 service restart: a child without a pid is not reported as started", () => {
  const { appDir, cleanup } = fixture();
  try {
    const result = restartBoardService(appDir, {
      spawn: () => ({ pid: 0, unref: () => undefined }),
    });
    assert.equal(result.started, false);
    assert.equal(result.reason, "spawn_failed");
  } finally {
    cleanup();
  }
});

test("F-180 service restart: the harness root is two levels above services/board", () => {
  assert.equal(harnessRootOf("/work/agent-harness/services/board"), "/work/agent-harness");
});
