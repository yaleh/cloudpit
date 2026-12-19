---
id: gap-agy-1-6-1-measured-layout-fork-acceptance
title: agy 1.6.1 实测布局复验：显式实测清单扩为含 1.6.1，并在 1.6.1 上重跑 AC-507 真实 fork 验收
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

来源：本轮 gap-filing 的直接读数（不是台账复述）。AC-507 `status: achieved`、`longTerm: false`，已离开 reverify 范围；本轮 driver 直跑原始 criterion，证据尾部逐字为 `... not in the measured layout set 1.5.30/1.5.31/1.6.0`，`tests 1 / pass 0 / fail 1`。

### 当前红读数（2026-12-19 本检出实测）

- `command -v agy` → `/home/yale/.local/bin/agy`；`agy --version` → `1.6.1`；该二进制 mtime `2026-12-19 06:01:46 +0800`；`~/.gemini/antigravity-cli/builtin/.manifest` mtime `2026-12-19 09:31:43 +0800`（CLI 自更新）；`~/.gemini/antigravity-cli/cli.log` 首屏 `Language server version: 1.6.1`。
- 现行门是显式白名单：`server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.ts:18` 的 `SUPPORTED_AGY_VERSIONS = ['1.5.30', '1.5.31', '1.6.0']`；acceptance 的 `readExternalPrerequisite()` 用 `isSupportedAgyVersion(version)` 拒收集合外构建（`server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts:147`），`GATE && !EXTERNAL.ok` ⇒ `process.exit(3)`（同文件 `:161-168`）。
- `node:test` 把子进程 exit 3 折成 exit 1（该文件头部已记录），所以台账只能看到 fail；`tmp/agy-fork-real-app-acceptance-not-evaluated.json` 的 reason 是 `agy 1.6.1 is not in the measured layout set 1.5.30/1.5.31/1.6.0`。
- 外部前提本身可用：`~/.gemini/antigravity-cli/antigravity-oauth-token`（mtime 2026-12-19 16:51）与 `~/.config/cloudpit/agy.secrets/tokyo-alpha.key` 都存在，`agy --version` 正常应答 ⇒ 这不是「缺 CLI/凭据」的不可评估，而是版本门拒收已安装构建。

### 为什么四个 done 任务都没有兜住

- `gap-agy-fork-real-acceptance`（done）在 agy 1.5.30 上完成真实两轮 fork 验收并把 `supportsSessionForking` 翻 true。
- `gap-ac507-acceptance-build-freshness-rebuild-stale-dist`（done）把量具改成 HEAD-aware 构建，但没有改变版本门。
- `gap-agy-1-5-31-measured-layout-fork-acceptance`（done）把门从字面 `1.5.30` 扩为 `['1.5.30','1.5.31']`，并逐项实测 1.5.31 布局。
- `gap-agy-1-6-0-measured-layout-fork-acceptance`（done）再扩为 `['1.5.30','1.5.31','1.6.0']` 并刷新 1.6.0 证据（`docs/evidence/gap-agy-fork-real-acceptance.json` 的 `external.version == "1.6.0"`、`health.buildSha == 1f667e7d0…`）。
- 共同机制缺陷：版本字符串只是「私有存储布局未变」的代理，而门是一个可枚举白名单。CLI 每自更新一次（12-15 → 1.5.31、12-18 → 1.6.0、12-19 → 1.6.1），真实 fork 产品路径就会 409 `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION`（`agy-session-history-edit.service.ts:133`、`agy-private-store-fork.ts:164`、`agy-sessions.provider.ts:176`），而 `supportsSessionForking` 仍保持 true —— 即「capability true 但真实 fork 不可用」的不实状态。
- `agy install` 没有版本参数，旧版二进制也不留副本，因此「重装回 1.6.0 让判据变绿」不是可用修法。唯一不削弱判据的路径是：实测 1.6.1 的私有存储布局与既有契约逐项一致，再把 1.6.1 纳入显式实测清单，然后在 1.6.1 上重跑真实隔离 fork 验收。

### 本轮同时降低复发成本（不放宽语义）

