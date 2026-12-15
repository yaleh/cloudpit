# THSR-006 — Shared inference profiles; THSR and reply-suggestions through llm-gateway

- task: `THSR-006`
- branch: `task/THSR-006`, cut from `develop` at worktree creation (fork-point PASS)
- scope: a first-class shared inference profile layer above `llm-gateway`; THSR production
  generation moved in-process; reply-suggestions and THSR resolve the gateway from one source.

## What shipped

### Shared inference layer (`server/modules/llm-gateway/inference-*.ts`)

- `InferenceProfile` — immutable value object: `id`, `protocol`, `baseUrl`, `model`, credential
  reference (`apiKeyFile`/`apiKeyVar`), `authScheme`, `timeoutMs`, `maxOutputTokens`,
  `temperature`, `budget` (calls/minute, calls/day, output-token ceiling per run) and
  `capabilities` (`structuredOutput` = `json-schema` | `json-mode` | `prompt-only`,
  `maxContextTokens`, `maxOutputTokens`, `longInput`). Exposes `hasCapability()`,
  `checkRequest()` (capability refusals before any upstream call), `withOverrides()` and
  `toProvenance()`; the key is opaque and never appears in provenance or `JSON.stringify`.
- `InferenceProfileRegistry` — validates `inference-settings/v1`, resolves by id, applies the
  documented precedence (explicit `INFERENCE_SETTINGS_PATH` > legacy reply-suggestions gateway
  fields as `default` > none), and fails closed with stable codes. The legacy flat reader lives
  in `inference-legacy-gateway.ts` (one implementation, also published to reply-suggestions).
- `GatewayInferenceClient` — wraps `completeLlm`; `complete(profileId, request, overrides)` checks
  capabilities and budget, sends exactly one completion and returns text/usage/stop/provenance.
  It owns no process, session or transcript.
- `InferenceBudgetGuard` — sliding one-minute / one-day call windows and a per-run output-token
  ceiling; `assertAllowed` refuses before the upstream seam.
- `InferenceError` — stable codes: `profile-not-found`, `profile-invalid`, `profile-unconfigured`,
  `capability-missing`, `budget-exceeded`, `upstream-timeout|http|network|parse|shape`.

**Directory choice (no ratchet weakened).** AC-394's `directoryManifest` pins every directory and
rejects a brand-new non-leaf directory unless the ratchet files themselves are edited. A new
`server/modules/inference/` would import `llm-gateway` and be imported by `reply-suggestions` and
`quay`, so it would red the leaf rule; blessing it by editing the committed manifest is exactly the
ratchet edit the task forbids. The Plan's sanctioned fallback was therefore used: the classes live
under the existing `server/modules/llm-gateway/inference-*.ts` leaf.

### Settings contract

- `config/inference.settings.example.json` (new): `profiles.default` and `profiles.task-history`.
  Feature blocks name a profile and keep only feature knobs. Default path
  `~/.config/cloudpit/inference.settings.json`, env `INFERENCE_SETTINGS_PATH`.
- `config/task-history-report.settings.json` (v2): `{ profile, model?, budget?, batchSize,
  maxSectionChars }`. The v1 command-provider document is refused in production
  (`profile-unconfigured`, detail `retired-command-provider`); it remains readable by the offline
  scripts.
- reply-suggestions: when the shared document exists, its `default` profile supplies
  protocol/baseUrl/model/authScheme/timeout/key; the flat fields remain the documented legacy
  fallback. A malformed shared document fails closed and never silently reverts.

### Wire hint

