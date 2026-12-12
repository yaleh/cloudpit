---
id: dsh-progress-aware-prompt-ceiling
title: DSH ACP session/prompt 改为按进展计量，不再用 120s 墙钟误杀长回合
status: ready
labels:
  - gap
  - defect
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

现场：2026-12-12 12:25 用户发出 DSH prompt，12:27 UI 报 `DSH ACP session/prompt timed out after 120000ms`；但 DSH journal（`adcb866f…`）显示同一轮在 12:29 以 `turn/end completed` 结束，**整轮 242 秒**，期间约 35 次工具调用（bash/read/subagent/`wait_agent 60s`/web_fetch/search）。

根因：`server/modules/providers/list/dsh/acp/host.ts:341` 把所有 ACP 请求统一设为 `DEFAULT_REQUEST_TIMEOUT_MS = 120_000`，而 `session/prompt` 的语义是整轮结束才回帧；`driver.ts:173` 的 `requestTimeoutMs` 生产未传且无 env 旋钮。codebuddy（`codebuddy-acp-transport.ts:39,179-233`）和 agy（`agy-acp-connection.ts:38-64,195-260`）已改为 progress-aware watchdog，DSH 是三个 learner 里唯一没迁移的。

## AC

- [ ] `session/prompt` 使用 idle watchdog：每收到该会话的 `session/update` 续期；仅当静默超过 `DSH_ACP_PROMPT_IDLE_TIMEOUT_MS`（默认 120s）或无进展超过 ceiling（默认 10min）才判死。
- [ ] 控制类请求（initialize/session/new/resume/close/set_config_option）保留固定短上限，不继承 prompt 的 idle 窗口。
- [ ] 提供 env 旋钮，生产可配置；fake 测试用 100–300ms 短窗口驱动。
- [ ] progress 臂：fake 每 200ms 发 update、总时长超过旧 120s 上限，断言回合不被杀、最终 end_turn、进程存活。
- [ ] idle 臂：fake 静默超过 idle 上限，断言可见超时错误 + complete，进程存活，下一轮正常。
- [ ] 负控制：删掉续期逻辑后 progress 臂必须红，恢复后全绿。

## DoD

真实 `dsh@0.2.2-rc.5` + 本地 litellm 端点 + 真实 app：发一条含多次工具调用、总时长 >120s 的 prompt，页面不得出现 120s 超时错误；再发一条静默超过 idle 上限的 prompt，页面出现带 code 的可见错误且 host pid 存活、下一轮正常。贴 WS 帧、server.log、ACP NDJSON 与截图到 Evidence。仅 fake 绿不算达成。

## Evidence

待补：用户报告的 12:25/12:27 时间戳、journal turn/end 242s 读数、相关代码行。

## Touches

- tasks/dsh-progress-aware-prompt-ceiling.md
- server/modules/providers/list/dsh/acp/driver.ts
- server/modules/providers/list/dsh/acp/driver-contracts.ts
- server/modules/providers/list/dsh/acp/host.ts
- server/modules/providers/list/dsh/acp/prompt-watchdog.ts
- server/modules/providers/tests/dsh-contract.test.ts
