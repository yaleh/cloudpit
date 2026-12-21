---
id: gap-shared-instance-attachment-upload-rest-parity
title: "shared-instance: classify the composer attachment upload as a Writer
  operation"
status: ready
labels:
  - gap
  - defect
  - shared-instance
  - auth
  - security
parent: null
children: []
extra:
  schema: execution
  acceptance: bash scripts/test.sh --for-task
    gap-shared-instance-attachment-upload-rest-parity --allow-thin
---
## Proposal

On 2026-12-21 between 15:15 and 15:16 CST the running shared-instance UI (`SHARED_INSTANCE=1`, :3001) recorded six `[shared-instance] route-unclassified {"method":"POST","path":"/api/assets/files"}` lines while a user attached images to a new session. In `rest-inventory.ts` the `/api/assets` mount had only a `GET * -> transcripts.read` row and an `operation=null` catch-all, so `rest-gate.ts` refused the upload with 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED` before identity or CSRF. The composer then interpolated the structured `{ error: { code, message } }` body as `Failed to upload files: [object Object]`.

Classify exactly `POST /api/assets/files` as a Writer operation (`attachments.upload`, capability `message.write`, surface `rest`), keep the mount's default-deny catch-all, and make the client upload reader use the structured message (or the HTTP status) so later refusals stay legible. Do not classify `/api/assets/images` and do not widen the mount.

## AC

- [x] AC1 The inventory matcher classifies only the composer upload: `matchRestRoute('POST','/api/assets/files')` -> `attachments.upload` (class write, surface rest); `/api/assets/images` and `/api/assets/files/extra` still match the `operation=null` catch-all. Direct gate reading: reader false `reader-not-whitelisted`; writer true `allowed`; owner true `allowed`.
- [x] AC2 Real-HTTP role matrix at the request boundary: `shared-instance-rest.test.ts` mounts the shipped gate and asserts Writer/Owner reach the handler and Reader is refused 403 before it; `shared-instance-contract.test.ts` pins the catalog at 70 operations; `shared-instance-client-endpoint-coverage.test.ts` removes the old `deny` backlog entry and passes.
- [x] AC3 The client reader throws `Forbidden` for a structured refusal, keeps the legacy string envelope, and falls back to `Upload failed (HTTP <status>)`; `attachmentUploadError.test.ts` passes 3/3.
- [x] AC4 Live negative controls on :3001: `POST /api/assets/files` with no credential answers 401 `SHARED_INSTANCE_UNAUTHENTICATED` (not 403 `ROUTE_UNCLASSIFIED`), while `POST /api/assets/images` and `POST /api/assets/files/extra` both answer 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`; no new `route-unclassified` line for `/api/assets/files` appears after the 15:32:24 restart.
- [x] AC5 Source and build provenance: `contract.ts` and `rest-inventory.ts` stay at 260 lines; `npm run typecheck` exit 0; `npm run lint` exit 0 with zero `: error ` lines; `server/shared/tests/architecture-ratchet.test.ts` passes; both build-info files record gitSha `9bb7cbf99`.
- [x] AC6 Scoped self-test: `bash scripts/test.sh --for-task gap-shared-instance-attachment-upload-rest-parity --allow-thin` exits 0 once this task exists.

## DoD

The composer's attachment upload is authorized for Writer/Owner and refused for Reader by the same one gate, with the mount's default-deny tail intact, and a refusal is shown as the server's message rather than `[object Object]`. Evidence is the real-HTTP role matrix plus the live deployed probe, not merely a non-null inventory row.

## Touches

- tasks/gap-shared-instance-attachment-upload-rest-parity.md
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/shared-instance/rest-inventory.ts
- server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts
- server/modules/auth/tests/shared-instance-contract.test.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- src/modules/chat-composer/hooks/attachments/useAttachmentState.ts
- src/modules/chat-composer/tests/attachmentUploadError.test.ts (new)

## Evidence

Root cause reading (server.log, UTC): `2026-12-21T07:15:29.945Z`, `07:15:59.279Z`, `07:16:06.282Z`, `07:16:56.641Z` (and two more) each `[shared-instance] route-unclassified {"method":"POST","path":"/api/assets/files"}`; CST 15:15-15:16 on 2026-12-21.

Matching reading after the fix:
```
/api/assets/files       -> /api/assets POST /^\/files\/?$/ operation=attachments.upload
/api/assets/images      -> /api/assets * /^\/.*$/ operation=null
/api/assets/files/extra -> /api/assets * /^\/.*$/ operation=null
rule: { operation: 'attachments.upload', class: 'write', surface: 'rest' }
reader false reader-not-whitelisted
writer true allowed
owner true allowed
```

Focused suites (`bash scripts/test.sh` over the five shared-instance files): `# tests 5 / # pass 5 / # fail 0` — `shared-instance-rest.test.ts`, `shared-instance-contract.test.ts`, `shared-instance-client-endpoint-coverage.test.ts`, `shared-instance-default-deny.test.ts`, `shared-instance-route-coverage.test.ts`. New client test: `npx vitest run src/modules/chat-composer/tests/attachmentUploadError.test.ts` -> 3/3 pass. `npm run typecheck` exit 0. `npm run lint` exit 0, `: error ` count 0. `server/shared/tests/architecture-ratchet.test.ts` 1/1 pass; both edited source files measure 260 lines.

Live deployed readings (:3001, pid 1107975 started 2026-12-21 15:32:24; build-info now gitSha 9bb7cbf99):
- `POST /api/assets/files` no credential -> HTTP 401 `{"success":false,"error":{"code":"SHARED_INSTANCE_UNAUTHENTICATED","message":"Authentication required"}}`
- `POST /api/assets/images` -> HTTP 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`
- `POST /api/assets/files/extra` -> HTTP 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`
- Served SPA references `assets/index-EMrPlAbO.js`, which contains the new `Upload failed (HTTP` text.

Commit: `9bb7cbf9998dc9482b5642b30f619f12b391ed66` (`fix(shared-instance): allow writer attachment uploads and name refusals`).

Known limitation, stated rather than hidden: no real credentialed file upload was replayed in the live browser because this session has no login credential; the Writer/Owner path is proven by the real-HTTP role matrix that reaches the mounted handler, and the real multer handler itself was not changed.

- AC6 scoped self-test: `bash scripts/test.sh --for-task gap-shared-instance-attachment-upload-rest-parity --allow-thin` -> exit 0, `# tests 4 / # pass 4 / # fail 0` (shared-instance-rest, shared-instance-contract, shared-instance-client-endpoint-coverage, attachmentUploadError), run 2026-12-21 16:10 CST on tree 9bb7cbf99.