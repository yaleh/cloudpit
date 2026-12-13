# CodeBuddy custom models: the user-level `models.json`

Settings → Agents → CodeBuddy → Models edits **CodeBuddy's own configuration file**,
not a Cloudpit-owned registry. This page states the boundary; the panel repeats the
two warnings so a reader never has to find this document first.

## The file

| | |
| --- | --- |
| Default path | `~/.codebuddy/models.json` |
| Relocated by | `CODEBUDDY_CONFIG_DIR` → `<that dir>/models.json` |
| Format | JSON: `{ "models": [ … ], "availableModels": [ … ] }` |
| Schema source | CodeBuddy CLI docs (`models.json Configuration Guide`) |
| Permissions | Always written `0600` by Cloudpit |

Each `models[]` entry is an **OpenAI Chat Completions** endpoint:

```json
{
  "id": "v41flash",
  "name": "v4.1 flash (local gateway)",
  "vendor": "local",
  "url": "http://127.0.0.1:26510/v1/chat/completions",
  "apiKey": "${GATEWAY_API_KEY}",
  "maxInputTokens": 128000,
  "maxOutputTokens": 4096,
  "supportsToolCall": true
}
```

`url` must be the **complete** endpoint path ending in `/chat/completions`. A plain-HTTP
endpoint is accepted only for a loopback host (`localhost`, `127.0.0.0/8`, `::1`);
everything else needs `https`. A URL carrying a username, password, query or fragment is
refused, as is the bare host root.

`apiKey` accepts a literal key or a `${ENV_VAR}` reference. A reference is resolved by
the CodeBuddy process it starts (and by the panel's connection test); Cloudpit never
renders a stored value back — the panel shows only "stored" or the reference itself. A
blank key on save **keeps** the stored one.

## Single operator, global to the OS user

Cloudpit writes the file of the **operating-system user** the server runs as. There is:

- **no admin role** — any Cloudpit account that can open Settings can edit this file;
- **no per-Cloudpit-account separation** — every account served by this OS user shares
  the same model list and the same keys;
- **no per-user `CODEBUDDY_CONFIG_DIR`** and no container/OS-user isolation here.

`0600` protects the file from **other OS users** only. This is **policy isolation, not a
security boundary**. If multi-user isolation is required, it is a separate task
(dedicated OS users or containers), not a setting on this panel.

The project-level `<workspace>/.codebuddy/models.json` is **not** read by
`codebuddy --acp`; only the user-level file reaches ACP sessions. (CodeBuddy's own
documentation describes the project-level file as higher priority for other modes —
that is why the panel always names the exact path it edits.)

## When a save takes effect

- **New CodeBuddy sessions**: the next `session/new` advertises the saved entries as
  `custom-<vendor>:<id>`; `session/set_model` accepts both that id and the raw `id`.
- **Cold start**: before any live reply, the picker merges the saved entries into the
  catalog marked as custom, so a configured model can be chosen immediately.
- **Existing resident hosts**: a host keeps the catalog it already advertised. It is
  **not** silently replaced; restart the host (or start a new session) to pick the
  change up. The panel's "new sessions / restart" notice says this.
- The file is read by the CLI **and** by CodeBuddy's own hot reload; a hand edit made
  outside the panel is visible without a restart.

## API

| Method | Path | Contract |
| --- | --- | --- |
| `GET` | `/api/settings/codebuddy/models` | path, mode, content version, models with the key masked; `ETag` = version |
| `PUT` | `/api/settings/codebuddy/models` | full replacement of `models`, guarded by `expectedVersion` or `If-Match`; stale → `409 VERSION_CONFLICT` |
| `POST` | `/api/settings/codebuddy/models/test` | one **billable** Chat Completions request to a **saved** model; body `{id}` |

Writes are atomic (temp file + rename) and always `0600`; a failed write leaves the
previous file untouched. Unknown fields already in the file (top level and per model)
are preserved across a save, so fields this panel does not model survive.

## Security notes

- The secret never appears in a response: `GET` reports `apiKeySet`/`apiKeyRef` only.
- The connection-test response text is redacted of the key before it is returned.
- Neither the server log nor a process argv carries a key; the test sends it as an
  `Authorization` header from memory.
- `CODEBUDDY_AUTH_FILE_PATH` is a CodeBuddy-side setting for sharing auth; it is not
  managed here.
