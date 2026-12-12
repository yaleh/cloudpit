---
id: gap-agy-fork-edit-contract
title: Re-measure the agy 1.5.30 session/fork edit contract (messageId, first
  turn, transcript start, profile)
status: ready
labels:
  - gap
  - investigation
  - agy
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Finding
agy 1.5.29 的实测（`docs/proposals/agy-provider-integration.md` §10）已经证明 `session/fork` 是 turn-boundary branch：只有嵌套 `_meta: {jetbrains:{air:{fork:{messageId:"step-N"}}}}` 生效，fork 保留“包含该 step 的整轮”并丢弃之后的轮；扁平 `_meta` 被忽略且不截断；未知 step 回 `-32602`。缺口是 1.5.30 的复测与四个尚未钉死的读数：

1. app anchor `agy-user-<stepIndex>` 到“上一轮 user step”的映射，以及 fork 传“被编辑轮”与“上一轮”的截断差异；
2. 编辑第一条消息时 `session/new` 与 `fork step-0` 的区别，确认第一条必须走空绑定而不是 fork；
3. fork 出的 `transcript_full.jsonl` 起始 `step_index`、step 编号是否全局单调，以及父前缀在子 transcript 中的缺失形状；
4. gateway profile 下 fork/new 的 model、effort、service profile 继承，以及 `session/fork`/`session/new` 的参数形状。

本任务只测量并记录契约，不改产品代码；T2/T3 消费它的读数。

<!-- dedup-ref -->
Related: `agy-dsh-edit-anchor-readiness`（done）给出 1.5.29 的“不支持安全 rewind”结论；本任务是该结论之后的重测与契约更新，机制和交付不同，不重复立案。

## AC
- [ ] `node experiments/agy-fork-probe/probe.mjs --expect-version 1.5.30 --json /tmp/agy-fork-contract.json` exits 0，且 receipt 记录：initialize 广告 `sessionCapabilities.fork`；嵌套 fork 传“上一轮 user step”保留该轮并丢弃被编辑轮；嵌套 fork 传“被编辑轮 user step”保留被编辑轮（正/负对照）；扁平 `_meta` 不截断；未知 step 回 `-32602`；第一条编辑走 `session/new` 的行为；fork transcript 的第一个 `step_index`；fork 后 model/effort/profile 的实际生效值。
- [ ] `grep -n "1.5.30" docs/proposals/agy-provider-integration.md` exits 0，且 §10 写入本次复测读数、`agy-user-<stepIndex>` → `step-N` 的映射和第一条路径结论；1.5.29 的旧读数明确标为版本限定，不再作为唯一依据。
- [ ] `git diff --name-only -- server src | wc -l` 输出 `0`，证明本任务只改 `experiments/` 与文档，没有产品代码变更。
- [ ] 负控制：receipt 中扁平 `_meta` 与缺 `_meta` 两臂都记录为“完整复制/未截断”，且与嵌套 `_meta` 的截断读数可逐项对比；未知 step 分支记录完整 `-32602` 文本。
- [ ] 清理：所有 probe 会话在 receipt 中标记 `closed`，探针使用临时 project/app-data-dir，不向真实 `~/.gemini/antigravity-cli/brain` 写入新会话（若使用真实数据根，必须在 receipt 列出新增/删除的会话 id 并说明清理）。

## DoD
探针在本机真实 `agy 1.5.30` 与已配置 gateway profile 上实际跑通，receipt 与一张人类可读的契约表附在本任务 Evidence；文档 §10 已更新为 1.5.30 读数，并明确给出 T2/T3 要消费的 fork 序列（`sessionId`、`cwd`、嵌套 `_meta`、返回的新 `sessionId`、transcript 起始 step、model/profile 应用方式）。用户的正常 agy 会话未被修改，探针会话全部 `session/close`；不接受“读了 changelog”代替实测。

## Touches
- experiments/agy-fork-probe/probe.mjs (new)
- docs/proposals/agy-provider-integration.md
- tasks/gap-agy-fork-edit-contract.md