三次裁定每次都要改 5 个文件的注释/常量。本条要求把「实测清单」收敛成 `formats.ts` 里的一张数据表 `MEASURED_AGY_LAYOUTS`（每行 `version` + `measuredOn`），`SUPPORTED_AGY_VERSIONS` 与 `isSupportedAgyVersion` 从该表派生；新增 1.6.1 只是加一行实测记录，不是再散点改字符串。⛔ 这仍是「逐构建实测后才准入」：未列入表的版本（1.5.29、合成 `9.9.9`）继续被拒；不允许 `>=`、不允许运行时伪造版本、不允许把未实测版本「顺带兼容」。

<!-- dedup-ref -->
机制去重：`grep -l '^goal_ac: AC-507' tasks/*.md` 命中 4 个任务，全部 `status: done`（`gap-agy-fork-real-acceptance`、`gap-ac507-acceptance-build-freshness-rebuild-stale-dist`、`gap-agy-1-5-31-measured-layout-fork-acceptance`、`gap-agy-1-6-0-measured-layout-fork-acceptance`），在飞（todo/ready/needs-human）0 命中。按 `quay-file-task` 步骤 2a，done 不是重复，而是「更早修法没有兜住」的证据；本条是新的 1.6.1 漂移。`task-granularity-advice.js --touches … --json` ⇒ `peers: []`、`mentions: []` ⇒ kept separate（独立验收面：1.6.1 布局准入与真实 fork 验收）。本条不改 AC-507 的 `criterion:` / `expect:`，不写 goal store，不翻任何目标状态。

## Plan

1. 先读 `agy-session-history-edit.formats.ts`（`SUPPORTED_AGY_VERSIONS` 与 column 常量）、`agy-session-history-edit.service.ts:133`、`agy-private-store-fork.ts:164`、`agy-sessions.provider.ts:176` 与 acceptance 的 `readExternalPrerequisite()`，确认 1.6.1 被拒的唯一原因是白名单，而不是 OAuth token、gateway secret 或版本探测失败。
2. 在隔离 HOME/app（非生产端口）用真实 agy 1.6.1 产生一次两轮 subagent/checkpoint 会话（可复用 acceptance 的真实臂或其前置步骤），按 1.5.31/1.6.0 轮已建立的同一口径做布局指纹：`transcript_full.jsonl`/`transcript.jsonl` 行 key 集与 type 词表、`conversations/*.db` 的 `steps` 列集（`STEP_COLUMNS`）与 `parent_references`/`gen_metadata` 抽样、chunks 命名与 `CHUNK_BYTES` 边界/拼接、`conversation_summaries` 列集（`SUMMARY_COLUMNS`）、`conversations_fts` 列集（`FTS_COLUMNS`）与 `search_schema_version`。把原始读数与逐项结论写进本任务 Evidence。
3. 若逐项一致：在 `formats.ts` 引入 `MEASURED_AGY_LAYOUTS`（`as const` 数据行，包含 `version` 与实测日期 `measuredOn`），从它派生 `SUPPORTED_AGY_VERSIONS`；加入 `1.6.1` 实测行；同步把 5 处「1.5.30/1.5.31/1.6.0」注释/描述更新为含 1.6.1（`formats.ts` 文件头与版本集注释、`agy-sessions.provider.ts:118`、`agy-session-history-edit.service.ts:33/66`、`provider-capabilities.service.ts` 的 capability 注释、acceptance 文件头）。
4. 若任一面不一致：⛔ 不得放宽版本门、不得用 `>=`、不得伪造 `agy --version`；任务保持未完成并置 `needs-human`，在 body/Evidence 写清逐项差异（列名、key 集、schema version、样本字节数）与可用外部资源，交由人裁定布局移植或提供 1.6.0 二进制。
5. 与 AC-507 真实臂：`AGY_FORK_ACCEPTANCE=1 AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1 npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts` 在 1.6.1 上跑完整路径（两轮 subagent/checkpoint、第一轮答复 fork、新会话只回放第一轮、追问只基于第一轮、search/token/reload/二次 fork、源存储 sha256 前后一致、ACP `session/fork` 帧 0），`ok:true` 后提交刷新后的 `docs/evidence/gap-agy-fork-real-acceptance.json`（`external.version == "1.6.1"`）。
6. 再用默认 criterion 形态（只带 `AGY_FORK_ACCEPTANCE=1`）在任务 worktree 跑一次，确认 exit 0、`reuse`/`build` 行为正常、且 `git status --porcelain -- docs/evidence/gap-agy-fork-real-acceptance.json` 为空（criterion 运行零 tracked 副作用）。
7. 静态门与预算：`npm run typecheck` exit 0；`agy-private-store-fork.test.ts` + `agy-session-history-edit.test.ts` + `provider-runtime-contract.test.ts` + `architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` exit 0；若测试行数或 cheap 耗时变化，按 RECORDED CHANGE 重钉 provider test LOC 预算与 `scripts/suite-duration-baseline.tsv` 该文件行。

