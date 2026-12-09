# agy cross-profile restore — isolated evidence probe

Repeatable evidence that one agy ACP conversation survives a **service-profile
change** (Google oauth-personal <-> ACP gateway) through the shipping
application's restore contract, plus the fail-closed and lifecycle rules that
must hold around it.

`docs/proposals/agy-provider-integration.md` §9 recorded NATIVE agy 1.5.26
behavior with a throwaway script. That is not proof of shipping-app behavior:
the app adds a persisted profile binding, a pre-launch profile/secret
validation, and a fail-closed restore rule. This probe re-runs the native
replay through those app rules and writes a sanitized report.

## Requirements

- `agy` **1.5.26** on `PATH` (or `--agy <path>`); the probe refuses another
  version unless `--agy-version` names it.
- A reachable **local** OpenAI-compatible gateway (`--gateway-url`, e.g.
  `http://127.0.0.1:26510`) and its API key (`--gateway-key-file`). The gateway
  catalog must advertise `v4.1flash`.
- For the Google arm, a readable agy OAuth token
  (`~/.gemini/antigravity-cli/antigravity-oauth-token` by default, or
  `--google-token-file`). The token is **copied** into the isolated data root;
  the source file is never modified.

Nothing here needs the app server, a database, or a browser. The probe writes
only under `--home` (default: a fresh `mkdtemp` directory) and the report path.

## Usage

```bash
# The gateway key is read from a FILE so it never appears in argv or `ps`.
umask 077
printf '%s\n' "$AGY_GATEWAY_KEY" > /tmp/agy-gateway.key
chmod 600 /tmp/agy-gateway.key

node experiments/agy-cross-profile-restore/probe.mjs --help
node experiments/agy-cross-profile-restore/probe.mjs --verify \
  --gateway-url http://127.0.0.1:26510 \
  --gateway-key-file /tmp/agy-gateway.key
node experiments/agy-cross-profile-restore/probe.mjs --negative-cases \
  --gateway-url http://127.0.0.1:26510 \
  --gateway-key-file /tmp/agy-gateway.key
node experiments/agy-cross-profile-restore/probe.mjs --lifecycle \
  --gateway-url http://127.0.0.1:26510 \
  --gateway-key-file /tmp/agy-gateway.key
```

Each mode exits `0` only when every assertion holds. A failing report is
printed to stderr and the process exits non-zero. The sanitized JSON report is
written to `<home>/agy-cross-profile-report.json` unless `--report` names a
path; `--json` also prints it on stdout.

`--help` never reads or prints a secret. The gateway key and the OAuth token
never appear in an ACP frame, on argv, in the report, or in console output; the
report sanitizer additionally redacts them defensively.

## What each mode proves

### `--verify` — both restore directions

For each direction the probe:

1. creates an app session under the source profile with **two turns**: a secret
   4-digit marker and a `run_command` tool round-trip (prior user, assistant and
   tool records);
2. closes the resident process, then changes the **persisted app row's**
   `serviceProfileId` (the explicit closed-host rebind the app permits);
3. restores the same `provider_session_id` with `session/load` under the target
   profile, asserts the prior user marker / assistant text / `run_command`
   record are replayed, selects the target model, and follows up with a marker
   question;
4. asserts the follow-up **recalls the marker without repeating the tool**, and
   that **no `session/new` was issued**.

The settings fixture deliberately lists a **dead** gateway profile first
(`gateway-other` → `http://127.0.0.1:9`), while the app row names
`gateway-local`. A restore that inferred the profile from Settings order would
fail; the report records `settingsFirstProfileId` vs `persistedProfileId` vs
`restoredProfileId`.

### `--negative-cases` — measured refusals

| case | expected |
| --- | --- |
| nonexistent `provider_session_id` | `-32002 Session not found`, **no `session/new`** |
| unknown target model at `session/set_model` | `-32602 Unknown model ID` |
| gateway URL/key absent (`AGY_ACP_ENABLE_GATEWAY_AUTH=1`, empty URL) | `-32602` |
| deleted/unknown profile | `AGY_SERVICE_PROFILE_UNKNOWN`, **no child spawned** |
| profile secret file missing | `AGY_SERVICE_PROFILE_SECRET_MISSING`, **no child spawned** |
| failed `session/load` | call sequence ends at `session/load` — no `session/new` |

### `--lifecycle` — plain Close and Force close

- **Plain Close** (no leases): the resident process group ends; the app row
  (provider session id, profile, history) is unchanged; a restart loads the same
  conversation.
- **Force close**: with a live `cron` lease, an unforced close is refused with
  `SESSION_HAS_ACTIVE_LEASES` and the process stays alive; `force: true`
  bypasses the lease gate, ends the process, and **does not rebind the profile**.
  A restart after the force close still replays the history and recalls the
  marker.

## Isolation

- The child always runs with `HOME=<isolated home>`; agy route variables
  (`AGY_LLM_GATEWAY_*`, `AGY_ACP_ENABLE_GATEWAY_AUTH`, `GEMINI_API_KEY`,
  `GOOGLE_GEMINI_BASE_URL`, `GOOGLE_API_KEY`) are scrubbed from the parent
  environment so the Google arm cannot silently become a gateway arm.
- `--data-dir` (default `<home>/.gemini/antigravity-cli`) is the only agy data
  root the child sees. A different path is linked at the location agy reads.
- The real agy data root is read only for the token. Its `conversations/`
  count is compared before and after; `isolation.realDataUntouched` records the
  result.

## Measured readings (2026-12-08, agy 1.5.26)

Gateway `http://127.0.0.1:26510` (local; 19-model catalog incl. `v4.1flash`),
isolated HOME under `/tmp`, real agy data root conversation count `100 → 100`.

`--verify`:

| direction | created | restored | selected model | recall | tools repeated | session/new |
| --- | --- | --- | --- | --- | --- | --- |
| Google → gateway | `gemini-4-hydrogen-high`, built-in catalog (4), `run_command` completed | user/assistant/tool replayed, gateway catalog (19) | `v4.1flash` | `7391` | 0 | 0 |
| gateway → Google | `v4.1flash`, gateway catalog (19), `run_command` completed | user/assistant/tool replayed, built-in catalog (4) | `gemini-4-hydrogen-high` | `4826` | 0 | 0 |

Restore call sequences: Google→gateway
`initialize, authenticate, session/load, session/set_model, session/prompt`;
gateway→Google `initialize, session/load, session/prompt` (Google authenticates
natively). `settingsFirstProfileId=gateway-other` (dead) in both rows.

`--negative-cases`: codes `-32002`, `-32602`, `-32602`; deleted profile and
missing secret refused before any spawn; failed load issued no `session/new`.

`--lifecycle`: plain close ended pid `1753051` with the binding unchanged;
force close refused the unforced close (`SESSION_HAS_ACTIVE_LEASES`, process
alive), then `force: true` ended pid `1753647`; the post-force restore replayed
the history and recalled `5164` with no `session/new` and no profile rebind.

## No fork fallback

Restore is `session/load` only. The harness implements and claims no
fork-based restore path (the task's AC greps for that verb and must find none).
