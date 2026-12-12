---
id: gap-agents-provider-selector-wrap
title: Agents 设置中的 provider 选择器窄视口裁切、换行与键盘语义
status: needs-human
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Settings → Agents 的 provider selector 在 780×493 浏览器视口中，DeepSeek 按钮虽已存在于 DOM，却落在 Settings 主区域右边界之外并被祖先水平裁切；选择条本身没有横向滚动能力，CodeBuddy/DeepSeek 因而不可见。此问题是布局与可访问交互缺陷，不是 provider 注册缺失。修复 `AgentSelectorSection` 的 provider strip，使按钮优先按内容宽度自然换行，不被 `flex-1` 拉伸或压缩；同步移除/调整 Agents 区域会裁掉换行内容的外层约束。仅在极窄视口无法容纳一行时才使用横向滚动，并提供明显可发现的滚动提示。选中 provider 必须具有明确的 `aria-selected` 等语义，并可通过键盘在选项间移动和选择；保持现有 Provider 切换行为。开放任务 Touches 检查无重叠 peer，决定：none found。

## AC

- [x] 新增真浏览器响应式判据 `npx playwright test e2e/agents-provider-selector-layout.spec.ts` 退出码为 0；至少覆盖 320、360、390、780 与 1280 CSS 像素宽度，并打印各视口下按钮可见性、选择条/主区域边界、滚动宽度与 `scrollLeft` 读数。
- [x] 在 360、390、780 宽度下，所有已注册 provider（含 CodeBuddy 与 DeepSeek）都位于 Agents 内容区域内、可见且可操作；provider buttons 的布局由内容宽度决定，不被 `flex-1` 拉伸，常见窄屏通过自然增加行数容纳按钮，而不是把内容裁切在 Settings 主区域之外。
- [x] 在 320 宽度下，内容若不能自然换行容纳，用户仍可到达最后一个 provider：通过可复现的键盘或指针滚动操作使 DeepSeek 进入可视区域，并断言滚动提示/边缘 affordance 可见；若该视口自然换行已容纳所有项，则断言没有多余横向滚动区域或误导性滚动提示。
- [x] 判据断言 provider 集合具有 `tablist`/`tab` 语义，当前 provider 唯一标记 `aria-selected="true"` 且其它项为 false；方向键按既定 tab 键盘模式移动焦点，Enter/Space（或所选 tab pattern 的方向键）切换 provider，焦点与选中态同步。
- [x] 在 1280 宽度回归断言所有 provider 仍可见可选，选择条不产生意外页面级水平溢出；上述 Playwright 判据在现有 Settings 用户态下运行，不提交表单或改变持久设置。

## DoD

修复必须在实际 Cloudpit Settings → Agents 页面中运作，而不只是单测/样式存在：真浏览器依次读取 320×700、360×800、390×844、780×493 与 1280×800 视口，记录 provider 按钮可见范围、包裹行数、横向可滚动性/提示状态及 `document.documentElement.scrollWidth`；证明 780×493 下 DeepSeek 不再被裁切，并实际用键盘选中一个 provider、确认可访问选中状态随之更新。常见宽度以换行呈现，只有极窄且确有必要时才滚动。任务执行不得保存偏好或提交设置；提供截图与判据原始读数作为 Evidence。

## Evidence

实现提交：`c394e885f`（task 分支），已 `git merge develop`（无冲突），anti-drift Touches 检查通过（3 actual files，全部在声明的 5 个 Touches 内）。

判据命令：`npx playwright test e2e/agents-provider-selector-layout.spec.ts` → exit 0，`1 passed (16.7s)`，整轮 ceiling 55000ms 内。

逐视口原始读数（真 Chromium，无 stub；`agentsPane` 为 Agents 内容区，`mainPane` 为 Settings `<main>`）：

