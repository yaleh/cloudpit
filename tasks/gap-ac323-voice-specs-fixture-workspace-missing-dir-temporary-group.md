---
id: gap-ac323-voice-specs-fixture-workspace-missing-dir-temporary-group
title: AC-323 判据红：三个 voice spec 的 fixture workspace 未落盘、被侧栏 Temporary 组折叠（3
  failed / 16 did not run）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-323
---
## Proposal

AC-323 criterion 现在为假（本轮直接复跑，不是账本尾巴）。

读数：
- gate fail 事件 2026-12-13T14:32:11.540Z，treeSha `431b95b4c9592e977cc81a6cbe35c7346860c462`（= 当前 HEAD tree），exit 1，`3 failed / 16 did not run`。
- 本会话直接复跑 `npx playwright test e2e/voice-realtime-live-session-send.spec.ts e2e/voice-realtime-upload-fixture.spec.ts e2e/voice-realtime-composer-embedded.spec.ts --reporter=list` → 同样 `3 failed / 16 did not run`。
- 三条第一条腿都死在共享的 `revealSession` 上：
  - live-session-send.spec.ts:720：`TimeoutError: locator.waitFor: Timeout 30000ms exceeded`，等待 `getByRole('button', { name: /^voice-realtime-workspace/ })`，位置 revealSession :320。
  - upload-fixture.spec.ts:1175：同一超时，等待 `^voice-realtime-upload-workspace`，位置 revealSession :687。
  - composer-embedded.spec.ts:1048 的 beforeAll：等待 `voice-realtime-workspace` 同一超时；beforeAll 的 60s 预算到点后 page 被关闭，trace 报 `Target page, context or browser has been closed`，位置 revealSession :414。
- 同树 command 2 与 command 3 是绿的：vitest `22 passed (22) / 219 passed` exit 0；mobile-layout `-g " idle "` `6 passed (29.1s)` exit 0。判据只红在 command 1。

机制：
- 三个 fixture 都只通过 `armScenario(api, workspace, …)`（`POST /api/debug-agent/scenarios`）登记项目；它只把 transcript 写进 `<QUAY_E2E_DEBUG_AGENT_HOME>/.claude/projects/<encoded>/`，从不创建 workspace 目录本身。workspace 分别是 `…/voice-realtime-workspace`（live-session 与 composer-embedded）和 `…/voice-realtime-upload-workspace`（upload）。
- `/api/projects` 对每个项目路径做一次 stat（`server/modules/projects/services/projects-with-sessions-fetch.service.ts:133` `readProjectDirectoryExistence`）；stat 失败即 `dirMissing: true`。失败 run 的 trace 里 `/api/projects` 响应记录 `voice-realtime-workspace` 为 `dirMissing: true`、`ephemeralKind: null`。
- `d5c2fae0c feat(cleanup): temporary project group, …`（2026-12-13 20:50:53 +0800）之后，`src/modules/sidebar/projects/SidebarProjectList.tsx` 把 `ephemeralKind != null || dirMissing === true` 的行判为 temporary，而 `TemporaryProjectsGroup` 的 `defaultExpanded = false`。于是行只渲染在默认收起的组里，`projectRow(...).waitFor({ state: 'visible' })` 永远等不到；serial describe 把后续腿一律报成 `did not run`。

上一轮修复为什么没撑住：
- AC-323 最后一次 pass 是 2026-12-12T20:52:52Z，treeSha `9a65ec413901c134e445c8da2a1f2711db8d6db4`。temporary-project-group 特性在那之后才落地，voice/composer 代码本身没有变化，但 fixture 早就存在的「workspace 目录不在盘上」这一点被新产品语义放大成硬失败。
- 同一机制已经由兄弟任务收口过：done 的 `gap-ac356-replay-fixture-missing-dir-temporary-group` / 提交 `0b9a37ffc` 在 `e2e/voice-realtime-segmented-replay-20261012.spec.ts` 的 `armScenario()` 之前加了 `mkdirSync(workspacePath, { recursive: true })`，并明确没有顺手改这三份 AC-323 spec。

修复方向（fixture 侧，不改产品语义）：
- 在三个 spec 各自的 `beforeAll` 中、`armScenario()` 之前且首次 `page.goto('/')` 之前，对 fixture workspace 执行 `mkdirSync(..., { recursive: true })`，使 `dirMissing === false`、行回到普通项目列表；并把 `existsSync` 的盘上读数打印或断言出来作为顺序证据。
- 不要用「展开 Temporary 组」或放松 `revealSession` 来换绿：那会把「缺盘行默认折叠」这一产品语义变成 voice 判据的前置条件。

