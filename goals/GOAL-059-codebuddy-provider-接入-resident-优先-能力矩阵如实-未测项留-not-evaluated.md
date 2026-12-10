---
id: GOAL-059
title: CodeBuddy provider 接入：resident 优先、能力矩阵如实、未测项留 not-evaluated
status: achieved
kind: goal
origin: 2026-12-10 本会话对 codebuddy 2.190.0 的 ACP/headless/凭据实测；证据见
  docs/proposals/codebuddy-provider-integration.md（AC-487..AC-492 已先立）
activatedAt: 2026-12-10T06:08:11.846Z
statusLog:
  - at: 2026-12-10T06:08:11.846Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T11:00:25.271Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 背景

背景：codebuddy 2.190.0 是 Claude Code 形态的 fork，模型目录、转写格式与 ACP 协议面都与 agy 不同构，按 docs/coding-agent-integration-guide.md 的 First Decide 属新增可选 LLMProvider，不是新 model endpoint。

## 范围

范围：把 proposal §6 能力矩阵逐字落成 ProviderCapabilities（supportsImages:true、supportsFiles:false、supportsEffort:false、supportsSessionForking:false、multiplexedHost:false、lifecycleModes:[resident]）；resident 下每会话一 codebuddy --acp 进程；session/update 从 params.update 解包并归一 10 类；三选项权限请求接现有审批；historyReplay 边界隔离，不把回放当新输出；cancel 只走通知形态；auth 只读 ~/.local/share/CodeBuddyExtension/Data/Public/auth/*.info，不启进程；历史只读 projects/<slug>/<sid>.jsonl，排除 memory 与 tool-results。

- AC-487 → 实测契约与 fake ACP harness（六条中的第 1 条）
- AC-488 → provider 注册与只读面（auth/models/MCP/skills/transcript）
- AC-489 → resident ACP 多轮宿主（标题「resident 优先」）
- AC-490 → 三选项权限请求接审批、无人值守不挂起
- AC-491 → 7 权限模式 / descriptor / logo / i18n / capability 逐字一致（标题「能力矩阵如实」）
- AC-492 → 真实 app 隔离验收 + not-evaluated 缺口如实保留（标题「未测项留 not-evaluated」）

## 非目标

非目标：不做 session/fork（ACP 回 -32601，CLI 的 --fork-session 不适用于 resident 主路径，不得据此置 true）；不做自定义模型与自定义端点（目录闭在服务侧，set_model 对任意 id 都回显）；不声明 addressable、backgroundTasks、cancelQueuedInput、remoteControl、stopTask；不探测 --serve 与 streamable-http 第二传输面。

## 退出条件

- AC-487 至 AC-492 六条同时 achieved，且充分性判官判 covered，目标才 achieved；任一红、not-evaluated 或超时都保持 active。
- 其中 AC-492 需要已登录的真实 codebuddy，属外部前置，未完成前目标不得判达成。
- 本节覆盖 AC-487、AC-488、AC-489、AC-490、AC-491、AC-492；逐条对应见 `## 范围` 的 6↔6 映射（仅为可追溯性，不新增要求）。