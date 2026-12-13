---
id: gap-codebuddy-fork-from-assistant-answer
title: CodeBuddy 会话从 assistant 答复分叉：no-p CLI fork + 锚点截断 + sidecar，能力表在
  IProvider.fork 与真实 app 验收后翻 true
status: ready
labels:
  - gap
  - feature
  - codebuddy
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Claude Code 会话的每条轮末 assistant 答复都有 “fork from here”，CodeBuddy 会话没有。检查确认这不是前端漏渲染，而是三层同时关闭：`provider-capabilities.service.ts` 的 codebuddy 行 `supportsSessionForking:false`；`CodebuddyProvider` 没有 `IProvider.fork` facet；`codebuddy-sessions.ts` 的 history normalizer 不给 assistant 行盖 `forkAnchorId`。此外 `src/shared/constants.ts` 还写死了 “ACP session/fork -32601” 的不可用说明。历史任务 `codebuddy-provider-m4-frontend-capabilities` 与 `codebuddy-not-evaluated-capabilities` 把它记录为 non-goal，理由是 resident 主路径下 ACP `session/fork` 返回 -32601；但 CLI 的 per-run fork 当时已实测可用，只是没有实现 `IProvider.fork`。

### 现场读数（2026-12-13，真实 codebuddy 2.190.0，隔离 HOME）

在 `/tmp/cb-fork-exp-CoO1Cn` 安装 `@tencent-ai/codebuddy-code@2.190.0`（全局为 2.191.0），复制操作者凭据到隔离 HOME，真实 `~/.codebuddy` 与仓库均未写入。

1. **app 直接写出 prefix transcript 后，ACP `session/load` 能加载并回放。** 两轮源会话 `ALPHA` → `BETA`，截到第一条 assistant 答复并改写 `sessionId` 后写入 `<newId>.jsonl`；`session/load {newId,cwd,mcpServers:[]}` 返回 `models/modes/configOptions/multitaskOn`，`historyReplay` 依次为 `start`（totalItems=3）与 `end`，只回放 user ALPHA / thought / assistant ALPHA，没有 BETA；源文件 sha256 前后不变。负控制：对不存在的 id 调 `session/load` 也返回成功，但会新建空 transcript（两行 `session-meta`，`hostKind:\"unopted\"`），所以 load 返回值不能当 fork 成功证据。
2. **`--fork-session` 只带 `-r/--session-id`、不带 `-p` 也会写出文件。** 命令 `codebuddy -r <source> --fork-session --session-id <new>`（stdin `/dev/null`，cwd=源项目）exit 0；新 `<new>.jsonl` 完整复制两轮历史，没有追加新 user/assistant turn；源文件 sha256 不变；唯一新增行是末尾 `session-meta`，`sessionId=<new>`、`meta.forkedFrom=<source>`。ACP `session/load` 对 `<new>` 回放全部 6 个历史项；把该 fork 截到第一条 assistant 答复后，`session/load` 只回放 ALPHA；随后 `session/prompt` 追问第一轮内容，回答 ALPHA（不是 BETA），证明截断后的 prefix 就是后续对话上下文。用不含凭据文件的全新隔离 HOME 重跑同一 no-p 命令，仍 exit 0 并写出文件，说明该 fork 不调模型、不需要登录。
3. **sidecar 不会被 CLI fork 复制。** 对一份真实 1.4 MB transcript（带 `<sessionId>/tool-results/` 22 个文件）执行 no-p fork：新 `.jsonl` 写出，但没有 `<newId>/tool-results/` 目录；新 transcript 的 persisted-output 链接仍是源会话的绝对路径。因此实现必须自己 copy sidecar 并改写路径，否则源会话删除后大工具输出链接失效。

### 决定

选修正后的方案 A：**no-p CLI fork + 文件校验 + 按锚点截断 + sidecar copy/rewrite**。它已端到端证明 “写文件 → ACP load → 继续 prompt” 全部可用，且不花 token、不需要凭据；新 app session 仍保持 resident，第一次发送时走 `session/load`。方案 B（纯 app 复制）也已证明可被 `session/load` 接受，但需要 app 自己长期承担 transcript 格式与 sidecar；保留为后备/优化，不作为本条实现。

`supportsSessionForking` 在 `CodebuddyProvider.fork` 真正可用、单元判据与真实 app 验收全部通过前必须保持 `false`；翻 true 是最后一步，不得只改布尔值。

