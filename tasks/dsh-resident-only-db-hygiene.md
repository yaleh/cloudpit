---
id: dsh-resident-only-db-hygiene
title: 清理 DSH per-run 残留会话行并加 resident-only 守卫
status: ready
labels:
  - gap
  - defect
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

`auth.db` 当前 17 条 dsh 行中，有 `provider_session_id = app session id` 且 `jsonl_path = NULL` 的残留行（如 `6b4ba3a2…`、`b1699457…`，created 12-10/12-12），还有 `lifecycle_mode='per-run'` 的行（`95291542…`）。这与 DSH 的 `lifecycleModes:['resident']`、`DshRuntimeProvider.run` 以 409 `DSH_RESIDENT_ONLY` 拒绝的声明矛盾，可能是早期里程碑或失败启动留下的。

## AC

- [ ] 迁移脚本或一次性清理：把 DSH 行中 `provider_session_id = session_id` 且无 `jsonl_path`、或 `lifecycle_mode='per-run'` 的残留标记/清理，不误伤有真实 journal 的行。
- [ ] 加守卫：创建 DSH session 行时若 lifecycle_mode 非 resident 或缺失 provider_session_id 绑定，必须显式拒绝或纠正并有读数。
- [ ] 清理后 `fetchHistory` / 侧栏列表不再出现幽灵会话；Claude/codebuddy/agy 行不受影响。
- [ ] 负控制：恢复一条残留行后守卫断言必须红。

## DoD

贴清理前后 `select provider, lifecycle_mode, jsonl_path is null from sessions where provider='dsh'` 读数与页面截图。

## Touches

- tasks/dsh-resident-only-db-hygiene.md
- server/modules/database/repositories/sessions/sessions.db.ts
- server/modules/providers/services/sessions.service.ts
