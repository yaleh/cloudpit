---
id: gap-screenshots-restore-isolated-16
title: 恢复 AC-523：截图 manifest 回到 16 张隔离实例采集，非隔离来源改由 docs-check 判红
status: ready
labels:
  - gap
  - defect
  - docs
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-523
---
## Proposal

<!-- dedup-ref --> 本条是 GOAL-065 / AC-523 的补洞任务。机制去重：按 `goal_ac: AC-523` 命中的 `docs-screenshot-capture` 与 `gap-screenshot-manifest-shots-key` 都已是 `done`；todo/ready/needs-human 集合为空。`task-granularity-advice` 对本任务 Touches 报 `peers=[]`、`mentions=[]`，无在飞任务在同一批文件上施工。

**为什么上一轮的修复没有成立（判据 NOW 仍为 FALSE，2026-12-22 直接复跑）**：AC-523 判据原文 exit 1 —— `Error: expected 16 shots, got 18`。`58b9239a9`（recapture the 16 screenshots for v3.3.0）时 manifest 仍是 16 条、全部 `readings.url=http://127.0.0.1:28731`、14×1440×900 + 2×390×844；本轮从 git blob 逐张实算：尺寸合规、16 个 SHA-256 互异、与 manifest 的 `sha256` 16/16 相等，即上一轮的证据当时是真的。之后的 `8887ab093 docs: publish live product screenshots` 把图库扩成 18 条：新增 `input-history`、`provider-sessions` 两张 live 采集，把 `home-overview`/`chat-hero` 改成 1440×1000，并把 `chat-dark`/`resident-running`/`quay-panel` 改成从 live `:3001` 的 `playwright-local` 采集；`75608dfee` 又把这套 18 条混合图库修到 pipeline 自洽。于是 `docs-check` 绿，而 AC-523 红：条数 18≠16、两张 viewport 越界、5 条 provenance 不再是隔离实例。

**这是越界回归，不是 AC 定义过期**：GOAL-065 非目标原文写明「不截 live 3001，不使用真实用户数据；不伪造无法复现的界面状态」；AC-522 origin 同样写「live 实例含真实项目/会话，不能作为截图源」；`gap-github-repo-metadata-and-security` 已把「现有 16 个截图清单是固定集合」当约束。8887ab093 同时夹带了两处与截图无关的指南正文改进（`quay.md` 的 LOOP PULSE 描述、`resident-sessions.md` 的 idle timeout），所以本任务不做整提交 revert，只按 slug 回退截图与图库层，保留这些正文改进。若产品现在确实要以 live 采集为主，那需要人类显式 supersede AC-522/AC-523 并改写 goal 非目标（执行者不得自行放宽验收定义）；本任务按 AC 原文恢复。

**做法**：把 manifest 恢复到 16 个固定 slug（与 `scripts/docs/manifest.mjs` 的 `SCREENSHOT_SLUGS` 同源），删掉两张新增 live 图及其 gallery/指南引用；被改成 live 或 1440×1000 的 5 张 PNG 由隔离 acceptance 实例重采（`scripts/docs/capture-screenshots.mjs`；`scripts/docs/capture-plan.mjs` 恢复为 58b9239a9 的隔离 prepare/marker 定义，`resident-running` 保留既有 `substitutedFor` + `reason`，不伪造 running 进程）。manifest 每条显式写 `origin: "isolated-demo"`，并把 `SCREENSHOT_ORIGINS` 收窄为只有 `isolated-demo`、`VIEWPORTS` 只留 `desktop 1440×900` / `mobile 390×844`、`origin` 升为必填：非隔离来源从「可选项」变成 `docs-check` 红，未来再 publish live 会当场失败而不是悄悄覆盖判据。`docs/development/docs.md` 的「18 screenshots」与 live 刷新步骤同步收回 16。

## AC

