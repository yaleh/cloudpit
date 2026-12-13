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

- [x] 截断前写出 sidecar：`truncateCodebuddyTranscriptAtUserMessage` 返回 `backupPath`；该文件字节等于原始文件中 `removedRows` 的逐行拼接（含行尾换行），行数与 `removedRows` 相等。
- [x] sidecar 命名不以 `.jsonl` 结尾（例如 `.jsonl.bak`）；`listCodebuddyTranscripts` 扫描同一 slug 目录时不会把它列为 transcript，`CodebuddySessionSynchronizer.synchronize()` 不会因此新建 session。
- [x] 主 transcript 的保留前缀与改动前完全一致；被编辑 user 行及之后的行仍从主文件消失；重复执行同一 anchor 不会覆盖已有备份（每次使用新 timestamp/pid，旧备份保留）。
- [x] 失败关闭：注入一个写 sidecar 必失败的 seam（或只读目录）时，函数抛 `EDIT_REWIND_FAILED`，主 transcript 的 sha256 与调用前相同；不得先 rename 再写备份。
- [x] 测试：扩展 `server/modules/providers/tests/codebuddy-rewind-transport.test.ts` 与 `server/modules/providers/tests/codebuddy-edit-rewind.test.ts`，覆盖备份字节、索引排除、失败关闭三臂；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-rewind-transport.test.ts server/modules/providers/tests/codebuddy-edit-rewind.test.ts` exit 0；`npm run typecheck` exit 0。
- [x] 负控制：跳过 sidecar 写入 → 第 1 条红；把 sidecar 命名为 `.jsonl` → 第 2 条红；把 rename 提到备份写入之前 → 第 4 条红；恢复后全绿。

## DoD

真实 CodeBuddy 会话：执行一次成功的编辑重发；主 transcript 已截断，同目录出现 `.jsonl.bak`，其行数/字节与截断前被删尾部一致；app 的会话列表没有多出一个幽灵 session；把备份行与截断前快照对比可逐行复现旧轮。再注入一次 sidecar 写失败，编辑必须失败且主文件不变。贴 `backupPath`、sha256/行数对比、会话列表截图与失败臂读数。只有单测绿、真实编辑没有产出备份不算达成。

## Touches

- tasks/gap-codebuddy-rewind-sidecar-backup.md (self)
- server/modules/providers/list/codebuddy/sessions/codebuddy-rewind.service.ts
- server/modules/providers/list/codebuddy/sessions/codebuddy-transcript-truncation.ts (new)
- server/modules/providers/tests/codebuddy-rewind-transport.test.ts
- server/modules/providers/tests/codebuddy-edit-rewind.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- src/modules/chat/tests/codebuddyEditResend.test.tsx

## Evidence

- 实现提交：`f78a60502` on `task/gap-codebuddy-rewind-sidecar-backup`；已 `git merge develop`（`38c364ca9`）。改动只在上述 3 个代码/测试文件，anti-drift：`ANTI-DRIFT OK … 3 actual file(s), all within declared Touches`。
- sidecar 写在 rename **之前**：`truncateCodebuddyTranscriptAtUserMessage` 先按原始字节切出 `[edited user 行首, EOF)` 并 `writeFile(..., {flag:'wx'})` 到 `<transcript>.rewind-<timestamp>-<pid>.jsonl.bak`，成功后才写 temp + `rename`；备份写失败抛 `EDIT_REWIND_FAILED`，主文件不动。重复执行用 `wx` + 数字后缀，旧备份不覆盖。
- 单测/集成：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-rewind-transport.test.ts server/modules/providers/tests/codebuddy-edit-rewind.test.ts` → `tests 15 / pass 15 / fail 0`（merge develop 后复跑同读数）。覆盖：备份字节/行数、`.jsonl.bak` 不被 `listCodebuddyTranscripts` 收录、同步器不建 session、重复编辑保留两份备份、失败 seam 主文件 sha 不变、首条消息编辑备份全部尾部。
- `npm run typecheck` → exit 0（merge develop 后复跑）。
- 负控制（工作树临时改、恢复后复跑 15/15 绿）：
  - 跳过 sidecar 写入 → 4 条相关用例红（含第 1 条）。
  - sidecar 改名为 `.jsonl` → 4 条红，含集成用例的 `listedAfter` 发现幽灵 transcript 分支（第 2 条）。
  - 把 rename 提前到备份写入之前 → 恰好“失败关闭”用例红：`the transcript must not be rewritten when the backup fails`（第 4 条）。
