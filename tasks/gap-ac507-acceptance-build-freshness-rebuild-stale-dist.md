---
id: gap-ac507-acceptance-build-freshness-rebuild-stale-dist
title: agy fork 真实验收复用了旧 dist：buildIfMissing 不读 build-info，HEAD 一动即红（AC-507 需
  HEAD-aware 重建 + record timeoutMs）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-507
---
## Proposal

来源：本轮 gap-filing 的直接读数（不是台账复述）。AC-507 `status: active`，所属 GOAL-062 `status: active`；唯一 claim 它的任务 `gap-agy-fork-real-acceptance` 已是 `done`，而 AC 当前为 FALSE ⇒ 更早的修法没有兜住。

### 当前红读数（逐字）

- `goal_get AC-507` 的 `evidence`：`at 2026-12-14T09:22:33.767Z, verdict fail`，reason 尾部是 `... .test.ts:508:14) ... { generatedMessage: false, code: 'ERR_ASSERTION', actual: 'e4a15c07872bd7d97159524a4423b358ada3570b', expected: 'dc16bfa28d7ae6fc0af16e8cb22762edd28e401f', operator: 'strictEqual' }`。
- 第 508 行逐字：`assert.equal(health.buildSha, headSha, 'the isolated instance runs the worktree HEAD build');`。
- 本轮复测：`git rev-parse HEAD` 在几分钟内由 `dc16bfa28…` → `837c93c66…` → `67c9c54c0…`；而 `dist-server/build-info.json` 与 `dist/build-info.json` 的 `gitSha` 始终是 `e4a15c07872bd7d97159524a4423b358ada3570b`。所以 508 的红不是产品路径失败，而是量具在 HEAD 移动后仍启动旧 bundle。

### 机制（为什么 done 的修法没有兜住）

- `server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts:158-169` 的 `buildIfMissing()` 只断言 `fs.existsSync(dist-server/server/index.js) && fs.existsSync(dist/index.html)`；两个产物存在就直接复用，**从不读两份 `build-info.json` 的 `gitSha`**，也从不与 `git rev-parse HEAD` 比较。
- 唯一会写出「与 HEAD 一致」指纹的步骤是 `npm run build`：`scripts/write-build-info.mjs` 在 build 末尾读 `git rev-parse HEAD` 写 `dist-server/build-info.json`，`build:client` 同理写 `dist/build-info.json`。产物存在时 `buildIfMissing()` 根本不会走到这一步。
- 因此判据成立的条件退化成「上一次 `npm run build` 恰好发生在当前 HEAD 上」。共享检出的 HEAD 由 `task_write` 提交持续推进（本会话内已观察到 3 个 HEAD），任何一次推进都会在下一轮把 AC-507 变红——即使产品路径完全没动。
- `gap-agy-fork-real-acceptance`（done）的真实通过证据 `run-1797239251160` 的 `worktreeHead = df3022b…`、`health.buildSha = df3022b…`，17.1 秒完成；它是在一个构建与 HEAD 恰好相同的 worktree 里采集的。之后 `dc16bfa28 Merge branch 'develop'` 把共享检出 HEAD 推过旧 dist，判据立刻复红。该 done 翻转由任务自身证据驱动，`.quay/goal-round.jsonl` 里 AC-507 从未出现过 `pass`（历史读数先是 `missing test`，之后就是这次的 line 508）。
- 次生缺陷：真实臂的 `catch` 分支把 `ok:false` 的 evidence 写回受版本控制的 `docs/evidence/gap-agy-fork-real-acceptance.json`（`:829-833`），这次失败把上一份绿证据覆盖成未提交修改（`git status` 可见）。成功臂（`:828`）也会重写 runId/时间戳，使共享检出在每次判据运行后留下脏的 tracked 文件。

### 修法（判据语义逐字不动）

