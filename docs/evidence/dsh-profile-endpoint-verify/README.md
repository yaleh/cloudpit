# dsh-profile-endpoint-verify — real-app evidence

Date: 2026-12-12. Worktree: `task/dsh-profile-endpoint-verify` (commit with the
settings probe).

## What was run

The shipped server entry (`tsx server/index.ts` — the same composition root
`npm run server:dev` boots) against a private `HOME`, `CLOUDPIT_HOME`,
`DATABASE_PATH`, port and `DSH_HOME`. The shipped client bundle (the
`dist/` the main checkout already built; the worktree symlinked it for the run
and removed the link afterwards) was driven by Playwright through the standard
login form.

A local LiteLLM-shaped stand-in answered `GET /v1/models` with
`{data:[{id:"v4.1flash"}]}` and required `Authorization: Bearer <sentinel>`.
`readings.json` is the raw capture.

## Readings

| Step | Result |
| --- | --- |
| Pre-write `GET /api/settings/dsh/profile` | official profile, `deepseek-v4-flash`, no credential |
| Gateway saw during the correct save | exactly one `GET /v1/models`, `Authorization: Bearer <sentinel>` |
| `PUT` correct LiteLLM endpoint | 200; profile `http://127.0.0.1:15493/v1`, `v4.1flash` |
| `profile.json` re-read from disk | endpoint matches the reading (`diskMatchesReading=true`) |
| `appliedPatch` (read back from the stored document) | `llm-deepseek` baseURL/models + `acp` model = `v4.1flash` |
| `PUT` unreachable `http://127.0.0.1:1/v1` | **502 `DSH_ENDPOINT_UNREACHABLE`** with the visible message `…/v1/models could not be reached. Check the base URL and that the gateway is running.` |
| Profile after the refused save | revision unchanged; still the good gateway |
| `GET /api/providers/dsh/models` (no live `configOptions`) | `DEFAULT=v4.1flash`, option label `v4.1flash`, "Configured in this user’s DSH profile." |
| UI (Settings → Agents → DeepSeek → Models) | profile section ready; Model ID field reads `v4.1flash`; "API key is stored" |
| Key leakage | sentinel absent from the server log and from every recorded reading |

The model-catalog row is the exact data the composer renders before a live
`session/new` `configOptions` answer exists (production wiring:
`provider.routes.ts` passes the authenticated owner id into
`provider-models.service.getProviderModels`, and `DshProviderModels` falls back
to the persisted profile model). After a live answer, `recordConfigOptions`
replaces that fallback.

## Screenshots

- `01-chat-after-login.png` — the real app after the standard login form.
- `02-settings.png` — Settings opened from the sidebar.
- `03-dsh-profile-settings.png` — DeepSeek → Models: endpoint, `v4.1flash`,
  stored credential.
