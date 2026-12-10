---
id: codebuddy-provider-m0-measured-contract
title: codebuddy provider M0：把 ACP/headless/凭据实测固化成契约、fixture 与 fake codebuddy
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-487
---
## Proposal
本任务把 2026-12-10 对 codebuddy 2.190.0 的只读实测固化成可复跑契约：ACP 的 initialize、session/new、session/prompt、session/update（10 类）、session/request_permission 三选项、cancel 的通知形态、未登录时 initialize 成功但后续方法回 -32000 这一对读数，以及 headless `-p` 的 result 行形状。产出物只有 fixture、fake codebuddy、一个测试文件与一份文档，不改任何生产模块，目的是让后续 M1..M5 直接引用这些契约而不必重新猜协议。

实测证据见 docs/proposals/codebuddy-provider-integration.md §1.1、§2、§8、§9.1，原始帧留在本会话 scratch 目录（cap.json、cap2.json、probe16.frames.jsonl）。未测项必须显式留在 not-evaluated：文件/资源类附件、`thought_level` 的真实 reasoning 花费、`allow_always` 的会话级白名单效果、同步器对 memory 与 tool-results 的排除是否足够。

## Plan
1. 从 scratch 的真实帧里各取样本写入 fixture，格式与 agy-acp-frames.jsonl 对齐，每条带 `class`、`provenance`、`sourceCommand`、`codebuddyVersion`。注意两个样本的保存层不同：cap.json 已是完整信封（含 sessionId、update、_meta），**不要**再包一层；cap2.json 是已解包的 update，需要包回 `params.update`；probe16.frames.jsonl 是原始逐行信封。
2. 脱敏：删除 `traceparent`、`baggage`、hostname、任何 token 与 accessToken 值，只保留键名。fixture 不得出现真实账号昵称。
3. 写 fake-codebuddy.mjs，只实现 §8 列出的 measured 动词，并逐条落实守卫：10 类 sessionUpdate 都能发；tool_call 同 id 双帧（other 后转 read/edit/execute）；权限请求三选项；cancel 仅通知形态且收到带 id 的 cancel 回 -32601；set_model 对未知 id 也回显；session/set_mode 白名单校验（`{mode:"plan"}` 回 -32602、非法值回 -32603 且当前值不变）；`clientCapabilities:{}` 时 agent 自己执行工具、结果落 tool_call_update.rawOutput；未登录臂 initialize 成功声明 loadSession:true 然后 session/new 回 -32000 且 data.category 为 auth；session/load 的 historyReplay 边界；reject 渗到下一轮的 cancelled 加 outcome:CANCELLED 但正文完整；未登录与被信号中断时 exit 0。
4. 所有 session/update 必须用真实信封 `{"method":"session/update","params":{"sessionId":…,"update":{…}}}` 发出，禁止裸发 `{sessionUpdate:…}`，否则适配器的错位会被 fake 掩盖。
5. 写 codebuddy-contract.test.ts：从 fixture 读帧断言字段形状，spawn fake 走 initialize、session/new、两轮 prompt、cancel、未登录臂，版本守卫拒绝非 2.190.0，并用临时 PATH 保证不读真实 ~/.codebuddy。
6. 写 docs/proposals/codebuddy-provider-integration.md 的实测部分（已存在则补齐 provenance），每条读数标 measured、inferred 或 not-evaluated。

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-contract.test.ts` exit 0，且把任一 fixture 帧删掉一个必需字段时该测试变红（用一次性变异手工确认，不留变异在代码里）。
- [x] fake codebuddy 在只有临时 HOME 与临时 PATH 的进程里可被 spawn；同一 PATH 下 `command -v codebuddy` 为空，测试仍全绿。
- [x] 版本守卫：fake 报 2.190.0 时放行，报 2.189.9 或空版本时测试拒绝并给出可读错误，不静默降级。
- [x] 未登录臂被真实复现：initialize 成功且 agentCapabilities.loadSession 为 true，紧随的 session/new 回 -32000 且 data.category 为 auth；把该用例删掉会让「握手即可用」这个错误判断重新通过。
- [x] fixture 内 `grep -c 'accessToken\|traceparent\|baggage'` 为 0（只允许键名在 schema 说明里出现），且不含真实 hostname 与账号昵称。
- [x] `npm run typecheck` exit 0。

## DoD
在一个没有安装 codebuddy 的隔离环境里，这组测试仍能复跑全部已实测契约：10 类 sessionUpdate、三选项权限、通知形态的 cancel、set_mode 白名单与 set_model 回显的对照、未登录 -32000、historyReplay 边界、reject 渗入下一轮。后续 M1..M5 的任务可以直接引用 fixture 与 fake，而不是重新猜协议；文档能逐条说清哪些能力已实测、哪些仍是缺口。仅「测试文件存在」不算达成。

## 验证记录
工作树 `codebuddy-provider-m0-measured-contract`，任务提交 `8260b84b6`，已 `merge develop` 后为 `45891f563`；以下读数均在该合并树上实测：

- 契约测试：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-contract.test.ts` → exit 0，27/27 通过。
- 一次性变异：删掉 `acp-session-update-tool-call-update-completed` 的 `frame.params.update.rawOutput.text` → 同一命令 exit 1（形状校验与双帧 kind 两条红）；随后 `git checkout --` 复原，工作树无残留变异。
- 隔离 spawn：沙箱 PATH 只含一个私有 `node` 符号链接；`/bin/sh -c 'command -v codebuddy'` 在该 PATH 下 status≠0、stdout 为空，fake 由绝对路径 spawn，测试全绿。
- 版本守卫：`--version` = 2.190.0 放行；`2.189.9` 与空版本抛 `unexpected codebuddy version …`（可读错误）。
- 未登录臂：initialize 成功且 `agentCapabilities.loadSession:true`；紧随的 session/new 回 `-32000 "Authentication required"` + `data.category:"auth"`；测试同时断言「握手看起来可用」为 true。
- fixture 脱敏：两个 fixture 文件 `grep -c 'accessToken\|traceparent\|baggage'` 均为 0；不含 `os.hostname()` 与 `"nickname"` 键。
- `npm run typecheck`（tsconfig / server/tsconfig / scripts/tsconfig 三份）exit 0。
- `oxlint` 三个新增代码/夹具文件 exit 0。
- `anti-drift-touches-check.js --task codebuddy-provider-m0-measured-contract --worktree … --merge-target develop`：6 actual files，全部落在声明的 Touches 内。

## 架构轴（ADR-007）
该轴仍暗,理由:本任务只新增离线 fixture、fake 与契约测试，不改生产模块或模块依赖，架构轴无新读数。

## Touches
- tasks/codebuddy-provider-m0-measured-contract.md
- docs/proposals/codebuddy-provider-integration.md
- server/modules/providers/tests/codebuddy-contract.test.ts (new)
- server/modules/providers/tests/fixtures/codebuddy-acp-frames.jsonl (new)
- server/modules/providers/tests/fixtures/codebuddy-headless-events.jsonl (new)
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs (new)
- server/modules/providers/tests/helpers/fake-codebuddy-executable.ts (new)
