---
id: gap-ac332-typecheck-red-sensevoice-core-falcon-import
title: AC-332 CMD4 typecheck 在 develop 红：shared/asr/list/sensevoice-core 静态
  import 未声明且未安装的 @falcon/sensevoice/node-production；CMD2/CMD3 本轮实测绿
status: needs-human
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-332
---
## Proposal

（去重与粒度）<!-- dedup-ref --> 仓内 `grep -l '^goal_ac: AC-332' tasks/*.md` 只命中 `gap-ac332-gate-and-ac323-second-segment-reverify`（status: done）——它是 2026-10-11 在树 `945ff390` 上的**复验**任务（当时 CMD2 3.5s / CMD3 26.6s / CMD4 17.5s 全绿，段串行 47.6s），不是修复；本轮的破坏来自它之后 2026-11-26 落地的 `124914255`。`done` 认领不是重复，而是「早先的复验窗口没覆盖后续落地」。`grep -rln 'sensevoice-core' tasks/*.md` 另命中 `gap-e2e-playwright-browser-build-drift`（status: ready），但它只是在 Proposal 里把本目录列为「两树之间只变了 …」的附带提及，机制是 Playwright/浏览器构建漂移（AC-108），与本条 TS2307 不同。`task-granularity-advice --touches shared/asr/list/sensevoice-core/index.ts --touches src/shared/asr/tests/sensevoiceCoreAdapter.test.ts` 返回 `peers: []`、`mentions: []`。**粒度决定：separate**；且本任务刻意不碰 `package.json` / `package-lock.json` / `playwright.config.ts`，以避开该 ready 任务的 Touches。

### 本轮直接测量（2026-11-27，主检出 develop `41abaf438`，判据原文逐命令前置 `VOICE_REALTIME_MODE=continuous`）

| 段 | 命令 | 结果 |
|---|---|---|
| CMD2 | `VOICE_REALTIME_MODE=continuous npx vitest run src/modules/chat/tests/composerCompactTier.test.tsx src/modules/chat/voice-realtime` | **exit 0**，`Test Files 22 passed (22)`、`Tests 219 passed (219)`、Duration 3.25s |
| CMD3 | `VOICE_REALTIME_MODE=continuous npx playwright test e2e/mobile-workspace-composer-layout.spec.ts -g " idle "` | **exit 0**，`6 passed (25.6s)`；@1280 idle 读数 `h-overflow=0 sameRow=true stacked=false` |
| CMD4 | `npm run typecheck` | **exit 2** |

CMD4 原文：

```
shared/asr/list/sensevoice-core/index.ts(24,38): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
shared/asr/list/sensevoice-core/index.ts(25,64): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
```

`npx tsc --noEmit -p server/tsconfig.json` 单跑同一文件、同两条错、exit 2。⇒ 闸的 exit 2 **只落在 CMD4**；CMD2/CMD3 不是本轮的红点，不得把它们当成本任务的修复对象。

### 机制（一条因果链，可逐项复核）

1. `124914255`（2026-11-26 13:00 +0800，`feat(asr): sensevoice-core adapter consuming @falcon/sensevoice (GOAL-065 P5)`）新增 `shared/asr/list/sensevoice-core/{index.ts,p5-smoke.mjs,tsconfig.json}`，在 `index.ts:24-25` 从 `@falcon/sensevoice/node-production` **静态 import** 一个值（`loadProductionEngine`）和两个类型（`ProductionEngine` / `ProductionEngineOptions`）。
2. 该包既未在 `package.json` 声明，也未安装（`node_modules/@falcon` 不存在）。仓内既有可选重引擎用的是 `optionalDependencies`（`onnxruntime-node` / `sherpa-onnx-node` / `webrtcvad`），但 `@falcon/sensevoice`（`0.0.0-p5`）是同级仓 `../falcon/packages/sensevoice` 的未发布包；`file:` 依赖在 worktree 下路径不成立 ⇒ **不能靠改 package.json 修**。
3. 根 `tsconfig.json` 的 `include` 含 `shared`，`server/tsconfig.json` 的 `include` 含 `../shared/**/*.ts` ⇒ 两个编译配置都编到该文件。`npm run typecheck` 是三条 tsc 的 `&&` 链，第一条即断。
4. 该适配器目前**无人引用**（`grep -rn "sensevoice-core" --include=*.ts --include=*.tsx --include=*.js src/ server/ scripts/` 只命中自身目录），是尚未接线的 P5 交付物；红只在编译面，不在运行面。
5. 真实包在本机可读：`/data/home/yale/work/falcon/packages/sensevoice/dist/node/src/production_engine.d.ts` 导出 `ProductionEngineOptions` / `ProductionEngine` / `loadProductionEngine` 等，包的 `./node-production` 导出指向它。修复不需要联网。

