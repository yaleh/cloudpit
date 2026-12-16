# Providers

*The seven coding agents Cloudpit can drive, and what each one actually supports.*

A **provider** is a coding-agent runtime. Cloudpit starts it, streams its output, and maps its
permission requests into the UI. The registry in
`server/modules/providers/provider.registry.ts` is the single list; the capability rows below are
read from `server/modules/providers/services/provider-capabilities.service.ts`, which is also what
the API answers.

## Registered providers

| id | Agent | Typical binary/config |
| --- | --- | --- |
| `claude` | Claude Code | `claude` on `PATH` or `CLAUDE_CLI_PATH`; `CLAUDE_CONFIG_DIR` (default `~/.claude`) |
| `codex` | OpenAI Codex | `codex`; `CODEX_HOME` (default `~/.codex`) |
| `cursor` | Cursor CLI | `cursor` (agent CLI) |
| `opencode` | OpenCode | `opencode` |
| `codebuddy` | CodeBuddy | its own CLI; third-party models are read from the **user-level** `models.json` |
| `dsh` | DSH | `DSH_HOME` profile |
| `agy` | Antigravity (agy) | its own store under `~/.gemini/antigravity-cli` |

The debug agent (`DEBUG_AGENT`) is deliberately **not** a product provider: it is registered at
runtime only when enabled, is absent from settings/model menus, and has no capability row
(ADR-003, decision 2).

## Capability matrix

`lifecycle` is how a session runs: `per-run` starts one process per message; `resident` keeps one
process alive across turns. `perm requests` means the provider can raise an interactive permission
card. `effort` lists the accepted levels.

| Provider | lifecycle (default) | permission modes | images | files | abort | perm requests | token usage | effort levels | edit | fork | custom models |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `claude` | per-run, resident (**resident**) | default, auto, acceptEdits, bypassPermissions, plan | ✓ | ✓ | ✓ | ✓ | ✓ | low, medium, high, xhigh, max | ✓ | ✓ | ✓ |
| `codex` | per-run, resident (**resident**) | default, acceptEdits, bypassPermissions | ✓ | ✓ | ✓ | – | ✓ | low, medium, high, xhigh, max | ✓ | ✓ | ✓ |
| `cursor` | per-run | default, acceptEdits, bypassPermissions, plan | ✓ | ✓ | ✓ | – | – | – | – | – | ✓ |
| `opencode` | per-run | default, acceptEdits, bypassPermissions, plan | ✓ | ✓ | ✓ | – | ✓ | none, minimal, low, medium, high, xhigh, max, thinking | – | – | ✓ |
| `codebuddy` | resident | default, acceptEdits, plan, auto, dontAsk, bypassPermissions, fullAccess | ✓ | ✓ | ✓ | ✓ | ✓ | – | ✓ | ✓ | – |
| `dsh` | resident | default | – | – | ✓ | ✓ | – | off, low, high, max | – | – | – |
| `agy` | resident | bypassPermissions, acceptEdits, default, plan | – | – | ✓ | ✓ | ✓ | – | ✓ | ✓ | – |

Default permission mode is `default` for every provider except `codebuddy` and `agy`, which
default to `bypassPermissions`. Resident processes pin `bypassPermissions` for `claude` and
`codex` regardless of the default, because nobody is guaranteed to answer an unattended card.

`dsh` is the **multiplexed** host: one process serves more than one conversation
(`multiplexedHost: true`). Every other provider runs one host per session.

### Reading the matrix from the server

```bash
TOKEN='…'
curl -fsS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:3001/api/providers/capabilities
curl -fsS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:3001/api/providers/claude/capabilities
```

Both answer the rows above in the standard `{success:true,data:…}` envelope. `GET
/api/providers/capabilities` returns every registered provider; `GET /api/providers/:provider/capabilities`
returns one, or `400 UNSUPPORTED_PROVIDER` for a typo. The legacy alias is
`/:provider/capabilities` under the same mount.

## Inspecting a provider

All routes are under `/api/providers` and require the session token.

| Route | Answers |
| --- | --- |
| `GET /:provider/auth/status` | whether the provider has usable credentials |
| `GET /:provider/models` | the model catalog; `?refresh=1` forces rediscovery (`&profile=<id>` for agy) |
| `POST /:provider/models` | create a custom model row (only where `custom models` is ✓) |
| `PATCH`/`DELETE /:provider/models/:recordId` | edit or remove a custom row |
| `POST /:provider/models/:recordId/duplicate` | copy a custom row |
| `GET /:provider/skills`, `POST`, `DELETE /:directoryName` | the provider's skills directory |
| `GET /:provider/commands` | slash commands the provider reports |
| `GET /:provider/mcp/servers` | MCP servers the provider is configured with |
| `GET /:provider/approvals` | pending permission requests |

```bash
curl -fsS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:3001/api/providers/claude/auth/status
curl -fsS -H "Authorization: Bearer $TOKEN" 'http://127.0.0.1:3001/api/providers/claude/models?refresh=1'
```

`auth/status` reports credential presence; it does not spend a model call. `models?refresh=1` does
ask the agent (or its catalog source), so it can be slow and is not a health probe.

## Credentials and provider-owned files

Cloudpit does not store agent credentials in `auth.db`. Each provider keeps its own:

| Provider | Credential source |
| --- | --- |
| `claude` | the `claude` CLI's own login, or `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` in the process environment |
| `codex` | `CODEX_HOME` auth (or `OPENAI_API_KEY`) |
| `cursor` | the Cursor CLI login |
| `opencode` | the OpenCode CLI login |
| `codebuddy` | the CodeBuddy CLI login; third-party model rows come from the **user-level** `models.json` (a project-level file is not read) |
| `dsh` | the DSH profile/auth under `DSH_HOME` |
| `agy` | the agy OAuth token under `~/.gemini/antigravity-cli` |

The server process must run as the user that owns these files. A systemd unit that runs as a
different account will report every provider as unauthenticated.

## Provider-specific settings surfaces

Three providers mount their own settings pages; the settings module discovers them from the
registry, so no settings file names a provider:

- **agy** — the Gemini-compatible custom endpoint (base URL/model/key), stored in the Cloudpit
  config directory with its secrets, read at spawn time.
- **Codex** — the project-owned upstream provider registry
  (`~/.config/cloudpit/codex.settings.json`, secrets in `codex.secrets/`), plus the optional
  `codex.mcpGateway` block in the server settings file.
- **CodeBuddy** — its model catalog is read from the user-level `models.json`; the settings
  surface only reflects what the CLI owns.

Everything else lives in the agent's own config (Claude user settings, Codex `config.toml`,
OpenCode config, and so on). Cloudpit reads those; it does not rewrite them.

## Related pages

- [Configuration](./configuration.md) — `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, provider settings files.
- [API](./api.md) — the full route list.
- [Auth and access](../admin/auth-and-access.md) — the token these routes expect.