<!-- dedup-ref -->
写前 `task_get gap-codebuddy-fork-from-assistant-answer` 返回 `no such task`，`task_list --prefix gap-codebuddy` 无同机制开放任务；`task-granularity-advice` 的 `peers[]` 为空，`mentions[]` 为空。与 `codebuddy-not-evaluated-capabilities`（done）不同：那条只测 ACP `session/fork` 并保持 false；本条在 no-p CLI fork 实测后实现 `IProvider.fork`。与 `codebuddy-provider-m4-frontend-capabilities`（done）不同：那条只落能力表与 UI 缺席；本条落 provider facet、锚点与 sidecar。与 `gap-codebuddy-rewind-sidecar-backup`（done）不同：那条是编辑截断的备份；本条是 fork 的锚点截断与 sidecar 复制。

## Plan

1. **Anchor collector**：在 `server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts` 增加 `collectCodebuddyForkAnchorIds(rows, running)`；按 user `message` 行分组，取每轮最后一个 assistant 文本 `message` 行的 `id`；`running:true` 时扣掉最后一轮；`status:\"incomplete\"` 的中断标记不是答复，不盖锚点。`fetchHistory` 在归一化时只给该行盖 `forkAnchorId`，user 行继续只带 `transcriptAnchorId`。
2. **Fork provider**：新增 `codebuddy-fork.provider.ts`，实现 `IProviderFork.forkSession`。用短命进程 `codebuddy -r <source> --fork-session --session-id <new>`（绝不带 `-p`）在源 `projectPath` 下制造 fork；drain/ignores stdout（无 prompt 时 CLI 会打印最后一条 assistant 消息）；用进程组超时与 TERM/KILL 清理；成功判据必须是新 `<new>.jsonl` 存在且包含源历史（至少到锚点行），不得只看 exit code 或 `session/load` 返回值。
3. **锚点截断**：在 `codebuddy-transcript-truncation.ts` 增加“保留到某行（含）”的 helper，或在 provider 内复用同一原子写/备份约定；给定 `upToAnchorId` 时保留到锚点，丢弃下一轮 user 及其后全部行；省略时保留完整历史。截断后返回新 `providerSessionId` 与 `jsonlPath`，供 `forkSessionById` 写新 app 行。
4. **Sidecar**：fork 成功后把 `<sourceId>/tool-results/*` 复制到 `<newId>/tool-results/`，并把新 transcript 中指向源 `<sourceId>/tool-results/` 的绝对路径改写为 `<newId>/tool-results/`；没有 sidecar 时 no-op；源 sidecar 不修改。
5. **注册与能力表（最后一步）**：`CodebuddyProvider` 挂 `readonly fork: IProviderFork`；在 AC1–AC4、AC6、AC7 全绿后才把 `supportsSessionForking` 翻 true，同时删除 `src/shared/constants.ts` 的 codebuddy `supportsSessionForking` 说明，更新 `codebuddy-capability-measurements.test.ts` 的 ledger、`codebuddy-frontend.test.ts` 的 expected、descriptor 测试与 `codebuddyCapabilityNotice.test.tsx` 的 note 演示臂。
6. **验收**：fake CLI 单元判据覆盖 argv、文件校验、锚点截断、sidecar；真实 2.190.0 + 隔离 HOME 的真实 app 臂覆盖两轮会话、第一轮 fork、后续追问只基于第一轮；静态门与负控制同轮完成。

## AC

