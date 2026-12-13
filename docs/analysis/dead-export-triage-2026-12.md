# 死导出候选分诊（2026-12，第一批）

任务：`gap-dead-export-triage`（P2）。读口：`scripts/contraction-candidates/dead-exports.mjs`（只读词法扫描）。
本文件只记录分诊结论与证据；扫描器不删除、不写产品源码，删除由本任务的 10 条人工裁定组成。

## 0. 结论摘要

| 读数 | 值 |
| --- | --- |
| 固定种子等概率抽样（2,133 基线） | 20 条（seed `gap-dead-export-triage-2026-12`） |
| 扫描读数误报（漏看的真实消费者） | 0 / 20 = **0%**（95% 上界 ≈ 16.8%） |
| 未判定 | 0 / 20 |
| 删除批次 | 20 条删除项 / 25 个候选条目（10 条 legacy + 10 条随机样本内低风险死导出，见 §2b/§3b） |
| 同树候选数 | 2,157 → **2,132**（本任务净删 25 个候选条目） |
| 提交基线条目 | 2,133 → **2,132**（并发落地 +24 净漂移，本任务 −25，见 §4） |
| `--baseline` 判据 | **exit 0**，`newCandidates: []` |
| 受影响测试 | electron 16/16；websocket 168/168；dead-exports 4/4 |
| `npm run typecheck` | 绿（三份 tsconfig） |
| 变更面 lint | 绿（仓库全量 lint 有 23 条 develop 既有红，见 §6） |

## 1. 方法（固定种子等概率抽样）

- 样本源：**锁定 2,133 条候选的基线版本** = commit `adcb9170b:scripts/contraction-candidates/dead-exports-baseline.json`。
- 抽样算法（可复现，无放回）：对第 i 条条目（数组序）计算
  `key = sha256(SEED + ":" + i + ":" + kind + ":" + target)`，按 hex 升序排序，取前 20 条。
  `SEED = gap-dead-export-triage-2026-12`。排序键与目标名无关，等价于对全部候选做一次等概率无放回抽样。
- `counterCheck` 逐条核对动作：在定义文件之外 grep 符号名（区分测试读者 / 文档提及 / 同名异义），
  再检查动态 import（含变量路径）、barrel、包公开面与外部消费者。
- 局限：n=20 / 2,133（0.94%）；0/20 的 95% 置信上界约 16.8%（rule of three），本读数只否定“高误报率”，
  不证明 0% 误报。

## 2. 固定种子抽样 20 条（误报率）

