---
id: gap-agy-history-turn-block-identity
title: agy history 持久化 assistant 行缺少回合身份，尾页无 user 行时无法去重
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

修复 agy 历史读路径：将历史中每个 assistant 持久化行的 ACP 回合身份写入 `blockKey`，格式 `agy-<sid>-<turn>`（按实际 transcript 的 session/turn 身份稳定生成）。这样仅由 history 载入、从未在当前标签页流式过的尾页，也有可供 `turnEchoMembership` 按回合判定的标签；不再依赖 user 行序号或当前 store 曾见过 live block key。与已完成的 `gap-chat-turn-range-assumes-user-row` 不重复：后者在刷新前把 store 已知标签贴回历史页，Residual 明确指出仅 history 打开仍无标签；本任务让持久化行本身在 history read 时带身份，覆盖另一条数据路径。

## AC

- [x] A 红态基线：在 agy-contract/历史读取测试中构造完整尾页，其持久化 assistant 行均无 user 行且 `blockKey` 缺失；按实际 `turnEchoMembership` 合并/去重得到重复 assistant 行。改动前测试必须失败于目标行重复，输出保留行 ID、turn 身份与数量，而不是只报布尔断言。
- [x] C 红态基线：在同一测试中让尾页包含较早回合的 assistant 行、目标回合 assistant 行，但无 user 行且所有行初始无标签；当前算法不能把目标 live echo 归入自身回合，断言其目标持久化行没有被识别且 live/persisted 重复。改动前此判据必须红。
- [x] B 负向对照：对照中直接给目标持久化 assistant 行正确的 `agy-<sid>-<turn>` 身份，合并后只保留目标持久化行；不同 turn 的同文 assistant 行仍各自保留。此对照改动前绿、改动后继续绿，证明修复不是扩大匹配或误合并。
- [x] 修复后以 agy-contract 测试验证真实 history read 结果对 assistant 持久化行提供稳定 `blockKey`，身份符合 `agy-<sid>-<turn>` 且同一回合多行共享身份；把实际读出的结果送入 `turnEchoMembership` 路径后，A、C 均只显示各自 assistant 行一次，B 继续保持负向对照。
- [x] 在 `server/modules/providers/tests/agy-contract.test.ts` 与 `src/modules/chat/tests/turnEchoMembership.test.ts` 的定向测试均通过；相关类型检查通过。

## DoD

真实落点必须是 agy history 读取/归一化机制为实际持久化 assistant 行赋稳定回合身份，并由真实 provider contract 路径消费该结果；不能只新增 fixture 或单测。记录 A/C 改动前的可读红态、B 改动前后绿态，以及修复后从 history read 到前端合并结果的逐行读数。既有“当前标签页已有标签后贴回 history”的机制保持兼容，不得把不同回合的同文回答折叠。

## Evidence

**实现（真实落点）。** `agy-transcript-reader.ts` 在读整份 `transcript_full.jsonl` 时维护两个整文件级游标：`turnSerial`（读到 `USER_INPUT`，或读到会被归一化成 user 行的 `SYSTEM_MESSAGE` 入站信封时 +1）与 `segmentSerial`（每个 `PLANNER_RESPONSE` step +1），把 `blockKey = agy-<session>-<turn>-<segment>` 经 `AgyRowContext.blockKey` 交给行归一化；`agy-transcript-normalize.ts` 只给 assistant 的 text 行写该 key、thinking 行写 `<key>#thought`（复用 live 的 `agyThoughtBlockKey`），user/tool 行不带 key。`readAgySessionTranscript` 增加仅测试使用的 `transcriptPath` 文件缝，默认仍从 `sessionsDb` 解析 `jsonl_path`。`AgyHostDriver` 的回合序号从驱动进程级 `this.turnSerial` 改为会话自己的 `session.turnSerial`（该字段本就存在且被 lease runId 使用），使 live 的 `agy-<sid>-<turn>` 与 history 的 transcript 回合序号在同一会话内对齐；全局计数器会让第二个会话的首回合拿到前序会话已花掉的编号，历史行永远对不上。前端 `turnEchoMembership` 不改：它已经按 `blockKey` 的回合半段定位，缺的一直是历史行上的标签。

**A 红态（改动前读数，取自前端 `turnEchoMembership.test.ts` 的同一 fixture，去掉 blockKey 模拟旧 history read）。** 尾页三行同文 assistant（回合 2/3/4，无 user 行）+ 目标回合 tool 行，实跑 turnEchoMembership 合并后：
- `got: agy-assistant-21[-]="the reply bo" → agy-tool-4-0[-]="" → live:agy-turn-membership:7[agy-agy-turn-membership-4-1]="the reply bo"`：`agy-assistant-23/25` 被无标签的相邻同文折叠吃掉，目标持久化行 `agy-assistant-25` 未识别，live 行残留；assistant text 数 **1 ≠ 3**。
- 修复后同一用例：`agy-assistant-21[agy-agy-turn-membership-2-1] → agy-assistant-23[…-3-1] → agy-assistant-25[…-4-1] → agy-tool-4-0[-]`，3 条 assistant text、无 `live:` 行，`rowCarrying(agy-SID-4-1)=agy-assistant-25`。

