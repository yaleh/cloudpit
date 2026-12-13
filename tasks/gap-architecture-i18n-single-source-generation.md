---
id: gap-architecture-i18n-single-source-generation
title: Architecture i18n 单一源 + 生成：12 locale 由 catalog/生成脚本产出，保留 unresolvedFiles
  / source.unresolved 旧译文，供 budget 审计 AC2/AC4 复验
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - architecture-empty-state-scope-causes
---
## Proposal

<!-- dedup-ref --> 2026-12-13 只读检查：`task_get gap-architecture-i18n-single-source-generation` → no such task；磁盘无同名文件。上游事实：`architecture-empty-state-scope-causes`（done，实现 `510271d91`）的 20 个文件里有 **12 个 locale `common.json` 手工编辑**；`gap-architecture-empty-state-change-budget`（needs-human）的 AC2/AC4 因此未通过。本任务按选项 1 的**单一源 + 生成**路线修这个缺口：把 architecture 文案收进一个 source catalog，由生成脚本写 12 个 locale bundle，使后续 locale diff 可由命令复现。

**为什么选生成而不是 fallback-aware**：fallback 只补缺失键，不会刷新已有键的旧译文；样本改写了两个既有键 `architecture.emptyView.unresolvedFiles` 和 `architecture.source.unresolved`。若走 fallback，旧译文会继续显示（或需要一次手工刷新），无法得到“i18n 人工编辑 0”的可复现证据。生成路线可以把这两个键的当前各语言值原样收进 catalog，再由脚本输出，旧译文既保留又可复现。fallback-aware 作为备选另立任务时需要显式处理这两个旧键（接受旧译文或纳入生成），本条不采用。

**目标**：
- 新增单一源（catalog）覆盖当前 architecture 面板用到的全部 `architecture.*` 键与 12 语言值；
- 新增确定性生成脚本，写 12 个 `common.json`；重复运行不产生 diff；
- `unresolvedFiles` / `source.unresolved` 的旧译文逐字节保留；
- 生成后 `i18nArchitectureTabCompleteness` 仍绿；
- 产出**自包含** evidence，供 budget 任务在**本任务落地后**自行复验。

**跨任务边界（修复上次 needs-human 的循环）**：本任务**不**在 AC/DoD 中重跑 `gap-architecture-empty-state-change-budget` 的审计，也不依赖该任务；budget 的 AC2/AC4 由 budget 任务在 follow-up 落地后自行复验。本任务只交付 catalog + generator + 生成 bundle + 本轮 evidence，避免“follow-up 等 budget、budget 等 follow-up”的循环。

**非目标**：不改 architecture 运行行为；不勾选 budget 的 AC2/AC4；不改阈值；不回退已 done 的样本；不新增 fallback 策略（若要 fallback，另立任务并显式处理旧译文）。

## Plan

1. 盘点当前 12 个 `src/modules/i18n/locales/<l>/common.json` 的 `architecture.*` 键与值；记录 `emptyView.unresolvedFiles`、`source.unresolved` 以及样本新增的 `emptyView.detailCut`、`emptyView.seedsUnresolved` 的当前各语言值。
2. 新增单一源 `src/modules/i18n/architectureMessages.json`（等价 catalog/JSON；JSON 不落入 `.ts` oversize 棘轮）：以键为索引，保存 12 语言值；旧译文原样迁入，不重译、不丢值。
3. 新增 `scripts/generate-architecture-locales.mjs`：从 catalog 生成 12 个 `common.json` 的 architecture 段；保持现有键序/缩进/换行，输出确定性；幂等（第二次运行无 diff）。
4. 在 `package.json` 增加 `generate:architecture-locales` 脚本；不引入运行时依赖。
5. 在 `i18nArchitectureTabCompleteness.test.ts` 增加生成器一致性用例：以 catalog 为真相，`--check` 与 committed bundles 逐字一致；不读取手工维护的副本作为“真相”。
6. 产出自包含 evidence：catalog 覆盖、旧译文 before/after、生成脚本两次空 diff、完整性判据、改一个 key 的生成链路。**不重跑 budget 审计**；budget 任务在 follow-up 落地后自行复验。
7. 不改 `src/modules/architecture/**` 的运行代码；样本任务保持 done，不回退。

