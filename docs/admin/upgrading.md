# Upgrading

*Install the new version, rebuild both halves, restart, and prove the running process changed.*

Cloudpit ships two build outputs that must agree: the browser bundle (`dist/`) and the server
bundle (`dist-server/`). An upgrade is only complete when both are rebuilt and the process is
restarted onto them.

## Before you upgrade

1. Read the release notes for the target version. Breaking changes are listed with an action and a
   rollback — for example the 3.0 identity retirement in
   [`docs/operations/cloudpit-v3.0-release-notes.md`](../operations/cloudpit-v3.0-release-notes.md).
2. Take a backup ([Data and backup](./data-and-backup.md)). Database migrations run forward on
   start; rolling back the code does not roll the schema back.
3. Note the current build:

   ```bash
   curl -fsS http://127.0.0.1:3001/health
   ```

   Keep `version`, `buildSha` and `builtAt`; they are how you will tell whether the restart took.

## npm install

Use the same prefix the package was installed into. npm 11.5+ skips dependency install scripts by
default, so pass `--allow-scripts` for the native addons whose build scripts must run — `node-pty`,
`better-sqlite3` and `bcrypt`:

```bash
# user-owned prefix (nvm, ~/.npm-global): no sudo
npm install -g @yalehwang/cloudpit@latest \
  --allow-scripts=node-pty,better-sqlite3,bcrypt

# system prefix (/usr/lib/node_modules): requires root
sudo npm install -g @yalehwang/cloudpit@latest \
  --allow-scripts=node-pty,better-sqlite3,bcrypt
```

On npm older than 11.5 the flag is unknown, so use the bare
`npm install -g @yalehwang/cloudpit@latest`. The package ships prebuilds for the supported
platforms, so the flag is usually harmless; it is what makes a platform without a prebuild build
the addon instead of silently skipping it.

`cloudpit update` checks the registry and, when a newer version exists, runs the global install.
It only prints `Restart cloudpit to use the new version.` — the running process keeps the old code
until you restart it. After a successful install it loads `node-pty`, `better-sqlite3` and
`bcrypt` from the global npm root (`NODE_PATH="$(npm root -g)"`); if one cannot be loaded the
update fails with `Native module verification failed...` and
`errorCode: native-module-verification-failed` instead of reporting success.

Restart:

```bash
systemctl --user restart cloudpit-server.service
curl -fsS http://127.0.0.1:3001/health
```

`buildSha`/`builtAt` change; `version` becomes the new release.

### The in-app update button

Settings → About (and the version-upgrade modal) calls `POST /api/system/update`. Its command
depends on how the server was installed:

| `installMode` | Command run |
| --- | --- |
| `npm` (npm 11.5+) | `npm install -g @yalehwang/cloudpit@latest --allow-scripts=node-pty,better-sqlite3,bcrypt` |
| `npm` (older npm) | `npm install -g @yalehwang/cloudpit@latest` |
| `git` | `git checkout main && git pull && npm install` |

The `npm` rows are chosen by probing `npm --version`. After a successful `npm` install the endpoint
loads `node-pty`, `better-sqlite3` and `bcrypt` from the global npm root and answers `500` with
`errorCode: "native-module-verification-failed"` when one cannot be loaded, so a skipped build
script is never reported as success. Neither command builds. On a git install, run `npm run build`
after it and before the restart. The endpoint answers `success` with the message `Update completed.
Please restart the server to apply changes.` — treat that message as the whole truth: nothing is
live yet.

## Source checkout

```bash
cd /path/to/cloudpit
git fetch --tags
git checkout <tag-or-commit>
npm ci
npm run build
systemctl --user restart cloudpit-server.service
```

`npm run build` runs `build:client` (Vite → `dist/`, then `scripts/write-client-build-info.mjs`)
and `build:server` (`tsc` → `dist-server.next/`, then `scripts/promote-dist-server.mjs`). The
promotion is two renames, not a delete: a failed or interrupted build leaves the current
`dist-server/` serving. Every server start first runs the recovery half:

