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
- [ ] `./node_modules/.bin/tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/quay/tests/architecture-review-config.test.ts` exit 0；测试读取 `.quay/config.yml` 并对 absent、disabled、malformed、非 60m interval 做负控，当前文件必须通过。
- [ ] `npm run typecheck` exit 0。

## DoD
真实 Quay quality-gate driver 已以 cloudpit workspace root 读取这份 tracked 配置；Evidence 记录 resolved `enabled=true`, `interval=60m`, `source=config`，并记录该 workspace 的一条 architecture-review round 状态；这证明被操作的是实际 host 配置，而不仅是孤立 fixture。

## Touches
- .quay/config.yml
- server/modules/quay/tests/architecture-review-config.test.ts (new)
- tasks/gap-cloudpit-architecture-review-schedule-contract.md