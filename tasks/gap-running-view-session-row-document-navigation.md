---
id: gap-running-view-session-row-document-navigation
title: Running sessions 视图会话行点击触发整页重载：裸 <a href> 未拦截左键，应走 SPA 选择
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**现象（MCP 浏览器实测，2026-12-10，本机 :3001）**：侧栏切到 Running sessions 后，点击任一「Running」或「Resident (idle)」会话行，右侧并非在同一 React 文档内打开会话，而是发生整页重载。读数：点击前写入的 `window.__spa_marker` 在点击后为 `null`；`beforeunload` 监听已触发（`localStorage` 重载标记被改写）；`performance.getEntriesByType('navigation')[0]` 为 `startTime=0` 的 `navigate` 条目。对照：Projects 列表与 Conversations 列表的会话行点击后 marker 仍在、无 `beforeunload`，同一文档内 `navigate()` 到 `/session/<id>`。

**根因**：`src/modules/sidebar/RunningView.tsx:248` 的会话行是裸 `<a href={/session/${sessionId}}>`，没有 `onClick`，因此左键点击执行浏览器默认的文档级跳转。同一侧栏的另外两个列表都刻意拦截左键：`src/modules/sidebar/projects/SidebarSessionItem.tsx:431` 判断修饰键后 `event.preventDefault()` 并调用 `onSessionSelect(...)`；`src/modules/sidebar/SidebarRecentConversations.tsx:129` 同法调用 `onConversationSelect(...)`。应用是 React Router SPA，正常选择路径是 `src/modules/project-workspace/hooks/useProjectsState.ts:1229` 的 `handleSessionSelect`（`setSelectedSession` + `navigate()`）。RunningView 在 `SidebarContent.tsx:457` 渲染时只拿到 `projects / searchQuery / t`，没有拿到任何选择回调，所以只能依赖 href。

**修复方向**：把选择回调从 `SidebarContent` 传入 `RunningView`（复用 `projectListProps.onSessionSelect` 或现有 `onConversationResultClick`），在行的 `<a>` 上加与 `SidebarSessionItem` 一致的左键拦截：修饰键放行，否则 `preventDefault()` 后调用回调；保留 `href` 供 Ctrl/Cmd/中键在新标签页打开。行上只有 `sessionId`，需从 `projects` 反查 `__provider` 与 `projectId`；若会话不在当前已加载的项目列表（resident 行常见），按 Conversations 路径允许 `projectId=null` 并仍打开会话。移动端沿用同一路径，由既有移动侧栏逻辑在选择后收起抽屉。

<!-- dedup-ref --> 去重（机制词：RunningView 会话行 / 裸 anchor / preventDefault / SPA 选择）：open 任务零命中；相关但机制不同的已完成任务为 `gap-claude-resident-running-view`（Running 视图存在性与分组）与 `fleet-overview-p1-running-phase-tool-elapsed`（phase/tool/elapsed 渲染）。merge-candidate 检查（task-granularity-advice）无 peer。本任务独立验收，单独立案。

**为什么既有判据没抓到**：`e2e/resident-running-view.spec.ts:1080` 与 `src/modules/sidebar/tests/RunningViewPhase.test.tsx:324` 都只断言 `a[href="/session/<id>"]` 指向正确；整页重载后 URL 同样正确，所以两条判据都是绿的。新判据必须断言「点击后仍是同一文档」。

## AC

- [x] AC1 真实浏览器回归：在 `e2e/resident-running-view.spec.ts` 增加一条腿——点击 Running 组的 `a[href="/session/<runningId>"]` 前写入 `window.__spa_marker='alive'` 并挂 `beforeunload` 标记，点击后断言 marker 仍为 `'alive'`、重载标记未被改写，且右侧会话已打开。命令：`npx playwright test e2e/resident-running-view.spec.ts` 退出码 0。
- [x] AC2 单元回归：在 `src/modules/sidebar/tests/RunningViewPhase.test.tsx` 增加「左键点击行 → `defaultPrevented === true` 且选择回调收到该 sessionId」的用例，并断言 Ctrl/Cmd 点击不被 `preventDefault`。命令：`bash scripts/with-memory-cap.sh vitest run src/modules/sidebar/tests/RunningViewPhase.test.tsx` 退出码 0。
- [x] AC3 href 兜底不变：Running 与 Resident 两组行仍保留 `href="/session/<id>"` 供新标签页打开，既有 href/title 断言继续通过。命令同 AC2，退出码 0。
- [x] AC4 静态门：`npm run typecheck` 与 `npm run lint:client` 退出码 0。