## AC

- [x] AC1 **catalog 覆盖完整**：单一源覆盖 architecture 面板源码引用的全部 `architecture.*` 键；12 语言值齐全；贴 key 数与每语言缺失数（应为 0）。
- [x] AC2 **旧译文保留**：`architecture.emptyView.unresolvedFiles` 与 `architecture.source.unresolved` 的 12 语言值与生成前逐字节一致（或仅在 catalog 中显式变更并在完成记录说明）；贴 before/after 逐语言值对比，证明 fallback 不会刷新/丢失旧译文的问题已被显式处理。
- [x] AC3 **生成确定性/幂等**：运行生成脚本两次；第二次 `git diff` 为空；生成后的 12 个 `common.json` 与脚本输出逐字一致；贴命令与 diff 读数。
- [x] AC4 **完整性判据仍绿**：`npx vitest run src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts` exit 0；若新增生成器一致性用例，同命令 exit 0。
- [x] AC5 **改一个 key 的生成链路**：在 catalog 中临时新增/修改一个 architecture 键（或测试 fixture），只改 catalog 后运行生成脚本，12 bundle 自动更新；确认没有手工编辑 bundle；还原测试 key 后再次生成无 diff。贴改前/改后读数。
- [x] AC6 **不碰运行代码**：`git diff --name-only` 不含 `src/modules/architecture/**` 运行代码（测试/i18n 除外）；样本 `architecture-empty-state-scope-causes` 不回退；`ANTI-DRIFT OK`；owner-out 非 i18n ≤2（生成脚本 + catalog，若 catalog 不在 architecture owner 内）。
- [x] AC7 **自包含产物验收**：本任务只交付 catalog + generator + 12 个生成 bundle 与 AC1–AC6 的 evidence；**不重跑 budget 审计、不依赖 budget 任务、不勾选 budget 的 AC2/AC4**。在完成记录中明确写“budget 复验由 budget 任务在本任务落地后单独执行”，并将本任务的 catalog/generator/bundle SHA 或 diff 摘要列出，供其引用。

## DoD

真实落地：catalog 与生成脚本被实际运行，12 个 locale bundle 由脚本产出且旧译文保留；贴出：

(a) catalog 文件与 key/语言覆盖读数；
(b) `unresolvedFiles` / `source.unresolved` 的 before/after 逐语言值；
(c) 生成脚本命令、第二次运行空 diff、12 bundle 与输出逐字一致的证据；
(d) `i18nArchitectureTabCompleteness` 的 tests/pass/fail；
(e) 改一个 key 的生成链路读数（AC5）；
(f) 不回退样本、不改阈值、不碰 architecture 运行代码的 diff/anti-drift 证据；
(g) 自包含产物摘要（catalog/generator/12 bundle 的路径与 diff 摘要）。**不在本任务重跑 budget 审计**；budget 任务在本任务落地后自行复验 AC2/AC4。

若生成器无法逐字复现当前 bundle（格式/键序差异），修生成器，不得手工改 bundle；若旧译文无法保留，任务保持未完成并记录具体键与语言。

## Evidence

实现 commit：`6b463222b`（分支 `task/gap-architecture-i18n-single-source-generation`），合并 develop 后 `9e7ba00b2`。工作树：`/data/home/yale/work/claudecodeui-worktrees/gap-architecture-i18n-single-source-generation`。

**(a) catalog 覆盖（AC1）**
- 单一源：`src/modules/i18n/architectureMessages.json`（sha256 `36760dbaa8b3ff0993139d266d7d1e7faf304801f0e771bcc9ef03127f2c753e`），键索引 `messages` + 两个显式键序 `orders.en` / `orders.shared`。
- 不同 architecture 叶子键：**370**（en 序 370；其余 11 locale 共享 362 键序）。
- 从 15 个 `ARCHITECTURE_SOURCES` 抽取的面板 `architecture.*` 键：**259**；catalog 对这些键的 12 语言覆盖缺失：**0**。
- 逐 locale 生成 bundle 的 259 个面板键缺失数：en=0, de=0, es=0, fr=0, id=0, it=0, ja=0, ko=0, ru=0, tr=0, zh-CN=0, zh-TW=0。
- 诚实边界：另外 8 个 `plantuml.*` 键（`hint/overview/group/neighborhood/neighbourhoodStatus/back/error/explosionHint`）不在 15 个面板源码内（由 `PlantUmlGraph` 渲染），catalog 仅存 en 值，非 en 继续走 i18next English fallback——这样生成器才能逐字复现既有 bundle，不新增/重译这些值。

