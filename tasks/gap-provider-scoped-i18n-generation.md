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

- [ ] AC1 **provider catalog 覆盖完整**：单一源覆盖 12 locale 的 provider 专属键；每语言缺失 0；贴 key 数与缺失读数。
- [ ] AC2 **旧译文保留**：现有 provider 文案（至少 codebuddy models/settings/auth 的既有键）在 catalog/生成后逐字节保留；贴 before/after 逐语言值。
- [ ] AC3 **生成确定性/幂等**：生成脚本运行两次，第二次 `git diff` 为空；12 `chat.json` / `settings.json` 的 provider 段与输出逐字一致；贴命令与 diff。
- [ ] AC4 **新增 provider key 只改 catalog**：临时新增/修改一个 provider key，只改 catalog 后运行生成器，12 bundle 自动更新；确认无手工 bundle 编辑；还原后再次生成无 diff。
- [ ] AC5 **完整性/回归**：相关 i18n 完整性测试与 provider descriptor/model-catalog 测试 exit 0；`npm run typecheck` exit 0；`ANTI-DRIFT OK`。
- [ ] AC6 **矩阵记录**：provider 任务的 i18n 文件计数从 38 手工编辑改为生成输出；记录 Work / owner-out / i18n / 人工编辑 0 的对照；人工编辑必须为 0，否则不得勾选。

## DoD

真实落地：provider catalog 与生成器被实际运行，12 个 locale 的 provider 段由脚本产出且旧译文保留；贴出：

(a) provider catalog 文件与 key/语言覆盖读数；
(b) 旧 provider 文案 before/after 逐语言值；
(c) 生成脚本第二次运行空 diff、12 bundle 与输出逐字一致的证据；
(d) 新增 provider key 的生成链路读数；
(e) 相关完整性/descriptor/model-catalog 测试与 typecheck 读数；
(f) i18n 人工编辑 0 与矩阵对照。

若生成器无法逐字复现现有 bundle，修生成器，不得手工改 bundle；若旧译文无法保留，任务保持未完成并记录具体键/语言。

## Touches

- src/modules/i18n/providerMessages.ts (new; or equivalent catalog path)
- scripts/generate-provider-locales.mjs (new; or extend the architecture generator)
- package.json (only if an npm script is added)
- src/modules/i18n/locales/*/chat.json
- src/modules/i18n/locales/*/settings.json
- src/shared/tests/codebuddy-descriptor.test.tsx
- server/modules/providers/tests/codebuddy-model-catalog.test.ts
- src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts (only if the generator-consistency helper is reused)
- tasks/gap-provider-scoped-i18n-generation.md
