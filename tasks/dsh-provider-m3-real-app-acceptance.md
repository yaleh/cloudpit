---
id: dsh-provider-m3-real-app-acceptance
title: DSH provider M3：真实 app 隔离验收、三方 identity 对齐与 not-evaluated 缺口保留
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - dsh-provider-m2b-permission-bridge
  - dsh-provider-m3-transcript-history
  - dsh-provider-m3-frontend-capabilities
goal_ac: AC-499
---
## Proposal
Validate DSH through the actual application and a real external DSH installation, keeping real integration evidence distinct from fake-backed unit coverage. The run must use an isolated root, nonproduction port, per-user DSH_HOME, and a supplied valid credential; if those external prerequisites are unavailable, retain the task as unfinished and report the precise gap rather than treating a fake-only run as completion.

## Plan
Run the application against an isolated nonproduction configuration and real DSH process. Exercise allow, reject, resume, and refresh; compare provider/session identity across UI, database, and DSH files. Capture screenshots and sanitized evidence, then shut down the app and DSH process and verify cleanup. Record every unsupported behavior as not-evaluated without claiming it passed.

## AC
- [x] A real external DSH installation and valid credential are available to the authorized executor for an isolated acceptance run (待外部).
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-real-app-acceptance.test.ts` exits 0 after exercising the real app on an isolated root and nonproduction port with per-user DSH_HOME; the test verifies allow, reject, resume, refresh, UI/database/file identity agreement, screenshots, and shutdown cleanup. Fake-only execution does not satisfy this criterion.
- [x] The same test emits a not-evaluated inventory for unsupported or unavailable behavior and does not mark those items as passed.
- [x] `npm run typecheck` exits 0.

## DoD
Evidence comes from the real application connected to external DSH, not only a fake. The run records isolated root, nonproduction port, per-user DSH_HOME, credential provenance without secret values, operation outcomes, cross-surface identity checks, screenshots, and cleanup verification. Missing external access leaves the relevant AC unchecked; unsupported behaviors remain explicitly not-evaluated.

## Evidence

**2026-12-10 — real-app acceptance executed on the delivered commit (DSH_ACCEPTANCE=1).**

- AC1 (external prerequisite): real `@deepseek-ai/dsh@0.2.2-rc.5` via `npx` (`--version` → `0.2.2-rc.5`); a usable Messages-compatible credential was supplied out of band via `DSH_ACCEPTANCE_API_KEY` and copied only into the isolated `<DSH_HOME>/.credentials.yaml` (0600). The real `~/.dsh` and `~/.config/cloudpit` were not modified; the isolated root was deleted in teardown.
- AC2 (`DSH_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-real-app-acceptance.test.ts` → 4/4 pass, exit 0; arm (d) 37.0 s, total 45.5 s): app session `ca99d540-fa42-4cd3-864b-5e3130facde2`, native ACP id `f32fe353-6767-44f5-8e91-315a3bef0125`, `lifecycle_mode:"resident"`, isolated root `tmp/dsh-provider-real-app-acceptance/run-1796906634957`, non-production port `3563`, per-run `DSH_HOME`. Allow round: read-only sandbox denial → `sandbox_permissions:"workspace-write"` escalation → **Allow once** → command ran. Reject round: same escalation → **Deny** → the UI row reads `Error: the user rejected escalating this command …` and `reject-marker.txt` does not exist. Reject-after turn (`AFTER_REJECT_*`) visible. Resume: host closed (`closeReason:"user"`), next turn resumed the SAME native id across processes (`AFTER_RESUME_*`). Refresh: composer still names DeepSeek (`Type / for commands, @ for files, or ask DeepSeek anything...`), Settings opens. Three-way identity: UI copy = DB `provider_session_id` = journal filename = `f32fe353-6767-44f5-8e91-315a3bef0125`; synchronizer indexed the same path (`jsonl_path`, 86 rows); DB `lifecycle_mode="resident"`. Shutdown: both resident ACP pids (`392826`, `405608`) gone after 3 s; no new `dsh --profile acp` process. Health `buildSha` == worktree HEAD `63a11dfec89f1c3cb8a1a7ab9d55f7cb60f00666`.
- AC3 (not-evaluated inventory): arm (a) asserts the DSH capability row keeps unmeasured fields false (`supportsFiles`, `supportsTokenUsage`, `supportsSessionForking`, `supportsCustomModels`, `supportsImages`, `supportsMessageEditing`), and that permanent `allow_always` is `not-evaluated`. The real run writes `tmp/dsh-provider-real-app-acceptance/acceptance.md` with the full inventory; the persisted-transcript read face is recorded there as not mounted (M1 `DshSessionsProvider.fetchHistory` returns no messages; `/api/providers/sessions/:id/messages` → 0), never passed.
- AC4: `npm run typecheck` → exit 0 on the delivered tree (client + server + scripts).
- Screenshots: `tmp/dsh-provider-real-app-acceptance/{session-create,permission-allow,permission-reject,resume-refresh}.png`; raw readings in `tmp/dsh-provider-real-app-acceptance/evidence.json`.
- Wiring gaps found and fixed in this task: (1) the HTTP provider gate did not accept `dsh`, so the product could not mint a DSH session row (`server/modules/providers/provider.routes.ts`); (2) `DshHostDriver.startResidentSession` opened a restarted host with no stored native id, so `bind` took the `session/new` branch and silently replaced the user's conversation — it now seeds `pendingLaunches` from `launch.context.resolveProviderSessionId(appSessionId)` and `bind` resumes it (`server/modules/providers/list/dsh/acp/driver.ts`). Existing DSH contract/resident/permission/transcript tests: 40/40 pass; `architecture-ratchet` 6/6 pass with the touched files kept inside the baseline (`provider.routes.ts` 1217, `driver.ts` 800).
- Still not-evaluated (never passed by this run): file/resource attachments; token usage; session forking/`session/load`; custom models; `allow_always`/session whitelist; zstd journal content; persisted transcript after refresh (reader/synchronizer not mounted on the registry provider); DeepSeek-official account identity/refresh (the run uses a supplied Messages-compatible credential).
- Landing round 2026-12-10 (same real-run evidence above; no re-run of the gated arm): the fan-in suite red in `server/shared/tests/quay-test-script.test.ts` was AC7 — the committed duration baseline did not list the new acceptance file, so coverage read 508/565 collected files (89.9% < 90%). Added its measured `8386 ms` row to `scripts/suite-duration-baseline.tsv` (test alone: 20/20 pass). Also made the acceptance file choose its own SQLite path before its dynamic imports and `await` `initializeDatabase`, so arms (a)-(c) no longer contend on the shared database under the 16-way pool (`SQLITE_BUSY`); the file now exits 0 (3 pass, 1 not-evaluated) and `npm run typecheck` exits 0.

## ADR-007
该轴仍暗,理由:本次只新增 DSH 真实 app 验收测试、HTTP provider 门的一个 id 词表项与 resident driver 的 resume 种入，未改架构分层/依赖图，无可测的 L_D/L_G 读数。

## Touches
- `tasks/dsh-provider-m3-real-app-acceptance.md`
- `docs/proposals/dsh-provider-integration.md`
- `server/modules/providers/provider.routes.ts`
- `server/modules/providers/list/dsh/acp/driver.ts`
- `server/modules/providers/tests/dsh-real-app-acceptance.test.ts (new)`
- `scripts/suite-duration-baseline.tsv`
- `tmp/dsh-provider-real-app-acceptance/acceptance.md (new)`
- `tmp/dsh-provider-real-app-acceptance/session-create.png (new)`
- `tmp/dsh-provider-real-app-acceptance/permission-allow.png (new)`
- `tmp/dsh-provider-real-app-acceptance/permission-reject.png (new)`
- `tmp/dsh-provider-real-app-acceptance/resume-refresh.png (new)`

## Blocker

**2026-12-10T12:58:19.514Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=109139 server/shared/tests/quay-test-script.test.ts passed=false end_ms=1796906973962 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/quay-test-script.test.ts,server/shared/tests/quay-test-script.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：3e824b40-da0a-4fc4-a687-6378edca2599
