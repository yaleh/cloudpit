---
id: AC-488
title: codebuddy provider 注册与只读面（auth/models/MCP/skills/transcript 历史）
status: achieved
kind: criterion
goal: GOAL-059
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/codebuddy-read-facets.test.ts
expect: provider id codebuddy 进入 union 并注册；auth.getStatus 只读凭据文件（无文件
  authenticated:false、有 auth.accessToken 则 authenticated:true/method:oauth/email
  取 account.nickname）且全程不 spawn CLI；models 运行期来自 session/new 的 availableModels
  而非静态常量；MCP 只写 user scope；历史只读 projects/slug/sid.jsonl 的 11 种行、标题取 ai-title、排除
  memory 与 tool-results，且不读 sessions 目录的活进程注册表；任一走真实 HOME、启动真实 CLI 或把回显当接受即红。
origin: 2026-12-10 本会话实测；证据见 docs/proposals/codebuddy-provider-integration.md
  §1.1/§2.2/§4/§5 与 §7.2 步 2/5/6/7；criterion 指向 M1 将创建的专用测试文件
activatedAt: 2026-12-10T06:07:58.713Z
statusLog:
  - at: 2026-12-10T06:07:58.713Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T07:01:23.762Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T06:07:58.712Z
timeoutMs: 180000
---
