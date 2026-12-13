---
id: GOAL-058
title: Cloudpit 接入 Google Antigravity CLI（agy）：resident 优先、transcript 唯一历史源、含
  Gemini-compatible 自定义端点
status: achieved
kind: goal
origin: 六条 AC 已立并激活，criterion 当前为红先行，目标进入 active
activatedAt: 2026-12-07T15:37:39.098Z
statusLog:
  - at: 2026-12-07T15:37:39.098Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-07T18:19:03.181Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 退出条件
- AC-481 达成：agy 1.5.25 的 ACP、headless、transcript 契约有可复跑 fixture 与 fake agy，测试在没有真实 agy 的 CI 中通过。
- AC-482 达成：provider id agy 已注册，auth、models、MCP、skills、shell 与 transcript-only 历史可读；不解析 conversations 目录下的 protobuf 数据库。
- AC-483 达成：resident ACP 驱动可创建会话、连续两轮、中断后同一进程存活、close 后无残留进程。
- AC-484 达成：session/request_permission 进入本项目审批；无人值守时拒绝并结束该轮，不挂起。
- AC-485 达成：Gemini-compatible 自定义端点可在 Settings 配置，secret 只写，真实 mock 或网关请求携带正确 model 与 header；多步工具边界如实记录。
- AC-486 达成：per-run headless 兜底可用，12 个语言包、API 文档、capability 与 descriptor 与架构棘轮全绿；typecheck 与全量 suite 绿。
全部六条 AC 同时 achieved，且充分性判官判 covered，目标才 achieved；任一红、not-evaluated 或超时都保持 active。

## 范围
1. 测量与契约（AC-481）：把 ACP 帧、headless 多轮输入、transcript_full.jsonl 行形状、conversation_summaries.db 元数据固化成 fixture、fake agy 与 docs/proposals/agy-provider-integration.md。
2. 只读面与历史（AC-482）：注册 agy provider；auth 读 antigravity-oauth-token 与 GEMINI_API_KEY；models 动态读 agy models；MCP 只做 user scope；skills 走 .agents/skills 与用户目录；历史只读 transcript_full.jsonl，元数据只读 conversation_summaries.db。
3. resident ACP（AC-483）：一 session 一 agy acp 进程，JSON-RPC 行协议，session/new、session/prompt、session/update 归一化、session/cancel、session/close、进程组停止；capability 只在实测后声明 resident。
4. 权限（AC-484）：session/request_permission 映射到现有审批服务；allow 与 deny 真实生效；无浏览器连接且无用户轮时拒绝并结束该轮。
5. 自定义端点（AC-485）：Settings 写 agy settings.json 的 modelProvider、customModelsConfig.customModels、GEMINI_API_KEY、GOOGLE_GEMINI_BASE_URL；secret 0600 且只写；真实请求验证。
6. per-run 与收尾（AC-486）：headless stream-json 兜底、附件边界、前端 descriptor 与 logo 与 i18n、API 文档、架构基线。

## 非目标
不实现 fork、edit、rename；不做项目级 MCP 写入；不解析 conversations 目录下的 protobuf；不承诺 OpenAI 或 Anthropic 兼容的自定义端点。