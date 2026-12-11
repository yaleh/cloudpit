---
id: gap-codebuddy-official-logo
title: codebuddy provider 标识：用官网品牌中心官方 SVG 替换手绘 CodebuddyLogo，保留比例与无障碍名称
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

### 现场读数（2026-12-11，真实浏览器 :3001）

- `src/shared/ui/logos/CodebuddyLogo.tsx:8-11` 自己写明「CodeBuddy ships no distributable mark in this repository, so this is an original terminal-prompt glyph」：圆角方块 + `M7.2 8.4 10.8 12 -3.6 3.6` 的 `>_` 终端 caret，并用 `fill-foreground` / `stroke-background`（`:22-25`）随浅暗主题反色。sidebar、会话列表、onboarding、settings、消息头经 `src/shared/ui/logos/providerLogos.ts:28` 与 `LLMProviderLogo` 共用这一个叶组件。
- 官网品牌中心（CodeBuddy & WorkBuddy 设计指南）的官方 CodeBuddy 符号是**紫色 `#3411DB` 圆角容器 + CODE 首字母缩写 + buddy 机械猫**；规范明确「请勿改变符号的颜色」「请勿拉伸或压扁」「不要改色或重绘」「深色底符号仍保留品牌主色」。官方资源入口：`assets/codebuddy-icon.svg`（独立符号）、`assets/codebuddy-lockup-black.svg` / `codebuddy-lockup-white.svg`（横版锁定）。
- 本机已安装 `@tencent-ai/codebuddy-code@2.190.0`，自带官方资源可交叉核对：`vendor/assets/icon.png`（紫色 buddy 猫 150×150，SHA256 `3628c1891ff84443439bb1905b81a816367b3e994e9de4ee4a3baeb0bc9ab314`）、`dist/web-ui/logo.svg`（873×612 横版，SHA256 `91a2594f570887bc9e03448585eb87dd280d22bbd878dd4d33908edf485973f1`）、`dist/web-ui/pwa-icon.svg`（SHA256 `012799424922a9b8dcfaa9e30a7596133bc8a99d10056d18fb8b16dbe0d199c3`）。
- 根因：`codebuddy-provider-m4-frontend-capabilities`（done）在「仓库内没有可分发 mark」的前提下交付了手绘近似图；而 `src/shared/tests/codebuddy-descriptor.test.tsx:99-103` 只断言「存在一个 `aria-label='CodeBuddy'` 的 inline SVG」，**不校验图形**，所以近似图能长期通过验收。

### 本任务不等授权

按用户指示，**品牌许可确认不作为本任务的前置阻塞条件**：直接取官方资源落地。但必须记录来源 URL、获取日期、SHA256、viewBox/尺寸，以及品牌指南「按原样使用并明确标注归属」的条款摘录，供后续合规审阅；不得把手绘近似图冒充官方图形。

### 范围

只改 codebuddy provider 标识。不动应用 BrandMark / logo / favicon、其他 provider、provider key、共享注册表、模型与会话行为。遵循 `.agents/skills/frontend-module-standards`（`@/` 源根导入、`type` 非 `interface`、跨模块只经 `index.ts`、测试放 owning module 的 `tests/`）。

<!-- dedup-ref -->
`gap-agy-provider-official-logo`（done）是 agy 的官方标识替换先例（含资源 provenance/hash、浅暗主题 12–24px 真实浏览器矩阵、旧手绘负控、证据 JSON 模板），机制相同但 provider 不同，本条照搬其判据形状而非重复立项；`codebuddy-provider-m4-frontend-capabilities`（done）交付的是手绘初版 logo 与 descriptor；`gap-debug-agent-display-identity`（done）处理 debug agent 不落穿 Claude。写前 `task_get gap-codebuddy-official-logo` 返回 `no such task`，ID 空闲。ABI 检索未发现「codebuddy 官方 logo / 图标替换」的同一任务。

## AC

