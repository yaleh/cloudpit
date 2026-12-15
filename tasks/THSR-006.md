---
id: THSR-006
title: "Shared inference profiles: route THSR and reply-suggestions through
  llm-gateway"
status: ready
labels:
  - feature
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on:
  - THSR-005
---
## Proposal

THSR-005 made the report generation button work, but its production default is `scripts/task-history-provider.mjs` driving `codex exec`. That path creates a coding-agent CLI invocation and a transcript outside Cloudpit's existing inference abstraction, and it duplicates a provider configuration channel. Cloudpit already has the right transport for one-shot inference: `server/modules/llm-gateway` (`completeLlm`) speaks Anthropic Messages and OpenAI Chat Completions over plain HTTP, with no session, transcript or host process. What is missing is a first-class inference profile layer above that transport. Today the de facto configuration is the reply-suggestions settings file, which other features merge; it is owned by one UI feature, defaults to a 5 s timeout and 2 000 output tokens, and has no profile/capability/budget model.

This task extracts a shared inference layer with named profiles (at least `default` and `task-history`), moves THSR's generation stage into the server process so it calls `completeLlm` directly, and makes reply-suggestions and THSR resolve their provider from the same settings. The design must be object-oriented: explicit value objects, interfaces and composed classes, not free functions with optional configuration bags. OOP is the required shape of the abstraction (immutable profile value object, registry, client interface + gateway implementation, budget guard, typed errors, feature adapters as classes). It is not enough to add another flat settings reader.

## Plan

1. Add a shared inference profile layer above `llm-gateway`. At minimum:
   - `InferenceProfile` — an immutable value object carrying `id`, `protocol`, `baseUrl`, `model`, credential reference (`apiKeyFile`/`apiKeyVar`, never a plaintext key in the document), `authScheme`, `timeoutMs`, `maxOutputTokens`, `temperature`, `budget` (per-minute calls, per-day calls, per-run output-token ceiling) and `capabilities` (structured output mode — `json-schema` | `json-mode` | `prompt-only` — max context tokens, max output tokens, long-input support). It must expose explicit `hasCapability()` / `checkRequest()` methods and a `toProvenance()` that never reveals the key.
   - `InferenceProfileRegistry` — loads and validates the profile document, resolves by id, applies documented precedence (explicit `INFERENCE_SETTINGS_PATH` file > legacy reply-suggestions gateway fields as the `default` profile > no profile), and returns typed errors rather than throwing from import time. Invalid/unknown profiles fail closed.
   - `InferenceClient` interface + `GatewayInferenceClient` implementation — wraps `completeLlm`; `complete(profileId, request)` checks capabilities and budget, sends one completion, and returns text, usage, stop reason and provenance. It must not own a process or a coding-agent session.
   - `InferenceBudgetGuard` — per-profile sliding-window call budget and per-run token ceiling; over-budget returns a typed refusal before any upstream call.
   - Typed `InferenceError` hierarchy with stable codes (profile-not-found, profile-invalid, profile-unconfigured, capability-missing, budget-exceeded, upstream-*).
   - Place it under `server/modules/inference/` (new module) unless the architecture ratchet forbids a new module directory; in that case land the same classes under `server/modules/llm-gateway/inference-*.ts` and state the reason in evidence. Do not weaken a ratchet to make room.
