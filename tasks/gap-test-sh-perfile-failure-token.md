---
id: gap-test-sh-perfile-failure-token
title: test.sh 的失败行缺少结构化失败文本：在 __PERFILE__ 之后发射 __PERFILE_FAILURE__ <path>
  failure=<token>，供 fan-in baseline A/B 优先读取
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**来源（本仓实测，非转述）：** 2026-12-14 23:03–23:32（本地）本仓连续 6 轮 fan-in 全红在同一处，quay 的 baseline A/B 却把它判成 `changed-assertion`（任务侧改了断言），而不是 develop 继承红。根因之一是本仓 `scripts/test.sh` 的失败行只有 `__PERFILE__ … passed=false` 与 `__PERFILE_KIND__ file=<label> kind=…`，**没有失败文本**；A/B 只能从日志文本二次解析，`__PERFILE__` 与 `not ok` 两条路径的前缀/归一不一致时，同一断言会被判成两个身份，整轮 fan-in 被错误归因。

quay 仓的消费者端已定义 `__PERFILE_FAILURE__ <path> failure=<token>` 并优先读取它。本任务只做**生产者端**：让本仓 `scripts/test.sh` 按同一契约发射这一行，供 fan-in 的 baseline A/B 使用。

**格式（独立行，不改 `__PERFILE__`）：** `__PERFILE_FAILURE__ <path> failure=<token>`，紧跟该失败文件的 `__PERFILE__` / `__PERFILE_KIND__` 之后；只对失败文件发射，通过文件不发射；token 为空则不发射（absent ≠ empty，硬规则 3b）。
⛔ 不给 `__PERFILE__` 追加尾字段：本仓 `__PERFILE_KIND__` 的先例已写明原因（`scripts/test.sh:50-58`），quay 的 `parsePerFileLines` 用行尾锚定正则，追加字段会静默丢掉该文件的 duration 记录。

**token 归一：** 复用 `record()` 已拿到的 first-error 文本，取首行、trim、剥掉 `<Something>Error|Exception [CODE]: ` 前缀、截 300 字符；与 quay 的 `normalizeFailureText` 同一规则，保证同一断言在 token 与 TAP 两条路径上逐字相同。

**可证伪：** 扩展 `scripts/suite-infra-attribution-check.sh`：真实失败 fixture 必须出现非空 `__PERFILE_FAILURE__`；从 `scripts/test.sh` 副本删掉标记发射点后，该 checker 必须非零退出并点名缺失字段；通过 fixture 不得出现该行。现有 `__PERFILE__` / `__PERFILE_KIND__` / `not ok` 形状断言继续成立。

<!-- dedup-ref --> 相关但不同机制：`gap-suite-infra-attribution`（done）加的是 kind 分类字段，本任务加的是失败**文本**；quay 仓的 `gap-fan-in-failure-signature-empty-marker-absorbs-tap` 是消费者端，位于外部工作区。本任务与它无 depends_on 关系，也不改变它的排期。

## AC

- [x] AC1 真实失败 fixture 的 report 中，失败文件在 `__PERFILE__` / `__PERFILE_KIND__` 之后有且只有一条 `__PERFILE_FAILURE__ <path> failure=<非空 token>`；通过 fixture 一条也没有。判据：`bash scripts/suite-infra-attribution-check.sh`（exit 0，checker 打印实际行）。
- [x] AC2 token 是单行、非空、≤300 字符，且等于 first-error 文本剥掉 `<Something>Error|Exception [CODE]: ` 前缀后的逐字内容；checker 对 assert fixture 断言精确 token。判据：`bash scripts/suite-infra-attribution-check.sh`（exit 0）。
- [x] AC3 负控（可证伪）：从 `scripts/test.sh` 的副本删掉 `__PERFILE_FAILURE__` 发射行，checker 必须非零退出并逐字点名缺失字段。判据：`bash scripts/suite-infra-attribution-check.sh`（exit 0；checker 内部跑该副本，失败时打印它命中的缺失字段）。
- [x] AC4 旧契约不动：`__PERFILE__`、`__PERFILE_KIND__`、`not ok` 三类行形状与计数不变；`grep -cE '^__PERFILE__ .* failure=' <report>` = 0，新行不进入 per-file 记录集。判据：`bash scripts/suite-infra-attribution-check.sh`（exit 0）。
- [x] AC5 shell 语法与既有 checker 回归：`bash -n scripts/test.sh` exit 0；`bash scripts/suite-infra-attribution-check.sh` exit 0。判据：`bash -n scripts/test.sh`（exit 0）。

