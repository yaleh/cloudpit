---
id: gap-agy-1-6-0-measured-layout-fork-acceptance
title: agy 1.6.0 实测布局复验：版本门由 1.5.30/1.5.31 实测集扩为含 1.6.0 的显式实测集，并在 1.6.0 上重跑
  AC-507 真实 fork 验收
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-507
---
## Proposal

来源：本轮 gap-filing 的直接读数（不是台账复述）。AC-507 `status: achieved`、`longTerm: false`，已离开 reverify 范围；本轮 driver 直跑原始 criterion，exit 1，stderr 逐字为 `agy-fork-real-app-acceptance: not-evaluated: agy 1.6.0 is not in the measured layout set 1.5.30/1.5.31`。

### 当前红读数（逐字）

- 判据命令：`bash -c 'f=server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts; test -f "$f" || { echo "missing test: $f" >&2; exit 1; }; exec env AGY_FORK_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test "$f"'` → `EXIT=1`，`tests 1 / pass 0 / fail 1`（`duration_ms 2768.78`）。
- `tmp/agy-fork-real-app-acceptance-not-evaluated.json` 逐字：`{"task":"gap-agy-fork-real-app-acceptance","status":"not-evaluated","reason":"agy 1.6.0 is not in the measured layout set 1.5.30/1.5.31"}`。
- 环境读数（2026-12-18 本检出）：`command -v agy` → `/home/yale/.local/bin/agy`；`agy --version` → `1.6.0`；该二进制 mtime `2026-12-18 00:25:12 +0800`；`~/.gemini/antigravity-cli/builtin/.manifest` mtime `2026-12-18 00:27:11 +0800`（CLI 自更新）。`~/.gemini/antigravity-cli/antigravity-oauth-token` 与 `~/.config/cloudpit/agy.secrets/tokyo-alpha.key` 都存在，所以本轮不是「外部前提不可用」的 exit 3 场景，而是版本门拒收已安装的构建。
- 现存绿证据是 1.5.31 的运行：`docs/evidence/gap-agy-fork-real-acceptance.json` 的 `external.version="1.5.31"`、`health.buildSha="cf1c353157e42309bc5373dcf6f9f5c09c1226f1"`、`ok:true`。

### 为什么更早的 two 个 done 任务都没有兜住

- `gap-agy-fork-real-acceptance`（done）在 1.5.30 上证明了真实 fork 路径并把 `supportsSessionForking` 翻 true。
- `gap-agy-1-5-31-measured-layout-fork-acceptance`（done）把字面版本钉改成显式实测集 `['1.5.30','1.5.31']`，并逐项重新测量了 1.5.31 的私有存储布局。
- 两者仍然把「构建号字符串」当作存储布局的代理：`server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.ts:18` 的 `SUPPORTED_AGY_VERSIONS` 是**可枚举白名单**，acceptance 的 `readExternalPrerequisite()` 用 `isSupportedAgyVersion(version)` 拒收白名单外的构建（`agy-fork-real-app-acceptance.test.ts:145-147`）。CLI 自更新到 1.6.0 后，真实 fork 的产品路径会 409 `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION`（`agy-session-history-edit.service.ts:133`、`agy-private-store-fork.ts:164`、`agy-sessions.provider.ts:176`），而 `supportsSessionForking` 仍是 true —— 这正是「capability true 但真实 fork 不可用」的不实状态。
- `agy install` 没有版本参数，旧版二进制也不留副本，所以「重装回 1.5.31 让判据变绿」不是可用修法；判据本身要求真实被测构建落在实测布局集内，唯一不削弱判据的修法是实测 1.6.0 布局后把它纳入显式实测集。

### 机制与初步读数