**C 红态（改动前）。** 尾页为较早回合 assistant + 目标回合 assistant（同文、无 user 行）+ 目标回合 tool 行：
- `got: agy-assistant-31[-]="the reply bo" → agy-tool-3-0[-]="" → live:agy-turn-membership:8[agy-agy-turn-membership-3-1]="the reply bo"`；断言目标持久化行 `agy-assistant-33` 被识别时实际得到 `live:agy-turn-membership:8`，live/persisted 重复。
- 修复后：`rowCarrying(agy-SID-3-1)=agy-assistant-33`、`rowCarrying(agy-SID-2-1)=agy-assistant-31`，assistant text 恰 2 条。

**B 负向对照（改动前后均绿）。** 直接给两行同文 assistant 回合 2/3 各自正确的 `agy-<sid>-<turn>-<segment>`，live 行属回合 2：合并后 live 归 `agy-assistant-41`，回合 3 的 `agy-assistant-43` 原样保留，assistant text 恰 2 条。匹配按 turn identity、不按文本或位置；该用例不依赖本次生产改动，改动前后都通过。

**history read 真实读数（agy-contract 测试，`readAgySessionTranscript` 读落盘 transcript）。** 语料：turn1 由 USER_INPUT 开、turn2/turn3 由后台任务回执（SYSTEM_MESSAGE 入站信封）开；turn3 含 thinking + 正文 + tool_calls + GENERIC + 收尾正文；turn1-3 正文逐字相同。
- 改动前：`agy-assistant-1=(none), agy-assistant-3=(none), agy-thinking-5=(none), agy-assistant-5=(none), agy-assistant-8=(none)`（5 个 assistant 持久化行全无身份）。
- 改动后：`agy-assistant-1=agy-7b5a9c1d-2e3f-4a5b-8c9d-0e1f2a3b4c5d-1-1`、`agy-assistant-3=agy-…-2-1`、`agy-thinking-5=agy-…-3-1#thought`、`agy-assistant-5=agy-…-3-1`、`agy-assistant-8=agy-…-3-3`；3 个 user 开回合行均无 blockKey；turn3 的 thinking/正文/收尾共享回合半段 `agy-…-3`，turn1/2 各自 `agy-…-1`/`agy-…-2`；assistant 正文序列 `["the reply both turns happen to give","the reply both turns happen to give","the reply both turns happen to give","the closing sentence"]`。格式与前端 fixture 使用的 `agy-<sid>-<turn>-<segment>` 一致，前端用例即以该格式的持久化行喂入真实 turnEchoMembership 路径。

**live 序号对齐（agy-turn-segments 新增用例）。** 同一个 `AgyHostDriver` 上先后起两个 app session 各跑首回合：改动前（临时换回进程级计数器）红在 `agy-agy-first-session-3-1`（进程内前序用例已花掉 1、2）；改动后 `agy-agy-first-session-1-1` / `agy-agy-second-session-1-1`，两个会话各自从 1 编号。

**回归与静态门。** `npx vitest run src/modules/chat/tests/` → **146 files / 1194 tests pass**（含 turnEchoMembership 7/7）；`agy-contract.test.ts` **15 pass**；`agy-turn-segments.test.ts` **3 pass**；`agy-read-facets.test.ts` + `agy-transcript-thinking.test.ts` **24 pass**；`agy-resident-acp` + `agy-acp-prompt-watchdog` 合跑 **35 pass**；`npm run typecheck`（frontend/server/scripts）exit 0；改动文件 `npx oxlint` exit 0；`architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` **20 pass**（新增 sessions→acp 的别名 import 未闭合任何文件级环）。

**未落地续做（本轮 2026-12-10）。** 上一轮 suite 红在 `architecture-ratchet.test.ts`：`agy-host-driver.provider.ts` 923→927（为解释会话级序号新增了 4 行注释，超出已ratify 的基线）。本轮仅把该注释压回一行，文件回到 922 行（≤ 基线 923，棘轮转绿），语义与代码不变。重跑读数：`architecture-ratchet.test.ts` **6 pass**；`agy-contract.test.ts` + `agy-turn-segments.test.ts` **18 pass**；`turnEchoMembership.test.ts` **7 pass**；`npm run typecheck` exit 0；六个改动文件 `npx oxlint` exit 0。

**Residual（诚实边界）。** 对齐的是“同一会话内从 1 起的回合序号”。若会话在**新的**驱动进程里续跑，`session.turnSerial` 从 0 重新开始，而 transcript 的回合序号仍从整份文件头数起；重启后首个 live 回合的编号与历史最早的某回合同号时，仅凭 transcript 无法区分这一撞号。当前任务覆盖的是驱动持续服务该会话的主路径（也是 `fa7c8f24…` 类在线标签页的形状）。

该轴仍暗,理由: 只改 agy 历史读取的 blockKey 赋值、会话内回合序号与对应测试，未新增或移动模块或包边界，结构读数无变化。

## Touches

- tasks/gap-agy-history-turn-block-identity.md (self-touch)
- server/modules/providers/list/agy/sessions/agy-transcript-reader.ts
- server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/tests/agy-contract.test.ts
- server/modules/providers/tests/agy-turn-segments.test.ts
- src/modules/chat/tests/turnEchoMembership.test.ts

## Blocker

**2026-12-09T22:48:56.297Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/modules/providers/list/agy/host/agy-host-driver.provider.ts 923→927 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/shared/tests/architecture-ratchet.test.ts,lint,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：f363e21a-8b91-44fb-9184-c17d80e0a15e