---
id: gap-provider-runtime-contract-suite
title: P1 Provider 运行时契约测试矩阵：一套参数化 lifecycle/ACP/session contract suite 覆盖
  agy/codebuddy/dsh（后续 codex/claude），provider 测试 LOC −30%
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
  - gap-provider-shared-normalization-seam
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-provider-integration-descriptor-seam`（ready）的 AC4 是 descriptor/capability/model-catalog 的参数化 contract；本条只做 runtime lifecycle / ACP / session read facets，不重复 settings/model catalog。`gap-provider-shared-normalization-seam`（ready）提供共享 helper；`gap-provider-host-driver-lifecycle-core`（本条 depends_on）提供共同核。现有 per-provider 测试是前身，不是重复。无 open 任务认领本矩阵。

现状：provider 测试 95,560 行 / 184 个文件，provider 源码 53,340 行；`contract`/`resident-acp`/`read-facets`/`permission-bridge` 等后缀在 agy/codebuddy/dsh 上重复出现（3×）。这不是覆盖更多行为，而是同一行为写三份。

范围：只压缩 provider 运行时/会话测试矩阵；不删覆盖、不改协议、不改产品代码；descriptor/model-catalog/settings 测试留给 `gap-provider-integration-descriptor-seam`。

## Plan
1. 定义 `ProviderRuntimeContractFixture`：adapter 工厂、fake transport、capability matrix、期望帧/读数。
2. 一套参数化 suite 覆盖 start/bind/submit/interrupt/reconfigure/unbind/close/exit/lease/identity、ACP normalization/permissions、session read facets。
3. agy/codebuddy/dsh 逐个迁入；provider 专属协议测试保留；重复测试在替换为绿后才删除。
4. 增加 provider 测试 LOC 预算/ratchet：只降不升；同一 contracted behavior 不得出现第二份 per-provider 副本。
5. 记录 before/after 的测试文件数、LOC、suite 时长与行为映射。

## AC
- [ ] AC1 **参数化 suite**：同一 suite 遍历 agy/codebuddy/dsh 三个 fixture；每条 contracted behavior 只断言一次；贴测试文件与 tests/pass/fail。
- [ ] AC2 **测试体积下降**：provider 测试 LOC 95,560 → ≤65,000（或任务内记录的可复核目标）；贴 before/after 文件数/LOC。
- [ ] AC3 **覆盖不丢**：列出每个被删重复测试对应的 contract leg；provider 专属协议测试仍在；贴行为映射表。
- [ ] AC4 **负控制**：一个违反 contract leg 的 fake provider 必须红；恢复后全绿。
- [ ] AC5 **门全绿**：provider 测试、`npm run typecheck`、`architecture-ratchet`、`server-import-cycle-budget` 全绿；`scripts/suite-duration-baseline.tsv` 如因文件变化需要更新则同批更新。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-provider-runtime-contract-suite --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) contract suite 的结构与三个 fixture；(b) before/after 测试文件数、LOC、suite 时长；(c) 每个删除的重复测试 → contract leg 映射；(d) 负控制读数；(e) provider 测试/typecheck/cycle/ratchet 的 tests/pass/fail；(f) anti-drift。若 LOC 未降到目标，列出剩余重复组并保持 AC 未勾选，不得用删覆盖换数字。

## Touches
- server/modules/providers/tests/helpers/providerRuntimeContract.ts (new)
- server/modules/providers/tests/provider-runtime-contract.test.ts (new)
- server/modules/providers/tests/fixtures/fake-agy.mjs
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- server/modules/providers/tests/fixtures/fake-dsh.mjs (new)
- server/modules/providers/tests/agy-contract.test.ts
- server/modules/providers/tests/codebuddy-contract.test.ts
- server/modules/providers/tests/dsh-contract.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/codebuddy-resident-features.test.ts
- server/modules/providers/tests/dsh-resident-acp.test.ts
- server/modules/providers/tests/agy-read-facets.test.ts
- server/modules/providers/tests/dsh-read-facets.test.ts
- server/modules/providers/tests/codebuddy-permission-bridge.test.ts
- server/modules/providers/tests/dsh-permission-bridge.test.ts
- scripts/suite-duration-baseline.tsv
- tasks/gap-provider-runtime-contract-suite.md