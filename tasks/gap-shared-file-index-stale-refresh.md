---
id: gap-shared-file-index-stale-refresh
title: 共享 files-index 陈旧失效：服务端 TTL + 客户端标脏/激活重取 + ETag 304
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

（2026-12-10 实读）在编辑框输入 `@coding-` 不显示 `docs/coding-agent-integration-guide.md`。该文件 11:05 才由外部 `git commit` 进入索引，而应用 10:24 启动、标签页更早加载。匹配链路本身正确：`GET /api/file-tree/projects/:id/files-index` 现返回 6522 条且含该文件，新开页面输入 `@coding-` 可正常命中。缺陷在两层缓存都不感知外部写入：

- 前端 `src/modules/file-tree/hooks/useProjectFileIndex.ts` 用模块级 `Map<projectId, Promise>` 缓存，页面生命周期内永不失效（线上 bundle 对应 `const Mx = new Map`）。
- 服务端 `server/modules/file-tree/file-tree.service.ts` 的 `fileIndexCache` 只在应用内四个变更路由调用 `invalidateFileIndex` 时失效；外部 `git commit`、agent 直接写盘不触发。

索引由 `git ls-files --cached --others --exclude-standard` 构建，包含未跟踪文件，因此以 `.git/index`/HEAD 做指纹并不完整；本文以 TTL 作为刷新原语。4 小时活动实测：33 次回合结束、4 条含 `@` 的消息、10 次索引内容变化；推荐方案下网络重取约 4–20 次，单次 304 约 25–30ms、内容变更时 1.35MB 正文约 30–40ms。

范围：服务端 TTL；前端缓存条目的新鲜度、失效与订阅；三类激活触发（`@` 提及、命令面板打开、裸名解析）；会话回合结束与应用内文件变更只标脏。非范围：fs.watch/WebSocket 推送；Files 搜索索引 `useFileTreeSearchIndex.ts`（磁盘真相、独立缓存）；语音标识符加载器（每次挂载读一次）；索引 payload 形状。

## Plan

1. 服务端：`FileTreeServiceDependencies` 增加可选 `indexCacheMaxAgeMs`（默认 5000）与 `now`（默认 `Date.now`）；`listProjectFileIndex` 的缓存条目改为 `{ promise, settledAt }`，请求时 `now() - settledAt >= indexCacheMaxAgeMs` 就重建（并发请求仍 join 同一 Promise），`settledAt` 在 Promise 落定时写入而不是发起时；应用内 `invalidateFileIndex` 行为不变。重建失败保留上一份成功结果并记录，避免瞬时错误把引用面清空。
2. 前端缓存：`useProjectFileIndex.ts` 的条目改为 `{ files, etag, settledAt, pending, listeners }`，导出 `invalidateProjectFileIndex(projectId)`（只标脏、保留旧数组、通知订阅者）与 `refreshProjectFileIndex(projectId)`（跳过 TTL 立即重取）；`loadProjectFileIndex(projectId, { fresh?: boolean })` 在新鲜期内直接返回，过期则发起重取并先返回旧数组（stale-while-revalidate），`fresh: true` 时等待重取结果供裸名解析使用；用 `api.getFileIndex(projectId, { headers: { 'If-None-Match': etag } })` 条件请求，`status === 304` 时保留同一数组引用并刷新 `settledAt`（`response.ok` 对 304 为 false，必须显式处理，否则会把 304 读成空项目）；重取失败保留旧数组并按 30s 退避；订阅通过 `useSyncExternalStore` 或等价机制让已挂载消费者在后台刷新落定时重渲染。
3. 触发点：`useFileMentions.tsx` 在进入 mention 模式的边沿（`@` 后无空格由 false→true）调用 `refreshProjectFileIndex(projectId)`；命令面板经 `useFilesSource` 的 `enabled` 由 false→true 复用 hook 的激活重取（不改该文件）；`useFileOpenResolver.ts` 解析前用 `loadProjectFileIndex(projectId, { fresh: true })`；`FileTree.tsx` 的 `refreshDirectory` 与头部刷新按钮调用 `invalidateProjectFileIndex`；`ChatInterface.tsx` 包装 `markSessionIdle`，用 `selectedSession.__projectId ?? selectedProject.projectId` 调用 `invalidateProjectFileIndex`（不立即拉取）。
4. 回归测试：服务端在 `file-tree-index.test.ts` 用注入时钟断言 TTL 内一次 git 列举、过期后重建可见新文件、应用内变更立即失效；前端在 `projectFileIndex.test.tsx` 断言失效后 N 个已挂载消费者只发一次新请求、刷新期间保留旧数组、304 保持数组引用、失败保留旧列表、既有「新鲜期内一项目一请求」仍绿；新增 `src/modules/chat-composer/tests/fileMentionRefresh.test.tsx` 断言 `@` 激活只触发一次且 TTL 内后续输入不再请求；对 `ChatInterface.tsx`/`FileTree.tsx` 的接线做源码断言，并单测项目解析（`__projectId` 优先、选中项目兜底）。
5. 验证：先跑定向测试与 `npm run typecheck`/`npm run lint`，再按 DoD 在真实浏览器做外部写入 → `@` 命中、304/200 读数与失败保留旧列表的实测。

## Acceptance Criteria

