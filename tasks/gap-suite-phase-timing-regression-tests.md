---
id: gap-suite-phase-timing-regression-tests
title: suite 阶段计时回归测试：确定性覆盖正常与 e2e 失败路径
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-suite-phase-boundary-timing
---
## Proposal

阶段边界计时必须有确定性测试，避免未来调整 `scripts/test.sh` 时漏掉某个边界、把诊断事件写入 stdout，或改变 e2e 失败仍应判红的行为。本任务扩展 `server/shared/tests/quay-test-script.test.ts`，覆盖 `gap-suite-phase-boundary-timing` 提供的计时事件契约；通过可控 stub/fixture 测试，不启动真实 Chromium 或完整 suite。

至少覆盖正常和 e2e 失败两条路径：断言 wait 返回、结果收集开始/结束、e2e 命令实际启动四类事件均出现在 stderr，run ID 一致，时间戳为毫秒数且按阶段顺序不倒退；同时确认 stdout 中的 `__PERFILE__` 行仍符合锚定契约，e2e 失败仍以非零退出并有失败 per-file 记录。

<!-- dedup-ref -->本任务依赖 `gap-suite-phase-boundary-timing` 的生产事件定义；这里独立交付对该契约的可执行回归保护，故实现与测试分开验收。

## AC

- [x] `TSX_TSCONFIG_PATH=server/tsconfig.json node --import tsx --import ./scripts/undici-blocked-ports-preload.mjs --test server/shared/tests/quay-test-script.test.ts` 退出码为 0，新增用例覆盖正常 lane 和 e2e 失败 lane。
- [x] 正常控制断言四类阶段事件都只出现一次、run ID 相同、时间戳可解析且按事件顺序不递减；阶段事件只出现在 stderr，stdout per-file 行仍匹配原锚定格式。
- [x] 失败控制让 `QUAY_TEST_E2E_CMD` 非零退出，断言整体退出非零、e2e 的 `__PERFILE__` 行为 `passed=false` 且保留原有失败分类；阶段诊断不得把该失败改判为通过或 infra。
- [x] 至少一个确定性负向控制证明移除/破坏任一必需事件时测试失败，失败信息指出缺失或格式错误的事件名。

## DoD

真实落地标准是上述回归用例在 task tree 上通过，且其控制能对错误的事件顺序/缺失事件和 e2e 失败被吞掉分别取红。测试使用 stub/fixture，不依赖浏览器、真实长时 suite 或宿主负载；既有 runner 输出和判定不被测试改动放宽。

该轴仍暗,理由:本任务只新增 `server/shared/tests/quay-test-script.test.ts` 内的确定性回归用例与本地 stub，未改动生产模块的 import 边、未新增模块目录或 SCC，L_D/L_G 轴没有新的量化读数。

## Touches

- scripts/test.sh
- server/shared/tests/quay-test-script.test.ts
- tasks/gap-suite-phase-timing-regression-tests.md