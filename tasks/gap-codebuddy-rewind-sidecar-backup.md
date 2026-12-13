---
id: gap-codebuddy-rewind-sidecar-backup
title: CodeBuddy 截断前写侧车备份：被删尾部落到 .jsonl.bak（不被索引），sidecar 失败则不截断
status: ready
labels:
  - gap
  - defect
  - codebuddy
parent: null
children: []
extra:
  schema: execution
---
## Proposal

`truncateCodebuddyTranscriptAtUserMessage`（`server/modules/providers/list/codebuddy/sessions/codebuddy-rewind.service.ts`）现在把“保留前缀”写进临时文件后 `rename` 覆盖主 transcript，被删除的尾部（旧 user 行、reasoning、`Interrupted by user`、context-usage 等）永久丢失。Claude/Codex 的编辑路径都保留旧分支，读时再裁剪；CodeBuddy 是唯一在写入时就销毁证据的 provider。现场会话的旧轮一旦被正确编辑就再也无法审计或恢复。

本任务在截断前把被删除的尾部原样写到一个 sidecar 备份，保持主 transcript 的原子替换不变：

- 路径与主文件同目录，命名如 `<sessionId>.rewind-<timestamp>-<pid>.jsonl.bak`。**后缀必须是 `.jsonl.bak` 或其它不以 `.jsonl` 结尾的名字**：`listCodebuddyTranscripts` 只索引 `*.jsonl`，若备份以 `.jsonl` 结尾，它会被当成一个新会话索引出来，制造幽灵 session。
- 内容与 `removedRows` 逐字节一致（同样按行 JSON + 换行），并让截断结果返回 `backupPath` 供 evidence 引用。
- 失败关闭：sidecar 写失败时**不执行**主文件 rename，抛 `EDIT_REWIND_FAILED`；主 transcript 保持字节不变。宁可编辑失败，也不静默丢尾部。
- 不做自动清理/保留策略的扩张：本任务只保证备份存在且不被索引；后续可另立保留策略任务。

本任务与 P2 的读时投影不同：P2 是“读时隐藏”，本条是“写入前留底”。两者都改 CodeBuddy 的 rewind/history 面，但一个是 `codebuddy-rewind.service.ts`，一个是 `codebuddy-sessions.ts`，调度器串行即可。

<!-- dedup-ref -->
- 与 `codebuddy-edit-resend-rewind`（done）不同：那条实现截断本身；本条在截断前保留被删尾部。
- 与 `gap-codebuddy-read-side-supersession-explicit-intent` 不同：那条在读面隐藏；本条在写面备份。
- 与 `gap-resident-edit-send-truncates-in-place`（done）不同：那条保证 resident 编辑真正截断；本条不改变截断语义，只增加可恢复性。

## AC

- [ ] 截断前写出 sidecar：`truncateCodebuddyTranscriptAtUserMessage` 返回 `backupPath`；该文件字节等于原始文件中 `removedRows` 的逐行拼接（含行尾换行），行数与 `removedRows` 相等。
- [ ] sidecar 命名不以 `.jsonl` 结尾（例如 `.jsonl.bak`）；`listCodebuddyTranscripts` 扫描同一 slug 目录时不会把它列为 transcript，`CodebuddySessionSynchronizer.synchronize()` 不会因此新建 session。
- [ ] 主 transcript 的保留前缀与改动前完全一致；被编辑 user 行及之后的行仍从主文件消失；重复执行同一 anchor 不会覆盖已有备份（每次使用新 timestamp/pid，旧备份保留）。
- [ ] 失败关闭：注入一个写 sidecar 必失败的 seam（或只读目录）时，函数抛 `EDIT_REWIND_FAILED`，主 transcript 的 sha256 与调用前相同；不得先 rename 再写备份。
- [ ] 测试：扩展 `server/modules/providers/tests/codebuddy-rewind-transport.test.ts` 与 `server/modules/providers/tests/codebuddy-edit-rewind.test.ts`，覆盖备份字节、索引排除、失败关闭三臂；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-rewind-transport.test.ts server/modules/providers/tests/codebuddy-edit-rewind.test.ts` exit 0；`npm run typecheck` exit 0。
- [ ] 负控制：跳过 sidecar 写入 → 第 1 条红；把 sidecar 命名为 `.jsonl` → 第 2 条红；把 rename 提到备份写入之前 → 第 4 条红；恢复后全绿。

## DoD

真实 CodeBuddy 会话：执行一次成功的编辑重发；主 transcript 已截断，同目录出现 `.jsonl.bak`，其行数/字节与截断前被删尾部一致；app 的会话列表没有多出一个幽灵 session；把备份行与截断前快照对比可逐行复现旧轮。再注入一次 sidecar 写失败，编辑必须失败且主文件不变。贴 `backupPath`、sha256/行数对比、会话列表截图与失败臂读数。只有单测绿、真实编辑没有产出备份不算达成。

## Touches

- tasks/gap-codebuddy-rewind-sidecar-backup.md (self)
- server/modules/providers/list/codebuddy/sessions/codebuddy-rewind.service.ts
- server/modules/providers/tests/codebuddy-rewind-transport.test.ts
- server/modules/providers/tests/codebuddy-edit-rewind.test.ts
