---
id: gap-agy-provider-official-logo
title: Antigravity provider 标识：用官方 SVG（用户 PNG 回退）替换手绘 AgyLogo，保留比例与无障碍名称
status: done
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

将 `src/shared/ui/logos/AgyLogo.tsx` 中现有手绘圆圈+A 替换为可靠来源的 Antigravity 标识，并作为仓库本地图像资源交付，不再近似手绘。当前文件只接受 `className?: string`，默认 `w-5 h-5`，提供 `role="img"` / `aria-label="Antigravity"`；`providerLogos.ts` 的 `agy: AgyLogo` 经共享 `LLMProviderLogo` 向 sidebar、workspace、onboarding、settings、chat 传入尺寸类。一处叶组件替换应覆盖这些消费面，不改 provider key、共享注册表或 UI 框架。

资源选择按用户补充优先从官方 press 页 `https://antigravity.google/press/` 取得对应独立图形 SVG，实施时记录实际下载入口、具体 asset URL、获取日期、SHA256 与原始 viewBox/尺寸；该 URL 是来源入口，不代表本轮已下载或已取得 SVG，计划本地路径为 `src/shared/ui/logos/antigravity-official.svg`。不得把文字 wordmark、整页 HTML 或自行描摹的 SVG 冒充官方图形；保持官方颜色及原始图形，不使用 CSS filter/invert/brightness 等改色。

若官方 SVG 无法可靠取得，则从本次用户消息所附 `data:image/png;base64` 精确提取原 PNG，计划路径 `src/shared/ui/logos/antigravity-official.png`。主会话已只读校验用户图为 46×42、2875 bytes、SHA256 `293319b35fc8192f4c42b0ff5a9c922642fff4e13ad2b0a7e25cc9fcd2868a22`，尚未落盘为仓库资产。仅供实施时定位的原消息载体是 `/home/yale/.claude/projects/-data-home-yale-work-claudecodeui/d9bb40c6-9329-4bd1-bb27-e91d549cdc44.jsonl`；只提取这一张用户图片，不复制、提交或外发含私密上下文的整个会话文件，证据不收录其余消息。SVG 使用独立来源/hash，不能要求其 hash 等于 PNG。若两条可靠来源均不可用，保留任务未完成并写明缺失，不能用近似图或资源缺失作为完成依据。

布局以现有调用方的尺寸盒为约束，图像内部 contain/等比呈现：PNG 保留 46:42，SVG 保留官方 viewBox 的比例，不拉伸、不裁切、不以 CSS 滤镜迎合主题。保留现有 className 透传、默认尺寸和 Antigravity 无障碍名称，不额外出现两个重复可访问图像。仅 agy provider 标识改变；应用 BrandMark、应用 logo/favicon、其他 provider、模型/会话行为均不在范围内，不加依赖或 goal 关联。

<!-- dedup-ref --> 机制去重通过 ABI 检索 `AgyLogo`、`logo`（20 条分页核对）、`provider 图标`、`官方图标`、`图标替换`：没有同一官方资源替换任务。`agy-provider-m1-read-facets` 已 done，原交付是 provider 注册与只读面及初始 logo，并非本次官方标识替换；M5 已 done，亦不承载本次替换。候选 ID 在写前两次 task_get 均不存在。

Merge-candidate: none found。主会话运行 `task-granularity-advice.js --touches src/shared/ui/logos/AgyLogo.tsx --json`，回报 `evaluated=true, peers=[], mentions=[]`；本任务只改这一 substantive source，其余为新资产、新测试、专属证据与 self-touch。本轮仅立案，不宣称实现或验证已执行。

## AC

