---
id: gap-ac546-criterion-run-budget-under-gate-deadline
title: AC-546 真实浏览器验收在 goal 闸内结构性不可判定：记录未声明 timeoutMs（闸落 60s 默认，实测墙钟 96s ⇒ round
  5/6/8 全 timeout），且 latest.json/八张截图被每跑共用使红绿不可归因；为记录声明 deadline 并把证据按运行隔离
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-546
---
## Proposal

<!-- dedup-ref --> **机制去重与粒度（本轮立案实测，2026-12-19T07:31Z，checkout `/data/home/yale/work/claudecodeui`，`git rev-parse HEAD` = `cbbc4aac2f674ed66ee9b73c06f20632730c90b0`，`date -u` = `Sat Dec 19 07:34Z`）**：`task_list` 全量 JSON 里认领 `goal_ac: AC-546` 的只有 `gap-transcript-browsing-acceptance` 一份，`status: done`；`todo`/`ready`/`needs-human` 认领者为零。按「done 不是重复、是更早修法没兜住的证据」立案。合并候选用仪器判定而非手搓：`task-granularity-advice.js --touches goals/AC-546-…md --touches e2e/transcript-browsing-acceptance.spec.ts --touches docs/evidence/transcript-browsing-acceptance/README.md --touches docs/evidence/transcript-browsing-acceptance/latest.json --json` ⇒ `peers: []`、`mentions: []`；`e2e/transcript-browsing-acceptance.spec.ts` 已落地 1 次（medianFileChangedLines=379，本 spec 首版 1379 行）⇒ **kept separate**，无合并对象。`gap-ac173-criterion-run-ceiling-load-headroom` 等 gap-ac\* 家族治的是各自 AC 的预算（AC-101/109/120/153/173/174），不认领 AC-546，不构成同机制重复。

### 判据物（逐字取自 `goals/AC-546-真实浏览器覆盖翻页-失败-重载与-scrub-集成.md`）

- `criterion:` `npx playwright test e2e/transcript-browsing-acceptance.spec.ts`
- `expect:`「专用真实 Chromium 验收覆盖：顶部边缘翻页、延迟 loading、持续 5xx、Retry、reload/reactivation、stream/layout、jump、输入接管，以及复用 AC-218/219 的 scrub pointer pause/resume/latest-wins 回归；记录 source build fingerprint、请求、应用 scroll writes、owner/generation、semantic anchor 和可见 status。」
- `goal:` `GOAL-069`，`status:` `active`，**记录没有 `timeoutMs`**（`quay goal show AC-546` / `goal_get` 均无此字段）。

### 本轮直接测量（不是台账尾巴）

同一条逐字命令、同一个 evaluation root（`/data/home/yale/work/claudecodeui`）直跑：

```
ACCEPTANCE_RUN_LABEL=diagnose npx playwright test e2e/transcript-browsing-acceptance.spec.ts
[e2e] server=29911 client=27385
[e2e] boot: both webServers answered at 4004ms (config-eval-ms=302)
  ✓ 1 …:755:3  top edge paging …                                   (1.1m)
  ✓ 2 …:1030:3 persistent failure: the cursor latches, passive top-edge scroll cannot retry it, and the explicit Retry is one bounded chain (6.2s)
  ✓ 3 …:1136:3 reload and workspace-tab reactivation keep a real reading position (9.4s)
  ✓ 4 …:1271:3 outline jump and rapid re-targeting: the latest target wins and window reads stay serialised (7.9s)
  4 passed (1.6m)      EXIT=0
```

`docs/evidence/transcript-browsing-acceptance/diagnose.json`：`fingerprint.gitSha=cbbc4aac…`、`clientRootKey=v1:393d691f3fbbe95d`、`servedEqualsCheckout=true`、`scenarios=[outlineJump, persistentFailure, reloadAndReactivation, topEdge]`。**产品机制是绿的；墙钟 96s。**

### 机制：记录 deadline 落在 60s 默认，判据结构性写不出 pass

