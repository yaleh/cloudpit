---
id: gap-ac135-alias-compiled-extension-single-rule
title: AC-135 判据回归：纯 node 探针/夹具的别名解析不重写显式 .js 扩展，@/shared/utils/index.js
  解析失败，探针与 falsification 套件同时红
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-135
---
## Proposal

**现场（本轮直接现测，非台账尾）。** 在仓库根 `node scripts/asr-trim-capability-check.mjs` 退出 1：

```
check probe: FAIL Cannot find package '@/shared' imported from /data/home/yale/work/claudecodeui/src/shared/utils.ts
```

`node --test scripts/asr-trim-capability-check.test.mjs` 同样退出 1：12 个用例全部在 `buildFixture` 红，报

```
AssertionError: the switch module's fixture closure has unresolvable imports:
src/shared/utils.ts -> @/shared/utils/index.js
```

**机制。** 探针以纯 `node` 进程加载出货模块，必须自己实现仓库的三种解析约定。`scripts/asr-trim-capability-check.mjs:223-260` 的 `registerSourceRootAlias` 对 `@/X` / `@shared/X` 走 `resolveSourceFile(path.join(base, specifier.slice(prefix.length)))`；`resolveSourceFile`（:182-187）只追加 `.ts`/`.tsx`/`index.ts`/`index.tsx`，对**已经带编译扩展的别名说明符**无能为力：`@/shared/utils/index.js` 被尝试成 `index.js.ts`、`index.js.tsx`、`index.js/index.ts`……全部不存在 ⇒ 返回 null；别名分支 `break` 后落到 `nextResolve`，Node 报 `Cannot find package '@/shared'`。同一缺口在测试夹具的 `resolveSpecifier`（`scripts/asr-trim-capability-check.test.mjs:233-246`）里逐字复现：只对**相对**说明符做 `.js`→词干重写（:238-243），别名分支直接 `sourceFileFor` 后返回 null。

链路：声明模块 `src/shared/voice/voiceTrim.ts` → … → 开关模块 `src/shared/voice/voiceDebug.ts` → `src/shared/utils.ts` 桶 → `export * from '@/shared/utils/index.js'`（`src/shared/utils.ts:256`）断在这里。该桶由 `7bc4980a3 refactor(shared): split the shared god package below 50 entities`（2026-12-01）建立。

**为什么早先的修复没有站住（已核对日期）。** `e23ead48c`（2026-11-08，AC-135 上一轮）才把「文件先于目录」与相对 `.js`→`.ts` 词干重写加进探针，但只加在**相对**分支；`@/shared/utils/index.js` 这条边由 **2026-12-01** 的 `7bc4980a3` 引入，晚于那次修复。同一条扩展约定因此在别名/相对两处实现、一处被漏掉，合法的后续重构一走就红。判据的「默认值仍裁剪」那一半不是根因——探针在加载阶段就死了，六项检查一项都没读到。

<!-- dedup-ref --> 同机制去重：全仓声明 `goal_ac: AC-135` 的任务共 15 个，全部为 done(13)/superseded(2)，无 todo/ready/needs-human 在飞。最新一个 `gap-ac135-alias-specifier-compiled-extension-resolution` 已正确定位同一机制，但在 2026-12-13 被机械标 needs-human（最后一条 AC 被判 unsupported-by-evidence 的拦截）后 superseded，没有任何代码落地；故按「earlier fix did not hold」重新立本条。`task-granularity-advice --touches scripts/asr-trim-capability-check.mjs --touches scripts/asr-trim-capability-check.test.mjs --json` 报 `peers: []`、`mentions: []`。

**要求的最小落地（本轮已在临时副本上做可行性实测）。** 仅让别名分支与相对分支遵守同一条扩展规则，`node scripts/asr-trim-capability-check.mjs` 即退出 0，六项 check 全 ok（declaration / read-point / single-source / decision / default / discipline）；`node --test scripts/asr-trim-capability-check.test.mjs` 12/12 通过（临时改动已 `git checkout` 还原，未留在工作树）。
- 探针 `registerSourceRootAlias`：别名映射后，若说明符带 `.js`/`.jsx`，先试同词干 `.ts`/`.tsx`，再回落到精确路径与扩展/目录包追加。`@/shared/utils/index.js` 必须解析到 `<root>/src/shared/utils/index.ts`。
- 测试夹具 `resolveSpecifier`：应用同一规则；优先把这条规则收敛成一份实现（探针导出、测试复用），避免两份漂移。
- 新增一条 falsification case 钉住「别名 + 显式 `.js` + 目录包 `index`」这条边：夹具中该 `.ts` 被删时必须以具名 `check probe` 红，而不是静默通过。

## Touches

- scripts/asr-trim-capability-check.mjs
- scripts/asr-trim-capability-check.test.mjs
- tasks/gap-ac135-alias-compiled-extension-single-rule.md

## AC

- [x] `node scripts/asr-trim-capability-check.mjs` 在仓库根退出 0，stdout 六项 `check <name>: ok` 均存在（declaration、read-point、single-source、decision、default、discipline）
- [x] `node --test scripts/asr-trim-capability-check.test.mjs` 退出 0，`buildFixture` 不再报 `src/shared/utils.ts -> @/shared/utils/index.js`，通过用例数不少于修复前的 12
- [x] 别名分支对「别名 + 显式 `.js`/`.jsx` + 目录包 index」与相对分支给出同一解析答案（`@/shared/utils/index.js` → `src/shared/utils/index.ts`），且测试中有直接断言该答案（或两处 import 同一 helper，只有一份实现）
- [x] 新增 falsification case：删除夹具中该别名目标的 `.ts` 后，探针红在具名检查或 `check probe` 并命名该 specifier 与 importer；不得因修复而静默通过
- [x] 探针在别名目标不存在时仍回落到 `nextResolve`，负控制保留 `Cannot find package '@/shared' imported from …` 形态的错误
- [x] `git diff --stat` 只触及 `## Touches` 声明的文件

