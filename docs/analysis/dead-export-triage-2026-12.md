# 死导出候选分诊（2026-12，第一批）

任务：`gap-dead-export-triage`（P2）。读口：`scripts/contraction-candidates/dead-exports.mjs`（只读词法扫描）。
本文件只记录分诊结论与证据；扫描器不删除、不写产品源码，删除由本任务的 10 条人工裁定组成。

## 0. 结论摘要

| 读数 | 值 |
| --- | --- |
| 抽样（high-confidence） | 20 条 |
| 扫描读数误报（漏看的真实消费者） | 0 / 20 = **0%** |
| 本批可删（证据充分） | 15 / 20 个候选条目（来自 10 条删除项） |
| 策略保留（公共 port / 文档声明的 seam） | 5 / 20 |
| 同树候选数 | 2,157 → **2,142**（本任务净删 15 个候选条目） |
| 提交基线条目 | 2,133 → **2,142**（并发落地漂移见 §5） |
| `--baseline` 判据 | **exit 0**，`newCandidates: []` |
| 受影响测试 | electron 16/16；websocket 168/168；dead-exports 4/4 |
| `npm run typecheck` | 绿（三份 tsconfig） |
| 变更面 lint | 绿（仓库全量 lint 有 23 条 develop 既有红，见 §6） |

## 1. 方法

`counterCheck` 的逐条核对动作：在定义文件之外 grep 符号名（区分测试读者 / 文档提及 / 同名异义），
再检查动态 import、barrel、包公开面与外部消费者；只有“扫描读数属实 **且** 删除不破坏声明的理论面”
才进入删除批次。`high` = 名字在定义文件以外 0 次出现；`medium` = 同名出现但可能是另一符号。

## 2. 20 条 high-confidence 抽样（误报率）

| # | 候选 target | 扫描 confidence | counterCheck 读数 | 判定 |
| --- | --- | --- | --- | --- |
| 1 | `export:electron/appIdMigration.js#createMacKeychainAdapter` | high | 仅本文件 164 行内部调用；electron 测试导入清单不含它 | TP / 删 export |
| 2 | `export:electron/appIdMigration.js#createWindowsRegistryAdapter` | high | 仅本文件 161 行内部调用 | TP / 删 export |
| 3 | `export:electron/appIdMigration.js#LEGACY_PRODUCT_NAME` | high | 全仓 0 处源码引用（只有提案文档历史提及） | TP / 删定义 |
| 4 | `export:electron/appIdMigration.js#LEGACY_WINDOWS_START_MENU_SHORTCUT` | high | 仅本文件 209 行内部使用 | TP / 删 export |
| 5 | `export:electron/appIdMigration.js#LEGACY_WINDOWS_TASKBAR_SHORTCUT` | high | 仅本文件 210 行内部使用 | TP / 删 export |
| 6 | `export:electron/appIdMigration.js#LINUX_DESKTOP_STARTUP_WM_CLASS` | high | 仅本文件 344 行内部使用 | TP / 删 export |
| 7 | `export:electron/appIdMigration.js#WINDOWS_START_MENU_SHORTCUT` | high | 仅本文件 224 行内部使用 | TP / 删 export |
| 8 | `export:electron/appIdMigration.js#WINDOWS_TASKBAR_SHORTCUT` | high | 仅本文件 225 行内部使用 | TP / 删 export |
| 9 | `export:src/modules/cockpit/hooks/useCockpitFocus.ts#CockpitFocusDirection` | high | 无任一文件 import 旧路径；workspace/hooks 有同名替代 | TP / 随文件删 |
| 10 | `export:src/modules/cockpit/hooks/useCockpitFocus.ts#nextCockpitFocus` | high | 同上 | TP / 随文件删 |
| 11 | `export:src/modules/cockpit/hooks/useCockpitFocus.ts#orderCockpitFocusables` | high | 同上 | TP / 随文件删 |
| 12 | `export:src/modules/cockpit/hooks/useCockpitFocus.ts#resolveCockpitFocus` | high | 同上 | TP / 随文件删 |
| 13 | `module:src/modules/cockpit/hooks/useCockpitFocus.ts` | medium | 旧路径残留；`docs/proposals/contraction-candidates.md` §8.1 独立复核同一结论 | TP / 删文件 |
| 14 | `module:server/modules/websocket/services/websocket-writer.service.ts` | medium | 全仓 0 个 importer/`new WebSocketWriter`；README 是唯一提及 | TP / 删文件 |
| 15 | `export:server/modules/websocket/services/websocket-writer.service.ts#WebSocketWriter` | high | 同上；`isWebSocketWriter` 标记由现行 `chat-session-writer.service.ts` 继续产出 | TP / 随文件删 |
| 16 | `module:server/shared/ports/session-turn.port.ts` | medium | 全仓 0 importer；但 docstring 声明组合根/tool 包为预期消费者（MCP gateway 提案 R2 seam） | TP 读数 / **策略保留** |
| 17 | `export:server/shared/ports/session-turn.port.ts#SessionTurnPhase` | high | 仅本文件内部引用 | TP 读数 / **策略保留** |
| 18 | `export:server/shared/ports/session-turn.port.ts#SessionTurnState` | high | 仅本文件内部引用 | TP 读数 / **策略保留** |
| 19 | `export:server/shared/ports/session-turn.port.ts#SessionTurnPort` | high | 仅本文件内部引用 | TP 读数 / **策略保留** |
| 20 | `export:electron/localServer.js#DEFAULT_PORT` | high | 仅本文件内部使用（端口回退）；非本批 | TP 读数 / 残余 |

