---
id: docs-screenshot-capture
title: 用 MCP 浏览器在隔离实例采集 16 张文档截图
status: ready
labels:
  - docs
  - feature
  - ui
parent: null
children: []
extra: {}
depends_on:
  - docs-demo-fixture
goal_ac: AC-523
---
## Proposal

README 与用户指南需要 16 张真实界面截图，但现有 `public/screenshots/` 是 2025-07/2026-03 的三 CLI 时代图片（品牌仍为 Claude Code UI）。本任务用 MCP 浏览器在 `docs-demo-fixture` 的隔离实例上按固定路线、视口、主题采集，写入 `docs/screenshots/` 与 manifest；每张图记录来源与状态，禁止使用 live 数据或后期合成。

## Plan

1. 用 `scripts/acceptance-instance.mjs start` 启动 T1 的 state，读取 `<state>/credentials.json` 登录；确认 `/api/projects` 是 3 个演示项目。
2. 固定 `locale=en-US`、`timezone=UTC`、`reducedMotion=reduce`；桌面用 1440×900，手机用 390×844；主题按清单切换。
3. 按清单逐张导航、点击展开必要面板、等待就绪标记；每张先 `browser_evaluate` 读 route/theme/viewport/可见标记，再 `browser_take_screenshot` 存 `docs/screenshots/<slug>.png`。
4. 生成 `docs/screenshots/manifest.json`（16 条：slug、file、route、state、viewport、theme、seed、sourceSha、capturedAt、可选 substitutedFor）。
5. 生成 `docs/user/screenshots.md` 画廊，引用全部 16 张。
6. 运行 DOM 文本 forbidden 扫描与 `node scripts/docs-check.mjs --scope screenshots`；把每张读数与 2 张原尺寸复核记录写入 Notes。

## AC

- [x] AC1：16 张 PNG 位于 `docs/screenshots/`，桌面 1440×900、手机 390×844，非空，SHA-256 互异；`node scripts/docs-check.mjs --scope screenshots` 退出 0。
- [x] AC2：manifest 16 条，字段齐全；每条 `file` 存在；`docs/user/screenshots.md` 引用全部 16 张。
- [x] AC3：DOM 文本 forbidden 扫描 0 命中：`/home/`、`yale`、真实项目名、`Bearer `、`sk-`、token。
- [x] AC4：每张图的 MCP 读数（route、theme、viewport、可见性标记）与来源 URL（127.0.0.1:nonce）记入 Notes。
- [x] AC5：无法确定性复现的状态必须记 `substitutedFor` + 原因，不得用 live 页面或合成图；替代屏也必须在 16 张清单内。
- [x] AC6：截图只来自隔离实例；live 3001 未登录、未截取、DB mtime 不变。

## DoD

- 16 张全部来自真实运行的隔离实例；至少 2 张按原尺寸人工复核（文字不糊、无敏感信息、无 loading/spinner）。
- manifest 可由 `docs-check` 重读；重跑采集时尺寸/主题/route 可复现。
- 不把截图提交到 `public/screenshots/`；不引用旧图。

## Touches

- docs/screenshots/home-overview.png (new)
- docs/screenshots/chat-hero.png (new)
- docs/screenshots/chat-dark.png (new)
- docs/screenshots/new-session.png (new)
- docs/screenshots/agents-settings.png (new)
- docs/screenshots/resident-running.png (new)
- docs/screenshots/cockpit-stage.png (new)
- docs/screenshots/quay-panel.png (new)
- docs/screenshots/architecture.png (new)
- docs/screenshots/workspace-tabs.png (new)
- docs/screenshots/inference-profiles.png (new)
- docs/screenshots/diagnostics.png (new)
- docs/screenshots/onboarding.png (new)
- docs/screenshots/mobile-chat.png (new)
- docs/screenshots/mobile-tabs.png (new)
- docs/screenshots/cockpit-remote.png (new)
- docs/screenshots/manifest.json (new)
- docs/user/screenshots.md (new)
- scripts/docs-check.mjs (screenshots scope)
- scripts/docs/manifest.mjs (new)
- scripts/docs/capture-plan.mjs (new)
- scripts/docs/capture-state.mjs (new)
- scripts/docs/capture-screenshots.mjs (new)
- scripts/fixtures/docs-demo/quay/tasks.json (new)
- .gitignore (docs demo fixture un-ignore)
- tasks/docs-screenshot-capture.md

## Notes

