---
id: GOAL-060
title: DSH provider 接入：ACP、compression:none、per-user DSH_HOME、resident
  多路复用、exact pin 0.2.2-rc.5
status: achieved
kind: goal
origin: 2026-12-10 本会话基于 @deepseek-ai/dsh@0.2.2-rc.5 的 ACP 源码、README、--profile
  acp --dump-config 与 Cloudpit resident provider 接缝只读核对；证据来源将记录在
  docs/proposals/dsh-provider-integration.md。
activatedAt: 2026-12-10T08:34:26.332Z
statusLog:
  - at: 2026-12-10T13:13:27.823Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 背景

DSH 是独立的 coding-agent runtime，不是已有 provider 的 model endpoint。Cloudpit 的 provider 架构需要新增一个 dsh agent，并复用 resident host、approval、transcript 与 session synchronizer 接缝。

## 范围

- Transport 固定 ACP：`dsh --profile acp`，stdio NDJSON。
- 每个 Cloudpit 用户独立 `DSH_HOME`；一个用户一个 `dsh --profile acp` 进程，多会话复用。
- DSH profile 强制 `session-persistence-jsonl.compression: none`，历史只读 `.jsonl`。
- exact pin `@deepseek-ai/dsh@0.2.2-rc.5`；版本不匹配 fail closed。
- resident 优先：`lifecycleModes: ['resident']`、`multiplexedHost: true`；权限走 ACP `session/request_permission` 的 `allow-once` / `reject-once`。
- 只读面：auth、models、MCP、skills、sessions、session synchronizer。
- 历史：per-user `$DSH_HOME/sessions` 下的 `vN.jsonl`。
- 前端：descriptor、logo、i18n、model/effort picker、capability 矩阵。
- 测试：fixture/fake DSH、ACP 合约、host driver、permission bridge、transcript、跨模块 pin、真实隔离 app E2E。

## 非目标

- 不做 SDK JSON-RPC、remote WebSocket mux 或 in-process Cordis 嵌入。
- 不做 `session/load`、fork、rename write-back、plan、ask-user、commands、terminals、client fs、elicitation（ACP 不提供这些面）。
- 不做自定义模型行、文件/资源附件或 per-turn permission mode 切换。
- 不支持默认 zstd 历史；遇到 `.jsonl.zstd` 必须显式 unsupported，不能静默空历史。
- 不共享跨用户 DSH_HOME；不做全局单进程多租户。

## 退出条件

- AC-493 至 AC-499 七条同时 achieved，且充分性判官判 covered，目标才 achieved；任一红、not-evaluated 或超时都保持 active。
- AC-499 需要真实 `@deepseek-ai/dsh@0.2.2-rc.5` 与可用 DeepSeek 凭据（`DEEPSEEK_API_KEY` 或 `$DSH_HOME/.credentials.yaml`），属外部前置；未完成前目标不得判达成。