<!-- dedup-ref --> 机制查重：done 的 `gap-ac356-replay-fixture-missing-dir-temporary-group` 是同一机制在另一份 spec/另一条 AC 上；本条是 AC-323 的收口。无 todo/ready/needs-human 任务声明 `goal_ac: AC-323`；`task-granularity-advice --touches <三个 spec> --json` 返回 `peers: []`。

## AC

- [ ] AC1（取假形态，证明 fixture 目录真的承重）：在修复版上临时删除（或改指向一个永不创建的子目录）三个 spec 之一里新增的 `mkdirSync`，按 AC-323 criterion 原命令跑 command 1，必须复现同一 `revealSession` 30s `projectRow` 超时并以非 0 退出；恢复后复绿。记录两次 exit code 与失败行。
- [ ] AC2：`e2e/voice-realtime-live-session-send.spec.ts`、`e2e/voice-realtime-upload-fixture.spec.ts`、`e2e/voice-realtime-composer-embedded.spec.ts` 三个文件都调用 `mkdirSync(<自己的 workspace>, { recursive: true })`，且其行号严格早于各自的 `armScenario(api, workspace, …)` 调用与首次 `page.goto('/')`；对三个文件跑 grep/行号顺序检查并以 exit 0 结束。缺 `node:fs` import 的文件补上。
- [ ] AC3：AC-323 criterion 整条原命令 exit 0：`npx playwright test e2e/voice-realtime-live-session-send.spec.ts e2e/voice-realtime-upload-fixture.spec.ts e2e/voice-realtime-composer-embedded.spec.ts && npx vitest run src/modules/chat/tests/composerCompactTier.test.tsx src/modules/chat/voice-realtime && npx playwright test e2e/mobile-workspace-composer-layout.spec.ts -g " idle "`；记录三条命令的尾部与通过数（期望 19 passed / 219 passed / 6 passed）。
- [ ] AC4：三个 spec 未新增期望失败/跳过标注：逐文件 `! grep -qE "test\.(fail|fixme|skip)\(|expectKnownDefect\(" <file>` 均 exit 0。
- [ ] AC5：`git diff --stat develop...HEAD` 只列出三个 spec 与本任务文件；不改 `src/`、`server/`、`playwright.config.ts`。

## DoD

在修复版上把 AC-323 criterion 原命令完整跑两次（三条命令都跑），两次都 exit 0。Notes 里记录：修复前读数（`3 failed / 16 did not run`、三条 `revealSession` 失败行 :720 / :1175 / :1048、页面快照里的 `Temporary 1 · 1 missing on disk`）；修复后两次运行的尾部与逐命令通过数；AC1 的假形态读数；每个 fixture workspace 在 arming 之前的 `existsSync` 读数。落地判据是 criterion 三条命令实际 exit 0，不是「目录存在」或「文件改过」。

## Touches

- e2e/voice-realtime-live-session-send.spec.ts
- e2e/voice-realtime-upload-fixture.spec.ts
- e2e/voice-realtime-composer-embedded.spec.ts
- tasks/gap-ac323-voice-specs-fixture-workspace-missing-dir-temporary-group.md

## Notes

- 立案：gap-filing agent 2026-12-13。GOAL-035 已非 active 且 AC-323 未声明 `long-term: true`，AC 已离开 reverify scope；本轮现场复跑判据后立案。
- gate fail 事件：2026-12-13T14:32:11.540Z，treeSha `431b95b4c9592e977cc81a6cbe35c7346860c462`，verdict fail，reason 尾部为 `e2e/voice-realtime-live-session-send.spec.ts:720:3 … e2e/voice-realtime-upload-fixture.spec.ts:1175:3 … 16 did not run`。
- 直接复跑（本会话，≈2026-12-13T14:35Z）：`npx playwright test <三个 spec> --reporter=list` → `3 failed / 16 did not run`；live-session 的 `error-context.md` 记录等待 `getByRole('button', { name: /^voice-realtime-workspace/ })`；trace 的 `/api/projects` 资源显示 `/home/yale/.cache/quay-e2e-tmp/quay-e2e-<id>/debug-agent-home/voice-realtime-workspace` 为 `dirMissing: true`。
- 同树 command 2：`22 passed (22) / 219 passed` exit 0；command 3：`6 passed (29.1s)` exit 0。
- 引入提交：`d5c2fae0c`（2026-12-13 20:50:53 +0800）；同机制前例：`0b9a37ffc`。
- 失败 run 的 fixture 目录是 per-run（`QUAY_E2E_DATA_DIR`），其 `debug-agent-home/` 下只有 `.claude/projects/<encoded>/`，没有 workspace 目录本身。