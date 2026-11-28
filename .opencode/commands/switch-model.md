---
description: Switch the main model + reasoning-tier agents to one model (blunt override of the tiered default; default OpenCode Go opencode-go/deepseek-v4.1-flash, DeepSeek direct deepseek/deepseek-flash fallback).
---

Change the reasoning-tier model to `$ARGUMENTS`.

Valid values:
- `go` / `go-flash` (default) -> `opencode-go/deepseek-v4.1-flash` (OpenCode Go subscription, V4.1 Flash)
- `go-pro` -> `opencode-go/deepseek-v4-pro` (OpenCode Go subscription, escalation)
- `go-luna` / `luna` -> `opencode-go/gpt-6-luna` (OpenCode Go subscription, separate Luna allowance)
- `go-kimi` -> `opencode-go/kimi-k3.1-pro` (OpenCode Go subscription, overflow coding pool)
- `deepseek` / `flash` / `direct` -> `deepseek/deepseek-flash` (direct API key, V4.1 Flash — fallback when Go is unavailable)
- `deepseek-pro` / `pro` -> `deepseek/deepseek-v4-pro` (direct API key, escalation)
- `nvidia` / `kimi` / `kimi-k3` -> `nvidia/moonshotai/kimi-k3` (NVIDIA NIM)
- `nemotron` / `nemotron-ultra` -> `nvidia/nemotron-3-ultra-550b-a55b:free` (NVIDIA NIM, free)
- `openrouter` / `or` / `minimax-m3` / `m3` -> `openrouter/minimax/minimax-m3` (OpenRouter)
- any other explicit model id (e.g. `opencode-go/gpt-6-luna`)

Run the platform-appropriate script from the project root:

- POSIX (WSL/Linux/macOS): `bash scripts/switch-reasoning-model.sh "$ARGUMENTS"`
- Windows PowerShell: `powershell -ExecutionPolicy Bypass -File scripts/switch-reasoning-model.ps1 -Target $ARGUMENTS`

This rewrites the `model` field in `opencode.json` and the `model:` frontmatter
of the six reasoning-tier agents (planner, system-architect, security-engineer,
diagnostics-expert, product-manager, qa-architect). Note: the shipped default is
tiered per persona (see `.agents/memory/model-routing.md`); this command collapses
it to one model, so use it as a deliberate override (e.g. `pro` to escalate).
Switching to the direct `deepseek/*` fallback must be announced immediately
(provider priority: Go first for every tier — the V4 Pro architect tier pins
`opencode-go/deepseek-v4-pro#high`, with direct `deepseek/*` as the announced
fallback — see `.agents/memory/model-routing.md`).

Report the old model -> new model delta, and remind the user that opencode
does not hot-reload config, so they must quit and restart for it to take
effect.
