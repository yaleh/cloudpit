# Diagnostics

*The one public health endpoint, the operator view behind login, and the logs worth collecting.*

Diagnostics in Cloudpit has three surfaces: `/health` (public), the authenticated
`/api/diagnostics/*` routes, and the **Settings → Diagnostics & Logs** tab with its log drawer.

## `GET /health` — public

```bash
curl -fsS http://127.0.0.1:3001/health
```

```json
{
  "status": "ok",
  "timestamp": "2026-12-16T09:00:00.000Z",
  "installMode": "git",
  "version": "3.1.0",
  "buildSha": "a529c1e16…",
  "builtAt": "2026-12-15T18:22:03.000Z"
}
```

| Field | Meaning |
| --- | --- |
| `timestamp` | when this process answered; never compare it for liveness, only for freshness |
| `installMode` | `git` when the application root has a `.git` directory, otherwise `npm` |
| `version` | the version the running bundle was built from |
| `buildSha` / `builtAt` | the commit and build time recorded in `dist-server/build-info.json`; `null` when that file is absent (for example a hand-started source tree) |

This endpoint requires no token, which makes it the right probe for a proxy, a container
healthcheck or `systemd` monitoring. It reports liveness and build identity — not database health.

## The authenticated diagnostics routes

All five are mounted under `/api/diagnostics` behind the normal token guard:

| Route | Answer |
| --- | --- |
| `GET /api/diagnostics/features` | `{features:[…]}` — per-feature health readings, redacted |
| `GET /api/diagnostics/recent-failures?limit=N` | `{failures:[…]}` — newest first; `limit` clamped to `[1,200]` |
| `GET /api/diagnostics/bundle` | `text/plain; charset=utf-8` — one redacted report for copying |
| `GET /api/diagnostics/logs/sources` | `{sources:[{id,label,count,lastAt}]}` — every log tab with its live count |
| `GET /api/diagnostics/logs?source=&level=&since=&limit=` | `{lines,truncated,window}` — the bounded log window |

Two properties are part of the contract:

- **There is no path or filename parameter.** The diagnostics API cannot read arbitrary files.
  `source` is a tab id (`server`, `reply-suggestions`, `sessions`, `voice`, `other`); an unknown id
  simply matches nothing.
- **`level` and `since` are validated.** A `level` outside `info|warn|error` is a `400
  INVALID_LOG_LEVEL`; an unparseable `since` (ISO-8601 or epoch milliseconds) is a `400
  INVALID_LOG_SINCE`. `limit` is clamped to `[1,500]`, and the ring itself caps retention at
  1000 lines / 512 KiB by default.

```bash
TOKEN='…'   # from POST /api/auth/login
curl -fsS -H "Authorization: Bearer $TOKEN" \
  'http://127.0.0.1:3001/api/diagnostics/logs/sources'
curl -fsS -H "Authorization: Bearer $TOKEN" \
  'http://127.0.0.1:3001/api/diagnostics/logs?source=server&level=error&limit=50'
```

The in-memory window is **this process only**. A restart starts it empty; use the file below for
history.

## The server log file

The shipped systemd drop-in appends the process's stdout and stderr to `<checkout>/server.log`
(see [Deployment](./deployment.md#persistent-install-with-systemd-user-unit)):

```bash
tail -n 200 /path/to/checkout/server.log
grep -n "Auth rejected" /path/to/checkout/server.log | tail
```

Without the drop-in, the process logs to its stdout — capture that wherever you launched it
(`journalctl --user -u cloudpit-server.service` when systemd owns stdout).

Notable lines:

- `Cloudpit data-root migration failed (…): …` — the one-time migration did not complete; the
  Cloudpit root is still active and the legacy root is untouched.
- `Auth rejected: reason=user-not-found path=… ip=… ua="…"` — a valid-looking token pointed at a
  deleted user.
- One line per `/api/auth/*` request, including refusals the auth router never sees.

## Settings → Diagnostics & Logs

The page is the **last tab in the Settings sidebar** (deliberately not a first-class navigation
entry). It shows:

- a health card per diagnostics feature (`GET /features`);
- a recent-failures table with the request's `limit`;
- two log entries: **View logs** (opens the drawer over every source) and the same action on a
  feature card (opens the drawer pre-filtered to that feature);
- a **Copy bundle** action that writes the redacted `GET /bundle` text to the clipboard;
- an opt-in reply-suggestions debug ledger, which appends to
  `~/.cloudpit/reply-suggestions-debug.jsonl` while enabled.

The log drawer is a right-hand panel on a wide screen and a full-screen sheet on a phone. Its
source tabs are Server, Reply suggestions, Sessions, Voice and Other; levels are All / Info / Warn
/ Error. The drawer reads the same in-memory ring as `/api/diagnostics/logs`, so "no lines" can
mean "nothing since start", not "nothing ever".

## What to collect before reporting a problem

```bash
curl -fsS https://example.com/health > health.json
TOKEN='…'
curl -fsS -H "Authorization: Bearer $TOKEN" \
  https://example.com/api/diagnostics/bundle > diagnostics.txt
tail -n 300 /path/to/checkout/server.log > server-tail.txt
```

Attach `health.json` (build identity), `diagnostics.txt` (redacted feature readings and recent
failures) and the log tail around the incident. The bundle is redacted on the way out, but review
it before posting: redaction covers known secret shapes, not your own project names.

## Related pages

- [Deployment](./deployment.md) — the unit, the log path, the health probe.
- [Auth and access](./auth-and-access.md) — why a request is 401.
- [Data and backup](./data-and-backup.md) — where the database and its WAL live.
