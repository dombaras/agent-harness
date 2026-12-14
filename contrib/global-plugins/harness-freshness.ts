import type { Plugin } from "@opencode/plugin"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync, spawn } from "node:child_process"

// harness-freshness — a GLOBAL opencode plugin (this dir is loaded for every
// project/session, independent of a project's own harness version) that keeps a
// session's checkout on the latest local harness.
//
// Why global: a check shipped inside the project harness can't catch a stale
// harness — the stale copy is what loads. And opencode loads config/plugins once
// at startup, so an in-session update only changes files on disk; the agent must
// run `opencode service restart` to load the updated plugins.
//
// "Latest" is the authoritative local checkout (`AGENT_HARNESS_HOME`, default
// ~/develop/agent-harness). On each primary session start it compares the
// checkout's `.harness.json` version. If stale it refreshes ONLY when that is
// provably safe for the active branch:
//
//   * linked worktree + project main already latest + worktree HEAD is an
//     ancestor of main (a fast-forward) + no local changes overlap the incoming
//     files  -> `git merge --ff-only <main>`  (never rewrites history, never
//     creates a merge commit)
//   * main checkout                        -> `agent-harness update --target`
//     (the sanctioned deploy; it fails closed on locally-modified harness files)
//
// Anything else (diverged branch, overlapping dirty files, stale project main,
// update failure) is NOT auto-changed: it records a BLOCKED notice, injected
// into the session tail so the agent must relay it and wait for the user.
//
// The startup sweep refreshes KNOWN trees only (it must not commit from a
// project the user did not open), but the per-location instance DOES apply its
// own checkout at setup. A restored TUI produces no session event, so without
// this a restart re-painted ⚠update pending forever until the user sent a
// message in that project (the 2026-12-09 LibraryOS report).
//
// The check also runs on session activity at most once per window (default
// 15 minutes), so a harness release published while a project session is open
// is applied on the next request instead of waiting for a new session. The
// window is also the backoff for a genuine refusal. A session that survives an
// opencode service restart never re-fires `session.created`, so a
// `restart-needed` verdict written by the previous process would otherwise
// outlive the very restart that resolved it (the footer badge keeps saying
// ↻restart and the notice stays stale).
//
// Re-evaluation needs session activity, and an idle restored session produces
// none — so a verdict also carries the writing process (pid + start) and the
// deploy it explains (`have`, `wrote`). The badge rejects a verdict from a dead
// process or one that names an older deploy, instead of waiting for activity
// that may never come (F-038).
//
// Set AGENT_HARNESS_FRESHNESS=dry to detect+report without applying (testing).

const HARNESS_HOME = process.env.AGENT_HARNESS_HOME || path.join(os.homedir(), "develop", "agent-harness")
const LATEST_PKG = path.join(HARNESS_HOME, "package.json")
const CLI = path.join(HARNESS_HOME, "bin", "agent-harness.js")
const DRY = process.env.AGENT_HARNESS_FRESHNESS === "dry"

/* A mid-session harness release must reach an already-open project without a
 * restart: the old once-per-session check left LibraryOS on 0.5.4 after 0.5.5
 * was published, because its session had already been evaluated. Re-evaluate at
 * most once per window; the same window backs off a genuine refusal instead of
 * retrying on every message. `AGENT_HARNESS_RECHECK_MS=0` re-checks every event
 * (tests). */
const RECHECK_ENV = process.env.AGENT_HARNESS_RECHECK_MS
const RECHECK_MS =
  RECHECK_ENV !== undefined && Number.isFinite(Number(RECHECK_ENV)) && Number(RECHECK_ENV) >= 0
    ? Number(RECHECK_ENV)
    : 15 * 60 * 1000

// When this module is evaluated, the opencode process is (essentially) starting.
// If the checkout's `.harness.json` was written AFTER this instant, the running
// process loaded the OLD plugins/config — a deploy that has not yet activated.
// The version compares "current" but the process is stale (F-19/H-44).
const PROCESS_START = Date.now()

/* A verdict describes the process that wrote it, so every verdict carries that
 * process's identity. After a service restart the previous pid is gone: a
 * `restart-needed` file left behind by a dead process must never keep the badge
 * (or a notice) alive over a restart that already happened (F-038). */
const PROCESS_PID = process.pid

/* Pid reuse: Linux hands a dead writer's number to an unrelated process, so a
 * `restart-needed` file must carry the writer's START identity too (F-038).
 * `/proc/<pid>/stat` field 22 is the process start in clock ticks since boot;
 * the boot id keeps the pair unique across reboots. Unsupported platforms
 * yield null and fall back to pid liveness. */
function procIdentity(pid: number): { boot: string; start: string } | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8")
    const fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(" ")
    const start = fields[19]
    const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
    return start && boot ? { boot, start } : null
  } catch {
    return null
  }
}

const PROCESS_IDENTITY = procIdentity(PROCESS_PID)

/* What opencode actually loads once at startup: config, instructions, plugins,
 * agents, commands, skills. A harness write that touched only metadata/docs
 * changes nothing this process holds in memory, so demanding a restart for it is
 * a false positive — the reported 2026-11-25 case rewrote `.harness.json` alone
 * (0.4.16 -> 0.4.17) and blocked the session over a restart that would have
 * changed nothing while the badge already read 0.4.17. */
const LOADED_AT_START = ["opencode.json", "AGENTS.md", ".opencode"]

