---
id: AC-478
title: 人工验收：用户对指定候选版本实际使用并通过，记录 approved=true 与候选 SHA
status: achieved
kind: criterion
goal: GOAL-057
criterion: node -e 'const fs=require("fs");const
  f="docs/evidence/discussion-lane-human-acceptance.json";let
  d;try{d=JSON.parse(fs.readFileSync(f,"utf8"))}catch(e){console.error("missing
  or unreadable "+f);process.exit(1)}if(d.approved!==true){console.error("human
  acceptance not approved in
  "+f);process.exit(1)}if(!/^[0-9a-f]{40}$/.test(String(d.candidateSha||""))){console.error("human
  acceptance has no 40-hex candidateSha in
  "+f);process.exit(1)}if(!String(d.approvedBy||"").trim()){console.error("human
  acceptance has no approvedBy in "+f);process.exit(1)}'
expect: "在 goal/GOAL-057 的判据 worktree 读取
  `docs/evidence/discussion-lane-human-acceptance.json`，要求 `approved:
  true`、`candidateSha` 为 40 位十六进制（绑定用户实际试用过的候选）、`approvedBy`
  非空。记录只能在用户实际使用并通过后写入，执行者不得代写或预填。这是本 goal 的唯一人工裁定 AC；通过前不得申请合回
  develop。红先行：记录尚不存在，当前必红。"
origin: 人 yale 2026-11-29：激活最终人工验收 AC；记录只能由用户实际使用通过后写入，执行者不得代写。
activatedAt: 2026-11-29T15:37:51.542Z
statusLog:
  - at: 2026-11-29T15:37:51.542Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-14T16:02:23.412Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-11-29T15:37:51.542Z
---
