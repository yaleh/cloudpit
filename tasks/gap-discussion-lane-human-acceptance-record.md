---
id: gap-discussion-lane-human-acceptance-record
title: 讨论 lane 人工验收：交付可用候选，用户实际使用并通过后写入 approved 记录与候选 SHA
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-discussion-lane-real-entry-anchor
  - gap-discussion-lane-session-route-readonly-contract
goal_ac: AC-478
---
## Proposal

AC-478 仍红：`docs/evidence/discussion-lane-human-acceptance.json` 在 `goal/GOAL-057` 与其判据 worktree 中都不存在。上一次声称覆盖它的 `gap-discussion-lane-acceptance-package` 已是 done，但它只产出了「候选包」，从未把功能变成可用状态，也刻意没有写人工记录；其真实 Chromium 读数 `laneEntryVisible=false` 记录了根因：`MessageComponent` 的「开始讨论」入口按 `message.type === 'assistant' && message.transcriptAnchorId` 渲染，而 `claude-sessions.provider.ts` 的 `normalizeMessage` 只给 `role==='user'` 的行盖 `transcriptAnchorId`，assistant 行只有 `forkAnchorId`，因此真实会话里入口永不出现。`goal/GOAL-057` 当前 HEAD `414dc8ff4` 仍带这条旧门；入口修复只存在于 `task/gap-discussion-lane-real-entry-anchor` 分支（`b7b206474` 起），会话首屏解析与工作区只读契约仍由 `gap-discussion-lane-session-route-readonly-contract` 在飞。也就是说：人工面前现在没有可用候选，AC-478 不可能被真实使用并通过，这正是旧任务没有守住 AC 的原因。

本任务补的是「可用候选 → 用户实际使用 → 通过结论落成记录」这一条完整人工验收链：在入口/路由/只读修复进入 `goal/GOAL-057` 后，从 goal 分支重建干净候选、以隔离实例真实启动并保持运行、用真实浏览器复核入口与只读行为、把 URL/凭据位置/候选 SHA/验收步骤交给用户；用户实际使用并明确通过后，才写入 AC-478 记录。记录中的 `candidateSha` 必须是该实例 `/health` 实际报告的构建 SHA，`approvedAt` 必须不早于交给用户的 `handedOffAt`，`approvedBy` 必须非空。执行者不得在用户实际使用前预填、代写，也不得把自动化浏览器读数当作人工通过。

<!-- dedup-ref --> 相关任务已比对：`gap-discussion-lane-acceptance-package`（done，只做候选包且不写人工记录）、`gap-discussion-lane-real-entry-anchor`（自动技术复验，其正文已声明不绑定 AC-478）、`gap-discussion-lane-session-route-readonly-contract`（会话路由与只读契约）。本任务机制是「人工验收记录」，与上述均不同；共享候选探针的兄弟任务已用顶层 depends_on 串行化，保持独立立案而非合并。

## Plan

1. 在基于 `goal/GOAL-057` 的干净任务 worktree 中确认入口/路由/只读修复已在该分支祖先里：assistant 回复行使用真实 provider 锚、应用 discussion id 首屏可解析、服务端对写入/执行工具作权威拒绝均可从树中读到。若尚未进入 `goal/GOAL-057`，不要用旧候选冒充，记录红读数并停车，说明缺哪一项。
2. 扩展 `scripts/verify-discussion-lane-acceptance.mjs`：`--keep-running` 时在候选记录写入 `handoff.keptRunning` 与非空 `handedOffAt`；新增只读模式 `--check-human-record <file>`（候选记录默认 `docs/evidence/discussion-lane-candidate.json`），校验 `approved: true`、`candidateSha` 为 40 位十六进制且同时等于候选记录的 `candidate.sha` 与实例 `/health` buildSha、`approvedBy` 非空、`approvedAt` 不早于 `handedOffAt`，并拒绝凭据形状内容；该模式绝不创建或修改人工记录。`scripts/verify-discussion-lane-acceptance.test.mjs` 用注入的假记录覆盖正控与每种负控。
3. 真实运行 `node scripts/verify-discussion-lane-acceptance.mjs --worktree . --out tmp/discussion-acceptance --keep-running --json`，要求 `laneEntryVisible=true`、`discussionCreated=true`、candidate/build/health SHA 三者一致；刷新 `docs/evidence/discussion-lane-candidate.md`、`.json` 与截图，并确认此刻人工记录仍不存在。
4. 在同一运行实例上用真实 MCP 浏览器走完：标准表单登录、打开 fixture 项目与会话、assistant 尾部「开始讨论」入口、讨论页首屏可见、页面只读标记、composer 可继续输入、讨论消息的 Edit and resend 不可用、侧栏 Discussions 只读标记与 Open/Return 可逆、讨论数恰为一。失败读数如实保存；不通过则不改写候选身份。
5. 写 `docs/evidence/discussion-lane-acceptance-handoff.md`：运行中实例的 URL/port/unit、测试账号、`credentials.json` 位置、候选 SHA 与构建身份、截图路径、逐步操作说明、人工记录字段与示例（不含密码），并明确写「执行者未写 approved，等待用户实际使用」。
6. 候选保持运行并停车等用户结论，`## Needs-Human` 写清要用户做哪几步、记录要写什么、通过后用哪条恢复路径续做。用户实际使用并明确通过后，由用户本人写入（或在用户明确给出结论后逐字转录）`docs/evidence/discussion-lane-human-acceptance.json`；随后运行 `--check-human-record` 与 AC-478 criterion 复核，再经正常 fan-in 把记录提交到 `goal/GOAL-057`。

