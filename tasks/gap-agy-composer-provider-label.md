---
id: gap-agy-composer-provider-label
title: agy composer 标签落到 Claude：改用 provider descriptor 输出 Antigravity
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
agy 在 ChatInterface 的 selectedProviderLabel 三元链里没有分支，落到最后的 t('messageTypes.claude')，因此 composer 标题与输入占位显示 Claude。该三元链还硬编码了 cursor、codex、opencode 三个 provider 名，architecture-ratchet 的 providerNameBranches 对 ChatInterface 记 3。改为从 PROVIDER_DESCRIPTORS 读取 messageLabelKey 与 displayName，既修 agy，又去掉名字分支。

## Plan
1. 在 ChatInterface 引入 PROVIDER_DESCRIPTORS。
2. 把 selectedProviderLabel 的三元链替换为 descriptor.messageLabelKey 的 t() 查询，defaultValue 用 descriptor.messageLabelDefault ?? descriptor.displayName。
3. 新增 agyComposerProviderLabel.test.tsx，用现有 ChatInterface 与 composer harness 断言 agy 的标题与占位含 Antigravity，并抽查 claude 仍为 Claude。
4. 跑 architecture-ratchet；ChatInterface 行数不得高于 baseline 1477；providerNameBranches 从 3 降到 0，按 shrink-only 更新 baseline。
5. 跑 typecheck 与相关 composer 测试。

## AC
- [x] `npx vitest run src/modules/chat/tests/agyComposerProviderLabel.test.tsx` exit 0，agy 标题与占位为 Antigravity，claude 仍为 Claude。
- [x] `grep -nE "provider === '(cursor|codex|opencode)'" src/modules/chat/ChatInterface.tsx` 零命中。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` exit 0，ChatInterface 行数不超过 1477，providerNameBranches=0 的 baseline 已按 shrink-only 更新。
- [x] `npm run typecheck` exit 0。

## DoD
真实页面里 agy 会话的 composer 标题与输入占位显示 Antigravity；Claude、Cursor、Codex、OpenCode 的标签不变；ChatInterface 不再有 provider 名字分支，且没有越过 oversize 基线。只改文案或只跑单测不算完成。

## 验证记录（2026-12-08）

- AC1: `npx vitest run src/modules/chat/tests/agyComposerProviderLabel.test.tsx` → 4/4 passed，exit 0。用例挂载真实的 ChatInterface + ChatComposer（仅 session/provider hooks 用 double），断言 (a) agy heading/placeholder 含 Antigravity、(b) claude 仍为 Claude、(c) 五个 provider 各自读 descriptor displayName、(d) 源码不再有 provider 名字比较分支。
- AC2: `grep -nE "provider === '(cursor|codex|opencode)'" src/modules/chat/ChatInterface.tsx` → 零命中（exit 1）。
- AC3: `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → 6/6 pass，exit 0。基线里 `providerNameBranches` 的 `src/modules/chat/ChatInterface.tsx` 条目已移除（3→0，shrink-only），`oversizeFiles` 保持 1477，实测 `wc -l` = 1477。
- AC4: `npm run typecheck`（client + server + scripts 三个 tsconfig）→ exit 0。
- 相关 composer 回归：`npx vitest run composerModelProviderOption.test.tsx chatComposerResponsive.test.tsx` → 25/25 passed。

DoD 真实页面读数（任务 worktree 的 vite dev :5199 代理在线 :3001；Playwright + Chromium，真实项目数据，仅在浏览器层把 selectedProvider 偏好路由为被测值）：
- agy：permission heading = `How should Antigravity actions be approved?`；textarea placeholder = `Type / for commands, @ for files, or ask Antigravity anything...`。
- claude：permission heading = `How should Claude actions be approved?`；placeholder = `Type / for commands, @ for files, or ask Claude anything...`。
- 红先行对照：把 ChatInterface 暂还原为 develop 版本并等待 HMR 后，agy 页读到的 heading/placeholder 都是 Claude；恢复修复文件（sha256 6251e704…）后重测读到 Antigravity。两向读数来自同一页面路径，页面无 pageerror。

该轴仍暗,理由:本任务只把视图内的文案来源改到既有 PROVIDER_DESCRIPTORS 表并删除一个名字分支，未改变模块/包边界、导入图或架构层，L_D/L_G 无可归因变化。

## Touches
- tasks/gap-agy-composer-provider-label.md
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/tests/agyComposerProviderLabel.test.tsx (new)
- server/shared/tests/architecture-ratchet.baseline.json