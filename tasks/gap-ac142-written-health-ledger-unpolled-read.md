---
id: gap-ac142-written-health-ledger-unpolled-read
title: AC-142 written 腿在共享 health 账本还空时读最后一格：providers 未到也可见的 provider select 让
  openVoiceSettings 提前返回，判据在 :1144 红；改成有界轮询带 proxy-only 行的 payload
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-142
---
## Proposal

<!-- dedup-ref --> 机制去重读数（本轮立案实测）：`grep -rl "goal_ac: AC-142" tasks/*.md` ⇒ 7 条，逐条 `status` 全为 `done`（`gap-voice-dashscope-written-browser-e2e`、`gap-voice-dashscope-criterion-boot-dep-reopt-race`、`gap-ac142-refusal-leg-copy-repoint`、`gap-ac142-recording-evidence-load-flake`、`gap-ac142-named-refusal-not-retried`、`gap-ac142-criterion-three-client-cold-loads`、`gap-ac142-enable-voice-switch-exact-locator`），**没有** todo/ready/needs-human 的认领者 ⇒ 按本轮规则，done 的认领不是重复，而是「更早的修复没守住」的证据。同文件在途面：`node /home/yale/.claude/plugins/cache/quay/quay/0.36.0/scripts/dist/task-granularity-advice.js --root /data/home/yale/work/claudecodeui --touches e2e/voice-dashscope-written.spec.ts --json` ⇒ `peers: []`、`mentions: []`；`perFile` 显示该文件已落地 6 次、中位改动 159.5 行 —— 返工热点。本条认领的是它们都没覆盖的那一格：**written 腿读共享 health 账本的时机**。

**本轮的直接测量（不是台账尾巴）**

判据逐字取自 AC-142：`npx playwright test e2e/voice-dashscope-written.spec.ts -g "AC-142"`。

同一 checkout（`/data/home/yale/work/claudecodeui`，工作树只有一处与本条无关的未跟踪文件）、`git rev-parse HEAD` = `67447b6ef88dd01db7fa7689705a0e46952b1763` 上直跑判据 **4 次**，4/4 同一条红：

```
1 failed / 1 did not run
e2e/voice-dashscope-written.spec.ts:1126:1 › AC-142 written: a proxied provider is selected in settings and the written instruction lands verbatim
Error: the health payload lists no provider declaring transport: proxy-only
  at e2e/voice-dashscope-written.spec.ts:1144:5
```

written 腿 543ms 即失败；refusal 腿因 `test.describe.configure({ mode: 'serial' })` 与 written 红而 `did not run`。

失败 trace（`…/test-results/voice-dashscope-written-AC-b7cde--instruction-lands-verbatim/trace.zip`，其中的 `resources/*.json`）：页面只完成了一条 `/api/voice/health` 200（+508ms），响应体是真实 registry 的 6 行，`dashscope-omni` 与 `dashscope-omni-relay` 都带 `capabilities.transport = "proxy-only"`，`credentialFields` 也齐全 ⇒ **产品侧的能力声明没有丢，server 的 payload 是对的**。

诊断插桩（跑完已 `git checkout -- e2e/voice-dashscope-written.spec.ts` 逐字节还原）：在 `:1139` 的读之前打印 `[diag-142] health-ledger=0 rows=[]` ⇒ 测试读到的是**空的** `documentHealth`，不是「账本里有 payload 但没有 proxy-only 行」。

**机制**

`documentHealth` 只由 `page.on('response')` 里的异步 `response.json().then(...)` 填充（`e2e/voice-dashscope-written.spec.ts:612-620`）。written 腿的 `openVoiceSettings`（`:743-746`）只等到 `select[name="providerId"]` 可见就返回，随后在 `:1139` 无等待地读 `leg.health[leg.health.length - 1]`。而 select 在 providers 还没到达时**也会渲染**：`VoiceSettingsTab` 的 `options = providers.length > 0 ? providers : (selectedId ? [{ id: selectedId, label: selectedId, … }] : [])`（`src/modules/settings/tabs/VoiceSettingsTab.tsx:178-183`），存储的 `providerId` 为空时就是零选项的可见 select。于是「select 可见」不蕴含「本文件的 response 监听器已经 push 了 health 200」：React 用自己那次 fetch 先渲染，测试对同一响应的第二次 `json()` 读晚一拍 ⇒ 读点看到空账本。这不是负载偶发：三文档收敛成单文档后（见下），written 腿之前那次导航与整图加载被删掉，settings mount 的这次 health 成了该文档的第一次读取，空账本成了常态（本轮 4/4）。

**为什么上一次修复没守住**

