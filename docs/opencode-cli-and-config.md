# OpenCode 2.3+ CLI and config additions

OpenCode 2.3 added first-class plugin management and usage statistics, plus two
config keys the harness does not populate by default. This page records what they
do, how they relate to the harness, and when to use them. The version evidence is
in [`opencode-v2.3-compat-scan.md`](opencode-v2.3-compat-scan.md); the harness
requires OpenCode V2 (`>= 2.0.29`), and these commands need **2.3 or newer**
(`opencode --version`).

## `opencode plugin` — manage plugins outside the harness tree

The harness's own plugins are discovered from `.opencode/plugins/` and are not
registered through this command. Use `opencode plugin` for **third-party
packages** that are installed into the global OpenCode configuration.

```sh
opencode plugin list                 # installed plugins
opencode plugin check                # available updates for package plugins
opencode plugin update               # update package plugins
opencode plugin add <package>        # install + add to the global config
opencode plugin remove <package>     # remove from the global config
```

`add` and `remove` write the **global** configuration, not the project's
`opencode.json`; the harness's `init`/`update` never runs them. A harness-managed
project therefore keeps plugin changes explicit and reviewable, while an operator
can still install an external plugin once for every project on the machine.

The corresponding config key is top-level `plugins`:

```jsonc
{
  "plugins": [
    "some-package-plugin",
    { "package": "@scope/another-plugin", "options": { "flag": true } }
  ]
}
```

- Entries are either a package name or `{ package, options }`.
- The key is **optional** and unrelated to `.opencode/plugins/`: local plugin
  files are auto-discovered, package plugins are listed here.
- `init`/`update` preserve the project's `plugins` array (merge, not clobber), so
  project-owned plugin entries survive a harness upgrade.

## `opencode stats` — usage telemetry from the CLI

`opencode stats` reads the same OpenCode store and prints shareable usage
statistics. It is useful for a quick operator view and, with `--json`, as an
**independent oracle** for the harness's direct-DB readers
(`npm run report:cost`, `npm run report:recon`, `node scripts/agent-report.js`).

```sh
opencode stats                         # summary
opencode stats --days 14               # a rolling window
opencode stats --year 2026 --all       # calendar year / lifetime
opencode stats --project .             # current project only
opencode stats --models --tools        # model usage + per-tool reliability
opencode stats --cost                  # cost and token details
opencode stats --full                  # every detailed section
opencode stats --json                  # machine-readable output
```

- `--limit <n>` bounds the rows in detailed sections.
- `--json` is the form to use in a script or a parity check; it carries the
  per-tool reliability and cost/token figures that the harness also reads from
  `session_v2` + `session_message`.
- The CLI and the harness may disagree when the store shape changes. Treat a
  disagreement as a **store-drift signal**, not as one side being "wrong": the
  harness reader is authoritative for harness reports, and the CLI is the
  cross-check.
- `opencode stats` covers OpenCode sessions only. Antigravity CLI (`agy`)
  sessions are reported by `npm run report:cost -- --runtime agy`; see
  [`unified-runtime-roadmap.md`](unified-runtime-roadmap.md).
- The harness ships an opt-in parity check: `npm run report:verify` (or
  `node scripts/qa/provider-stats.js --verify-oracle --runtime opencode
  --since=14d`) compares its direct-store totals with
  `opencode stats --json --full` and exits non-zero on drift.

## MCP server `protocol`

An MCP server entry gained an optional `protocol` field:

```jsonc
{
  "mcp": {
    "servers": {
      "pg": {
        "type": "local",
        "command": ["npx", "-y", "prisma", "mcp"],
        "protocol": "auto"
      }
    }
  }
}
```

Values are `"legacy"`, `"auto"`, and `"2026-07-28"`. Leave it unset unless a
server needs a specific MCP protocol version; `"auto"` lets OpenCode negotiate.
The harness's MCP merge is by server name and preserves a project's `protocol`
value, while the managed policy still gates `mcp.use` (see
[`mcp-integrations.md`](mcp-integrations.md)).

## Related

- [`opencode-v2.3-compat-scan.md`](opencode-v2.3-compat-scan.md) — the 2.3.2
  compatibility audit and evidence.
- [`mcp-integrations.md`](mcp-integrations.md) — per-agent, dev-only MCP setup.
- [`gates.md`](gates.md) — the harness gates that guard docs and config.