- [x] AC1：逐字运行 AC-523 判据原文 exit 0 —— `node -e "const fs=require('fs'),crypto=require('crypto');const m=JSON.parse(fs.readFileSync('docs/screenshots/manifest.json','utf8'));const shots=m.shots||m;if(shots.length!==16)throw new Error('expected 16 shots, got '+shots.length);const hashes=new Set();for(const s of shots){const p=s.file;if(!fs.existsSync(p))throw new Error('missing '+p);const b=fs.readFileSync(p);if(b.length<10000)throw new Error('too small '+p);const w=b.readUInt32BE(16),h=b.readUInt32BE(20);if(!((w===1440&&h===900)||(w===390&&h===844)))throw new Error(p+' bad size '+w+'x'+h);const d=crypto.createHash('sha256').update(b).digest('hex');if(hashes.has(d))throw new Error('duplicate '+p);hashes.add(d)}"`。
- [x] AC2：`node -e` provenance 断言 exit 0：16 条每条 `origin==='isolated-demo'`、`readings.url` 命中 `^http://127\.0\.0\.1:\d+$`、`viewport` ∈ {1440×900, 390×844}、`route`/`theme`/`seed`/`sourceSha`/`capturedAt` 非空、`forbiddenScan.hits` 全为 0；带 `substitutedFor` 的条目必须同时带非空 `reason`。
- [x] AC3：`docs/screenshots/input-history.png`、`docs/screenshots/provider-sessions.png` 不存在；`git ls-files 'docs/screenshots/*.png'` 恰为 17 条（16 gallery + 非图库资产 `docs/screenshots/social-preview.png`，后者不得删除）；`docs/user/screenshots.md` 的图片引用集合与 manifest 的 16 个 `file` 完全相等；`grep -rn 'input-history.png\|provider-sessions.png' docs/` 输出为空。
- [x] AC4：`node scripts/docs-check.mjs --scope screenshots` exit 0（16 entries, files, readings and gallery）；负臂可复现：同一临时副本把一条 entry 的 `origin` 改成 `running-instance` 后，validator finding 含该 slug 且含 `invalid-origin:running-instance`，CLI 非零退出；把 viewport 改成 1440×1000 同样非零。
- [x] AC5：机制收窄可读：`node -e` 断言 `SCREENSHOT_SLUGS.length===16`、`VIEWPORTS` 无 `liveDesktop`（或任何 1440×1000 键）、`SCREENSHOT_ORIGINS` 只含 `isolated-demo`，exit 0；`docs/development/docs.md` 的截图章节不再出现 18 张与 live 刷新步骤（`grep -n 'live entry\|running-instance\|18 screenshots' docs/development/docs.md` 在截图相关行无命中）。
- [x] AC6：`node scripts/docs-check.mjs --self-test` exit 0；`git diff --name-only develop...HEAD` 的每个文件都在 `## Touches` 内，且 `git diff --name-only develop...HEAD -- src server` 为空。

## DoD

- 5 张受影响 PNG（`home-overview`、`chat-hero`、`chat-dark`、`resident-running`、`quay-panel`）由真实隔离 acceptance 实例重采：`scripts/acceptance-instance.mjs start` + 私有 state + `scripts/docs/capture-screenshots.mjs`；Notes 记录实例 URL、state 路径、buildSha 与 per-slug 的 `readings.visible`。若某状态无法确定性复现，按 AC origin 记 `substitutedFor` + `reason`，不得用 live `:3001` 像素，也不得把 live 项目名写进 manifest。
- manifest 由既有 producer 写出（`buildManifest` / capture pipeline），`shots` 与 `screenshots` 两条键同源且 16 条，16 个文件与 16 条 entry 一一对应，不手工分叉。
- 回归门真的会红：AC4 负臂的实际 stdout 与退出码贴进 Evidence；收尾在干净树上复跑 AC1、AC4 正臂与 `docs-check --self-test` 全绿。
- 不 supersede / 放宽 AC-523、AC-522，不改 goal 状态；不删 `social-preview.png`，不动 8887ab093 夹带的无关正文（`quay.md` LOOP PULSE、`resident-sessions.md` idle timeout）。

## Touches

- docs/screenshots/manifest.json
- docs/screenshots/home-overview.png
- docs/screenshots/chat-hero.png
- docs/screenshots/chat-dark.png
- docs/screenshots/resident-running.png
- docs/screenshots/quay-panel.png
- docs/screenshots/input-history.png
- docs/screenshots/provider-sessions.png
- docs/user/screenshots.md
- docs/user/chat-and-composer.md
- docs/user/providers-and-models.md
- docs/user/quay.md
- docs/user/resident-sessions.md
- docs/development/docs.md
- scripts/docs/manifest.mjs
- scripts/docs/capture-plan.mjs
- scripts/docs/capture-screenshots.mjs
- scripts/docs-check.test.mjs
- tasks/gap-screenshots-restore-isolated-16.md

## Notes

**采集实例（2026-12-22）.**
- URL：`http://127.0.0.1:17547`（`scripts/acceptance-instance.mjs start`）。
- 私有 state：`/run/user/1004/docs-demo-gap16/state`（`/run/user/` 允许根；`state/node_modules` 软链到本 worktree，供 snapshot 里的 native 依赖解析）。
- buildSha / candidate / sourceSha：`57e33d04f8e4170dbf2e0d26588d6f2ac6170453`（build-info 由 start 校验 = worktree HEAD）。
- 重采命令：`node scripts/docs/capture-screenshots.mjs --base-url http://127.0.0.1:17547 --state-dir <state> --source-sha 57e33d04f… --only home-overview,chat-hero,chat-dark,resident-running,quay-panel` → 5/5 `ok`，`captured=16`。实例随后 `acceptance-instance.mjs stop` 停止（residuals 全空）。