/* The project probe cache (`.serve/harness-update.json`) is a shared contract:
 * `scripts/harness-update.js refresh` writes it at session boundaries and the
 * TUI badge reads it for the `↑latest` arrow. The global plugin is the applier,
 * so it is authoritative for `latest` and republishes the same schema on every
 * evaluate — that is what lets a project whose badge predates the blocked-state
 * renderer still show `↑latest` (F-045). Atomic tmp+rename, last writer wins. */
const UPDATE_SCHEMA = "harness-update/1"
const UPDATE_COMMAND = "npx opencode-agent-harness@latest update"

/* A notice is persisted beside the verdict so it survives the turn that
 * triggered the update (the apply completes after the request was assembled)
 * and a one-shot delete that lost the text when the turn aborted (F-065). The
 * context hook gives a just-started evaluation this bounded head start before
 * assembling the request; the file is the durable fallback. */
const NOTICE_FILE = "harness-freshness-notice.json"
const NOTICE_WAIT_ENV = process.env.AGENT_HARNESS_NOTICE_WAIT_MS
const NOTICE_WAIT_MS =
  NOTICE_WAIT_ENV !== undefined && Number.isFinite(Number(NOTICE_WAIT_ENV)) && Number(NOTICE_WAIT_ENV) >= 0
    ? Number(NOTICE_WAIT_ENV)
    : 2000

function atomicWrite(file: string, body: string) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, body)
  fs.renameSync(tmp, file)
}

function stateDir(): string {
  const base = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state")
  return path.join(base, "opencode-agent-harness")
}

function readRegistry(): string[] {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(stateDir(), "projects.json"), "utf8"))
    return Array.isArray(doc?.trees)
      ? doc.trees.filter((t: any) => typeof t === "string" && t.trim()).map((t: string) => t.trim())
      : []
  } catch {
    return []
  }
}

/* Bounded most-recent-first registry behind the startup sweep (F-045). Only a
 * path is stored — the sweep re-reads the live tree and never trusts old state. */
function rememberTree(tree: string): string[] {
  const resolved = path.resolve(tree)
  const trees = [resolved, ...readRegistry().filter((t) => path.resolve(t) !== resolved)].slice(0, 20)
  try {
    fs.mkdirSync(stateDir(), { recursive: true })
    atomicWrite(
      path.join(stateDir(), "projects.json"),
      JSON.stringify({ schema: "harness-projects/1", at: new Date().toISOString(), trees }, null, 2) + "\n"
    )
  } catch {
    /* observability only */
  }
  return trees
}

/* A project's own package.json version names a harness only when the project IS
 * the harness source; a project's app version is unrelated (mirrors
 * `scripts/harness-update.js localHarnessVersion`). */
function harnessSourceVersion(tree: string): string | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(tree, "package.json"), "utf8"))
    return pkg?.name === "opencode-agent-harness" && typeof pkg.version === "string" && pkg.version.trim()
      ? pkg.version.trim()
      : null
  } catch {
    return null
  }
}

function writerAlive(pid: unknown, boot?: unknown, start?: unknown): boolean {
  if (pid === undefined || pid === null) return true
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  if (n === PROCESS_PID) return true
  if (typeof boot === "string" && boot && typeof start === "string" && start) {
    const now = procIdentity(n)
    // No /proc here: identity cannot be compared, so liveness is the best test.
    if (now && (now.boot !== boot || now.start !== start)) return false
  }
  try {
    process.kill(n, 0)
    return true
  } catch (err: any) {
    return err?.code === "EPERM"
  }
}

function readVerdict(tree: string): any {
  try {
    return JSON.parse(fs.readFileSync(path.join(tree, ".serve", "harness-freshness.json"), "utf8"))
  } catch {
    return null
  }
}


function writeTime(p: string): number | null {
  try {
    return fs.statSync(p).mtimeMs
  } catch {
    return null
  }
}

/* The build this process actually loaded: `.harness.json` as it stood at
 * process start. Reading it now names the deployed build, not the running one.
 * The deploy commits that file, so git history can recover the pre-deploy
 * version; when git cannot answer (no repo, uncommitted tree), omit `active`
 * and let the badge fall back to its own setup-time read. */
function versionAt(tree: string, when: number): string | null {
  const before = new Date(when).toISOString()
  const sha = git(tree, ["log", "-1", `--before=${before}`, "--format=%H", "--", ".harness.json"])
  if (!sha.ok || !sha.out) return null
  const body = git(tree, ["show", `${sha.out}:.harness.json`])
  if (!body.ok || !body.out) return null
  try {
    const version = JSON.parse(body.out)?.version
    return typeof version === "string" && version.trim() ? version.trim() : null
  } catch {
    return null
  }
}

/* Paths under `rel` whose mtime is newer than `after` (recursive, bounded by the
 * three small startup surfaces above). Missing paths are simply not touched. */
function touchedAfter(root: string, after: number, rel = "", out: string[] = []): string[] {
  const abs = rel ? path.join(root, rel) : root
  let st: fs.Stats
  try {
    st = fs.statSync(abs)
  } catch {
    return out
  }
  if (st.isDirectory()) {
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true })
    } catch {
      return out
    }
    for (const e of entries) touchedAfter(root, after, rel ? path.join(rel, e.name) : e.name, out)
    return out
  }
  if (st.mtimeMs > after) out.push(rel)
  return out
}