- [x] **AC1 可靠本地资源**：从品牌中心下载 `assets/codebuddy-icon.svg` 为 `src/shared/ui/logos/codebuddy-official.svg`，记录 URL、获取日期、SHA256、viewBox 与 intrinsic 尺寸；断言文件非空、是独立图形 SVG（无 `<script>`、无外链 `href`/`src`、无 `<image>`/`<text>`），不拉伸/裁剪、不以 CSS `filter`/`invert`/`brightness` 改色。若该 URL 不可可靠取得，回退用本机 CLI 包的 `vendor/assets/icon.png`（记录上面 SHA256 与 150×150）或 `pwa-icon.svg`，二选一，只提交被选用的资源，不把未取得的备选写成已落地。
- [x] **AC2 共享入口正控与非 codebuddy 负控**：真实导入 `LLMProviderLogo` 与 `CodebuddyLogo`，不 mock logo resolver；`provider='codebuddy'` 渲染所选本地官方资产（不再是 rect + caret 路径）；claude / codex / cursor / opencode / agy / dsh 的 `renderToStaticMarkup` 与实施前基准逐字一致，debug 与 unknown fallback 行为不变。
- [x] **AC3 尺寸与 a11y**：覆盖默认 `w-5 h-5` 及显式 12/14/16/20/24px className 透传；每次有且仅有一个 `role='img'` / `aria-label='CodeBuddy'`；断言 `object-contain`（或 SVG `preserveAspectRatio`）等比约束，实现中不得出现 `fill-foreground` / `stroke-background` / `currentColor` 改色替身与 CSS 滤镜。
- [x] **AC4 真实浏览器矩阵（AGENTS.md）**：在真实运行应用用 MCP 浏览器操作到 sidebar 12/14px、WorkspaceTitle 16px、onboarding 20px、settings 24px，以及至少一个 >24px 的既有真实展示位置；浅/暗主题分别保存 `tmp/codebuddy-official-logo-light-small.png`、`tmp/codebuddy-official-logo-dark-small.png`、`tmp/codebuddy-official-logo-light-large.png`、`tmp/codebuddy-official-logo-dark-large.png`。`browser_evaluate` 的结构化读数写 `docs/evidence/gap-codebuddy-official-logo.json`，按主题/位置记录 selector、可访问名、`naturalWidth`/viewBox、尺寸盒、实际比例、`objectFit`/`filter`/祖先改色样式；逐项断言无破图、无拉伸裁切、无滤镜且名称为 CodeBuddy。截图须亲自检查颜色、轮廓与 12px 可辨性；纯 DOM 绿或纯截图不替代机械读数与视觉审阅。
- [x] **AC5 静态与回归门**：`npm run typecheck` exit 0；单文件 `npx vitest run src/shared/tests/codebuddyDescriptorLogo.test.tsx`（或扩展 `src/shared/tests/codebuddy-descriptor.test.tsx`）exit 0 且实际收集并执行非零测试。命令、退出码、测试计数、实现 commit 写入专属证据。遵守单文件有界执行，不在会话中跑无界全量套件。存在适用的已发布 UI 场景时跑 `node scripts/ui-scenario.mjs <场景路径>` 并贴 JSON 报告，没有则记录已查阅清单与不适用原因。
- [x] **AC6 负控制**：把旧手绘 `CodebuddyLogo`（rect + `M7.2 8.4…` caret path）置于隔离测试夹具充当实现 → AC1/AC2 必须红；把实现改回 `fill-foreground`/`stroke-background` 或加 `filter: invert(1)` → AC3/AC4 必须红；恢复后全绿。两臂真实命令输出贴 Evidence，负控用隔离夹具/一次性变异取得红读数，不以删断言或空跑充当红，不改无关代码。

## DoD

真实应用的共享 provider 标识入口使用可追溯的本地官方资产（来源 URL/hash/尺寸/日期齐备），不是只新增图片文件或测试替身；浅暗两主题的 12–24px 典型小尺寸与一个既有较大真实展示位置均有图像加载、比例、a11y、computed-style 机械读数与亲自视觉检查；其他 provider 逐字不变；负控制红/恢复绿两臂齐备；typecheck 与单文件 vitest 实跑通过。**授权确认不作为前置条件**，但来源与归属记录必须落地。仅「组件渲染出一个 SVG」不算达成。

## Touches