`LlmWireOptions.responseFormat: 'json'` was added. The OpenAI strategy emits
`response_format: { type: 'json_object' }`; the Anthropic strategy appends the JSON-only
instruction to its system turn (the dialect's supported form). A `prompt-only` profile sends no
wire hint: the client appends the instruction and the existing report validator remains the gate.

### In-process generation (`server/modules/quay/task-history-generation.*.ts`)

`TaskHistoryGenerationService` runs snapshot → freeze → generate through the shared
`InferenceClient` → schema validation → claim validation/judgments → atomic install, in the server
process. The pure stages come from `shared/task-history/pipeline.js`, which re-exports the same
functions the offline CLI uses (one implementation, no copy). The refresh service no longer spawns
`scripts/task-history-refresh.mjs`; it keeps the 202/409 single-flight, the cross-process lock,
stale-lock recovery, failed-run `run.json`, and last-success preservation. Reference
`file:///data/home/yale/work/claudecodeui-worktrees/THSR-006/scripts/task-history-provider.mjs`
is now test/replay only; `task-history-refresh.mjs` documents itself as the offline entrypoint.

### Report provenance

`provider` now records `profile` and `protocol` (and `command` is optional), so a report carries
profile id + model + dialect. Prompt/schema versions were already top-level report fields. The
schema, validator and this evidence changed together. No secret, key file or settings path is
exposed in the report, API or UI.

### Panel

`inference-profile-unconfigured` is surfaced by its typed equivalent `profile-unconfigured` with an
actionable sentence ("Add a `profiles.task-history` entry…"); `profile-not-found`,
`profile-invalid`, `capability-missing`, `budget-exceeded` and `upstream-*` map to their own
guidance. The Generate/Regenerate button, the 409 in-flight state and the failed-preserve-last-
success banner are unchanged.

## Verification (executed on this worktree)

1. `npm run typecheck` → **exit 0** (root + server + scripts).

2. Shared inference criteria —
   `npx tsx --tsconfig server/tsconfig.json --test server/modules/llm-gateway/tests/inference-profile.test.ts server/modules/llm-gateway/tests/inference-client.test.ts server/modules/llm-gateway/tests/inference-budget-guard.test.ts`
   → **13 pass / 0 fail** (document validation, precedence, capability refusals before upstream,
   prompt-only fallback, budget windows, transport mapping, key opacity).

3. Server criteria —
   `npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/task-history-report.test.ts server/modules/quay/tests/task-history-report.refresh.test.ts server/modules/quay/tests/task-history-generation.test.ts server/modules/reply-suggestions/tests/reply-suggestions-settings.test.ts`
   → **41 pass / 0 fail** (in-process success installs report/judgments/run-record with profile
   provenance; task store byte-identical; no child-process import/spawn in the generation path;
   unconfigured profile fails closed; 202/409; failed-run preservation; legacy fallback and the
   shared-profile override).

4. Scripts (offline CLI compatibility) —
   `node --test scripts/task-history-refresh.test.mjs scripts/task-history-report.test.mjs scripts/task-history-validation.test.mjs`
   → **36 pass / 0 fail** (the command-provider replay path and the committed evidence still
   reproduce).

5. Frontend —
   `npx vitest run src/modules/quay/tests/taskHistoryReport.test.tsx`
   → **11 pass / 0 fail** (including the new `profile-unconfigured` actionable-failure arm).

6. Real browser + real server —
   `npx playwright test e2e/cockpit-task-history-report.spec.ts --reporter=line`
   → **8 passed (49.0s)**, under the 55s one-file ceiling. Fixtures use the real server, a fake
   OpenAI-compatible completion endpoint configured only through the shared inference document,
   and per-project v2 feature settings. Arms:
   - click Generate → `Generating…` → second POST **409** `generation-in-flight` → panel reloads
     itself to `fresh`/`Regenerate`; the installed `run.json` records
     `provider.kind="inference-profile"`, `profile="task-history"`, `protocol="openai"`, the feature
     model; `report.json`, `judgments.json`, `run-record.json` are installed; `tasks/` hash
     unchanged (`generation-fresh.png`).
   - forced HTTP 500 → `upstream-http` with guidance, old report preserved
     (`generation-failed.png`).
   - forced `profile-unconfigured` (shared document temporarily absent), `capability-missing`
     (feature output ceiling above the profile), `budget-exceeded` (per-run token ceiling 1): each
     code + actionable guidance is shown while the last successful report stays visible
     (`generation-refusals.png`); the unconfigured failure text contains no `.json` path.

   Screenshots and the UI-scenario report are committed under `screenshots/` and
   `ui-scenario-report.json`; `startup-evidence.json` records zero page/console errors and zero
   request failures.

7. Ratchets —
   `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts server/shared/tests/shared-domain-boundary.test.ts`
   → **47 pass / 0 fail**.
   - `lineBudget total=314703 pinned=314730 newFileLimit=260` (fell; every new file ≤ 260 lines).
   - `scope=server files=921 edges=3763 cycles=0 maxScc=1`; `scope=src cycles=0`;
     `scope=shared cycles=0`. No new module directory, no unresolved-internal or non-literal
     dynamic increase.

8. ADR-007 readings (recorded in the task body):
   - `- L_G server-import-cycle-budget: cycles=0 maxScc=1`
   - `- L_D architecture-lineBudget: total=314703 pinned=314730`

## Deliberate non-goals

- No UI inference-settings editor.
- No automatic generation on board open.
- No new inference vendor: the two existing wire dialects only.
- `tasks/` is read-only throughout; generation writes only
  `<project>/.quay/task-history-reports/`.