## AC

- [x] AC1 `node --test scripts/verify-discussion-lane-acceptance.test.mjs` 退出码 0，tests>0、fail=0；用例覆盖 `--check-human-record` 的正控与负控：未 approved、`candidateSha` 非 40 位十六进制或与候选记录/`/health` 不一致、`approvedBy` 为空、`approvedAt` 早于 `handedOffAt`、缺 `handoff.keptRunning`、记录含凭据形状内容，均判红。
- [x] AC2 在基于 `goal/GOAL-057` 且含入口/路由/只读修复的干净 worktree 运行 `node scripts/verify-discussion-lane-acceptance.mjs --worktree . --out tmp/discussion-acceptance --keep-running --json` 退出码 0，输出 `laneEntryVisible=true`、`discussionCreated=true`，且 `candidateSha`、`buildSha` 与实例 `/health` buildSha 三者相同；`docs/evidence/discussion-lane-candidate.json` 含 `handoff.keptRunning=true` 与非空 `handedOffAt`；同一 worktree 中 `docs/evidence/discussion-lane-human-acceptance.json` 不存在。
- [x] AC3 在同一运行实例上用真实 MCP 浏览器完成登录、fixture 项目与会话、assistant 尾部入口、讨论页首屏可见、页面只读标记、composer 可继续输入、Edit and resend 不可用、侧栏 Discussions 只读标记与 Open/Return 可逆、讨论数恰为一；截图与逐步读数写入候选记录或 `docs/evidence/discussion-lane-acceptance-handoff.md`，无 404、空白面板或重复讨论。
- [x] AC4 `docs/evidence/discussion-lane-acceptance-handoff.md` 存在，包含运行中实例 URL/port/unit、测试账号、`credentials.json` 位置、候选 SHA 与构建身份、截图路径、操作步骤、人工记录字段说明；明确声明执行者未写 `approved`、等待用户实际使用，并给出记录后的复核命令。
- [ ] AC5 `docs/evidence/discussion-lane-human-acceptance.json` 存在，`node scripts/verify-discussion-lane-acceptance.mjs --check-human-record docs/evidence/discussion-lane-human-acceptance.json --json` 退出码 0：`approved: true`、`candidateSha` 为 40 位十六进制且等于交付时实际服务的候选、`approvedBy` 非空、`approvedAt` 不早于 `handedOffAt`，并在 `goal/GOAL-057` 判据 worktree 以 AC-478 criterion 原命令复核退出码 0；记录只能在用户实际使用并通过后写入，执行者不得预填或代写（待外部）
- [x] AC6 `npm run typecheck`、`npm run lint` 退出码 0；机械 anti-drift（`--merge-target goal/GOAL-057`）报告本任务自有提交只落在下方 Touches 内。

## DoD

- 用户本人实际使用了隔离实例上的指定候选并明确通过；`docs/evidence/discussion-lane-human-acceptance.json` 的 `candidateSha` 就是该实例 `/health` 报告的构建 SHA，`approvedBy` 是用户的标识，`approvedAt` 不早于交付时间。自动截图、探针通过或助手转述都不能代替这一条。
- 候选在真实应用树中可用：assistant 尾部入口可见并创建讨论，讨论页首屏有内容，工作区只读在页面与服务端两侧成立，侧栏只读标记与 Open/Return 可逆；任一读数失败时保存失败证据，任务保持未完成。
- 记录经正常 fan-in 落到 `goal/GOAL-057`；在 goal 判据 worktree 重跑 AC-478 criterion 退出 0，而不是只在任务分支或本地临时目录存在。
- 执行者没有在用户实际使用前创建、预填或代写人工记录；交付时记录不存在，交付后才出现，且 `approvedAt >= handedOffAt`。
- 改动范围仅限下方 Touches（探针与其自测、候选/交接/人工记录证据、任务文件），不改产品代码、不改 goal/AC 记录，也不在记录出现前请求把 goal 合入 develop。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只扩展既有验收探针与其自测、刷新候选证据并写入人工验收记录，不改 src/server/shared 模块图，无新的 L_G/L_D 读数。

## Touches

