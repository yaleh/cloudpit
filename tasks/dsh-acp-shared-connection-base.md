---
id: dsh-acp-shared-connection-base
title: 把 DshAcpHost 迁入 agy/codebuddy 共享 ACP connection base
status: ready
labels:
  - gap
  - architecture
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

`tasks/gap-routine-architecture-analysis-dup-agy-codebuddy-acp-transport-fork.md`（done）的 requested action 明确要求「Scope the extract to the three learners (agy, codebuddy, dsh)」，但实际只抽了 agy/codebuddy。DSH 仍是手写 `server/modules/providers/list/dsh/acp/host.ts`，于是 watchdog、late-reply、cancel gate 三个已验证的修复都要重新移植一遍——本次 120s 超时就是后果。

## AC

- [x] `DshAcpHost` 的 envelope（spawn、process group、NDJSON 成帧、请求关联、server request 应答、退出/关闭）改由 shared base 提供；DSH 特有行为（exact pin、`compression:none` patch、per-host credentials、`session/cancel` notification、方法白名单）保留在 seam 上。
- [x] 迁移后 `dsh-progress-aware-prompt-ceiling` / `dsh-timeout-cancel-and-late-reply` / `dsh-timeout-cancelling-gate` 的测试全绿。
- [x] `npm run typecheck` 与 `architecture-ratchet` / `server-import-cycle-budget` 全绿，basline 变更有记录。
- [x] 负控制：回退到手写 host 时，至少一条共享行为断言必须红。

## DoD

贴迁移前后 clone-group 读数（agy/codebuddy/dsh 三方）、typecheck 与门读数；真实 app 跑一轮 DSH 对话无回归。

## Evidence

### 实现（commit `15e2572e0`，分支 `task/dsh-acp-shared-connection-base`）

- `server/modules/providers/list/dsh/acp/host.ts`：`DshAcpHost extends AcpConnectionBase<AcpLaunch, PendingRequest>`。spawn/readline/NDJSON/进程组/请求关联/server-request 应答/退出/幂等关闭全部来自 shared base 与 shared transport；DSH seam 保留：exact launch facts（`@deepseek-ai/dsh@0.2.2-rc.5`、`--profile acp`）、`compression:none` overlay、per-host credentials（`credentials.yaml` + `owner.json` 记账与孤儿回收）、`DSH_VERIFIED_ACP_METHODS` / `DSH_ACP_NOTIFICATIONS` 白名单、`session/update` → `onUpdate` 路由、`session/request_permission` 决策。`start()` 仍是显式入口；`stop()` 仍返回 `ProcessGroupStopResult` 并在 group empty 后删除凭据目录。host.ts 714 → 597 行（本分支 251 deletions / 194 insertions，跨 4 文件）。
- `shared/base/acp-connection.ts`：新增 `connectionLabel`（DSH 传 `DSH ACP host`，关闭/不可用句子逐字不变）、可覆写的 `terminateTransport()` / `takeTransport()`、RPC error 的 `data` 字段。
- `shared/base/acp-transport.ts`：`stopReading()` 暴露最后一次进程组 stop 读数，供 `stop()` 的返回类型保留，而无需第二份进程组实现。
- `dsh-resident-acp.test.ts`：新增共享 envelope 断言（负控制载体）。

### 迁移前后 clone-group 读数（agy / codebuddy / dsh 三方）

archguard `@yalehwang/archguard` 0.1.45 `detectDuplicates(root, ['server'], …)` 直接 import 运行（同一实现，无 MCP）：

| 阈值 | 迁移前（develop 主检出） | 迁移后（本 worktree） |
| --- | --- | --- |
| `minStatements=6,minTokens=50` | `groupCount=4`，含 ACP 成员的组 2 | `groupCount=4`，含 ACP 成员的组 2 |
| `minStatements=4,minTokens=20` | `groupCount=13`，含 ACP 成员的组 2 | `groupCount=13`，含 ACP 成员的组 2 |

两轮 ACP 成员组逐字段相同：`293f7644132480b3`（agy/codebuddy `…CurrentMode`，14 stmts/142 tok）与 `cb5e4bb158bec41a`（agy/dsh `…PermissionToolName`，6 stmts/77 tok）。**如实说明**：手写 DSH host 在检测器阈值下本来就不是逐字克隆（envelope 结构平行但语句不同），所以 groupCount 不变；本任务消除的是「第三份 envelope 实现」这一结构事实，读数以结构面补足：

- `DshAcpHost` / `AgyAcpConnection` / `CodebuddyAcpConnection` 三个 learner 现在都 `extends AcpConnectionBase`（迁移前 2/3）。
- `readline.createInterface` 与 `detached: true` 的 spawn 副本不再出现在 `dsh/acp/host.ts`（迁移前该文件各有一份，现只余 `shared/base/acp-transport.ts` 的实现）。
- `server/modules/providers/list/dsh/acp/host.ts` 714 → 597 行。

### 兄弟任务测试兼容性（迁移后全绿）

`dsh-timeout-cancelling-gate` 的 4 条判据已在 develop，直接在本分支跑绿（`dsh-read-facets.test.ts`：gate 幂等/早开、timeout 后串行化、`session is already active` 有界重试一次、abort 后下一轮正常）。

`dsh-progress-aware-prompt-ceiling`（分支 `task/dsh-progress-aware-prompt-ceiling` @ `255bae1d5`）与 `dsh-timeout-cancel-and-late-reply`（分支 `task/dsh-timeout-cancel-and-late-reply` @ `3d4f8aad4`）**尚未落地 develop**（两者 status=ready，卡在 develop 共享的 claude name-mirror suite 红）。为取得真实读数，分别建 detached scratch worktree，把本迁移的 shared base + 按 seam 移植的 host.ts 合入其分支树后跑它们自己的判据：

