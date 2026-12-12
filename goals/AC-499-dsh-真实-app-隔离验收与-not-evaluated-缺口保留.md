---
id: AC-499
title: DSH 真实 app 隔离验收与 not-evaluated 缺口保留
status: achieved
kind: criterion
goal: GOAL-060
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/dsh-real-app-acceptance.test.ts
expect: 在隔离 Cloudpit 数据根、非生产端口、独立用户 DSH_HOME、真实 @deepseek-ai/dsh@0.2.2-rc.5
  与可用凭据下，真实 app 完成 session 创建、native/app/file 三方 id 对齐、工具 allow、工具
  reject、resume、刷新恢复与关闭清理；截图与数据库/JSONL 读数可复核；关闭后三秒无 dsh ACP 残留；文件/资源附件、永久
  allow_always 白名单、zstd 兼容、其他未测能力仍明确标记 not-evaluated。
origin: 2026-12-10 本会话基于 Cloudpit coding-agent integration guide §10、DSH
  ACP/JSONL 契约与真实 app 验收纪律核对；该 criterion 需要真实 DSH 凭据，未具备时不得宣称 achieved。
activatedAt: 2026-12-10T08:35:19.404Z
statusLog:
  - at: 2026-12-10T08:35:19.404Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T13:11:26.517Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T08:35:19.404Z
---
