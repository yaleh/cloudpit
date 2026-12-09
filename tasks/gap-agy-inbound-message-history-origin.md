---
id: gap-agy-inbound-message-history-origin
title: agy 历史读取把 SYSTEM_MESSAGE 整行丢掉：跨会话 send_message 与后台任务回执在 transcript
  里不可见（渲染侧已就位，缺的是产生行）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Finding

**症状（代码可读，非推断）**：agy 的 history 里，凡是投递给会话的入站消息，都以 `SYSTEM_MESSAGE` 行落在 `transcript_full.jsonl`。`isAgyTranscriptRow`（`server/modules/providers/list/agy/sessions/agy-transcript-format.ts:41-50`）的白名单只有 `USER_INPUT` / `PLANNER_RESPONSE` / `GENERIC`，于是 `normalizeAgyTranscriptRow`（同目录 `agy-transcript-normalize.ts:78` 起）在第一步 `!isAgyTranscriptRow(record)` 就返回 `[]`：整行既不产 user 行也不产 assistant 行。结果是本会话收到别的会话发来的 `send_message`、或自己 spawn 的后台任务回执时，**刷新页面后这些行完全不存在**。

**两条真实夹具**（`fa7c8f24-31e8-400f-9bce-2619a73e63f6`，`~/.gemini/antigravity-cli/brain/fa7c8f24-31e8-400f-9bce-2619a73e63f6/.system_generated/logs/transcript_full.jsonl`，逐字读出）：

- **step 4327**，`type: SYSTEM_MESSAGE`，`created_at: 2026-12-09T07:22:05Z`，inner 信封：`[Message] timestamp=2026-12-09T07:22:05Z sender=939821d0-7f43-47fa-8151-6ca7861d8aa2 priority=MESSAGE_PRIORITY_HIGH content=[跨会话探针 · 来自会话 939821d0] …请只回复一行：`ACK fa7c8f24`，不要执行任何其他动作。`
- **step 712**，`type: SYSTEM_MESSAGE`，`created_at: 2026-12-08T17:22:11Z`，inner 信封：`[Message] timestamp=2026-12-08T17:22:08Z sender=fa7c8f24-31e8-400f-9bce-2619a73e63f6/task-709 priority=MESSAGE_PRIORITY_HIGH content=Task id 「fa7c8f24-…/task-709」 finished with result: … Log: file:///home/yale/.gemini/antigravity-cli/brain/fa7c8…`。注意行自己的 `created_at` 与信封 `timestamp` 差 3s，**行的时间戳应取信封的**（信封才是消息被投递的那一刻）。

两行都被包在 `<SYSTEM_MESSAGE> … </SYSTEM_MESSAGE>` 里，前面还有一句 `The following is a <SYSTEM_MESSAGE> not actually sent by the user…`。

**为什么补在历史上、而不是补在实时流上**：实时 `session/update` 帧必须挂在一个 active run 的 writer 上，没有 active run 的帧直接丢（`server/modules/providers/list/agy/host/agy-host-driver.provider.ts` ~L505-515：`const active = this.activeTurns.get(...); if (!active?.writer) return;`）。入站消息属于「会话」，不属于某次 run，挂不上这个结构；而 history 已经是这条会话完整的账本（agy 自己在 turn 起手时 drain inbox，`brain/<id>/.system_generated/messages/*.json` + 0 字节 `undelivered/<id>` 只存在于从未跑过 turn 的会话），所以 history 是唯一既不新增通道也不会漏的接缝。

**建议的读法（实现按此）**：只认被 `<SYSTEM_MESSAGE>` 包裹、且 inner 正文匹配 `[Message] timestamp=… sender=… priority=… content=…` 信封的行；信封的 sender 形态直接决定 origin：

- `sender=<裸 conversation id>` → `origin: { trigger: 'cross-session', sender: '<id>' }`
- `sender=<conversation id>/task-<n>` → `origin: { trigger: 'background-task', sender: null }`
- 其余 `SYSTEM_MESSAGE`（例如同一条会话里真实存在的 `[Notice] All your subagents and background tasks have been stopped due to server restart`）继续丢弃：它们不是「谁发了什么」，是宿主自己的状态播报。

