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

<!-- dedup-ref -->
- 与 `codebuddy-permission-always-allow`（ready）只共享 `chat-control.service.ts` 一个文件：那是权限 decision 的 `scope:'always'` 贯通，机制与验收独立；本任务保留独立立案，先落地者合入 develop 后另一条再 merge。

## AC

- [ ] AC1 判据绿：`for f in server/modules/websocket/tests/chat-control-send.test.ts; do [ -f "$f" ] || { echo "缺判据文件：$f" >&2; exit 1; }; done; npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-control-send.test.ts` 退出 0；红态基线逐字记录（当前 `tests 4 / pass 3 / fail 1`，失败位置 `chat-control-send.test.ts:263`，actual `FORBIDDEN` expected `SESSION_NOT_FOUND`）与修复后计数。
- [ ] AC2 读数 (d) 恢复：已认证调用方（`userId: 1`）+ 未知会话返回 `{ ok:false, code:'SESSION_NOT_FOUND' }`，`chatRunRegistry.getRun('no-such-session') === undefined`；贴出 `control-send (d) missingSession=... missingGetRun=undefined` 读数。
- [ ] AC3 枚举防护仍在：新增用例中 `userId: null` 与 `''` 对未知会话均返回 `FORBIDDEN`、不得登记运行；对已存在会话同样 `FORBIDDEN`；贴出两组读数。
- [ ] AC4 入口仍是先调用的共享闸：`npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-control-access.test.ts` 退出 0 且 `(b) entryCalls=10` 读数不变；贴出改动后 `send` 中 `accessEntry(deps)` 仍位于 `!session` 归类之前的代码切片。
- [ ] AC5 (a)(b)(c)(e) 读数仍绿：判据输出中贴出 `(a) releasedAtReturn=false ...`、`(b) returnedRunId=... registryRunId=... status=running`、`(c) statusAfterRelease=completed unhandledRejections=0`、`(e) socketReferences=[]`。
- [ ] AC6 取假形态三条（先提交实现再变异，每条记录变异 diff、逐字失败行、恢复命令、恢复后重跑绿）：(i) `send` await 运行结束 ⇒ AC5 的 (a) 红；(ii) 返回自造 id ⇒ (b) 红；(iii) 未知会话先登记运行 ⇒ AC2 红。
- [ ] AC7 回归与仓库门：`npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-control-access.test.ts server/modules/websocket/tests/chat-control-ownership.test.ts server/modules/websocket/tests/chat-edit-send.test.ts server/modules/websocket/tests/chat-run-registry.test.ts server/modules/websocket/tests/chat-stop-task.test.ts server/modules/websocket/tests/chat-background-task.test.ts` 退出 0；`npm run typecheck` 退出 0；`npm run lint` 无 `: error `（写明计数）。若某条红与本次改动无关，先在未改动树上复现同一条红并逐字记录，不得计入本任务。
- [ ] AC8 `git diff --stat develop...HEAD` 与 `## Touches` 逐条对齐（列出实际改动文件）；若被迫写 Touches 之外的文件，先用 task_write 补进 Touches 再写。

## DoD

- 未知会话在已认证调用方下真的返回 `SESSION_NOT_FOUND`，且注册表里确实没有该会话的运行；未认证调用方对未知会话仍返回与“无权”相同的 `FORBIDDEN`——三条读数均由判据实测，不是“实现看起来对”。
- 共享访问入口仍是所有控制动作的唯一入口且先于存在性归类被调用（AC-232 判据的 10 次计数不变），没有用“把 `!session` 提到入口之前”的捷径换绿。
- 三条取假形态先红后恢复，变异 diff、逐字失败行、恢复命令齐全；`send` 与其余动作的既有判据全绿。
- 其余四个控制动作的拒绝归类、传输处理器与 WebSocket 协议逐字不变。

## Touches

- server/modules/websocket/services/dispatch/chat-control.service.ts
- server/modules/websocket/tests/chat-control-send.test.ts
- tasks/gap-ac230-send-not-found-after-access-entry.md