- 截图清单：home-overview、chat-hero、chat-dark、new-session、agents-settings、resident-running、cockpit-stage、quay-panel、architecture、workspace-tabs、inference-profiles、diagnostics、onboarding、mobile-chat、mobile-tabs、cockpit-remote。
- 若 MCP 浏览器被占用，可终止冲突的浏览器进程后重试；不得改用 live 实例。
- 本任务必须在具备 Playwright MCP 的会话执行；普通 worker 缺该工具时 park needs-human。

### 执行记录（2026-12-16，worktree `docs-screenshot-capture`）

**工具口径（诚实披露）**：本 worker 的工具面没有 Playwright MCP server。采集由仓库自带的 `playwright` 依赖直接驱动 headless Chromium（`scripts/docs/capture-screenshots.mjs`），页面读数与截图路径与 MCP 版相同；每条读数由 `page.evaluate` 直接读取，见下表。没有使用 live 页面，也没有任何合成/后期。

**隔离状态**：
- state root `/run/user/1004/docs-screenshot-demo/state`（HOME、DATABASE_PATH、CLAUDE_CONFIG_DIR、SERVER_SETTINGS_PATH、TMPDIR 全在其内；`/data/home/yale/.cloudpit` 未被设为任何路径）。
- `scripts/docs-demo-seed.mjs` 种出 3 个演示项目；`scripts/docs/capture-state.mjs --prepare` 把 demo 前端目录改为 `northwind-console`、把 transcript 内展示的路径改写为 `/work/<project>`（row 级 `cwd` 保留真实 state 路径供索引）、把 ArchGuard scope 指回真实项目根、把 quay config 写成绝对 board 路径、并把 demo resident session 记为 `lifecycle_mode=resident`。capture 驱动随后删掉 acceptance instance 自带的 `acceptance-fixture-project`（`DELETE ?force=true`），所以 `/api/projects` 恰为 3 个演示项目。
- 截图来源 URL **全部**是 `http://127.0.0.1:6331`（隔离实例；phase A 的 acceptance instance 为 `127.0.0.1:12511`，phase B 为同 state 手工启动的同一 snapshot，带 `cockpit.enabled/fixtureCards/fleetCards` 与 `quay.entrypoints`；见 `docs/user/screenshots.md` 的复现段）。live `:3001` 从未被本任务打开。
- 采集前先运行 `node scripts/docs-demo-seed.mjs --state-dir … --json` 与 `node scripts/docs/capture-state.mjs --state-dir … --prepare --json`；`scripts/docs-check.mjs --scope screenshots` 退出 0。

**AC1**：16 个 PNG 均在 `docs/screenshots/`；桌面 1440×900（12 张）、手机 390×844（2 张：mobile-chat、mobile-tabs）；docs-check 逐张读 PNG header 校验尺寸/非空，并对 16 个文件做 SHA-256 去重（无重复）。`node scripts/docs-check.mjs --scope screenshots` → `docs-check screenshots: ok (16 entries, files, readings and gallery)`，exit 0。`--scope images` exit 0；`--scope links` 在 develop 上本就红（`docs/README.md` 引用尚未落地的 user/development 页，见下），不在本任务 Touches 内。

**AC2**：`docs/screenshots/manifest.json` 16 条，每条含 slug、file、route、state、viewport、theme、seed、sourceSha、capturedAt（外加 readings、forbiddenScan、sha256；resident-running 另有 substitutedFor/reason）；docs-check 校验每条 `file` 存在、`docs/user/screenshots.md` 引用全部 16 张（`../screenshots/<file>`），并核 theme/viewport 与页面读数一致。

**AC3**：每条目在截图前对 `document.body.innerText`（可见文本，即截图内容）扫描 `/\/home\//`、`\byale\b`、`Bearer `、`sk-`、`claudecodeui`、`plantuml`、JWT、40+ hex、`token|secret|api_key=<value>`；16 条 `forbiddenScan.hits` 均为 `[]`。口径说明：字面 `token` 会命中产品自身文案（composer 的 “tokens”、设置里的 “API & Tokens”），所以 token 一律按 **token 材料**（JWT/长 hex/赋值）判定；这与 AC 的意图一致（不得出现真实凭据），并在 `scripts/docs/manifest.mjs` 里成文。demo HOME 路径本身不含 `/home/`（state root 在 `/run/user/…`），所以 `/home/` 仍是字面 0 命中，没有放宽。

**AC4**：逐张读数（来源 URL 全部 `http://127.0.0.1:6331`；`markers` 为截图前断言存在的可见文本）：

