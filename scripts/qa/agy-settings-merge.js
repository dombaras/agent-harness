#!/usr/bin/env node
"use strict";
/*
 * agy-settings-merge — pure, zero-dependency merger & auditor for Antigravity
 * CLI's global settings (`~/.gemini/antigravity-cli/settings.json`).
 *
 * Non-destructive by design:
 *   - Never clobbers `trustedWorkspaces`, `permissions.ask`, or custom user
 *     allow/deny rules.
 *   - Sets `"model": "Orchestrator (Neon)"` ONLY when `"model"` is
 *     currently unset/empty (or matches a retired managed slug in
 *     `LEGACY_MANAGED_MODELS`), unless an explicit `opts.model` override is passed.
 *   - Unions managed harness CLI allows and credential/system denies mirroring
 *     `templates/opencode.json` so both CLIs enforce the same safety floor.
 */
const os = require("os");
const path = require("path");

const DEFAULT_AGY_MODEL = "Orchestrator (Neon)";

const AGY_MODEL_ALIASES = Object.freeze({
  default: "Orchestrator (Neon)",
  orchestrator: "Orchestrator (Neon)",
  fast: "gemini-4-hydrogen-high",
  coder: "gemini-4-hydrogen-high",
  neon: "gemini-4-neon-high",
  architect: "Orchestrator (Carbon)",
  pro: "Orchestrator (Carbon)",
  carbon: "gemini-4-carbon-high",
  xhigh: "gemini-4-neon-xhigh",
  flash: "gemini-4-hydrogen-medium",
  sonnet: "claude-sonnet-5-5-high",
  opus: "claude-opus-5-5-high",
});

/* Legacy managed slugs written by 0.7.0-0.7.2 that agy 1.5.14+ treats as
 * unavailable aliases (silently falling back to single-agent Neon High) or
 * retired models (gemini-3.8-flash EOL 2026-11-30). Re-running install-global
 * self-heals only these exact strings while preserving any custom user choice. */
const LEGACY_MANAGED_MODELS = Object.freeze({
  "gemini-pro-orchestrator-neon": "Orchestrator (Neon)",
  "gemini-pro-orchestrator": "Orchestrator (Carbon)",
  "gemini-3.8-flash-high": "gemini-4-hydrogen-medium",
});

const MANAGED_ALLOW = Object.freeze([
  "command(node scripts/orient.js)",
  "command(node scripts/backlog.js)",
  "command(node scripts/checkpoint.js)",
  "command(node scripts/serve.js)",
  "command(node scripts/wait-for.js)",
  "command(node scripts/finalize.js)",
  "command(node scripts/ship.js)",
  "command(node scripts/qa/run-gates.js)",
  "command(node scripts/qa/where.js)",
  "command(node scripts/qa/diff.js)",
  "command(node scripts/qa/outline.js)",
  "command(node scripts/qa/dispatch-tier.js)",
  "command(node scripts/qa/feature-scaffold.js)",
  "command(regex:npm run (test:|gates|orient|where|diff|backlog|checkpoint|serve|wait|finalize|ship|lint|report))",
  "command(regex:git (status|diff|log|rev-parse|branch|worktree list))",
]);

/* Directory paths only: `agy` 1.5.x rejects globs at sandbox init
 * (`sandbox configuration error: deny ~/.ssh/*: globs not supported`) while a
 * plain directory rule already matches recursively. Keep this list glob-free. */
const MANAGED_DENY = Object.freeze([
  "command(sudo)",
  "command(regex:rm -rf (/|~))",
  "read_file(~/.ssh)",
  "read_file(~/.aws)",
  "read_file(~/.gnupg)",
  "read_file(~/.config/gh)",
  "read_file(~/.docker)",
  "read_file(~/.kube)",
  "read_file(~/.netrc)",
  "read_file(~/.git-credentials)",
  "read_file(~/.config/opencode/auth.json)",
  "read_file(~/.local/share/opencode/auth.json)",
  "read_file(~/.gemini/antigravity-cli/antigravity-oauth-token)",
  "write_file(/etc)",
  "write_file(/proc)",
  "write_file(~/.config/opencode)",
  "write_file(~/.local/share/opencode)",
  "write_file(~/.config/agent-harness)",
]);

/* Exact strings written by 0.7.0/0.7.1. A re-run of `install-global` removes
 * only these managed entries, so an existing settings.json self-heals without
 * touching a user's own rules. */