## AC

- [x] AC1 1.6.1 布局 A/B 已测量并落证：任务 Evidence 含真实 1.6.1 隔离会话的 `transcript_full`/`transcript` 行 key-set 与 type 词表、`conversations/*.db` 的 `steps` 列集、`parent_references`/`gen_metadata` 抽样、chunks 命名/字节偏移与拼接、`conversation_summaries` 列集、FTS 列与 `search_schema_version` 的原始读数，并逐项给出「与 1.5.30/1.5.31/1.6.0 契约一致/不一致」的结论。
- [x] AC2 版本门是数据驱动的显式实测清单（仅在 AC1 一致时）：`grep -c 'MEASURED_AGY_LAYOUTS' server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.ts` ≥ 2；`grep -n \"version: '1.6.1'\" server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.ts` 命中 1 行且带 `measuredOn: '2026-…'`；`SUPPORTED_AGY_VERSIONS` 由该表派生（`grep -n 'SUPPORTED_AGY_VERSIONS =' …` 不再直接写死字符串数组）；未实测版本仍被拒。
- [x] AC3 真实 1.6.1 验收通过：`bash -c 'f=server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts; test -f \"$f\" || exit 1; exec env AGY_FORK_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test \"$f\"'` exit 0；`tmp/agy-fork-real-app-acceptance/<runId>/evidence.json` 的 `ok:true`、`external.version == \"1.6.1\"`、`health.buildSha == worktreeHead`、`source.shaBefore == source.shaAfter`、`acp.sessionFork == 0`、`acp.argvForkFlags == 0`、`screenshots.length == 5`。
- [x] AC4 已提交证据与注释同步：`docs/evidence/gap-agy-fork-real-acceptance.json` 的 `external.version` 为 `1.6.1` 且来自带 `AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 的运行；`grep -rn 'only 1.5.30 is supported' server/` 0 命中；注释/descriptor 不再声称实测集止于 1.6.0（`grep -rn '1.5.30, 1.5.31, 1.6.0' server/modules/providers` 的每处命中都在同段落点名 1.6.1，或已改为从数据表读取）。
- [x] AC5 未实测版本仍被拒（负控制）：`version: () => '1.5.29'` 与合成 `version: () => '9.9.9'` 在 fork（`forkToNewConversation`）与 rewrite（`applyEdit`/`rewriteConversation`）两个入口都报 `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION`；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-private-store-fork.test.ts server/modules/providers/tests/agy-session-history-edit.test.ts` exit 0。
- [x] AC6 静态门与预算：`npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/modules/providers/tests/provider-runtime-contract.test.ts` exit 0；provider test LOC 预算与 `scripts/suite-duration-baseline.tsv` 该文件行按实测重钉（无变化则在 Evidence 记录实测值与 pin 相同）。

## DoD

真实落地：下一轮 goal driver 在共享检出直跑 AC-507 的原始 criterion（`AGY_FORK_ACCEPTANCE=1 … --test agy-fork-real-app-acceptance.test.ts`）时，面对已安装的 agy 1.6.1 得到 exit 0：真实隔离实例完成两轮 subagent/checkpoint 会话、在第一轮答复上 fork、新会话只回放第一轮、追问只基于第一轮、search/token/reload/二次 fork 全部通过、源存储 sha256 前后一致、ACP `session/fork` 帧 0；`.quay/gate-events.jsonl`（或该轮 `goal-round.jsonl`）对 AC-507 的 verdict 翻 `pass`，并贴出该条读数原文。任务分支同时提交刷新后的真实 evidence（`external.version == 1.6.1`、`ok:true`、`health.buildSha == worktreeHead`、5 张截图），且默认 criterion 运行不改写任何 tracked 文件。仅改版本字符串、仅让 cheap 臂绿、skip 真实臂、伪造 `agy --version` 输出、或把 not-evaluated 当通过都不算达成；若 1.6.1 布局与契约不一致，本任务不得以任何「兼容」方式翻绿，必须停在实测差异并置 needs-human。