- `gap-ac142-criterion-three-client-cold-loads`（done，`goal_ac: AC-142`，commit `f0cdab3c1`「fix(e2e): run the AC-142 legs on one document instead of three (AC-142)」）把判据从三次客户端冷加载收敛到一次，以在 55s 跑表看门狗内稳定跑绿。它当时按「载重读数一条不动」保留了两条腿的断言，但它的 AC 量的是墙钟与冷加载次数，没有量「select 可见」与「health 账本被 push」之间的顺序；它删掉的第二次文档加载，恰好是原来给 health 落账的那段延迟。
- 更早的 `gap-ac142-enable-voice-switch-exact-locator`（改的是 `Enable voice` 定位二义）、`gap-ac142-recording-evidence-load-flake`（改的是录音证据窗口）、`gap-ac142-named-refusal-not-retried`（改的是拒绝腿重传计数）都不在这条读点上。⇒ 本条是它们让出的那一格。

**修法（夹具侧；产品代码与断言一行不动）**

把 `:1139-1140` 的「读最后一格」改成**有界轮询共享账本**：在 `leg.health` 里等到某个 payload 的 `providers` 出现 `capabilities.transport === 'proxy-only'` 的行（15s，与同文件 `healthRow` 同一 `expect.poll` 形状），再返回该行以及它所在的 payload；`selectProvider` / `declaredFields` / 后续断言全部照旧。⛔ 不得新增 product 分支，不得删改或放宽两条腿的断言，不得加 `retries` / `test.skip` / `test.fixme`，不得用固定 `waitForTimeout` 压过竞态，不得改变 `-g "AC-142"` 的选择面。

## AC

- [x] AC1 判据本体连跑 ≥5 次全部退出码 0：`npx playwright test e2e/voice-dashscope-written.spec.ts -g "AC-142"`，逐次登记 `exit=…`、written 与 refusal 两条腿的通过行、`git rev-parse HEAD`；选择面不变（`grep -n "AC-142" e2e/voice-dashscope-written.spec.ts` 只有 `:1126` 与 `:1240` 两条 `test(` 标题）。
- [x] AC2 判据自带的假形态仍红：临时让前端忽略 proxy-only（把 `src/shared/api/index.ts:510` 的 proxy 分支对 dashscope-omni 失效，例如令 `sharedBackendApplies` 把 `transport === 'direct'` 短路为真），判据必须非 0，且失败读数是「没有带 `x-voice-provider: dashscope-omni` 的 `/api/voice/transcribe` 上传」或「页面真的向 `aliyuncs.com` 发了请求」；留输出后逐字节还原，复跑判据退出 0。
- [x] AC3 新等待是承重的（阴性对照）：只把新轮询退回 `leg.health[leg.health.length - 1]` 的读法，判据必须在 `:1144` 以 `the health payload lists no provider declaring transport: proxy-only` 非 0；恢复后判据退出 0。两条读数与退出码都登记。
- [x] AC4 判据未被放松：`grep -c "^test('AC-142" e2e/voice-dashscope-written.spec.ts` = 2；`git diff` 证明两条腿的断言行（含 `expect(` 与 `-g` 选择面）无改动；`retries` / `test.skip` / `test.fixme` 零新增；`git diff --stat` 只含本 spec 与本任务文件。
- [x] AC5 `npm run lint` 退出 0（`grep -cE "^\S+:[0-9]+:[0-9]+: error"` = 0）；`npx playwright test e2e/voice-dashscope-written.spec.ts --list` 退出 0 且列表里仍有两条 AC-142 用例。

## DoD

- **账本翻正并保持**：driver 下一轮直接重跑 AC-142 的 criterion，尾巴由 2026-12-15 的 fail 翻成 pass；随后各轮不再红在同一条读点。
- **真落地（不是桩、不是固定 sleep、不是更长的等待换绿）**：新等待跑在真实 Chromium + 真实后端 + registry 真正返回的 `/api/voice/health` 响应体上；由 AC1 的多轮绿与 AC2/AC3 的负正对照证明。产品代码零改动。
- **读数原文**：AC1 的 ≥5 行 `exit=…` 与两条腿的通过行；AC2 的非 0 输出 + 还原后退出码；AC3 两种读法的退出码与错误原文；AC4 的 grep/`git diff` 读数；AC5 的 lint 与 `--list` 退出码。
- **前提与未确证项如实登记**：本轮确认「产品 payload 仍然声明 proxy-only」（trace 的 200 响应体逐行可读），但没有把空账本归因成浏览器或 React 的调度保证 —— 只按「测试对同一响应的第二次异步读晚于 React 渲染」这条机制修，不写成框架缺陷。
- **L_D 该轴仍暗，理由**：本任务只改 e2e 判据的读点，不新增领域数据能力，也没有可读出的领域数据轴读数。
- **L_G 该轴仍暗，理由**：读数是退出码与页面文案，不是生成质量轴读数；书面化质量仍按 GOAL-009 的非目标只以实验记录形式存在。

L_D 该轴仍暗,理由:本任务只改 e2e 判据的读点，不新增领域数据能力，也没有可读出的领域数据轴读数。
L_G 该轴仍暗,理由:读数是退出码与页面文案，不是生成质量轴读数；书面化质量仍按 GOAL-009 的非目标只以实验记录形式存在。