| # | baseline 序 | 候选 target | counterCheck 读数 | 判定 |
| --- | --- | --- | --- | --- |
| 1 | 863 | `export:server/modules/providers/list/codex/host/index.ts#CodexHostConnectionRegistry` | 消费者从 `codex-host-connection-registry.js` 直接导入；无任何文件从 host `index.ts` 导入它 | TP（死 re-export） |
| 2 | 444 | `export:server/modules/diagnostics/index.ts#DiagnosticsFeatureState` | 消费者从 `@/shared/types` 导入；barrel 再导出无读者 | TP（死 re-export） |
| 3 | 2097 | `export:src/shared/context/WebSocketContext.tsx#WebSocketAuthPort` | 仅本文件 102/293 行内部使用 | TP（内部自用型 export） |
| 4 | 496 | `export:server/modules/llm-gateway/llm-protocols.ts#isTruncatingStopReason` | 仅本文件 297/348 行内部调用 | TP（内部自用型 export） |
| 5 | 294 | `export:server/cockpit-fleet-wiring.ts#COCKPIT_FLEET_CARDS_MAX_OUTPUT_BYTES` | 仅本文件 99 行内部使用 | TP（内部自用型 export） |
| 6 | 1524 | `export:server/modules/voice/voice-data.ts#VoiceDataClearResult` | 仅本文件 208/480 行内部使用 | TP（内部自用型 export） |
| 7 | 1067 | `export:server/modules/providers/services/sessions/sessions-watcher.service.ts#WatcherFileEventSink` | 仅本文件 443/446 行内部使用 | TP（内部自用型 export） |
| 8 | 2127 | `export:src/shared/ui/Badge.tsx#badgeVariants` | 仅本文件 24/28 行内部使用 | TP（内部自用型 export） |
| 9 | 1293 | `export:server/modules/quay/service/index.ts#createQuayTaskIndex` | 消费者从 `./quay-task-index.service.js` 直接导入；barrel 再导出无读者 | TP（死 re-export） |
| 10 | 1943 | `export:src/modules/command-palette/hooks/useSessionMessageSearch.ts#SessionMessageMatch` | 仅本文件 32/54 行内部使用 | TP（内部自用型 export） |
| 11 | 377 | `export:server/modules/architecture/service.ts#DEFAULT_MAX_MEMBERS` | 仅本文件 1533 行内部使用 | TP（内部自用型 export） |
| 12 | 440 | `export:server/modules/diagnostics/index.ts#DiagnosticsFailureRecord` | 定义/使用在 `diagnostics.service.ts`；barrel 再导出无读者 | TP（死 re-export） |
| 13 | 427 | `export:server/modules/database/schema.ts#USER_NOTICE_DISMISSALS_TABLE_SCHEMA_SQL` | 仅本文件 705 行内部拼接 | TP（内部自用型 export） |
| 14 | 842 | `export:server/modules/providers/list/codex/host/codex-host-driver.provider.ts#CodexTurnSettingsPatch` | 定义在 `codex-live-settings.ts`；本文件再导出无读者 | TP（死 re-export） |
| 15 | 1218 | `export:server/modules/quay/index.ts#QuayTaskIndexState` | 定义在 `read/quay-snapshot-types.ts`；`quay/index.ts` 再导出无读者 | TP（死 re-export） |
| 16 | 1647 | `export:shared/asr/asrInvariants.ts#renderBody` | 本文件 378 行内部使用；动态消费者 `scripts/asr-contract-invariants-check.mjs` 以变量路径 `await import()` 整个模块，但只取 `INVARIANT_GROUP_IDS` / `runAsrContractInvariants` 两个键，未触达 `renderBody` | TP（内部自用型 export；动态 import 边界已按取键核对） |
| 17 | 1839 | `export:src/modules/chat-voice/voice-realtime/index.ts#VoiceRealtimePhase` | 消费者从 `useVoiceRealtimeSession` / `chat-voice/index` 导入；本 barrel 再导出无读者 | TP（死 re-export） |
| 18 | 1564 | `export:server/shared/mcp-contract/index.ts#McpScopeDeniedError` | 类定义在 `mcp-contract/errors.ts`；实际消费者从 `tools/shared/mcp-error-envelope.js` 导入；contract barrel 再导出无读者 | TP 读数 / **策略保留**（server/shared 公共面） |
| 19 | 1155 | `export:server/modules/quay/index.ts#initiativeSlugFromEntity` | 消费者从 `fleet/quay-initiatives.js` / `fleet/index.js` 导入；本 barrel 再导出无读者 | TP（死 re-export） |
| 20 | 289 | `export:scripts/voice-phase0-report.mjs#parseArgs` | 仅本文件 707 行内部调用；其他同名函数是别的脚本的本地 `parseArgs` | TP（内部自用型 export） |

**误报率**：扫描读数错误（存在词法看不见的真实消费者）**0/20 = 0%**；未能判定 **0/20**。
形态分布：死 barrel re-export 9/20，内部自用型 export 11/20。0%/20 条的 95% 上界约 16.8%，
因此本结果支持“high/medium 候选的误报率低”，但不足以宣称总体 0%。

**删除策略与误报无关**：上面 20 条里 #18（`server/shared` contract barrel）按 Plan 5 保留，#3/#8/#16
（`src/shared`、`shared/` 面）也按“公共面需外部消费者清单”保留——问题不是扫描读错，而是删除策略。
样本中有 10 条低风险项被选入补充删除批次（§3b），其余记入残余（§6）。

## 2b. 删除批次的选取依据（证据强度 + 维护收益）

不按随机样本直接删除；按 Plan 1 后半句“按真实维护收益与证据强度选择”。两个子批次：

- **主批次（§3a，10 条删除项 / 15 个候选条目）**：legacy/重复模块 + 内部自用型 export 的高收益子集，
  与 `docs/proposals/contraction-candidates.md` §8.1 的独立人工核对结论一致；
- **补充批次（§3b，10 条删除项 / 10 个候选条目）**：固定种子样本内 **内部自用型 export / 源导出另有
  直接读者的死 re-export**，全部为一行（去 `export` 或删一行 re-export），重扫 `added=0`。
  这一批是为了让“提交基线真的低于 2,133”：并发落地给基线带来 +24 净漂移，主批次的 −15 不足以让
  提交文件下降，补充批次再 −10 后基线 2,133 → 2,132。