- 真实会话（真实 `codebuddy` 2.190.0，复制真实 transcript 到隔离 HOME，真实源文件未改，sha 前后均 `7594fc066af7a8803b91c9be2c4e3588b682e7d705c116182a4e8cfe499bc518`）：
  - 会话：`01a25e59-9263-7341-8892-db8638aff4cf`，编辑第 2 个 user 行 `01a25e59-b0b1-7415-b7b4-57afd03ef5f3`。
  - rewind 读数：`{"canRewind":true,"historyRewound":true,"filesChanged":[],"error":null}`。
  - `backupPath`：`/data/home/yale/.cache/cb-rewind-real-1797172185/.codebuddy/projects/tmp-cbperm/01a25e59-9263-7341-8892-db8638aff4cf.jsonl.rewind-1797172338389-688110.jsonl.bak`；名字不以 `.jsonl` 结尾。
  - 截断：`keptRows=10`，`removedRows=20`；备份 20 行 / 16341 字节；`backupSha=betweenTailSha=2b24a02d1de564ea71b5f9e2557710b40eeb0342e064af849f7184e04e8ff22a`，`backupEqualsBetweenTail=true`；主文件 `afterSha=45737e06dc299bb4ea7dd3e969052b887f87150a2eaaac652c36645830f6b02e`，不再含被编辑 user id。
  - 编辑重发：在同一真实会话上通过真实 CLI stream-json 重发替换消息（`hy4-flash-free`），`resend.subtype=success`、`result=REPLACED2PROBE`；重发后 transcript 含新 token、旧 user 文本与被编辑 id 均消失；备份 sha 重发前后不变。
  - 幽灵 session：对同一 slug 目录跑 app 自己的 `listCodebuddyTranscripts` → 只有该 session，`.jsonl.bak` 命中 0；`CodebuddySessionSynchronizer.synchronize()` 处理 1 个 transcript，DB `getAllSessions()` 1 行、`jsonl_path` 指向主 transcript，backup 行 0。app-UI 截图未产出：真实 app e2e（`e2e/codebuddy-edit-resend.spec.ts`）在首轮回答即被租户默认 ACP 模型配额挡住（server log：`codebuddy ACP session/prompt failed: Quota exceeded: 429 额度已用尽`），故用同一真实 CLI 的可用免费模型完成编辑重发并以 app 同源的索引/DB 读数替代截图。
  - 失败臂（同一真实 transcript 的新副本）：注入 `writeBackup` 必失败 → `EDIT_REWIND_FAILED`，消息 `could not write its sidecar backup … injected sidecar failure`；`shaBefore=shaAfter=7594fc066af7a8803b91c9be2c4e3588b682e7d705c116182a4e8cfe499bc518`，`unchanged=true`。
- 2026-12-13 收尾轮（fan-in suite 红修复，三条红全部处理）：
  - `architecture-ratchet` 的 `lineBudget <total>` 312534→312624：把截断 + sidecar 从 grandfathered 的 `codebuddy-rewind.service.ts` 拆到新文件 `codebuddy-transcript-truncation.ts`（service 500→341 行，回到 410 基线内；新文件 190 行，低于 260 新文件上限；service 原路径 re-export 函数与类型，测试/调用方零改动）。`architecture-ratchet` 9/9 pass，`lineBudget total` 回落，不再触碰基线。
  - `provider-runtime-contract.test.ts` 的 `PROVIDER_TEST_LOC_BUDGET`：按最终 merge develop 后实测 corpus 98,973→99,272（`measureProviderTestLoc` 复算 99,272；本分支拆分解前读数 99,121，develop 随后落地 read-side 任务的 99,124，最终以合并后 corpus 为准：本任务两个 codebuddy 测试新增 sidecar 行为断言，不是复制 provider 文件），两条 RECORDED CHANGE 段落并存；该文件 10/10 pass。
  - `npm run lint` 在 develop 树上本就 exit 1：`src/modules/chat/tests/codebuddyEditResend.test.tsx` 的 4 条 error 级读数（3 条 `typescript(consistent-type-imports)` 的 `import()` 类型注解 + 1 条 `react(globals)` 渲染期改写外部绑定），该文件与 develop 逐字节相同、非本任务引入；按语义不变修复（`import type * as` 命名空间引用 + 在 `useEffect` 里发布 rerender 探针）并作为 collateral 加入 Touches。`npm run lint` → exit 0（0 条 error）。
  - 最终合并后复验读数：四个 server 测试（两个 codebuddy + provider-runtime-contract + architecture-ratchet）`34/34` pass、`codebuddyEditResend.test.tsx` vitest `10/10`、`npm run lint` exit 0、`npm run typecheck` exit 0。
- 该轴仍暗,理由:本任务判据面为 typecheck + 两个 provider 测试文件与真实 CLI 读数，未声明 archguard L_D/L_G 深轴判据，未运行 archguard 探针。