# Isolated acceptance environment

A throwaway, **fresh-only**, **owned** backend + frontend for inspecting or verifying a candidate
commit without touching the live Cloudpit instance. It is the environment behind
`docs/evidence/isolated-acceptance-environment.json`.

This page documents how the environment is created, where every piece of state lives, how to start
and stop it, and how a person opens it afterwards. It is not a second production deployment: it is
a private instance you are expected to delete.

## TL;DR

```bash
# from the candidate worktree (clean tracked tree)
ACCEPTANCE_PRODUCTION_URL=http://127.0.0.1:3001 \
ACCEPTANCE_PRODUCTION_UNIT=cloudpit-server.service \
bash scripts/with-memory-cap.sh node scripts/verify-acceptance-instance.mjs \
  --worktree . --out tmp/isolated-acceptance-environment --json

# re-read the persisted evidence without starting or building anything
node scripts/verify-acceptance-instance.mjs \
  --check-evidence docs/evidence/isolated-acceptance-environment.json --json
```

To open a page for a human, start the instance directly and keep it running:

```bash
node scripts/acceptance-instance.mjs start \
  --worktree "$(git rev-parse --show-toplevel)" \
  --state-dir "$PWD/tmp/isolated-acceptance-environment/state" \
  --candidate "$(git rev-parse HEAD)" --json

# the JSON prints url, port, unit, pid, procStart, InvocationID and the fixture username;
# the password is written (mode 0600) to <state-dir>/credentials.json and is never printed.
node scripts/acceptance-instance.mjs status --state-dir "$PWD/tmp/isolated-acceptance-environment/state" --json
node scripts/acceptance-instance.mjs stop   --state-dir "$PWD/tmp/isolated-acceptance-environment/state" --json
```