主批次明细（10 条删除项 / 15 个候选条目）：

| 候选条目 | 扫描 confidence | 反查读数 | 处置 |
| --- | --- | --- | --- |
| `export:electron/appIdMigration.js#createMacKeychainAdapter` | high | 仅本文件 164 行内部调用；electron 测试导入清单不含它 | 删 `export` |
| `export:electron/appIdMigration.js#createWindowsRegistryAdapter` | high | 仅本文件 161 行内部调用 | 删 `export` |
| `export:electron/appIdMigration.js#LEGACY_PRODUCT_NAME` | high | 全仓 0 处源码引用 | 删定义 |
| `export:electron/appIdMigration.js#LEGACY_WINDOWS_START_MENU_SHORTCUT` | high | 仅本文件 209 行内部使用 | 删 `export` |
| `export:electron/appIdMigration.js#LEGACY_WINDOWS_TASKBAR_SHORTCUT` | high | 仅本文件 210 行内部使用 | 删 `export` |
| `export:electron/appIdMigration.js#LINUX_DESKTOP_STARTUP_WM_CLASS` | high | 仅本文件 344 行内部使用 | 删 `export` |
| `export:electron/appIdMigration.js#WINDOWS_START_MENU_SHORTCUT` | high | 仅本文件 224 行内部使用 | 删 `export` |
| `export:electron/appIdMigration.js#WINDOWS_TASKBAR_SHORTCUT` | high | 仅本文件 225 行内部使用 | 删 `export` |
| `export:src/modules/cockpit/hooks/useCockpitFocus.ts#CockpitFocusDirection` + `#nextCockpitFocus` + `#orderCockpitFocusables` + `#resolveCockpitFocus` + `module:...useCockpitFocus.ts` | high×4 / medium×1 | 全仓 0 importer；`workspace/hooks/useCockpitFocus.ts` 是现行实现 | 删整文件 |
| `export:server/modules/websocket/services/websocket-writer.service.ts#WebSocketWriter` + `module:...websocket-writer.service.ts` | high×1 / medium×1 | 全仓 0 importer / 0 实例化；现行 writer 是 `chat-session-writer.service.ts` | 删整文件 |

**策略保留（记入残余，不删）**：`server/shared/ports/session-turn.port.ts` 的 module + 3 个 type export
（docstring 声明的 MCP gateway R2 seam，Plan 5 要求外部消费者清单）；随机样本里的
`McpScopeDeniedError`（`server/shared` contract barrel）同理保留。

## 3. 第一批删除（10 条删除项 / 15 个候选条目）

| # | 删除项 | 消费者检查 | 理由 |
| --- | --- | --- | --- |
| D1 | `electron/appIdMigration.js` 删 `LEGACY_PRODUCT_NAME` 定义 | 全仓源码 0 引用 | 纯死常量 |
| D2 | `createMacKeychainAdapter` 去 `export`（保留内部函数） | 唯一调用点在本文件 `maybeMigrateDesktopAppId`；electron 测试不导入 | 内部自用型 export |
| D3 | `createWindowsRegistryAdapter` 去 `export`（保留内部函数） | 同上 | 内部自用型 export |
| D4 | `LEGACY_WINDOWS_START_MENU_SHORTCUT` 去 `export` | 仅本文件 `runWindowsLeg` 使用 | 内部自用型 export |
| D5 | `LEGACY_WINDOWS_TASKBAR_SHORTCUT` 去 `export` | 仅本文件 `runWindowsLeg` 使用 | 内部自用型 export |
| D6 | `WINDOWS_START_MENU_SHORTCUT` 去 `export` | 仅本文件 `runWindowsLeg` 使用 | 内部自用型 export |
| D7 | `WINDOWS_TASKBAR_SHORTCUT` 去 `export` | 仅本文件 `runWindowsLeg` 使用 | 内部自用型 export |
| D8 | `LINUX_DESKTOP_STARTUP_WM_CLASS` 去 `export` | 仅本文件 `renderLinuxDesktopEntry` 使用 | 内部自用型 export |
| D9 | 删 `src/modules/cockpit/hooks/useCockpitFocus.ts`（整文件，5 个候选条目） | 全仓 0 importer；`workspace/hooks/useCockpitFocus.ts` 是现行实现 | 旧路径重复模块 |
| D10 | 删 `server/modules/websocket/services/websocket-writer.service.ts`（整文件，2 个候选条目） | 全仓 0 importer / 0 实例化；现行 writer 是 `chat-session-writer.service.ts` | 旧 websocket writer |