- 版本字符串只是「布局未变」的代理。接受 1.6.0 之前，必须实测它的私有存储布局与 1.5.30/1.5.31 契约逐项一致，再把版本门扩成显式实测集；⛔ 不允许仅把字符串换成 `'1.6.0'`、或改成 `>=` 比较、或用 `agy --version` 的假输出骗过门。
- 1.5.31 那轮已建立可复用的布局指纹口径（transcript 行 key 集与 type 词表、`conversations/*.db` 的 `steps` 列集、`parent_references`/`gen_metadata` 抽样、chunks 命名与字节偏移、`conversation_summaries` 列集、FTS 列、`search_schema_version`），本轮按同一口径对 1.6.0 重测。

## Plan

1. 读 `readExternalPrerequisite()` / `isSupportedAgyVersion()` 的实现，确认 1.6.0 被拒的唯一原因是白名单（不是缺 OAuth token、缺 gateway secret 或 `agy --version` 无应答）。
2. 在隔离 HOME 下用真实 1.6.0 产生两轮 subagent/checkpoint 会话（复用 acceptance 的真实臂），对该会话做布局指纹测量，与契约常量（`STEP_COLUMNS`/`SUMMARY_COLUMNS`/`FTS_COLUMNS`/`SEARCH_SCHEMA_VERSION`/`CHUNK_BYTES` 与 transcript 行 key 集、type 词表）逐项对照；原始读数（表名、列名、行数、key 集、schema version）写进任务 Evidence。
3. 若逐项一致：把 `SUPPORTED_AGY_VERSIONS` 扩为 `['1.5.30', '1.5.31', '1.6.0']`，同步更新 `formats.ts` 注释、`agy-sessions.provider.ts:118` 注释、`provider-capabilities.service.ts` 的 capability 注释、`provider-runtime-contract.test.ts` 的 RECORDED CHANGE；`1.5.29` 与合成 `9.9.9` 负控制继续被拒。
4. 用 `AGY_FORK_ACCEPTANCE=1 AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 在 1.6.0 上重跑真实验收（隔离 HOME/app、`tokyo-alpha`/`v4.1flash`、两轮 subagent/checkpoint、第一轮答复 fork、追问只基于第一轮、search/token/reload/second fork、源 sha 前后一致、`session/fork=0`），刷新并提交 `docs/evidence/gap-agy-fork-real-acceptance.json`（`external.version="1.6.0"`）；再以默认 env（只带 `AGY_FORK_ACCEPTANCE=1`）跑一次 criterion 形态，确认 exit 0 且不改写 tracked 文件。
5. 若布局不一致：⛔ 不得放宽版本门、不得伪造版本输出；保持现有门，任务不翻 done，写清逐项差异与可用外部资源，置 needs-human 交人裁定（布局移植或提供 1.5.31 二进制）。
6. 静态门与预算：`npm run typecheck`、`architecture-ratchet`、`server-import-cycle-budget`、`provider-runtime-contract`；测试行数变化按 RECORDED CHANGE 重钉 provider test LOC 预算与 `scripts/suite-duration-baseline.tsv` 该文件行。

### 显式非目标

- ⛔ 不改 AC-507 记录的 `criterion:` / `expect:` 文本、不写 goal store、不翻任何 GOAL/AC 状态（本任务只让判据本身重新可满足）。
- ⛔ 不跳过真实臂、不把 not-evaluated 当通过、不在缺 agy/凭据时退出 0。
- ⛔ 不做 native ACP `session/fork` 路由（GOAL-062 非目标）。
- ⛔ 不把 `1.5.29` 等未实测版本放进集合来「顺带兼容」。

<!-- dedup-ref -->
机制去重：`grep -l '^goal_ac: AC-507' tasks/*.md` 只命中三个 done 任务（`gap-agy-fork-real-acceptance`、`gap-ac507-acceptance-build-freshness-rebuild-stale-dist`、`gap-agy-1-5-31-measured-layout-fork-acceptance`），在飞（todo/ready/needs-human）0 命中；`tasks/` 下无 1.6.0 布局任务。`task-granularity-advice.js` 对本任务 Touches ⇒ `peers: []`、`mentions: []` ⇒ kept separate（独立验收面：版本/布局门与真实 fork 验收，不是 dist 构建量具面）。

## AC

- [ ] AC1 布局 A/B 已测量并落证：Evidence 含 1.6.0 真实会话的 `transcript_full`/`transcript` 行 key-set 与 type 词表、`conversations/*.db` 的 `steps` 列集与 `parent_references`/`gen_metadata` 抽样、chunks 命名/字节偏移、`conversation_summaries` 列集、FTS 列与 `search_schema_version` 的原始读数，并逐项给出「与 1.5.30/1.5.31 契约一致/不一致」的结论。
- [ ] AC2 版本门为显式实测集（布局一致时才适用）：`grep -n "SUPPORTED_AGY_VERSIONS = \['1.5.30', '1.5.31', '1.6.0'\]" server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.ts` 命中 1 行；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-private-store-fork.test.ts server/modules/providers/tests/agy-session-history-edit.test.ts` exit 0，且 `version: () => '1.5.29'` 与 `version: () => '9.9.9'` 的负控制仍报 `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION`。
- [ ] AC3 真实 1.6.0 验收：`bash -c 'f=server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts; test -f "$f" || exit 1; exec env AGY_FORK_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test "$f"'` exit 0；`tmp/agy-fork-real-app-acceptance/<runId>/evidence.json` 的 `ok:true`、`external.version == "1.6.0"`、`health.buildSha == worktreeHead`、`source.shaBefore == source.shaAfter`、`acp.sessionFork == 0`、`screenshots.length == 5`。
- [ ] AC4 evidence 与文档同步：`docs/evidence/gap-agy-fork-real-acceptance.json` 的 `external.version` 为 `1.6.0` 且来自带 `AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 的运行；`grep -rn 'only 1.5.30 is supported' server/` 0 命中；能力注释/descriptor 改为「1.5.30 实测、1.5.31 复测、1.6.0 复测」。
- [ ] AC5 未实测版本仍被拒：`1.5.29` 与合成 `9.9.9` 在 fork（`forkToNewConversation`）与 rewrite（`applyEdit`）两个入口都报 `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION`。
- [ ] AC6 静态门：`npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/modules/providers/tests/provider-runtime-contract.test.ts` exit 0；provider test LOC 预算与 `scripts/suite-duration-baseline.tsv` 该文件行按实测重钉。

## DoD

下一轮 goal driver 在共享检出直跑 AC-507 的原始 criterion（`AGY_FORK_ACCEPTANCE=1 … --test agy-fork-real-app-acceptance.test.ts`）时 exit 0：真实 1.6.0 隔离实例完成两轮 subagent/checkpoint 会话、在第一轮答复上 fork、新会话只回放第一轮、追问只基于第一轮、search/token/reload/二次 fork 全部通过、源存储 sha256 前后一致、ACP `session/fork` 帧 0；证据 JSON 是 1.6.0 的真实运行；版本门是「显式实测集 + 布局 A/B」，未实测构建（1.5.29 / 合成版本）仍被拒。仅改版本字符串、仅让 cheap 臂绿、skip 或伪造版本输出都不算达成。若 1.6.0 布局与契约不一致，本任务不得以任何「兼容」方式翻绿，必须停在该读数并置 needs-human 交人裁定。

## Touches

- tasks/gap-agy-1-6-0-measured-layout-fork-acceptance.md (self)
- server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.ts
- server/modules/providers/list/agy/sessions/agy-sessions.provider.ts (version-set comment)
- server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts
- server/modules/providers/tests/agy-private-store-fork.test.ts
- server/modules/providers/tests/agy-session-history-edit.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- server/modules/providers/tests/agy-direct-edit-send.test.ts (unsupported-version message pin)
- server/modules/providers/services/provider-capabilities.service.ts (capability comment only)
- docs/evidence/gap-agy-fork-real-acceptance.json
- scripts/suite-duration-baseline.tsv
