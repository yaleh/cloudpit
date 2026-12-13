---
id: gap-provider-host-driver-second-cut
title: P1 Provider host driver 第二刀：按 Codex 模板把 agy/codebuddy/dsh 的协议词汇拆出
  driver，最大文件 ≤700（agy/dsh ≤500）
status: ready
labels:
  - gap
  - P1
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-host-driver-lifecycle-core
  - gap-provider-runtime-contract-suite
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-provider-host-driver-lifecycle-core`（done）已抽出 `AcpResidentHostDriverCore` 479 行，三组跨 provider 克隆消失，lifecycle contract 16/16；但 agy/codebuddy/dsh 仍是 867/1,164/817 行，400 行目标未达到。`gap-codex-host-driver-seam-split`（done）给出了模板：Codex driver 919→594 行 + 18 个按职责命名的兄弟文件。本条是 ACP 三兄弟的第二刀；无 open 任务认领。

现状：共享状态机已在核里，剩余行是各 provider 的协议词汇——agy 的 model/mode 应用与 update routing；codebuddy 的 team/replay/update routing、unattended turn；dsh 的 config-option、prompt-watchdog、late-reply。它们不是 lifecycle 核该吸收的东西，而是 provider 私有协议适配。

范围：只拆三个 ACP driver；不改核的生命周期语义；不碰 codex/claude；不改 provider 行为；不新增跨 provider 抽象（除非出现第二份同形实现）。

## Plan
1. codebuddy：拆出 team/replay、update routing、unattended turn；driver 只留 facade + 钩子。
2. agy：拆出 model/mode application、update routing、profile/catalog 适配到 `agy/host/` 兄弟文件；driver 只留 facade + 钩子。
3. dsh：拆出 config-option application、prompt-watchdog、late-reply；driver 只留 facade + 钩子。
4. 每个新文件 ≤400 行；driver 对外方法面不变；兼容 barrel 必要时保留。
5. 跑 lifecycle contract、三 provider 测试、typecheck、ratchet、cycle、anti-drift；baseline 按新路径 re-key，只降不升。

## AC
- [ ] 第一片单独留证：拆 CodeBuddy 前后各跑三家 runtime contract 与 CodeBuddy 团队事件、回放、unattended turn 专属用例；贴命令与结果。用一个 CodeBuddy 专有事件验证扩展只触及其私有适配器和测试，再推进 agy、dsh。
- [ ] AC1 **driver 缩小**：agy ≤500、codebuddy ≤700、dsh ≤500 行；贴 before/after 与稳定上限。
- [ ] AC2 **新文件不过大**：每个新兄弟文件 ≤400 行；贴清单与行数。
- [ ] AC3 **共同核不被反向侵入**：`AcpResidentHostDriverCore` 仍只含生命周期状态机；三 provider 不再在 driver 内实现 `requireSession`/`pendingLaunchForHost`/`removeTurnLease`；贴 grep 读数。
- [ ] AC4 **契约与行为**：lifecycle contract 16/16、三 provider 测试全绿；`npm run typecheck` exit 0；贴 tests/pass/fail。
- [ ] AC5 **结构**：`architecture-ratchet`、`server-import-cycle-budget` 全绿；无新目录/文件 SCC；贴读数。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-provider-host-driver-second-cut --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) 三个 driver 的 before/after 行数；(b) 新兄弟文件清单与职责；(c) 核没有被协议代码反向侵入的证据；(d) lifecycle/provider 测试、typecheck、cycle、ratchet 读数；(e) anti-drift。

## Touches
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-host-model-mode.ts (new)
- server/modules/providers/list/agy/host/agy-host-update-router.ts (new)
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-team.ts (new)
- server/modules/providers/list/codebuddy/host/codebuddy-host-update-router.ts (new)
- server/modules/providers/list/codebuddy/host/codebuddy-host-unattended-turn.ts (new)
- server/modules/providers/list/dsh/acp/driver.ts
- server/modules/providers/list/dsh/acp/dsh-config-options.ts (new)
- server/modules/providers/list/dsh/acp/dsh-prompt-watchdog.ts (new)
- server/modules/providers/list/dsh/acp/dsh-late-reply.ts (new)
- server/modules/providers/tests/provider-host-lifecycle-contract.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/codebuddy-contract.test.ts
- server/modules/providers/tests/dsh-resident-acp.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-provider-host-driver-second-cut.md