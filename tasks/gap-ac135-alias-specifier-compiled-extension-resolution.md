---
id: gap-ac135-alias-specifier-compiled-extension-resolution
title: AC-135 判据回归：纯 node 探针的别名解析不重写显式 .js 扩展，@/shared/utils/index.js
  目录包解析失败，shipped 探针与 falsification 套件同时红
status: needs-human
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

<!-- dedup-ref --> 同机制去重结论：全仓声明 `goal_ac: AC-135` 的 15 个任务全部 `done`（含 `gap-asr-trim-capability-node-alias-unresolved`、`gap-ac135-plain-node-directory-package-resolution`、`gap-ac135-criterion-ledger-red-is-merge-race`），无 `todo`/`ready`/`needs-human` 在飞任务；`task-granularity-advice --touches scripts/asr-trim-capability-check.mjs scripts/asr-trim-capability-check.test.mjs --json` 报 `peers: []`、`mentions: []`。

**现场（本轮直接现测，非台账尾）。** `node scripts/asr-trim-capability-check.mjs` 在仓库根退出 **1**：

```
check probe: FAIL Cannot find package '@/shared' imported from /data/home/yale/work/claudecodeui/src/shared/utils.ts
```

`node --test scripts/asr-trim-capability-check.test.mjs` 同样退出 1，13 个用例全部在 `buildFixture` 红：

```
AssertionError: the switch module's fixture closure has unresolvable imports:
src/shared/utils.ts -> @/shared/utils/index.js
```

**机制。** 探针以纯 `node` 进程加载出货模块，必须自己教会它仓库的解析约定。`scripts/asr-trim-capability-check.mjs:223-260` 的 `registerSourceRootAlias` 对 `@/X` / `@shared/X` 走 `resolveSourceFile(path.join(base, specifier.slice(prefix.length)))`，而 `resolveSourceFile`（:182-187）只追加 `.ts`/`.tsx`/`index.ts`/`index.tsx`——它对**已经带编译扩展的别名说明符**无能为力：`@/shared/utils/index.js` 被尝试成 `index.js.ts`、`index.js.tsx`、`index.js/index.ts`……全部不存在，返回 `null`；别名分支 `break` 后落到 `nextResolve`，Node 按包解析失败，报 `Cannot find package '@/shared'`。同一缺口在测试夹具的 `resolveSpecifier`（`scripts/asr-trim-capability-check.test.mjs:231-246`）里逐字复现：它同样只对**相对**说明符做 `.js`→词干重写（:238-243），别名分支直接 `sourceFileFor` 后返回 `null`。

链路：`src/shared/voice/voiceTrim.ts`（声明模块）→ `@/shared/voice/voiceEndpoint` → … → 开关模块 `src/shared/voice/voiceDebug.ts` → `@/shared/settings/uiPreferences` → … → `src/shared/utils.ts` 桶 → `export * from '@/shared/utils/index.js'`（`src/shared/utils.ts:256`）断在这里。该桶由 `7bc4980a3 refactor(shared): split the shared god package below 50 entities`（2026-12-01）建立。

**为什么早先的修复没有站住。** `e23ead48c`（AC-135 上一轮）把「文件先于目录」与相对 `.js`→`.ts` 词干重写加进了探针，并在文件头写成「三种形态」；但那次只把 `.js` 重写放在**相对**分支。2026-12-01 的 shared god-package 拆分新增了一条**别名 + 编译扩展 + 目录包 index** 的边（`@/shared/utils/index.js`），别名分支既不重写词干也不试目录包，于是同一条解析约定在两处实现、一处被漏掉。判据「默认值仍裁剪」那一半不是根因——探针在加载阶段就死了，六项检查一项都没读到。

**要求的落地。** 让别名解析与相对解析遵守同一条扩展规则，并消除两份实现的漂移风险：
- 探针 `registerSourceRootAlias`：别名映射后先试精确路径，再对 `.js`/`.jsx` 说明符做同词干 `.ts`/`.tsx` 重写，最后才回落到扩展/目录包追加。`@/shared/utils/index.js` 必须解析到 `<root>/src/shared/utils/index.ts`。
- 测试夹具 `resolveSpecifier`：应用同一规则（或把解析器从探针导出、测试直接复用，避免第三份拷贝）。
- 新增一条 falsification case 钉住「别名指向带显式 `.js` 的目录包 `index`」这条边，使下一次 refactor 不能悄悄退回。

修复后 `node scripts/asr-trim-capability-check.mjs` 退出 0 且六项检查（declaration / read-point / single-source / decision / default / discipline）全 `ok`，`node --test scripts/asr-trim-capability-check.test.mjs` 全绿。

## Touches

- scripts/asr-trim-capability-check.mjs
- scripts/asr-trim-capability-check.test.mjs
- tasks/gap-ac135-alias-specifier-compiled-extension-resolution.md

## AC

- [ ] `node scripts/asr-trim-capability-check.mjs` 在仓库根退出 0，stdout 六项 `check <name>: ok` 均存在（declaration、read-point、single-source、decision、default、discipline）
- [ ] `node --test scripts/asr-trim-capability-check.test.mjs` 退出 0，且 `buildFixture` 不再报 `src/shared/utils.ts -> @/shared/utils/index.js` 不可解析
- [ ] 新增 falsification case：夹具中一个文件经 `@/…/index.js` 指向目录包 index，探针必须解析到 `.ts` 源文件；删除该 `.ts` 后必须红在具名检查或 `check probe`，而不是静默通过
- [ ] 探针与测试夹具的别名解析对「别名 + 显式编译扩展 + 目录包 index」给出同一答案（同一条规则，不是两份各改一次）
- [ ] 探针在别名目标不存在时仍回落到 `nextResolve`，错误信息保留说明符与 importer（`Cannot find package '@/shared' imported from …`），负控制不因修复而失去意义
- [ ] `git diff --stat` 只触及 `## Touches` 声明的文件

## DoD

- [ ] 在干净树上直接复跑 `node scripts/asr-trim-capability-check.mjs` 退出 0，并把六行 `ok` 原文粘进任务（不是引用台账）
- [ ] `node --test scripts/asr-trim-capability-check.test.mjs` 全绿，含新增的 `.js` 目录包别名 case；贴出通过/失败计数
- [ ] 反证：临时把 `src/shared/utils.ts` 的 `@/shared/utils/index.js` 改成一个不存在的目标，探针必须红在 `check probe` 并命名该 specifier 与 importer（证明解析器真的在解析这条边，而不是被跳过）
- [ ] 全量 suite 的 scoped 门绿（`bash scripts/test.sh --for-task <id>` 或 driver 口径），typecheck 绿
- [ ] 任务落地后，AC-135 判据在 develop 上独立复跑退出 0（台账尾部翻 pass）

## Needs-Human

**执行 2026-12-04T22:31:15.919Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：unsatisfiableUnannotatedAc=[任务落地后，AC-135 判据在 develop 上独立复跑退出 0（台账尾部翻 pass）]（连续 3 轮被结构上不可派的拦截挡住 ⇒ 作者/人改写；⛔ 不派 fix worker）