- 闸的 deadline 由 `resolveAcceptanceTimeout(recordTimeoutMs)` 解析（`vendor/quay-native` 的 `gate-run-options` 段，源码 `packages/quay/src/domain/gate-run-options.ts`）：记录 `timeoutMs` 优先，否则 `QUAY_ACCEPTANCE_TIMEOUT_MS`，否则 `DEFAULT_ACCEPTANCE_TIMEOUT_MS = 60000`。AC-546 记录无 `timeoutMs` ⇒ **60000ms**。
- 实测墙钟 96s（1.6m），boot 到 4.0s，config 求值 302ms ⇒ 判据在任何断言写出结论前就被闸在 60s 砍掉。`.quay/goal-round.jsonl` rounds 5、6、8 逐字：`{"id":"AC-546",…,"verdict":"not-evaluated","reason":"not-evaluated (timeout): acceptance timed out after 60000ms (killed) …"}`。
- goal driver 的 spawn 界是 `goalDriverChildTimeoutMs(recordTimeoutMs,"gate") = timeoutMs + GOAL_DRIVER_SPAWN_GRACE_MS(15000)`（`scripts/dist/goal-driver.js`），所以**声明记录 deadline 正是让闸可跑完的开关**；不声明时 60s 内连结论都写不出。
- spec 自己在 `playwright.config.ts` 的 `SPEC_BUDGET_MS` 已声明 `'transcript-browsing-acceptance.spec.ts': 240_000`，即 spec 内部看门狗允许 240s —— 与闸的 60s 不是同一条线，这条不一致就是本轮的空缺。

### 证据不可归因：latest.json 与八张截图是每跑共用的可变路径

- round 7（`2026-12-19T07:25:10.771Z`）记录 `fail (exit 1)`，但其 `latest.json` 的 `startedAt` 是 `07:25:08.936Z`、内容 `"scenarios": {}` —— 一次在模块加载 0.6s 后就写空账本退出的早段（config/seed）崩溃，不是产品用例的断言红；这次空账本**覆盖了上一份 4 场景的绿账本**（git diff 里 `latest.json` 由 run-2 的完整 311 行缩成 7 行）。
- 每次调用都写同一个 `docs/evidence/transcript-browsing-acceptance/latest.json` 加八张固定名截图（`top-edge-*.png` 等）；`ls` 的 mtime 显示 15:25 与 15:28 两跑交错写同一组文件。红/绿读数因此无法归因到“哪一次判据运行”。

### 前面那个 done 为什么没兜住

`gap-transcript-browsing-acceptance`（done）在任务 worktree 里手工跑出两次 `4 passed (1.6m)` 并把 spec 与证据落地，但它 (a) 从未给 AC-546 记录声明 `timeoutMs`，判据在闸里从落地那一刻起就只能 timeout；(b) 没有让账本/截图按运行隔离，一次早段崩溃即可覆盖绿账本。它证明的是“手工直跑绿”，不是“判据在闸内可判定”，所以判据依旧为假。

## Plan

1. **量预算**：在任务 worktree 连续两次直跑同一条判据命令，记 `/usr/bin/time -v` 墙钟与 `4 passed (…)`；取两次最大墙钟，声明值取 ≥2×（本轮 96s ⇒ 建议 `240000`），并保证 spec 自检/看门狗（240_000）不被撞。
2. **声明 deadline（只动记录字段）**：用 goal ABI 写 AC-546 的 `timeoutMs`（`quay goal write AC-546 --origin <原 origin 逐字> --timeout-ms 240000`，或 `goal_write` MCP），`criterion`/`expect`/`status`/`goal`/`origin` 逐字不动；改完 `quay goal show AC-546` 复核并贴读数。
3. **证据按运行隔离**：给 spec 的账本写入加“每跑一个文件 + 只有完整跑才原子提升 latest.json”的规则 —— 跑标签来自调用（`ACCEPTANCE_RUN_LABEL` 或含时间戳/pid 的默认值）；八张截图同样按标签命名；早段崩溃（beforeAll/seed 抛错）只能留下 `<label>.failed.json`（带 stage），**不得**覆盖已完成的 `latest.json`；用 `renameSync` 写临时文件后原子替换，避免半写。把提升逻辑抽成可单测的纯函数（放 `e2e/support/` 下并在 spec 内自检），或给出等价的控制读数。
4. **闸自证**：worktree 内 `quay goal gate AC-546 --root <worktree> --json`，要求 exit 0、`verdict=="pass"`、`timeoutMs==240000`、`event.payload.treeSha==git -C <worktree> rev-parse HEAD^{tree}`、`reason` 以 `acceptance passed (exit 0)` 开头。
5. **判别性负读数**：贴 `.quay/goal-round.jsonl` rounds 5/6/8 的 `60000ms timeout` 原文；用 shipped `resolveAcceptanceTimeout` 直读 `undefined → {timeoutMs:60000,source:"default"}` 与 `240000 → {source:"record"}` 对照，并指出实测 96s 已 > 60000。
6. **不变量**：判据命令逐字不动、四用例断言逐字不动、不加 `skip/only/retries`、不放宽任何等待；`npm run typecheck` exit 0；anti-drift 通过。

## AC

