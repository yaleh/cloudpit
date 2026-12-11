---
id: codebuddy-resident-feature-measurement
title: codebuddy resident feature 实测与对齐 claude/codex：unattendedTurns /
  addressable / inputWhileBusy / cancelQueuedInput / backgroundTasks /
  stopTask（后端）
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

本任务只改 `server/` 下后端代码与后端判据，遵循 `.agents/skills/backend-module-standards`（模块归属 `server/modules/providers/list/codebuddy/` 与 `services/`、跨模块只经 `index.ts`、共享类型/接口落 `server/shared/`、约 260 行棘轮、状态归生命周期 owner、不得在 `providers/list/` 外新增 provider-id 分支、新 provider 差异以 `IProvider*` capability facet 或策略对象表达）。无前端改动，若能力表变化引起 UI 差异另案。

### 现场读数

- `server/modules/providers/services/provider-capabilities.service.ts:377-391`：codebuddy 的 `residentFeatures` 只有 `interruptKeepsProcess:true` 与 `liveReconfigure:['model','permissionMode']`；`unattendedTurns`、`addressable`、`inputWhileBusy`、`cancelQueuedInput`、`backgroundTasks`、`authoritativeLeases`、`remoteControl` 全是 `false`（注释逐字写 `unmeasured ⇒ false`），`inputWhileBusy:false` 另有 §2.9「两个并发 prompt 只答一个」的实测依据。
- 对照 claude（`:134-218`）的 `residentFeatures`：`unattendedTurns:true`（E1/E3）、`addressable:true`（E6）、`inputWhileBusy:true`（E2）、`cancelQueuedInput:true`（E9/E10）、`stopTask:true`（2026-10-04 实机测量）；codex（`:237-309`）前四项也均为 measured `true`，且每个动词都注明实验编号与「未测即 false」的纪律（`tmp/codex-appserver-exp-NuPHhk/REPORT.md` E1–E8、`docs/proposals/claude-resident-sessions.md` 阶段 0 结论）。
- `codebuddy-request-ceiling-and-busy`（done）已把 `CODEBUDDY_ACP_BUSY` 显式化为前端可读状态，并确认并发 prompt 被拒绝；`codebuddy-provider-m2-resident-acp`（done）测了 cancel 保进程、`session/load` 回放；proposal §7.3 允许未来加 `per-run`，但 `lifecycleModes:['resident']` 目前是唯一已测模式。

### 实现边界

1. 照 claude E1–E10 / codex E1–E8 的模板，对 `codebuddy --acp` 2.190.0 逐项设计可复跑探针并落判据：`unattendedTurns`（一轮正常结束后下一轮无需客户端动作）、`addressable`（`session/load`/`resume` 同一 ACP session id 跨轮/跨进程）、`cancelQueuedInput`、`backgroundTasks`、`stopTask`、`remoteControl`。每个动词必须给出**实机读数**（ACP 双向帧 / CLI 日志 / pid），不得凭目录或元数据翻 true。
2. 只有 measured 的项写进 `PROVIDER_CAPABILITIES.codebuddy.residentFeatures` 并注明实验编号/日期；未测项保持 `false`，在 Evidence 里逐条列 not-evaluated，不冒充已支持。
3. 对 measured=true 的动词，在 `CodebuddyHostDriver`（或其具名 sibling + factory 注入 seam）实现 `IProviderHostDriver` 对应动词；能力经 capability facet 暴露，不在 `providers/list/` 外按 provider-id 分支。
4. 若实现跨过约 260 行棘轮，按关注点拆 sibling 文件并由 `create<Feature>*(deps)` 工厂组合；共享定义进 `server/shared/`，不建模块本地 `types.ts`/`utils.ts`。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m2-resident-acp`（done）不同：M2 建 resident 多轮/cancel/回放边界与 fake -fixture；本条是 E 系列实机动词测量与能力矩阵兑现，不是重做 driver。
- 与 `codebuddy-request-ceiling-and-busy`（done）不同：那条做 progress-aware ceiling 与 busy 显式化；`inputWhileBusy` 已由其实测为 false，本条不推翻，只把其余动词补齐。
- 与 claude/codex 的 `residentFeatures` 测量任务同机制不同 provider，且本条只动 codebuddy 行与 driver。
- 与 `gap-ac390-resident-reconcile-observability`（ready）不同：那条管对账/幽灵 run。
- 机制 grep：按 `residentFeatures` + codebuddy 实机测量 / E 编号在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [ ] 新增精确判据文件（如 `server/modules/providers/tests/codebuddy-resident-features.test.ts`）exit 0：每个候选动词一个 arm，用真实 `codebuddy --acp`（或仓库既有 fake-ACP rig + 明确标注的实机 opt-in 臂）读出动词结果；arm 必须打印/断言 ACP 帧、pid 或 CLI 日志行之一，不得只断言常量。
- [ ] `providerCapabilitiesService.getProviderCapabilities('codebuddy').residentFeatures` 的每一项都与判据读数逐字对应：measured=true 的项注明实验编号，未测项保持 false 且 Evidence 有 not-evaluated 清单；把任一未测项改成 true 而无对应读数时测试红。
- [ ] 动词实现臂：对至少一个 measured=true 的动词，断言 driver 的对应方法真的向 ACP 发出该动词并产生可观测结果（对照 claude `Query.stopTask` / codex `thread/queue/delete` 的读数形状）；无动词被测为 true 时此项写明「本轮无新增动词」且不得造假。
- [ ] 回归：`codebuddy-resident-acp.test.ts`、`codebuddy-resident-selection.test.ts`、`codebuddy-request-ceiling` 相关判据、`codex-resident-capabilities.test.ts`、`claude-resident-permissions.test.ts` 全绿；`npm run typecheck` exit 0。
- [ ] 静态门：`architecture-ratchet.test.ts`、`server-import-cycle-budget.test.ts` 全绿；无新 provider-id 分支；oversize 基线无 RECORDED CHANGE 不得上调。
- [ ] 负控制：临时把某个 `false` 项改成 `true`，能力矩阵臂必须红；恢复后全绿并记录变异 diff。

## DoD

真实 codebuddy 2.190.0（本机已登录、凭据复制进隔离 HOME，不改本机配置）上跑完探针，贴出每个动词的原始 ACP 帧/CLI 日志行与 pid 读数，以及最终 `residentFeatures` 差异表（哪些从 false 变 true、哪些仍 not-evaluated）。若有动词被实现，在真实 app 的 resident 会话上从控制面调用一次并给出页面/日志读数。遵守 backend-module-standards 的「Verify the result」九条；仅 fake 绿不算完成。

## Touches

- tasks/codebuddy-resident-feature-measurement.md (self)
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts (或具名 sibling)
- server/shared/types/interfaces.ts (仅当新增 capability facet)
- server/modules/providers/tests/codebuddy-resident-features.test.ts (new，或既有精确文件)
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs (若 fake 臂需要)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)