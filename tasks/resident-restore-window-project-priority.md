---
id: resident-restore-window-project-priority
title: resident-restore 16 个候选窗口被 /tmp 测试会话挤占：候选查询先按真实项目优先再按最近活动排序，max 仍保持有界
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

现状：`DEFAULT_RESIDENT_RESTORE_MAX = 16`（`server/modules/session-hosts/resident-restore.service.ts:36`）；`sessionsDb.listRestorableResidentSessions()` 直接按 `COALESCE(updated_at, created_at) DESC` 取前 `limit` 条（`server/modules/database/repositories/sessions/sessions.db.ts:1083-1096`），之后 restore service 才做 stale / no-provider-session / no-resident-driver / needs-rebind 过滤并 `slice(0, max)`（`:208-260`）。

问题：`/tmp` 下的测试会话、`.baseline-*` worktree、临时项目也会写 resident 行，而且往往比真实项目更新。它们先占满 16 个候选名额，真实 agy 会话即使仍活跃也可能被挤出窗口，启动时不会自动恢复；用户打开时才 lazy 恢复。

现场读数（agy 会话 `7e1c4e98-b077-4744-9599-1866fb4a07d3` 的最终报告）：重启后 `[resident-restore] considered=16 started=3 failed=0`，但“13 个是 `/tmp` 下的 needs-rebind 测试项目”，目标会话不在 16 个候选内；它打开时能恢复，但不是 boot 自动恢复。这不是数据丢失，是恢复优先级/窗口选择问题。

修法建议：不要简单把 `/tmp` 全部排除（可能有合法临时项目），而是在候选查询里**先按“项目是否像真实项目”排序，再按活动时间排序**，最后取 `max`；或查询多取一段（例如 `max * 4`）后在 service 里按同一 predicate 选择，避免 `LIMIT` 先把真实行截掉。predicate 至少覆盖 `os.tmpdir()`/`/tmp`、路径段 `.baseline-`；是否把 `quay-worktrees` 计入应单独判定，不能误伤真实任务 worktree。日志要报告 real/ephemeral 的 considered 数量，便于下一轮判断。

<!-- dedup-ref -->
- 与 `gap-resident-restore-stale-project-path-fallback`（done）不同：那条处理 project_path 已删除时的 needs-rebind；本条处理仍存在、但被临时会话挤出 16 个名额的真实会话。
- 与 `gap-agy-resident-address-copy` / `gap-agy-resident-default-lifecycle` 不同：那两条是地址与生命周期；本条是启动恢复的候选排序。
- 与 `agy-*` 任务的区别：机制是 provider-neutral 的 `resident-restore` 选择，不是 agy ACP；agy 只是本次受害样本。

## AC

- [ ] 候选排序臂：构造 20 条最近活动的 `/tmp` resident 行 + 1 条更早的真实项目 resident 行；`listRestorableResidentSessions({maxAgeMs, limit:16})` 或 restore service 的最终 selected 必须包含那条真实行（不能因为 `LIMIT 16` 被截掉）；同时 start 总数仍 ≤ 16。
- [ ] predicate 臂：`os.tmpdir()`、`/tmp`、路径段 `.baseline-` 被识别为 ephemeral；一个真实项目路径（如 `/data/home/yale/work/claudecodeui`）不被误判；`quay-worktrees` 的判定按文档写明并测试（默认不整类排除，除非有明确证据）。
- [ ] 排序不破坏时间语义：真实行之间仍按 `updated_at DESC`；ephemeral 行之间同样；只有 real-vs-ephemeral 的优先级改变。
- [ ] max 仍有界：20 ephemeral + 1 real、max=16 时 start 16 条（1 real + 15 ephemeral），不会因排序变成 21 条；日志 `considered` 同时报告 real/ephemeral 数量。
- [ ] needs-rebind 仍保留：真实行目录不存在时仍 skip 并记录 `needs-rebind`，不会被排序“救回”成一次失败 launch。
- [ ] 现有 restore 判据不回归：`server/modules/session-hosts/tests/resident-restore.service.test.ts` 全部通过；`sessions.db.integration.test.ts` 的 filter/order/window/limit 臂保留并新增 real-priority 臂。
- [ ] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/resident-restore.service.test.ts server/modules/database/tests/sessions.db.integration.test.ts` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [ ] 负控制：恢复原 `ORDER BY updated_at DESC LIMIT`（不加 real 优先），AC1 必须红；恢复后全绿。

## DoD

真实对象：用临时 DATABASE_PATH 灌入 20 条最近 `/tmp` resident 行 + 1 条更早的真实 agy resident 行（带真实 `provider_session_id` 与存在的 `project_path`/brain 目录），启动隔离实例或直接跑真实 `createResidentRestoreService`；start seam 记录实际候选。读数必须显示：

- 真实行被选中并 start（或至少进入 selected；若 agy 配额/进程不可用，记录 start 的拒绝原因，但 selected 必须包含它）；
- 20 条 ephemeral 不会挤掉它；
- `considered`/`started`/`skipped` 日志里 real/ephemeral 计数与实际一致。

再跑一次原 16 条纯真实行的回归，确认排序没有改变原有“最近活动优先”。把 seed 行、restore 日志、selected 列表贴进 Evidence。只改 SQL 单测、真实 restore 仍被挤掉不算达成。

## Touches

- tasks/resident-restore-window-project-priority.md (self)
- server/modules/database/repositories/sessions/sessions.db.ts
- server/modules/session-hosts/resident-restore.service.ts
- server/modules/session-hosts/tests/resident-restore.service.test.ts
- server/modules/database/tests/sessions.db.integration.test.ts
- server/index.ts
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv
