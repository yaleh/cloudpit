---
id: AC-497
title: DSH compression:none transcript history 与 usage
status: achieved
kind: criterion
goal: GOAL-060
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/dsh-transcript-history.test.ts
expect: per-user DSH_HOME/sessions 下的 project/session/vN.jsonl 可读并正确归一
  header、title、timestamps、user、assistant、thought、tool call、tool result 与
  usage；torn tail、generation version、重复和未知事件有界处理；.jsonl.zstd 显式 unsupported
  而非静默空历史；readTranscriptMessage 只返回 prose；缺失 usage 字段保持 absent；两套 DSH_HOME 的历史与
  synchronizer 结果完全隔离。
origin: 2026-12-10 本会话基于 @deepseek-ai/dsh-session-persistence-jsonl 的
  format.d.ts、README 与 Cloudpit agy transcript reader 接缝核对；证据将写入
  docs/proposals/dsh-provider-integration.md。
activatedAt: 2026-12-10T08:35:17.746Z
statusLog:
  - at: 2026-12-10T08:35:17.746Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T11:30:14.792Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T08:35:17.746Z
---
