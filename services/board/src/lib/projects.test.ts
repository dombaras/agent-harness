// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseRootsEnv, projectRoot, projectRoots, readRegistryFile } from "./projects";

function tempRoots(): { dir: string; registry: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-projects-"));
  return {
    dir,
    registry: path.join(dir, "projects.json"),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test("PROJECTS: env pairs resolve existing absolute roots and skip junk", () => {
  const { dir, cleanup } = tempRoots();
  try {
    const roots = parseRootsEnv(`Alpha:${dir}, BrokenName%:${dir}, Missing:${path.join(dir, "nope")}, NoColon`);
    assert.deepEqual([...roots.keys()], ["Alpha"]);
    assert.equal(roots.get("Alpha"), dir);
  } finally {
    cleanup();
  }
});

test("PROJECTS: registry file yields valid entries and ignores malformed files", () => {
  const { dir, registry, cleanup } = tempRoots();
  try {
    fs.writeFileSync(registry, JSON.stringify({ Alpha: dir, "bad name": dir, Beta: path.join(dir, "nope") }));
    const roots = readRegistryFile(registry);
    assert.deepEqual([...roots.keys()], ["Alpha"]);

    fs.writeFileSync(registry, "{not json");
    assert.equal(readRegistryFile(registry).size, 0);

    fs.writeFileSync(registry, JSON.stringify([dir]));
    assert.equal(readRegistryFile(registry).size, 0);
  } finally {
    cleanup();
  }
});

test("PROJECTS: env overrides the registry per project, registry fills the rest", () => {
  const { dir, registry, cleanup } = tempRoots();
  try {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "board-projects-other-"));
    fs.writeFileSync(registry, JSON.stringify({ Alpha: dir, Beta: dir }));
    try {
      const roots = projectRoots({ BOARD_PROJECT_ROOTS: `Alpha:${other}` }, registry);
      assert.equal(roots.get("Alpha"), other);
      assert.equal(roots.get("Beta"), dir);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  } finally {
    cleanup();
  }
});

test("PROJECTS: projectRoot rejects an invalid name and returns null for an unknown project", () => {
  const { dir, registry, cleanup } = tempRoots();
  try {
    fs.writeFileSync(registry, JSON.stringify({ Alpha: dir }));
    assert.equal(projectRoot("Alpha", {}, registry), dir);
    assert.equal(projectRoot("Unknown", {}, registry), null);
    assert.equal(projectRoot("../etc", {}, registry), null);
  } finally {
    cleanup();
  }
});
