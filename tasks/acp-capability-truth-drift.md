---
id: acp-capability-truth-drift
title: ACP provider capability 与已达成 AC 漂移：dsh/agy 的 permissionRequests 与
  unattendedTurns
status: ready
labels:
  - gap
  - defect
  - capability
parent: null
children: []
extra: {}
---
## Proposal

`provider-capabilities.service.ts` 中多处声明停留在早期里程碑：

- `:478` dsh `supportsPermissionRequests:false`，注释称 bridge 是 M2b；但 `tasks/dsh-provider-m2b-permission-bridge.md` 与 `AC-496` 均已 achieved，M3 真实 app 实测 allow/reject 权限卡可用。agy 同类为 `true`（`:560`）。
- `:502` dsh `unattendedTurns:false // no approval bridge until M2b`，同样过期；`approval-bridge.ts` 已实现无人值守同步拒绝 + 通知。
- agy `:578` `unattendedTurns:false // unmeasured`，但 `AC-484`（agy 权限请求接审批且无人值守不挂起）已 achieved。

能力表是 UI 与测试的共同事实源，漂移会让已实现能力在前端不可达，也让「如实声明」失去意义。

## AC

- [x] 上述三处声明与已达成 AC 对齐（dsh `supportsPermissionRequests:true`、`unattendedTurns:true`；agy `unattendedTurns` 按实测给予 true 或写明为何仍 false）。
- [x] 增加一条机械守卫：capability 中标注「until M2/M3/M2b」的注释不得在对应 AC/goal 已 achieved 后仍保留 false，或至少在测试中列出例外与理由。
- [x] 前端权限卡与无人值守行为在真实 app 上可复现；Claude/codex 无回归。
- [x] 负控制：把任一声明改回原值后守卫断言必须红。

## DoD

贴真实 app 权限卡截图、无人值守拒绝读数，以及 capability 与 goal 状态对照表。

## Touches

- tasks/acp-capability-truth-drift.md
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/tests/provider-capability-truth-drift.test.ts (new)
- server/modules/providers/tests/dsh-frontend.test.ts
- server/modules/providers/tests/dsh-read-facets.test.ts
- server/modules/providers/tests/dsh-real-app-acceptance.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- scripts/suite-duration-baseline.tsv

## Evidence

### AC1 — 声明与已达成 AC 对齐（实现提交 `2e11022d6`）

| capability | 旧值 | 新值 | 依据 |
| --- | --- | --- | --- |
| `dsh.supportsPermissionRequests` | `false` | `true` | M2b 审批桥（`tasks/dsh-provider-m2b-permission-bridge.md`，AC-496） |
| `dsh.residentFeatures.unattendedTurns` | `false` | `true` | M2b 无人值守 5s 内 fail-closed reject 且同进程继续（AC-496） |
| `agy.residentFeatures.unattendedTurns` | `false` | `true` | M3 无浏览器连接自动 deny + `permission.unattended_refused`（AC-484） |

agy 侧 `supportsPermissionRequests` 原本已是 `true`（`:560`），本任务只补它的 `unattendedTurns`。注释同步改写，不再保留 `until M2b` / `bridge is M2b` / `unmeasured ⇒ false` 的过期措辞（服务端与前端 fallback 镜像两处）。

### AC2 — 机械守卫

新增 `server/modules/providers/tests/provider-capability-truth-drift.test.ts`：表驱动读取 `goals/AC-496-*.md` / `goals/AC-484-*.md` 的 `status:`，要求对应 capability 在 AC achieved 后必须为 `true`；同时扫描 capability 源与前端镜像，禁止残留 pre-milestone 注释。例外只允许带 reason 且值必须确为 `false`（不可藏一个漂移的 `true`）。

```
npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-capability-truth-drift.test.ts
ℹ tests 4  pass 4  fail 0  duration_ms 648
```

### AC3 — 真实 app 权限卡 + 无人值守；Claude/codex 无回归

`npx playwright test e2e/agy-permission.spec.ts` → `5 passed (21.7s)`，shipped driver + shipped 审批服务 + 确定性 ACP stand-in：

- allow：`toolCallId=call_e2e_d0174152`，`toolStatus=completed`，`executed=true`；卡片出现后点击 Allow 被撤下。
- deny：`toolCallId=call_e2e_f0665fe8`，`toolStatus=failed`，`executed=false`；transcript `COMMAND_DENIED`。
- 无人值守（关闭浏览器）：`toolStatus=failed executed=false reply=deny stop=end_turn`，重开会话路由到 `/session/341479dd-3583-4af9-b9ac-4aa874748c3f` 且无权限卡。

权限卡截图（私有 artifact，仓库外）：`/data/home/yale/work/tc-verify/acp-capability-truth-drift/agy-permission-card-allow.png`，sha256 `14ea3960c09decec0bae4f67cc13e0501d42b7a2a76aa3ad33236f8246959c61`（95715 bytes）。

回归：`codex-resident-capabilities` 6/6、`claude-resident-permissions` 2/2、`claude-resident-unattended-turn` 1/1、`claude-resident-unattended-after-turns` 3/3；dsh/agy 权限桥 `dsh-permission-bridge` 8/8、`agy-permission-bridge` 7/7；`dsh-frontend` 7/7、`dsh-read-facets` 13/13、`agy-resident-acp` 11/11、`dsh-real-app-acceptance` 3 pass + 1 not-evaluated（待外部）。`npm run typecheck` exit 0；`architecture-ratchet` 6/6、`server-import-cycle-budget` 16/16、`quay-test-script` 20/20（duration baseline 已为新守卫补行）。

### AC4 — 负控制

守卫测试 (3)/(4) 在 detached 副本上把每条声明改回 `false`、或把 pre-milestone 注释放回，断言 `findCapabilityDrift` 必须报红，证明守卫不是恒真。

### capability 与 goal 状态对照表

| provider | capability | declared | goal AC | AC status |
| --- | --- | --- | --- | --- |
| dsh | `supportsPermissionRequests` | `true` | AC-496 | achieved |
| dsh | `residentFeatures.unattendedTurns` | `true` | AC-496 | achieved |
| agy | `supportsPermissionRequests` | `true` | AC-484 | achieved |
| agy | `residentFeatures.unattendedTurns` | `true` | AC-484 | achieved |

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只改 capability 数据、注释与测试，未新增包、目录或模块间依赖边；architecture-ratchet 与 import-cycle 读数不变，无 L_D/L_G 独立读数。
