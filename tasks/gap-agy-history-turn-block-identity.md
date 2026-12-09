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

- [ ] A 红态基线：在 agy-contract/历史读取测试中构造完整尾页，其持久化 assistant 行均无 user 行且 `blockKey` 缺失；按实际 `turnEchoMembership` 合并/去重得到重复 assistant 行。改动前测试必须失败于目标行重复，输出保留行 ID、turn 身份与数量，而不是只报布尔断言。
- [ ] C 红态基线：在同一测试中让尾页包含较早回合的 assistant 行、目标回合 assistant 行，但无 user 行且所有行初始无标签；当前算法不能把目标 live echo 归入自身回合，断言其目标持久化行没有被识别且 live/persisted 重复。改动前此判据必须红。
- [ ] B 负向对照：对照中直接给目标持久化 assistant 行正确的 `agy-<sid>-<turn>` 身份，合并后只保留目标持久化行；不同 turn 的同文 assistant 行仍各自保留。此对照改动前绿、改动后继续绿，证明修复不是扩大匹配或误合并。
- [ ] 修复后以 agy-contract 测试验证真实 history read 结果对 assistant 持久化行提供稳定 `blockKey`，身份符合 `agy-<sid>-<turn>` 且同一回合多行共享身份；把实际读出的结果送入 `turnEchoMembership` 路径后，A、C 均只显示各自 assistant 行一次，B 继续保持负向对照。
- [ ] 在 `server/modules/providers/tests/agy-contract.test.ts` 与 `src/modules/chat/tests/turnEchoMembership.test.ts` 的定向测试均通过；相关类型检查通过。

## DoD

真实落点必须是 agy history 读取/归一化机制为实际持久化 assistant 行赋稳定回合身份，并由真实 provider contract 路径消费该结果；不能只新增 fixture 或单测。记录 A/C 改动前的可读红态、B 改动前后绿态，以及修复后从 history read 到前端合并结果的逐行读数。既有“当前标签页已有标签后贴回 history”的机制保持兼容，不得把不同回合的同文回答折叠。

## Touches

- tasks/gap-agy-history-turn-block-identity.md (self-touch)
- server/modules/providers/list/agy/sessions/agy-transcript-reader.ts
- server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts
- server/modules/providers/tests/agy-contract.test.ts
- src/modules/chat/tests/turnEchoMembership.test.ts