### 做法（执行者择一，准绳是「不绕过编译」）

- **A（改动最小）类型声明 + 惰性加载**：新增本地 `shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts`，按真实 `production_engine.d.ts` 声明 `@falcon/sensevoice/node-production` 的三个被用符号；把 `installSenseVoiceCore` 的值导入改成函数内 `await import(...)`（模块求值期不再解析该包），包缺失时以可读错误 reject。
- **B（与 siblings 对齐）port 是类型不是 import**：`sensevoice-local` / `sensevoice-wasm` 都只持有 installable port、从不 import 引擎包。`index.ts` 改为接受注入引擎，`loadProductionEngine` 挪到不进入两个 tsc 程序的 harness（`p5-smoke.mjs` 已是 `.mjs` 且 `checkJs:false`）。

⛔ 两种方案都不许用 `@ts-ignore` / `@ts-expect-error` / `as any` / 把该目录从任一 tsconfig `exclude` 掉换绿（那会让文件不再被编译，等于删掉判据覆盖）；不许删除 `SENSEVOICE_CORE_PROVIDER_ID`、`SENSEVOICE_CORE_CAPABILITIES`、`createSenseVoiceCoreAdapter`、`installSenseVoiceCore` 四个导出；不改 `goals/AC-332-*.md`、四文件白名单、`package.json` / `package-lock.json` / `playwright.config.ts`。

### 边界 / 不做

- 不把适配器接进 `asrRegistry` / 服务端 health / 设置表单——那是 GOAL-065 的接线工作，不在本任务。
- 不改 CMD2 的 vitest 集合或 CMD3 的 `-g " idle "` 选择器，不改任何 spec 或产品行为。
- 不因「只是 typecheck 红」就删除该文件或把整个目录移出仓库：它是已落地的 P5 交付物。

## AC

- [x] AC1 判据整链真绿：在合并 develop 后的工作树里，原样执行判据三条命令（逐命令前置 `VOICE_REALTIME_MODE=continuous`，与 `goals/AC-332-*.md` 的 `criterion` 一字不差），**exit 0**；贴 CMD2 的 `Test Files 22 passed` / `Tests 219 passed`（若集合增长如实写新值）、CMD3 的 `6 passed`、CMD4 三条 `tsc --noEmit` 的完成，逐段记墙钟，**整链合计 < 100000ms**（记录 `timeoutMs`）。
- [x] AC2 闸自证：`quay goal gate AC-332 --dry-run --json --root <工作树>` exit 0，stdout JSON `verdict == "pass"`、`cause == null`；原文贴 Evidence。
- [x] AC3 未绕过编译：`npx tsc --noEmit -p tsconfig.json --listFiles | grep -c 'shared/asr/list/sensevoice-core/index.ts'` 与 `npx tsc --noEmit -p server/tsconfig.json --listFiles | grep -c 'shared/asr/list/sensevoice-core/index.ts'` 均为 `1`（文件仍在两个程序内）；`grep -cE '@ts-ignore|@ts-expect-error' shared/asr/list/sensevoice-core/index.ts` 为 0；`git diff --exit-code develop...HEAD -- goals/` 为空；`git diff --exit-code develop...HEAD -- e2e/voice-realtime-live-session-send.spec.ts e2e/voice-realtime-composer-embedded.spec.ts e2e/mobile-workspace-composer-layout.spec.ts src/modules/chat/tests/composerCompactTier.test.tsx` 为空。
- [x] AC4 模块在无 `@falcon` 环境下确实可加载并被覆盖：`ls node_modules/@falcon` 报 ENOENT 的前提下，`npx vitest run src/shared/asr/tests/sensevoiceCoreAdapter.test.ts` exit 0；测试真实 import `@shared/asr/list/sensevoice-core/index` 并断言至少四条：(a) `SENSEVOICE_CORE_CAPABILITIES` 的 `transport==='proxy-only'` 且 `honors` 三项全 false；(b) 非 16kHz/mono/16bit WAV ⇒ `AUDIO_REJECTED`；(c) 注入 int8 假引擎 ⇒ 成功结果带 `providerId==='sensevoice-core'`、tokens 与 `meta.buildId`；(d) 非 int8 引擎 ⇒ `createSenseVoiceCoreAdapter` 抛错。若 `installSenseVoiceCore` 仍留在 `index.ts`，另加一条：包缺失时它 reject 且错误文本可读（贴原文），不得静默成功。
- [x] AC5 隔离性与落地面：`git diff --stat develop...HEAD` 只含 `shared/asr/list/sensevoice-core/index.ts`、按所选方案可能用到的 `shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts` 或 `shared/asr/list/sensevoice-core/p5-smoke.mjs`、`src/shared/asr/tests/sensevoiceCoreAdapter.test.ts`、`tasks/<本任务>.md`；`npm run typecheck` exit 0；`npm run lint` exit 0；结束时 `git status --porcelain` 为空。