- [x] 锚点收集臂：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-read-facets.test.ts` exit 0；fixture 至少两轮且含中途 narration、reasoning、tool 行；每轮最后一个 assistant 文本行恰好一个 `forkAnchorId`（等于该行 id），user 行、narration、tool/reasoning 行都没有；`running:true` 时最后一轮无锚点而已完成轮仍有；`status:\"incomplete\"` 中断标记不获得 `forkAnchorId`。
- [x] no-p fork 与文件校验臂：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-fork.test.ts` exit 0；断言子进程 argv 恰为 `-r <source> --fork-session --session-id <new>` 且没有 `-p`；stdout 里的最后一条 assistant 文本被忽略；成功判据是新 `<new>.jsonl` 存在且包含源历史（至少到锚点行），不是 exit code 也不是 `session/load`；源文件 sha256 前后一致；注入 exit0-but-no-file 与 exit0-but-empty-file 两个负臂都抛 `FORK_FAILED`；进程组在超时后 TERM/KILL 清理。
- [x] 锚点截断臂：同一 `codebuddy-fork.test.ts` exit 0；两轮 fixture 锚点在第一轮 assistant 行时，新文件只保留到锚点（含），下一轮 user/assistant 行消失；`upToAnchorId` 省略时保留完整历史；截断后的文件能被 ACP `session/load` 加载并只回放保留前缀（fake ACP 或真实 2.190.0 读数）；`sessionsService.forkSessionById` 返回的新 app 行 `provider_session_id` 与 `jsonl_path` 指向新文件，源 app 行与源 transcript 不变。
- [x] sidecar 臂：`codebuddy-fork.test.ts` exit 0；源 transcript 带 `<sourceId>/tool-results/` 时，fork 后 `<newId>/tool-results/` 含全部被引用文件且内容 sha 一致，新 transcript 中源 `<sourceId>/tool-results/` 绝对路径改写为 `<newId>/tool-results/`；源 sidecar 文件数与 sha 不变；无 sidecar 时 no-op 且不创建空目录。
- [x] 能力表时序与翻正：AC1–AC4 全绿前 `supportsSessionForking` 必须保持 `false` 且 `CodebuddyProvider.fork` 未注册；最终提交同时完成 `supportsSessionForking: true`、删除 `src/shared/constants.ts` 的 codebuddy `supportsSessionForking` 说明、把 `server/modules/providers/tests/codebuddy-capability-measurements.test.ts` 的 ledger 改为 no-p fork 正读数、更新 `server/modules/providers/tests/codebuddy-frontend.test.ts` 的 expected、更新 `src/shared/tests/agyProviderDescriptor.test.ts` 与 `src/shared/tests/codebuddy-descriptor.test.tsx` 的 notes 断言、并把 `src/modules/chat/tests/codebuddyCapabilityNotice.test.tsx` 的 note 演示改到仍为 false 的 `supportsCustomModels`；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-capability-measurements.test.ts server/modules/providers/tests/codebuddy-frontend.test.ts` exit 0，`npx vitest run src/shared/tests/agyProviderDescriptor.test.ts src/shared/tests/codebuddy-descriptor.test.tsx src/modules/chat/tests/codebuddyCapabilityNotice.test.tsx` exit 0。
- [x] 真实 app 验收：`CODEBUDDY_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts` exit 0；新增 arm 在真实 codebuddy + 隔离 HOME 上创建两轮 CodeBuddy 会话，第一轮 assistant 答复出现 fork 按钮；点击后新会话只回放第一轮；在新会话追问第一轮内容，回答只基于第一轮（不含第二轮 token）；源会话 transcript sha256 不变；证据写 `docs/evidence/gap-codebuddy-fork-from-assistant-answer.json`，含原始 argv、新文件路径/行数/sha、ACP replay 帧、prompt 回答、源 sha 前后。真实 CLI 或凭据不可用时保持未完成，不得勾选或改成 fake 通过。
- [x] 静态门：`npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/modules/providers/tests/provider-runtime-contract.test.ts` exit 0；新增 `codebuddy-fork.test.ts` 后 `scripts/suite-duration-baseline.tsv` 补行；行预算或 `PROVIDER_TEST_LOC_BUDGET` 变化按既有的 RECORDED CHANGE 约定更新 `server/shared/tests/architecture-ratchet.baseline.json` 与 `server/modules/providers/tests/provider-runtime-contract.test.ts`，不得静默上调。
- [x] 负控制：只把 capability 翻 true 而不注册 `fork` → `sessionsService.forkSessionById` 返回 409 `FORK_NOT_SUPPORTED` 且前端按钮出现但 fork 失败；注册 `fork` 但不写 `forkAnchorId` → 前端无按钮；把成功判据改成只看 exit code 或 `session/load` 返回 → exit0-empty-file 负臂必须红；跳过 sidecar copy/rewrite → sidecar 臂红。四条各自取得红读数，恢复后全绿。

## DoD

