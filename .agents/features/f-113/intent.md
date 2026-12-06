# F-113 — scheduled nightly runs without a login-shell PATH

## Actor(s)/Who

- The solo operator (or the autonomous loop) who trusts the off-hours nightly
  and the heal/doctor timers as the independent signal that landed work is
  still green.

## Need/Why

The systemd timer started `nightly.js` by absolute node path, but the service
had no login PATH, so the first gate phase ran `npm run test:quick` in a shell
that could not find `npm` (`/bin/sh: 1: npm: not found`, exit 127). The nightly
reported a red product flow and the heal loop routed the same failure again.

## Outcome

Every scheduled harness unit pins a PATH that contains the running node/npm bin
directory, and `nightly.js` defensively prepends that directory before spawning
any shell command — so a systemd timer, cron entry, or stripped environment runs
the same gates as an interactive shell.

## Acceptance criteria

- A nightly run started with `PATH=/usr/bin:/bin` still resolves `npm` and
  completes the wired gate phase green.
- `setup-nightly.sh install` writes a service unit with an `Environment=PATH=`
  line that reaches the node/npm bin dir while keeping the system dirs.
- `heal init --with-nightly` writes the same PATH line into the heal, doctor,
  and nightly units.
- A normal interactive PATH is unchanged in behavior (node's dir is only
  prepended when absent).
- Existing nightly/unit assertions stay intact; no test is weakened.

## Boundaries

- In scope: `scripts/nightly.js`, `scripts/setup-nightly.sh`,
  `scripts/qa/heal-init.js` (and byte-identical templates).
- Out of scope: nightly phase selection, heal policy, board dedupe semantics,
  and the scheduler choice (systemd vs cron).
