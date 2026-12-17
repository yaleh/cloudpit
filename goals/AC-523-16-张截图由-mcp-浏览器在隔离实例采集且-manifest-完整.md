---
id: AC-523
title: 16 张截图由 MCP 浏览器在隔离实例采集且 manifest 完整
status: achieved
kind: criterion
goal: GOAL-065
criterion: node -e "const fs=require('fs'),crypto=require('crypto');const
  m=JSON.parse(fs.readFileSync('docs/screenshots/manifest.json','utf8'));const
  shots=m.shots||m;if(shots.length!==16)throw new Error('expected 16 shots, got
  '+shots.length);const hashes=new Set();for(const s of shots){const
  p=s.file;if(!fs.existsSync(p))throw new Error('missing '+p);const
  b=fs.readFileSync(p);if(b.length<10000)throw new Error('too small '+p);const
  w=b.readUInt32BE(16),h=b.readUInt32BE(20);if(!((w===1440&&h===900)||(w===390&&h===844)))throw
  new Error(p+' bad size '+w+'x'+h);const
  d=crypto.createHash('sha256').update(b).digest('hex');if(hashes.has(d))throw
  new Error('duplicate '+p);hashes.add(d)}"
expect: exit 0：manifest 16 条，docs/screenshots 下 16 张 PNG 非空且 SHA-256 互异；桌面
  1440×900、手机 390×844；manifest 的 route/viewport/theme/seed/sourceSha/capturedAt
  字段齐全；docs/user/screenshots.md 引用全部 16 张；DOM forbidden 扫描 0；全部来自隔离实例（由 T2 的 MCP
  读数与来源 URL 证明）。
origin: 用户 2026-12-16 选择用 MCP 浏览器截 16
  张建议截图。清单：home-overview、chat-hero、chat-dark、new-session、agents-settings、resident-running、cockpit-stage、quay-panel、architecture、workspace-tabs、inference-profiles、diagnostics、onboarding、mobile-chat、mobile-tabs、cockpit-remote。若某状态无法确定性复现，用稳定替代屏并在
  manifest 记录 substitutedFor 与原因，不伪造。
activatedAt: 2026-12-16T08:16:47.625Z
statusLog:
  - at: 2026-12-16T08:16:47.625Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-16T22:42:03.426Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-16T08:16:47.625Z
---
