---
id: codebuddy-not-evaluated-capabilities
title: codebuddy 五条 not-evaluated 能力逐项实测并兑现能力表：supportsFiles / supportsEffort /
  supportsSessionForking / supportsCustomModels / 同步器排除（后端）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

本任务只改 `server/` 下后端代码与后端判据，遵循 `.agents/skills/backend-module-standards`（`server/modules/providers/list/codebuddy/` 与 `services/` 分层、跨模块只经 `index.ts`、共享类型/接口落 `server/shared/`、路由保持薄、约 260 行棘轮、状态归生命周期 owner、不得在 `providers/list/` 之外新增 provider-id 分支）。能力表变化引起的前端措辞由 `codebuddy-capability-disclosure-ui` 承接；本任务不改 `src/`。

### 现场读数

`codebuddy-provider-m5-real-app-acceptance.md`（done）的 Evidence 逐字保留四条 not-evaluated：文件/资源类附件（`type:"resource"` 等 block 未测，`supportsFiles` 仍 false）；`thought_level` 与 `--effort` 的语义映射（两侧词表不同已测，但「设 high 真的花更多 reasoning token」未测，是 `supportsEffort` 仍 false 的唯一原因）；`kind:"accept"` 与 `allow_always` 是否真把工具加入会话级白名单（后已由 `codebuddy-permission-always-allow` measured）；同步器对 `memory/`、`tool-results/` 的排除是否足以避免误收。M5 还记录了「运行期模型目录」缺口，由 `codebuddy-provider-m6-model-catalog`（done）补上。

当前 `server/modules/providers/services/provider-capabilities.service.ts:330-392` 的 codebuddy 行：`supportsFiles:false`、`supportsEffort:false`、`supportsSessionForking:false`（注释写 ACP `session/fork` → `-32601`）、`supportsCustomModels:false`；`supportsImages`、`supportsMessageEditing`、`supportsTokenUsage` 已 true 且各有实测。proposal §6 的实测表里 `defaultPermissionMode` 原为 `'default'`（后由 M4/选型任务改为 `bypassPermissions`），说明能力表是「读数驱动」而非声明驱动。

### 实现边界

1. 逐项立可复跑探针与判据（真实 codebuddy 2.190.0 优先，隔离 HOME 的凭据副本，不改本机配置）：
   - `supportsFiles`：`session/prompt` 的 `resource`/`resource_link` content block 是否真进模型；不得凭 `initialize.promptCapabilities` 或目录存在翻 true。
   - `supportsEffort`：`thought_level=high` 与对照轮的真实 `reasoning_tokens`/`model-usage` 读数差，不是 `_meta.effortOptions` 的声明。
   - `supportsSessionForking`：ACP `session/fork` → `-32601` 已有读数；若有 `session/resume`/`--fork-session` 可用路径须给出 ACP 帧与 transcript 行，否则保持 false 并明确写「协议不支持」。
   - `supportsCustomModels`：proposal §2.2 已测 `set_model` 对未知 id 回显但不接受；若仍无可选端点，保持 false 并让模型库拒绝持久化（既有 409 路径）。
   - 同步器排除：造 `memory/`、`tool-results/` 下的伪 transcript 文件，断言 `CodebuddySessionsProvider` / synchronizer 不误收为会话，给出索引读数。
2. 只有 measured 的项翻 true，并在同一改动里补上对应实现与 `PROVIDER_CAPABILITIES.codebuddy` 的注释（注明实验编号/日期）；未测项保持 false 且 Evidence 逐条列 not-evaluated，**不得**把目录/元数据当能力证据。
3. 新增能力经 `IProvider*` capability facet / 策略对象暴露，不得在 `providers/list/` 外按 provider-id 分支；若跨过约 260 行棘轮，按关注点拆 sibling 文件并由 factory + 注入 seam 组合。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m5-real-app-acceptance`（done）不同：M5 明确把四条列为 not-evaluated 保留；本条逐项把其中仍缺的读数补齐或如实钉住 false，并修同步器排除的端到端读数。
- 与 `codebuddy-permission-always-allow`（done）不同：`allow_always` 白名单已 measured，本条不再重测该条。
- 与 `codebuddy-image-prompt-blocks`（done）不同：那条只接 `image` block；本条是 `resource` 类附件与 effort/fork/custom-model/同步器排除。
- 与 `codebuddy-provider-m6-model-catalog`（done）不同：M6 记录运行期模型目录，不判 effort 真实花费。
- 与 `codebuddy-resident-feature-measurement`（后端）不同：那条测 `residentFeatures` 动词矩阵，本条测能力表的四项布尔值与同步器排除。
- 机制 grep：按 `supportsFiles`/`supportsEffort` 实测、`tool-results` 排除在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [ ] 新增精确判据文件（如 `server/modules/providers/tests/codebuddy-capability-measurements.test.ts`）exit 0：四项能力 + 同步器排除各一个 arm，每个 arm 断言真实协议帧 / transcript 行 / 索引读数之一，不得只断言常量。
- [ ] 能力矩阵臂：`getProviderCapabilities('codebuddy')` 的四个字段与判据读数逐字对应；对任一仍为 false 的项，测试里带 not-evaluated 注解且改成 true 而无对应读数时红（沿用 M5 AC5 的形状）。
- [ ] 同步器排除臂：在隔离项目里造 `memory/`、`tool-results/` 文件，断言索引/会话列表不含它们且正常 transcript 仍被收录。
- [ ] 实现臂：对任一翻 true 的项，断言后端真的走了新路径（如 resource block 进 prompt、effort 进 set_config_option、fork 落到可用动词）；全部维持 false 时写明「本轮无能力翻正」且不得造假。
- [ ] 回归：`codebuddy-real-app-acceptance.test.ts`（无 opt-in 时 3 pass + 1 显式 skip 文案不变）、`codebuddy-model-catalog.test.ts`、`codebuddy-image-prompt-blocks` 相关判据、`codebuddy-frontend.test.ts` 全绿；`npm run typecheck` exit 0。
- [ ] 静态门：`architecture-ratchet.test.ts`、`server-import-cycle-budget.test.ts` 全绿；无新 provider-id 分支；oversize 基线无 RECORDED CHANGE 不得上调。
- [ ] 负控制：临时把某个 false 项改 true，能力矩阵臂必须红；恢复后全绿并记录变异 diff。

## DoD

真实 codebuddy 2.190.0 上跑完探针，贴出每项原始帧/transcript 行/索引读数与最终能力表差异（哪些翻 true、哪些仍 not-evaluated 及原因）；对翻 true 的项在真实 app 里走一次对应的用户路径（附件/effort/fork/模型库）并给出页面或日志读数。遵守 backend-module-standards 的「Verify the result」九条；仅 fake 绿或仅改常量不算完成。

## Touches

- tasks/codebuddy-not-evaluated-capabilities.md (self)
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/list/codebuddy/codebuddy-models.provider.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts
- server/modules/providers/tests/codebuddy-capability-measurements.test.ts (new，或既有精确文件)
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs (若 fake 臂需要)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)