2. Define the settings contract: `config/inference.settings.example.json` (new) with `profiles.default` and `profiles.task-history`; default path `~/.config/cloudpit/inference.settings.json`; env `INFERENCE_SETTINGS_PATH`. Feature blocks name a profile (`profile: "default"` / `"task-history"`) and keep only feature-specific knobs (enable switch, model override, feature budget). No second copy of baseUrl/model/key/timeout. Legacy `reply-suggestions.settings.json` gateway fields remain readable as the `default` fallback with documented precedence; no operator file is silently rewritten. `task-history-report.settings.json` is retired from production (a test fixture may keep the recorded provider for offline replay).
3. Extend the wire request only where THSR needs it: add a structured-output hint (`responseFormat` / equivalent) to `LlmWireOptions` and have the Anthropic/OpenAI strategies emit the dialect's supported form; when a profile's capability is `prompt-only`, the client falls back to the prompt and the existing report validator. The gateway remains the only HTTP transport; no second completion implementation.
4. Move THSR generation into the server process. Introduce a server-side `TaskHistoryGenerationService` that runs snapshot → freeze → generate → validate → install in-process, with the model-calling generate step injected as the shared `InferenceClient` using the `task-history` profile. The pure stage functions must have one implementation shared with the CLI (extract them into a server-owned module or a shared dependency-free leaf; do not copy them). The existing `scripts/task-history-refresh.mjs` and `scripts/task-history-report.mjs` remain available for offline replay and evidence, but production generation must not spawn a child process or `codex exec`. `scripts/task-history-provider.mjs` stops being the production default; keep it only if a test/replay fixture still needs the command-provider contract.
5. Rewire the refresh service and routes: `POST /api/quay/:projectId/task-history-report/refresh` still returns 202 before work and 409 for a second trigger; the job now runs in-process with the shared generation service. Preserve atomic install, failed-run `run.json`, last-success preservation and stale-lock recovery. Do not grow `server/modules/quay/quay.routes.ts` past its pin; compose the new service through the existing registration seam. Surface `inference-profile-unconfigured` (or the typed equivalent) to the panel without exposing a file path or secret; the existing failure banner should show the stable reason.
6. Wire reply-suggestions, session digest, counter-voice and Cockpit brief to the shared profile layer where they already share the gateway; at minimum reply-suggestions and THSR must use one inference provider settings source. Feature modules keep their own switches and budgets, but gateway fields come from the profile. Preserve current behavior when only the legacy reply-suggestions file exists.
7. Tests and evidence: unit tests for profile parsing/validation/precedence/capabilities/budget; reply-suggestions compatibility tests; THSR in-process generation tests with an injected fake `InferenceClient` (assert no child process and no `codex exec`); refresh route success/failure/409/stale-lock; real browser e2e with a fake completion provider configured through the shared settings; typecheck and the relevant architecture/cycle ratchets. Add any new server test file to `scripts/suite-duration-baseline.tsv` and declare it in Touches. Commit evidence under `docs/evidence/THSR-006/`.

## Design constraints

- OOP, explicitly: `InferenceProfile` value object, `InferenceProfileRegistry` class, `InferenceClient` interface with a `GatewayInferenceClient` implementation, `InferenceBudgetGuard` class, typed `InferenceError` subclasses/codes, and feature adapters as classes. Constructor injection; no `any`; no optional-bag config objects passed through the stack; no duplicate settings readers.
- The credential is opaque: a key file path is in the document, the resolved secret stays in memory, and no error/log/provenance carries it.
- Files stay under the repository's 260-line ceiling; split by responsibility rather than growing pinned files. Run the ratchets and report any pre-existing red separately from this task's own readings.
- The report schema is not changed unless a provenance field is genuinely needed; if it changes, update the schema, validator and evidence together.

## AC

- [x] A shared inference layer exists with at least `default` and `task-history` named profiles. Each profile carries protocol, baseUrl, model, credential reference, timeout, max output tokens, temperature, budget and capability declarations; the registry validates them and fails closed with a stable typed code for a missing, unknown or invalid profile.
- [x] reply-suggestions and THSR resolve their inference provider from the same settings source. No second copy of protocol/baseUrl/model/key/timeout exists in a feature settings file; a legacy reply-suggestions gateway file still works through the documented `default` fallback.
- [x] THSR production generation runs in the server process and calls `llm-gateway`/`completeLlm` through the shared `InferenceClient`. The `codex exec` command-provider path is removed from production; a child process is not spawned for the model call, and no coding-agent session or transcript is created by report generation.
- [x] The `task-history` profile's capability checks are enforced before an upstream call: structured-output mode is selected per capability, prompt-only falls back to the prompt plus the existing report validator, and a profile lacking a required capability is refused with a stable reason. The parsed report is always validated before install.
- [x] Profile budgets are enforced per profile (calls per window and per-run output-token ceiling); over-budget is refused with a stable reason and makes no upstream call. Failure preserves the last successful report and writes a failed run manifest.
- [x] Report provenance records profile id, provider/model, protocol, prompt version and schema version from the resolved profile; no secret or settings file path is exposed in the API, UI or report.
- [x] The panel surfaces `inference-profile-unconfigured` (or the typed equivalent) as an actionable failure, not a raw settings-file name; the Generate/Regenerate button and the existing failed-preserve-last-success behavior continue to work.
- [x] Focused unit/server/frontend tests and a real-browser e2e prove: shared-profile resolution, legacy fallback, capability/budget refusals, in-process generation, no child model process, refresh 202/409, failed-run preservation, and click → fresh. `npm run typecheck` and the relevant architecture/cycle ratchets pass (report any pre-existing red separately).