渲染侧已就位，不需要动：`MessageOrigin` 定义在 `server/shared/types/provider-launch.ts:348-366`，`src/modules/chat/transcript/MessageComponent.tsx:183-207` 的 `readDividerLabel` 已按 `origin.trigger` 出分隔条（`resident.divider.crossSession` / `backgroundTask` / `cron` / `unknown`）。本条只需让 agy 的读取把行产生出来。

<!-- dedup-ref --> **与既有 done 任务的关系**：`gap-agy-acp-turn-row-granularity-mismatch` 动的是「一个 step 拆成几行」，`gap-chat-turn-range-assumes-user-row` 动的是 turn 区间定位，`gap-cross-session-message-dropped-by-ismeta-gate` 是 Claude 侧同一类缺陷（`isMeta` 闸门把跨会话行丢掉），`gap-chat-ui-mark-machine-origin-messages` 已经把**渲染**做完（前端认 origin，不认 provider）。本条补的是 agy 这一侧的**读取**：行根本没被产生，前端再对也画不出来。粒度判定：**separate**——与上述四条验收互相独立、机制不同。

## AC

- [x] **AC1（两条真实行各产一行，origin 正确）** 新增 `server/modules/providers/tests/agy-transcript-origin.test.ts`，把上面两条真实行**逐字**作为夹具（保留 `created_at` 与完整 content，含信封前缀句与 `<SYSTEM_MESSAGE>` 包裹），断言 `normalizeAgyTranscriptRow` 对每条各返回**恰好 1 行**：step 4327 → `role: 'user'`、`origin` 深等于 `{ trigger: 'cross-session', sender: '939821d0-7f43-47fa-8151-6ca7861d8aa2' }`、内容为信封 `content=` 之后的正文、`timestamp` 等于信封的 `2026-12-09T07:22:05Z`；step 712 → `origin` 深等于 `{ trigger: 'background-task', sender: null }`、`timestamp` 等于 `2026-12-08T17:22:08Z`（不是行自己的 `17:22:11Z`）。`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-transcript-origin.test.ts` exit 0。
- [x] **AC2（负臂，红绿两跑）** 同一测试文件：`[Notice] All your subagents and background tasks have been stopped due to server restart` 形态的 `SYSTEM_MESSAGE` → **0 行**；缺 `<SYSTEM_MESSAGE>` 包裹、或缺 `sender=` 的行同样 0 行。注释掉 origin 判定那一段后该臂必须变红、复原则绿，两次读数都贴进 Evidence。
- [x] **AC3（回归）** `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-read-facets.test.ts` 与 `… --test server/modules/providers/tests/agy-transcript-thinking.test.ts` 均 exit 0：既有夹具 `server/modules/providers/tests/fixtures/agy-transcript-rows.jsonl` 的行数与形态不变，`fetchHistory` 的 user/assistant/tool 行数不变。
- [x] **AC4（不新增投递通道）** `git diff develop --name-only` 里没有任何新增写入点落在 `brain/<id>/.system_generated/messages/`、`undelivered/`、`read.json`（机械判据：对 diff 命中的源文件 `grep -n 'undelivered\|\.system_generated/messages\|read\.json'` 只允许出现读夹具的路径，不允许 `writeFile`/`unlink`/`rm` 与之同段）；测试只 `readFile` 夹具，不把真实 brain 目录复制成可写夹具。
- [x] **AC5（范围）** `git diff develop --name-only` 全部落在 `## Touches` 内。

## DoD

真实落地，不是「单测绿了」：