**per-slug `readings.visible`（重采 5 条）.**
- `home-overview`: `Fleet overview / northwind-api / northwind-console / northwind-notes`
- `chat-hero`: `The composer loses focus right after I send a message / Composer.tsx`
- `chat-dark`: `The composer loses focus right after I send a message / Composer.tsx`
- `resident-running`: `Move the legacy handlers onto the shared router`（+ `[data-resident-state]` selector；保留 `substitutedFor: a live running resident process` + `reason`，未伪造 running 进程）
- `quay-panel`: `quay status / API-015`（隔离 demо board 经 quay CLI 读取）

**AC1–AC6 读数.**
- AC1：判据原文 exit 0（16 张；尺寸全 1440×900/390×844；16 个 SHA 互异）。
- AC2：provenance `node -e` exit 0（16/16 `origin=isolated-demo`；`readings.url` 全匹配 `^http://127\.0\.0\.1:\d+$`；viewport 合法；必填字段非空；`forbiddenScan.hits` 全 0；`substitutedFor` 均带非空 `reason`）。
- AC3：两张 PNG 不存在；`git ls-files 'docs/screenshots/*.png'` = 17（含 `social-preview.png`，未删）；`docs/user/screenshots.md` 引用集合 == manifest 16 个 `file`；`grep -rn 'input-history.png\|provider-sessions.png' docs/` 仅剩 **2 处历史证据快照** —— `docs/evidence/transcript-browsing-acceptance/{latest,run-20261221T114828Z-2910922}.json` 第 8 行 `gitDirty` 文本里的 `?? docs/screenshots/input-history.png`/`provider-sessions.png`（记录的是当时**未跟踪**状态，非当前文档引用或图像资源；历史证据不改写，按既有做法在 Evidence 标注 —— 参见 `gap-agy-1-5-31-measured-layout-fork-acceptance` AC4 对 `docs/evidence/**` 历史负控制文本的同型处理）。`docs/user/**`、`docs/development/**`、`docs/screenshots/manifest.json` 对这两张图的引用为 0。
- AC4 正臂：`node scripts/docs-check.mjs --scope screenshots` exit 0 → `docs-check screenshots: ok (16 entries, files, readings and gallery)`。
- AC4 负臂（临时副本，同时改 `shots` 与 `screenshots` 两键以隔离 alias-drift）：
  - `origin=running-instance` → exit 1，stdout/stderr：`docs/screenshots/manifest.json: home-overview: invalid-origin:running-instance`
  - `viewport={1440,1000}` → exit 1，stdout/stderr：`docs/screenshots/manifest.json: home-overview: unsupported-viewport 1440x1000`（另 `png 1440x900 != viewport 1440x1000`、`reading-viewport 1440x900 != 1440x1000`）
- AC5：机制 `node -e` exit 0（`SCREENSHOT_SLUGS.length=16`；`VIEWPORTS=desktop,mobile` 无 1000px 键；`SCREENSHOT_ORIGINS=["isolated-demo"]`）；`grep -n 'live entry\|running-instance\|18 screenshots' docs/development/docs.md` → 0 命中（grep exit 1）。
- AC6：`docs-check --self-test` exit 0；`git diff --name-only develop...HEAD` = 17 个文件，全部在 `## Touches` 内；`git diff --name-only develop...HEAD -- src server` 为空。另：`node scripts/docs-check.mjs` 全量 exit 0（links/images/facts/i18n/screenshots/readme 全绿）。

**DoD.**
- manifest 由 capture pipeline 的 `buildManifest` 写出：`shots` 与 `screenshots` 两键各 16 条且逐字节相等（`alias-equal=true`），16 个 `file` 与 16 条 entry 一一对应。
- 收尾在干净树（merge develop 后 `git status --porcelain` 为空）复跑 AC1、AC4 正臂、`docs-check --self-test` 全绿。
- 未 supersede/放宽 AC-523/AC-522，未改 goal；未删 `social-preview.png`；`quay.md` LOOP PULSE 与 `resident-sessions.md` idle timeout 正文保留。

**pre-merge 门.**
- `git merge --no-edit develop` → `Already up to date`（develop 仍是 `291582dc1`）。
- `registry-bare-filename-scan.js --check --root <worktree>` → exit 1，`RED: known-sample supervisor-bus-identity.sh not found by scan` —— 已知 canary 诊断（非 bare-pin 命中；本仓无 quay `plugin/scripts/quay-deliver.ts` 载体）。机械 fan-in 在非 quay-shaped 树上记 `dead-set-check: not-applicable` 并通过；不造载体。
- `anti-drift-touches-check.js --task … --merge-target develop` → exit 0，`ANTI-DRIFT OK: 17 actual file(s), all within declared Touches (19 glob(s))`。

**ADR-007 dark axis.**

该轴仍暗,理由:本条只回退截图与文档层，未触碰 src/server 代码，架构循环/关系读数对本条无可比变化面。

## Blocker

**2026-12-22T02:29:34.131Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=38055 typecheck passed=false end_ms=1797906150762 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,static/typecheck changed=-]
- run_id：wk-prod-anchor
- session_id：213e139f-88e3-467e-b28c-d8b274992802
