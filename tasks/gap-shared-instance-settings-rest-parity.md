---
id: gap-shared-instance-settings-rest-parity
title: "Shared-instance Settings REST parity: personal self-service for every
  role, provider settings for Writer/Owner, instance settings for Owner, with a
  real router coverage test"
status: ready
labels:
  - gap
  - defect
  - shared-instance
  - security
  - auth
  - multi-user
  - settings
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-shared-instance-oauth-consent-and-app-surfaces-inventory
  - gap-shared-instance-settings-role-visibility
  - gap-shared-instance-client-endpoint-inventory-parity
---
## Proposal

Settings -> API silently loses personal functions in shared mode: `useCredentialsSettings` loads `/api/settings/access-tokens`, `/api/settings/oauth-tokens`, `/api/settings/credentials` and `/api/settings/mcp-gateway` in one `Promise.all`; an unclassified 403 is parsed as an empty list. The instance/provider settings tabs are also default-denied. This task classifies the remaining Settings REST surface with the confirmed policy.

POLICY (confirmed by the user):
- PERSONAL, every role (capability `personal.manage`, own account only): access tokens (list/issue/revoke), OAuth tokens (list; the OAuth grant/token rows are the sibling OAuth task's), credentials (list/create/delete/toggle), push (vapid public key read; subscribe/unsubscribe), mcp-gateway status read (`metadata.read`), mcp-audit read (`metadata.read`), user preferences (read/patch), onboarding complete, user git-config read/write, notification preferences. The existing `notificationPreferences.write` is reclassified from `message.write` to `personal.manage` so Reader can save its own preferences; `drafts.write` stays Writer.
- PROVIDER, Writer+Owner: codex model-providers/import/test and agy custom-endpoint/test. GET reads use `metadata.read`; writes/tests use `providers.manage`. The generic provider settings surfaces (`mountPath`, e.g. codebuddy) and dsh/inference/service-profiles follow the same policy and must be enumerated by a real settings router walk.
- INSTANCE, Owner (`settings.manage`): cockpit/session-start GET/PUT/PATCH, remote-access status/config/config-test/connect/poll/disconnect, diagnostics features/recent-failures/bundle/logs-sources/logs, system update/deploy (deploy-readiness GET `metadata.read`), plugin management (install/update/enable/uninstall), browser-use settings/runtime-install (status GET `metadata.read`; sessions policy recorded). Any GET that reveals a secret stays Owner-only.
- No mount-wide allow; every `operation=null` fallback stays. No project/session visibility ACL.

CONTRACT: add capability `personal.manage` (one line; `contract.ts` must stay <=260 by compacting an existing comment) and per-domain self-service operations (`personal.tokens.*`, `personal.credentials.*`, `personal.preferences.*`, `personal.push.*`). Move `notificationPreferences.write` to the self-service table with `readerWhitelisted: true` or point it at `personal.manage`; update the role-matrix tests.

INVENTORY STRUCTURE: use the sibling OAuth task's row-module pattern. Add `rest-inventory-settings.ts` and register it in `rest-inventory.groups.ts`; do not edit the main `rest-inventory.ts` table.

ROUTE COVERAGE: new server test `server/modules/settings/tests/shared-instance-settings-route-coverage.test.ts` mounts the real `createSettingsRouter` (stub service) and walks its router stack, including the real provider settings surfaces/mountPaths; every route must resolve to a non-null operation or an explicitly public/denied disposition. Negative control: a fixture surface with an unlisted route makes it red. This is the only reliable way to cover the generic provider surfaces.

## AC

- [x] AC1 contract: `personal.manage` is declared and held by all roles; the personal operations are catalogued; `notificationPreferences.write` is self-service/all roles (Reader PUT succeeds); `drafts.write` remains Writer. `contract.ts` <=260 and no ratchet baseline is raised.
- [x] AC2 rows: every personal route resolves to its named operation; every provider route resolves to `metadata.read`/`providers.manage`; every instance route resolves to `settings.manage`/`metadata.read`; all existing fallbacks remain and an adjacent unlisted route is still 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`.
- [x] AC3 role matrix over real HTTP (cookie + CSRF): Owner/Writer/Reader get 200 for personal reads and their own writes; Reader's notification-preferences PUT is 200; Writer's codex/agy provider writes are 200 and Reader's are 403; Owner's cockpit/remote-access/diagnostics/system/plugin/browser-use writes are 200 and Writer/Reader are 403. Config/credential responses contain no secret values.
- [x] AC4 generic settings coverage: the real settings router walk (including codebuddy/dsh/inference/service-profiles and current provider settings surfaces) reports zero unclassified routes; a fixture unclassified surface reds the test and restoring it greens. Record the enumerated route count and any explicitly denied shapes.
- [x] AC5 settings page smoke per role (isolated shared instance): the visible Settings surfaces from the sibling visibility task make their fetches and receive the role-appropriate status; personal lists are no longer silently empty for Owner/Writer/Reader. Record URLs/statuses; no `route-unclassified` for private personal/provider/Owner surfaces.
- [x] AC6 client-endpoint backlog: all settings entries are removed or carry an explicit hide/deny disposition; the client-endpoint coverage and structured deny logs stay green.
- [x] AC7 the new server test file is <=260 lines; the duration baseline row and quay-test-script count pin are updated; typecheck, lint and focused tests exit 0. Evidence from a newly built isolated shared instance; no production restart.

## DoD

In shared-instance mode the Settings -> API personal page works for every role (own tokens, credentials, notifications, preferences, push), provider settings work for Writer/Owner, and instance/security settings work for Owner; no visible section silently 403s. The policy is enforced by per-route inventory rows and a real settings-router coverage criterion, with no mount-wide allow and no project/session isolation.

## ADR-007

该轴仍暗,理由:本任务是 REST 授权分级（capability/operation 行 + 路由遍历判据），未引入新的跨包运行时依赖或循环边，故没有新增的 L_D/L_G 结构读数可记；架构棘轮基线未改动。

## Touches

- tasks/gap-shared-instance-settings-rest-parity.md
- server/modules/auth/index.ts
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/shared-instance/self-service-operations.ts
- server/modules/auth/shared-instance/rest-inventory-settings.ts (new)
- server/modules/auth/shared-instance/rest-inventory.groups.ts
- server/modules/auth/tests/shared-instance-contract.test.ts
- server/modules/auth/tests/shared-instance-default-deny.test.ts
- server/modules/auth/tests/shared-instance-reader.test.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- server/modules/auth/tests/shared-instance-writer.test.ts
- server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts
- server/modules/settings/tests/shared-instance-settings-route-coverage.test.ts (new)
- scripts/suite-duration-baseline.tsv
- server/shared/tests/quay-test-script.test.ts
- docs/security/shared-instance.md
- docs/security/shared-instance-audit.md
- e2e/shared-instance-multi-browser.spec.ts