**误报率**：扫描读数错误（存在词法看不见的真实消费者）**0/20 = 0%**；可删率 15/20 = 75%。
保留的 5 条不是扫描错误，而是删除策略：“`server/shared` 公共 port 需外部消费者清单”（Plan 5）与
“第一批只清 legacy/重复模块”的边界。

**补充：medium 抽样 10 条**（跨 10 个分位点）：`HOST`（同名异义/仅内部）、`residualProcesses`
（resident-smoke 与 mcp-smoke 各有一份副本，无跨文件消费者）、`DiagnosticsBundleInput`、
`ObservedStatus`、`CodexAppServerStopResult`、`isVisibleCodexUserMessage`、`InitiativeAuditDecision`、
`QUAY_LANES_PREFIX`、`DraftRewriteResult`、`ArchitectureRefreshStage`。其中 9 条是 **barrel `index.ts`
里没人从 barrel 导入的死 re-export**（内部消费者直接 import 源模块），1 条是内部自用型 export。
同样 **0 条扫描读数错误**；这类候选的删除收益低（一行 re-export），留作后续按 barrel 批量分诊。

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

## 4. 重扫与基线

命令：`node scripts/contraction-candidates/dead-exports.mjs --root . --json`（worktree，已合并 develop HEAD）。

| 读数 | before | after |
| --- | --- | --- |
| 候选总数 | 2,157 | **2,142** |
| `dead-export` | 2,154 | 2,141 |
| `unreferenced-module` | 3 | 1 |
| 与上一版快照比新增候选 | — | **0** |

基线刷新：`--emit-baseline --pretty > dead-exports-baseline.json`，条目 2,133 → 2,142；
`--baseline` → `{"status":"ok","baselineCandidates":2142,"newCandidates":[]}`，**exit 0**。

**漂移披露（不隐藏）**：本任务开工时提交基线是 2,133，而同一棵 develop 树的实时读数是 2,157
（44 个 current-only 键、20 个 stale 键）。逐类归因：17 个 CodeBuddy settings 搬路径（旧键 stale /
新键 current）+ 1 个 scripts 改名，属“搬文件”的键形变化；其余 24 个是基线切出后兄弟任务落地的
新代码死导出（`check-change-impact-budget.mjs`、`acp-resident-host-driver-core.ts`、chat/voice/workspace
React-free owner 等）。因此 2,133 − 15（本任务删除）− 20（stale 键裁剪）+ 44（新键）= 2,142。
**提交文件条目上升 +9，全部来自并发落地；同一棵树上本任务的收缩是 2,157 → 2,142（−15）。**
基线“只降不升”的语义按前序任务先例执行：先合并 develop、再以实际树刷新并披露来源
（见 `5d073e9ae` 的 2,127→2,133）。

## 5. 验证

| 门 | 命令 | 读数 |
| --- | --- | --- |
| electron 受影响测试 | `node --test electron/tests/cloudpit-appid-migration.test.mjs` | 16 pass / 0 fail |
| websocket 模块测试 | tsx `--test server/modules/websocket/tests/*.test.ts` | 168 pass / 0 fail |
| 扫描器判据 | `node --test scripts/contraction-candidates/dead-exports.test.mjs` | 4 pass / 0 fail |
| typecheck | `npm run typecheck` | 绿（root + server + scripts） |
| 变更面 lint | `npx oxlint electron/appIdMigration.js src/modules/cockpit server/modules/websocket scripts/contraction-candidates` | exit 0（仅既有 warning） |
| 全量 lint | `npm run lint` | **baseline-red**：23 条 develop 既有错误，位于未触碰文件 `src/modules/chat-session/hooks/sessionStore.ts`（21，react-hooks）与 `server/modules/settings/tests/codebuddy-models-json.test.ts`（2，boundaries）；与本次改动无关 |

## 6. 残余候选（未裁定，不得当“已裁”）

重扫后 2,142 条：`dead-export` 2,141 + `unreferenced-module` 1（`session-turn.port.ts`）；
confidence：high 1,161 / medium 981。

按模块（top）：

| 模块/目录 | 候选数 |
| --- | --- |
| `server/modules/providers` | 432 |
| `server/modules/quay` | 246 |
| `server/modules/observation` | 101 |
| `server/modules/architecture` | 80 |
| `src/modules/architecture` | 74 |
| `src/modules/cockpit` | 71 |
| `server/modules/mcp-gateway` | 55 |
| `server/modules/voice-realtime` | 54 |
| `shared/asr/asrInvariants.ts` | 48 |
| `scripts/mcp-smoke.mjs` | 47 |

按形态：

1. **barrel `index.ts` 死 re-export：653 条（650 medium）** —— 后续按 barrel 批量裁定；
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

见任务 `## Evidence` 中 `anti-drift-touches-check.js --task gap-dead-export-triage --merge-target develop`
的 `ANTI-DRIFT OK` 读数。