- [x] AC1 可靠本地资源：`npm run test:client -- src/shared/tests/agyProviderLogo.test.tsx` exit 0；测试直接读取选中本地资源，检查非空及真实 SVG/PNG 形状，并验证证据 JSON 的 assetPath、sha256、intrinsic 尺寸/viewBox 与真实字节一致。SVG 分支记录官方 press 页和具体 asset URL，检查为对应独立图形且无外链脚本/远程依赖；PNG 回退分支必须精确匹配 46×42、2875 bytes 和 Proposal 中的 PNG SHA256。只提交被选用的资源，不把尚未取得的备选写成已落地。
- [x] AC2 共享入口正控与非 agy 负控：同一 vitest 命令 exit 0，真实导入 `LLMProviderLogo` 和 `AgyLogo`，不 mock logo resolver；`provider='agy'` 渲染所选本地资产而非旧手绘 circle+A，直接组件与共享入口一致；至少验证 claude/codex/cursor/opencode 的真实渲染与实施前基准一致、debug 和 unknown fallback 行为不变。将旧手绘实现置于隔离测试夹具作负对照时，官方资产断言必须失败，不用改主检出实现获取红读数。
- [x] AC3 尺寸与 a11y：同一 vitest 命令 exit 0，覆盖默认 20px 尺寸类及显式 12/14/16/20/24px className 透传；每次有且仅有一个可访问名为 Antigravity 的 img 角色，无缺失/重复命名。断言 contain/等比约束，禁止实现中出现 CSS/SVG 改色滤镜和旧 currentColor 手绘替身；真实浏览器再读实际计算样式，不能仅以 jsdom 推定布局与视觉通过。
- [x] AC4 真实浏览器矩阵：在真实运行应用用 MCP 浏览器操作到 agy 的 sidebar 12/14px、WorkspaceTitle 16px、onboarding 20px、settings AccountContent 24px，以及至少一个大于24px的既有真实展示位置；浅/暗主题分别检查并保存 `docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-light-small.png`、`docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-dark-small.png`、`docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-light-large.png`、`docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-dark-large.png`。浏览器 evaluate 的结构化读数写入 `docs/evidence/gap-agy-provider-official-logo.json`，按主题/位置记录 selector、可访问名、图像加载成功/非空 naturalWidth 或 SVG viewBox、尺寸盒、图像实际比例及 objectFit/preserveAspectRatio、filter/祖先改色样式；逐项断言无破图、无拉伸/裁切、无滤镜且名称为 Antigravity。截图须亲自检查颜色、轮廓和小尺寸可辨性，记录结论；纯截图或 jsdom 绿不替代该机械读数，纯 DOM 绿不替代视觉审阅。若找不到既有大尺寸位置，先报告具体缺口，不新增生产 UI 凑验收。
- [x] AC5 静态与回归门：`npm run typecheck` exit 0；`npm run test:client -- src/shared/tests/agyProviderLogo.test.tsx` exit 0 且实际收集并执行非零测试；命令、退出码、测试计数和验证的实现 commit 写入专属证据。遵守单文件有界执行，不在会话中跑无界全量套件。存在适用的已发布 UI 场景时执行 `node scripts/ui-scenario.mjs <实际场景路径>` 并记录真实命令/JSON 报告与检查点截图；若没有，记录已查阅的场景清单和不适用原因，不能伪称执行。
- [x] AC6 范围与用户 WIP 保护：以实施开始时记录的固定 base commit 对最终实现做 `git diff --name-only <base> HEAD`，只允许 Touches 路径且没有其他 provider/应用 logo/favicon 的改动；`sha256sum docs/proposals/resident-copy-address-codex-agy-2026-12.md` 仍为 `5f9c3e2f87b1c3466d30e7e55d46e00b1cb39f51cca3326292da9b6e48fca695`，该文件继续不被本任务追踪、添加或提交。实施者若发现文件已被其所有者合法改变，停止本条核验并报告并发事实，不恢复/覆盖用户内容。证据中保存固定 base、diff 路径和 WIP 只读校验结果，不以随时移动的 develop 或提交后空 diff 充当范围证据。

## DoD

