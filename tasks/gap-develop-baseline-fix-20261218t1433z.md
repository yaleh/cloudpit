---
id: gap-develop-baseline-fix-20261218t1433z
title: develop 基线连续 3 次非 clean（16 分钟，not-evaluated）—— 修基线，别让 baseline-red-exempt
  继续照常落地
status: ready
labels:
  - gap
  - priority:p1
parent: null
children: []
extra:
  kind: develop-red-priority
  develop: 1e007f2af0835c1b54921cf4937f96df741def7e
  nonCleanSince: 2026-12-18T14:33:24.647Z
  consecutiveNonClean: 3
  ageMinutes: 16
  state: not-evaluated
---
## Finding
develop 基线已经连续 **3** 次求值非 clean（起点 `2026-12-18T14:33:24.647Z`，年龄 16 分钟；state=not-evaluated (task-side-signatures-unevaluable: no runnable failing-file set: failing-lines-unattributable-to-files)）。
阈值 `consecutiveNonClean >= 3` 或 `ageMinutes >= 60` 已越线（命中：consecutiveNonClean）。
这份记录由 `worker-driver.ts --mechanical-fan-in` 在写入 `.quay/develop-red-set.json` 时机械产生 —— 同一个机制此前会在 develop 自己红着的时候**照常**以 baseline-red-exempt 落地其它任务，而没有任何优先修信号（`gap-develop-red-set-no-priority-signal` 的 4 小时窗口）。

当前记录的 develop 红文件（develop=1e007f2af0835c1b54921cf4937f96df741def7e，evaluatedAt=2026-12-18T14:50:02.859Z）：
- (载体里没有已记录的红文件：本轮是 `not-evaluated`，基线评估本身没跑成)

## Requested action
修掉 develop 基线：要么让上面列出的红测试在 develop 上变绿（改代码 / 改成正确断言），要么修好基线评估本身（`not-evaluated` 的成因见上方）。修好之后的下一次真实求值会把 `.quay/develop-red-set.json` 写成`state: "clean"` 且 `consecutiveNonClean: 0`，本优先信号随之消失。
⛔ 不要为同一连续段再立第二条任务：载体在 `prioritySignal.taskId` 里记住这一条，重复的轮次只会写 `already-filed`。

## Touches
- tasks/gap-develop-baseline-fix-20261218t1433z.md
- scripts/test.sh
- scripts/quay-rerun-failed.sh
- server/shared/tests/quay-test-script.test.ts

## AC
- [x] `bash scripts/test.sh --for-task gap-develop-baseline-fix-20261218t1433z` 全绿；且 quay 导出的 `readFailedTestFiles` 对修复后的静态阶段日志返回 `{evaluated:true, files:["static/typecheck"]}`、对修复前的真实 MU-10 日志返回 `{evaluated:false, reason:"failing-lines-unattributable-to-files"}`（红先 + 正臂双向读数，见验证记录）
- [ ] `.quay/develop-red-set.json` 的下一次真实求值写出 `state: "clean"` 且 `consecutiveNonClean: 0`（待外部）

## DoD
- [ ] 真实落地：上面那次真实求值发生在修复提交之后，且本任务的优先信号不再越线（待外部）

## 成因（已复现，非 develop 代码缺陷）
三次非 clean 全部是 **MU-10 的同一类任务侧红**，`develop-red-set` 完全由它驱动（`.quay/fan-in-step-trace.jsonl` 的 `baseline-red` step-end，task=MU-10，14:33:24.647Z / 14:43:48.557Z / 14:50:02.858Z，三次同一条 `reasonKind=task-side-signatures-unevaluable`，reason `no runnable failing-file set: failing-lines-unattributable-to-files`）。

三次 suite 日志的红点形状完全一致（`__PERFILE__ … typecheck passed=false` + `__PERFILE_FAILURE__ typecheck failure=` + `not ok - typecheck: scripts/shared-instance/concurrency-harness.mjs(71,12|78,14|88,26): error TS7006|TS2571 …`）：静态阶段（typecheck）红，而 `not ok -` 的头是**无路径**的伪文件 `typecheck`。