- [x] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/file-tree/tests/file-tree-index.test.ts` 退出 0；新增用例断言：同一 TTL 内两次读取只触发 1 次 `listGitFiles`；推进注入时钟越过 TTL 后为 2 次且新文件出现在结果中；应用内文件变更后立即重读可见。
- [x] AC2 `bash scripts/with-memory-cap.sh vitest run src/modules/file-tree/tests/projectFileIndex.test.tsx` 退出 0；新增用例断言：3 个已挂载消费者下 `invalidateProjectFileIndex` 只产生 1 次新请求；重取期间 `files` 保持旧数组；304 响应后数组引用不变且 `getFileIndex` 收到 `If-None-Match`；重取失败后旧列表保留；既有「新鲜期内一项目一请求」用例仍通过。
- [x] AC3 `bash scripts/with-memory-cap.sh vitest run src/modules/chat-composer/tests/fileMentionRefresh.test.tsx` 退出 0；输入 `@` 时 `refreshProjectFileIndex` 恰好调用 1 次，继续输入字符在 TTL 内不再调用，切换项目后可再次触发。
- [x] AC4 回合结束接线：`ChatInterface.tsx` 在 `markSessionIdle` 路径调用 `invalidateProjectFileIndex`，项目取 `selectedSession.__projectId`、缺失时取 `selectedProject.projectId`；`FileTree.tsx` 的 `refreshDirectory` 与头部刷新调用 `invalidateProjectFileIndex`。两者由源码断言 + 项目解析单测钉住。
- [x] AC5 既有口径不回归：`projectFileIndex.test.tsx` 中三个引用消费者仍经 barrel 读共享索引、无 `getFiles`、无跨模块深导入；`useFileTreeSearchIndex` 不被接入本缓存。
- [x] AC6 `npm run typecheck` 与 `npm run lint` 退出 0。
- [x] AC7 anti-drift：`git diff --name-only develop...HEAD` 只列出 `## Touches` 内文件（新增测试文件与任务文件已声明）。

## DoD

真实对象验证（浏览器，非仅测试）：

1. 打开 claudecodeui 项目、保持标签页不刷新、编辑框处于可输入状态。
2. 在应用之外（shell）新建未跟踪文件 `docs/zz-index-refresh-probe.md`（或用 `git commit` 新增一个文件）；不通过应用的文件树接口。
3. 在 30 秒内（服务端 TTL 5s + 客户端 TTL 15s 的上界）输入 `@zz-index-refresh`：下拉框出现该文件；同一标签页无需刷新。
4. 网络读数：未变更时的重取为 304、0 字节；发现变更的那次为 200，条目数 +1；刷新期间下拉框不清空。
5. 失败路径：让该端点返回 500 或断网后再次触发，已加载列表保持，不出现空下拉框。
6. 删除探针文件，记录证据：网络状态/字节数读数、条目数前后、DOM snapshot 或截图；注明浏览器与标签页数量。
7. 明确写出未改动 Touches 之外的文件；`git status` 仅剩探针文件已清理。

### DoD evidence (2026-12-10)

- 浏览器：Chromium 153.0.8010.12 headless，1 个标签页；隔离实例（worktree dist-server，复制 auth.db），项目 `DO-PROBE-claudecodeui-wt` → worktree 路径。
- 外部写入前：files-index 200，1658037 B，6539 条；`@zz-index-refresh` 下拉无探针（0 匹配）。
- 外部写入 `docs/zz-index-refresh-probe.md` 后（>5s）：激活重取 200，1658208 B，6540 条（+1），ETag 由 `W/"194cb5-…"` 变 `W/"194d60-…"`；下拉出现 `zz-index-refresh-probe.md`（2 处 DOM 命中：名称与相对路径），同一标签页未刷新。
- 未变更重取（无 route 拦截）：304，`If-None-Match: W/"194d60-Tx4ViGyyFw8P5qP5KnVKilSvDuI"`，0 字节；延迟 1.5s 的对照轮显示刷新期间下拉仍保有探针条目（不清空）。
- 失败路径：`context.setOffline(true)` 后重新进入 mention 模式，无新响应，旧列表保留，下拉仍有探针。
- 首轮两处读数说明：① 交互动作的输入框会恢复服务端草稿，若草稿已含 `@`，mention 模式在挂载时即为真，不构成 false→true 边沿——清空草稿后重测；② Playwright `route.continue()` 重发的请求被 Express 的 `req.fresh` 判为非 fresh，故延迟对照轮读到 200 而非 304，无拦截轮读到真实 304。
- 探针文件已删除；`git status --porcelain` 仅剩本任务声明文件。

## ADR-007 record

该轴仍暗,理由:本任务只改运行时缓存新鲜度与条件请求路径，未改变 server 模块依赖图，无 L_D/L_G 可比读数。

## Touches

- server/modules/file-tree/file-tree.service.ts
- server/modules/file-tree/file-tree.module.ts
- server/shared/types/file-tree.ts
- server/modules/file-tree/tests/file-tree-index.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/file-tree/hooks/useProjectFileIndex.ts
- src/modules/file-tree/index.ts
- src/modules/file-tree/FileTree.tsx
- src/modules/file-tree/tests/projectFileIndex.test.tsx
- src/modules/chat-composer/hooks/attachments/useFileMentions.tsx
- src/modules/chat-composer/tests/fileMentionRefresh.test.tsx (new)
- src/modules/project-workspace/hooks/useFileOpenResolver.ts
- src/modules/chat/ChatInterface.tsx
- tasks/gap-shared-file-index-stale-refresh.md

## Blocker

**2026-12-10T06:42:32.954Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/modules/file-tree/file-tree.service.ts 1007→1077 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：18ee3d6c-a00a-4576-bea0-181c60c73646