1. 把 `buildIfMissing()` 换成 HEAD-aware 的 `buildForHead(headSha)`：
   - `readBuildSha(infoPath)`：读 `dist-server/build-info.json` 与 `dist/build-info.json` 的 `gitSha`，缺失/不可解析返回 `null`；
   - 纯函数 `decideBuild({ serverEntryExists, clientIndexExists, serverSha, clientSha, headSha })`：只有「两个产物都在 ∧ 两个 `gitSha` 都逐字等于 `headSha` ∧ `headSha` 非空」才 `reuse`，否则 `rebuild`，并返回可打印原因（例如 `stale dist (server=e4a15c0, client=e4a15c0, HEAD=67c9c54)`）；
   - `rebuild` 时跑现有 `npm run build`（保留 `timeout: 20 * 60_000`），随后断言两份 `build-info.json` 的 `gitSha` 都等于 `headSha` 且两个产物存在；失败消息同时打印 `dist` 与 `HEAD` 两个 sha。
2. `headSha` 在 `startIsolatedInstance` 之前只读一次并传入；真实臂继续保留 `health.buildSha === headSha` 断言（这是「被测 bundle 就是当前树」的读数，不得删除或弱化）。
3. 同一文件新增一个**无门、无模型调用**的 `(build)` 测试臂，覆盖决策表：两者都新 ⇒ reuse；server 旧 ⇒ rebuild；client 旧 ⇒ rebuild；任一 `build-info.json` 缺失/损坏 ⇒ rebuild；任一产物缺失 ⇒ rebuild；`headSha` 为空 ⇒ rebuild。
4. evidence 写入改为：每次运行总是写 `tmp/agy-fork-real-app-acceptance/<runId>/evidence.json`；只有显式 `AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 时才写受版本控制的 `docs/evidence/gap-agy-fork-real-acceptance.json`；失败（含 `ok:false`）只写 tmp（`.../evidence-failed.json`），永不覆盖已提交证据。这样判据运行对 tracked 文件零副作用。
5. `goals/AC-507-真实-agy-1-5-30-subagent-checkpoint-fork-验收与-capability-翻-true.md` frontmatter 增加 `timeoutMs: 1800000`（30 分钟）：构建现在在判据内部，默认 60 秒闸会在 `npm run build` 中途 SIGKILL；`criterion:` 命令与 `expect:` 全文逐字不动。若 AC2 实测冷墙（build + 两轮真实会话）超过 1,500,000 ms，按实测 ×1.2 上调并登记读数。
6. 用 `AGY_FORK_ACCEPTANCE=1 AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 在任务 worktree 重新采集一次真实验收，提交刷新后的 evidence（`ok:true`、`health.buildSha == worktreeHead`、源 sha before==after、`sessionFork=0`、5 张截图）。
7. 测试行数增加后重钉 provider test LOC 预算（`provider-runtime-contract.test.ts:223` 的 `PROVIDER_TEST_LOC_BUDGET`），并在 cheap 臂改变实测耗时时重钉 `scripts/suite-duration-baseline.tsv` 的该文件行。

### 显式非目标 / 不做的偷懒

- ⛔ 不通过「直接改写 `build-info.json` 的 `gitSha` 为 HEAD」来骗过 508 断言：被测 bundle 必须真的由 `npm run build` 从当前树编译。
- ⛔ 不删除/弱化 `health.buildSha === headSha`、不把真实臂改成 skip、不在缺 agy/凭据时当作通过（继续 exit 3 / not-evaluated，目标保持 active）。
- ⛔ 不改 `criterion:` 命令、`expect:` 全文、frontmatter 能力位或 `supportsSessionForking`。
- 兄弟文件 `dsh-real-app-acceptance.test.ts` / `codebuddy-real-app-acceptance.test.ts` 有同形的 `buildIfMissing()`；本条只修 AC-507 的 agy 文件，兄弟缺陷在此记录、不放进 Touches，另案处理。
- 环境读数：当前共享检出还带有另一任务的未提交前端改动；判据在共享检出的运行会连同这些改动一起构建（gap-criterion-measures-shared-checkout-uncommitted-wip）。本条不清理他人 WIP；DoD 的 driver 轮以当时共享检出的实际状态为准。