## Touches

- tasks/gap-agy-1-6-1-measured-layout-fork-acceptance.md (self)
- server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.ts（实测表 + 版本集派生）
- server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.service.ts（版本集注释/导出）
- server/modules/providers/list/agy/sessions/agy-sessions.provider.ts（版本集注释/门）
- server/modules/providers/list/agy/sessions/agy-private-store-fork.ts（版本集门）
- server/modules/providers/services/provider-capabilities.service.ts（capability 注释，仅过时文字）
- server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts
- server/modules/providers/tests/agy-private-store-fork.test.ts
- server/modules/providers/tests/agy-session-history-edit.test.ts
- server/modules/providers/tests/agy-direct-edit-send.test.ts（unsupported-version 文案钉）
- server/modules/providers/tests/provider-runtime-contract.test.ts（provider test LOC 预算）
- docs/evidence/gap-agy-fork-real-acceptance.json
- scripts/suite-duration-baseline.tsv

## Evidence

### 环境与运行（2026-12-19）

- agy 1.6.1：`agy --version` → `1.6.1`；二进制 `/home/yale/.local/bin/agy`（mtime 2026-12-19 06:01:46 +0800）；`~/.gemini/antigravity-cli/builtin/.manifest` mtime 2026-12-19 09:31:43 +0800。
- 写证 arm（隔离 HOME/app、非生产端口、headless Chromium）：`AGY_FORK_ACCEPTANCE=1 AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1 npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts` → exit 0（3/3 pass，67.8 s），run `run-1797674902900`。
  - `ok:true`；`external.version:"1.6.1"`（reason `agy 1.6.1 (measured set 1.5.30/1.5.31/1.6.0/1.6.1)`）；`worktreeHead:"07c4cfd5cd61e714f2fbc60e71651c6f410fcdcc"`；`health.buildSha == worktreeHead`；`source.shaBefore == source.shaAfter`（db/full/compact/fullChunks/compactChunks/steps/parentReferences/genMetadata/summary/fts 逐项同 sha）；`acp.sessionFork:0`；`acp.argvForkFlags:0`；`screenshots.length:5`；`survivorsAfterStop:[]`。
  - followUp：`answersAlpha:true`、`knowsBetaPrompt:false`、`knowsBetaAnswer:false`；branch：`parentReferences:[0]`、`transcriptHasBeta:false`、`chunksHaveBeta:false`、`ftsBeta:0`、`ftsAlpha:2`；second fork 创建成功。
- 默认 criterion（只带 `AGY_FORK_ACCEPTANCE=1`，不写证）：HEAD `7c0ef5451ddbe7b95ec4d5f96523fe3d7aa06457`，exit 0（3/3 pass，66.5 s），run `run-1797675372870`；该 run 的 `worktreeHead == health.buildSha == 7c0ef54…`、`ok:true`、version 1.6.1、5 张截图。运行后 `git status --porcelain` 0 行 ⇒ criterion 对 tracked 文件零副作用。

### AC1 — 1.6.1 私有存储布局逐项原始读数

只读探针 `tmp/agy-layout-probe.ts` 对隔离 HOME（`run-1797674902900/home/.gemini/antigravity-cli`）的三份真实会话读数，原始输出在 `tmp/agy-fork-real-app-acceptance/agy-layout-reading.json`；`checks.allConsistent:true`。

