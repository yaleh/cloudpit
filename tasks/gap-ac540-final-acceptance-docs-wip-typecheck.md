---
id: gap-ac540-final-acceptance-docs-wip-typecheck
title: AC-540 最终验收门红：共享检出未提交 docs 截图 WIP 的 TS7006（capture-screenshots.mjs
  slug），干净树复验并交 WIP 所有者修复
status: needs-human
labels:
  - gap
  - typecheck
  - docs
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-540
---
## Proposal

<!-- dedup-ref --> AC-540（GOAL-067 / MU-12「全套测试与真实多浏览器 E2E」）的 criterion 是 `node scripts/shared-instance/final-acceptance.mjs`；脚本按序跑 `npm run typecheck` → `npm test` → `e2e/shared-instance-multi-browser.spec.ts`，任一步非零即停。本轮 2026-12-21T08:26Z 直接复跑判据得到 `EXIT=1`：`__ACCEPTANCE_STEP__ typecheck exit=2 elapsed_ms=39345`，stderr 唯一错误为 `scripts/docs/capture-screenshots.mjs(208,42): error TS7006: Parameter 'slug' implicitly has an 'any' type.`，后两步未执行。claim 该 AC 的 MU-12 已 `done`——合并不是保证；这是「上一轮修复在今天的源树上没有成立」的证据，不是重复立案。

根因（读数，不是推断）：共享检出 `/data/home/yale/work/claudecodeui`（分支 `author`）有一份未提交的 docs 截图刷新 WIP（`scripts/docs/capture-plan.mjs`、`scripts/docs/capture-screenshots.mjs`、`scripts/docs/manifest.mjs` + README/docs/screenshots；filing 时 mtime 16:13–16:30，仍在被并行会话编辑）。该 WIP 重写了 `--only` 校验，把原 `options.only.filter((/** @type {string} */ slug) => …)` 改成 `options.only.filter((slug) => …)` 并丢了 JSDoc 注解；`scripts/tsconfig.json` 是 strict + checkJs，于是 TS7006。已提交树两处都仍带注解：`git show HEAD:scripts/docs/capture-screenshots.mjs` 与 `git show develop:scripts/docs/capture-screenshots.mjs` 第 201 行均为 `options.only.filter((/** @type {string} */ slug) …`。即红只来自未提交 WIP，提交树没有类型回归。

为什么 MU-12 的绿没有保持：AC-540 的判据是整仓库门，`npm run typecheck` 覆盖 `scripts/**/*.mjs`；而仓库没有任何 commit/PR 级 typecheck 门覆盖纯 docs/scripts 改动（`.github/workflows/docs.yml` 只跑 `npm run docs:check`，pre-commit 只跑 lint-staged 的 oxlint）。MU-12 在合并树 f3709e4f9 上验证绿后 AC 离开 reverify scope，其后并行会话在共享检出写的 WIP 引入 TS7006，无人复跑判据——直到 gap driver 本轮直接复跑。判据机制本身正常（它正确定红），失效的是「绿状态会被保持」这一假设。

本轮处置口径：这是**验证型**立案，不是 WIP 编辑。WIP 属于并行会话 `screenshots.md 真实使用场景 [df7b92]`（filing 时 busy），修复注解是它的所有者的动作；本任务在干净提交树上复验判据、把红逐层归因并通知所有者，绝不覆盖或丢弃 WIP 内容。工具面读数：`task_list` 中 claim `goal_ac: AC-540` 的只有 MU-12（done）；存活的 in-flight 领取为零。

## Plan