quay 的 `readFailedTestFiles`（`parseSuiteLogFailures`）只把 `not ok -` 头解析为**文件**：`typecheck` 无 `/`、无 `.` ⇒ pseudo-stage；同一行冒号后的 `scripts/...mjs(71,12)` 带括号 ⇒ 不过 `SUITE_PATH_TOKEN_RE` ⇒ unclassified。于是 `failingLines>0` 但 `files=[]` ⇒ `failing-lines-unattributable-to-files` ⇒ `notEvaluated2("task-side-signatures-unevaluable")` ⇒ 基线 A/B **从不运行** ⇒ 载体只能停在 `not-evaluated`（绿轮也只写 `no-observation-on-green-round`，不写 clean；`maintainDevelopRedSet` 只有「一次完整求值且基线零红」才写 clean）。当时 develop 本身没有这个文件（它只活在 MU-10 的任务分支上），所以「develop 红」是假信号；真信号是「基线评估被静态阶段的归属形状卡死」。

## 修复（套件的静态阶段归属契约）
1. `scripts/test.sh` `record()` 新增第 7 个参数 `attribution`（默认 = label）：失败行的 `not ok -` 头改用归属 token。两个静态阶段传 `static/typecheck` / `static/lint`：
   - 它是仓库相对路径 ⇒ 过 `SUITE_PATH_TOKEN_RE`/`normalizeRel`，`readFailedTestFiles` 得到可运行的失败文件集 ⇒ 基线 A/B 真的会跑；
   - 它命名的是**阶段**而不是出错源文件：源文件交给 vitest 车道会执行 0 个测试并读成绿（vacuous green），阶段重跑才是确定性的读法。
   - `__PERFILE__` 行（锚定契约，按 label 计数）、`__PERFILE_KIND__`、`__PERFILE_FAILURE__` 均**不变**，套件自身的 `# tests/pass/fail` 计数不变。
2. `scripts/quay-rerun-failed.sh` 分发新增：`static/<stage>` 与非测试路径 ⇒ `QUAY_TEST_STOP_AFTER=stages bash scripts/test.sh --root <worktree>`（跑两个静态阶段，保留 `__PERFILE__`/`not ok - static/<stage>:` 归属形状）；测试文件照旧进 server/client 车道；e2e spec 照旧进 playwright。这同时修掉 `lint` 伪阶段按单文件重跑恒绿的旧空洞（`quay-fanin-lint-pseudo-stage-rerun-is-vacuous`）。
3. `scripts/__fixtures__/fan-in-suite-lint-failure.log` 那类「`not ok - lint: <file>:l:c:`」形状保持原样可读；`static/<stage>` 不含扩展名，`scripts/quay-attribution-probe.mjs` 的 PATH_RE 不会把它误当测试文件。

## 验证记录

### 红先 / 正臂（quay 自己的解析器，非自造）
- 红先：`.quay/fan-in-suite-MU-10~fm-MU-10-20261218T144439Z-count~1797605079850-0bd8bf.log`（真实 14:49Z 那轮）喂 `worker-driver.js` 导出的 `readFailedTestFiles(log, root)` ⇒ `{"evaluated":false,"reason":"failing-lines-unattributable-to-files"}`（与载体 reason 逐字）。
- 正臂：同一 runner 上用 stub `npm`（typecheck 打印 `concurrency-harness.mjs(88,26): error TS7006 …` 并 exit 1）跑 `QUAY_TEST_STOP_AFTER=stages bash scripts/test.sh`，日志含 `not ok - static/typecheck: …` ⇒ `{"evaluated":true,"files":["static/typecheck"]}`；`parseFailureSignatures` 同一日志 ⇒ `evaluated:true`，signatures = `typecheck` + `static/typecheck`（与基线侧同形，A/B 可比）。

