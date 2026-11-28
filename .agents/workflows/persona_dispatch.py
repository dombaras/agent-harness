"""Enforced single-persona dispatch workflow for Antigravity CLI (`agy`).

Runs `scripts/qa/agy-persona-lib.js prepare` before spawning an agent, binds a
temporary persona grant enforced by `agy-guard.js`, enforces the strict JSON
`finish` schema `{result, files_changed, evidence, deferred_risks}`, records
the dispatch in `## Dispatch log`, and always cleans up the grant in `finally`.
"""
import json
import os
import subprocess

REQUIRED_FINISH_KEYS = ("result", "files_changed", "evidence", "deferred_risks")


def _resolve_root(cfg):
    raw = cfg.get("worktree") or cfg.get("root")
    if raw:
        return os.path.abspath(str(raw))
    if WORKSPACES:
        return os.path.abspath(str(WORKSPACES[0]))
    return os.getcwd()


def _run_lib(root, argv, stdin_text=None):
    script = os.path.join(root, "scripts", "qa", "agy-persona-lib.js")
    proc = subprocess.run(
        ["node", script, *argv],
        cwd=root,
        input=stdin_text,
        text=True,
        capture_output=True,
    )
    return proc


def _validate_finish(res, persona):
    if not isinstance(res, dict):
        raise RuntimeError(f"persona {persona} returned non-object finish payload: {type(res).__name__}")
    missing = [k for k in REQUIRED_FINISH_KEYS if k not in res]
    if missing:
        raise RuntimeError(f"persona {persona} finish payload missing keys: {', '.join(missing)}")
    return res


cfg = dict(args or {})
persona = str(cfg.get("persona") or "").strip()
objective = str(cfg.get("objective") or "").strip()
if not persona or not objective:
    raise RuntimeError("persona_dispatch.py requires `persona` and `objective` in Args")

root = _resolve_root(cfg)
feature = str(cfg.get("feature") or "").strip()
files = [str(f).strip() for f in (cfg.get("files") or []) if str(f).strip()]
workspace = str(cfg.get("workspace") or "inherit")
handoff = str(cfg.get("handoff") or "").strip()
record_log = cfg.get("record_log", bool(feature or handoff))

prepare_argv = [
    "prepare",
    "--root", root,
    "--persona", persona,
    "--objective", objective,
    "--parent", str(CONVERSATION_ID),
]
if feature:
    prepare_argv.extend(["--feature", feature])
if files:
    prepare_argv.extend(["--files", ",".join(files)])
if cfg.get("model"):
    prepare_argv.extend(["--model", str(cfg["model"])])
if cfg.get("done"):
    prepare_argv.extend(["--done", str(cfg["done"])])
if cfg.get("contracts"):
    prepare_argv.extend(["--contracts", json.dumps(cfg["contracts"])])
if cfg.get("out_of_scope"):
    prepare_argv.extend(["--out-of-scope", json.dumps(cfg["out_of_scope"])])

prep = _run_lib(root, prepare_argv)
try:
    data = json.loads(prep.stdout or "{}")
except Exception as exc:
    raise RuntimeError(f"agy-persona-lib prepare failed ({prep.returncode}): {prep.stderr or prep.stdout}") from exc

if prep.returncode != 0 or not data.get("ok"):
    errs = "; ".join(e.get("message", str(e)) for e in data.get("errors", []))
    raise RuntimeError(f"persona preflight rejected {persona}: {errs or prep.stderr}")

grant_id = data["grantId"]
model = str(cfg.get("model") or data.get("model") or "inherit")
role = f"{persona} ({feature})" if feature else persona

phase(f"Dispatch {persona}")
log(f"dispatching {persona} [model={model}, grant={grant_id}, tree={root}]")

status = "completed"
try:
    raw_result = await agent(
        prompt=data["prompt"],
        schema=data["schema"],
        role=role,
        type_name="self",
        workspace=workspace,
        model=model,
    )
    result = _validate_finish(raw_result, persona)
except Exception:
    status = "failed"
    raise
finally:
    _run_lib(root, ["cleanup", "--root", root, "--grant", grant_id])
    if record_log and (feature or handoff):
        rec_argv = [
            "record-dispatch",
            "--root", root,
            "--persona", persona,
            "--model", model,
            "--status", status,
        ]
        if feature:
            rec_argv.extend(["--feature", feature])
        if handoff:
            rec_argv.extend(["--handoff", handoff])
        _run_lib(root, rec_argv)

log(f"completed {persona} [files={len(result['files_changed'])}]")
output = {
    "persona": persona,
    "model": model,
    "grantId": grant_id,
    "promptHash": data.get("promptHash"),
    **result,
}
print(json.dumps(output, indent=2))
