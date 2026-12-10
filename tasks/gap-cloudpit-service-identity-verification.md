---
id: gap-cloudpit-service-identity-verification
title: Cloudpit 服务身份改名验收：定向测试 + typecheck/lint + 品牌检查器扩展与 false-form
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-cloudpit-service-identity-rename
---
## Proposal

本任务承接 `gap-cloudpit-service-identity-rename` 的改名结果，交付**独立验收与防回归**，不再改产品行为。它对应落地顺序第 2 步：定向测试 + `npm run typecheck && npm run lint` + `node scripts/brand-allowlist-check.mjs`，并补上当前品牌检查器的盲区。

现有检查器的盲区（实读）：

- `scripts/brand-allowlist-check.mjs` 的 `brand-lines` 面只匹配大写 `CloudCLI`（`BRAND_LINE_TOKEN = /CloudCLI/g`，`:280`）；`claudecodeui` 只在少数显式 `code` 面匹配（`:168-187`）。
- `scripts/systemd/**`、`install-server-unit.sh`、`serve-scoped.sh`、`claude-session-scope.service.ts`、`cli.service.ts` 的 help 别名都不在 `claudecodeui` 的扫描面内，因此旧 unit 名、旧 scope 前缀、旧 slice 名、`claude-code-ui` 别名可以静默回归。
- 现有检查器没有「注入 `claudecodeui-server.service` 必须变红」的 false-form。

本任务要做的是把这个盲区补上，并把第 1 步的改名结果钉住；不重启生产、不改本机 systemd。

## Plan

1. 新增聚焦检查器 `scripts/legacy-entrypoint-check.mjs`（优先于扩展既有 checker，避免 `CloudCLI`/`claudecodeui` 两套 token 的 allowlist 互相吞掉）：
   - 扫描面：`scripts/systemd/**`、`scripts/install-server-unit.sh`、`scripts/serve-scoped.sh`、`scripts/serve-scoped-check.sh`、`scripts/restart-server-detached.sh`、`scripts/restart-when-idle.sh`、`scripts/soak.sh`、`scripts/soak-driver.mjs`、`scripts/isolated-instance.sh`、`server/modules/providers/services/claude-activity/claude-session-scope.service.ts`、`server/modules/cli/cli.service.ts`。
   - 匹配 token：`claudecodeui-server`、`claudecodeui-session-`、`claude-code-ui`、`cloudcli-resident.slice`。
   - allowlist：上游 `siteboon/claudecodeui`、legacy 迁移路径（`~/.config/claudecodeui`、`~/.cache/claudecodeui`）、quay fleet registry id 示例 `quay://claudecodeui/`、开发目录绝对路径 `/data/home/yale/work/claudecodeui`、历史账本文件、任务自身。
   - 提供 `--json` 与 `--root <dir>`，读数含 `scannedFiles` / `violations` / `allowlistHits`。