- [ ] `quay goal show AC-546` 的 `timeoutMs` 是正整数且 ≥ 2×AC2 实测最大墙钟（本轮 96s ⇒ 建议 `240000`）；`criterion` 逐字仍为 `npx playwright test e2e/transcript-browsing-acceptance.spec.ts`，`expect`/`status`/`goal` 与 `git show $(git merge-base develop HEAD):goals/AC-546-真实浏览器覆盖翻页-失败-重载与-scrub-集成.md` 逐字一致；`git diff $(git merge-base develop HEAD) -- goals/AC-546-…md` 的新增/删除行只含 `timeoutMs` 一行（允许 YAML 归一化空白）。贴 `quay goal show` 原文与 diff。
- [ ] 判据直跑稳定绿：worktree 内连续两次 `npx playwright test e2e/transcript-browsing-acceptance.spec.ts` 均 `EXIT=0`、`4 passed`，贴每次 `/usr/bin/time -v` 墙钟与该跑 `docs/evidence/transcript-browsing-acceptance/` 下账本的 `fingerprint.servedEqualsCheckout=true`、`scenarios` 四个 key 齐全；两次最大墙钟 ≤ 声明 `timeoutMs` 的 75%。
- [ ] 证据不可被早段崩溃覆盖：一次完整跑（run A）后记 `sha256sum docs/evidence/transcript-browsing-acceptance/latest.json`；随后制造一次 beforeAll/seed 阶段的早段失败（或直接调用抽出的提升函数喂入一个不完整账本），要求 `latest.json` 的 sha 仍等于 A 的 sha（或 A 的 4 场景账本原样保留），且失败跑只留下自己的 `<label>.failed.json`（含 stage 字段）。贴命令、sha 与两次账本键。
- [ ] 闸自证：`quay goal gate AC-546 --root <worktree> --json`（去 banner 行）exit 0；`verdict=="pass"`、`timeoutMs` == 声明值、`event.payload.treeSha` == `<worktree> git rev-parse HEAD^{tree}`、`reason` 以 `acceptance passed (exit 0)` 开头；同时贴该 gate event 的 `id`/`timestamp`。
- [ ] 判别性负读数：贴 `.quay/goal-round.jsonl` rounds 5/6/8 的 `not-evaluated (timeout): acceptance timed out after 60000ms (killed)` 原文各一条；用 shipped `resolveAcceptanceTimeout` 直读 `undefined → {timeoutMs:60000,source:"default"}` 与 `240000 → {timeoutMs:240000,source:"record"}`；并给出本轮实测墙钟 > 60000 的读数。
- [ ] 判据语义未削弱：`git diff $(git merge-base develop HEAD) -- e2e/transcript-browsing-acceptance.spec.ts | grep -E '^-[^[:space:]]*.*expect\('` 为空（删除的 `expect(` 行数为 0）；新增行匹配 `test\.skip|test\.only|retries` 的条数为 0；`npm run typecheck` exit 0；anti-drift-touches-check 贴 `ANTI-DRIFT OK`。

## DoD

- 真实证据来自判据本身：两次直跑表（命令 / rc / `N passed` / `/usr/bin/time` 墙钟 / 该跑 clientRootKey / boot 与 config-eval 读数）、AC-546 记录的 diff 与 `timeoutMs` 读数、`quay goal gate --root <worktree>` 的 pass JSON 原文、rounds 5/6/8 的 timeout 原文，全部写进任务 Evidence。
- 账本与截图按运行隔离后提交：`docs/evidence/transcript-browsing-acceptance/` 里每跑一份 `<label>.json`，`latest.json` 只由完整跑原子提升；README 说明闸 deadline（记录 `timeoutMs`）与新旧记录口径、以及早段失败不再覆盖绿账本。
- 不改变判据命令、`expect`、四用例断言、等待时长与用例顺序；不加 `skip/only/retries`，不靠 HMR/现成 bundle 顶替 fresh source build。
- `npm run typecheck` exit 0；worktree `git status --short` 在记录完成时为空（除已提交项）。

## Touches

- goals/AC-546-真实浏览器覆盖翻页-失败-重载与-scrub-集成.md
- e2e/transcript-browsing-acceptance.spec.ts
- e2e/support/transcriptEvidencePromotion.ts (仅当抽出账本提升纯函数时的新文件)
- docs/evidence/transcript-browsing-acceptance/README.md
- docs/evidence/transcript-browsing-acceptance/latest.json
- docs/evidence/transcript-browsing-acceptance/run-*.json
- docs/evidence/transcript-browsing-acceptance/run-*.png
- tasks/gap-ac546-criterion-run-budget-under-gate-deadline.md
