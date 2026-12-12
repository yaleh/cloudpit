---
id: gap-baseline-red-claude-peer-name-namesource-auto-drift
title: develop 基线红 C：Claude CLI 2.1.346 把首轮自生名写成 nameSource=auto，三个 peer-name
  判据确定红（卡住 8 个 fan-in 任务）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

develop 基线出现第三类 Claude CLI 行为漂移造成的确定性红，与任何在飞任务的 delta 无关，正在卡住全部 fan-in。

**复现（2026-12-12T06:20Z，Claude Code CLI `2.1.346`，`claude --version`；`@anthropic-ai/claude-agent-sdk` 0.3.165）：**

在干净主检出（分支 `author` == `develop`，HEAD `03a4ef1d8`，`git status` 干净）上：

```
npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test \
  server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts \
  server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts \
  server/modules/providers/tests/claude-peer-name-title-guard.test.ts
```

三条腿全红，且在任务 worktree（merge develop 后）逐字复现：

- `claude-peer-name-title-guard.test.ts:749` — 期望首轮注册名 `nameSource === 'derived'`，实读 `'auto'`：
  `{"pid":2286177,"sessionId":"1b5cac0f-...","name":"AC Generated b21a70ae","nameSource":"auto"}`
- `claude-peer-name-follows-ai-title.test.ts:972` — 同一读数：期望 `derived`，实读 `auto`。
- `claude-resident-name-mirror-latency.test.ts:985` — 期望 `frame.title` 等于转录最新标题，实读 `frame=null`
  （`transcript="镜像延迟标题 ... latency title"`），镜像窗口在首轮没有拿到已定稿 `ai-title`。

**判断：外部行为漂移，不是本仓库代码回归。** 三个判据文件自 2026-12-12 `ddee8080f`（"let the peer-name criteria tolerate CLI 2.1.337 latency"）后未再改；CLI 2.1.346 现在把进程自生的名字注册为 `nameSource: "auto"`，而旧读数把「自己派生的名字」记为 `derived`。同时首轮 `ai-title` 的落地时机也变了，镜像窗口读到 `frame=null`。

**产品侧影响需要重新测量，不能只改断言。** `server/modules/providers/list/claude/claude-resident-lifecycle-outcome-handlers.ts` 用 `nameSource === 'derived'` 区分「CLI 自生名（还没换到交入的标题）」与「已采纳标题」（`:722` 的 settle 窗口、`:813` 的 adopted 判定）；文件注释也把 `nameSource: "auto"` 当作「启动时就采纳了交入标题」的读数。若 CLI 2.1.346 把自生名也写成 `auto`，这两个判定会被打破（身份过早发布 / 误判已采纳）。

**机制性死锁（为什么 fan-in 不会自己放行）：** 三条红点的 TAP 签名文本里带每轮随机的 `pid`、`sessionId`、标题随机后缀；`compareFailureSignatures` 按签名文本逐字比较 ⇒ 基线侧与本任务侧永远不同 ⇒ 每轮都判 `changed-assertion` HARD RED；断路器要求同任务连续轮签名逐字相同才跳闸，因此 `consecutive` 恒为 1，永远不生效。`.quay/develop-red-set.json` 已列出 8 个被卡任务（`agy-dsh-edit-anchor-readiness`、`chat-edit-as-new-fallback`、`dsh-journal-watch-debounce`、`dsh-profile-endpoint-verify`、`dsh-progress-aware-prompt-ceiling`、`dsh-resident-only-db-hygiene`、`dsh-timeout-cancel-and-late-reply`、`dsh-transcript-history-read-face`），`.quay/baseline-red-rounds.jsonl` 在 14:00–14:27 本地时间有 6 轮同签名记录。

<!-- dedup-ref --> 与已完成的 `gap-baseline-red-claude-peer-name-freeze-leg-cli-drift` 是同一类机制（CLI 漂移导致 develop 基线红），但那次是 2.1.300 的 custom-title 梯子行为，这次是 2.1.346 的 `nameSource` 词表 + 首轮镜像时机，不是同一条读数。

需要做的：

1. 重新测量 2.1.346 下首轮注册名的 `nameSource` 与 `ai-title` 落地时机（读数进 Evidence，写明 CLI 版本）。
2. 判断产品影响：`claude-resident-lifecycle-outcome-handlers.ts` 的两个 `'derived'` 判据是否被打破；被打破则修产品代码（把「自生」与「已采纳」的区分建立在真实读数上，而不是旧词表），并把测试按真实行为断言。
3. ⛔ 不删断言、不加 skip、不放宽成空断言；改断言时保留读数注释与 CLI 版本。
4. 落地后这三条红在 develop 消失，被卡的 8 个任务重派时 fan-in 不再判 HARD RED。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/providers/tests/claude-peer-name-title-guard.test.ts server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts` 在 develop 检出上 exit 0
- [x] Evidence 写明 CLI 版本（`claude --version`）、三条腿的新读数（`nameSource` 实际值、镜像窗口的 frame/title 读数）、产品影响结论（有/无，及依据）
- [x] 断言描述当前 CLI 的真实行为；改断言的文件头保留「CLI 版本 + 漂移内容」注释，且 diff 中无 `skip`/`todo`/删除断言
- [x] `npx tsc --noEmit -p server/tsconfig.json` exit 0
- [ ] `.quay/develop-red-set.json` 的下一次真实求值写出 `state: "clean"` 且 `consecutiveNonClean: 0`（待外部）

## DoD

落在 develop；主检出全量 `npm run test:server` 中这三个文件不再出现在失败集合里；被卡的 8 个任务重派时 fan-in 的 baseline A/B 不再因这三条红判 HARD RED（落地后的下一次 fan-in 实测，待外部）。

## Touches

- tasks/gap-baseline-red-claude-peer-name-namesource-auto-drift.md
- server/modules/providers/tests/claude-peer-name-title-guard.test.ts
- server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts
- server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts
- server/modules/providers/list/claude/claude-resident-lifecycle-outcome-handlers.ts

## Evidence

**CLI 版本** — `claude --version` ⇒ `2.1.346 (Claude Code)`（npm 全局 `@anthropic-ai/claude-code`；SDK 0.3.165，其捆绑 CLI 2.1.165 不写 `sessions/<pid>.json`，三腿随之读不到注册名，故不是替代方案）。

**复现读数（develop 检出 `03a4ef1d8`，2026-12-12T06:20Z）** — 三腿各自红在：

```
✖ claude-peer-name-title-guard: 'auto' !== 'derived'
  {"pid":2286177,"sessionId":"1b5cac0f-5250-4411-ad5b-bb21a4eebc7e","name":"AC Generated b21a70ae","nameSource":"auto"}