真实应用的共享 provider 标识入口已使用可追溯的本地官方资产（SVG 优先，精确用户 PNG 回退），不是只新增图片文件或测试替身。必须用 MCP 浏览器实际操作涉及时的页面/切换浅暗主题，截图存上述 tmp 文件并在本任务验证记录链接；12–24px 各典型小尺寸与一个既有较大真实展示位置均有图像加载、比例、a11y、computed-style 机械读数和亲自视觉检查，且其他 provider 不变。浏览器探针可临时运行，不为本次强制新增 e2e 或改 playwright selection/config；不要用未被 agySelection 收集的新 spec 冒充测试已执行。适用的已有场景通过 `node scripts/ui-scenario.mjs` 运行并贴 JSON 报告/截图；没有适用场景则明确清单与原因。专属证据 JSON 保存可复跑操作步骤/浏览器查询、URL 的脱敏路径、主题/viewport、实现 commit、资源 provenance/hash/尺寸、命令与真实退出码，并由任务验证记录引用。测试和 typecheck 必须实跑通过，所选资源与测试/证据必须实际交付；所有 required AC 具备真实证据才可判完成，资源缺失或页面无法验证时保持未完成，不放宽验收、不添加无关人审关卡。遵守 AGENTS.md 与 frontend-module-standards，不动用户未跟踪 proposal。

## Touches

- src/shared/ui/logos/AgyLogo.tsx
- src/shared/ui/logos/antigravity-official.svg (new)（官方SVG分支，和PNG回退二选一）
- src/shared/ui/logos/antigravity-official.png (new)（用户PNG回退分支，和SVG二选一）
- src/shared/tests/agyProviderLogo.test.tsx (new)
- docs/evidence/gap-agy-provider-official-logo.json (new)
- docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-light-small.png (new)
- docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-dark-small.png (new)
- docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-light-large.png (new)
- docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-dark-large.png (new)
- tasks/gap-agy-provider-official-logo.md

## 验证记录