**(b) 旧译文保留（AC2）**
- 生成前后 12 个 `common.json` 整文件逐字节相同（脚本已运行写盘；`git show HEAD:<path>` 工作树内容 `before===after` 对 12/12 为 true），因此两个键必然逐字节保留。
- `emptyView.unresolvedFiles`（12 语言）：
  - en: `Files and names mentioned in this session are not part of the analyzed source graph: {{names}}`
  - de: `In dieser Sitzung erwähnte Dateien und Namen sind nicht Teil des analysierten Quellgraphen: {{names}}`
  - es: `Los archivos y nombres mencionados en esta sesión no forman parte del grafo de código analizado: {{names}}`
  - fr: `Les fichiers et noms mentionnés dans cette session ne font pas partie du graphe de code analysé : {{names}}`
  - id: `Berkas dan nama yang disebut dalam sesi ini bukan bagian dari graf sumber yang dianalisis: {{names}}`
  - it: `I file e i nomi menzionati in questa sessione non fanno parte del grafo sorgente analizzato: {{names}}`
  - ja: `このセッションで言及されたファイルと名前は、解析済みのソースグラフに含まれていません：{{names}}`
  - ko: `이 세션에서 언급된 파일과 이름은 분석된 소스 그래프에 포함되어 있지 않습니다: {{names}}`
  - ru: `Файлы и имена, упомянутые в этой сессии, не входят в проанализированный граф исходного кода: {{names}}`
  - tr: `Bu oturumda bahsedilen dosya ve adlar, analiz edilen kaynak grafiğinin parçası değil: {{names}}`
  - zh-CN: `本会话提到的文件与名称不在已分析的源码图中：{{names}}`
  - zh-TW: `本工作階段提到的檔案與名稱不在已分析的原始碼圖中：{{names}}`
- `source.unresolved`（12 语言）：
  - en: `{{count}} names mentioned in this session were not found in the analyzed source graph`
  - de: `{{count}} in dieser Sitzung genannte Namen wurden im analysierten Quellgraphen nicht gefunden`
  - es: `{{count}} nombres mencionados en esta sesión no se encontraron en el grafo de código analizado`
  - fr: `{{count}} noms mentionnés dans cette session n’ont pas été trouvés dans le graphe de code analysé`
  - id: `{{count}} nama yang disebut dalam sesi ini tidak ditemukan di graf sumber yang dianalisis`
  - it: `{{count}} nomi menzionati in questa sessione non sono stati trovati nel grafo sorgente analizzato`
  - ja: `このセッションで言及された {{count}} 件の名前は、解析済みのソースグラフに見つかりませんでした`
  - ko: `이 세션에서 언급된 이름 {{count}}개를 분석된 소스 그래프에서 찾지 못했습니다`
  - ru: `{{count}} имён, упомянутых в этой сессии, не найдено в проанализированном графе исходного кода`
  - tr: `Bu oturumda adı geçen {{count}} ad, analiz edilen kaynak grafiğinde bulunamadı`
  - zh-CN: `本次会话中提到的 {{count}} 个名称未在已分析的源码图中找到`
  - zh-TW: `本次工作階段中提到的 {{count}} 個名稱未在已分析的原始碼圖中找到`

**(c) 生成确定性/幂等（AC3）**
- `node scripts/generate-architecture-locales.mjs` → `architecture locales already match the catalog (12 locales, no changes)`（首次生成同样是 0 diff：生成器按 catalog 的 en/shared 键序重建 architecture 段，输出与 committed bundle 逐字一致）。
- 第二次运行同上；`git diff --stat -- src/modules/i18n/locales` 为空。
- `node scripts/generate-architecture-locales.mjs --check` → `architecture locales match the catalog (12 locales)`，exit 0。
- 12 个 bundle 均未被修改（本轮提交不含任何 `src/modules/i18n/locales/*/common.json` 变更）。

