# F-124 — plan

status: planned

## Value-first sequence

1. Make the nightly source read an explicit absent-tier skip as a resolution, so `heal status` stops reporting a signal that can never recur (serves the operator's need for a trustworthy status).
2. Carry the "not applicable" reason into the closed outcome, so the ledger explains why it closed (serves auditability).
3. Prove the generic-skip guard still holds, so the fix cannot hide arbitrary skipped coverage (protects the existing guarantee).

## Product concepts applied

- Trustworthy signals: a health indicator is only useful if red means action is possible (`.agents/memory/product-principles.md`).
- Evidence before action: close only on an explicit, code-generated non-applicable reason, never on absence alone.
- Smallest reversible slice: one resolver change plus the outcome wording; no schema or policy change.

## Execution mode

`direct` — one surface (heal resolution), four files (source + template mirror ×2) plus tests.
