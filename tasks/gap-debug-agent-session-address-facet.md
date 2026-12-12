---
id: gap-debug-agent-session-address-facet
title: AC-177 窄视口常驻弹层关闭判据红：统一地址面后 debug 替身 provider 不挂 sessionAddress，弹层显示「—」而非
  peer name
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-177
---
## Proposal

**机制（不是锚点漂移）。** 2026-12-12 的统一地址面提交（`073b477e8`，随后 `f7f081a0f`）把常驻弹层的地址读数改成只渲染 `binding.address.value`，并明确删掉了旧的 `sendAddress ?? peerName` 兜底；同一提交只给 `claude`/`codex`/`agy` 三个 union provider 挂了 `sessionAddress` facet。e2e 的调试替身由 `createDebugAgentProvider({ base: providers.claude })` 构造，注册在运行时 id `debug` 下，返回对象里**没有** `sessionAddress`。`server/index.ts` 的策略表来自 `providerRegistry.listProviders().filter(p => p.sessionAddress)`，于是 provider `debug` 落到 `noProviderAddress()` → `{value:null, available:false, reason:'provider-has-no-address'}`；弹层打印 `address?.value ?? '—'` → `—`，而 listing 的 `bindings[].peerName` 仍是 `peer-resident-ui-layout`。判据在 `expect(address).toBe(peerName)` 处红，根本还没走到 elementFromPoint / 假形态 / 真实关闭这三条腿。

**证据。** 失败树 SHA `612689472dfe…` 与当前 HEAD 树一致。`…/quay-e2e-nVlNYs/test-results/resident-ui-layout-residen-2769e-port-and-closes-the-process/error-context.md`：Expected `"peer-resident-ui-layout"`，Received `"—"`。同一 trace 的 `/api/session-hosts?scope=active` 响应体（`resources/e7d5…json`）逐字给出 `"provider":"debug"`、`"peerName":"peer-resident-ui-layout"`、`"address":{"value":null,…,"reason":"provider-has-no-address"}`。`gate-events.jsonl` 两条 fail（goal-sweep + goal-cli）落同一条判据。

**为什么前几次 AC-177 的修复没兜住。** 本 AC 已有三条 done 证据（`gap-resident-popover-close-reachable-narrow-viewport`、`gap-ac177-criterion-anchor-retired-by-dock-consolidation`、`gap-resident-ui-layout-criterion-bounded-boot-guard`），它们修的是选择器迁址（状态条→活动坞→头部 pill）与启动无界，都在 DOM 锚点层。本轮红不是锚点搬家，而是 wire 字段语义变化后替身 provider 丢了 facet、UI 又不再兜底，属于锚点层判据看不见的一层。相关但不同机制：`gap-unified-session-address-surface`（done）落了统一对象与三个 provider 的 facet，但没有把 facet 穿过运行时注册的替身。

<!-- dedup-ref --> 机读去重（2026-12-13）：`grep -lE "sessionAddress|provider-has-no-address" tasks/*.md` 只命中 3 个文件，全部 `status: done`，无一认领「debug 替身缺地址 facet」；顶层 `goal_ac: AC-177` 的在飞任务为 0（三条同 AC 的 done 是「修复没兜住」的证据，不是重复）。粒度工具 `task-granularity-advice.js --touches server/modules/providers/provider.registry.ts --touches e2e/resident-ui-layout.spec.ts` 返回 `peers: []` ⇒ 不合并。

**修法。** 在组合点把基座 provider 的地址 facet 挂到替身上：`provider.registry.ts` 的注册处改为
`providerRegistry.registerDebugAgentProvider({ ...debugAgentProvider, sessionAddress: providers.claude.sessionAddress });`
（等价地显式构造同一对象）。claude 策略是纯读：`hostLive && peerName` ⇒ `{value: peerName, available: true, kind: 'process-peer-name', lifetime: 'process'}`，与替身场景的 identity 步同源。**不要**改 `debug-agent.provider.ts` 加行：它在 oversize 基线里恰好 912 行，棘轮只允许降/持平；注册点本来就是注入 `base: providers.claude` 的那一层。同一机制也会恢复 `e2e/resident-status-bar.spec.ts:853` 的同类读数。

**非目标。** 不改 UI 的「无 fallback」契约（`address.value` 仍是唯一来源）；不改 claude/codex/agy 策略；不改判据选择器；不把 `providerSessionId` 当地址。

## Touches
- server/modules/providers/provider.registry.ts
- e2e/resident-ui-layout.spec.ts
- e2e/resident-status-bar.spec.ts
- tasks/gap-debug-agent-session-address-facet.md