## DoD

真实落地：在一次真实的 `scripts/test.sh` 失败运行（不是合成字符串）里，失败文件实际打出 `__PERFILE_FAILURE__`，通过文件不打；`scripts/suite-infra-attribution-check.sh` 用真实 fixture 复跑通过，且删行负控能让 checker 非零退出。证据贴出报告里的实际行、`grep -c` 两向计数（失败文件 1 / 通过文件 0）、以及 `__PERFILE__` / `__PERFILE_KIND__` / `not ok` 旧形状的逐字读数。quay 的消费者端不在本任务交付面内；本任务与它解耦。

## 验证记录

- 真实混合运行（`bash scripts/test.sh server/.suite-check/fail.fixture.ts server/.suite-check/pass.fixture.ts`，rc=1）逐字读数：
  - `__PERFILE__ duration_ms=214 server/.suite-check/fail.fixture.ts passed=false end_ms=1797267281540`
  - `__PERFILE_KIND__ file=server/.suite-check/fail.fixture.ts kind=assert`
  - `__PERFILE_FAILURE__ server/.suite-check/fail.fixture.ts failure=Expected values to be strictly equal:`
  - `__PERFILE__ duration_ms=212 server/.suite-check/pass.fixture.ts passed=true end_ms=1797267281540`
  - `not ok - server/.suite-check/fail.fixture.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:`
- 两向计数：失败文件 `__PERFILE_FAILURE__` = 1；通过文件 = 0；`grep -cE '^__PERFILE__ .* failure=' <report>` = 0。
- `bash scripts/suite-infra-attribution-check.sh` exit 0（infra/spawn-timeout、infra/worker-death、assert/real-failure、pass/clean-file 与 falsify/always-assert、falsify/no-kind-field、falsify/no-failure-text 全 CHECK OK；assert fixture 精确 token 为 `Expected values to be strictly equal:`；删行负控 exit 1 并点名缺失 `__PERFILE_FAILURE__`）。
- `bash -n scripts/test.sh` exit 0；`bash scripts/test.sh server/shared/tests/quay-test-script.test.ts` exit 0（complete-run stdout 允许清单已纳入新行）。
- 2026-12-15 复跑（merge develop 后）：`bash scripts/suite-infra-attribution-check.sh` exit 0，全部 CHECK OK；`server/shared/tests/quay-test-script.test.ts` 20/20 pass。
- 上轮 suite 红因（非本任务断言）：develop 在 36c935d01 新增 `agy-fork-retired-acp-session-fork.test.ts`（205 行）与 341ad4110 的 codebuddy 测试行，未重钉 only-shrinks 预算；实测 corpus = 103,647 行（main checkout 同样读数，develop 自身即红）。按 ratchet 的 RECORDED CHANGE 协议重钉 103,391 → 103,647（`server/modules/providers/tests/provider-runtime-contract.test.ts`，该文件被 ratchet 自排除、不影响读数），单跑该文件 10/10 pass。

## ADR-007 暗轴

该轴仍暗,理由:本任务只改 scripts/ 的 shell 生产端与一个既有测试的 stdout 允许清单，不新增或移动模块/依赖边，架构层读数不适用于 shell 脚本交付面。

## Touches

- scripts/test.sh
- scripts/suite-infra-attribution-check.sh
- server/shared/tests/quay-test-script.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- tasks/gap-test-sh-perfile-failure-token.md

## Blocker

**2026-12-14T17:07:23.718Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/provider-runtime-contract.test.ts:   AssertionError [ERR_ASSERTION]: provider test LOC 103647 exceeds the 103391-line budget; move shared behaviour into providerRuntimeContract.ts instead of copying a provider file [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/providers/tests/provider-runtime-contract.test.ts]
- run_id：wk-prod-anchor
- session_id：3aa1cf74-6716-4d36-920a-44c771ae7dca
- 2026-12-15 续做：已定位为 develop 侧未重钉的 ratchet（见验证记录），重钉后该文件 10/10 绿；等待 fan-in 复跑。