| 面 | 1.6.1 原始读数 | 与 1.5.30/1.5.31/1.6.0 契约 |
| --- | --- | --- |
| `transcript_full.jsonl` 行 key 集 | `cache_read_tokens, content, created_at, input_tokens, model, output_tokens, source, status, step_index, type`；source 4 行（step 0..3，1440 B，sha `2459e254…`），branch 5 行（0..4，2059 B） | 一致 |
| `transcript_full.jsonl` type 词表 | source `USER_INPUT, PLANNER_RESPONSE`；branch `USER_INPUT, PLANNER_RESPONSE, SYSTEM_MESSAGE` | 一致（`SYSTEM_MESSAGE` 为已测已知词） |
| `transcript.jsonl` | 三份会话均与 `transcript_full.jsonl` 逐字节相同（source 1440 B） | 一致 |
| `conversations/*.db` `steps` 列集 | 11 列，逐字等于 `STEP_COLUMNS`（`idx, step_type, status, has_subtrajectory, metadata, error_details, permissions, task_details, render_info, step_payload, step_format`） | 一致 |
| `steps` 抽样 | source `step_type=[14,15,14,15]`；branch `[14,15,14,101,15]`（14 == `USER_STEP_TYPE`） | 一致（无列漂移） |
| `parent_references` | 列 `(idx,data)`；source `idx 0:(80 B), 2:(76 B)`；branch/second `0:(80 B)`；blob 首 8 字节 `0a22707265666978`（field1,len34,"prefix"） | 一致 |
| `gen_metadata` | 列 `(idx,data,size)`；source/branch 各 2 行，`size` 抽样 `0/0` | 一致 |
| chunks 命名/边界/拼接 | `chunks/transcript_full` 与 `chunks/transcript` 均只有 `00000000.jsonl`（1440 / 2059 B）；拼接 sha == transcript sha；`expectedChunks=1`；⛔ transcript 均 < `CHUNK_BYTES=102400`，多块边界本轮未被跨过（无 ≥2 块样本），如实记录为「未达」 | 一致（边界未达） |
| `conversation_summaries` 列集 | 21 列，逐字等于 `SUMMARY_COLUMNS`；4 行 | 一致（schema 由 app 预置，agy 读写无漂移） |
| `conversations_fts` 列集 | 15 列，逐字等于 `FTS_COLUMNS` | 一致 |
| `search_schema_version` | `3`（== `SEARCH_SCHEMA_VERSION`） | 一致 |

结论：1.6.1 私有存储布局与既有实测契约逐项一致；未发现需要停车的差异。

### 判据复核

- AC2：`grep -c 'MEASURED_AGY_LAYOUTS' …formats.ts` = 2；`grep -n "version: '1.6.1'"` 命中 `17:  { version: '1.6.1', measuredOn: '2026-12-19' }] as const;`；`SUPPORTED_AGY_VERSIONS = MEASURED_AGY_LAYOUTS.map((layout) => layout.version)`（不再写死数组）；文件 260 行（architecture-ratchet 新文件上限 260）。
- AC3：见上，criterion exit 0 且 evidence 字段逐项满足。
- AC4：`docs/evidence/gap-agy-fork-real-acceptance.json` 由 `AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 运行写出，`external.version == "1.6.1"`；`grep -rn 'only 1.5.30 is supported' server/` = 0；`grep -rn '1.5.30, 1.5.31, 1.6.0' server/modules/providers` 0 命中（各处已含 1.6.1）。
- AC5：`agy-private-store-fork.test.ts` 的 `version:()=>'1.5.29'` 与 `'9.9.9'` 在 `forkToNewConversation` 抛 `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION`；`agy-session-history-edit.test.ts` 的同样两个版本在 `applyEdit`（共享 `rewriteConversation` 核）抛同码；两文件 exit 0。
- AC6：`npm run typecheck` exit 0；`architecture-ratchet` + `server-import-cycle-budget` + `provider-runtime-contract` 合计 54/54 pass（violations=0）；provider test LOC 实测 `107854` == pin `107854`（无变化）；`scripts/suite-duration-baseline.tsv` 该文件行按 CHEAP 实测重钉 `4628 → 2793 ms`（isolated default 三次读数 2793 / 2422 / 2414）。

### 预合并检查（2b）

- `registry-bare-filename-scan.js --check --root <worktree>` → exit 1，唯一 RED 是扫描器自带的 delta canary：`known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`。本仓库 `plugin/scripts/` 只有 `runner-static-gate.ts`，没有 quay 的 carrier，因此该 canary 永远找不到；同一读数在 develop 上也复现，属环境性/pre-existing，不是本任务引入的 bare-pin。按既有裁定（2026-12-16）⛔ 不添加 carrier；fan-in 对非 quay 树记 `dead-set-check: not-applicable`。
- anti-drift：`ANTI-DRIFT OK — 8 actual file(s), all within declared Touches (13 glob(s))`。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只把已实测的 agy 1.6.1 加入显式实测清单并刷新真实 fork 验收证据，未新增包/目录/跨模块依赖边；architecture-ratchet 与 server-import-cycle-budget 实测 violations=0，L_D/L_G 两轴没有新的可信读数。
