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
- [ ] A real external DSH installation and valid credential are available to the authorized executor for an isolated acceptance run (待外部).
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-real-app-acceptance.test.ts` exits 0 after exercising the real app on an isolated root and nonproduction port with per-user DSH_HOME; the test verifies allow, reject, resume, refresh, UI/database/file identity agreement, screenshots, and shutdown cleanup. Fake-only execution does not satisfy this criterion.
- [ ] The same test emits a not-evaluated inventory for unsupported or unavailable behavior and does not mark those items as passed.
- [ ] `npm run typecheck` exits 0.

## DoD
Evidence comes from the real application connected to external DSH, not only a fake. The run records isolated root, nonproduction port, per-user DSH_HOME, credential provenance without secret values, operation outcomes, cross-surface identity checks, screenshots, and cleanup verification. Missing external access leaves the relevant AC unchecked; unsupported behaviors remain explicitly not-evaluated.

## Touches
- `tasks/dsh-provider-m3-real-app-acceptance.md`
- `docs/proposals/dsh-provider-integration.md`
- `server/modules/providers/tests/dsh-real-app-acceptance.test.ts (new)`
- `tmp/dsh-provider-real-app-acceptance/acceptance.md (new)`
- `tmp/dsh-provider-real-app-acceptance/session-create.png (new)`
- `tmp/dsh-provider-real-app-acceptance/permission-allow.png (new)`
- `tmp/dsh-provider-real-app-acceptance/permission-reject.png (new)`
- `tmp/dsh-provider-real-app-acceptance/resume-refresh.png (new)`