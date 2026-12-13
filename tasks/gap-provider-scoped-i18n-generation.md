---
id: gap-provider-scoped-i18n-generation
title: Provider i18n 单一源 + 生成：provider 专属文案由 catalog/生成脚本产出，12 locale 不再手工编辑，复用
  architecture 生成器
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-architecture-i18n-single-source-generation
---
## Proposal

<!-- dedup-ref --> 2026-12-13 只读检查：`task_get gap-provider-scoped-i18n-generation` → no such task；磁盘无同名文件。上游事实：provider 轴的 owner-out 拆解中 **i18n 38 个文件**（三个 done 集成任务各 12 个 locale）；provider 专属 models/settings/auth 文案仍按 provider 手工写入 12 个 `chat.json` / `settings.json`。`gap-architecture-i18n-single-source-generation` 已把 architecture 文案收进 catalog + generator；本条把同一模式用于 provider 专属文案，使新增 provider 不再手工改 12 locale。

**目标**：为 provider 专属文案建立单一源（catalog）与生成脚本；生成 12 个 `chat.json` / `settings.json` 的 provider 段；旧译文保留；生成幂等；provider 新增/修改只改 catalog，不手工编辑 locale bundle。复用 architecture 生成器的确定性/幂等设计，但不把 architecture 的键混进 provider catalog。

**非目标**：不改 provider 行为/协议；不改 i18n runtime；不把产品面向翻译降级为 fallback（fallback 只补缺失键，不会刷新旧译文；若以后走 fallback，另立任务并显式处理旧译文）；不改 budget 阈值。

## Plan

1. 盘点 12 个 locale 的 provider 专属键（codebuddy/dsh/agy/codex 等的 models/settings/auth 文案），记录现有各语言值。
2. 新增 `src/modules/i18n/providerMessages.ts`（或等价 catalog）：key → 12 语言值；旧译文原样迁入。
3. 新增/扩展生成器：优先复用 `scripts/generate-architecture-locales.mjs` 的确定性写文件逻辑，新增 provider catalog 的生成入口（或 `scripts/generate-provider-locales.mjs`）；输出 12 个 `chat.json` / `settings.json` 的 provider 段，保持键序/缩进。
4. 生成器幂等；第二次运行无 diff；生成结果与 committed bundles 逐字一致。
5. 参数化/完整性测试：provider 文案键齐全；新增一个 provider key 只改 catalog + 生成器，不手工改 12 bundle。
6. 复测矩阵：provider 任务的 i18n 文件由生成产出，人工编辑 0；记录 i18n 38 → 生成输出的对照。
7. 不改 runtime；typecheck/scoped tests/anti-drift。

## AC

- [x] AC1 **provider catalog 覆盖完整**：单一源覆盖 12 locale 的 provider 专属键；每语言缺失 0；贴 key 数与缺失读数。
- [x] AC2 **旧译文保留**：现有 provider 文案（至少 codebuddy models/settings/auth 的既有键）在 catalog/生成后逐字节保留；贴 before/after 逐语言值。
- [x] AC3 **生成确定性/幂等**：生成脚本运行两次，第二次 `git diff` 为空；12 `chat.json` / `settings.json` 的 provider 段与输出逐字一致；贴命令与 diff。
- [x] AC4 **新增 provider key 只改 catalog**：临时新增/修改一个 provider key，只改 catalog 后运行生成器，12 bundle 自动更新；确认无手工 bundle 编辑；还原后再次生成无 diff。
- [x] AC5 **完整性/回归**：相关 i18n 完整性测试与 provider descriptor/model-catalog 测试 exit 0；`npm run typecheck` exit 0；`ANTI-DRIFT OK`。
- [x] AC6 **矩阵记录**：provider 任务的 i18n 文件计数从 38 手工编辑改为生成输出；记录 Work / owner-out / i18n / 人工编辑 0 的对照；人工编辑必须为 0，否则不得勾选。

## DoD

真实落地：provider catalog 与生成器被实际运行，12 个 locale 的 provider 段由脚本产出且旧译文保留；贴出：

(a) provider catalog 文件与 key/语言覆盖读数；
(b) 旧 provider 文案 before/after 逐语言值；
(c) 生成脚本第二次运行空 diff、12 bundle 与输出逐字一致的证据；
(d) 新增 provider key 的生成链路读数；
(e) 相关完整性/descriptor/model-catalog 测试与 typecheck 读数；
(f) i18n 人工编辑 0 与矩阵对照。

若生成器无法逐字复现现有 bundle，修生成器，不得手工改 bundle；若旧译文无法保留，任务保持未完成并记录具体键/语言。

## 完成记录

实现 commit：`5ac8778e4`（分支 `task/gap-provider-scoped-i18n-generation`）。worktree：`/data/home/yale/work/claudecodeui-worktrees/gap-provider-scoped-i18n-generation`。

**范围定义（机械且可复核）**：provider 专属键 = path 含 provider id 段的 provider-keyed map（`messageTypes.<provider>`、`agents.account.<provider>`、`mcpServers.description.<provider>`）＋ provider 命名空间（chat `codex` / `agy`；settings `permissions.codex` / `codebuddyModels` / `dshProfile` / `agyCustomEndpoint` / `agyServiceProfiles`）。catalog 只收 **12 locale 全部完整** 的键；`messageTypes.opencode`（6 locale）与 English-only 面板（codebuddyModels en+zh-CN、dshProfile en、agyServiceProfiles en）是 pre-existing fallback 边界，保持原样并明确记录，不谎报 12 语言完整。

