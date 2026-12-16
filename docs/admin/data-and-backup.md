# Data and backup

*Where Cloudpit keeps state, which parts are one SQLite file, and what a restore actually needs.*

Cloudpit owns a small data root. It does **not** own your project files or the coding agents'
transcripts; those live in the providers' own directories and are read, not rewritten, by the
server.

## Layout

The data root is `$CLOUDPIT_HOME` when set, otherwise `~/.cloudpit`.

| Path | Contents |
| --- | --- |
| `<root>/auth.db` | the SQLite database: account, projects, session index, settings, OAuth tokens, notices, observation state |
| `<root>/auth.db-wal`, `<root>/auth.db-shm` | SQLite write-ahead log and shared-memory files while the server runs |
| `<root>/assets/` | chat attachments (images and files) stored by `POST /api/assets` |
| `<root>/voice-data/` | server-side voice settings and recordings |
| `<root>/cockpit-card-feedback.json` | cockpit card feedback, when the cockpit is enabled |
| `<root>/reply-suggestions-usage.jsonl` | one line per reply-suggestion model call |
| `<root>/.migrated-from-cloudcli` | present only after a one-time migration from `~/.cloudcli` |

Two paths are deliberately **outside** the data root:

| Path | Contents |
| --- | --- |
| `~/.config/cloudpit/server.settings.json` | server policy (see [Configuration](../reference/configuration.md)); override with `SERVER_SETTINGS_PATH` |
| `~/.config/cloudpit/codex.settings.json`, `codex.secrets/`, `agy.secrets/`, agy endpoint file | provider-level configuration and secrets written from Settings |

If `DATABASE_PATH` is set, the database (and the state directories resolved "beside the database")
move there. The default settings file does not move with it.

## The database, table by table

`auth.db` carries every durable object the UI shows. The groups worth knowing for a restore:

- **Identity** — `users`, `user_credentials`, `access_tokens`, `app_config` (the generated JWT
  secret when `JWT_SECRET` is not set).
- **Workspace** — `projects`, `sessions` (the index over provider transcripts), `session_drafts`,
  `scan_state`, `user_preferences`.
- **Notifications** — `user_notification_preferences`, `user_notice_dismissals`,
  `push_subscriptions`, `vapid_keys`, `notification_channel_endpoints`.
- **Models and voice** — `provider_models`, `user_voice_settings`, `voice_user_identifiers`.
- **Agent gateway** — `oauth_clients`, `oauth_grants`, `oauth_authorization_codes`,
  `oauth_code_redemptions`, `mcp_audit_log`.
- **Observation** — `observed_objects`, `observed_revisions`, `observation_seen_cursors`,
  `observation_watch_entries`, `observation_producer_heartbeats`.

The database file is self-contained; the server runs migrations on start, so restoring an older
file is safe and forward-compatible. Restoring a *newer* file into an older server is not.

## What is not in the backup

| Thing | Where it lives | Why it is excluded |
| --- | --- | --- |
| Project working trees | wherever you cloned them | owned by you and by git |
| Claude transcripts | `~/.claude/projects/<encoded-project>/<session>.jsonl` (or `$CLAUDE_CONFIG_DIR`) | written by Claude Code; the server's `sessions` rows are only an index |
| Codex rollouts | `~/.codex/sessions/…` (or `$CODEX_HOME`) | written by Codex |
| agy state | `~/.gemini/antigravity-cli/…` | written by agy |
| Other providers' history | their own home directories | written by those CLIs |
| Build output | `<checkout>/dist/`, `dist-server/` | reproducible with `npm run build` |

Back up the transcript directories separately if you want conversation history to survive a
machine loss. Copying `auth.db` alone restores the UI's index but not the conversations it points
at.

## Backup

### Offline (simplest, consistent)

```bash
systemctl --user stop cloudpit-server.service
cp -a ~/.cloudpit ~/.cloudpit.backup-$(date +%F)
cp -a ~/.config/cloudpit ~/.config/cloudpit.backup-$(date +%F)
systemctl --user start cloudpit-server.service
```

Stop first. A raw copy of `auth.db` taken while the server is writing can miss the `-wal` file or
capture a torn page. If you must copy live, copy `auth.db`, `auth.db-wal` and `auth.db-shm`
together.

### Online (SQLite snapshot)

`VACUUM INTO` produces a consistent single-file copy without stopping the server. Run it from the
application root, which has `better-sqlite3` installed:

```bash
DB="${DATABASE_PATH:-$HOME/.cloudpit/auth.db}"
OUT="$HOME/cloudpit-$(date +%F).db"
node -e 'const D=require("better-sqlite3");const db=new D(process.argv[1],{readonly:true});db.exec("VACUUM INTO '\''" + process.argv[2] + "'\''");db.close()' "$DB" "$OUT"
```

Then copy the remaining directories while the server is idle:

```bash
cp -a ~/.cloudpit/assets ~/.cloudpit/voice-data /backup/cloudpit/
cp -a ~/.config/cloudpit/server.settings.json /backup/cloudpit/
```

An attachment uploaded between the two commands is the only inconsistency this shape allows; for
a strict point-in-time backup use the offline method.

## Restore

1. Stop the server.
2. Put the database back at the path the server reads: `DATABASE_PATH` when set, otherwise
   `<data root>/auth.db`. Remove stale `auth.db-wal` / `auth.db-shm` when replacing the file.
3. Restore `assets/`, `voice-data/` and the settings file to their documented paths.
4. Fix ownership and permissions: the server runs as the account that owns `~/.cloudpit`
   (directories `0700`, the database and secrets `0600` is the conservative shape).
5. Start the server and verify:

   ```bash
   curl -fsS http://127.0.0.1:3001/health
   curl -fsS http://127.0.0.1:3001/api/auth/status   # needsSetup must be false
   ```

6. Log in with the original credentials. If they do not work, the restored `auth.db` is not the
   file the process read — check `cloudpit status` for the resolved database path.

## Migration boundaries

Cloudpit 3.x reads one default root, `~/.cloudpit`. A legacy `~/.cloudcli` layout is used **once,
as a migration source**: the first start copies `auth.db` (through SQLite `VACUUM INTO`), the voice
data, cockpit feedback, the reply-suggestion usage log and the settings file into the Cloudpit
locations, then writes `.migrated-from-cloudcli` last. The marker means every earlier step
succeeded.

The legacy directory is only ever read. The migration rolls back every file it created if a step
fails, so `~/.cloudcli` stays byte-identical. If the failure is reported in the boot log, fix the
cause (an occupied database is the common one) and restart; there is no runtime fallback to the
legacy root.

This boundary matters for backup: after the migration, `~/.cloudpit` is the only root the server
writes. Keeping a copy of `~/.cloudcli` is harmless but it is not a live backup.

## Related pages

- [Deployment](./deployment.md) — where the root is created.
- [Configuration](../reference/configuration.md) — `CLOUDPIT_HOME`, `DATABASE_PATH`,
  `SERVER_SETTINGS_PATH`.
- [Upgrading](./upgrading.md) — take a backup before a release upgrade.