```bash
npm run preserver    # node scripts/promote-dist-server.mjs recover
```

If a previous promotion stopped between its renames, that command puts `dist-server.old` back and
exits 0. It is safe to run at any time.

### Automated local update

`scripts/release/update-local-instance.mjs` runs the source-checkout upgrade end to end and exits
non-zero when the running process does not converge:

```bash
npm run release:update-local
```

It performs these steps, in order, and names the failing one:

1. `git status --porcelain` — lists every dirty path and refuses to continue unless
   `--allow-dirty` is passed (a shared checkout with unrelated WIP must not be updated under it).
2. `git pull --ff-only` — never creates a merge commit.
3. `npm ci` — only when the pull moved `package-lock.json`; an unchanged lockfile is skipped.
4. `npm run build` — both bundles, through the normal entry points.
5. `systemctl --user restart <unit>` — the unit defaults to `cloudpit-server.service`.
6. Poll `/health` until `version` matches `package.json` and `buildSha` matches
   `dist-server/build-info.json`. On timeout it prints the last reading and exits non-zero, which
   is how a slow boot is told apart from a restart that did not take.

Prerequisites:

- Run it from the checkout the unit serves, or pass `--root <dir>`.
- The checked-out branch has an upstream; the pull is fast-forward only.
- Override the unit with `--service <unit>`, the endpoint with `--health-url <url>`, and the poll
  budget with `--timeout-ms <n>` / `--poll-interval-ms <n>` (defaults `120000` / `2000`).

### Restart from inside a session

A coding session opened through the web UI is a child of the server's cgroup. `systemctl --user
stop` from such a session kills the thing that is doing the stopping. Use the detached restart:

```bash
bash scripts/restart-server-detached.sh --dry-run   # preflight only
bash scripts/restart-server-detached.sh
```

It runs itself in its own transient unit (`cui-restart-<id>.service`), so the stop cannot kill it,
and it refuses before stopping when `dist/build-info.json` and `dist-server/build-info.json`
disagree (the 2026-10-27 skew incident: a new frontend calling routes the old server did not
serve). `--allow-build-skew` is the recorded escape hatch.

### Deploy readiness and the cockpit deploy strip

For a git checkout the server can report what a build would change:

```bash
curl -fsS -H "Authorization: Bearer $TOKEN" \
  http://127.0.0.1:3001/api/system/deploy-readiness
```

The reading distinguishes `runningSha` (what the process runs), `builtSha` and `clientBuiltSha`
(what is on disk), and `headSha` (what is checked out), with statuses `fresh`, `pending-build`,
`built-pending-restart`, `building`, `restarting` or `unknown`. `POST /api/system/deploy` builds
first and restarts only on success; a second request while one is in flight is `409 busy`.

## Verify

```bash
curl -fsS http://127.0.0.1:3001/health
systemctl --user show cloudpit-server.service -p ActiveState,MainPID,NRestarts
```

- `/health` answers with the new `version` and a new `buildSha`.
- The unit is `active (running)` with a new `MainPID` (or an incremented `NRestarts` if it
  restarted itself).
- `GET /api/auth/status` still answers `needsSetup: false` — the account survived.

If `/health` reports the old `buildSha`, the process did not restart. If it reports `buildSha:
null`, the process is not running a promoted build (a `tsx` dev process, or `dist-server` was
removed).

## Rollback

1. Reinstall the previous version (`npm install -g @yalehwang/cloudpit@<old-version>`) or check out
   the previous tag and rebuild.
2. Restart the unit.
3. Verify `/health` shows the old version.

The data root is untouched by a code rollback. A database that has already migrated to a newer
schema may not be readable by an older server; restore the pre-upgrade backup if the older binary
refuses it.

## Related pages

- [Deployment](./deployment.md) — unit and reverse proxy.
- [Data and backup](./data-and-backup.md) — the backup to take first.
- [Diagnostics](./diagnostics.md) — reading `/health` and the logs after a restart.