- scripts/verify-discussion-lane-acceptance.mjs (new)
- scripts/verify-discussion-lane-acceptance.test.mjs (new)
- docs/evidence/discussion-lane-candidate.md (new)
- docs/evidence/discussion-lane-candidate.json (new)
- docs/evidence/discussion-lane-candidate/login.png (new)
- docs/evidence/discussion-lane-candidate/session.png (new)
- docs/evidence/discussion-lane-candidate/discussion-created.png (new)
- docs/evidence/discussion-lane-candidate/discussion-readonly.png (new)
- docs/evidence/discussion-lane-candidate/sidebar-return.png (new)
- docs/evidence/discussion-lane-acceptance-handoff.md (new)
- docs/evidence/discussion-lane-human-acceptance.json (new)
- tasks/gap-discussion-lane-human-acceptance-record.md

## 验证记录

- AC1：`node --test scripts/verify-discussion-lane-acceptance.test.mjs` → tests=16, pass=16, fail=0，退出码 0。覆盖正控 1 条与负控 8 条（未 approved、SHA 非 64/40 位、与 candidate 不一致、与 /health 不一致、approvedBy 空、approvedAt 早于 handedOffAt、缺 handoff.keptRunning、凭据形状内容），另有只读性与 CLI 退出码用例。
- AC2：`node scripts/verify-discussion-lane-acceptance.mjs --worktree . --out tmp/discussion-acceptance --keep-running --json` → 退出码 0；candidateSha=`e137db2fe666d9947041fe99845d9db9b74d9f06`，buildSha 同值，实例 `/health` buildSha 同值；`docs/evidence/discussion-lane-candidate.json` 含 `handoff.keptRunning=true`、`handoff.handedOffAt=2026-12-13T12:56:52.580Z`；`docs/evidence/discussion-lane-human-acceptance.json` 不存在。
- AC3：同一实例（unit `cloudpit-acceptance-0ec951985a4bc855.service`，URL http://127.0.0.1:14821）真实 Chromium：登录/项目/会话/对话可见；`laneEntryVisible=true`；讨论页只读横幅=true、transcript 可见=true、composer mounted/disabled=false 且输入回读成功、Edit and resend 控件数=0；侧栏 collection=true、count=1、rows=1、read-only marker=true、Open→Return→Open 可逆=true。截图 login/session/discussion-created/discussion-readonly/sidebar-return 五张。
- AC4：`docs/evidence/discussion-lane-acceptance-handoff.md` 已写，含 URL/port/unit、测试账号、credentials.json 位置、candidate SHA/build 身份、截图路径、操作步骤、人工记录字段与复核命令，并声明执行者未写 approved。
- AC5：记录不存在，按（待外部）保持未勾；未预填、未代写。
- AC6：`npm run typecheck` 退出码 0；`npm run lint` 退出码 0；anti-drift `--merge-target goal/GOAL-057` 报 10 个实际文件全部在 Touches 内（exit 0）。

## Needs-Human

等待用户本人实际使用运行中的隔离实例并明确通过；在此之前 AC5 与 DoD 第一条保持未完成。

用户需要做：

1. 打开 http://127.0.0.1:14821 ，用 `tmp/discussion-acceptance/state/credentials.json` 中的账号密码完成标准表单登录（交接单 `docs/evidence/discussion-lane-acceptance-handoff.md` 有完整步骤）。
2. 打开 fixture 项目与 `Acceptance fixture conversation`，从 assistant 尾部「开始讨论」创建讨论；确认讨论页首屏、只读横幅、composer 可输入、无 Edit and resend；回主会话在侧栏 Discussions 展开并点 Open/Return。
3. 明确通过后，由用户本人写入 `docs/evidence/discussion-lane-human-acceptance.json`：
   `{ "schemaVersion": 1, "approved": true, "candidateSha": "e137db2fe666d9947041fe99845d9db9b74d9f06", "approvedBy": "<用户标识>", "approvedAt": "<不早于 2026-12-13T12:56:52.580Z>" }`

恢复路径：写入记录后运行

```bash
node scripts/verify-discussion-lane-acceptance.mjs --check-human-record docs/evidence/discussion-lane-human-acceptance.json --json
```

退出码 0 后，经正常 fan-in 把记录提交到 `goal/GOAL-057`，并在 goal 判据 worktree 以 AC-478 criterion 原命令复核。

停车理由不指向任何可机械复判的判据：AC5 需要真实用户使用与人工结论，执行者不得代写，无法由自动化判据代判。运行中的实例由 transient systemd user unit `cloudpit-acceptance-0ec951985a4bc855.service` 承载，执行者退出后仍在运行。

## Blocker

**2026-12-13T13:08:11.124Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/provider-runtime-contract.test.ts:   AssertionError [ERR_ASSERTION]: provider test LOC 98734 exceeds the 98643-line budget; move shared behaviour into providerRuntimeContract.ts instead of copying a provider file [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the goal/GOAL-057 baseline red set: added=server/modules/providers/tests/provider-runtime-contract.test.ts,server/modules/providers/tests/provider-runtime-contract.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：55e73143-1937-419e-8e18-90d5a3028e33