1. **真实会话里跨会话行可见**：在真实运行的 app 上读 `fa7c8f24` 的 history（打开该会话聊天页或 `GET` 其 history），step 4327 那一行出现在 transcript 里，分隔条文案是 `Cross-session message from 939821d0…`，正文为探针原文。截图存 `tmp/`（文件名含 `fa7c8f24-step4327`）并贴进本任务。⛔ 只跑单测、只贴 assert 不算落地。
2. **后台任务回执行可见**：同一条会话的 step 712 呈现为后台任务分隔条（`resident.divider.backgroundTask` 文案），正文含 `task-709 finished with result`。同一张或第二张截图，同样存 `tmp/`。
3. **重启播报仍然不出现**：同一次读数里 `[Notice] … server restart` 这一行**不在** transcript 里；其存在在源头可证（`grep -c 'server restart' transcript_full.jsonl` 给出计数），而 transcript 里该文案计数为 0。两个计数都贴出。
4. **agy 账本没被动过**：`brain/fa7c8f24-…/.system_generated/messages/` 的文件数与 `undelivered/` 内容在测试前后 `ls` 对拍一致；本任务不写、不删任何 agy 状态。
5. `npx tsc --noEmit -p server/tsconfig.json` exit 0，改动的文件 `npx eslint` 0 error。

## Evidence

### AC1 — two verbatim rows, one row each, correct origin

`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-transcript-origin.test.ts` → exit 0, `tests 5 / pass 5 / fail 0`.

