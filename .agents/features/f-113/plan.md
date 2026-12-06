# F-113 — plan

## Value-first sequence

1. **Reproduce the scheduler gap.** Run the nightly in a temp project with
   `PATH=/usr/bin:/bin`: pre-fix it fails 127 on `npm: not found`.
2. **Fix both sides of the boundary.** `nightly.js` prepends
   `path.dirname(process.execPath)` to every shell spawn; the generated systemd
   units carry an explicit `Environment=PATH=` with that dir plus the system dirs.
3. **Cover the sibling surfaces.** `setup-nightly.sh` and `heal-init.js` both
   write scheduled units; assert all three (heal, doctor, nightly) in the
   existing deployment test.
4. **Verify and land once.** Scoped tests, quick gate, then `finalize` F-113;
   reinstall the local timer from the landed script and confirm the real nightly.

## Product concepts applied

- **Honest independent signal.** A nightly that fails because the scheduler
  cannot find npm is not evidence about the product.
- **One contract at every boundary.** The script defense covers cron and any
  stripped env; the unit line covers systemd's default PATH.
- **No silent failure.** The next red nightly surfaces a real gate failure, not
  a toolchain lookup error.

## Risks & rollbacks

- Prepend-only: a PATH that already has node's dir is unchanged.
- Rollback: drop `childEnv()` and the `Environment=PATH=` lines.

## Out of scope

- Changing phase wiring, heal routing/dedupe, or the timer schedule.