✖ claude-peer-name-follows-ai-title: 'auto' !== 'derived'
  {"pid":2287051,"sessionId":"1f7c8045-fac0-4384-9296-0ced9a7634ae","name":"AC171 Title 31c5bdc7","nameSource":"auto"}
✖ claude-resident-name-mirror-latency: actual null, expected "镜像延迟标题 1f0ce4a9 latency title"
```

**任务侧同读** — `dsh-journal-watch-debounce` worktree（merge develop `8c6d68aa8` 后）同样三条红。

**基线台账** — `.quay/develop-red-set.json`（2026-12-12T06:27:46Z）三条 red point 的 `blockedTasks` 共 8 个任务；`.quay/baseline-red-rounds.jsonl` 自 14:00 起每轮重写同样的三行签名（仅随机 id / 毫秒不同）。

**为什么判词 `changed-assertion` 是假阳性** — `worker-driver.js` 的 `compareFailureSignatures` 用 `file\0text` 精确比对；同一测试同一断言，只因断言消息内嵌本轮 `pid`/`sessionId`/随机标题后缀而永远不相等；基线侧本身就在红，任务并未改这些断言（三文件均不在本任务 delta 中，one-hop import 也不相交）。

**本轮实测（2026-12-12，CLI `2.1.346 (Claude Code)`；任务 worktree，merge develop `b39a0a4e8` 后）** — 三条判据 3/3 pass（合计 ~57s），读数：

- `claude-peer-name-title-guard`：titled-round-1 `registration={"name":"AC Generated 89fedbad","nameSource":"auto"}`（首轮不交入标题，CLI 把自生标题采纳进注册名）；untitled-round-1/2 仍 `nameSource:"derived"`（无可采纳标题）；rename 轮 `nameSource:"auto"`、`name="AC Renamed 89fedbad"`。
- `claude-peer-name-follows-ai-title`：new-round-1 `registration={"name":"AC171 Title f63ebb75","nameSource":"auto"}`（`titleGenRequests=1`、`aiTitles` 含同一串、`customTitles=[]`）；resident-boot `launchRegistration` 首见 `derived`（`launchName="claude-peer-name-tep8nz-fa"`）、回合末 `auto`；resident-restart `auto`。
- `claude-resident-name-mirror-latency`：windowMidTurn `addressMoved=true frameWritten=true frameAdopted=true sideEffectsLanded=true renameFrames=1`；`after={"name":"镜像延迟标题 300e8e4a latency title","nameSource":"auto"}`（`nameSince-startedAt` = 57ms）→ `afterFrame={...,"nameSource":"user"}`；`frame.title` 逐字等于转录最新 `ai-title`；`customTitlesAfterFrame`/`agentNamesAfterFrame` 各一行同值；负控制 `derived` 不动、`renameFrames=0`。

**产品影响结论：无（不改产品逻辑）。** 依据（同一轮实测）：交入标题的启动仍注册 `nameSource:"auto"` 且 `titleGenRequests=0`；无标题启动仍可先读到 `derived` 再由 CLI 自采纳为 `auto`；rename 控制帧（`source:"host"`）实测把注册表落到 `user` lane。因此 `startIdentityReadback` 的 `launchedTitle && nameSource==='derived'` 仍正确表达「交入标题尚未落地」，`refreshIdentityAfterRename` 的 `nameSource!=='derived'` 仍正确表达「帧已落地」；CLI 自采纳造成的 transient `derived` 首见由镜像帧后的 re-read 纠正，不会误发布也不误判已采纳。产品文件只更新注释记录 2.1.346 读数（行数保持 1256，oversize 棘轮不变）。

**验证** — 提交 `cdddf1b04`（merge develop 后同命令复跑同结果）。三条判据 `tests 3 / pass 3 / fail 0`、exit 0；`npx tsc --noEmit -p server/tsconfig.json` exit 0；`server/shared/tests/architecture-ratchet.test.ts` 6/6 pass；anti-drift Touches check `ANTI-DRIFT OK`（4 actual files，all within declared Touches）。

## ADR-007 暗轴

该轴仍暗,理由:本任务只把 CLI 2.1.346 漂移下的三个判据与产品注释改成实测行为，未改动模块依赖/分层（L_D/L_G）读数。