const LEGACY_MANAGED_DENY = Object.freeze([
  "read_file(~/.ssh/*)",
  "read_file(~/.aws/*)",
  "read_file(~/.gnupg/*)",
  "read_file(~/.config/gh/*)",
  "read_file(~/.docker/*)",
  "read_file(~/.kube/*)",
  "write_file(/etc/*)",
  "write_file(/proc/*)",
  "write_file(~/.config/opencode/*)",
  "write_file(~/.local/share/opencode/*)",
  "write_file(~/.config/agent-harness/*)",
]);
const LEGACY_MANAGED_DENY_SET = new Set(LEGACY_MANAGED_DENY);

function defaultSettingsPath() {
  if (process.env.HARNESS_AGY_SETTINGS) {
    return path.resolve(process.env.HARNESS_AGY_SETTINGS);
  }
  return path.join(os.homedir(), ".gemini", "antigravity-cli", "settings.json");
}

function resolveAgyModel(input) {
  const raw = String(input == null ? "" : input).trim();
  if (!raw) return DEFAULT_AGY_MODEL;
  const key = raw.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(AGY_MODEL_ALIASES, key)) {
    return AGY_MODEL_ALIASES[key];
  }
  return raw;
}

function cloneObject(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  return JSON.parse(JSON.stringify(obj));
}

function defaultStatusLineConfig(command) {
  return {
    type: "command",
    command: String(command),
    padding: 0,
    enabled: true,
    stack_with_default: true,
  };
}