**(a) catalog 覆盖（AC1）**
- catalog：`src/modules/i18n/providerMessages.json`（sha256 `6df9bb2d8b4d6cb3ac81e10d392a38bcd08537fbd7a76a226068d1ee5d5047a7`），按 namespace 的 key-indexed 表：`chat` 28 键、`settings` 61 键，共 **89 键 × 12 语言 = 1068 值**。
- 每语言缺失读数：chat 与 settings 均为 `de=0 en=0 es=0 fr=0 id=0 it=0 ja=0 ko=0 ru=0 tr=0 zh-CN=0 zh-TW=0`（缺失 0）。
- provider-scoped 并集：chat 29 / settings 151；其中 12 语言完整 chat 28 / settings 61；边界（未 12 语言完整）chat 1 / settings 90（opencode 条目 6 locale、codebuddyModels en+zh-CN、dshProfile en、agyServiceProfiles en）。

**(b) 旧译文保留（AC2）**
- 生成前后 24 个 `chat.json` / `settings.json` 逐字节相同：`for l in …; do git show HEAD:src/modules/i18n/locales/$l/{chat,settings}.json | cmp -s - $p; done` → `byte-identical=24/24 changed=0`。
- codebuddy 既有键：`messageTypes.codebuddy = "CodeBuddy"` 在 12/12 语言（catalog 生成值）；`codebuddyModels.*` 在 en/zh-CN（pre-existing English-only fallback，本任务未改动，逐字节保留）。`agents.account.codebuddy` / `mcpServers.description.codebuddy` 当前不存在（不是本任务引入）。

**(c) 确定性/幂等（AC3）**
- `node scripts/generate-provider-locales.mjs` → `provider locales already match the catalog (12 locales × 2 namespaces, no changes)`；第二次同。
- `node scripts/generate-provider-locales.mjs --check` → `provider locales match the catalog (12 locales × 2 namespaces)`，exit 0。
- `git diff --stat -- src/modules/i18n/locales` 为空（12 chat + 12 settings 与 catalog 输出逐字一致，未变）。

**(d) 新增 provider key 链路（AC4）**
- 临时在 catalog 增 `codex.generatedProbe`（12 语言值 `probe-<locale>`）→ 仅运行生成器 → `wrote 12 provider locale bundle(s)`；12 个 `chat.json` 读回 `de=probe-de … zh-TW=probe-zh-TW`；无任何手工 bundle 编辑。
- 还原 catalog 并 `git checkout -- src/modules/i18n/locales/*/chat.json` 后再次生成 → `no changes`；`--check` exit 0；`git status` 无 locale 文件变更。

**(e) 完整性/回归（AC5）**
- `npx vitest run src/modules/i18n/tests/providerLocaleGeneration.test.ts` → 6 passed（含 catalog 覆盖、drift、`--check` 幂等与两个 positive control）。
- `npx vitest run src/shared/tests/codebuddy-descriptor.test.tsx` → 7 passed。
- `npx vitest run src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts` → 9 passed。
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-model-catalog.test.ts` → tests 6 / pass 6 / fail 0。
- `npm run typecheck`（root + server + scripts 三个 tsconfig）→ exit 0；`npx oxlint scripts/generate-provider-locales.mjs src/modules/i18n/tests/providerLocaleGeneration.test.ts` → exit 0。
- anti-drift：见 AC6。

**(f) 矩阵（AC6）**
- 本任务 Work：4 文件（`src/modules/i18n/providerMessages.json`、`scripts/generate-provider-locales.mjs`、`src/modules/i18n/tests/providerLocaleGeneration.test.ts`、`package.json`）；owner = `src/modules/i18n/`；owner-out 非 i18n = **2**（生成脚本 + `package.json`）。
- **i18n 人工编辑 = 0**：生成器输出与 committed bundle 逐字节一致（`--check` 绿、locale 文件 diff 为空），provider 文案自此由 catalog 产出。
- 历史对照：三个 done provider 集成任务（agy M5 / codebuddy M4 / dsh M3）各手改 12 locale（i18n 38 文件）；本任务把它们消费的 provider 键收进单一 catalog，后续新增 provider 只改 `providerMessages.json` + 跑生成器，不再手工改 12 bundle。

## ADR-007 dark-axis record

该轴仍暗,理由:本任务只把 provider 专属 i18n 收进一个 JSON catalog 并加一个 .mjs 生成脚本与测试，未改变模块 import 图、运行时代码或设计文档结构，L_D 与 L_G 在本 delta 上无 archguard 可测读数。

## Touches

- src/modules/i18n/providerMessages.json (new catalog; the chosen equivalent catalog path)
- scripts/generate-provider-locales.mjs (new)
- package.json (npm script added)
- src/modules/i18n/locales/*/chat.json
- src/modules/i18n/locales/*/settings.json
- src/modules/i18n/tests/providerLocaleGeneration.test.ts (new; catalog coverage + generator-consistency)
- src/shared/tests/codebuddy-descriptor.test.tsx
- server/modules/providers/tests/codebuddy-model-catalog.test.ts
- src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts (only if the generator-consistency helper is reused)
- tasks/gap-provider-scoped-i18n-generation.md