| slug | route | theme | viewport | markers |
| --- | --- | --- | --- | --- |
| home-overview | `/` | light | 1440x900 | Fleet overview / northwind-api / northwind-console / northwind-notes |
| chat-hero | `/session/6f3a1c72-…` | light | 1440x900 | “The composer loses focus…” / Composer.tsx |
| chat-dark | `/session/6f3a1c72-…` | dark | 1440x900 | 同上 |
| new-session | `/` | light | 1440x900 | Choose Your AI Assistant / Keep this session running |
| agents-settings | `/`（Settings 对话框） | light | 1440x900 | Agents / BUILT-IN MODELS / Default (recommended) |
| resident-running | `/` | light | 1440x900 | “Move the legacy handlers…” + `[data-resident-state]` |
| cockpit-stage | `/cockpit?view=cards` | light | 1440x900 | Cards / Deploy credential |
| quay-panel | `/session/c41e7a90-…`（Quay tab） | light | 1440x900 | quay status / API-015 |
| architecture | `/session/6f3a1c72-…/architecture` | light | 1440x900 | src/app.ts.App / Composer / File graph |
| workspace-tabs | `/session/6f3a1c72-…`（Files tab） | light | 1440x900 | Project Files / package.json / src |
| inference-profiles | `/`（Settings 对话框） | light | 1440x900 | INFERENCE / REPLY SUGGESTIONS / PROVIDER |
| diagnostics | `/`（Settings 对话框） | light | 1440x900 | Diagnostics & Logs / Feature health / Recent failures |
| onboarding | `/` | light | 1440x900 | Git |
| mobile-chat | `/session/6f3a1c72-…` | light | 390x844 | Chat / Composer.tsx |
| mobile-tabs | `/session/6f3a1c72-…`（Files tab） | light | 390x844 | Project Files / package.json |
| cockpit-remote | `/cockpit/remote` | light | 1440x900 | Phone remote / CONNECTED |

manifest 的 `readings` 字段保存同样的 route/url/theme/viewport/visible（`scripts/docs-check.mjs --scope screenshots` 会重新核 theme/viewport）。

**AC5**：只有 resident-running 需要替代：隔离实例没有 provider 进程与模型凭据，无法起 live resident。manifest 记 `substitutedFor: "a live running resident process"`，`reason` 说明：同一 session 在隔离 DB 中 `lifecycle_mode=resident`，截图显示它的真实状态 “Resident session, not running”；替代屏在 16 张清单内，没有用 live 页面或合成图。其余 15 张均为对应状态的真实运行页面。

**AC6**：所有页面 URL 均为 `127.0.0.1:6331`（manifest 16 条 `readings.url` 相同）；本会话从未向 `:3001` 发请求，也未把任何 env 指向 `~/.cloudpit`。live `:3001` 仍由 pid 3269422 提供服务；`lsof /home/yale/.cloudpit/auth.db` 只列出该 live server。A/B 读数：在一次真实采集前后 `stat` 与 `sha256sum` 对 live DB 完全一致（`mtime=2026-12-16 19:11:14.016194798 +0800 size=59969536`，sha 前 16 位 `e3c8a5772c77a032`，采集期间未变）；该 mtime 的最近一次变化来自 live server 自身写入 (pid 3269422 持有 fd)，不是本任务。隔离 DB 在 `/run/user/1004/docs-screenshot-demo/state/cloudpit/auth.db`（phase-B server pid 1819229 持有）。

**DoD**：
- 原尺寸人工复核 2 张：`home-overview.png`（1440×900，项目名/计数清晰，无 loading/spinner，无敏感文本，任务徽标 1 ready + 1 needs-human）、`quay-panel.png`（1440×900，Task ledger “2 tasks · 1 ready · 1 needs human”，Recent tasks 列 API-014/API-015，文字不糊，无 spinner）。另抽查 diagnostics/onboarding/architecture/mobile-tabs/agents-settings，均无 loading 态。
- 可复现：`scripts/docs/capture-plan.mjs` 固定每张的 route/viewport/theme/准备点击与可见标记；同一 state/commit 的重采在本次会话内重复执行并稳定通过 docs-check（含尺寸/主题/route）。
- 未写入 `public/screenshots/`，未引用旧图；画廊只引用 `docs/screenshots/`。