- progress-aware：`npx tsx --tsconfig server/tsconfig.json --test dsh-contract + dsh-resident-acp + dsh-read-facets + dsh-permission-bridge + dsh-transcript-history` → **tests 52 / pass 52 / fail 0**；`npx tsc --noEmit -p server/tsconfig.json` → exit 0。
- late-reply：`… --test dsh-permission-bridge + dsh-resident-acp + dsh-read-facets + dsh-contract` → **tests 40 / pass 40 / fail 0**；`tsc` → exit 0。

移植只用到本迁移提供的 seam：watchdog 走 `observeInboundFrame`（`session/update` 续期）+ `settleReply`/`abandonPending` + 自己的 `request()`；late-reply 走 `settleReply`/`abandonPending` + `retainLateReply`。base 无需为任一兄弟再改 API（除已含的 RPC error `data`）。scratch worktree 已删除，未进入交付树，也未把兄弟任务的文件写进本任务 Touches。

### 迁移后本分支 DSH 判据

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-*.test.ts` → **tests 68 / pass 67 / fail 0 / skipped 1**（skip 为 `dsh-real-app-acceptance` 的真实凭据臂，需显式 opt-in；非本次改动引入）。
- 共享 base 回归：`agy-resident-acp` / `agy-acp-prompt-watchdog` / `agy-acp-ceiling-progress` / `codebuddy-resident-acp` / `codebuddy-request-ceiling` / `codebuddy-reject-settlement` / `codebuddy-capability-measurements` → **48 pass / 0 fail**。

### 门读数

- `npm run typecheck`（client + server + scripts 三个 tsconfig）→ **exit 0**。
- `server/shared/tests/architecture-ratchet.test.ts` + `server/shared/tests/server-import-cycle-budget.test.ts` → **tests 22 / pass 22 / fail 0**。
- baseline 变更记录：**无需改动任何 baseline 文件**。`architecture-ratchet` 的 oversize 基线未含本次三个文件；`host.ts` 只降不升（714→597），`acp-connection.ts` 327→352、`acp-transport.ts` 203→213 均在 800 行之下且不在基线内；import-cycle 基线 groups 逐成员一致（`(b) readings agree: static-only SCCs=[] vs static+dynamic=[]`）。

### 负控制（回退到手写 host）

在本 worktree 用 `git show develop:server/modules/providers/list/dsh/acp/host.ts` 覆盖迁移后的 host，跑新增判据 `--test-name-pattern="shared ACP envelope"`：

```
✖ the shared ACP envelope owns the DSH host (negative control)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  false !== true
      at dsh-resident-acp.test.ts:220 (assert.equal(host instanceof AcpConnectionBase, true))
ℹ pass 0 / fail 1
```

恢复迁移后的 host（`git checkout -- …/host.ts`）→ `tests 6 / pass 6 / fail 0`。即：把 envelope 复制回 DSH，共享行为断言必红。

### 真实 app：一轮 DSH 对话无回归

隔离实例（私有 HOME / CLOUDPIT_HOME / DB / 端口 `33029`；TMPDIR 为短私有目录，避开 unix-socket 108 字符上限），服务端用本 worktree 源码入口 `tsx --tsconfig server/tsconfig.json server/index.ts`（client `dist/` 复用主检出的构建，本次只改服务端），真实 `@deepseek-ai/dsh@0.2.2-rc.5` + 本机 LiteLLM（`http://127.0.0.1:26510/v1`，model `v4.1flash`，凭据只读进内存、未记录）。产品自身 API 完成注册/onboarding/建项目/`PUT /api/settings/dsh/profile`/建 resident session，真实 Chromium 走标准登录表单与会话页 composer（placeholder `… ask DeepSeek anything...`）发送一条 prompt。

读数（`tmp/dsh-shared-base-real/run-1797056442698/readings.json`，screenshot `01-dsh-turn.png`）：

- `markerVisible=true`（assistant 回包 `DSH_SHARED_BASE_dfcf53d0` 在页面可见）
- `provider="dsh"`，`frameCount=10`
- `errorFrames=[]`，`completeFrames=[{exitCode:0, aborted:false}]`
- `pageErrors=[]`，`wallMs=5135`，`result.ok=true`
- `health.status="ok"`，`worktreeHead=15e2572e0`

已知且非本次引入：`GET /api/providers/sessions/<id>/messages` 返回 `messages: []`（total 0）——这是 develop 上 DSH 仍挂 M1 空读面的既有缺口，由 ready 的 `dsh-transcript-history-read-face` 拥有；本任务未触碰该读面，故不把它计入回归判定。

## ADR-007

- L_G server-import-cycle-budget: cycles=0, nodes=124, unresolvedInternal=17, nonLiteralDynamic=2, staticOnlySccs=0, staticDynamicSccs=0
- L_G architecture-ratchet: groupCount=0, baselineFilesRaised=0, manifestDirs=125

## Touches

- tasks/dsh-acp-shared-connection-base.md
- server/modules/providers/list/dsh/acp/host.ts
- server/modules/providers/shared/base/acp-connection.ts
- server/modules/providers/shared/base/acp-transport.ts
- server/modules/providers/tests/dsh-resident-acp.test.ts

## Blocker

**2026-12-12T06:41:31.350Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts:   AssertionError [ERR_ASSERTION]: the frame's title must be the transcript's own newest title byte for byte (frame=null transcript="镜像延迟标题 6d611a8e latency title") [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts,server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts]
- run_id：wk-prod-anchor
- session_id：bd2a8478-763e-4b07-86cf-8a59e5f47fe1