## DoD

- **账本翻正（判据自身）**：driver 下一轮直接重跑 AC-332 的 criterion，`.quay/gate-events.jsonl` 里 AC-332 最新 `verdict` 由 `fail` 翻为 `pass`；贴该事件的 timestamp 与 tree。
- **真落地（不是「typecheck 绿了」）**：新测试在 `node_modules/@falcon` **不存在**的树上真实 import 并覆盖适配器（证据：`ls node_modules/@falcon` 的 ENOENT 原文 + 测试通过输出）；不是用 mock 把整个被测模块替换掉。
- **读数原文**：AC1–AC5 的命令、exit code、逐段墙钟与关键 stdout；`quay goal gate` 的 JSON；两条 `tsc --listFiles` 计数。
- **前一次为何没兜住（照实写进证据）**：`gap-ac332-gate-and-ac323-second-segment-reverify`（done，2026-10-11，树 `945ff390`）是复验而非修复；破坏来自其后的 `124914255`（2026-11-26）。本任务不修改判据一字，故翻绿只能来自把 CMD4 修好。
- **失败形态可读**：若执行者认为唯一可行路径是「把该目录移出 typecheck」，**不要**这么做——停下并 park `needs-human`，附两条 tsc 错与拟排除的 readback，交人裁。

## Evidence

### 实现（方案 A：类型声明 + 惰性加载）

- 新增 `shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts`：按真实包 `dist/node/src/production_engine.d.ts` 声明 `@falcon/sensevoice/node-production` 被用到的三个符号（`ProductionEngineOptions` / `ProductionEngine` / `loadProductionEngine`）及其结构依赖。
- `shared/asr/list/sensevoice-core/index.ts`：值导入改为 `installSenseVoiceCore` 内的调用时 `await import(/* @vite-ignore */ FALCON_SENSEVOICE_NODE_PRODUCTION)`；包缺失时 reject 的错误文本：`sensevoice-core requires the optional '@falcon/sensevoice/node-production' engine package, which is not installed in this deployment (...). Install it or wrap an already-loaded engine with createSenseVoiceCoreAdapter().` 四个导出全部保留，无 `@ts-ignore` / `@ts-expect-error` / `as any`。
- 新增 `src/shared/asr/tests/sensevoiceCoreAdapter.test.ts`（5 条用例）。

### AC1 判据整链（2026-11-29，worktree `gap-ac332-typecheck-red-sensevoice-core-falcon-import`，任务分支 `cb9cbb8e2`；逐命令原样、前置 `VOICE_REALTIME_MODE=continuous`）

- CMD2：`VOICE_REALTIME_MODE=continuous npx vitest run src/modules/chat/tests/composerCompactTier.test.tsx src/modules/chat/voice-realtime` → exit 0，3921 ms，`Test Files 22 passed (22)`、`Tests 219 passed (219)`。
- CMD3：`VOICE_REALTIME_MODE=continuous npx playwright test e2e/mobile-workspace-composer-layout.spec.ts -g " idle "` → exit 0，25619 ms，`6 passed (24.3s)`；@1280 idle 读数 `h-overflow=0 sameRow=true stacked=false`。
- CMD4：`npm run typecheck` → exit 0，29388 ms（`tsconfig.json` / `server/tsconfig.json` / `scripts/tsconfig.json` 三条 tsc 链完成）。
- 整链合计 58928 ms < 100000 ms（记录 `timeoutMs` = 100000）。

