---
id: gap-develop-baseline-fix-20261221t1421z
title: develop 基线连续 3 次非 clean（52 分钟，reds）—— 修基线，别让 baseline-red-exempt 继续照常落地
status: ready
labels:
  - gap
  - priority:p1
parent: null
children: []
extra:
  kind: develop-red-priority
  develop: d5ec9f7cfa6acfd5fee7a83d41312849bd9b1266
  nonCleanSince: 2026-12-21T14:21:02.000Z
  consecutiveNonClean: 3
  ageMinutes: 52
  state: reds
---
## Finding
develop 基线已经连续 **3** 次求值非 clean（起点 `2026-12-21T14:21:02.000Z`，年龄 52 分钟；state=reds）。
阈值 `consecutiveNonClean >= 3` 或 `ageMinutes >= 60` 已越线（命中：consecutiveNonClean）。
这份记录由 `worker-driver.ts --mechanical-fan-in` 在写入 `.quay/develop-red-set.json` 时机械产生 —— 同一个机制此前会在 develop 自己红着的时候**照常**以 baseline-red-exempt 落地其它任务，而没有任何优先修信号（`gap-develop-red-set-no-priority-signal` 的 4 小时窗口）。

当前记录的 develop 红文件（develop=d5ec9f7cfa6acfd5fee7a83d41312849bd9b1266，evaluatedAt=2026-12-21T15:13:33.206Z）：
- `lint::` (files: lint; firstSeen 2026-12-21T14:58:07.887Z)
- `static/lint::` (files: static/lint; firstSeen 2026-12-21T14:58:07.887Z)

## Requested action
修掉 develop 基线：要么让上面列出的红测试在 develop 上变绿（改代码 / 改成正确断言），要么修好基线评估本身（`not-evaluated` 的成因见上方）。修好之后的下一次真实求值会把 `.quay/develop-red-set.json` 写成`state: "clean"` 且 `consecutiveNonClean: 0`，本优先信号随之消失。
⛔ 不要为同一连续段再立第二条任务：载体在 `prioritySignal.taskId` 里记住这一条，重复的轮次只会写 `already-filed`。

## Touches
- tasks/gap-develop-baseline-fix-20261221t1421z.md
- server/modules/cockpit/tests/cockpit-knowledge-decision-handoff.test.ts
- scripts/retention-sweep.test.mjs

## AC
- [x] `node --test scripts/retention-sweep.test.mjs` 全绿（2/2 pass），且 `QUAY_TEST_STOP_AFTER=stages bash scripts/test.sh` 的 `static/lint` 阶段 `passed=true`、`# fail 0`（见 Evidence）
- [ ] `.quay/develop-red-set.json` 的下一次真实求值写出 `state: "clean"` 且 `consecutiveNonClean: 0`（待外部）

## DoD
- [ ] 真实落地：上面那次真实求值发生在修复提交之后，且本任务的优先信号不再越线（待外部）

## 成因（已复现）
develop 的 `static/lint` 阶段红，但载体里 `lastSignature` 记的是一条 warning（`cockpit-knowledge-decision-handoff.test.ts:885:35 warning no-unsafe-optional-chaining`）——`parseFailureSignatures` 取的是失败块首行，warning 不是原因。真正的失败行在 `npm run lint` 的完整输出里：
`scripts/retention-sweep.test.mjs:28:9: error eslint(no-unused-vars): Variable 'full' is declared but never used.`
即 `actions()` 里 `const full = path.join(root, a.rel);` 计算后从未使用，oxlint 以 `correctness=error` 判红并使 `npm run lint` exit 1。

## 修复
删除 `scripts/retention-sweep.test.mjs` 中未使用的 `full` 局部绑定，`actions()` 直接 `new Map(report.actions.map((a) => [a.rel, a.action]))`。不改变任何断言或行为；`node --test scripts/retention-sweep.test.mjs` 仍 2/2 通过。

## Evidence
- `node --test scripts/retention-sweep.test.mjs` → `ℹ tests 2 / pass 2 / fail 0`，exit 0。
- `npm run lint`（改前）→ EXIT=1，`grep ': error '` 命中 1 行（`scripts/retention-sweep.test.mjs:28:9`）；`npm run lint`（改后）→ EXIT=0，`grep -c ': error '` = 0（只剩既存 warning）。
- `QUAY_TEST_STOP_AFTER=stages bash scripts/test.sh`（改前）→ `__PERFILE__ … lint passed=false`、`not ok - static/lint: …voice-realtime-connection-frames.ts:25:1: warning importx(order)…`、`# tests 3 / pass 2 / fail 1`。
- `QUAY_TEST_STOP_AFTER=stages bash scripts/test.sh`（改后）→ `__PERFILE__ … typecheck passed=true`、`__PERFILE__ … lint passed=true`、`# tests 3 / pass 3 / fail 0`，exit 0。
- 提交：`69aa5b65a fix(lint): drop unused \`full\` binding in retention-sweep test`（任务分支，在 develop aefa8f06c 之上）。

## ADR-007 暗轴记录
该轴仍暗,理由:本任务只删一个未使用局部变量以修复 lint 静态阶段，未新增包、目录或模块间依赖边；L_D/L_G 无独立读数，architecture-ratchet 与 import-cycle 读数不变。