1. 归因固化：记录共享检出 `node scripts/shared-instance/final-acceptance.mjs` 的 exit / `__ACCEPTANCE_STEP__` 读数、`npx tsc --noEmit -p scripts/tsconfig.json` 的单条 TS7006、`git status --porcelain` 的 WIP 文件集、以及 HEAD/develop 第 201 行的带注解读数（证明红在 WIP、不在提交树）。
2. 干净树复验：在临时 git worktree 中 pin 到提交树（`develop` b71bef384，或共享检出的提交 HEAD dd3300092；两者第 201 行相同），用只读 node_modules（symlink 或 `npm ci`）跑完整判据，要求三条 `__ACCEPTANCE_STEP__ … exit=0` 与 `__ACCEPTANCE_OK__`。任何 suite/e2e 红按文件归因到 develop 继承红 vs 本轮 delta，不以 retry 掩盖。
3. 通知所有者：`ListAgents` 找到持有 docs 截图 WIP 的 live 会话（filing 时名 `screenshots.md 真实使用场景 [df7b92]`），用 `SendMessage` 发精确失败读数与一行修复建议（恢复 `(/** @type {string} */ slug)` 注解，或等价收窄），记录发送时间。不改它的文件。
4. 落地后复读（待外部）：待所有者提交或丢弃 WIP 后，在共享检出复跑判据，要求 exit 0 并记录提交 SHA 与三步读数；若所有者选择不同修复，只要 typecheck 绿即可，不强制特定写法。
5. 全程不重启生产、不碰 shared-instance 产品代码、不引入 ACL/Workspace/多租户；本任务自己的提交只含 `tasks/<id>.md`。

## AC

- [x] AC1 归因读数可复现：共享检出 `node scripts/shared-instance/final-acceptance.mjs` exit 1 且只打印 `__ACCEPTANCE_STEP__ typecheck exit=2`；`npx tsc --noEmit -p scripts/tsconfig.json` 的 TS7006 只指向 `scripts/docs/capture-screenshots.mjs` 的 `slug` 参数；`git show HEAD:` 与 `git show develop:` 的同文件第 201 行仍含 `/** @type {string} */ slug`，且 `git status --porcelain` 显示该文件被修改（WIP 机制成立）。
- [ ] AC2 干净树判据绿：pin 到 `develop` b71bef384（或共享检出提交 HEAD dd3300092）的无 WIP worktree 中跑完整 `node scripts/shared-instance/final-acceptance.mjs`，exit 0，stdout 含三条 `__ACCEPTANCE_STEP__ <label> exit=0` 与 `__ACCEPTANCE_OK__ typecheck;suite;browser-acceptance`；记录 suite 的 `tests/pass/fail` 与 E2E `passed` 墙钟，且该 worktree 对这些 WIP 路径 `git status --porcelain` 为空。
- [x] AC3 所有者已收到精确读数：对持有 WIP 的 live 会话发送 `SendMessage`，内容含失败命令、exit code、TS7006 行号与一行修复建议；Evidence 记录会话名与消息时间。本任务对这些文件零编辑（`git show --name-only <本任务提交>` 只含 `tasks/<id>.md`）。
- [ ] AC4 WIP 落地或丢弃后共享检出判据绿：共享检出干净或提交 HEAD 含注解，`node scripts/shared-instance/final-acceptance.mjs` exit 0；记录落地提交 SHA 与三步读数（待外部）。
- [x] AC5 不丢 WIP、不放宽门：本任务没有 revert 或覆盖 WIP 的 docs 内容，没有把 `scripts/` 排除出 typecheck，也没有放宽 `scripts/tsconfig.json`；`git diff` 中本任务对 `capture-plan.mjs` / `capture-screenshots.mjs` / `manifest.mjs` 的改动为零。

## DoD

判别口径落在真实对象上：AC-540 的判据在**无 WIP 的提交树**上真实跑完三步并 exit 0（不是预测、不是只看 typecheck），红被逐层归因到具名 live 会话的未提交 WIP，且该 WIP 落地或丢弃后共享检出的同一判据也 exit 0。WIP 内容一行不丢；若所有者长期不处理，本任务停在待外部（AC4 未勾），不以「已验证干净树」代替共享检出的绿。

## Touches

