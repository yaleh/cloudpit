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
- [ ] `npx vitest run src/modules/chat/tests/agyComposerProviderLabel.test.tsx` exit 0，agy 标题与占位为 Antigravity，claude 仍为 Claude。
- [ ] `grep -nE "provider === '(cursor|codex|opencode)'" src/modules/chat/ChatInterface.tsx` 零命中。
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` exit 0，ChatInterface 行数不超过 1477，providerNameBranches=0 的 baseline 已按 shrink-only 更新。
- [ ] `npm run typecheck` exit 0。

## DoD
真实页面里 agy 会话的 composer 标题与输入占位显示 Antigravity；Claude、Cursor、Codex、OpenCode 的标签不变；ChatInterface 不再有 provider 名字分支，且没有越过 oversize 基线。只改文案或只跑单测不算完成。

## Touches
- tasks/gap-agy-composer-provider-label.md
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/tests/agyComposerProviderLabel.test.tsx (new)
- server/shared/tests/architecture-ratchet.baseline.json