- 320×700：7 个 provider 全部 visible；行数 4；`dsh` x=136..244，agentsPane x=1..319，mainPane x=1..319；`tablistScroll={scrollWidth:294,clientWidth:294,scrollLeft:0}`；`document.documentElement.scrollWidth=320`。自然换行已容纳全部项，故无横向滚动区域/提示（判据断言不溢出且 `scrollLeft=0`）。
- 360×800：7 个全部 visible；行数 3；`dsh` x=136..244，agentsPane x=1..359；scrollWidth=clientWidth=334，scrollLeft=0；docScrollWidth=360。
- 390×844：7 个全部 visible；行数 3；`dsh` x=16..124，agentsPane x=1..389；scrollWidth=clientWidth=364，scrollLeft=0；docScrollWidth=390。
- 780×493（缺陷视口）：7 个全部 visible；行数 4（换行）；`dsh` x=498..606，agentsPane x=241..763、mainPane x=241..763 ⇒ DeepSeek 完整位于 Agents 内容区域右边界内，不再被裁切；tablist box 257..747，scrollWidth=clientWidth=490，scrollLeft=0；docScrollWidth=780。
- 1280×800：7 个全部 visible；行数 2；`dsh` x=436..544，agentsPane x=417..1087；scrollWidth=clientWidth=638，scrollLeft=0；`document.documentElement.scrollWidth=1280`（无页面级水平溢出）。

内容宽度而非 `flex-1`：每个视口 `distinctWidths=7`，且 `dsh.width(108) > cursor.width(86)` —— 被 `flex-1` 拉伸时会等宽，判据会红。

键盘（780×493）：tablist role=`tablist`、`aria-orientation=horizontal`，7 个 `role=tab`，恰一个 `aria-selected="true"`；ArrowRight → focus+selection 到 cursor；End → dsh；ArrowRight 环绕到 claude；ArrowLeft 环绕到 dsh；对 codebuddy 聚焦后 Enter → 唯一选中 codebuddy；对 dsh 聚焦后 Space → 唯一选中 dsh。选中 tab `tabindex=0`，其余 `tabindex=-1`。

回归：`npx vitest run src/modules/settings` → 29 files / 130 tests 全绿；`npx tsc --noEmit -p tsconfig.json` exit 0；oxlint 变更文件无错误。

截图（DoD）：`artifacts/gap-agents-provider-selector-dod-780x493.png`、`artifacts/gap-agents-provider-selector-dod-320x700.png`、`artifacts/gap-agents-provider-selector-dod-keyboard-dsh.png`（artifacts/ 为 session 产物目录，不入库）。

未提交表单、未保存任何偏好：选择 provider 仅是 Agents tab 的内存 React state。

本轮复核（2026-12-11，merge develop 后重跑）：`npx playwright test e2e/agents-provider-selector-layout.spec.ts` → exit 0，`1 passed (18.1s)`；读数与上表一致（780×493：7 visible、rows=4、`dsh` x=498..606 ⊆ agentsPane x=241..763、scrollWidth=clientWidth=490、scrollLeft=0；1280 docScrollWidth=1280）。`npm run typecheck` exit 0（tsconfig + server + scripts）。`task_check`：`execute->done` ok，acTotal=5 acChecked=5。anti-drift：3 actual files 全在 Touches 内。

## ADR-007 暗轴

该轴仍暗,理由:本次为 UI 布局与可访问性修复，未改变模块依赖或架构层结构，无可重算的 L_D/L_G 增量读数。

## Touches

- tasks/gap-agents-provider-selector-wrap.md (self)
- src/modules/settings/tabs/agents-settings/sections/AgentSelectorSection.tsx
- src/modules/settings/tabs/agents-settings/AgentsSettingsTab.tsx
- src/shared/ui/PillBar.tsx (仅当 selector tab/button 语义需要共享 primitive 支持)
- e2e/agents-provider-selector-layout.spec.ts (new)

## Blocker

**2026-12-11T03:24:30.599Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: incomplete suite (584/584 files) — recovery unsupported for this suite entry (no --lane-count control): node; needs a code/config fix, see plugin/scripts/worker-fan-in.ts
- run_id：wk-prod-anchor
- session_id：b6f91b29-35ee-47cf-91c9-9a4e13ae2408