### AC2 闸自证

`quay goal gate AC-332 --dry-run --json --root /data/home/yale/work/claudecodeui-worktrees/gap-ac332-typecheck-red-sensevoice-core-falcon-import` → exit 0；stdout JSON：`"verdict": "pass"`、`"cause": null`、`"reason": "acceptance passed (exit 0)"`、`"timeoutMs": 100000`，timestamp `2026-11-29T11:05:05.638Z`。

### AC3 未绕过编译

- `npx tsc --noEmit -p tsconfig.json --listFiles | grep -c 'shared/asr/list/sensevoice-core/index.ts'` → `1`
- `npx tsc --noEmit -p server/tsconfig.json --listFiles | grep -c 'shared/asr/list/sensevoice-core/index.ts'` → `1`
- `grep -cE '@ts-ignore|@ts-expect-error' shared/asr/list/sensevoice-core/index.ts` → `0`
- `git diff --exit-code develop...HEAD -- goals/` → 空（exit 0）
- `git diff --exit-code develop...HEAD -- e2e/voice-realtime-live-session-send.spec.ts e2e/voice-realtime-composer-embedded.spec.ts e2e/mobile-workspace-composer-layout.spec.ts src/modules/chat/tests/composerCompactTier.test.tsx` → 空（exit 0）

### AC4 无 `@falcon` 环境确实可加载并被覆盖

- `ls node_modules/@falcon` → `ls: cannot access 'node_modules/@falcon': No such file or directory`（exit 2）。
- `npx vitest run src/shared/asr/tests/sensevoiceCoreAdapter.test.ts` → exit 0，`Test Files 1 passed (1)`、`Tests 5 passed (5)`。
- 覆盖：(a) `transport==='proxy-only'` 且 `honors` 三项全 false；(b) 8 kHz / 立体声 / 8-bit WAV 三条均 `AUDIO_REJECTED`；(c) 注入 int8 假引擎 ⇒ `providerId==='sensevoice-core'`、tokens 与 `meta.buildId`；(d) fp32 引擎 ⇒ `createSenseVoiceCoreAdapter` 抛错；(e) 包缺失时 `installSenseVoiceCore` reject，错误文本可读（见上）。测试真实 import `@shared/asr/list/sensevoice-core/index`，未 mock 被测模块。

### AC5 隔离性与落地面

- `git diff --stat develop...HEAD` 只含 `shared/asr/list/sensevoice-core/index.ts`、`shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts`、`src/shared/asr/tests/sensevoiceCoreAdapter.test.ts`（以及本任务 `tasks/gap-ac332-typecheck-red-sensevoice-core-falcon-import.md`）。
- `npm run typecheck` exit 0；`npm run lint`（`oxlint src/ server/ scripts/ shared/`）exit 0；收尾 `git status --porcelain` 为空。

### DoD 账本与前次遗漏

- 本 dry-run 已读到 `verdict: pass`（未写事件）；driver 下一轮重跑后 AC-332 最新事件应由 `fail` 翻 `pass`。
- 2026-10-11 的 `gap-ac332-gate-and-ac323-second-segment-reverify` 是复验而非修复；破坏来自其后 2026-11-26 落地的 `124914255`。本任务未改判据一字，翻绿全部来自 CMD4 修复。

该轴仍暗,理由:本任务是 typecheck/defect 修复，不新增包或目录结构，架构 L_D/L_G 轴未被本改动影响。

## Touches

- shared/asr/list/sensevoice-core/index.ts
- shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts
- shared/asr/list/sensevoice-core/p5-smoke.mjs
- src/shared/asr/tests/sensevoiceCoreAdapter.test.ts
- tasks/gap-ac332-typecheck-red-sensevoice-core-falcon-import.md

## Blocker

**2026-11-29T11:12:01.094Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts,server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：e7e0e42e-397b-4baa-bd8d-8cd763ea32a1
