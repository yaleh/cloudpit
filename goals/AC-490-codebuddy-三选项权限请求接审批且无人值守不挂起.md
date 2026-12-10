---
id: AC-490
title: codebuddy 三选项权限请求接审批且无人值守不挂起
status: draft
kind: criterion
goal: GOAL-059
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/codebuddy-permission-bridge.test.ts
expect: session/request_permission 的三选项进入本项目审批服务；allow 真实放行该工具、reject 结束该轮但 UI
  把被拒与被取消区分开（cancelled 与 outcome:CANCELLED
  同时正文完整渲染）；无浏览器连接且无用户轮时自动拒绝并结束该轮，不挂起；图片轮的 ViewImage 权限请求按显式策略处理，不隐式
  allow。任一挂起、把拒绝画成取消或把回显当生效即红。
origin: 2026-12-10 本会话实测；证据见 docs/proposals/codebuddy-provider-integration.md
  §2.1/§2.5/§2.6 与 §7.4 最后一条；criterion 指向 M3 将创建的专用测试文件
timeoutMs: 180000
---
