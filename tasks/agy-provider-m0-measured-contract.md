---
id: agy-provider-m0-measured-contract
title: agy provider M0：把 ACP/headless 实测固化成契约、fixture 与 fake agy
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-481
---
## Proposal
本任务把 2026-12-07 对 agy 1.5.25 的只读实测固化成可复跑契约：ACP initialize、session/new、session/prompt、session/update、session/request_permission；headless stream-json 的 event=user 多轮输入；transcript_full.jsonl 行形状；conversation_summaries.db 元数据。本任务不实现产品代码，只产出文档、fixture 与 fake agy，供后续实现任务直接引用。实测证据在本会话与 2026-12-04 会话 1882522c，未测项必须显式留在 not-evaluated。

## Plan
1. 把本会话捕获的 ACP 帧与 headless 事件写入 fixture；每类帧至少保留一个真实样本，并标注来源命令与 agy 版本 1.5.25。
2. 写一个 fake agy 可执行文件与 fake ACP transport，使测试不需要真实 agy、网络或 ~/.gemini。
3. 写 agy-contract.test.ts，断言六类 ACP 帧与三类 headless 事件的字段形状、版本守卫、错误分支。
4. 写 docs/proposals/agy-provider-integration.md，逐条标注 measured、inferred、not-evaluated，未测项明确写缺口。
5. 运行单文件测试与 typecheck，确认 fixture 不读取真实会话数据。

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-contract.test.ts` exit 0：六类 ACP 帧与三类 headless 事件逐字段通过，缺失字段的假形态变红。
- [ ] fake agy 在临时 PATH 下可被 spawn，测试进程不读取真实 `~/.gemini/antigravity-cli`。
- [ ] 文档中的每条契约都带来源命令与 agy 1.5.25 读数；未测项明确标 not-evaluated，不写成已支持。
- [ ] `npm run typecheck` exit 0。

## DoD
文档、fixture 与 fake agy 真实驱动完成：在一个没有安装 agy 的隔离环境里，测试仍能复跑全部契约；后续实现任务可以直接引用这些文件，而不是重新猜测协议；文档能说清哪些能力已实测、哪些仍是缺口。

## Touches
- tasks/agy-provider-m0-measured-contract.md
- docs/proposals/agy-provider-integration.md (new)
- server/modules/providers/tests/agy-contract.test.ts (new)
- server/modules/providers/tests/fixtures/agy-acp-frames.jsonl (new)
- server/modules/providers/tests/fixtures/agy-transcript-rows.jsonl (new)
- server/modules/providers/tests/fixtures/fake-agy.mjs (new)
- server/modules/providers/tests/helpers/fake-agy-executable.ts (new)