## DoD

Configure only the shared inference settings (or the legacy reply-suggestions fallback) and click Generate in a running Cloudpit instance. Show the report being produced by the in-process `InferenceClient` with `task-history` profile provenance, no `codex exec` child and no new coding-agent session/transcript; show the run directory on disk. Force `profile-unconfigured`, `capability-missing` and `budget-exceeded` and show each stable reason in the panel while the old report stays visible; show the 409 single-flight path. Run the focused tests, e2e, typecheck and ratchets and record commands, exit codes and pass counts in `docs/evidence/THSR-006/README.md`. Prove `tasks/` is byte-identical before and after generation. No report schema change unless justified, no automatic generation on board open, no new inference vendor beyond the existing two wire dialects, and no UI settings editor in this task.

## Evidence

`docs/evidence/THSR-006/README.md` records every command, exit code, pass count and screenshot.

## ADR-007 暗轴记录

- L_G server-import-cycle-budget: cycles=0 maxScc=1
- L_D architecture-lineBudget: total=314703 pinned=314730

## Touches

- tasks/THSR-006.md
- docs/evidence/THSR-006/ (new)
- config/inference.settings.example.json (new)
- config/reply-suggestions.settings.example.json
- config/task-history-report.settings.json
- e2e/cockpit-task-history-report.spec.ts
- scripts/suite-duration-baseline.tsv
- scripts/task-history-refresh.mjs
- scripts/task-history-refresh.test.mjs
- scripts/task-history-report.mjs
- scripts/task-history-report.schema.json
- scripts/task-history-provider.mjs
- shared/task-history/pipeline.js (new)
- server/modules/llm-gateway/index.ts
- server/modules/llm-gateway/inference-budget-guard.ts (new)
- server/modules/llm-gateway/inference-client.ts (new)
- server/modules/llm-gateway/inference-errors.ts (new)
- server/modules/llm-gateway/inference-legacy-gateway.ts (new)
- server/modules/llm-gateway/inference-profile-registry.ts (new)
- server/modules/llm-gateway/inference-profile.ts (new)
- server/modules/llm-gateway/inference-types.ts (new)
- server/modules/llm-gateway/llm-client.ts
- server/modules/llm-gateway/llm-protocols.ts
- server/modules/llm-gateway/tests/inference-budget-guard.test.ts (new)
- server/modules/llm-gateway/tests/inference-client.test.ts (new)
- server/modules/llm-gateway/tests/inference-profile.test.ts (new)
- server/modules/reply-suggestions/reply-suggestions-client.ts
- server/modules/reply-suggestions/reply-suggestions-settings.ts
- server/modules/reply-suggestions/reply-suggestions.module.ts
- server/modules/reply-suggestions/tests/reply-suggestions-settings.test.ts
- server/modules/quay/quay.routes.ts
- server/modules/quay/task-history-generation.model.ts (new)
- server/modules/quay/task-history-generation.service.ts (new)
- server/modules/quay/task-history-generation.settings.ts (new)
- server/modules/quay/task-history-report.refresh.service.ts
- server/modules/quay/tests/task-history-generation.test.ts (new)
- server/modules/quay/tests/task-history-report.refresh.test.ts
- server/http-routes-wiring.ts
- src/modules/quay/TaskHistoryReport.tsx
- src/modules/quay/tests/taskHistoryReport.test.tsx
- src/modules/quay/useTaskHistoryReport.ts
- src/shared/api/client.ts