### 套件读数（本 worktree）
- `bash scripts/test.sh --for-task gap-develop-baseline-fix-20261218t1433z`（声明的 AC 自测，抽到 `server/shared/tests/quay-test-script.test.ts`）：`# tests 1 / # pass 1 / # fail 0`，exit 0（124.9s），在合并 develop 后的树上跑。
- 同一文件的显式位置参数运行（合并前 128.1s / 合并后 125.6s）也都是 1/1、exit 0 —— 与 `--for-task` 读数一致。
- `bash scripts/suite-infra-attribution-check.sh`：`CHECK PASS`（`__PERFILE__`/`__PERFILE_KIND__`/`__PERFILE_FAILURE__` 旧形状与一次失败一条 token 的契约未动）。
- `bash scripts/suite-scope-check.sh`：`PASS — 7 active task(s) scanned …`（本任务 Touches 含 `*.test.*`，AC 自测带 `--for-task`）。
- `npm run typecheck`（client + server + scripts 三份 tsconfig）：合并前后均 exit 0。
- `npm run lint`：exit 0（仅既存 importx 警告）；`oxlint` 三个改动文件：exit 0。
- `bash -n scripts/test.sh && bash -n scripts/quay-rerun-failed.sh`：通过。
- 行预算/架构棘轮不受影响：`architecture-ratchet.baseline.json` 的 `lineBudget.grandfathered` 只含源文件（不含 `server/**/tests/`，也不含 `scripts/`），本任务未新增文件。

### 判据（新增，`server/shared/tests/quay-test-script.test.ts`）
- AC6 扩两行：红 typecheck 必须发 `^not ok - static/typecheck: `，且**不得**再发 `^not ok - typecheck: `（负臂，就是卡死载体那个形状）。
- 新判据「red lint stage is attributed to static/lint」：`__PERFILE__ … lint passed=false` / `__PERFILE_KIND__ file=lint kind=assert` 保持，归属头是 `static/lint`。
- 新判据「rerun dispatcher」三条：`static/typecheck` ⇒ `stop=stages` + `--root <wt>`（无位置参数）；`server/.../x.test.ts` ⇒ 位置参数进 server/client 车道；`src/.../message.ts`（非测试）⇒ 静态阶段，**绝不**进 vitest 车道。

### 合并 develop + 门读数
- `git merge --no-edit develop`（commit 1b2da468b，随后再合并 def249248 取任务文件）：无冲突。develop 上 MU-10 已落地 `scripts/shared-instance/concurrency-harness.mjs` —— 原始那三处 TS7006/TS2571 在 develop 上已随修复提交消失（合并树 `npm run typecheck` exit 0）。
- 机械 fan-in 的同一道 anti-drift 预检（合并后复跑）：`ANTI-DRIFT OK — 3 actual file(s), all within declared Touches (4 glob(s))`。
- `registry-bare-filename-scan.js --check --root <wt>`：exit 1，但读数归因为**已知样本 canary**（`known-sample supervisor-bus-identity.sh not found`；本树没有 quay 的 `plugin/scripts/quay-deliver.ts` 承载）——非本 delta 的裸文件名违规。同树实质读数 `--scan`：`0 script(s) referenced by bare filename in 198 carrier(s) (universe 1)`，exit 0。
- `worker-driver.js --verify-run`：`classification=not-evaluated, reason=no-scoped-command-declared`（本任务未声明 scoped 命令 ⇒ fan-in 直接走全量 suite）；`--verify-rerun`：`state=not-evaluated, reason=verify-state-missing`（无 must-fix 文件可重跑）。

### AC/DoD 标题归一 + 自测作用域
- `## AC（draft）`/`## DoD（draft）` 改成裸 `## AC`/`## DoD`，内容未变：Provider 的 `task_check` 用 `sectionAfterHeading(body, ["AC","Acceptance Criteria"])` 定位，draft 后缀读成 `acTotal=0`（实测 `0/0 AC checkboxes checked`），裸标题读数 `acTotal=2 acChecked=1 dodTotal=1 dodChecked=0`（未勾的两条正是带（待外部）的外层验证项，机械 fan-in 的 `fan-in-ac-completion-gate` 判 `pass-external`）。
- AC 自测命令带 `--for-task gap-develop-baseline-fix-20261218t1433z`：本任务 Touches 含 `*.test.*`，`scripts/suite-scope-check.sh` 的前置守卫要求这条自测必须带 `--for-task <自身 id>`（不带就是「全量套件当自测」，会在本任务自己的 fan-in 轮里红）；`--for-task` 从 Touches 抽出同一份 `server/shared/tests/quay-test-script.test.ts`，读数等价。

## ADR-007 暗轴
该轴仍暗,理由:本任务只改套件静态阶段的归属行与失败重跑分发（bash）及一个既有 server 测试文件的断言，不新增/删除模块或包依赖边，L_D/L_G 无可比新读数
