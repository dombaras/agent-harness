# F-129 — plan

status: shipped

## Value-first sequence

1. Apply the instance's own stale checkout at setup (serves the operator who restarts and looks at the badge).
2. Keep the registry sweep non-applying (serves every other project: opening opencode never commits from an unopened tree).
3. Make the sweep activation-aware (serves the operator after a manual deploy: the badge tells the truth until the restart).
4. Cover both with the real type-stripped plugin (serves future changes: the trigger and the verdict are pinned).

## Product concepts applied

Deploy ≠ activate; never mutate a project the operator did not open; fail closed on a dirty/diverged checkout; the badge must not lie about the running build.
