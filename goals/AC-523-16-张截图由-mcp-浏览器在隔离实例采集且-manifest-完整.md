---
id: AC-523
title: 16 张截图由 MCP 浏览器在隔离实例采集且 manifest 完整
status: draft
kind: criterion
goal: GOAL-065
criterion: node scripts/docs-check.mjs --scope screenshots
expect: exit 0：docs/screenshots 下 16 张 PNG，桌面 1440×900、手机 390×844，非空且 SHA-256
  互异；manifest 16 条且 route/viewport/theme/seed/sourceSha/capturedAt
  字段齐全；docs/user/screenshots.md 引用全部 16 张；DOM 文本 forbidden 扫描 0
  命中（/home/、yale、真实项目名、Bearer、sk-、token）；全部来自隔离实例的 127.0.0.1:nonce 与
  <state>/credentials.json。
origin: 用户 2026-12-16 选择用 MCP 浏览器截 16
  张建议截图。清单：home-overview、chat-hero、chat-dark、new-session、agents-settings、resident-running、cockpit-stage、quay-panel、architecture、workspace-tabs、inference-profiles、diagnostics、onboarding、mobile-chat、mobile-tabs、cockpit-remote。若某状态无法确定性复现，用稳定替代屏并在
  manifest 记录 substitutedFor 与原因，不伪造。
---