**(d) 完整性判据（AC4）**
- `npx vitest run src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts` → `Test Files 1 passed (1)`，`Tests 9 passed (9)`，exit 0。新增第 9 例 `matches the bundles generated from the architecture catalog (no hand-edited bundle)` 以 catalog 为真相运行生成器 `--check`。

**(e) 改一个 key 的生成链路（AC5）**
- 临时在 catalog 增 `generatedProbe.label`（12 语言值）并加入两个键序；仅运行生成器 → `wrote 12 of 12 architecture locale bundles`，12 个 bundle 读回分别为 `probe-en … probe-zh-TW`；未手工编辑任何 bundle。
- 还原 catalog 后再运行生成器 → 写回 12 个 bundle，`git diff --stat -- src/modules/i18n/locales` 为空；`--check` exit 0。

**(f) 不碰运行代码 / 样本不回退（AC6）**
- `git diff --name-only develop...HEAD` = `package.json`, `scripts/generate-architecture-locales.mjs`, `src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts`, `src/modules/i18n/architectureMessages.json`。`src/modules/architecture/**` 仅测试文件，运行代码 0 变更。
- owner-out 非 i18n/architecture：生成脚本 + `package.json` = **2**，catalog 在 `src/modules/i18n/` 内。
- 样本 `architecture-empty-state-scope-causes` 未回退：其改写的 12 个 locale 文件本轮逐字节未变（AC2 的 before===after 12/12）。
- anti-drift：`anti-drift-touches-check.js --task gap-architecture-i18n-single-source-generation --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK … 4 actual file(s), all within declared Touches (17 glob(s))`，exit 0（合并 develop 后复跑）。
- `npm run typecheck` → exit 0（root/server/scripts 三个 tsconfig）；`npx oxlint scripts/generate-architecture-locales.mjs src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts` → exit 0。
- 阈值未改。

**(g) 自包含产物摘要（AC7）**
- catalog：`src/modules/i18n/architectureMessages.json`，sha256 `36760dbaa8b3ff0993139d266d7d1e7faf304801f0e771bcc9ef03127f2c753e`，370 键 × 12 locale。
- generator：`scripts/generate-architecture-locales.mjs`，sha256 `c10696d61a5b550341fb197bf8fa25c21a81738c78ddb7aa2822f5ea70b642a8`；`package.json` 增加 `generate:architecture-locales`。
- 12 bundle：`src/modules/i18n/locales/{en,de,es,fr,id,it,ja,ko,ru,tr,zh-CN,zh-TW}/common.json`，与生成前逐字节一致（diff 为空）；其 architecture 段自此由 catalog 生成。
- **budget 复验由 budget 任务在本任务落地后单独执行**；本任务未重跑 budget 审计、未依赖 budget 任务、未勾选 budget 的 AC2/AC4。

## ADR-007 dark-axis record

该轴仍暗,理由:本任务只把 architecture i18n 收进一个 catalog 并加生成脚本，未改变模块 import 图、运行代码或设计文档结构，L_D 与 L_G 在本 delta 上无 archguard 可测读数。

## Touches

- src/modules/i18n/architectureMessages.json (new catalog; the chosen equivalent catalog path)
- scripts/generate-architecture-locales.mjs (new)
- package.json (npm script added)
- src/modules/i18n/locales/en/common.json
- src/modules/i18n/locales/de/common.json
- src/modules/i18n/locales/es/common.json
- src/modules/i18n/locales/fr/common.json
- src/modules/i18n/locales/id/common.json
- src/modules/i18n/locales/it/common.json
- src/modules/i18n/locales/ja/common.json
- src/modules/i18n/locales/ko/common.json
- src/modules/i18n/locales/ru/common.json
- src/modules/i18n/locales/tr/common.json
- src/modules/i18n/locales/zh-CN/common.json
- src/modules/i18n/locales/zh-TW/common.json
- src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts (generator-consistency case added)
- tasks/gap-architecture-i18n-single-source-generation.md