type GitResult = { ok: boolean; out: string; err: string }

function git(cwd: string, args: string[], timeout = 10000): GitResult {
  try {
    const out = execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      timeout,
      stdio: ["ignore", "pipe", "pipe"],
    })
    return { ok: true, out: String(out).trim(), err: "" }
  } catch (e: any) {
    return {
      ok: false,
      out: String(e?.stdout || "").trim(),
      err: String(e?.stderr || e?.message || "").trim(),
    }
  }
}

function readVersion(p: string): string | null {
  try {
    const v = JSON.parse(fs.readFileSync(p, "utf8")).version
    return typeof v === "string" && v ? v : null
  } catch {
    return null
  }
}

function cmpVer(a: string, b: string): number {
  const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0)
  const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}

/* The registry's latest, cached for at most one session recheck window (15 min).
 * The old 24h cache could publish a day-old value while the registry had moved
 * on, so a machine without a local checkout showed no ↑ arrow (F-065). Deriving
 * the window from `RECHECK_MS` also gives tests a zero-TTL switch. `cached`
 * tells the probe-cache publisher whether the value is a fresh registry sample
 * or was reused. Best-effort: offline / no npm / a registry miss all return null
 * and the local checkout remains authoritative. */
const NPM_TTL_MS = Math.min(RECHECK_MS, 15 * 60 * 1000)

type NpmProbe = { version: string; cached: boolean }

function npmLatest(): NpmProbe | null {
  if (process.env.AGENT_HARNESS_NO_UPDATE_CHECK === "1") return null
  try {
    const root = path.join(
      process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"),
      "opencode-agent-harness"
    )
    const file = path.join(root, "npm-latest.json")
    if (NPM_TTL_MS > 0) {
      try {
        const cached = JSON.parse(fs.readFileSync(file, "utf8"))
        const at = Date.parse(cached?.checkedAt)
        if (typeof cached?.version === "string" && Number.isFinite(at) && Date.now() - at < NPM_TTL_MS) {
          return { version: cached.version, cached: true }
        }
      } catch {
        /* cold cache */
      }
    }
    const out = execFileSync(
      process.env.AGENT_HARNESS_NPM || "npm",
      ["view", "opencode-agent-harness", "version", "--json", "--fetch-timeout=5000", "--fetch-retries=0"],
      { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] }
    )
    const parsed = JSON.parse(String(out).trim())
    const version = typeof parsed === "string" && parsed.trim() ? parsed.trim() : null
    if (!version) return null
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ checkedAt: new Date().toISOString(), version }) + "\n")
    return { version, cached: false }
  } catch {
    return null
  }
}

/* A real Node interpreter to run the harness CLI. opencode is a Bun-compiled
 * standalone binary, so within a plugin `process.execPath` is the opencode
 * executable, NOT Node — spawning it with the CLI path just re-launches opencode
 * (prints its help, exits 1), which made every main-checkout refresh "fail" and
 * block the session. Mirrors `templates/scripts/qa/tool-lib.js` `nodeBin()`: an
 * OPENCODE_NODE override, then Bun's PATH resolver (skipping WSL /mnt entries so
 * a native node beats the interop Windows node.exe), then a bare "node". */
function nodeBin(): string {
  const override = process.env.OPENCODE_NODE
  if (override) return override
  const bun = (globalThis as any).Bun
  if (bun && typeof bun.which === "function") {
    const pathEnv = String(process.env.PATH || "")
    const native =
      process.platform === "linux"
        ? pathEnv
            .split(":")
            .filter((p) => p && !p.startsWith("/mnt/"))
            .join(":")
        : pathEnv
    const found = bun.which("node", native ? { PATH: native } : {}) || bun.which("node")
    if (found) return found
  }
  return "node"
}

