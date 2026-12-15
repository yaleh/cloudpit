---
id: THSR-007
title: "Inference settings API: read/write, defaults, legacy import, profile test"
status: ready
labels:
  - feature
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on:
  - THSR-006
---
## Proposal

THSR-006 built the shared inference profile layer (`InferenceProfile`, `InferenceProfileRegistry`, `GatewayInferenceClient`), but the only way to create `~/.config/cloudpit/inference.settings.json` is still manual. That is why the running Cockpit currently fails closed with `profile-unconfigured`: the runtime is ready, the document is absent. This task adds the backend half of Settings -> Inference: a settings service and HTTP surface that read and write that document with revision safety, validate through the SAME runtime profile rules, import the legacy reply-suggestions gateway as the `default` profile, produce a ready-to-save `default` + `task-history` draft, write a key file write-only, and test one profile without ever returning the secret. No UI is included.

## Plan

1. Add `server/modules/llm-gateway/inference-settings.service.ts` (same leaf; do not create a new module directory unless the architecture ratchet explicitly permits it) with object-oriented composition:
   - `InferenceSettingsStore` (or equivalent class): read the document, return `{ revision, profiles, source: 'file'|'legacy'|'none', warnings, legacy }`; every profile exposes a credential reading `{ set, masked }` and never the key. Revision is a content hash.
   - Write path: accept `{ expectedRevision, profiles }`; validate every profile with the SAME `InferenceProfile`/registry rules the runtime uses (no second validator); reject unknown fields and invalid values with stable codes; prove the revision BEFORE any write; write atomically with directory 0700 and file 0600; return the new reading and revision. A stale revision is a readable 409, never an overwrite and never a partial file.
   - Initial drafts: `source: 'defaults'` returns `default` + `task-history` profiles (task-history has larger timeout/output, a report budget and long-input/structured-output capabilities); `source: 'legacy'` maps a complete legacy reply-suggestions gateway to `default`. This endpoint only returns a draft; nothing is written until the caller PUTs it.
   - Secret write: a profile draft may carry a write-only `secret`; a non-blank value writes `~/.config/cloudpit/inference-keys/<id>.key` (0600) and stores `apiKeyFile`; a blank value keeps the existing file; GET never returns the secret.
   - Test: one small completion through `GatewayInferenceClient` for a draft or stored profile; return profile id, protocol, model, latency, stop reason and usage; map failures to the existing typed `InferenceError` codes; never return the key, key path or settings path in an error.
2. Add routes under `/api/settings/inference` (authenticated like the other settings routes): `GET /`, `PUT /` (accept `expectedRevision` in the body or `If-Match`; set `ETag` to the new revision), `POST /initial-draft` (`{ source: 'defaults'|'legacy' }`), `POST /test` (`{ profileId }` or a draft profile). Mount through `server/modules/settings/settings.routes.ts` or a dedicated router; do not grow a pinned oversize file past its baseline.
3. Preserve the documented precedence: explicit `INFERENCE_SETTINGS_PATH` > shared document > legacy reply-suggestions gateway as `default` > none. The settings service must report which source is in effect and must not silently migrate or rewrite the legacy file.
4. Tests: GET empty; PUT create; revision conflict 409; invalid/unknown field; secret write, keep-on-blank and redaction; legacy import draft; defaults draft; test endpoint with a fake completion (no real model); no key/settings path in any response; atomic write and file modes. Add any new server test file to `scripts/suite-duration-baseline.tsv` and declare it in Touches.
5. Commit evidence under `docs/evidence/THSR-007/` with exact commands and readings.

## AC

- [x] `GET /api/settings/inference` returns source, revision, profiles, warnings and the legacy reading; every credential is `{ set, masked }` and no plaintext key appears anywhere in the response.
- [x] `PUT /api/settings/inference` validates every profile with the runtime's own `InferenceProfile` rules, rejects unknown/invalid fields, proves `expectedRevision`/`If-Match`, writes atomically (directory 0700, file 0600), returns the new reading + revision, and answers 409 on a stale revision without touching the file.
- [x] `POST /initial-draft` with `source: "defaults"` returns `default` + `task-history` drafts with the intended timeout/output/budget/capability differences; with `source: "legacy"` it maps a complete legacy reply-suggestions gateway to `default`; neither call writes the document.
- [x] `POST /test` performs exactly one completion through the shared `GatewayInferenceClient`, returns profile/model/protocol/latency/stop/usage, and returns a stable typed code on failure; it never returns the key or a settings/key-file path and writes no report, task or session.
- [x] A non-blank write-only `secret` creates a 0600 key file and records its path; a blank save keeps the existing secret; a GET never reveals the secret and reports only whether one is set.
- [x] The service reuses the runtime profile validator and registry; there is no second copy of profile parsing/validation logic.
- [x] Focused service/route tests pass; typecheck and the relevant architecture/import-cycle ratchets pass; a new server test file is present in `scripts/suite-duration-baseline.tsv`.

## DoD

Against a temporary HOME with an explicit `INFERENCE_SETTINGS_PATH`, demonstrate: empty GET -> initial-draft defaults -> PUT -> GET; initial-draft legacy -> PUT; a stale-revision 409; an invalid/unknown-field refusal; a write-only secret that appears only as `{set, masked}` afterwards; and a `POST /test` against a fake completion endpoint. Record commands, exit codes and response readings in `docs/evidence/THSR-007/README.md`. Prove the task store is byte-identical before and after and that no secret appears in any committed artifact. No UI work, no automatic file creation on read, no silent legacy rewrite.

## Touches

- tasks/THSR-007.md
- docs/evidence/THSR-007/ (new)
- config/inference.settings.example.json
- scripts/suite-duration-baseline.tsv
- server/modules/llm-gateway/index.ts
- server/modules/llm-gateway/inference-settings.service.ts (new)
- server/modules/llm-gateway/inference-settings.profiles.ts (new)
- server/modules/llm-gateway/inference-settings.types.ts (new)
- server/modules/llm-gateway/inference-settings.routes.ts (new)
- server/modules/llm-gateway/inference-settings.secrets.ts (new)
- server/modules/llm-gateway/tests/inference-settings.test.ts (new)
- server/modules/settings/settings.routes.ts
- server/shared/settings-file.ts

## ADR-007 暗轴记录

The dependency-direction axes are measured by the committed `server-import-cycle-budget` and `architecture-ratchet` criteria, both green on this tree.

- L_G directorySccs=0
- L_D sharedToModuleEdges=0