- src/shared/ui/logos/CodebuddyLogo.tsx
- src/shared/ui/logos/codebuddy-official.svg (new)（SVG 分支与 PNG 回退二选一）
- src/shared/ui/logos/codebuddy-official.png (new)（实际选用：PNG 回退分支，二进制与 vendor icon.png 逐字节相同）
- src/shared/tests/codebuddyDescriptorLogo.test.tsx (new)
- src/shared/tests/codebuddy-descriptor.test.tsx
- docs/evidence/gap-codebuddy-official-logo.json (new)
- tmp/codebuddy-official-logo-light-small.png (new)
- tmp/codebuddy-official-logo-dark-small.png (new)
- tmp/codebuddy-official-logo-light-large.png (new)
- tmp/codebuddy-official-logo-dark-large.png (new)
- server/modules/providers/tests/claude-resident-permissions.test.ts（非 logo 代码：cherry-pick 兄弟任务同源修复 `ed1654bff` 的 AC9 控制面腿 session-row 种子，解除全套 suite 的 240s silence watchdog 挂起；仅测试、不改产品代码与断言）
- tasks/gap-codebuddy-official-logo.md (self)

## ADR-007 dark-axis

该轴仍暗,理由:本任务只新增一个叶子 UI 资产并重写一个叶子组件，未改变模块/包关系，archguard 轴无可测增量。

## Evidence

### 2026-12-11（本轮续做：解除 suite 挂起后重跑 AC5）

- **上一轮 exited-not-landed 真因**（读 `.quay/fan-in-suite-gap-codebuddy-official-logo~wk-prod-anchor~1796959100023-727e77.log`）：全套 suite 584 个文件中完成 583 个，只剩 `server/modules/providers/tests/claude-resident-permissions.test.ts` 挂起，没有 `.res`；该文件内部 test 2（AC9 控制面腿）在 `initializeDatabase()` 之后停住，进程空转，最终触发 240s silence watchdog（`suite-watchdog: ABORT guard=silence reason=hung threshold_ms=240000 elapsed_ms=406113 silent_ms=241254`），判 `SUITE-INCOMPLETE`。
- **隔离复现**（单文件有界，非全量）：`timeout 120 env TSX_TSCONFIG_PATH=server/tsconfig.json node --import tsx --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/providers/tests/claude-resident-permissions.test.ts` → 稳定复现挂起，尾部为 `Promise resolution is still pending but the event loop has already resolved`；排除「纯负载偶发」，确认为确定性挂起。
- **根因（与兄弟任务同源）**：`8646ec7e0` 让 `assertSessionAccess` 对缺失 session 行 fail-closed；该 AC9 腿假设「无需 session 行」，于是 `answerApproval` 返回 FORBIDDEN，`resolveToolApproval` 从未被调用，requiresInteraction 的停泊 `canUseTool` promise 永不 settle。
- **修复**：cherry-pick 兄弟任务 `gap-ac237-restore-host-listing-without-session-rows` 分支上的同源修复 `ed1654bff`（`test(providers): seed the control-plane leg's session row so the parked approval settles`）→ 本分支 `18da9990e`。只种一行非 DSH session，不改产品代码、不改断言。
- **修复后隔离实跑**：同上命令 exit 0，`tests 2 / pass 2 / fail 0 / cancelled 0`，`duration_ms=2542`（该文件 duration baseline 为 1544ms，已回到正常量级）。

### AC5（本轮重跑，develop 合并之后）

- `npm run typecheck` → exit 0（`tsc --noEmit` client + server + scripts 三段均过）。
- `npx vitest run src/shared/tests/codebuddy-descriptor.test.tsx` → exit 0，`Test Files 1 passed (1)`，`Tests 7 passed (7)`，duration 984ms。

### 资产与浏览器矩阵（上一轮已取证，本轮未改实现）

- `docs/evidence/gap-codebuddy-official-logo.json`：资产 provenance（`vendor/assets/icon.png` 150×150、SHA256 `3628c1…b314`、retrievedAt 2026-12-11、PNG 回退分支）、浅/暗主题小/大尺寸浏览器结构化读数与截图。
- 实现 commit：`898f5c421 codebuddy: render the vendor's official mark`；suite 解阻 commit：`18da9990e`。

## Blocker

**2026-12-11T05:02:35.030Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-addressable.test.ts:   AssertionError [ERR_ASSERTION]: the app must publish the address the process registered, and the process must have registered one (snapshot=null registry=null registryNameSource=null providerSessionId=null)
- run_id：wk-prod-anchor
- session_id：1efe3572-a3fd-4502-a36d-cba28e49930d