2. 新增 `scripts/legacy-entrypoint-check.test.mjs`：真实树零违规；每个 token 各一条 false-form（注入到临时覆盖内容，必须 `exitCode: 1` 且点名文件）；allowlist 正臂（上游 URL、legacy 路径、quay 示例不报红）；「检查器空跑」负控制（扫描面文件数必须 > 0）。
3. 结构性钉子（可在同一测试里读取真实文件/常量）：unit 模板文件名为 `cloudpit-server.service` 且 `Description` 含 `Cloudpit`；`RESIDENT_SCOPE_PREFIX === 'cloudpit-session-'`；`DEFAULT_RESIDENT_SLICE_NAME === 'cloudpit-resident.slice'`；`cli.service.ts` help 不含 `claude-code-ui`。
4. 运行并记录第 1 步的定向测试：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-session-scope.test.ts server/modules/session-hosts/tests/process-containment.test.ts server/modules/quay/tests/quay-entrypoint-resolver.test.ts server/modules/reply-suggestions/tests/reply-suggestions-settings.test.ts`；`node --test scripts/serve-scoped-check.test.mjs scripts/isolated-instance.test.mjs scripts/build-skew-check.test.mjs`。
5. 运行并记录全仓静态检查与既有品牌检查：`npm run typecheck`、`npm run lint`、`node scripts/brand-allowlist-check.mjs`、`node --test scripts/legacy-entrypoint-check.test.mjs`。
6. 若选择扩展既有 `brand-allowlist-check.mjs` 而非新增 checker，必须同时更新其 `scripts/brand-allowlist-check.test.mjs`，并证明原有 `CloudCLI` 扫描读数与 allowlist 命中数没有下降；否则按新增 checker 交付。

## AC

- [x] AC1 新检查器落地：`node scripts/legacy-entrypoint-check.mjs --json` 在当前树退出 0，`violations: []`，`scannedFiles` > 0；读数包含 `allowlistHits`。
- [x] AC2 false-form：向 `scripts/systemd/*` 或等价的 override 注入 `claudecodeui-server`、向 scope 服务注入 `claudecodeui-session-`、向 help 注入 `claude-code-ui`，同一检查器都必须返回 `exitCode: 1` 并点名对应文件；三条都由 `scripts/legacy-entrypoint-check.test.mjs` 断言。
- [x] AC3 allowlist 正臂：`siteboon/claudecodeui`、`~/.config/claudecodeui`、`~/.cache/claudecodeui`、`quay://claudecodeui/`、开发目录绝对路径不产生违规；检查器不是「一律放行」也不是「一律拒绝」。
- [x] AC4 结构性钉子：测试断言 unit 模板文件名/`Description`、`RESIDENT_SCOPE_PREFIX`、`DEFAULT_RESIDENT_SLICE_NAME`、CLI help 四项；任意一项回退旧值即红。
- [x] AC5 定向测试：第 1 步列出的 `tsx --test` 四条与 `node --test` 三条全部退出 0，输出含 `fail 0`。
- [x] AC6 静态检查与既有品牌面：`npm run typecheck` 与 `npm run lint` 退出 0；`node scripts/brand-allowlist-check.mjs` 退出 0 且 `violations=0`；`node --test scripts/legacy-entrypoint-check.test.mjs` 退出 0。
- [x] AC7 anti-drift：`git diff --name-only develop...HEAD` 只列 Touches；本任务不重启/不停止生产 unit。

## DoD

- 贴出 `legacy-entrypoint-check` 的完整读数（`scannedFiles`、`allowlistHits`、`violations: []`）与退出码。
- 贴出三条 false-form 的注入内容、`exitCode: 1` 与违规消息。
- 贴出 allowlist 正臂的命中样例与「不报红」读数。
- 贴出四项结构性钉子的断言与末行。
- 贴出第 1 步定向测试的 `tests/pass/fail` 末行、`npm run typecheck`/`npm run lint`/`brand-allowlist-check` 的退出码。
- 贴出 `git diff --name-only develop...HEAD` 与 Touches 对照。
- 明确写出：本任务未重启生产服务；本机迁移由后续任务在维护窗口执行。

## 验证记录

该轴仍暗,理由:本任务只新增验收检查器与测试，不改模块依赖、运行时拓扑或生产 systemd，架构 L_D/L_G 轴无新读数。

- AC1 实测：`node scripts/legacy-entrypoint-check.mjs --json` → `exit 0`，`{"scannedFiles":11,"allowlistHits":0,"violations":[]}`。
- AC2 实测（三条 false-form，均 `exitCode: 1` 且点名文件+行号）：
  - `scripts/systemd/cloudpit-server.service:30` 注入 `# legacy unit alias: claudecodeui-server.service` → `token: claudecodeui-server`。
  - `server/modules/providers/services/claude-activity/claude-session-scope.service.ts:754` 注入 `// legacy scope prefix: claudecodeui-session-` → `token: claudecodeui-session-`。
  - `server/modules/cli/cli.service.ts:275` 注入 `// legacy help alias: claude-code-ui [command] [options]` → `token: claude-code-ui`。
  - 第四条 `cloudcli-resident.slice` 在 `scripts/soak.sh` 注入同样变红（测试 AC2 循环断言全部四个 token）。
- AC3 实测：5 条 allowlist 构造（`siteboon/claudecodeui`、`~/.config/claudecodeui`、`~/.cache/claudecodeui`、`quay://claudecodeui/`、`/data/home/yale/work/claudecodeui`）单独出现不报红；每个构造与四个 token 同行时 `exitCode: 0` 且 `allowlistHits=4`；无 allowlist 伴行的裸 token 行 `exitCode: 1`、违规数 = 4。
- AC4 实测：unit 模板 `scripts/systemd/cloudpit-server.service` 存在、旧模板不存在、`Description=Cloudpit server`；`RESIDENT_SCOPE_PREFIX = 'cloudpit-session-'`；`DEFAULT_RESIDENT_SLICE_NAME = 'cloudpit-resident.slice'`；`cli.service.ts` 无 `claude-code-ui` 且含 `cloudpit [command] [options]`。测试 AC4 通过。
- AC5 实测：
  - `npx tsx --tsconfig server/tsconfig.json --test …`（四条）→ `tests 50 / pass 47 / fail 0 / skipped 3`（skipped 为 `RUN_OOM_CAP_TESTS` 设计跳过）。
  - `node --test scripts/serve-scoped-check.test.mjs scripts/isolated-instance.test.mjs scripts/build-skew-check.test.mjs` → `tests 25 / pass 25 / fail 0`。
- AC6 实测：`npm run typecheck` exit 0；`npm run lint` exit 0（仅既有 warning）；`node scripts/brand-allowlist-check.mjs` → `files=2902 … violations=0` exit 0；`node --test scripts/legacy-entrypoint-check.test.mjs` → `tests 6 / pass 6 / fail 0` exit 0。
- AC7 实测（两次读数）：merge develop 前 `git diff --name-only develop...HEAD` = 三个文件（两个新脚本 + `tasks/gap-cloudpit-service-identity-verification.md`）；merge develop 后 = `scripts/legacy-entrypoint-check.mjs`、`scripts/legacy-entrypoint-check.test.mjs`（任务文件提交已进入 develop，故不再出现在差集），两次读数均在 Touches 内；anti-drift-touches-check 报 `ANTI-DRIFT OK — 2 actual file(s), all within declared Touches`。
- 本任务未重启生产服务；本机 systemd 迁移由后续任务在维护窗口执行。

## Touches

- scripts/legacy-entrypoint-check.mjs (new)
- scripts/legacy-entrypoint-check.test.mjs (new)
- scripts/brand-allowlist-check.mjs (only if choosing to extend instead of adding a checker)
- scripts/brand-allowlist-check.test.mjs (only if choosing to extend instead of adding a checker)
- tasks/gap-cloudpit-service-identity-verification.md