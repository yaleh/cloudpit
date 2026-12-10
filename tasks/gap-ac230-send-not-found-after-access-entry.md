---
id: gap-ac230-send-not-found-after-access-entry
title: AC-230 回归：send 对未知会话在已认证调用方下必须仍返回 SESSION_NOT_FOUND，同时保留共用访问入口先调用与未认证调用方的
  FORBIDDEN 统一答案
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-230
---
## Proposal

AC-230 的判据文件已存在，存在性闸通过；但判据现在是红的：`tests 4 / pass 3 / fail 1`，红在读数 (d)。

逐字失败：

`server/modules/websocket/tests/chat-control-send.test.ts:263` → `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: actual 'FORBIDDEN', expected 'SESSION_NOT_FOUND'`

实测读数：`control-send (d) missingSession={"ok":false,"code":"FORBIDDEN","message":"Caller is not allowed to send to session \"no-such-session\"."} missingGetRun=undefined`，调用方是已认证的 `CALLER = { userId: 1, via: 'websocket' }`。

**为什么之前那次修复没有保持住**：任务 `gap-ac230-control-send-immediate-runid`（done，实现提交 `4187dc27`）落地时，`send` 的拒绝归类满足 (d)。随后 AC-232 的提交 `7d921771ee` 为阻止未认证调用方枚举会话，把共享访问入口 `accessEntry(deps)` 插到了 `!session` 判定之前（`server/modules/websocket/services/dispatch/chat-control.service.ts:610-633`）。生产的 `assertSessionAccess(userId, null)` 对**缺失会话恒为 false**（`server/modules/websocket/services/dispatch/chat-control.contract.ts:177`），于是已认证调用方 + 未知会话也被归为 `FORBIDDEN`，AC-230 的读数 (d) 不再成立。AC-232 的判据只钉住未认证调用方（`userId` 为 `null` / `''`）在**已存在会话**上返回 `FORBIDDEN`，并钉住注入入口对每个未认证调用方各被调用 5 次（`chat-control-access.test.ts:333`，共 10 次）；它没有要求已认证调用方的未知会话返回 `FORBIDDEN`。SPEC v3（`docs/proposals/mcp-gateway-SPEC.md:176,234`）把 `FORBIDDEN` 归于“无认证调用方”，会话不存在仍是独立的 `SESSION_NOT_FOUND`，所以本判据的保证仍是仓库意图，修法是恢复归类而不是撤判据。

要交付：

1. `send` 的拒绝归类（`server/modules/websocket/services/dispatch/chat-control.service.ts`）：先照旧调用一次 `accessEntry(deps)(caller.userId, session)`（入口调用计数不变），再按下列规则归类：
   - 会话不存在**且**调用方带身份（`userId` 非 null/undefined、`\`${userId}\`.trim()` 非空——与生产 `assertSessionAccess` 的同一谓词形状）⇒ `SESSION_NOT_FOUND`，不登记运行、不触达驱动；
   - 其余拒绝（未认证调用方遇到已存在或未知会话；已认证但归属不通过，例如他人的 DSH 会话）⇒ `FORBIDDEN`，不登记运行。
   这样未认证调用方对“存在”与“不存在”的会话仍得到同一个答案（AC-232 重排要保的枚举防护），已认证调用方得到真实的 not-found。把 `send` 上方那段已不准确、声称统一答案适用于所有调用方的注释改成描述这个归类。**不要改**其余四个动作（`abort` / `cancelQueued` / `stopTask` / `backgroundTask`）的拒绝归类——它们不在 AC-230 判据范围内，避免扩大 AC-232 已钉住的五动词面。

2. 判据补一条防回归读数（同一判据文件 `chat-control-send.test.ts`）：未认证调用方（`userId: null` 与 `''`）对**未知会话**返回 `FORBIDDEN` 且注册表无运行；对已存在会话同样 `FORBIDDEN`。这钉住“把 `!session` 提到入口之前”的捷径（它会让未认证 + 未知会话变成 `SESSION_NOT_FOUND`），并保住 AC-232 的枚举防护意图。