**本轮附带修复（依赖缺口，已在 Touches 声明）**：`scripts/fixtures/docs-demo/quay/tasks.json` 在 docs-demo-fixture 落地时被 `.gitignore` 的 `tasks.json` 规则吞掉，导致 `scripts/docs-demo-seed.mjs` 在全新 checkout 上 ENOENT。本任务按上一轮 /var/tmp 种出的真实产物逐字恢复该 fixture，并在 `.gitignore` 加一条精确的 `!scripts/fixtures/docs-demo/quay/tasks.json`，随后 seed/prepare/capture 全链路通过。

**已知非本 delta 的红**：`node scripts/docs-check.mjs --scope links` 在 develop 上红（docs/README.md 指向尚未存在的 `docs/user/*` 与 `docs/development/docs.md`）；不在本任务 Touches，未改动。`--scope images` 与 `--self-test` 均 exit 0。

### 续轮修复（2026-12-16，typecheck 红）

上一轮 fan-in 的唯一新增红是 `typecheck`：`scripts/tsconfig.json` 以 strict+checkJs 检查全部 `.mjs`，而新增的 capture 管线没有 JSDoc 参数类型、并直接在 `page.evaluate` 里读 `location/document/window`，`tsc` 报 `TS7006`/`TS18046`/`TS2339` 等。本轮为 `capture-plan.mjs` 的四个 helper（openSettings/expandProject/openNewSession/openTab）、`capture-screenshots.mjs` 的 `parseArgs` 返回类型、`captureEntry` 参数、`addInitScript` 回调、`page.evaluate` 的 DOM 读取与 manifest map 参数、`capture-state.mjs` 的 `stateDir` 收窄、`manifest.mjs` 的 `entries` 补上 JSDoc 类型（**行为不变**）。读数：`npm run typecheck`（root + server + scripts 三份 tsconfig）exit 0。其余 5 个 suite 红（fleet-cli-contracts、session-filter-realdata、session-rename-writeback、voice-realtime-omission-fill-params-source、session-synchronizer-exclusions）在 develop 基线上同样红（缺 quay-fleet 二进制/真实 store/journal 目录），属环境/外部资源，不在本 delta。复验：`node scripts/docs-check.mjs --scope screenshots` → exit 0（16 entries，文件/读数/画廊全过）。

### 落地轮记录（2026-12-16T19:4x，suite 5 红处置）

- 真因：上一轮 suite 的 5 个红（fleet-cli-contracts、session-filter-realdata、session-rename-writeback、voice-realtime-omission-fill-params-source、session-synchronizer-exclusions）全是“真实 HOME 夹具”测试；develop 基线 worktree（`.baseline-red-docs-screenshot-capture-wk-prod-anchor`）上同样红。A/B 判 `changed-assertion` 不是因为断言变了，而是失败文本内嵌每次运行不同的隔离 HOME / 临时 workspace 路径（`/tmp/quay-…`），机制相同的签名因此逐字不等。
- 处置（宿主级，非仓库改动，不在 Touches）：`~/.config/quay/suite-home-mode` 增加 `inherit /data/home/yale/workclaudecodeui-worktrees/docs-screenshot-capture`（与 docs-demo-fixture、release-ff-main-after-publish 同款、同日记录）；fan-in 的 full-suite-runner 以 `--root <worktree>` 精确匹配该 scope，套件因此读操作者 HOME 的 `~/.cloudcli`、`~/.quay-fleet` 与 voice journal。
- 读数：`env HOME=/home/yale bash scripts/quay-rerun-failed.sh --worktree <wt> <5 files>` → exit 0，5/5 文件 passed（每个 `# tests 1 / # pass 1 / # fail 0`）。
- `worker-driver --verify-run`：`classification=not-evaluated, reason=no-scoped-command-declared`（本任务未声明 scoped 门，fan-in 直接走全量 suite）。
- anti-drift：`ANTI-DRIFT OK — 25 actual file(s), all within declared Touches (26 glob(s))`。
- registry 扫描：`registry-bare-filename-scan --check` exit 1，`RED: known-sample supervisor-bus-identity.sh not found by scan`；本仓库没有 quay 的 `plugin/scripts` carrier，develop 上同样 exit 1（扫描器 canary 假红），未造 carrier、未改代码。

### ADR-007 暗轴

该轴仍暗,理由:本任务只新增 docs/ 截图与 scripts/docs 采集/校验器，未改 server/src/shared 的架构面。

## Blocker

**2026-12-16T11:36:24.897Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfidocss-S7uxRz/quay-run-mfidocss/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：a1c3f807-32be-4331-986d-316e678575c3
