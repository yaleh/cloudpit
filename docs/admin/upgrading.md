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

Use the same prefix the package was installed into:

```bash
# user-owned prefix (nvm, ~/.npm-global): no sudo
npm install -g @yalehwang/cloudpit@latest

# system prefix (/usr/lib/node_modules): requires root
sudo npm install -g @yalehwang/cloudpit@latest
```

On npm 11 the install-script policy skips native addon build scripts by default. The package ships
prebuilds for the supported platforms; when a platform has no prebuild, allow the scripts
explicitly:

```bash
npm install -g @yalehwang/cloudpit@latest \
  --allow-scripts=@yalehwang/cloudpit,bcrypt,better-sqlite3,node-pty,onnxruntime-node,webrtcvad,protobufjs
```

`cloudpit update` checks the registry and, when a newer version exists, runs the global install.
It only prints `Restart cloudpit to use the new version.` — the running process keeps the old code
until you restart it. On npm 11 this command can skip the same native build scripts, so verify
`cloudpit --version` and the native modules after an update.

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
| `npm` | `npm install -g @yalehwang/cloudpit@latest` |
| `git` | `git checkout main && git pull && npm install` |

Neither command builds. On a git install, run `npm run build` after it and before the restart.
On npm 11 the `npm` command runs without `--allow-scripts`, so native addon build scripts may be
skipped; the package's prebuilds usually cover it — verify `cloudpit --version` and the native
modules after the update. The endpoint answers `success` with the message `Update completed. Please
restart the server to apply changes.` — treat that message as the whole truth: nothing is live yet.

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