## DoD

- 在真实运行实例用浏览器走完整路径：Projects → 切到 Running sessions → 点击一个正在运行的会话行，不出现整页重载（`window` 标记存活、无 `beforeunload`），右侧聊天面板在同一文档内显示该会话；点击 Resident (idle) 组的行同样如此，且该行的 Close 按钮仍独立可用。
- 保留原生链接语义：Ctrl/Cmd/中键点击同一行仍能在新标签页打开 `/session/<id>`。
- `e2e/resident-running-view.spec.ts` 与 `RunningViewPhase.test.tsx` 全绿；`npm run typecheck`、`npm run lint:client` 全绿。
- 证据记录：给出点击前后 `window.__spa_marker`、重载标记与 `performance` navigation entry 的实际读数（应无新的 `startTime=0` navigate 条目），并附 AC1/AC2 命令输出。

## 验证记录

实现：`RunningView` 新增 `onSessionSelect(projectId, sessionId, provider)` 回调，`SidebarContent` 直接复用 Conversations 列表的 `onConversationResultClick`；行内 `<a>` 保留 `href`/`title`，`onClick` 在无修饰键且 `button===0` 时 `preventDefault()` 并调用回调。归属项目/提供者按 `projects` 与 session-hosts 快照（`sessions[].appSessionId/provider`，覆盖未被分页项目列表加载的 resident 行）反查，缺失时 `projectId=null`、provider 回落 `claude`（与 Conversations 路径一致）。

所有读数取自 merge develop（423cc2ae0）之后的最终提交 `110cdf9e8`：

- AC1：`npx playwright test e2e/resident-running-view.spec.ts` exit 0（3 passed，35.9s）。点击 Running 行前后：`marker=alive` → `marker=alive`；`reloadMarker=null` → `null`；navigation entries 点击前 `[{"startTime":0,"type":"navigate"}]`、点击后仍为同一条（无新增）；右侧 `h2[title]` 由 `null` 变为 `"Running view — in flight"`，URL 为 `/session/<runningId>`。Resident (idle) 行：`marker=alive`、`reloadMarker=null`、`h2[title]="Running view — idle a"`。同一条腿还读 Ctrl+点击在新标签页打开 `…/session/<runningId>`（popup URL），并在此后继续执行既有 close 腿（`close.request=200`、resident 组计数 2→0、badge 不变），证明 Close 按钮独立可用。
- AC2：`bash scripts/with-memory-cap.sh vitest run src/modules/sidebar/tests/RunningViewPhase.test.tsx` exit 0（6 tests passed）。新用例读原生事件 `defaultPrevented`：普通左键为 `true` 且回调收到 `['project-1', <running session>, 'claude']`；Ctrl/Cmd 点击为 `false` 且回调未调用；resident 行同法为 `true` 并收到自己的 sessionId。
- AC3：同一 e2e 腿读 `row.running.href=/session/<runningId>`；单测读两组行 `a[href="/session/<id>"]` 均在，既有 href/title 断言未改。
- AC4：`npm run typecheck` exit 0（三个 tsconfig）；`npm run lint:client` exit 0。
- 说明：e2e 腿在点击会话行时页面控制台出现一条 `400 Bad Request`（该 fixture 会话的 chat 数据请求），发生在打开 debug-agent fixture 会话时、与路由修复无关；spec 既有断言与 3 条测试全绿。反漂移 Touches 检查：`ANTI-DRIFT OK … 4 actual file(s), all within declared Touches`。

## Touches

- src/modules/sidebar/RunningView.tsx
- src/modules/sidebar/SidebarContent.tsx
- src/modules/sidebar/Sidebar.tsx
- src/modules/sidebar/tests/RunningViewPhase.test.tsx
- e2e/resident-running-view.spec.ts
- tasks/gap-running-view-session-row-document-navigation.md

## ADR-007 暗轴记录
该轴仍暗,理由:本任务只修复 RunningView 会话行的 SPA 路由拦截，不新增/搬迁模块或改变包依赖边界，无 L_D/L_G 读数来源。
