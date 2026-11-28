"""Enforced multi-stage persona DAG workflow for Antigravity CLI (`agy`).

Supports serial and parallel stages with:
  - `dispatch-persona.js` preflight before spawning any agent;
  - parallel disjointness checks (`check-disjoint`) so overlapping writers fail closed;
  - `capacity-lib.js` concurrency throttling (`concurrency`);
  - strict JSON `finish` schema `{result, files_changed, evidence, deferred_risks}`;
  - automatic `## Dispatch log` recording and guaranteed grant/lease cleanup.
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
    return subprocess.run(
        ["node", script, *argv],
        cwd=root,
        input=stdin_text,
        text=True,
        capture_output=True,
    )


def _validate_finish(res, persona):
    if not isinstance(res, dict):
        raise RuntimeError(f"persona {persona} returned non-object finish payload: {type(res).__name__}")
    missing = [k for k in REQUIRED_FINISH_KEYS if k not in res]
    if missing:
        raise RuntimeError(f"persona {persona} finish payload missing keys: {', '.join(missing)}")
    return res


def _normalize_stage(raw, idx):
    if "dispatches" in raw:
        return {
            "name": str(raw.get("name") or f"Stage {idx + 1}"),
            "mode": str(raw.get("mode") or "serial").lower(),
            "dispatches": list(raw.get("dispatches") or []),
        }
    return {
        "name": str(raw.get("name") or f"Stage {idx + 1}: {raw.get('persona', 'persona')}"),
        "mode": "serial",
        "dispatches": [raw],
    }


def _compact_summary(results):
    return [
        {
            "persona": r["persona"],
            "result": r["result"],
            "files_changed": r["files_changed"],
        }
        for r in results
    ]


def _prepare_dispatch(root, feature, item, prev_summary):
    persona = str(item.get("persona") or "").strip()
    objective = str(item.get("objective") or "").strip()
    files = [str(f).strip() for f in (item.get("files") or []) if str(f).strip()]

    argv = [
        "prepare",
        "--root", root,
        "--persona", persona,
        "--objective", objective,
        "--parent", str(CONVERSATION_ID),
    ]
    if feature:
        argv.extend(["--feature", feature])
    if files:
        argv.extend(["--files", ",".join(files)])
    if item.get("model"):
        argv.extend(["--model", str(item["model"])])
    if item.get("done"):
        argv.extend(["--done", str(item["done"])])
    if item.get("contracts"):
        argv.extend(["--contracts", json.dumps(item["contracts"])])
    if item.get("out_of_scope"):
        argv.extend(["--out-of-scope", json.dumps(item["out_of_scope"])])

    prep = _run_lib(root, argv)
    try:
        data = json.loads(prep.stdout or "{}")
    except Exception as exc:
        raise RuntimeError(f"prepare failed for {persona}: {prep.stderr or prep.stdout}") from exc
    if prep.returncode != 0 or not data.get("ok"):
        errs = "; ".join(e.get("message", str(e)) for e in data.get("errors", []))
        raise RuntimeError(f"persona preflight rejected {persona}: {errs or prep.stderr}")

    prompt = data["prompt"]
    if "{prev_results}" in prompt:
        prompt = prompt.replace("{prev_results}", json.dumps(prev_summary))

    return {
        "persona": persona,
        "model": str(item.get("model") or data.get("model") or "inherit"),
        "workspace": str(item.get("workspace") or "inherit"),
        "role": f"{persona} ({feature})" if feature else persona,
        "grantId": data["grantId"],
        "promptHash": data.get("promptHash"),
        "prompt": prompt,
        "schema": data["schema"],
    }


def _record_dispatch(root, feature, handoff, persona, model, status):
    argv = [
        "record-dispatch",
        "--root", root,
        "--persona", persona,
        "--model", model,
        "--status", status,
    ]
    if feature:
        argv.extend(["--feature", feature])
    if handoff:
        argv.extend(["--handoff", handoff])
    _run_lib(root, argv)


async def _run_prepared(p):
    raw = await agent(
        prompt=p["prompt"],
        schema=p["schema"],
        role=p["role"],
        type_name="self",
        workspace=p["workspace"],
        model=p["model"],
    )
    validated = _validate_finish(raw, p["persona"])
    return {
        "persona": p["persona"],
        "model": p["model"],
        "grantId": p["grantId"],
        "promptHash": p["promptHash"],
        **validated,
    }


cfg = dict(args or {})
raw_stages = list(cfg.get("stages") or [])
if not raw_stages:
    raise RuntimeError("feature_pipeline.py requires non-empty `stages` in Args")

root = _resolve_root(cfg)
feature = str(cfg.get("feature") or "").strip()
handoff = str(cfg.get("handoff") or "").strip()
record_log = cfg.get("record_log", bool(feature or handoff))
max_parallel_arg = max(1, int(cfg.get("max_parallel") or 3))

stages = [_normalize_stage(s, i) for i, s in enumerate(raw_stages)]
all_results = []
stage_summaries = []

for st in stages:
    phase(st["name"])
    dispatches = st["dispatches"]
    if not dispatches:
        continue

    if st["mode"] == "parallel" and len(dispatches) > 1:
        dj = _run_lib(root, ["check-disjoint", "--root", root], stdin_text=json.dumps(dispatches))
        try:
            dj_data = json.loads(dj.stdout or "{}")
        except Exception:
            dj_data = {}
        if dj.returncode != 0 or not dj_data.get("ok"):
            conflicts = dj_data.get("conflicts") or []
            desc = "; ".join(f"{c['a']} vs {c['b']} ({c['globA']} ~ {c['globB']})" for c in conflicts)
            raise RuntimeError(f"parallel stage '{st['name']}' has overlapping write scopes: {desc or dj.stderr}")

        cap_proc = _run_lib(root, ["concurrency", "--root", root, "--requested", str(len(dispatches))])
        cap = json.loads(cap_proc.stdout or '{"maxParallel": 1}')
        chunk_size = max(1, min(len(dispatches), max_parallel_arg, int(cap.get("maxParallel") or 1)))
        if chunk_size < len(dispatches):
            log(f"capacity throttled parallel batch '{st['name']}' from {len(dispatches)} to {chunk_size}")
    else:
        chunk_size = 1

    prev_summary = _compact_summary(all_results)
    stage_results = []

    for offset in range(0, len(dispatches), chunk_size):
        chunk = dispatches[offset:offset + chunk_size]
        prepared = [_prepare_dispatch(root, feature, item, prev_summary) for item in chunk]
        log(f"{st['name']}: running {', '.join(p['persona'] for p in prepared)} (chunk={len(prepared)})")
        completed = []
        failed = False
        try:
            if len(prepared) == 1:
                completed = [await _run_prepared(prepared[0])]
            else:
                completed = await parallel(prepared, _run_prepared)
        except Exception:
            failed = True
            raise
        finally:
            for p in prepared:
                _run_lib(root, ["cleanup", "--root", root, "--grant", p["grantId"]])
            if record_log and (feature or handoff):
                by_persona = {r["persona"]: r for r in completed}
                for p in prepared:
                    st_label = "completed" if p["persona"] in by_persona else ("failed" if failed else "cancelled")
                    _record_dispatch(root, feature, handoff, p["persona"], p["model"], st_label)

        stage_results.extend(completed)
        all_results.extend(completed)

    stage_summaries.append({"name": st["name"], "mode": st["mode"], "results": stage_results})

output = {
    "feature": feature or None,
    "stages": stage_summaries,
    "dispatches": [
        {"persona": r["persona"], "model": r["model"], "files_changed": r["files_changed"]}
        for r in all_results
    ],
}
print(json.dumps(output, indent=2))
