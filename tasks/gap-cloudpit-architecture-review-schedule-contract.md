---
id: gap-cloudpit-architecture-review-schedule-contract
title: Pin cloudpit architecture-review schedule to 60 minutes
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal
Quay 的 architecture_review routine 已有 interval 调度实现、enabled/config 解析和 60 分钟默认值；当前 cloudpit 的 tracked `.quay/config.yml` 没有显式声明这一 schedule，因此 host 的期望 cadence 只靠 Quay 的默认实现推断。该任务仅把当前 60 分钟 cadence 持久化声明在 cloudpit host config 并增加本仓读取测试，不修改 Quay 的调度机制，也不把 `candidate-clusters` 描述为 cadence。

## Plan
1. 在 tracked `.quay/config.yml` 中显式声明 `loop.architecture_review.enabled: true` 与 `interval: interval:60m`，保持现有有效节奏不变。
2. 新增 focused server node:test，解析本仓实际配置并断言该声明存在、enabled 为 true、间隔恰为 60 分钟；用缺字段、禁用、格式错误和其他间隔的反例证明测试不会空绿。
3. 跑该测试和 typecheck；用真实 Quay quality-gate driver 读取此 workspace 配置，保存其输出中 resolved interval/source 的读数作为落地证据。

## AC
- [x] `./node_modules/.bin/tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/quay/tests/architecture-review-config.test.ts` exit 0；测试读取 `.quay/config.yml` 并对 absent、disabled、malformed、非 60m interval 做负控，当前文件必须通过。
- [x] `npm run typecheck` exit 0。

## DoD
真实 Quay quality-gate driver 已以 cloudpit workspace root 读取这份 tracked 配置；Evidence 记录 resolved `enabled=true`, `interval=60m`, `source=config`，并记录该 workspace 的一条 architecture-review round 状态；这证明被操作的是实际 host 配置，而不仅是孤立 fixture。

## Evidence
在 task worktree（本仓 checkout）上采集，2026-12-10。

- **AC1**：`./node_modules/.bin/tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/quay/tests/architecture-review-config.test.ts` → `tests 5 / pass 5 / fail 0`，exit 0。
  - 非空绿负控（实测）：临时移除 `loop.architecture_review` 声明块后同一文件 → `fail 1`（exit 1，正控用例红）；用备份字节 `cp` 恢复后复跑 → 5/5 绿。测试内负控覆盖 absent / disabled / malformed（非字符串、不可解析、缺 enabled）/ 合法非 60m（120m）与低于 60m 地板（30m）。
- **AC2**：`npm run typecheck` → exit 0（`tsconfig.json` + `server/tsconfig.json` + `scripts/tsconfig.json` 三个 tsc 项目）。
- **DoD — 真实 driver 读 tracked 配置**：用 Quay 0.34.0 的 `scripts/dist/quality-gate-driver.js` 导出的 `readArchitectureReviewConfig(<task worktree root>)` 读取本 checkout 的 tracked `.quay/config.yml`：
  - `configReading`: `present=true`, `error=null`, `config={enabled: true, intervalMinutes: 60}`
  - resolved: `enabled=true`, `interval=60m`, `source=config`（precedence 逐字取自 driver `main58`：`cli > config.intervalMinutes != null > default`；本任务无 `--arch-review-interval` override）
  - driver 自身装配行（`formatArchitectureReviewAssembly`）：`architecture-review 例程已装配（enabled, interval=60m [来源: config]，...）`
  - 同一次调用 `runArchitectureReview(<root>, …, halted=true)` 产出一条真实 round 状态：`name=architecture-review`, `state=verified`, `reason="halted: judge deferred (mechanical clustering read; no LLM spawn)"`, `value.fired=true`, `clusterCount=1`, `judgedCount=0`, `actionableCount=0`。`halted=true` 只挡 LLM judge（零 spawn）；`recordVerdicts=false` ⇒ 未写 `.quay/` 文件。
- 结论：读数来自实际 host 配置与真实 driver 解析路径，不是孤立 fixture。`source=config` 与 `defaultIntervalMinutes=60` 一并记录：配置值与默认值同为 60，但 `source=config` 证明读到的是显式声明而非回落默认。

## ADR-007 暗轴
该轴仍暗,理由:本任务只把 60m cadence 持久化进 tracked host config 并新增读取测试，未改动 L_D/L_G 架构暗轴的读数机制，也不产出该轴读数。

## Touches
- .quay/config.yml
- server/modules/quay/tests/architecture-review-config.test.ts (new)
- tasks/gap-cloudpit-architecture-review-schedule-contract.md

## Blocker

**2026-12-10T10:48:13.919Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=137138 server/modules/providers/tests/model-gateway-end-to-end.test.ts passed=false end_ms=1796898747039
- run_id：wk-prod-anchor
- session_id：8d801e68-1cd6-406a-a3ae-df809d0c64cd
