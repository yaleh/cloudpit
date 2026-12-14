---
id: AC-507
title: 真实 agy 1.5.30 subagent/checkpoint fork 验收与 capability 翻 true
status: achieved
kind: criterion
goal: GOAL-062
criterion: "bash -c
  'f=server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts; test
  -f \"$f\" || { echo \"missing test: $f\" >&2; exit 1; }; exec env
  AGY_FORK_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test \"$f\"'"
expect: 真实隔离 agy 1.5.30 的 subagent/checkpoint 两轮会话在第一轮答复上
  fork；新会话只回放第一轮，follow-up 只基于第一轮，search/token/reload/二次 fork 通过，源会话 sha256
  前后一致；只有以上全部通过后 supportsSessionForking 才翻 true，并同步更新过时注释/descriptor/能力测试；真实 CLI
  或凭据不可用时 exit 3 且目标保持 active。
origin: 真实 1.5.30 subagent/checkpoint 验收是 capability 翻 true 的唯一依据；缺外部资源时保持 active。
activatedAt: 2026-12-14T07:25:35.685Z
statusLog:
  - at: 2026-12-14T07:25:35.685Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-14T13:27:03.757Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-14T07:25:35.685Z
timeoutMs: 1800000
---