**本轮 suite 未绿的独立真因（develop 侧，与本任务 3 个文件无关）**：worktree 代码树与 develop 逐字一致（`git diff develop HEAD` 仅本任务 3 文件 + tasks/）；在 worktree 单跑 `server/shared/tests/architecture-ratchet.test.ts` 仍红，读数为 develop 提交 `8646ec7e0`（feat(dsh): scope profiles, credentials, and ACP hosts per user，2026-12-11 09:28）抬高文件却未同步基线：server/index.ts 2993→2996、migrations.ts 1307→1380、sessions.db.ts 1437→1507、mcp-changes.ts 1375→1377、list/dsh/acp/driver.ts 基线外→841、provider.routes.ts 1217→1247、provider-models.service.ts 816→831、sessions-watcher.service.ts 942→979、sessions.service.ts 1395→1404、session-host-manager.service.ts 1745→1750。同提交还使 `server-import-cycle-budget` 读到新 SCC [dsh-settings, list/dsh, services]（判据要求断边、⛔ 不得抬基线），并使 `cloudpit-goal-exit-gate` 读到新模块目录 modules/providers/dsh-settings（需同批写 baseline + GATE_DIRECTORY_PIN）。这些文件均不在本任务 Touches；修复属 DSH 落地线的 remediation，本任务不改基线（ratchet 只降不升）。另：首轮 suite 还因一条 lane 静默 241s 被 silence watchdog 杀（`fail 1` 之外 585 cancelled），且 `recoverySuiteCommand` 只匹配 `full-suite-runner.ts` 而发布版解析为 `.js` ⇒ recovery 不可用。上述两者叠加使 fan-in 必以 exited-not-landed 结束。
## Needs-Human

**执行 2026-12-11T04:02:53.929Z — 停派终止（失败无法归因，⛔ 不再重派）**

- 阻碍原因：exited-not-landed 失败无法归因（基建/契约疑似，非实现缺陷）——停止重派，⛔ 不再拿新会话撞同一堵墙：suite red could not be attributed to any failing test file in 2 consecutive rounds (bounded to at most one retry) — infra/contract suspected, not an implementable defect (parser extracted 0 of 1 failing lines and attributed none to a file; pseudo-stage tokens: suite-watchdog); stopping instead of spending another worker session
- 失败步/判词：step=suite: incomplete suite (584/584 files) — recovery unsupported for this suite entry (no --lane-count control): node; needs a code/config fix, see plugin/scripts/worker-fan-in.ts
- run_id：wk-prod-anchor
- session_id：b3934141-f7dd-4356-b5b7-e098dee0f471
- suite 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-suite-gap-agents-provider-selector-wrap~wk-prod-anchor~1796960728375-fb5fc3.log
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-agents-provider-selector-wrap-wk-prod-anchor.log

**2026-12-12T01:05:59Z — 人类授权重发（解阻复核）**

- 解阻证据（develop 树实测，2026-12-12 09:05 CST，develop tip `3c437fd2f`）：
  - `server/shared/tests/architecture-ratchet.test.ts` → tests 6 / pass 6 / fail 0（oversize 基线已与 12-11 的高文件同步，且无新增越界）
  - `server/shared/tests/server-import-cycle-budget.test.ts` → 14/14 pass；`server/shared/tests/cloudpit-goal-exit-gate.test.ts` → 3/3 pass
  - `server/modules/providers/tests/claude-resident-permissions.test.ts`（上一轮 240s 挂住、令 suite 判 incomplete 的文件）→ 2/2 pass，3.2s
  - 全量 suite round 2312–2314 连续 `green / complete`；最后一轮 2026-12-12 03:13 CST：1031 pass / 0 fail / complete
- 分支状态：`task/gap-agents-provider-selector-wrap` 相对 develop 7 ahead / 210 behind；`git merge-tree HEAD develop` 无冲突。
- 裁决：旧停派判词指向的仓库级红已全部消失，非本任务实现缺陷；人类在会话中明确授权重新排队（needs-human → todo），由 worker 合并 develop、复跑 `e2e/agents-provider-selector-layout.spec.ts` 与 typecheck 后走 fan-in。
