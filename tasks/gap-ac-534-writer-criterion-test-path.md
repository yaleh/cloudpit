---
id: gap-ac-534-writer-criterion-test-path
title: AC-534 判据测试落位：shared-instance-writer.test.ts 逐字可跑
status: ready
labels:
  - gap
  - shared-instance
  - multi-user
  - security
  - auth
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-534
---
## Proposal

AC-534 的 criterion 逐字点名 `server/modules/auth/tests/shared-instance-writer.test.ts`，但该文件在当前树不存在，goal gate 反复读到 `Could not find 'server/modules/auth/tests/shared-instance-writer.test.ts'`（最近一次 evidence：2026-12-18T12:08:13.958Z，verdict=fail）。

上一轮 done 任务 `gap-ac-534-writer-role-capability-matrix` 的证据并不假：它确实写了一个 Writer 能力矩阵测试，但用的是自选文件名 `shared-instance-writer-role-matrix.test.ts`，并且它自己的 AC 也照这个自选路径勾选。也就是说，行为断言存在、测试当天仍然通过，但承接判据的落位路径与 AC 判据不一致 —— 判据从未真正执行过，所以 criterion 一直为假。这属于「AC 判据与回归测试必须逐臂对齐」的缺失，而不是授权行为缺失。

现场读数（本任务立案前复跑）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-writer-role-matrix.test.ts` → tests 4 / pass 4 / fail 0；同一命令指向判据路径 → `Could not find`。`scripts/shared-instance/writer-role-probe.mjs` 的隔离 shared-instance server 探针可复用为该矩阵的端到端读数。

本任务只做「判据落位」：把已有测试改名到判据点名的路径，并同步所有活引用；不重写断言、不改 `server/modules/auth/shared-instance/*` 的 gate/contract、不放宽 expect。

<!-- dedup-ref --> 关联但不重复：MU-11（status todo，goal_ac AC-539）的 Touches 与 AC 同样声明 `server/modules/auth/tests/shared-instance-writer.test.ts` 并要求它退出 0；本任务交付这个共享测试文件后 MU-11 的该条断言变为可直接执行。两者判据面不同（AC-534 是 Writer 能力矩阵，MU-11 是独立安全审计），粒度决定：separate，且 Touches 只在目标测试路径重叠。

## Plan

1. `git mv server/modules/auth/tests/shared-instance-writer-role-matrix.test.ts server/modules/auth/tests/shared-instance-writer.test.ts`，文件内容与四组用例名保持不变。
2. 同步引用：`scripts/shared-instance/writer-role-probe.mjs` 顶部注释里的兄弟测试路径；`scripts/suite-duration-baseline.tsv` 中该文件的基线行（旧路径改为新路径，保留时长值与说明文字）。
3. 扫描活代码（`scripts server src`）里的旧文件名，确认零残留；`tasks/` 下的历史记录不改。
4. 逐字执行 AC-534 criterion 命令，要求 tests 4 / pass 4 / fail 0；执行 writer-role-probe 要求 `ok:true`；执行 quay-test-script 的 baseline 数据判据。
5. 合并 develop 后跑 `npm run typecheck`、oxlint，并执行 `quay goal gate AC-534 --store --root <主检出>`，确认 verdict=pass 且 treeSha 对齐当前树。
6. 若改名导致任何断言或 fixture 需要变化，停止并记录：只允许路径/引用变化，不允许行为或断言弱化。

## AC

- [ ] `test -f server/modules/auth/tests/shared-instance-writer.test.ts` 退出 0；`grep -c "^test(" server/modules/auth/tests/shared-instance-writer.test.ts` 输出 4，且四个用例名前缀逐字为 writer-retains-existing-ops、writer-denied-account-admin、owner-positive-control、single-user-no-role-gate。
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-writer.test.ts` 退出 0，读数 tests 4 / pass 4 / fail 0。
- [ ] `node scripts/shared-instance/writer-role-probe.mjs --json` 退出 0 且输出含 `"ok":true`；`writerOps` 每项 status 为 ok、`adminOps` 每项 status 为 denied、Owner 正控每项 status 为 ok。
- [ ] `test ! -e server/modules/auth/tests/shared-instance-writer-role-matrix.test.ts` 退出 0；`! grep -rn "shared-instance-writer-role-matrix" scripts server src` 退出 0（活代码零残留）。
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/quay-test-script.test.ts` 退出 0（suite duration baseline 的覆盖与格式判据仍绿）。
- [ ] `npm run typecheck` 退出 0；`npx oxlint server/modules/auth/tests/shared-instance-writer.test.ts scripts/shared-instance/writer-role-probe.mjs` 退出 0。
- [ ] 合并到 develop 后 `quay goal gate AC-534 --store --root <主检出>` 记录 verdict=pass，payload.treeSha 等于当时 HEAD 的树。

## DoD

主检出上 AC-534 的 criterion 命令逐字退出 0（tests 4 / pass 4 / fail 0），goal gate 记录 pass 且 treeSha 与当前树一致；writer-role-probe 在隔离 shared-instance server 上给出全部 allow/deny 与 Owner 正控读数；旧文件名在活代码中零引用。只改 task 文件、只改判据文字、或只提交改名而不复跑判据都不算完成。

## Touches

- server/modules/auth/tests/shared-instance-writer.test.ts (new)
- server/modules/auth/tests/shared-instance-writer-role-matrix.test.ts
- scripts/shared-instance/writer-role-probe.mjs
- scripts/suite-duration-baseline.tsv
- tasks/gap-ac-534-writer-criterion-test-path.md (self)