删除的副作用核查：被删文件 import 的 `WS_OPEN_STATE` / `RealtimeClientConnection` / `QuayFocusableObject` /
`QuayObjectUri` 均有其他读者，删除不会把兄弟导出变成新候选；重扫 `added=0`（§4）。

`diff --stat`（不含基线）：

```
 electron/appIdMigration.js                         | 15 +-
 server/modules/websocket/README.md                 | 14 -
 .../websocket/services/websocket-writer.service.ts | 38 ---
 src/modules/cockpit/hooks/useCockpitFocus.ts       | 96 -------
 4 files changed, 7 insertions(+), 148 deletions(-)
```

（README 的 Service Map 行与 “Writer Adapter (`WebSocketWriter`)” 小节同步删除，避免文档指向不存在的文件。）

### 3b. 补充批次（10 条删除项 / 10 个候选条目，全部来自固定种子样本）

| # | 样本 # | 删除项 | 消费者检查 | 处置 |
| --- | --- | --- | --- | --- |
| E1 | #4 | `server/modules/llm-gateway/llm-protocols.ts#isTruncatingStopReason` | 仅本文件 297/348 行内部调用 | 去 `export` |
| E2 | #5 | `server/cockpit-fleet-wiring.ts#COCKPIT_FLEET_CARDS_MAX_OUTPUT_BYTES` | 仅本文件 99 行内部使用 | 去 `export` |
| E3 | #6 | `server/modules/voice/voice-data.ts#VoiceDataClearResult` | 仅本文件 208/480 行内部使用 | 去 `export` |
| E4 | #7 | `server/modules/providers/services/sessions/sessions-watcher.service.ts#WatcherFileEventSink` | 仅本文件 443/446 行内部使用 | 去 `export` |
| E5 | #10 | `src/modules/command-palette/hooks/useSessionMessageSearch.ts#SessionMessageMatch` | 仅本文件 32/54 行内部使用 | 去 `export` |
| E6 | #11 | `server/modules/architecture/service.ts#DEFAULT_MAX_MEMBERS` | 仅本文件 1533 行内部使用 | 去 `export` |
| E7 | #13 | `server/modules/database/schema.ts#USER_NOTICE_DISMISSALS_TABLE_SCHEMA_SQL` | 仅本文件 705 行内部拼接 | 去 `export` |
| E8 | #20 | `scripts/voice-phase0-report.mjs#parseArgs` | 仅本文件 707 行内部调用 | 去 `export` |
| E9 | #1 | `server/modules/providers/list/codex/host/index.ts#CodexHostConnectionRegistry` | 类由 `codex-host-turn-runner.ts` 直接从源文件导入；barrel 再导出无读者 | 删 barrel 一行 |
| E10 | #9 | `server/modules/quay/service/index.ts#createQuayTaskIndex` | 由 `quay.service.ts` 直接从源文件导入；barrel 再导出无读者 | 删 barrel 一行 |

副作用核查：E1–E8 只去掉 `export`、符号仍被本文件使用；E9/E10 的源导出另有直接 reader，不会把源导出
变成新候选。重扫 `removed=10, added=0`。

## 4. 重扫与基线

命令：`node scripts/contraction-candidates/dead-exports.mjs --root . --json`（worktree，已合并 develop HEAD）。

| 读数 | before | after |
| --- | --- | --- |
| 候选总数 | 2,157 | **2,132** |
| `dead-export` | 2,154 | 2,131 |
| `unreferenced-module` | 3 | 1 |
| 与上一版快照比新增候选 | — | **0** |

基线刷新：`--emit-baseline --pretty > dead-exports-baseline.json`，条目 2,133 → **2,132**；
`--baseline` → `{"status":"ok","baselineCandidates":2132,"newCandidates":[]}`，**exit 0**。