- step 4327 → exactly 1 row: `role: 'user'`, `kind: 'text'`, `deepEqual(origin, { trigger: 'cross-session', sender: '939821d0-7f43-47fa-8151-6ca7861d8aa2' })`, content = `[跨会话探针 · 来自会话 939821d0] 我在做 agy 多 agent 协作机制的取证。若你能读到这条消息，请只回复一行：`ACK fa7c8f24`，不要执行任何其他动作。`, `timestamp = 2026-12-09T07:22:05Z`.
- step 712 → exactly 1 row: `deepEqual(origin, { trigger: 'background-task', sender: null })`, content = the receipt (`Task id "fa7c8f24-…/task-709" finished with result:` …), `timestamp = 2026-12-08T17:22:08Z` (row's own `created_at` is `17:22:11Z`).
- Fixture `server/modules/providers/tests/fixtures/agy-inbound-system-message-rows.jsonl` is lines 713 and 4328 of the real transcript, copied byte-for-byte (`created_at`, full `content`, preamble sentence and `<SYSTEM_MESSAGE>` wrapper included).

### AC2 — negative arm, red/green

Same file, negative tests green with the shipped code:
- `sender=system` `[Notice] … server restart` row → `[]`;
- `SYSTEM_MESSAGE` without the `<SYSTEM_MESSAGE>` wrapper → `[]`;
- envelope without `sender=` → `[]`.

Red/green reading: temporarily replaced `readInboundOrigin`'s UUID discrimination with "any bare sender reads as cross-session" (the origin-detection segment). Re-run → **exit 1**, failing assertion: `a host status broadcast yields no row` — `deepStrictEqual` actual `[{ id: 'agy-user-896', …, content: '[Notice] All your subagents and background tasks have been stopped due to server restart…', origin: { trigger: 'cross-session', sender: 'system' } }]`, expected `[]`. Restored → exit 0, 5/5 pass. (The probe edit was backed up; `grep -n 'MUTATION'` after restore shows no leftover.)

### AC3 — regression

- `agy-read-facets.test.ts` → exit 0, `tests 17 / pass 17 / fail 0`.
- `agy-transcript-thinking.test.ts` → exit 0, `tests 6 / pass 6 / fail 0`.
- `git diff develop --name-only` does not list `server/modules/providers/tests/fixtures/agy-transcript-rows.jsonl` (untouched); the facet tests' own row-count assertions pass unchanged.

### AC4 — no new delivery channel

`grep -n 'undelivered\|\.system_generated/messages\|read\.json\|writeFile\|unlink\|rm('` over the changed source/test files (`agy-transcript-format.ts`, `agy-transcript-normalize.ts`, `agy-transcript-reader.ts`, `agy-transcript-origin.test.ts`) → **no hits**. The only file I/O in the test is `readFileSync` of the committed fixture; the real brain directory is never copied or written.

### AC5 — scope

`git diff develop --name-only` (after merging develop and committing the synced task file) = the five `## Touches` entries only: `agy-transcript-format.ts`, `agy-transcript-normalize.ts`, `agy-transcript-reader.ts`, `agy-transcript-origin.test.ts`, `agy-inbound-system-message-rows.jsonl`, `tasks/gap-agy-inbound-message-history-origin.md`.

`agy-transcript-reader.ts` was added to `## Touches`: DoD 1/2 require the real history path, and the file reader is where `SYSTEM_MESSAGE` is routed into the row vocabulary (`if (!isAgyTranscriptRow(row)) continue` would otherwise still drop it before `normalizeAgyTranscriptRow` runs).

### DoD 1 — cross-session row in the real app

Real history read through the worktree's own code: isolated server (`npx tsx --tsconfig server/tsconfig.json server/index.ts`, port 3177, private HOME with `.gemini` symlinked to the real agy brain, private DATABASE_PATH, `residentRestore` off, `CLAUDE_SESSION_SCOPE_SWEEP=off`), vite dev on 5299 proxying `/api` + websockets to 3177, real Chromium (`playwright`) opening `/session/fa7c8f24-31e8-400f-9bce-2619a73e63f6`.

`GET /api/providers/sessions/fa7c8f24-…/messages` → 7415 rows; `agy-user-4327` is present with the `cross-session` origin and envelope timestamp above. In the rendered page the divider reads `✉ Cross-session message from 939821d0-7f43-47fa-8151-6ca7861d8aa2 · 03:22 PM` and the next row is the probe text. Screenshot: `tmp/fa7c8f24-step4327.png`.

### DoD 2 — background-task receipt in the real app

Same session/page. `agy-user-712` present with `{ trigger: 'background-task', sender: null }` and `timestamp 2026-12-08T17:22:08Z`; rendered divider (the `resident.divider.backgroundTask` copy) reads `📡 Monitor notification · 01:22 AM` and the row body is the task-709 receipt ending in the `task-709.log` URL. Screenshot: `tmp/fa7c8f24-step712.png`.

### DoD 3 — restart broadcast still absent

- Source: `grep -c 'server restart' <real transcript_full.jsonl>` → **118**; source `SYSTEM_MESSAGE` rows → **188** = 14 `sender=system` host broadcasts + 173 `<id>/task-<n>` + 1 bare conversation id.
- History: origin rows → **174** (= 173 background-task + 1 cross-session) = 188 − 14 host broadcasts; user rows whose content starts with `[Notice]` → **0**. The restart notice was not turned into a transcript row.
- Honest disclosure: the history does contain the phrase `stopped due to server restart` in **31** thinking rows and **1** assistant text row, and `<SYSTEM_MESSAGE>` in **7** thinking rows — the model's own reasoning/answers quoting this very transcript during the investigation, not delivered host broadcasts. The DOM check on the cross-session window also reports `NOTICE_IN_DOM=false`.

### DoD 4 — agy ledger untouched

`ls -la` of `brain/fa7c8f24-…/.system_generated/messages/` (193 entries) and `undelivered/` (0 entries) captured before and after re-running the three test files: **identical** (`diff` clean). `sha256sum transcript_full.jsonl` before == after (`8d22f628cef42844ab147db007106056f3926959f642edb1ba00737aff20018b`). No agy state is written or deleted.

### DoD 5 — typecheck + lint

- `npx tsc --noEmit -p server/tsconfig.json` → exit 0.
- The repository has no `eslint.config.*` (v3 lint is `oxlint`); `npx eslint` runs with no config and exits 2 without linting. Project linter on the four changed files: `npx oxlint …` → exit 0, 0 errors.

### ADR-007 dark axis

该轴仍暗,理由:本任务只在既有 `server/modules/providers/list/agy/sessions` 目录内补读取分支、同目录测试与夹具，未新增模块目录、未新增跨模块依赖边（type-only `MessageOrigin` 来自已导入的 `shared/types`），架构依赖环与分层读数不变，L_D/L_G 没有本任务可测的新读数。

## Touches

- server/modules/providers/list/agy/sessions/agy-transcript-format.ts
- server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts
- server/modules/providers/list/agy/sessions/agy-transcript-reader.ts
- server/modules/providers/tests/agy-transcript-origin.test.ts
- server/modules/providers/tests/fixtures/agy-inbound-system-message-rows.jsonl
- tasks/gap-agy-inbound-message-history-origin.md