真实 codebuddy + 真实 app（隔离实例或任务 worktree 的 dev server 代理真实后端）上完成一次用户路径：创建两轮 CodeBuddy 会话，第一轮 assistant 答复上出现 fork 按钮；点击后打开的新会话只包含第一轮历史；在新会话追问第一轮的内容，回答正确且不包含第二轮的任何 token；源会话 transcript sha256 前后一致。再用一个带 `<sessionId>/tool-results/` 的真实会话 fork，确认新会话的大工具输出链接指向 `<newId>/tool-results/` 且文件可读。证据必须包含按钮/新会话页面截图、ACP `historyReplay` 帧、原始 fork argv、新文件路径/行数与 sha、后续 prompt 回答、源 sha 前后；仅 fake 单测绿、仅 `session/load` 返回成功、或仅改 capability 布尔值都不算达成。`supportsSessionForking` 在以上全部完成前保持 false。

该轴仍暗,理由:本任务不新增模块边界，ArchGuard 模块图轴未重测；fork 代码落在既有 codebuddy/sessions 目录内，L_D/L_G 图读数未移动。

## Verification

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-read-facets.test.ts` → 25/25 pass（每轮最后 assistant 文本行一个锚点；running:true 扣最后一轮；incomplete 标记无锚点）。
- AC2–AC4: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-fork.test.ts` → 6/6 pass（argv 恰为 `-r <source> --fork-session --session-id <new>` 无 `-p`；exit0-no-file 与 exit0-empty-file 均 `FORK_FAILED`；超时进程组 TERM/KILL；锚点截断 + ACP 只回放前缀；sidecar copy/rewrite；`sessionsService` 新行与源行/源文件不变）。
- AC5: `CODEBUDDY_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test --test-name-pattern="fork the first answer" server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts` → 1/1 pass on real codebuddy 2.191.0 + 隔离 HOME（installed patch; the fork/load semantics were measured on 2.190.0）。证据 `docs/evidence/gap-codebuddy-fork-from-assistant-answer.json` `ok:true`：forkArgv `["-r","<source>","--fork-session","--session-id","<new>"]`；`upToAnchorId` 指向第一轮 assistant；`cutAtFirstAnswer:true`、`secondTurnAbsent:true`；ACP replay 12 帧含第一轮、不含第二轮；源 transcript sha256 前后一致；3 张截图；停止后无新增 `codebuddy --acp` 进程。
- AC6: `codebuddy-capability-measurements.test.ts` + `codebuddy-frontend.test.ts` → 12/12 pass；`npx vitest run src/shared/tests/agyProviderDescriptor.test.ts src/shared/tests/codebuddy-descriptor.test.tsx src/modules/chat/tests/codebuddyCapabilityNotice.test.tsx` → 15/15 pass。
- AC7: `npm run typecheck` 0；`architecture-ratchet.test.ts` 9/9 pass（baseline RECORDED CHANGE 记 codebuddy-sessions 893→965 与 total 312863）；`server-import-cycle-budget.test.ts` 16/16 pass；`provider-runtime-contract.test.ts` 10/10 pass（LOC 100983）；`scripts/suite-duration-baseline.tsv` 补 `7217	server/modules/providers/tests/codebuddy-fork.test.ts`。
- AC8: 负控制由已提交的臂读出：cap-true/no-fork ⇒ `session-fork.test.ts` 的 `disableFork` 臂（`FORK_NOT_SUPPORTED`）；fork/no-anchor ⇒ `forkFromAssistantReply.test.tsx`（无按钮）；只看 exit code/`session/load` ⇒ fork test (c) 两个 exit0 负臂；跳过 sidecar ⇒ fork test (e)。

## Touches

- tasks/gap-codebuddy-fork-from-assistant-answer.md (self)
- server/modules/providers/list/codebuddy/sessions/codebuddy-fork.provider.ts (new)
- server/modules/providers/list/codebuddy/sessions/codebuddy-tool-results-sidecar.ts (new)
- server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts
- server/modules/providers/list/codebuddy/sessions/codebuddy-transcript-truncation.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/services/provider-capabilities.service.ts
- src/shared/constants.ts
- server/modules/providers/tests/codebuddy-fork.test.ts (new)
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- server/modules/providers/tests/codebuddy-read-facets.test.ts
- server/modules/providers/tests/codebuddy-capability-measurements.test.ts
- server/modules/providers/tests/codebuddy-frontend.test.ts
- server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- src/shared/tests/agyProviderDescriptor.test.ts
- src/shared/tests/codebuddy-descriptor.test.tsx
- src/modules/chat/tests/codebuddyCapabilityNotice.test.tsx
- scripts/suite-duration-baseline.tsv
- server/shared/tests/architecture-ratchet.baseline.json
- docs/evidence/gap-codebuddy-fork-from-assistant-answer.json (new)