<!-- dedup-ref -->
机制去重（本轮读数）：`grep -rl '^goal_ac: AC-507' tasks/*.md` 只命中 `gap-agy-fork-real-acceptance`（done）——它不是重复，而是「更早修法没兜住」的证据。在飞扫描（todo/ready/needs-human 且 goal_ac AC-507）0 命中。`gap-goal-062-retire-old-acp-session-fork-dead-code-ac` 是 needs-human 的 AC-508 提案任务，与本条无 Touches 重叠。`task-granularity-advice.js --touches … --json` ⇒ `peers: []`、`mentions: []` ⇒ kept separate（独立验收面：构建量具与 evidence 写入面，不是旧 ACP 死代码退役面）。

## Plan

1. 先读当前文件 `server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts` 第 144-169、290-350、500-515、820-839 行，确认 `buildIfMissing` / `startIsolatedInstance` / `headSha` / evidence 写入的调用点。
2. 实现 `readBuildSha` + 纯 `decideBuild` + `buildForHead`，把 `headSha` 前移到实例启动前并传入 `startIsolatedInstance`。
3. 加 `(build)` cheap 测试臂（放在 `(capability)` 臂旁），不引入新文件；扩充文件顶部注释里的运行说明（gate 与 evidence 两个 env）。
4. 改 evidence 写入：`RUN_EVIDENCE_PATH = tmp/agy-fork-real-app-acceptance/<runId>/evidence.json`；`EVIDENCE_PATH = docs/evidence/…`；`WRITE_COMMITTED_EVIDENCE = process.env.AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE === '1'`；catch 分支写 `tmp/…/evidence-failed.json`。
5. 在 `goals/AC-507-…md` 增加 `timeoutMs: 1800000`（只此一行）。用 `quay goal get AC-507 --json --store --root <worktree>` 读回。
6. 跑 cheap 门：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts`（无 gate）⇒ capability + build 臂 pass、real 臂 skipped。
7. 在 task worktree 做 stale-sha 复现：首次 gated 运行会因无 dist 而 build；成功后把两份 `build-info.json` 的 `gitSha` 改成 `e4a15c0…` 保留产物，再跑同一判据，断言 rebuild 日志 + exit 0；第三次运行断言 reuse + 更快。
8. 默认 env（不带 `WRITE_COMMITTED_EVIDENCE`）跑一次成功 gated 运行，确认 `git status --porcelain -- docs/evidence/gap-agy-fork-real-acceptance.json` 为空、`tmp/.../evidence.json` 存在。
9. 用 `AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 采集最终 evidence 并提交；重钉 LOC 预算与 duration 行。
10. 静态门：`npm run typecheck`；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts`；全部 exit 0。
11. 记录实测冷墙、stale→rebuild→reuse 三段输出、AC-507 记录读回、最终 GateEvent（下一轮 driver）。

## AC

- [x] AC1 决策臂可跑：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts` exit 0；输出含 `(build) …` 的 pass 与 `(capability) …` 的 pass、`(real) …` 的 `skipped 1`；`grep -c 'function buildIfMissing' <file>` == 0，`grep -c 'function decideBuild' <file>` ≥ 1。
- [x] AC2 stale dist 会重建（同一判据、同一产物）：在 task worktree 中，先做一次成功构建并确认两份 `build-info.json` 的 `gitSha == HEAD`；再把两份 `gitSha` 临时改成 `e4a15c07872bd7d97159524a4423b358ada3570b`（保留 `dist-server/server/index.js` 与 `dist/index.html`），运行 AC-507 criterion；断言 exit 0、stdout 含 `stale dist (server=e4a15c0` 与 `HEAD=<当前 HEAD>` 的重建行，运行后两份 `build-info.json` 的 `gitSha == HEAD`。随后第三次运行断言复用行（`reuse`）且 wall 更短；贴三段原始输出与两次 `dist` sha。
- [x] AC3 构建决策是承重的（负控制）：临时把 `decideBuild` 的所有分支强制返回 `reuse`（或删掉 stale 判断），在 AC2 的 stale 设置下运行 § AC-507 criterion ⇒ 在 `:508` 红，assert 消息含 `actual: 'e4a15c0…'`、`expected: '<HEAD>'`；还原后同一命令 exit 0。`git diff` 无负控残留。
- [x] AC4 AC-507 记录 deadline 已声明且被读回：`grep -n '^timeoutMs: 1800000$' "goals/AC-507-真实-agy-1-5-30-subagent-checkpoint-fork-验收与-capability-翻-true.md"` 命中 1 行；`quay goal get AC-507 --json --store --root <worktree>` 的 `timeoutMs == 1800000`；`git diff <merge-base> -- 'goals/**'` 只有新增该一行；`git diff -U0 <merge-base> -- <该 AC 文件>` 里 `criterion:` 与 `expect:` 行逐字未变。
- [x] AC5 判据运行对 tracked 文件零副作用：以默认 env（`AGY_FORK_ACCEPTANCE=1`，不带 `AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE`）跑一次成功 gated 运行后，`git status --porcelain -- docs/evidence/gap-agy-fork-real-acceptance.json` 为空，且 `tmp/agy-fork-real-app-acceptance/<runId>/evidence.json` 存在、`ok:true`；`grep -c 'fs.writeFileSync(EVIDENCE_PATH' <file>` == 1（只在 `WRITE_COMMITTED_EVIDENCE` 分支）。
- [x] AC6 真实证据已刷新并提交：`AGY_FORK_ACCEPTANCE=1 AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 的真实运行 `ok:true`，`health.buildSha == worktreeHead`，`source.shaBefore == source.shaAfter`，`acp.sessionFork == 0`，`acp.argvForkFlags == 0`，`screenshots.length == 5`；`docs/evidence/gap-agy-fork-real-acceptance.json` 已提交进任务分支；实测冷墙（build + 两轮真实会话）< 1,800,000 ms，贴 wall 读数。
- [x] AC7 静态门：`npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts` exit 0（provider LOC 预算已按新增行数重钉，未超预算）；`scripts/suite-duration-baseline.tsv` 该文件行在实测越界时已重钉并说明。

## DoD

真实落地：下一轮 goal driver 在共享检出跑 AC-507 的原始 criterion 时，面对一份由旧 HEAD 编译的 `dist`，会在判据内部重建并以 `health.buildSha == HEAD` + 两轮真实 subagent/checkpoint fork 全臂 exit 0；`.quay/gate-events.jsonl`（或该轮 `goal-round.jsonl` 的 criteria 读数）对 AC-507 的 verdict 翻 `pass`，贴出该条 GateEvent 的 `timestamp`/`treeSha`/`verdict`/`reason` 原文。任务分支同时提交刷新后的真实 evidence（`ok:true`、`health.buildSha == worktreeHead`、源 sha before==after、`sessionFork=0`、5 张截图），且判据的默认运行不再改写任何 tracked 文件。仅 cheap 臂绿、仅把 `build-info.json` 伪造成 HEAD、或仍要求操作者手工预构建，都不算达成。

⛔ 不得删/弱化 `:508` 的 HEAD 断言、不得 skip 真实臂、不得在缺 agy/凭据时把 not-evaluated 当通过；缺资源时保持 exit 3 且目标 active。

## Touches

- tasks/gap-ac507-acceptance-build-freshness-rebuild-stale-dist.md (self)
- server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts
- docs/evidence/gap-agy-fork-real-acceptance.json
- goals/AC-507-真实-agy-1-5-30-subagent-checkpoint-fork-验收与-capability-翻-true.md（只加 timeoutMs: 1800000，criterion/expect 逐字不动）
- server/modules/providers/tests/provider-runtime-contract.test.ts（provider test LOC 预算重钉）
- scripts/suite-duration-baseline.tsv（该文件行按实测重钉）

该轴仍暗,理由:本任务只改 AC-507 的构建量具与证据写入面，未产生 L_D/L_G 架构轴读数。