## Evidence

实现提交 `cc62d6e20`（worktree 分支 `task/gap-ac142-written-health-ledger-unpolled-read`，基于 `4e71ed4cf`）。

### AC1 — 判据本体（1 次预检 + 连续 5 次，6/6 exit=0）

`git rev-parse HEAD` = `4e71ed4cff9124e475acfbd9ca45a051ac4dc6f3`（工作树含实现提交）。逐次：

- run=1 exit=0；`✓ e2e/voice-dashscope-written.spec.ts:1126:1 › AC-142 written … (4.4s)`；`✓ e2e/voice-dashscope-written.spec.ts:1240:1 › AC-142 refusal … (2.7s)`；`2 passed (18.5s)`
- run=2 exit=0；written (4.7s)；refusal (2.8s)；`2 passed (18.4s)`
- run=3 exit=0；written (4.2s)；refusal (2.7s)；`2 passed (18.2s)`
- run=4 exit=0；written (4.2s)；refusal (2.7s)；`2 passed (18.6s)`
- run=5 exit=0；written (4.2s)；refusal (2.7s)；`2 passed (18.4s)`

预检 1 次 exit=0：`2 passed (20.0s)`（written 4.4s / refusal 2.7s）。

选择面：`grep -n "AC-142" e2e/voice-dashscope-written.spec.ts` ⇒ `1126:test('AC-142 written: …` 与 `1240:test('AC-142 refusal: …`，两条 `test(` 标题，行号未移动。

### AC2 — 假形态仍红（临时让前端忽略 proxy-only）

- 临时变更：`src/shared/api/index.ts:399` 由 `return capabilities.transport === 'direct' && capabilities.locality === 'remote';` 改为 `return capabilities.locality === 'remote';`（proxy-only 的远端 provider 因此走 direct 分支）。变更前备份 sha256 = `c71be110337bcf2341c7d6e39b23e46d0d0d2191e82224b9a8539e45a8af34cd`。
- 判据读数：**exit=1**；日志 `proxy=1 x-voice-provider=undefined aliyuncs=0`；失败 `Error: expect(received).toBe(expected) // Object.is equality` at `> 1212 |   expect(post.headers['x-voice-provider']).toBe(PROXIED_PROVIDER_ID);`；written 腿 4.7s 失败，refusal 腿 `did not run`。⇒ 读数即「没有带 `x-voice-provider: dashscope-omni` 的 `/api/voice/transcribe` 上传」。
- 还原：`cp` 备份回写，sha256 = `c71be110337bcf2341c7d6e39b23e46d0d0d2191e82224b9a8539e45a8af34cd`（与备份逐字节一致）；`git status --porcelain` 仅 ` M e2e/voice-dashscope-written.spec.ts`。
- 还原后复跑：**exit=0**，`2 passed (20.0s)`。

### AC3 — 阴性对照（只退回旧读法）

- 临时把 `:1139` 改回 `const payload = leg.health[leg.health.length - 1];`：判据 **exit=1**，written 腿 572ms 失败，`Error: the health payload lists no provider declaring transport: proxy-only`，位置 `> 1144 |   ).toBeTruthy();`；refusal 腿 `did not run`。
- 恢复轮询后复跑：**exit=0**，`2 passed (18.0s)`。

### AC4 — 判据未放松

- `grep -c "^test('AC-142" e2e/voice-dashscope-written.spec.ts` = **2**。
- `git diff -U0` 的删除行只有 `-  const payload = leg.health[leg.health.length - 1];`；两条腿的 `expect(` 行与 `-g "AC-142"` 选择面零改动（diff 只在 `:1139` 换读点 + 文件末尾新增 helper）。
- 新增行中 `retries` / `test.skip` / `test.fixme` 命中数 = **0**。
- 实现提交的 `git diff --stat`：`e2e/voice-dashscope-written.spec.ts | 31 ++++++++++++++++++++++++++++++-` / `1 file changed, 30 insertions(+), 1 deletion(-)`；本任务文件由 `task_write` 单独提交（同一任务，Touches 已声明）。

### AC5

- `npm run lint` **exit=0**；`grep -cE "^\S+:[0-9]+:[0-9]+: error"` = **0**（日志里只有既有 importx warning）。
- `npx playwright test e2e/voice-dashscope-written.spec.ts --list` **exit=0**；列表含两条 AC-142 用例（`voice-dashscope-written.spec.ts:1126:1`、`:1240:1`），`Total: 3 tests in 1 file`。

## Touches

- e2e/voice-dashscope-written.spec.ts
- tasks/gap-ac142-written-health-ledger-unpolled-read.md

## Blocker

**2026-12-15T14:49:54.150Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge: working tree not clean in /data/home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:   ?? src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts
- run_id：wk-prod-anchor
- session_id：c1ee544d-8e7d-442e-8101-1923f50531b4