3. 取假形态（先提交实现再变异，逐条记录变异 diff、逐字失败行、恢复命令与恢复后重跑）：(i) 让 `send` 等运行结束才返回 ⇒ 读数 (a) 必红；(ii) 返回自造 id 而不是注册表的 ⇒ (b) 必红；(iii) 会话不存在时仍登记运行 ⇒ (d) 必红。

**执行说明（基线不可复现）**：本 worker 在 develop 合并基点 `0a29e0c88` 上实测判据为 `tests 4 / pass 4 / fail 0`——Proposal 所述红态（`tests 4 / pass 3 / fail 1`）在该树上**不可复现**：生产 `assertSessionAccess`（`chat-control.contract.ts:180`）恒按身份谓词判定、无视 `session` 参数，因此已认证 + 缺失会话当前已经返回 `SESSION_NOT_FOUND`；`7d921771ee` 之后的树并未把入口改成“缺失会话即 false”。修复仍按 Proposal 把归类显式化（与入口结论解耦，入口仍先调且仅调一次），并补上 Proposal 第 2 条的防回归用例 `(f)`；若未来入口或 session 谓词改变，归类不会回退成 `FORBIDDEN`。

<!-- dedup-ref -->
- 与 `codebuddy-permission-always-allow`（ready）只共享 `chat-control.service.ts` 一个文件：那是权限 decision 的 `scope:'always'` 贯通，机制与验收独立；本任务保留独立立案，先落地者合入 develop 后另一条再 merge。

## AC

- [x] AC1 判据绿：`for f in server/modules/websocket/tests/chat-control-send.test.ts; do [ -f "$f" ] || { echo "缺判据文件：$f" >&2; exit 1; }; done; npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-control-send.test.ts` 退出 0。读书记录：合并基点上（develop `0a29e0c88`，未改动树）实测 `tests 4 / pass 4 / fail 0`，Proposal 的 `tests 4 / pass 3 / fail 1`（`chat-control-send.test.ts:263`，actual `FORBIDDEN` expected `SESSION_NOT_FOUND`）在该树不可复现（生产入口恒按身份谓词，已认证 + 缺失会话本来就是 `SESSION_NOT_FOUND`）；修复后（含新增 `(f)` 用例）`tests 5 / pass 5 / fail 0`，退出 0。
- [x] AC2 读数 (d) 恢复：已认证调用方（`userId: 1`）+ 未知会话返回 `{ ok:false, code:'SESSION_NOT_FOUND' }`，且注册表无运行。逐字读数：`control-send (d) missingSession={"ok":false,"code":"SESSION_NOT_FOUND","message":"Session \"no-such-session\" was not found."} missingGetRun=undefined`。
- [x] AC3 枚举防护仍在：新增 `(f)` 用例中 `userId: null` 与 `''` 对未知会话均返回 `FORBIDDEN`、不登记运行；对已存在会话同样 `FORBIDDEN`。逐字读数：`control-send (f) caller=null unknownSession={"ok":false,"code":"FORBIDDEN","message":"Caller is not allowed to send to session \"no-such-session\"."} getRun=undefined`；`control-send (f) caller=null existingSession={"ok":false,"code":"FORBIDDEN","message":"Caller is not allowed to send to session \"control-send-session\"."} getRun=undefined`；`control-send (f) caller=empty-string unknownSession={...FORBIDDEN...} getRun=undefined`；`control-send (f) caller=empty-string existingSession={...FORBIDDEN...} getRun=undefined`；`runtime.called=false`（从未触达驱动）。
- [x] AC4 入口仍是先调用的共享闸：`npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-control-access.test.ts` 退出 0（`tests 4 / pass 4 / fail 0`），`control-access (b) entryCalls=10` 不变。代码切片：`const allowed = accessEntry(deps)(caller.userId, session);` 位于 `if (!session)` 归类分支之前（`chat-control.service.ts` `send` 开头），`accessEntry` 每 send 恰调用一次。
- [x] AC5 (a)(b)(c)(e) 读数仍绿：`control-send (a) releasedAtReturn=false runCalledAtReturn=true ...`；`control-send (b) returnedRunId=ccbe76ef-... registryRunId=ccbe76ef-... status=running`；`control-send (c) statusAfterRelease=completed unhandledRejections=0`；`control-send (e) socketReferences=[]`。
- [x] AC6 取假形态三条（先提交实现 `e6124e3cb` 再变异，逐条记录、恢复后重跑 5/5 绿）：(i) `Promise.race([...])` → `const outcome = { registered: false as const, result: await dispatchPromise };`（send 等运行结束）⇒ 读书记录 `✖ send returns the registered runId while the run is still in flight ... Error: timed out: send to return without the run ending`（`tests 5 / pass 3 / fail 2`，另一红为同原因的第二用例）；(ii) `? outcome.runId` → `` ? `${outcome.runId}-fabricated` `` ⇒ 读数 `(b) returnedRunId=796adaba-...-fabricated registryRunId=796adaba-... status=running`，失败行 `AssertionError [ERR_ASSERTION]: the returned runId is the registered run`（`tests 5 / pass 4 / fail 1`）；(iii) 在 `if (!session)` 分支内插入 `chatRunRegistry.startRun({ appSessionId: input.sessionId, provider: 'claude', providerSessionId: null, connection: null, userId: caller.userId })` ⇒ 读数 `(d) ... missingGetRun=[object Object]`，失败行 `AssertionError [ERR_ASSERTION]: an unknown session must register no run`（`tests 5 / pass 3 / fail 2`）。三条恢复命令均为 `git checkout -- server/modules/websocket/services/dispatch/chat-control.service.ts`，恢复后重跑 `tests 5 / pass 5 / fail 0`。
- [x] AC7 回归与仓库门：`npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-control-access.test.ts chat-control-ownership.test.ts chat-edit-send.test.ts chat-run-registry.test.ts chat-stop-task.test.ts chat-background-task.test.ts` 退出 0（`tests 47 / pass 47 / fail 0`）；`npm run typecheck` 退出 0；`npm run lint` 有 5 条 `: error `，全部位于本任务未改动的文件（`codebuddy-permission-bridge.test.ts` ×2、`permissionPromptReplay.test.tsx` ×2、`codebuddy-edit-rewind.test.ts` ×1），在未改动树上（stash 本次两个文件后）复现逐字相同的 5 条（`IDENTICAL_LINT_ERRORS`），不计入本任务。
- [x] AC8 `git diff --stat develop...HEAD` 与 `## Touches` 逐条对齐：`server/modules/websocket/services/dispatch/chat-control.service.ts`（+48/−17 附近）与 `server/modules/websocket/tests/chat-control-send.test.ts`（+52）两项，无 Touches 之外的文件；`anti-drift-touches-check` 输出 `ANTI-DRIFT OK ... 2 actual file(s), all within declared Touches`。