## DoD

- [x] 在交付树上直接复跑 `node scripts/asr-trim-capability-check.mjs` 退出 0，并把六行 `ok` 原文粘进任务（不是引用台账）
- [x] `node --test scripts/asr-trim-capability-check.test.mjs` 全绿，贴出 pass/fail 计数，含新增的 `.js` 目录包别名 case
- [x] 反证：临时把 `src/shared/utils.ts` 的 `@/shared/utils/index.js` 改成一个不存在的目标，探针必须红在 `check probe` 并命名该 specifier 与 importer（证明解析器真的在解析这条边），随后还原
- [x] scoped 门绿（`bash scripts/test.sh --for-task gap-ac135-alias-compiled-extension-single-rule` 或 driver 口径），typecheck 绿
- [x] 恢复工作树后 `git status` 只剩声明的 Touches 改动

## 验证记录

**实现（worktree `gap-ac135-alias-compiled-extension-single-rule`，commit `3fb9feecc`）。** 探针导出唯一实现 `resolveSourceSpecifier(root, fromRelative, specifier)`：别名 `@/X` / `@shared/X` 与相对说明符都汇入同一个 `sourceFileFor`；带 `.js`/`.jsx` 的路径先试同词干 `.ts`/`.tsx`，再试精确文件，最后才做无扩展追加与目录包 `index`。`registerSourceRootAlias` 的别名分支与相对分支都调用它；别名解析不到时仍 `return nextResolve(...)`。测试的 `resolveSpecifier` 改为 `return resolveSourceSpecifier(...)`（探针模块的运行体已用 `process.argv[1]` 守卫，import 无副作用），不再有第二份扩展规则。

**DoD-1 探针输出原文（交付树，退出 0）。**

```
scan: 1779 production sources under /data/home/yale/work/claudecodeui-worktrees/gap-ac135-alias-compiled-extension-single-rule across 5 globs
declaration module: src/shared/voice/voiceTrim.ts
check declaration: ok the registration table (shared/asr/asrRegistry.ts) declares 6 row(s), read off the adapter modules
check read-point: ok src/shared/voice/voiceTrim.ts reads the capability at trimDecisionFor
check single-source: ok 1 production file(s) reach trimDecisionFor: src/modules/chat-voice/hooks/useVoiceInput.ts; no file answers 裁不裁 by hand
check decision: ok trimDecisionFor takes the trim path for openai-compatible, sensevoice-local, sensevoice-wasm and declines it for useful
check default: ok a deployment that names no provider resolves to openai-compatible (first registered), which declares destructive and is trimmed; src/shared/voice/voiceDebug.ts's own default is true — the shipped chain still trims
check discipline: ok every declaration outside destructive names its own paired experiment, and every named record exists
```

**DoD-2 falsification 套件（`node --test scripts/asr-trim-capability-check.test.mjs`，退出 0）。** `tests 13 / pass 13 / fail 0 / cancelled 0 / skipped 0`；修复前为 12。新增用例：`an aliased explicit .js on a directory package index resolves like the relative spelling, and deleting its target reds check probe (AC3/AC4)`。该用例先直接断言 `resolveSourceSpecifier(REPO_ROOT, 'src/shared/utils.ts', '@/shared/utils/index.js') === 'src/shared/utils/index.ts'` 且相对拼写 `./utils/index.js` 得到同一答案，再在绿夹具上删除 `src/shared/utils/index.ts`，要求探针红在 `check probe` 并命名 `@/shared` 与 `src/shared/utils.ts`。

**DoD-3 反证（交付树临时改 `src/shared/utils.ts:256`，随后 `git checkout --` 还原）。**

```
check probe: FAIL Cannot find package '@/shared' imported from /data/home/yale/work/claudecodeui-worktrees/gap-ac135-alias-compiled-extension-single-rule/src/shared/utils.ts
```

退出 1，错误形态与 AC5 的负控制一致；还原后该行重新为 `export * from '@/shared/utils/index.js';`。

**DoD-4 门。** `bash scripts/test.sh --for-task gap-ac135-alias-compiled-extension-single-rule` 退出 0（`scripts/*.test.mjs` 不在 `--for-task` 的选择面，输出 `no scoped test files … (thin)`，本条证据由上面的直接 `node --test` 运行承担）；`npm run typecheck`（tsconfig + server + scripts 三份）退出 0；`npx oxlint` 两个脚本无告警。完整测试套件与机械 fan-in 由 worker-driver 执行。

**DoD-5 工作树。** `git status --short` 仅 `M scripts/asr-trim-capability-check.mjs`、`M scripts/asr-trim-capability-check.test.mjs`（临时负控制改动已还原）；`git diff --stat` 仅这两个 Touches 文件。

该轴仍暗,理由:本任务只改 scripts/ 下纯 node 探针与反证夹具，未触及 src/、server/、shared/ 的模块依赖图，archguard 的循环/叶读数不随本次改动变化。