**漂移披露（不隐藏）**：本任务开工时提交基线是 2,133，而同一棵 develop 树的实时读数是 2,157
（44 个 current-only 键、20 个 stale 键）。逐类归因：17 个 CodeBuddy settings 搬路径（旧键 stale /
新键 current）+ 1 个 scripts 改名，属“搬文件”的键形变化；其余 24 个是基线切出后兄弟任务落地的
新代码死导出（`check-change-impact-budget.mjs`、`acp-resident-host-driver-core.ts`、chat/voice/workspace
React-free owner 等）。因此 **2,133 − 25（本任务删除）− 20（stale 键裁剪）+ 44（新键）= 2,132**。
提交基线净降 **−1**；同一棵树上本任务的收缩是 2,157 → 2,132（−25）。若只看提交文件的 2,133→2,132，
−1 里已经扣掉了并发落地的 +24，因此必须与同树读数一起看。
基线“只降不升”的语义按前序任务先例执行：先合并 develop、再以实际树刷新并披露来源
（见 `5d073e9ae` 的 2,127→2,133）。

## 5. 验证

| 门 | 命令 | 读数 |
| --- | --- | --- |
| electron 受影响测试 | `node --test electron/tests/cloudpit-appid-migration.test.mjs` | 16 pass / 0 fail |
| websocket 模块测试 | tsx `--test server/modules/websocket/tests/*.test.ts` | 168 pass / 0 fail |
| 扫描器判据 | `node --test scripts/contraction-candidates/dead-exports.test.mjs` | 4 pass / 0 fail |
| 补充批次受影响测试 | tsx `--test`：llm-client / voice-data / sessions-watcher-mode / sessions-watcher-failure-guard / migrations-ensure-columns / codex-host-driver-multihost / cloudpit-goal-exit-gate | 40 pass / 0 fail |
| typecheck | `npm run typecheck` | 绿（root + server + scripts） |
| 变更面 lint | `npx oxlint`（全部改动目录/文件） | exit 0（仅既有 warning） |
| 全量 lint | `npm run lint` | **baseline-red**：23 条 develop 既有错误，位于未触碰文件 `src/modules/chat-session/hooks/sessionStore.ts`（21，react-hooks）与 `server/modules/settings/tests/codebuddy-models-json.test.ts`（2，boundaries）；与本次改动无关 |

## 6. 残余候选（未裁定，不得当“已裁”）

重扫后 2,132 条：`dead-export` 2,131 + `unreferenced-module` 1（`session-turn.port.ts`）；
confidence：high 1,154 / medium 978。

按模块（top）：

| 模块/目录 | 候选数 |
| --- | --- |
| `server/modules/providers` | 430 |
| `server/modules/quay` | 245 |
| `server/modules/observation` | 101 |
| `server/modules/architecture` | 79 |
| `src/modules/architecture` | 74 |
| `src/modules/cockpit` | 71 |
| `server/modules/mcp-gateway` | 55 |
| `server/modules/voice-realtime` | 54 |
| `shared/asr/asrInvariants.ts` | 48 |
| `scripts/mcp-smoke.mjs` | 47 |

按形态：

1. **barrel `index.ts` 死 re-export：651 条（648 medium）** —— 后续按 barrel 批量裁定；
2. **内部自用型 export**（定义文件内仍使用，只是没人 import）：主要形态，`high` 居多；
3. **`server/shared/ports`**：`session-turn.port.ts` 4 条 + 其余 port 的 type export —— 需先回答
   “port 文件是公共契约还是内部 seam”，再决定删 export 还是退役整文件；
4. **新增代码死导出（24 条，来自并发落地）**：`check-change-impact-budget.mjs` 6、
   `acp-resident-host-driver-core.ts` 4、chat/voice/git-panel/workspace owner types 14 —— 建议原责任任务
   或下一条 triage 批次处理；
5. **scripts/ 一次性脚本导出**（`mcp-smoke`、`resident-experiment`、`acceptance-instance` 等）——低风险但低收益。

策略保留（本次明确不删）：
- `server/shared/ports/session-turn.port.ts`（docstring 声明的 MCP gateway R2 seam；无外部消费者清单）；
- `src/modules/cockpit/workspace/hooks/useCockpitFocus.ts#CockpitFocusInput`（活路径上的未用 type export，
  不在本任务 Touches）。

## 7. anti-drift

`node --no-warnings .../anti-drift-touches-check.js --task gap-dead-export-triage --worktree <wt> --merge-target develop`
→ `ANTI-DRIFT OK: task gap-dead-export-triage — 17 actual file(s), all within declared Touches (18 glob(s))`，
exit 0。实际变更面 17 个文件（含 2 个删除、1 个新 docs、1 个基线、1 个 README、10 个补充批次源码）。