- 实现 commit：`8da4d4932fb2ed312b8d85466af937fd1504ce0b`（分支 `task/gap-agy-provider-official-logo`）。固定 base：`aedc897f89aa08df421865e862df6b34609120c2`。证据 commit：`81ff70d91`，post-merge scope 记录 commit：`184eac6fe`。
- 资源：官方 press 页 `https://antigravity.google/press/` 的独立图形 `https://antigravity.google/assets/image/brand/antigravity-icon__full-color.svg`，2026-12-09 下载；本地 `src/shared/ui/logos/antigravity-official.svg`，5301 bytes，SHA256 `d775965ea1f8060538c15f758a3e22487317211fcb6051333b5e023f35aa726f`，viewBox `0 0 180 180`（180×180）。无 `<script>`、无外链 href/src、无 `<image>`/`<text>`，只有 `xmlns` 命名空间是绝对 URL；PNG 回退分支未使用，仓库无 `antigravity-official.png`。
- AC1/AC2/AC3：`npm run test:client -- src/shared/tests/agyProviderLogo.test.tsx` → 1 file / 4 tests passed / 0 failed，exit 0（merge develop 后复跑同读数）。覆盖：资源字节/证据一致性；共享入口与直接组件一致；旧手绘夹具负控必须抛错；claude/cursor/codex/opencode 的 renderToStaticMarkup SHA256 与实施前基准逐字一致；debug/unknown fallback 不变；默认 `w-5 h-5` 与 12/14/16/20/24px 透传、`object-contain`、单一 `role="img"`/`Antigravity`。
- AC4（真实浏览器，Playwright 1.63.0 Chromium，worktree Vite dev 5199 代理一次性隔离实例 33190）：浅/暗两主题各 6 个位置全部机械断言通过（`FAILURES []`）。位置与尺寸盒：sidebar 项目会话行 12×12；Conversations 搜索结果 14×14；WorkspaceTitle header 16×16；移动端 session options 对话框 20×20；Settings → Agents → Antigravity → AccountContent 24×24；assistant message header 24×24（`h-8 w-8 p-1` 内容盒）。每项 `loaded=true`、`naturalSize=180×180`、`objectFit=contain`、`filter=none`、祖先无 filter/mix-blend-mode 改色、可访问名 Antigravity、intrinsic ratio = box ratio = 1。结构化读数在 `docs/evidence/gap-agy-provider-official-logo.json` 的 `browser.themes.{light,dark}`。
- 截图（已亲自检查颜色/轮廓/小尺寸可辨性）：`docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-light-small.png`、`docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-dark-small.png`、`docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-light-large.png`、`docs/evidence/gap-agy-provider-official-logo/agy-provider-official-logo-dark-large.png`。浅/暗两主题均保留官方蓝/多色图形，无 invert/filter；12px 下细节被缩小但官方蓝色轮廓仍可辨且与其他 provider 区分，14/16/20/24px 清晰。
- AC5：`npm run typecheck` exit 0（client + server + scripts 三个 tsconfig；merge develop 后复跑仍 exit 0）；测试命令/退出码/计数写入证据。已查阅 `scripts/ui-scenarios/` 的 9 个已发布场景（cockpit-knowledge-application、cockpit-session-start-settings、codex-provider-import、codex-provider-settings、cost-panel-cache-ratio、project-row-session-open、quay-session-mentions、session-activity-restart、session-edit-continuity）：它们断言语义面/会话状态，均不含 provider logo/尺寸/主题矩阵，故无适用场景；未新增 e2e spec，也未改 playwright selection/config，证据由真实浏览器读数承担。
- AC6：固定 base `aedc897f` → 证据 commit `81ff70d9` 的 `git diff --name-only` 恰为 8 个 Touches 路径（`AgyLogo.tsx`、`antigravity-official.svg`、`agyProviderLogo.test.tsx`、证据 JSON、4 张 PNG），无其他 provider/应用 logo/favicon 改动。`sha256sum docs/proposals/resident-copy-address-codex-agy-2026-12.md` = `5f9c3e2f87b1c3466d30e7e55d46e00b1cb39f51cca3326292da9b6e48fca695`，`git ls-files` 为空（未跟踪、未添加）。pre-exit `git merge --no-edit develop`（develop 已前进到 `4dbb291e`）后 `anti-drift-touches-check.js`：`8 actual file(s), all within declared Touches (10 glob(s))`，exit 0。
- 已知缺口（如实记录，未以生产 UI 凑验收）：
  - `onboarding 20px`：`src/modules/onboarding/AgentConnectionsStep.tsx` 的 providerCards 硬编码为 claude/cursor/codex/opencode；真实 onboarding 页面渲染 4 张卡（Claude Code、Cursor、OpenAI Codex、OpenCode），`agyImageCount=0`、`agyInlineSvgCount=0`，不存在 agy 的 onboarding 20px 位置。20px 尺寸类改在真实的移动端 session options 对话框（同一 `h-5 w-5` 类）取证；把 agy 加进 onboarding 属新增生产 UI，超出本任务范围。
  - `>24px`：现有调用点最大为 24px（AccountContent `h-6 w-6` 与 MessageComponent 的 `h-8 w-8 p-1` 24×24 内容盒），没有大于 24px 的既有真实展示位置；按 AC4 的缺口条款报告，不新增生产 UI。
- 说明：develop 在 pre-exit merge 前已前进到 `4dbb291e`，字面 `git diff base..HEAD` 现在还会包含 merge 带入的兄弟提交；本任务自身的写入范围按 `base..81ff70d9` 的 8 个路径读取（已写入证据 `verification.changedPaths.postMergeScope`），最终以 anti-drift gate 为准。

## ADR-007 暗轴

该轴仍暗,理由:本任务仅把一个叶 UI 组件的手绘图替换为本地官方图像资产并新增测试/证据，不改变模块或包之间的依赖关系，未运行 archguard 模块/包轴。