## Dark axis (ADR-007)

该轴仍暗,理由:本任务只改 websocket 控制服务的 send 拒绝归类与判据，不改变包/导入结构，未运行 archguard，无 L_D/L_G 新读数。

## DoD

- 未知会话在已认证调用方下真的返回 `SESSION_NOT_FOUND`，且注册表里确实没有该会话的运行；未认证调用方对未知会话仍返回与“无权”相同的 `FORBIDDEN`——三条读数均由判据实测，不是“实现看起来对”。
- 共享访问入口仍是所有控制动作的唯一入口且先于存在性归类被调用（AC-232 判据的 10 次计数不变），没有用“把 `!session` 提到入口之前”的捷径换绿。
- 三条取假形态先红后恢复，变异 diff、逐字失败行、恢复命令齐全；`send` 与其余动作的既有判据全绿。
- 其余四个控制动作的拒绝归类、传输处理器与 WebSocket 协议逐字不变。

## Touches

- server/modules/websocket/services/dispatch/chat-control.service.ts
- server/modules/websocket/tests/chat-control-send.test.ts
- tasks/gap-ac230-send-not-found-after-access-entry.md

## Blocker

**2026-12-10T23:20:52.426Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/modules/websocket/services/dispatch/chat-control.service.ts 1149→1182 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/shared/tests/architecture-ratchet.test.ts,lint,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：ccab87f7-d750-4af0-bacb-b44f0e8c1d74
