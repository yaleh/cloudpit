# Documentation demo state

The 16 documentation screenshots (GOAL-065) must show projects, conversations, quay tasks and an
architecture tab **without a single real name, path or token**. The live instance is not a valid
source: it carries the operator's own projects and conversations. This page documents the invented,
reproducible demo state that replaces it.

The state is produced by `scripts/docs-demo-seed.mjs` and served by the existing
`scripts/acceptance-instance.mjs` (see
[isolated-acceptance-environment.md](./isolated-acceptance-environment.md)).

## TL;DR

```bash
# from the repository root
node scripts/docs-demo-seed.mjs --state-dir tmp/docs-demo/state --json
node scripts/docs-demo-seed.mjs --state-dir tmp/docs-demo/state --verify --json
```

`--verify` exits non-zero and names the exact item when a project, transcript, quay task, cockpit
card or architecture fixture is missing. The same JSON is the read-only evidence file
`docs/evidence/docs-demo-state/verify.json` (GOAL-065 AC-522):

```bash
node scripts/docs-demo-seed.mjs --state-dir tmp/docs-demo/state --verify --json \
  > docs/evidence/docs-demo-state/verify.json
```

## What the seed writes

Everything lives under `--state-dir`, in the same layout `scripts/acceptance-instance.mjs` uses:

| Path | Contents |
| --- | --- |
| `projects/acceptance-fixture-project/` | Invented TypeScript frontend (`northwind-console`) + `.archguard/query/` |
| `projects/northwind-api/` | Invented Go service + `.quay/config.yml` and two open tasks |
| `projects/northwind-notes/` | Invented Markdown meeting notes |
| `home/.claude/projects/<encoded>/<session>.jsonl` | Six demo conversations (`frontend-build`, `frontend-refactor`, `api-migration`, `api-deploy`, `notes-review`, `notes-import`) |
| `home/.claude/history.jsonl` | The display name of each demo session |
| `cockpit/cards.json` | Two cockpit cards in the server's card shape |
| `resident/sessions.json` | One resident session marker |

The first project reuses the acceptance instance's own fixture directory name
(`acceptance-fixture-project`) on purpose: that script always creates a project there, so the demo
state takes over the directory instead of leaving a fourth, obviously synthetic project beside the
three demo ones. Its display name comes from the seeded `package.json` (`northwind-console`).

The transcripts are written **before the server boots**, so the server's first index scan
discovers every demo session and creates the three project rows itself. The seed never writes the
database.

## Reproducing and resetting

The seed is idempotent: every file is written whole and a file whose bytes already match is left
alone. A second run leaves identical transcripts (no duplicated JSONL rows) and the same counts.

To start over, stop the instance and delete `tmp/docs-demo/state`; the next seed recreates it.

## Running the instance on this state

```bash
node scripts/acceptance-instance.mjs start \
  --worktree "$(git rev-parse --show-toplevel)" \
  --state-dir "$PWD/tmp/docs-demo/state" \
  --candidate "$(git rev-parse HEAD)" --json
```

The start command builds the candidate and forces its own private HOME, `DATABASE_PATH`,
`CLAUDE_CONFIG_DIR`, `SERVER_SETTINGS_PATH`, `QUAY_FLEET_HOME`, XDG roots and `TMPDIR` under the
state root; the credentials are written (mode `0600`) to `<state>/credentials.json`. Stop it with:

```bash
node scripts/acceptance-instance.mjs stop --state-dir "$PWD/tmp/docs-demo/state" --json
```

`/api/projects` then lists the three demo projects. The acceptance instance adds one extra session
to the first project ("Acceptance fixture conversation"); it is a real session in that project and
can be hidden with the project's session filter if a screenshot must not show it.

One naming caveat: a project's display name is derived from its directory name when the server
first indexes it, so the first project shows as `acceptance-fixture-project` until it is renamed.
Rename it once after start (the screenshot task should do this before the first capture):

```bash
curl -sS -X PUT "http://127.0.0.1:<port>/api/projects/<projectId>/rename" \
  -H "authorization: Bearer <token>" -H 'content-type: application/json' \
  -d '{"displayName":"northwind-console"}'
```

## Isolation boundary

- The seed writes **only** under `--state-dir`. It never reads or writes `~/.claude`, `~/.cloudpit`
  or the live `:3001` database.
- `--verify` re-checks that the realpath of `HOME`, `DATABASE_PATH` and `CLAUDE_CONFIG_DIR` stays
  inside the state root and fails with `path-escape:<key>` when one does not.
- Every name, path, message and task in the fixtures is invented for the demo.

## Known gaps (handed to the screenshot task)

Four surfaces cannot be *deterministically* produced by the current acceptance instance. The seed
still writes their demo descriptors; the screenshot task must either exercise the documented
alternative or record `substitutedFor` + the reason (its AC5).

| Surface | Why it is not live | Alternative |
| --- | --- | --- |
| Running resident | A resident needs a live provider process and a model credential. The isolated instance has neither, and its launcher forces `residentRestore.enabled=false`. | Start a resident session in the instance through the UI once a provider/model is available, or capture the idle resident row and record `substitutedFor`. |
| Cockpit cards | The fixture card provider is switched on by `cockpit.fixtureCards` in the server settings file. `acceptance-instance.mjs start` rewrites that file at boot with only `residentRestore`, so the switch cannot survive. | Enable the switch and start the server by hand in the state root (not through `acceptance-instance.mjs`), or record `substitutedFor`. |
| Quay in-flight tasks | The quay panel reads `quay task list` / `quay lanes` through the project's quay CLI. The isolated server's `PATH` is `/usr/local/bin:/usr/bin:/bin`, so no plugin-cache CLI resolves. | Enable the switch the server documents: a `quay.entrypoints` override in `SERVER_SETTINGS_PATH`, or a `<project>/.quay/plugin` pin whose real target is outside the plugin cache. |
| Architecture tab | The seeded `.archguard/query/` is a minimal five-file graph, not a full analysis of the demo project. | The tab opens and lists the scope; a full graph can be produced by running ArchGuard on the demo project. |

Projects, sessions and their transcripts are fully live: they are indexed from the seeded state by
the running server, not asserted from fixture files.