- tasks/gap-ac540-final-acceptance-docs-wip-typecheck.md (self)
- scripts/docs/capture-screenshots.mjs (read-only: WIP owner's; not edited by this task)
- scripts/docs/capture-plan.mjs (read-only: WIP owner's)
- scripts/docs/manifest.mjs (read-only: WIP owner's)
- scripts/shared-instance/final-acceptance.mjs (read-only: criterion entrypoint)
- e2e/shared-instance-multi-browser.spec.ts (read-only: step 3 criterion)

## Evidence

filing-time readings（2026-12-21T08:26–08:31Z）：

- ledger evidence `2026-12-21T08:26:54.201Z`：`acceptance failed (exit 1) — final-acceptance: typecheck exited 2 after 42025ms`。
- 共享检出直跑 `node scripts/shared-instance/final-acceptance.mjs`：`EXIT=1`；`__ACCEPTANCE_STEP__ typecheck exit=2 elapsed_ms=39345`；stderr `scripts/docs/capture-screenshots.mjs(208,42): error TS7006: Parameter 'slug' implicitly has an 'any' type.`。
- `npx tsc --noEmit -p scripts/tsconfig.json` → exit 2，同一条 TS7006（仅一条）。
- `git show HEAD:scripts/docs/capture-screenshots.mjs` 与 `git show develop:scripts/docs/capture-screenshots.mjs` 第 201 行均含 `options.only.filter((/** @type {string} */ slug) …`；工作树第 208 行为 `const unknown = options.only.filter((slug) => …`。
- `git status --porcelain` 对三份 capture/manifest 脚本 dirty=1；mtime `manifest.mjs` 16:13、`capture-plan.mjs` 16:21、`capture-screenshots.mjs` 16:25，`manifest.mjs` 16:30 仍在变（live 编辑）。
- `task_list`：claim `goal_ac: AC-540` 的仅 MU-12（done），无 in-flight 领取；`task-granularity-advice` 返回 `peers: []`、`mentions: []`。

### 本轮复验（2026-12-21T08:37–08:49Z，worktree `gap-ac540-final-acceptance-docs-wip-typecheck`）

AC1（已满足）：共享检出 `/data/home/yale/work/claudecodeui`（branch `author`，复跑时 HEAD `0849b07ff`；08:49Z 已随 doc-sync 前进到 `4411cd13`，文件内容不变）直跑 `node scripts/shared-instance/final-acceptance.mjs` → `EXIT=1`，stdout 唯一 step 行 `__ACCEPTANCE_STEP__ typecheck exit=2 elapsed_ms=39135`，stderr `final-acceptance: typecheck exited 2 after 39135ms; later steps were not run.`；`npx --no-install tsc --noEmit -p scripts/tsconfig.json` → `EXIT=2`，唯一诊断 `scripts/docs/capture-screenshots.mjs(208,42): error TS7006: Parameter 'slug' implicitly has an 'any' type.`；`git show HEAD:…` 与 `git show develop:…`（develop `088329ec`，文件未被新提交改动）第 201 行均为 `options.only.filter((/** @type {string} */ slug) => …`；工作树第 208 行为 `const unknown = options.only.filter((slug) => …`；`git status --porcelain` 仍为 ` M scripts/docs/capture-screenshots.mjs`。

AC2（未满足，红为 develop 继承、非本任务 delta）：干净 worktree `git status --porcelain` 为空，HEAD `b71bef384`；`node scripts/shared-instance/final-acceptance.mjs` → `EXIT=1`：`__ACCEPTANCE_STEP__ typecheck exit=0 elapsed_ms=39306`，`__ACCEPTANCE_STEP__ suite exit=1 elapsed_ms=288065`，browser 步未执行。suite 读数：server phase `# tests 711 / # pass 711 / # fail 0`；scripts phase `ℹ tests 901 / pass 889 / fail 12`。12 fail 分属 4 文件，在干净 worktree 逐文件单独复跑仍红：`entry-audit.test.mjs` 3 fail（`entry-audit: unregistered MCP tool: engineering_case_search`）、`permission-ratchet.test.mjs` 3 fail（同一条 `entry-audit refused the source/inventory pair: … engineering_case_search`）、`security-audit.test.mjs` 1 fail（inventory/controls 不一致）、`asr-proxy-only-ssrf-check.test.mjs` 5 fail（`FAIL PROBE_THREW: Cannot find package '@/shared' imported from /tmp/asr-proxy-only-ssrf-*/src/shared/api/requests.ts`）。

归因（develop 侧，本任务分支对源码零改动）：(1) `engineering_case_search` 由 commit `0fe898358`（2026-12-21 13:08:53 +0800，任务 `gap-engineering-case-read-surface` done）注册进 MCP 表，但 `docs/security/shared-instance-entry-inventory.json` 最后修改仍是 12-18 的 `b83b58e1d`，`grep engineering_case` 在该 JSON 零命中（inventory `mcpTools=38`，源码现为 39）。(2) `src/shared/api/requests.ts` 由 commit `083936c09`（2026-12-20 16:28:58 +0800）新增 `import … from '@/shared/websocketCredential'`，但 `scripts/asr-proxy-only-ssrf-check.test.mjs` 的 `SHIPPING_FILES` 未列 `src/shared/websocketCredential.ts`（grep 零命中），夹具无法解析该 alias。develop 已从 `b71bef384` 前进到 `088329ec`，新增提交只动 `goals/` 与 `tasks/`、未动上述源码，故两个红在 `088329ec` 上同样成立；复验 pin `b71bef384` 是 AC2 原文允许的树。结论：AC2 的 exit 0 在当前 develop 上不可满足，需另立修复任务，本任务不越界修改。

AC3（已满足）：`SendMessage` → `screenshots.md 真实使用场景 [df7b92]`（busy），msg_id `11cfa7ac-b2fe-4c2b-ba6f-15b2f18c231e`，发送时间 `2026-12-21T08:37–08:38Z`；内容含失败命令、`EXIT=1`/`typecheck exit=2 elapsed_ms=39135` 读数、TS7006 行号 `208,42` 与一行修复建议。本任务对 WIP 文件零编辑。

AC4（待外部）：WIP 所有者尚未提交/丢弃；且即使修好 TS7006，共享检出仍会被上述两个 develop 红挡住，故 AC4 在当前树不能转绿。

AC5（已满足）：在 worktree 上 `git diff develop -- scripts/docs/capture-plan.mjs scripts/docs/capture-screenshots.mjs scripts/docs/manifest.mjs` 为空；`git diff develop -- scripts/tsconfig.json` 为空且 `include` 仍为 `["**/*.mjs"]`；`package.json` 的 `typecheck` 仍含 `tsc --noEmit -p scripts/tsconfig.json`；本任务提交只含 `tasks/<id>.md`。

### 本轮复验 2（2026-12-21T15:46Z–2026-12-22T00:06Z，worktree `gap-ac540-final-acceptance-docs-wip-typecheck`，HEAD 先 `a68e3c073`（合并 develop `ff6afc43e`）、merge develop 后 `69c9d80f1`（合并 develop `6dc670dd3`））

AC1 复核（仍成立）：共享检出 HEAD `ff6afc43e`（branch `author`，`git status --porcelain scripts/docs` 为空）；`scripts/docs/capture-screenshots.mjs:273` 已是 `options.only.filter((/** @type {string} */ slug) => …)`——WIP 的修复（`8887ab093`/`75608dfee`）已落地，TS7006 不再可复现；`npx tsc --noEmit -p scripts/tsconfig.json` 在 worktree 上 exit 0（判据第一步 `__ACCEPTANCE_STEP__ typecheck exit=0 elapsed_ms=47751`）。

AC2（未满足，红是新的 develop 继承红 + 宿主机负载，非本任务 delta）：

- Run A（ambient 不设 `SHARED_INSTANCE`，HEAD `a68e3c073`）：`node scripts/shared-instance/final-acceptance.mjs` → `__ACCEPTANCE_STEP__ typecheck exit=0 elapsed_ms=47751`；`__ACCEPTANCE_STEP__ suite exit=1 elapsed_ms=675894`；`EXIT=1`，browser 步未执行（日志 `/tmp/ac540-worktree.log`）。server 相 `# tests 717 / # pass 717 / # fail 0`；scripts 相 `ℹ tests 944 / ℹ pass 940 / ℹ fail 4`。4 条 fail 全在 `scripts/voice-capture-process-check.false-forms.test.mjs`（`AC5 assembly-not-wired`、`AC5 startup-line-missing`、`AC-148 real-db attribution`、`AC-148 negative control`），子进程 stderr 逐字含 `Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING …`，栈 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`。根因：flip `f1b3e67b4` 把未设 `SHARED_INSTANCE` 解析成 multi-user；`scripts/voice-capture-process-check.mjs:497-512` 的 `childEnv` 与 `scripts/voice-capture-process-check.false-forms.test.mjs:355-376` 的 `baseEnv()` 全量透传 `process.env`、未清除也未写死 `SHARED_INSTANCE`，而 `package.json` 的 `test:scripts` 没有 `SHARED_INSTANCE=0`（flip 的 AC5 只钉了 `scripts/test.sh`、`scripts/server-suite.sh`）。A/B：`SHARED_INSTANCE=0 node --test scripts/voice-capture-process-check.false-forms.test.mjs` ⇒ `ℹ tests 5 / pass 5 / fail 0`，exit 0（日志 `/tmp/vc-with0.log`）。**已另立修复任务** `gap-ac540-scripts-lane-shared-instance-boot-death`（todo；Touches：两份 voice-capture 进程工装）。
- Run B（`SHARED_INSTANCE=0`，HEAD `69c9d80f1`，验证 Run A 的确定性红是否仅为该键）：`__ACCEPTANCE_STEP__ typecheck exit=0 elapsed_ms=38639`；`__ACCEPTANCE_STEP__ suite exit=1 elapsed_ms=460384`；`EXIT=1`，browser 步未执行（日志 `/tmp/ac540-with0-full.log`）。server 相 `# tests 719 / # pass 719 / # fail 0`；scripts 相 `ℹ tests 944 / ℹ pass 940 / ℹ fail 4`，但换成另外 4 条：`scripts/asr-proxy-only-ssrf-check.test.mjs` 的 `AC10: the criterion re-takes the seven contract readings and prints their codes`（`FAIL PROBE_TOO_SLOW: elapsed-ms=53330 is past the 15000 ms budget`），与 `scripts/undici-blocked-ports-preload.test.mjs` 的 3 条（`only 0 of the 18 ports were free to verify (<12 required); pre-occupied before this test: 1719:EADDRINUSE, … 10080:EADDRINUSE`）。归因：宿主机负载（`uptime` load average 28.87/38.50/36.71，90 users；同机并行 vitest/suite 进程十余个），非确定性代码红——复跑后那 18 个端口 `ss -ltnp` 全空。Run A 的 voice-capture 红在 Run B 消失，机制归因成立。

AC3（仍成立）：WIP 所有者已落地修复（见 AC1 复核），本任务对 WIP 文件零编辑；`git show --name-only` 本任务提交只含 `tasks/<id>.md`。

AC4（未满足，待外部）：WIP 的落地半边已满足（共享检出 `author` = develop `ff6afc43e`，`git status --porcelain scripts/docs` 为空，`capture-screenshots.mjs:273` 带 `/** @type {string} */` 注解）；但判据绿半边仍红——共享检出与 worktree 同一提交树，Run A/B 的两个 suite 红（确定性 voice-capture 引导死 + 宿主机负载 flake）同样成立，`node scripts/shared-instance/final-acceptance.mjs` 未 exit 0。

AC5（仍成立）：本任务未编辑 WIP 文件、未把 `scripts/` 排除出 typecheck、未放宽 `scripts/tsconfig.json`；本轮新增的内容只有 `tasks/<id>.md` 与另立的任务文件。

## ADR-007 dark axis

该轴仍暗,理由:本任务只做验证、归因与跨会话通知，落地提交仅含任务文件，不改 server/src/shared 的模块边界或导入图，没有可读的 L_D/L_G 增删读数。

## Needs-Human

AC2/AC4 仍不可满足，当前有两个确定性/环境性阻塞，均不在本任务只读 Touches 内：

1. **scripts 相自起服务器引导死（确定性，已另立任务）**：flip `f1b3e67b4` 后，`scripts/voice-capture-process-check.mjs` 的 `childEnv` 与 `scripts/voice-capture-process-check.false-forms.test.mjs` 的 `baseEnv()` 透传 ambient `SHARED_INSTANCE`，子服务器按 multi-user 默认缺 secret 退出（`SHARED_INSTANCE_SESSION_SECRET_MISSING`），4 条用例死在引导（Run A）。修复归属：`gap-ac540-scripts-lane-shared-instance-boot-death`（todo，Touches 两份 voice-capture 进程工装）。`SHARED_INSTANCE=0` 前缀下该文件 5/5 绿（A/B 已记录）。
2. **宿主机负载 flake（环境性）**：同机 90 users、load average 28–38，Run B 的 4 条红是 `AC10` 的 15s probe 预算读到 53s、以及 `undici-blocked-ports-preload.test.mjs` 的 18 个固定端口被并行进程占满（`<12 required`）；这些端口在复跑后全空。需要一个安静宿主或重跑再判。

WIP 半边已满足：共享检出 `scripts/docs` 干净、`capture-screenshots.mjs:273` 带 JSDoc 注解。待上述两项清掉后，在 dispatch-time develop HEAD 的干净 worktree 复跑完整判据，记录三步读数后再勾 AC2/AC4。

## Blocker

**2026-12-21T08:51:12.423Z — worker 未落地（exited-not-landed）**

- 未落地原因：AC 未全勾（checked 3/5，剩余未勾 2）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：3724cc6e-1d77-41ab-9e9a-c4ed63f39ac4

## Recheck (2026-12-21)

阻塞前提已过期，逐项复核：

- 两处 develop 红已由兄弟任务 `gap-shared-instance-ac540-develop-reds`（done）修复：`docs/security/shared-instance-entry-inventory.json` 现有 118 条；`scripts/asr-proxy-only-ssrf-check.test.mjs` 的 `SHIPPING_FILES` 已包含 `src/shared/websocketCredential.ts`。
- 本任务归因的 docs WIP 已落地并修好：`8887ab093`（发布截图）与 `75608dfee`（修复合并后的 capture pipeline）。当前 `git status --porcelain scripts/docs` 为空，`npx tsc --noEmit -p scripts/tsconfig.json` exit 0，`npm run lint` exit 0（`ed7802996`）。
- 因此 AC2/AC4 可在干净树重跑：由 driver 在 worktree 跑完整 `node scripts/shared-instance/final-acceptance.mjs`（typecheck → 全量 suite → 三浏览器 E2E），记录 suite tests/pass/fail、E2E passed 与墙钟后再勾选。不得用本段读数代替完整判据。

Recheck 2026-12-21: AC2 的 b71bef384 / dd3300092 是当时的 pin；本轮应在 dispatch-time develop HEAD 的干净 worktree 复跑完整 final-acceptance.mjs。

Recheck 2026-12-22: 复跑已完成（见「本轮复验 2」）。三处旧红（inventory / ASR shipping closure / docs capture merge）确已消失；但暴露一处新的确定性 scripts 相引导死（已另立 `gap-ac540-scripts-lane-shared-instance-boot-death`）与宿主机负载 flake，判据仍未 exit 0，AC2/AC4 不勾。

## Needs-Human

**执行 2026-12-21T16:14:52.348Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：AC 未全勾（checked 3/5，剩余未勾 2）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：04553a75-50cc-49d2-9a8e-42677c2cea5d
