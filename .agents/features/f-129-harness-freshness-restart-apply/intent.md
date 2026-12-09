# F-129 — intent

## Actor / need

An operator who restarts `opencode service` and the TUI after a harness release expects the project they are looking at to reach the new build — or to be told a restart is still required. Today the LibraryOS checkout stayed on `⚠update pending` because no message was sent in that project.

## Outcome

A behind checkout is applied at per-location plugin setup through the sanctioned `agent-harness update` path, with every safety gate intact. A sweep that sees a current version but a process older than the deploy writes `restart-needed` instead of `current`.

## Acceptance

- Opening a project with a behind checkout applies it without a session message; the verdict is `restart-needed` naming the loaded build.
- The registry sweep still never applies unrelated trees.
- A metadata-only deploy still needs no restart; a plugin/config deploy still does.
- `node --test tests/harness-update.test.js` passes.