`start` also accepts `--settings-extra <abs-0600-json>`; see
[Extra boot settings](#extra-boot-settings---settings-extra).

## Where things live

| What | Path / value |
| --- | --- |
| Probe output root (disposable) | `tmp/isolated-acceptance-environment/` |
| Private state root | `tmp/isolated-acceptance-environment/state/` (mode `0700`) |
| Private database | `<state>/cloudpit/auth.db` — created EMPTY by the isolated server |
| Private home | `<state>/home/` (`HOME`, XDG roots, `CLAUDE_CONFIG_DIR`, `.codex`) |
| Private fleet home | `<state>/quay-fleet/` (`QUAY_FLEET_HOME`) |
| Fixture project | `<state>/projects/acceptance-fixture-project/` |
| Fixture transcript | `<state>/home/.claude/projects/<encoded>/<session>.jsonl` |
| Private settings | `<state>/home/.config/cloudpit/server.settings.json` (mode `0600`; forced `residentRestore.enabled=false`, shallow-merged with `--settings-extra` when given) |
| Credentials / JWT secret | `<state>/credentials.json`, `<state>/secrets.json` (both mode `0600`) |
| Build snapshots | `<state>/snapshots/<candidate>-<tree>[-r<ts>]/` (`dist-server/`, `dist/`, `public/`) |
| Service unit | `cloudpit-acceptance-<nonce>.service` (transient systemd **user service**) |
| Listener | an OS-chosen loopback port, `127.0.0.1:<port>` (never the production port) |
| Persisted evidence | `docs/evidence/isolated-acceptance-environment.json` + `.md` |
| Persisted raw readings / screenshots | `docs/evidence/isolated-acceptance-environment/` (`raw/`, `*.png`) |

The probe deletes `<out>/state` and `<out>/faults` before it starts, so a re-run always begins from
a fresh database. `--out` and `--state-dir` are required to stay inside the candidate worktree.

## What is isolated, mechanically

The unit's environment is rebuilt from an **empty base** (`env -i`); nothing from the calling shell
(a production `DATABASE_PATH`, an API key, a `HOME`) reaches the server. Every mutable path is
re-pointed under the state root:

`HOME`, `CLOUDPIT_HOME`, `DATABASE_PATH`, `SERVER_SETTINGS_PATH`, `CLAUDE_CONFIG_DIR`,
`QUAY_FLEET_HOME`, `CODEX_HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`,
`XDG_STATE_HOME`, `TMPDIR`, `VOICE_DATA_DIR`, `VOICE_CAPTURE_DIR`,
`VOICE_REALTIME_SETTINGS_PATH`, `CLAUDE_CODE_PLUGIN_CACHE_DIR`, `DEBUG_AGENT_HOME`,
`QUAY_DEPLOY_STATE_FILE`.

The launch also sets `CLAUDE_SESSION_SCOPE_SWEEP=off` (booting the instance never reaps a live
server's session scopes) and a generated `JWT_SECRET` that is persisted in the private secret file
so a restart keeps working. `executable` paths (`node`, `npm`, `git`, `systemctl`, `systemd-run`,
`env`) are resolved to absolute paths **before** `HOME` is overridden.

The evidence records, for every one of those keys, its value, `realpath` and whether the realpath
is inside the private state root. `scripts/verify-acceptance-instance.mjs --check-evidence` fails
if any of them escapes, if the DB is not the generated fixture DB, if a permission is wider than
`0700`/`0600`, or if a credential variable appears in the unit environment.

## Extra boot settings (`--settings-extra`)

Some captures need server settings beyond the isolation base — the cockpit screenshot needs
`cockpit.enabled` / `cockpit.fixtureCards`, the quay panel needs `quay.entrypoints`. Pass them at
`start` time instead of editing the file and restarting the transient unit by hand:

```bash
chmod 600 /tmp/extra-settings.json   # the flag requires mode 0600
node scripts/acceptance-instance.mjs start \
  --worktree "$(git rev-parse --show-toplevel)" \
  --state-dir "$PWD/tmp/isolated-acceptance-environment/state" \
  --candidate "$(git rev-parse HEAD)" \
  --settings-extra /tmp/extra-settings.json --json
```

The file must be an absolute path, mode `0600`, at most 256 KiB, and a JSON object whose
top-level keys are settings **blocks** (objects). Underscore-prefixed annotation keys are skipped;
unknown blocks are allowed (the server ignores what it does not read). Invalid JSON, a non-object
document, a scalar block, an empty document and any other shape fail closed with a named error
before anything is built or spawned.

The validated document is **shallow-merged** over `{residentRestore:{enabled:false}}` and written
to the private settings path with mode `0600` before the server boots. One isolation invariant is
re-applied after the merge: `residentRestore.enabled` is always `false`, so an extra document can
add knobs but cannot bring the boot-time resident restore pass back. Other `residentRestore`
fields from the extra are kept.

`instance.json` records `settingsExtra: {path, sha256, keys}`. The hash is over a canonical
(key-sorted, whitespace-free) encoding, so the same settings re-saved with a different key order
or indentation hash identically. Omitting the flag writes exactly the previous isolation artifact
(`{residentRestore:{enabled:false}}`), byte for byte.

## Candidate and build identity

`start --candidate <full-sha>` verifies that `<full-sha>` is the worktree's `HEAD` and that no
**tracked** file is modified. It then runs the candidate's own `npm run build:server` and
`npm run build:client`, requires both `dist-server/build-info.json` and `dist/build-info.json` to
name the candidate, and copies the outputs into a versioned snapshot **before** the unit starts.
The running instance therefore never serves a tree that a later build overwrites.

`/health` must report `buildSha === candidate`, and the evidence keeps the build commands, exit
codes, durations, artifact digests and both build-info records.

### Snapshot-safe rebuild

`start ... --rebuild` builds into a NEW timestamped snapshot and switches only this instance to it;
the private database, settings, user, project and fixture session are untouched. The probe
exercises this with a genuinely new candidate SHA (a detached worktree of the same tree plus an
empty commit), so the rebuilt `/health` build identity is a different SHA with preserved state.

### Restart persistence

A second `start` on the same `--state-dir` reuses the snapshot (unless `--rebuild`) and the
already-generated credentials, project and transcript. The probe logs in again after the restart
and asserts the same user id, project id and session id are visible.

## Minimal credentials

The first start registers exactly one private user on the empty database
(`POST /api/auth/register`). Its random password and the JWT secret are written to
`<state>/credentials.json` and `<state>/secrets.json` with mode `0600`; neither is printed on
stdout or embedded in the evidence. The browser leg logs in through the standard `/` login form —
no route interception, no injected token, no cookie transfer. The evidence only records the
username and the fixture project/session ids.

## Production sampling

The probe only ever issues read-only `GET <production-url>/health` and reads the production unit's
systemd identity. It never logs in to production, never seeds or writes it, and never calls
`systemctl stop/restart` on it. Configuration is explicit — there is no guess:

```bash
ACCEPTANCE_PRODUCTION_URL=http://127.0.0.1:3001
ACCEPTANCE_PRODUCTION_UNIT=cloudpit-server.service
# optional: ACCEPTANCE_SENTINEL_UNIT (defaults to the production unit)
```

A host whose live unit has not yet been migrated in its maintenance window still runs the legacy
`claudecodeui-server.service`; pass that name for the duration of the migration. The value is
explicit on purpose, so a wrong name fails loudly instead of silently sampling nothing.

Missing either value is a named non-zero failure. The evidence records before/during/after health
plus the identity tuple `(unit, MainPID, procStart, InvocationID, start identity)`; the three
identities must be identical and the health build identity must be stable. Dynamic `/health`
timestamps are never compared and the production database is never hashed (a live service may
write it normally).

## Units, limits and ownership

`systemd-run --user --unit=cloudpit-acceptance-<nonce>.service` creates a transient **service**,
not a `--scope` and not a background child of the calling shell, so it survives the launcher
process. The limits are requested and then **read back** with `systemctl show`:

| Property | Requested | Recorded |
| --- | --- | --- |
| `MemoryMax` | `2G` (override `ACCEPTANCE_MEMORY_MAX`) | `instance.resources.memoryMaxBytes` |
| `MemorySwapMax` | `0` | `instance.resources.memorySwapMaxBytes` |
| `CPUQuota` | `200%` (override `ACCEPTANCE_CPU_QUOTA`) | `instance.resources.cpuQuotaPerSecUSec` |
| `TasksMax` | `512` (override `ACCEPTANCE_TASKS_MAX`) | `instance.resources.tasksMax` |

The manifest `<state>/instance.json` binds the nonce to the unit, InvocationID, MainPID, procStart
and control group. Ownership is proved by the **unit name**, which embeds the state root's nonce:

- A `systemctl --user restart <unit>` keeps the name but changes InvocationID, MainPID and
  procStart. `stop --state-dir` treats that drift as a restart of the unit it owns, re-anchors
  the manifest to the current identity (recording `restartObserved`), and stops it. This is what
  makes the documented hand-restart flow stoppable.
- A unit name other than the one the nonce owns is refused with `unit-not-owned`; a manifest
  bound to another state directory is refused with `manifest-invalid`. Both fail **before** any
  signal is sent, and neither the production unit nor any foreign unit is touched.

A second `stop` is an idempotent no-op. Residuals are counted only for this instance's current
unit/cgroup.

## Failure arms

The probe injects four controlled failures, all confined to the task's own instance:

| Arm | How it fails | What is proven |
| --- | --- | --- |
| `after-spawn` | `start --fault after-spawn` fails after the unit was created | teardown stops the owned unit and reaps its process |
| `after-auth` | `start --fault after-auth` fails after login/project/session provisioning | teardown after the server is fully up |
| `auth-failure` | `start --fault auth-failure` rejects a deliberately wrong credential | the auth step fails closed, then teardown |
| `port-conflict` | `start --port <occupied>` on a port held by an external listener | named failure, the occupant is not killed, the instance is cleaned up |

Each arm must leave `ownedResidualProcesses = ownedResidualScopes = ownedResidualListeners = 0`
and must leave the external sentinel (the production unit) alive with the same identity.

## Human access after the fact

The probe itself stops everything at the end (that is what the zero-residual readings mean). To
inspect the environment by hand, run `start` as shown above, then open the printed
`http://127.0.0.1:<port>` in a browser and log in with the username printed in the JSON and the
password in `<state>/credentials.json`. The fixture project is “Acceptance Fixture Project” and
contains the fixture session “Acceptance fixture conversation”. When you are done, run `stop`
with the same `--state-dir`; the evidence and screenshots remain under
`docs/evidence/isolated-acceptance-environment/`.

Automated browser steps only prove the environment is usable. They do not claim that a person has
looked at it, and nothing here grants or replaces a human approval.
