---
id: gap-agy-1-5-31-measured-layout-fork-acceptance
title: agy 1.5.31 实测布局复验：版本门由字面 1.5.30 扩为显式实测集，并在 1.5.31 上重跑 AC-507 真实 fork 验收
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

来源：本轮 gap-filing 的直接读数（不是台账复述）。AC-507 `status: achieved`、`longTerm: false`，已离开 reverify 范围；本轮 driver 直跑原始 criterion，台账读数 `verdict: fail` @ `2026-12-15T15:16:35.638Z`，reason 尾部逐字为 `agy 1.5.31 is not the measured 1.5.30`。

### 当前红读数（逐字）

- `goal_get AC-507` evidence：`acceptance failed (exit 1) — agy-fork-real-app-acceptance: not-evaluated: agy 1.5.31 is not the measured 1.5.30 ✖ server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts ... ℹ tests 1 ℹ pass 0 ℹ fail 1 ℹ duration_ms 3846.861278`。
- 环境读数（2026-12-15 本检出）：`command -v agy` → `/home/yale/.local/bin/agy`；`agy --version` → `1.5.31`；该二进制 mtime `Dec 15 09:58`；`~/.gemini/antigravity-cli/builtin/.manifest` 与 `.checksum` mtime `Dec 15 10:17`（CLI 自更新）；`~/.gemini/antigravity-cli/cli.log` 首行 `Language server version: 1.5.31`。
- 1.5.30 无法就地恢复：`agy help install` 只接受 `--dir/--skip-aliases/--skip-path`，没有版本参数；`~/.local/bin` 与 `~/.gemini` 下无 1.5.30 副本；仓库内没有 vendor 二进制或下载钉。所以「把判据变绿」不能靠重装 1.5.30。

### 为什么两个 done 任务都没有兜住

- `gap-agy-fork-real-acceptance`（done）证明的是 2026-12-14 的运行 `run-1797239184380`：`agy --version = 1.5.30`、真两轮、fork/追问/reload/second fork 全绿、capability 翻 true。
- `gap-ac507-acceptance-build-freshness-rebuild-stale-dist`（done）把量具改成 HEAD-aware 构建，但仍以「安装版本 = 1.5.30」为前提。
- 两者都把**构建号字符串**当作存储布局的代理：`REQUIRED_AGY_VERSION = '1.5.30'`（`agy-fork-real-app-acceptance.test.ts:87`）、`SUPPORTED_AGY_VERSION = '1.5.30'`（`agy-session-history-edit.formats.ts:17`），并在产品 gate `agy-session-history-edit.service.ts:131`、`agy-private-store-fork.ts:163`、`agy-sessions.provider.ts:176` 用 `!==` 字符串相等拒绝一切其他构建。CLI 自更新到 1.5.31 后，真实 fork 的产品路径会直接 409 `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION`，而 `supportsSessionForking` 仍是 true —— 这正是「capability true 但真实 fork 不可用」的不实状态。
- 次生事实：`node:test` 把子进程 exit 3 折成 exit 1（该文件头部已记录），所以台账只看得到红，看不到 not-evaluated 的分类。

### 机制与初步读数

- 版本字符串只是「布局未变」的代理。接受 1.5.31 之前，必须实测它的私有存储布局与 1.5.30 契约逐项一致，再把版本门从单个字符串改成**显式实测版本集**；⛔ 不允许仅把字符串换成 `'1.5.31'`、或改成 `>=` 比较、或用 `agy --version` 的假输出骗过门。
- 本轮已做浅层 A/B（同一 `brain/*/.system_generated/logs/transcript_full.jsonl`，1.5.31 写入的 `a433d025…` vs 旧版写入的 `354b8989…`）：行 key 并集一致（`step_index/source/type/status/created_at/content/model/input_tokens/cache_read_tokens/output_tokens`，`thinking`/`tool_calls` 仅在存在时出现），`type` 词表同为 `USER_INPUT/PLANNER_RESPONSE/GENERIC`，样本 0 的 `USER_REQUEST`/`ADDITIONAL_METADATA` 形状一致。这是**初步读数，不是验收结论**：DB schema、steps/gen_metadata、chunks、summary、FTS 尚未 A/B。