const HarnessFreshness: Plugin = {
  id: "harness-freshness",
  async setup(ctx) {
    if (String(process.env.AGENT_HARNESS_ORCHESTRATOR_WORKER || "") === "1") {
      return () => {}
    }
    const notices = new Map<string, string>()
    const checked = new Map<string, number>()
    const roots = new Map<string, string>()
    const sessionTrees = new Map<string, string>()

    // V1 called `client.app.log`; V2 server plugins log to the console.
    const report = (message: string, level: "info" | "warn" | "error" = "info") => {
      const line = `harness-freshness: ${message}`
      if (level === "error") console.error(line)
      else if (level === "warn") console.warn(line)
      else console.log(line)
    }

    /* A per-tree notice is the durable half of the context notice: the in-memory
     * map only reaches the session that triggered the evaluation, and a turn can
     * abort after the model saw the text but before the user did (F-065). */
    const noticeFile = (tree: string) => path.join(tree, ".serve", NOTICE_FILE)
    const writeTreeNotice = (
      tree: string,
      text: string,
      status: "restart-needed" | "blocked",
      have: string | null,
      latest: string | null
    ) => {
      try {
        const dir = path.join(tree, ".serve")
        fs.mkdirSync(dir, { recursive: true })
        atomicWrite(
          noticeFile(tree),
          JSON.stringify(
            {
              schema: "harness-notice/1",
              tree,
              status,
              have,
              latest,
              text,
              at: new Date().toISOString(),
              head: git(tree, ["rev-parse", "--short", "HEAD"]).out || null,
            },
            null,
            2
          ) + "\n"
        )
      } catch {
        /* observability only */
      }
    }
    const readTreeNotice = (tree: string): any => {
      try {
        const doc = JSON.parse(fs.readFileSync(noticeFile(tree), "utf8"))
        return doc && typeof doc.text === "string" && doc.text.trim() ? doc : null
      } catch {
        return null
      }
    }
    const clearTreeNotice = (tree: string) => {
      try {
        fs.rmSync(noticeFile(tree), { force: true })
      } catch {
        /* observability only */
      }
    }
    /* Only render a persisted notice while the write it explains still holds:
     * a later deploy (`.harness.json` moved) or a resolved verdict makes the
     * message stale, so it is dropped rather than repeated forever. */
    const liveTreeNotice = (tree: string): string | null => {
      const doc = readTreeNotice(tree)
      if (!doc) return null
      /* A notice captures the failure state at write time. Once HEAD moves (the
       * operator rebased or merged), replaying it quotes a tree that no longer
       * exists — the stale-checkout postmortem's repeated "2 behind and 1 ahead"
       * after reconciliation. Invalidate on change, not on turn count. */
      const head = git(tree, ["rev-parse", "--short", "HEAD"]).out || null
      if (doc.head && head && doc.head !== head) {
        clearTreeNotice(tree)
        return null
      }
      const have = readVersion(path.join(tree, ".harness.json"))
      if (!have || (typeof doc.have === "string" && doc.have !== have)) {
        clearTreeNotice(tree)
        return null
      }
      const verdict = readVerdict(tree)
      const status = verdict?.status === "refreshed" ? "restart-needed" : verdict?.status
      if (status !== doc.status) {
        clearTreeNotice(tree)
        return null
      }
      return doc.text
    }

    const block = async (sid: string, tree: string, reason: string, advice: string) => {
      const text =
        `HARNESS FRESHNESS — do NOT begin work yet.\n\n` +
        `${reason}\n\nNext steps:\n${advice}\n\n` +
        `Relay this to the user and wait for their instructions before continuing.`
      notices.set(sid, text)
      writeTreeNotice(tree, text, "blocked", readVersion(path.join(tree, ".harness.json")), null)
      report(`blocked (${sid}): ${reason}`, "warn")
    }

    const writeStatus = (tree: string, status: Record<string, unknown>) => {
      try {
        /* One tree can be served by several opencode processes (the shared
         * background service plus per-client stdio servers). The NEWEST live
         * process owns the tree's verdict: an older process that reloaded a
         * stale build must not rewrite `restart-needed` after a newer one has
         * already evaluated the tree, or the badge lives forever (F-038). */
        const prior = readVerdict(tree)
        const priorAt = Number(prior?.startedAt)
        if (
          prior &&
          Number(prior.pid) !== PROCESS_PID &&
          Number.isFinite(priorAt) &&
          priorAt > PROCESS_START &&
          writerAlive(prior.pid, prior.pidBoot, prior.pidStart)
        ) {
          return
        }
        /* `restart-needed` belongs to the live process that wrote it. A newer
         * process (a TUI's stdio server, the startup sweep) must not erase it
         * with `current`: the old service is still serving this tree and still
         * owes the restart (F-065). Only that writer's own restart/death, a
         * later deploy, or a legacy verdict without provenance resolves it. */
        if (
          status.status === "current" &&
          prior?.status === "restart-needed" &&
          prior.pid !== undefined &&
          prior.pid !== null &&
          Number(prior.pid) !== PROCESS_PID &&
          writerAlive(prior.pid, prior.pidBoot, prior.pidStart)
        ) {
          return
        }
        const dir = path.join(tree, ".serve")
        fs.mkdirSync(dir, { recursive: true })
        // A blocked verdict names the deploy it explains and the write it saw, so
        // it survives the writer process but is dropped by a later deploy (F-045).
        const body =
          status.status === "blocked" && status.wrote === undefined
            ? { ...status, wrote: writeTime(path.join(tree, ".harness.json")) }
            : status
        atomicWrite(
          path.join(dir, "harness-freshness.json"),
          JSON.stringify(
            {
              pid: PROCESS_PID,
              startedAt: PROCESS_START,
              pidBoot: PROCESS_IDENTITY?.boot,
              pidStart: PROCESS_IDENTITY?.start,
              ...body,
            },
            null,
            2
          ) + "\n"
        )
        if (status.status === "current") clearTreeNotice(tree)
      } catch {
        /* observability only */
      }
    }

    /* Publish the project probe cache on every evaluate (current, blocked, or
     * applied). The value is read now, never from an earlier sample, so an
     * in-flight deploy cannot leave a stale `deployed` in a cache written after
     * it (F-045). A reused npm sample older than the local checkout is not
     * published: the checkout is the authoritative "latest" on this machine,
     * and a stale registry value must not look like a fresh one (F-065). */
    const publishProbe = (
      tree: string,
      latest: string | null,
      npmProbe: NpmProbe | null,
      checkout: string | null
    ) => {
      if (!latest) return
      try {
        const deployed = readVersion(path.join(tree, ".harness.json"))
        if (!deployed) return
        const npm =
          npmProbe && !(npmProbe.cached && checkout && cmpVer(npmProbe.version, checkout) < 0)
            ? npmProbe.version
            : null
        const dir = path.join(tree, ".serve")
        fs.mkdirSync(dir, { recursive: true })
        const doc = {
          schema: UPDATE_SCHEMA,
          checkedAt: new Date().toISOString(),
          deployed,
          latest,
          npm,
          local: harnessSourceVersion(tree),
          checkout,
          command: UPDATE_COMMAND,
        }
        atomicWrite(path.join(dir, "harness-update.json"), JSON.stringify(doc, null, 2) + "\n")
      } catch {
        /* observability only */
      }
    }

    /* Apply through the local harness checkout when this machine has one (the
     * development path), otherwise through the published CLI at the exact version
     * we just compared. `npx` keeps the registry path self-contained: no stale
     * project copy is trusted to install its own successor. */
    const applyCommand = (tree: string, latest: string) => {
      if (fs.existsSync(CLI)) return { bin: nodeBin(), args: [CLI, "update", "--target", tree] }
      return {
        bin: process.env.AGENT_HARNESS_NPX || (process.platform === "win32" ? "npx.cmd" : "npx"),
        args: ["--yes", `opencode-agent-harness@${latest}`, "update", "--target", tree],
      }
    }

    /* Files changed on disk do not change the plugins/config this process already
     * loaded. A session-start apply is therefore real only after a restart, and the
     * session must say so rather than pretend the new behavior is active. */
    const announce = (sid: string, have: string | null, latest: string, tree: string) => {
      const text =
        `HARNESS UPDATED — ${have ? `v${have} -> v${latest}` : `v${latest}`} in ${tree}.\n\n` +
        `The files are current, but the opencode background service is still running the previous ones.\n` +
        `Restart it with: opencode service restart\n` +
        `(restarting the TUI alone reconnects to the same service and reloads nothing).`
      notices.set(sid, text)
      writeTreeNotice(tree, text, "restart-needed", latest, latest)
    }

    /* Files on disk do not change the plugins/config this process already
     * loaded. A session-start apply is therefore real only after a restart, but
     * the task itself does not depend on the new build — so this is advice, never
     * a gate: blocking here made a resumed session refuse to start over a restart
     * that had not happened yet. */
    const adviseRestart = (sid: string, tree: string, have: string, touched: string[]) => {
      const what = touched.length
        ? ` (${touched.slice(0, 3).join(", ")}${touched.length > 3 ? ", …" : ""})`
        : ""
      const text =
        `HARNESS UPDATED ON DISK${what} — v${have} is deployed, but the opencode background service started ` +
        `before the write, so the plugins/config in effect are still the previous build.\n\n` +
        `Restart it when convenient with: opencode service restart\n` +
        `(restarting the TUI alone reconnects to the same service and reloads nothing).\n` +
        `Continue the current task now — do not stop or wait for the restart.`
      notices.set(sid, text)
      writeTreeNotice(tree, text, "restart-needed", have, have)
      report(`restart pending: ${have}${what}`)
    }

    const evaluate = async (sid: string, dir: string) => {
      // Newest harness this machine can see: a local checkout may lead the
      // registry (development), the registry may lead a machine with no checkout.
      const local = readVersion(LATEST_PKG)
      const npmProbe = npmLatest()
      const npm = npmProbe?.version || null
      const latest = [local, npm].filter((v): v is string => !!v).sort(cmpVer).pop() || null
      if (!latest) return // no authoritative source here
      const source = npm && cmpVer(npm, local || "0") > 0 ? "npm" : "local"
      const top = git(dir, ["rev-parse", "--show-toplevel"])
      if (!top.ok) return // not a git tree
      const tree = top.out
      sessionTrees.set(sid, tree)
      const cfg = path.join(tree, ".harness.json")
      if (!fs.existsSync(cfg)) return // not a harness project
      const have = readVersion(cfg)
      rememberTree(tree)
      publishProbe(tree, latest, npmProbe, local)
      if (have && cmpVer(have, latest) >= 0) {
        // Version is current, but the RUNNING process may still predate the last
        // harness write (deploy != activate, F-19/H-44). That only matters for
        // the files opencode holds in memory: a metadata-only write (e.g. a
        // `.harness.json` version bump) activates nothing, so it is current.
        const wrote = writeTime(cfg)
        if (wrote && wrote > PROCESS_START) {
          const touched = [
            ...new Set(LOADED_AT_START.flatMap((p) => touchedAfter(tree, PROCESS_START, p))),
          ]
          if (touched.length) {
            const active = versionAt(tree, PROCESS_START)
            writeStatus(tree, {
              status: "restart-needed",
              have,
              latest,
              ...(active && active !== have ? { active } : {}),
              wrote,
              touched: touched.slice(0, 8),
              at: new Date().toISOString(),
            })
            adviseRestart(sid, tree, have, touched)
            return
          }
        }
        notices.delete(sid)
        clearTreeNotice(tree)
        writeStatus(tree, { status: "current", have, latest, at: new Date().toISOString() })
        return
      }

      const wl = git(tree, ["worktree", "list", "--porcelain"])
      const first = (wl.out || "").split(/\r?\n/).find((l) => l.startsWith("worktree "))
      const mainTop = first ? first.slice("worktree ".length).trim() : tree
      const mainHave = readVersion(path.join(mainTop, ".harness.json"))
      const isWorktree = path.resolve(mainTop) !== path.resolve(tree)
      const base = { have, latest, tree, main: mainTop, kind: isWorktree ? "worktree" : "main" }

      if (isWorktree) {
        if (!mainHave || cmpVer(mainHave, latest) < 0) {
          writeStatus(tree, { ...base, status: "blocked", reason: "project main checkout stale" })
          return block(
            sid,
            tree,
            `This worktree is on harness ${have} (latest ${latest}), but the project's MAIN checkout ` +
              `(${mainTop}) is itself stale${mainHave ? ` at ${mainHave}` : ""}.`,
            `  node ${CLI} update --target ${mainTop}\n  # then run opencode service restart; the worktree can then fast-forward.`
          )
        }
        const ref = git(mainTop, ["rev-parse", "--abbrev-ref", "HEAD"]).out || "main"
        if (!git(tree, ["merge-base", "--is-ancestor", "HEAD", ref]).ok) {
          writeStatus(tree, { ...base, status: "blocked", reason: "branch has its own commits" })
          return block(
            sid,
            tree,
            `This worktree's branch (${git(tree, ["rev-parse", "--abbrev-ref", "HEAD"]).out}) has commits of ` +
              `its own, so the harness refresh needs a merge/rebase, not a fast-forward.`,
            `  git -C ${tree} merge ${ref}      # or: git -C ${tree} rebase ${ref}\n  # then run opencode service restart.`
          )
        }
        const incoming = new Set(
          git(tree, ["diff", "--name-only", `HEAD..${ref}`]).out.split(/\r?\n/).filter(Boolean)
        )
        const dirty = git(tree, ["status", "--porcelain"])
          .out.split(/\r?\n/)
          .filter(Boolean)
          .map((l) => l.slice(3).trim().replace(/^"(.*)"$/, "$1"))
        const overlap = dirty.filter((f) => incoming.has(f))
        if (overlap.length) {
          writeStatus(tree, { ...base, status: "blocked", reason: "overlapping local changes", overlap })
          return block(
            sid,
            tree,
            `Local changes overlap the files a harness refresh would touch: ${overlap.join(", ")}.`,
            `  commit or stash them, then run opencode service restart to auto-refresh.`
          )
        }
        if (DRY) {
          writeStatus(tree, { ...base, status: "stale-would-ff", ref })
          report(`[dry] would fast-forward ${tree} ${have} -> ${latest} (${ref})`)
          return
        }
        const m = git(tree, ["merge", "--ff-only", ref], 30000)
        if (m.ok) {
          notices.delete(sid)
          clearTreeNotice(tree)
          // The deploy landed on disk; this process still runs the old build.
          // Record the activation gap so the footer says "restart", not "current"
          // (F-045). No version change means nothing to activate: stay current.
          const deployedNow = readVersion(cfg) || latest
          const active = have && have !== deployedNow ? have : null
          if (active) {
            writeStatus(tree, {
              status: "restart-needed",
              have: deployedNow,
              active,
              latest: deployedNow,
              wrote: writeTime(cfg),
              ref,
              at: new Date().toISOString(),
            })
            publishProbe(tree, deployedNow, npmProbe, local)
            report(`refreshed worktree ${tree}: ${active} -> ${deployedNow} (ff ${ref}) — restart to activate`)
            adviseRestart(sid, tree, deployedNow, [])
          } else {
            writeStatus(tree, {
              ...base,
              status: "current",
              have: deployedNow,
              latest: deployedNow,
              ref,
              at: new Date().toISOString(),
            })
            report(`worktree already current: ${tree} v${deployedNow} (ff ${ref})`)
          }
        } else {
          writeStatus(tree, { ...base, status: "blocked", reason: "fast-forward failed", detail: m.err || m.out })
          await block(sid, tree, `Fast-forward refresh failed: ${(m.err || m.out || "unknown").split(/\r?\n/)[0]}`, `  git -C ${tree} merge ${ref}`)
        }
        return
      }

      // Main checkout stale relative to the authoritative local harness. Only the
      // sanctioned deploy is correct here; it fails closed on locally-modified
      // harness files, so a run is safe, but it commits+pushes — run it async and
      // block only if it actually fails.
      const inProgress =
        fs.existsSync(path.join(tree, ".git", "MERGE_HEAD")) ||
        fs.existsSync(path.join(tree, ".git", "rebase-merge")) ||
        fs.existsSync(path.join(tree, ".git", "rebase-apply"))
      if (inProgress) {
        writeStatus(tree, { ...base, status: "blocked", reason: "git operation in progress" })
        return block(sid, tree, `A git merge/rebase is already in progress in the main checkout.`, `  finish or abort it, then run opencode service restart.`)
      }
      if (DRY) {
        writeStatus(tree, { ...base, status: "stale-would-update" })
        report(`[dry] would update main checkout ${tree} ${have} -> ${latest}`)
        return
      }
      writeStatus(tree, { ...base, status: "updating", source })
      report(`updating main checkout ${tree}: ${have} -> ${latest} (${source})`)
      const cmd = applyCommand(tree, latest)
      const shown = fs.existsSync(CLI)
        ? `node ${CLI} update --target ${tree}`
        : `npx --yes opencode-agent-harness@${latest} update --target ${tree}`
      try {
        const child = spawn(cmd.bin, cmd.args, {
          cwd: tree,
          stdio: ["ignore", "pipe", "pipe"],
        })
        let out = ""
        child.stdout?.on("data", (d) => (out += d))
        child.stderr?.on("data", (d) => (out += d))
        child.on("error", (e: any) =>
          void block(sid, tree, `Deploy could not start: ${e?.message || e}`, `  ${shown}`)
        )
        child.on("close", (code) => {
          if (code === 0) {
            const deployedNow = readVersion(cfg) || latest
            const active = have && have !== deployedNow ? have : null
            if (active) {
              const touched = [
                ...new Set(LOADED_AT_START.flatMap((p) => touchedAfter(tree, PROCESS_START, p))),
              ]
              writeStatus(tree, {
                status: "restart-needed",
                have: deployedNow,
                active,
                latest: deployedNow,
                wrote: writeTime(cfg),
                touched: touched.slice(0, 8),
                source,
                at: new Date().toISOString(),
              })
              publishProbe(tree, deployedNow, npmProbe, local)
              report(`updated main checkout ${tree}: ${active} -> ${deployedNow} (${source}) — restart to activate`)
              announce(sid, active, deployedNow, tree)
            } else {
              writeStatus(tree, {
                ...base,
                status: "current",
                have: deployedNow,
                latest: deployedNow,
                source,
                at: new Date().toISOString(),
              })
              report(`main checkout already current: ${tree} v${deployedNow} (${source})`)
            }
          } else {
            // Keep the HEAD of the output: Node prints the error message on the
            // first line, then a stack. Keeping only the last 6 lines recorded
            // bare stack frames ("at main ...") and hid the actual cause — the
            // LibraryOS 0.5.1->0.5.2 update failure named two hand-edited files
            // in line 1, but the verdict only held frame lines (F-044).
            const lines = out.trim().split(/\r?\n/).filter((l) => l.trim())
            const detail =
              lines.length <= 6 ? lines.join("\n") : [...lines.slice(0, 3), "…", ...lines.slice(-2)].join("\n")
            writeStatus(tree, { ...base, status: "blocked", reason: "update failed", source, detail })
            void block(
              sid,
              tree,
              `The harness deploy failed (exit ${code}) — usually a locally-modified harness file (update fails closed):\n${detail}`,
              `  fix it upstream in templates/, or back up and re-run:\n  ${shown} --accept-harness`
            )
          }
        })
      } catch (e: any) {
        await block(sid, tree, `Deploy threw: ${e?.message || e}`, `  ${shown}`)
      }
    }

    /* A per-location plugin instance serves exactly one project. The startup
     * sweep below deliberately never applies (it would commit from trees the
     * user did not open), so the instance's OWN checkout is applied here. This
     * is the missing trigger behind the 2026-12-09 LibraryOS report: restarting
     * the service + TUI only re-ran the sweep, which re-painted ⚠update pending
     * while no session activity ever reached the apply path. Every safety gate
     * still lives in evaluate (diverged branch, dirty overlap, in-progress git
     * operation, hand edits fail closed), so a behind tree is applied through
     * the same sanctioned CLI as a session-triggered run. */
    const startupApply = async () => {
      const root = (ctx as any)?.location?.directory
      if (typeof root !== "string" || !root) return
      const top = git(root, ["rev-parse", "--show-toplevel"])
      if (!top.ok || !top.out) return
      const tree = top.out
      if (!fs.existsSync(path.join(tree, ".harness.json"))) return
      const local = readVersion(LATEST_PKG)
      const npmProbe = npmLatest()
      const latest = [local, npmProbe?.version].filter((v): v is string => !!v).sort(cmpVer).pop() || null
      if (!latest) return
      const have = readVersion(path.join(tree, ".harness.json"))
      if (!have || cmpVer(have, latest) >= 0) return
      await evaluate("startup", tree)
    }
    void startupApply().catch(() => {})

    /* Startup sweep (F-045): a restored/idle TUI produces no session event, so a
     * project's probe cache could stay stale forever and its (old) badge stayed
     * silent. On setup, refresh the KNOWN project trees (bounded registry,
     * most-recent-first, max 20): the probe cache always, and the verdict when
     * the tree's state is unambiguous. Refresh only — applying stays
     * session-triggered, so opening opencode never commits or pushes. */
    const sweepKnownTrees = async () => {
      const trees = readRegistry()
      if (!trees.length) return
      const local = readVersion(LATEST_PKG)
      const npmProbe = npmLatest()
      const npm = npmProbe?.version || null
      const latest = [local, npm].filter((v): v is string => !!v).sort(cmpVer).pop() || null
      if (!latest) return
      for (const known of trees) {
        try {
          const top = git(known, ["rev-parse", "--show-toplevel"])
          const tree = top.ok && top.out ? top.out : known
          const cfg = path.join(tree, ".harness.json")
          const have = readVersion(cfg)
          if (!have) continue
          publishProbe(tree, latest, npmProbe, local)
          const prior = readVerdict(tree)
          if (cmpVer(have, latest) >= 0) {
            /* The running process may predate the deploy that wrote this version
             * (a manual CLI deploy while a service is live is the common case).
             * This sweep used to paint `current` over that gap, hiding the
             * restart the service still owes: 2026-12-09, pid 3127403 started
             * 21:54Z, the 0.9.15 deploy wrote 21:59Z, the 05:52Z sweep said
             * current. Reuse the same activation test as evaluate(). */
            const wrote = writeTime(cfg)
            let touched: string[] = []
            if (wrote && wrote > PROCESS_START) {
              touched = [
                ...new Set(LOADED_AT_START.flatMap((p) => touchedAfter(tree, PROCESS_START, p))),
              ]
            }
            if (touched.length) {
              const active = versionAt(tree, PROCESS_START)
              writeStatus(tree, {
                status: "restart-needed",
                have,
                latest,
                ...(active && active !== have ? { active } : {}),
                wrote,
                touched: touched.slice(0, 8),
                at: new Date().toISOString(),
              })
            } else {
              writeStatus(tree, { status: "current", have, latest, at: new Date().toISOString() })
            }
          } else if (prior?.status !== "blocked" || prior?.have !== have) {
            // Keep a meaningful blocked verdict (it names the cause); replace a
            // stale one or a verdict that predates a later deploy.
            writeStatus(tree, {
              status: "blocked",
              reason: "update available",
              have,
              latest,
              at: new Date().toISOString(),
            })
          }
        } catch {
          /* one unreadable tree never stops the sweep */
        }
      }
    }
    void sweepKnownTrees().catch(() => {})

    /* A session that predates this process (it survived an opencode service
     * restart) never re-fires `session.created`. Re-evaluate on activity at most
     * once per window so a `restart-needed` verdict written by the previous
     * process is replaced instead of outliving the restart that resolved it,
     * and a harness release published mid-session is applied on the next
     * request. An unknown root is skipped: the event envelope carries the
     * session's own location, so its traffic supplies it without guessing the
     * server cwd. */
    const childSessions = new Set<string>()
    const consider = async (sid: string, dir: string | null | undefined) => {
      if (!sid || childSessions.has(sid)) return
      const last = checked.get(sid)
      if (last !== undefined && Date.now() - last < RECHECK_MS) return
      const root = dir || roots.get(sid)
      if (!root) return
      checked.set(sid, Date.now())
      await evaluate(sid, root)
    }

    // V1 used an `event` hook; V2 plugins subscribe to the event stream in setup.
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          try {
            // V2 envelope: the payload is `event.data` (V1's `properties` field does
            // not exist). A child session carries `data.parentID`. The project
            // directory moved to the TOP-LEVEL `event.location` in opencode 2.4:
            // `data.location` is empty for `session.created`, so falling back to
            // `ctx.location` (the server cwd, e.g. $HOME) silently skipped every
            // project. Resolve the event's own location first.
            const d: any = (event as any)?.data || {}
            const eventDir = (event as any)?.location?.directory
            const sid = typeof d.sessionID === "string" ? d.sessionID : ""
            const dir =
              typeof eventDir === "string" && eventDir
                ? eventDir
                : typeof d.location?.directory === "string" && d.location.directory
                  ? d.location.directory
                  : null
            if (sid && dir && !roots.has(sid)) roots.set(sid, dir)
            if (event?.type === "session.deleted") {
              if (sid) {
                notices.delete(sid)
                checked.delete(sid)
                roots.delete(sid)
                sessionTrees.delete(sid)
                childSessions.delete(sid)
              }
              continue
            }
            /* A cleared/compacted session starts a fresh context: re-check at that
             * boundary instead of trusting the session.created verdict from before
             * the context was replaced. */
            if (event?.type === "session.compaction.ended") {
              if (!sid) continue
              checked.delete(sid)
              await consider(sid, dir)
              continue
            }
            if (!sid) continue
            if (event?.type === "session.created" && d.parentID) {
              childSessions.add(sid) // child/subagent session
              continue
            }
            /* Any session-scoped event is activity: created, message, tool, idle.
             * `consider` makes this a once-per-session check in this process, so a
             * restored session has its verdict re-evaluated on the first event it
             * produces after a restart. */
            const startDir =
              event?.type === "session.created" ? dir || ctx.location.directory : dir
            await consider(sid, startDir)
          } catch (err: any) {
            report(`check failed: ${err?.message || err}`, "warn")
          }
        }
      } catch (err: any) {
        if (!controller.signal.aborted) report(`event stream failed: ${err?.message || err}`, "warn")
      }
    })()

    // V1 used `experimental.chat.messages.transform`; V2 surfaces the session
    // context hook, which carries the session id directly.
    await ctx.session.hook("context", async (event: any) => {
      try {
        const sid = event?.sessionID
        if (typeof sid !== "string" || !sid) return
        /* Give a just-started evaluation a bounded head start so a notice this
         * turn produced can ride THIS request. An apply that outlives the bound
         * is persisted per tree and delivered on the next turn — never lost to
         * the async close or an aborted reply (F-065). */
        await Promise.race([
          consider(sid, roots.get(sid)).catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, NOTICE_WAIT_MS)),
        ])
        const tree = sessionTrees.get(sid)
        const text = notices.get(sid) || (tree ? liveTreeNotice(tree) : null)
        if (!text) return
        const messages = event?.messages
        if (!Array.isArray(messages)) return
        const last = messages[messages.length - 1]
        const lastText =
          typeof last?.content === "string"
            ? last.content
            : Array.isArray(last?.content)
              ? last.content.map((p: any) => (p && typeof p.text === "string" ? p.text : "")).join("")
              : ""
        if (last?.role === "user" && lastText === text) return // already injected
        messages.push({ role: "user", content: [{ type: "text", text }] })
      } catch {
        /* never break a request */
      }
    })

    return () => controller.abort()
  },
}

export default HarnessFreshness