function isHarnessStatusLineCommand(cmd) {
  return (
    typeof cmd === "string" &&
    /(?:^|[\s"'\\/])agy-global[\\/]statusline\.js(?:$|[\s"'])/.test(cmd)
  );
}

function shellQuoteArg(str) {
  const s = String(str);
  if (/^[A-Za-z0-9_./:@+-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

function shellUnquoteArg(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/'\\''/g, "'");
  }
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return s;
}

function extractWrappedStatusLine(cmd) {
  if (!isHarnessStatusLineCommand(cmd)) return null;
  const m = cmd.trim().match(/statusline\.js["']?\s+--wrap(?:\s+|=)([\s\S]+)$/);
  if (!m) return null;
  return shellUnquoteArg(m[1]) || null;
}

function buildWrappedStatusLineCommand(baseCommand, wrappedCommand) {
  const base = String(baseCommand || "").trim();
  const inner = String(wrappedCommand || "").trim();
  if (!inner || isHarnessStatusLineCommand(inner)) return base;
  return `${base} --wrap ${shellQuoteArg(inner)}`;
}

function mergeAgySettings(existing, opts = {}) {
  const base = cloneObject(existing);
  const merged = cloneObject(base);
  const previousModel =
    typeof base.model === "string" && base.model.trim() ? base.model.trim() : null;

  let modelChanged = false;
  let migratedModel = null;
  if (opts && typeof opts.model === "string" && opts.model.trim()) {
    const resolved = resolveAgyModel(opts.model);
    if (merged.model !== resolved) {
      merged.model = resolved;
      modelChanged = true;
    }
  } else if (!previousModel) {
    merged.model = DEFAULT_AGY_MODEL;
    modelChanged = true;
  } else if (Object.prototype.hasOwnProperty.call(LEGACY_MANAGED_MODELS, previousModel)) {
    const replacement = LEGACY_MANAGED_MODELS[previousModel];
    merged.model = replacement;
    modelChanged = true;
    migratedModel = { from: previousModel, to: replacement };
  }

  let statusLineChanged = false;
  let wrappedStatusLine = null;
  if (
    opts &&
    typeof opts.statusLineCommand === "string" &&
    opts.statusLineCommand.trim() &&
    !opts.noStatusLine
  ) {
    const baseCmd = opts.statusLineCommand.trim();
    const existingObj =
      base.statusLine && typeof base.statusLine === "object" && !Array.isArray(base.statusLine)
        ? base.statusLine
        : null;
    const existingCmd =
      existingObj && typeof existingObj.command === "string" ? existingObj.command.trim() : "";
    const explicitlyDisabled = Boolean(existingObj && existingObj.enabled === false);

    let desired = null;
    if (opts.forceStatusLine) {
      desired = defaultStatusLineConfig(baseCmd);
    } else if (!explicitlyDisabled) {
      if (!existingCmd) {
        desired = defaultStatusLineConfig(baseCmd);
      } else if (isHarnessStatusLineCommand(existingCmd)) {
        const inner = extractWrappedStatusLine(existingCmd);
        if (inner) {
          wrappedStatusLine = inner;
          desired = {
            ...existingObj,
            type: existingObj.type || "command",
            command: buildWrappedStatusLineCommand(baseCmd, inner),
            enabled: true,
            stack_with_default:
              existingObj.stack_with_default !== undefined ? existingObj.stack_with_default : true,
          };
        } else {
          desired = defaultStatusLineConfig(baseCmd);
        }
      } else {
        wrappedStatusLine = existingCmd;
        desired = {
          ...existingObj,
          type: existingObj.type || "command",
          command: buildWrappedStatusLineCommand(baseCmd, existingCmd),
          enabled: true,
          stack_with_default:
            existingObj.stack_with_default !== undefined ? existingObj.stack_with_default : true,
        };
      }
    }

    if (desired && JSON.stringify(merged.statusLine || null) !== JSON.stringify(desired)) {
      merged.statusLine = desired;
      statusLineChanged = true;
    }
  }

  const perms =
    merged.permissions && typeof merged.permissions === "object" && !Array.isArray(merged.permissions)
      ? merged.permissions
      : {};
  const allow = Array.isArray(perms.allow) ? perms.allow.slice() : [];
  const rawDeny = Array.isArray(perms.deny) ? perms.deny.slice() : [];
  const migratedDeny = rawDeny.filter((rule) => LEGACY_MANAGED_DENY_SET.has(rule));
  const deny = rawDeny.filter((rule) => !LEGACY_MANAGED_DENY_SET.has(rule));

  const allowSet = new Set(allow);
  const addedAllow = [];
  for (const rule of MANAGED_ALLOW) {
    if (!allowSet.has(rule)) {
      allow.push(rule);
      allowSet.add(rule);
      addedAllow.push(rule);
    }
  }

  const denySet = new Set(deny);
  const addedDeny = [];
  for (const rule of MANAGED_DENY) {
    if (!denySet.has(rule)) {
      deny.push(rule);
      denySet.add(rule);
      addedDeny.push(rule);
    }
  }

  merged.permissions = {
    ...perms,
    allow,
    deny,
  };

  const changed =
    modelChanged ||
    statusLineChanged ||
    addedAllow.length > 0 ||
    addedDeny.length > 0 ||
    migratedDeny.length > 0 ||
    !base.permissions;
  return {
    merged,
    changed,
    addedAllow,
    addedDeny,
    migratedDeny,
    migratedModel,
    modelChanged,
    statusLineChanged,
    wrappedStatusLine,
    model: merged.model,
    previousModel,
    statusLine: merged.statusLine || null,
  };
}

function auditAgySettings(existing) {
  const doc = existing && typeof existing === "object" && !Array.isArray(existing) ? existing : {};
  const perms =
    doc.permissions && typeof doc.permissions === "object" && !Array.isArray(doc.permissions)
      ? doc.permissions
      : {};
  const allowSet = new Set(Array.isArray(perms.allow) ? perms.allow : []);
  const denyRules = Array.isArray(perms.deny) ? perms.deny : [];
  const denySet = new Set(denyRules);
  const legacyDeny = denyRules.filter((r) => LEGACY_MANAGED_DENY_SET.has(r));

  const missingAllow = MANAGED_ALLOW.filter((r) => !allowSet.has(r));
  const missingDeny = MANAGED_DENY.filter((r) => !denySet.has(r));
  const model = typeof doc.model === "string" && doc.model.trim() ? doc.model.trim() : null;
  const legacyModel =
    model && Object.prototype.hasOwnProperty.call(LEGACY_MANAGED_MODELS, model)
      ? { from: model, to: LEGACY_MANAGED_MODELS[model] }
      : null;
  const statusLine =
    doc.statusLine && typeof doc.statusLine === "object" && typeof doc.statusLine.command === "string"
      ? doc.statusLine.command.trim() || null
      : null;
  const statusLineEnabled = Boolean(statusLine) && doc.statusLine.enabled !== false;
  const harnessBadge = statusLineEnabled && isHarnessStatusLineCommand(statusLine);
  const wrappedStatusLine = harnessBadge ? extractWrappedStatusLine(statusLine) : null;
  const customStatusLineUnwrapped = statusLineEnabled && !harnessBadge;
  const ok = missingDeny.length === 0 && legacyDeny.length === 0 && Boolean(model) && !legacyModel;

  return {
    ok,
    fullyManaged: ok && missingAllow.length === 0,
    model,
    legacyModel,
    statusLine,
    statusLineEnabled,
    harnessBadge,
    wrappedStatusLine,
    customStatusLineUnwrapped,
    missingDeny,
    missingAllow,
    legacyDeny,
  };
}

module.exports = {
  DEFAULT_AGY_MODEL,
  AGY_MODEL_ALIASES,
  LEGACY_MANAGED_MODELS,
  MANAGED_ALLOW,
  MANAGED_DENY,
  LEGACY_MANAGED_DENY,
  resolveAgyModel,
  defaultStatusLineConfig,
  isHarnessStatusLineCommand,
  shellQuoteArg,
  extractWrappedStatusLine,
  buildWrappedStatusLineCommand,
  mergeAgySettings,
  auditAgySettings,
  defaultSettingsPath,
};