## AC
- [x] 判据命令在交付树上 exit 0：`npx playwright test e2e/resident-ui-layout.spec.ts -g "close is reachable"`。日志须同时给出 `popover.address="peer-resident-ui-layout"`、`snapshot.peerName="peer-resident-ui-layout"`、780x493 下 `hit.isClose=true`、假形态 `falsifier.hit.isClose=false` 且 hit 名含 `data-e2e-falsifier="cover"`、移除后 `uncovered.isClose=true`、1440x900 下 `wide.isClose=true`、关闭后 `host.state.after=closed` 与 `liveHost.after=absent`。
- [x] 同树跑同一机制的兄弟判据 exit 0：`npx playwright test e2e/resident-status-bar.spec.ts -g "reports the address"`（证明修的是 provider facet，不是给单条测试换锚）。
- [x] 负控制（因果性）：把注册处的 `sessionAddress` 临时去掉后重跑 AC1 的命令，必须以非 0 退出，且红在 `the popover must show the address the listing publishes`、Received `"—"`；恢复后 AC1 重新 exit 0。
- [x] `npm run typecheck` exit 0。
- [x] `jq '.oversizeFiles["server/modules/debug-agent/debug-agent.provider.ts"]' server/shared/tests/architecture-ratchet.baseline.json` 仍为 `912`，且 `git diff --numstat -- server/modules/debug-agent/debug-agent.provider.ts` 为空（该文件零增行）。

## DoD
- 统一地址面在出厂组合根上真的覆盖运行时注册的 `debug` 替身：交付树上 `GET /api/session-hosts` 的 debug binding 返回 `address.available=true`、`address.value` 等于场景 identity 的 peer name，常驻弹层显示同一个值而不是「—」。
- AC-177 判据命令在交付树整条绿（含窄视口命中、假形态翻红、移除恢复、宽视口正控制、真实点击后宿主读回 `closed`/`user` 且不再是 live host），兄弟 `resident-status-bar` 地址判据同时绿。
- 负控制（移除 facet → 同一读数红在地址断言）已实跑并记录；typecheck 绿；`debug-agent.provider.ts` 仍为 912 行、基线未动。
- 任务以顶层 `goal_ac: AC-177` 落库，Touches 与 `tasks/<id>.md` 自触达齐全，提交只含本条任务文件与实现改动。

## 验证记录（2026-12-13，worktree `task/gap-debug-agent-session-address-facet`）

- AC1：`npx playwright test e2e/resident-ui-layout.spec.ts -g "close is reachable"` exit 0；日志 `popover.address="peer-resident-ui-layout"`、`snapshot.peerName="peer-resident-ui-layout"`、`viewport=780x493 … hit.isClose=true`、`falsifier.hit.element=div data-e2e-falsifier="cover" falsifier.hit.isClose=false`、`uncovered.isClose=true`、`viewport=1440x900 … hit.isClose=true`、`host.state.after=closed`、`closeReason.after=user`、`liveHost.after=absent`、`elapsed=13106ms`。
- AC2：`npx playwright test e2e/resident-status-bar.spec.ts -g "reports the address"` exit 0；`panel.address="peer-resident-status-bar" snapshot.peerName="peer-resident-status-bar" equal=true`。
- AC3：临时移除注册处 `sessionAddress` 后 AC1 exit 1，红在 `the popover must show the address the listing publishes`（Expected `"peer-resident-ui-layout"`，Received `"—"`）；恢复后 AC1 重新 exit 0。
- AC4：`npm run typecheck` exit 0。
- AC5：`jq '.oversizeFiles["server/modules/debug-agent/debug-agent.provider.ts"]' server/shared/tests/architecture-ratchet.baseline.json` = 912；`git diff --numstat -- server/modules/debug-agent/debug-agent.provider.ts` 为空。
- 偏差说明：统一地址面之后，不可用地址在弹层渲染为非空的 `—`，原兄弟判据的 `not.toBeEmpty` 会在该占位符上立即通过，从而在 identity 步的 `hosts_changed` 帧落地前读到 `—`（实测连续两次 exit 1）。交付树把该等待改为「弹层文本与 listing 的 peerName 一致」的有界轮询（`expect.poll`，10s）；锚点 `[data-resident-address]` 与期望值 `peerName` 均未改动，且无 facet 时该等待会超时转红，故它仍能证伪本缺陷。因此 Touches 增补 `e2e/resident-status-bar.spec.ts`。

## ADR-007 轴记录
该轴仍暗,理由:本轮只在既有组合根注入 claude 的地址 facet 并修正 e2e 等待，未新增模块、依赖边或分层