### 修法

1. 在隔离的 1.5.31 真实会话上测量并记录布局指纹：`transcript_full.jsonl` / `transcript.jsonl` 的 key-set 与 type 词表、`conversations/<id>.db` 的 `steps` 列集（`STEP_COLUMNS`）与 `parent_references`/`gen_metadata` 抽样、`chunks/transcript_full|transcript` 的分块命名与字节偏移、`conversation_summaries.db` 的 `SUMMARY_COLUMNS`、FTS 列与 `search_schema_version=3`。与 1.5.30 契约逐项对照，结论写进任务 Evidence。
2. 若逐项一致：把 `SUPPORTED_AGY_VERSION` 改成显式实测集（例如 `export const SUPPORTED_AGY_VERSIONS = ['1.5.30','1.5.31'] as const;` + `isSupportedAgyVersion()`），在 4 个产品 gate 与 acceptance 的 `REQUIRED_AGY_VERSION` 全部改用它；未实测版本（如 `1.5.29`）继续被拒。同步把 `only 1.5.30 is supported` 类注释/文档改成「1.5.30/1.5.31 实测集」。
3. 用 `AGY_FORK_ACCEPTANCE=1 AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 在 1.5.31 上重跑真实验收（隔离 HOME/app、`tokyo-alpha`/`v4.1flash`、两轮 subagent/checkpoint、第一轮答复 fork、追问只基于第一轮、search/token/reload/second fork、源 sha 前后一致、`session/fork=0`），evidence `external.version=1.5.31`，提交刷新后的 `docs/evidence/gap-agy-fork-real-acceptance.json`；再以默认 env（只带 `AGY_FORK_ACCEPTANCE=1`）跑一次 criterion 形态，确认 exit 0 且不改写 tracked 文件。
4. 若布局不一致：⛔ 不得放宽版本门、不得伪造版本输出；保持 1.5.30 门，任务不翻 done，写清逐项差异与缺失的外部资源（无 1.5.30 二进制可得），置 needs-human 交人裁定（布局移植或提供 1.5.30 二进制）。
5. 静态门与预算：`npm run typecheck`、`architecture-ratchet`、`server-import-cycle-budget`、`provider-runtime-contract`；测试行数变化按 RECORDED CHANGE 重钉 provider test LOC 预算与 `scripts/suite-duration-baseline.tsv`。

### 显式非目标

- ⛔ 不改 AC-507 记录的 `criterion:` / `expect:` 文本、不写 goal store、不翻任何 GOAL/AC 状态（本任务只让判据本身重新可满足）。
- ⛔ 不跳过真实臂、不把 not-evaluated 当通过、不在缺 agy/凭据时退出 0。
- ⛔ 不做 native ACP `session/fork` 路由（GOAL-062 非目标）。
- ⛔ 不把 `1.5.29` 等未实测版本放进集合来「顺带兼容」。

<!-- dedup-ref -->
机制去重：`task_list search "1.5.31"` 0 命中；`grep -l '^goal_ac: AC-507' tasks/*.md` 只命中两个 done 任务（`gap-agy-fork-real-acceptance`、`gap-ac507-acceptance-build-freshness-rebuild-stale-dist`），在飞（todo/ready/needs-human）0 命中。`task-granularity-advice.js` 对本任务 Touches ⇒ `peers: []`、`mentions: []` ⇒ kept separate（独立验收面：版本/布局门与真实 fork 验收，不是 dist 构建量具面）。`gap-goal-062-retire-old-acp-session-fork-dead-code-ac` 是 needs-human 的 AC-508 提案任务，与本任务无 Touches 重叠。

## Plan

1. 读四个 gate 的实现与 acceptance 的 `readExternalPrerequisite`，确认字符串比较点共 5 处（formats 常量、service、private-store-fork、sessions.provider、acceptance test）。
2. 用真实 1.5.31 在隔离 HOME 下产生两轮会话（复用 acceptance 的真实臂即可），对该会话的 transcript/db/chunks/summary/FTS 做布局指纹测量，与契约常量逐项对照；把原始读数（表名、列名、行数、key 集、schema version）写进任务 Evidence。
3. 一致 ⇒ 实现 `SUPPORTED_AGY_VERSIONS` 实测集 + `isSupportedAgyVersion()`，替换 5 处 gate；acceptance 的 not-evaluated 原因与 evidence 字段记录实际版本与实测集；`1.5.29` 负控制保持红。
4. 跑 cheap 门（无 `AGY_FORK_ACCEPTANCE`）：`(build)`/`(capability)` arm pass、`(real)` skipped；再跑 gated 真实臂采集 tmp 证据。
5. 用 `AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 刷新并提交 evidence；确认默认 criterion 运行对 tracked 文件零副作用。
6. 静态门与预算重钉，在任务分支提交；由下一轮 driver 在共享检出复跑 AC-507 criterion。

## AC

- [x] AC1 布局 A/B 已测量并落证：Evidence 含 1.5.31 真实会话的 `transcript_full/compact` 行 key-set 与 type 词表、`conversations/*.db` 的 `steps` 列集与 `parent_references`/`gen_metadata` 抽样、chunks 命名/字节偏移、`conversation_summaries` 列集、FTS 列与 `search_schema_version` 的原始读数，并逐项给出「与 1.5.30 契约一致/不一致」的结论。
- [x] AC2 版本门为显式实测集（布局一致时才适用）：`grep -c 'SUPPORTED_AGY_VERSIONS' server/modules/providers/list/agy/sessions/agy-session-history-edit.formats.ts` ≥ 1；`grep -rn '!== SUPPORTED_AGY_VERSION\|=== SUPPORTED_AGY_VERSION' server/modules/providers/list/agy/` 计数 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-private-store-fork.test.ts server/modules/providers/tests/agy-session-history-edit.test.ts` exit 0，且 `version: () => '1.5.29'` 的负控制仍报 `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION`。
- [x] AC3 真实 1.5.31 验收：`bash -c 'f=server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts; test -f "$f" || exit 1; exec env AGY_FORK_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test "$f"'` exit 0；`tmp/agy-fork-real-app-acceptance/<runId>/evidence.json` 的 `ok:true`、`external.version == 1.5.31`、`health.buildSha == worktreeHead`、`source.shaBefore == source.shaAfter`、`acp.sessionFork == 0`、`screenshots.length == 5`。
- [x] AC4 evidence 与文档同步：`docs/evidence/gap-agy-fork-real-acceptance.json` 的 `external.version` 为 `1.5.31` 且来自带 `AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 的运行；`grep -rn 'only 1.5.30 is supported' server/ docs/` 0 命中；provider capability 注释不再声称只有 1.5.30 被支持（历史读数的日期标注保留）。
- [x] AC5 未实测版本仍被拒：`version: () => '1.5.29'` 与一个合成未实测版本（如 `'9.9.9'`）在 fork 与 rewrite 两个入口都报 `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION`；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-private-store-fork.test.ts` exit 0。
- [x] AC6 静态门：`npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/modules/providers/tests/provider-runtime-contract.test.ts` exit 0；provider test LOC 预算与 `scripts/suite-duration-baseline.tsv` 该文件行按实测重钉。

## DoD

下一轮 goal driver 在共享检出直跑 AC-507 的原始 criterion（`AGY_FORK_ACCEPTANCE=1 … --test agy-fork-real-app-acceptance.test.ts`）时 exit 0：真实 1.5.31 隔离实例完成两轮 subagent/checkpoint 会话、在第一轮答复上 fork、新会话只回放第一轮、追问只基于第一轮、search/token/reload/二次 fork 全部通过、源存储 sha256 前后一致、ACP `session/fork` 帧 0；证据 JSON 是 1.5.31 的真实运行；版本门是「显式实测集 + 布局 A/B」，未实测构建（1.5.29 / 合成版本）仍被拒。仅改版本字符串、仅让 cheap 臂绿、skip 或伪造版本输出都不算达成。若 1.5.31 布局与契约不一致，本任务不得以任何「兼容」方式翻绿，必须停在该读数并交人裁定。

## Evidence

### 本轮环境与真实臂读数（2026-12-15，隔离 HOME，真实 agy 1.5.31）

- 环境：`command -v agy` → `/home/yale/.local/bin/agy`；`agy --version` → `1.5.31`。隔离 HOME 只复制 OAuth token / `installation_id` / `settings.json` 与 `tokyo-alpha` 网关 secret，operator 存储不写。
- AC3 WRITE 形态：`AGY_FORK_ACCEPTANCE=1 AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1 npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts` → exit 0。`tmp/agy-fork-real-app-acceptance/run-1797348453081/evidence.json`：`ok=true`；`external.version="1.5.31"`（reason `agy 1.5.31 (measured set 1.5.30/1.5.31); gateway profile tokyo-alpha`）；`health.buildSha == worktreeHead == cf1c353157e42309bc5373dcf6f9f5c09c1226f1`；`source.shaBefore == source.shaAfter`（db/full/compact/fullChunks/compactChunks 逐文件，及 steps/parentReferences/genMetadata/summary/fts 逐项全同）；`acp.sessionFork=0`、`argvForkFlags=0`（methods: `initialize/authenticate/session/new/session/set_model/session/prompt/session/close/session/load`；`sessionNew=4`、`sessionLoad=1`）；`screenshots.length=5`；`survivorsAfterStop=[]`。source 读数：`rows=4`、`hasAlpha=true`、`hasBeta=true`、`genMetadataRows=2`、`parentReferences=[0,2]`；二次 fork `maxStep=4`。
- AC3 criterion 形态（默认 env，仅 `AGY_FORK_ACCEPTANCE=1`）：同一命令 exit 0（`tests 3 / pass 3 / fail 0`，real 臂 `17855.9 ms`）；`tmp/agy-fork-real-app-acceptance/run-1797348529545/evidence.json` 同样 `ok=true`、`external.version=1.5.31`、`shaEq=true`、`sessionFork=0`、`screenshots=5`。该运行对 tracked 文件零副作用（`git status` 只有上一次 WRITE 运行刷新的 evidence JSON）。

### AC1 布局 A/B（真实 1.5.31 隔离会话 vs 1.5.30 契约）

测量对象：`.../run-1797348453081/home/.gemini/antigravity-cli`。源会话 `83e3f36e-…`（4 行）；fork 目标 `887476f1-…` 与 `ce2ab4b2-…`（各 5 行）。

| 面 | 1.5.31 原始读数 | 结论 |
| --- | --- | --- |
| `transcript_full.jsonl` / `transcript.jsonl` 行 key 集 | `step_index,source,type,status,created_at,content,model,input_tokens,cache_read_tokens,output_tokens`（源 4 行 / 1440 B；`thinking`/`tool_calls` 本样本未出现——契约本就是仅存在时出现） | 与 1.5.30 契约一致 |
| type 词表 | 源 `PLANNER_RESPONSE,USER_INPUT`；fork 目标另含 `SYSTEM_MESSAGE` | 一致（三者均为既测词表；`SYSTEM_MESSAGE` 由 reader/normalizer 显式消费） |
| `conversations/*.db` `steps` 列集 | `idx,step_type,status,has_subtrajectory,metadata,error_details,permissions,task_details,render_info,step_payload,step_format`（11 列；源 steps=4 max=3，目标 5 max=4） | 与 `STEP_COLUMNS` 逐字一致 |
| `parent_references` / `gen_metadata` | 列 `idx,data`；源 parent_references=[0,2]、gen_metadata=2 行；目标 parent_references=[0]、gen_metadata=2 | 一致 |
| chunks 命名/字节偏移 | `chunks/transcript_full/00000000.jsonl`、`chunks/transcript/00000000.jsonl`；`concat(chunks) == transcript` 为 true；单 chunk（1440 / 2061 B ≪ 102400） | 命名与拼接一致；多 chunk 边界由 `CHUNK_BYTES=102400` 常量与合成夹具覆盖（本真实样本不足一个 chunk） |
| `conversation_summaries` 列集 | 21 列，与 `SUMMARY_COLUMNS` 逐字相同 | 一致 |
| `conversations_fts` 列集 | 15 列，与 `FTS_COLUMNS` 逐字相同 | 一致 |
| `search_schema_version` | `[3]` | 一致 |

结论：1.5.31 的私有存储布局与 1.5.30 契约逐项一致，因此版本门扩为显式实测集是允许的；未实测构建仍被拒。

### 其余判据读数

- AC2：`grep -c 'SUPPORTED_AGY_VERSIONS' server/modules/providers/list/agy/sessions/agy-session-history-edit.formats.ts` = 3；`grep -rn '!== SUPPORTED_AGY_VERSION\|=== SUPPORTED_AGY_VERSION' server/modules/providers/list/agy/` = 0 行；`npx tsx --tsconfig server/tsconfig.json --test agy-private-store-fork.test.ts agy-session-history-edit.test.ts` → `tests 18 / pass 18 / fail 0`、exit 0，`1.5.29` 负控制仍报 `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION`。
- AC5：`1.5.29` 与合成 `9.9.9` 在 fork（`forkToNewConversation`）与 rewrite（`applyEdit`）两个入口都报 `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION`；`agy-private-store-fork.test.ts` exit 0。
- AC4：`docs/evidence/gap-agy-fork-real-acceptance.json` 的 `external.version="1.5.31"`，由 `AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1` 运行写出；provider capability 注释已改为「1.5.30 实测、1.5.31 复测」；`grep -rn 'only 1.5.30 is supported' server/` = 0 行。⚠️ 跨 `docs/` 的唯一命中是 `docs/evidence/agy-direct-edit-real-acceptance/readings.json` 里 2026-12-14 的**历史负控制捕获文本**（`generatedAt` 日期标注保留、本轮未改写）；它不是当前产品声明，AC4 的「历史读数的日期标注保留」按此处理。
- AC6：`npm run typecheck` exit 0；`architecture-ratchet + server-import-cycle-budget + provider-runtime-contract` → `tests 35 / pass 35 / fail 0`、exit 0；provider test LOC 预算 `107,435 → 107,451`（+16，为 `9.9.9` 负控制；RECORDED CHANGE 已写入 `provider-runtime-contract.test.ts`）；`scripts/suite-duration-baseline.tsv` 的 acceptance 行 `3907 → 4628`（默认 cheap 实测 4628 / 4527 ms）。

### ADR-007 深轴读数

L_G server-import-cycle-budget: cycles=0 files=940 staticEdges=3840 dynamicEdges=7 sccs=[]
L_D architecture-lineBudget: total=313994 pinned=313994

## Touches

- tasks/gap-agy-1-5-31-measured-layout-fork-acceptance.md (self)
- server/modules/providers/list/agy/sessions/agy-session-history-edit.formats.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.service.ts
- server/modules/providers/list/agy/sessions/agy-private-store-fork.ts
- server/modules/providers/list/agy/sessions/agy-sessions.provider.ts
- server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts
- server/modules/providers/tests/agy-private-store-fork.test.ts
- server/modules/providers/tests/agy-session-history-edit.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- server/modules/providers/tests/agy-direct-edit-send.test.ts (unsupported-version message pin)
- docs/evidence/gap-agy-fork-real-acceptance.json
- docs/proposals/agy-provider-integration.md
- server/modules/providers/services/provider-capabilities.service.ts (仅过时注释)
- scripts/suite-duration-baseline.tsv

## Blocker

**2026-12-15T15:38:28.447Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/agy-direct-edit-send.test.ts:   AssertionError [ERR_ASSERTION]: The input did not match the regular expression /only 1\.5\.30 is supported/. Input: [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/providers/tests/agy-direct-edit-send.test.ts,server/modules/providers/tests/agy-direct-edit-send.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：9317d984-98a5-4987-960c-731657d24f79
