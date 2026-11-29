---
id: gap-discussion-lane-acceptance-package
title: 讨论 lane 人工验收包：goal 分支候选独立启动、真实浏览器截图与候选记录（不代写人工通过）
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-478
depends_on:
  - gap-discussion-lane-app-integration
---
## Proposal

为人工验收准备一个可复现的候选包，不代替用户做通过决定。复用已落地的隔离验收环境（`scripts/acceptance-instance.mjs`）从 `goal/GOAL-057` 的候选 worktree 构建并启动独立实例，真实浏览器登录 fixture 用户、打开 fixture 项目/会话，采集截图与候选 SHA/构建身份，写入候选记录；实例随后停止。用户通过后由人写入 `docs/evidence/discussion-lane-human-acceptance.json`（AC-478），执行者不得预填或代写。

## Plan

1. 新增 `scripts/verify-discussion-lane-acceptance.mjs`：参数 `--worktree`（必须是 goal 分支 worktree）、`--out`；调用 `acceptance-instance.mjs start/status/stop`，记录 candidate SHA、buildSha、URL/port/unit、真实浏览器登录与 fixture 会话截图；输出 `docs/evidence/discussion-lane-candidate.md`，明确“未人工通过”。
2. 新增 `scripts/verify-discussion-lane-acceptance.test.mjs`：用合成/桩覆盖参数校验、证据字段、失败清理；不启动真实服务。
3. 在 goal/GOAL-057 worktree 真实跑一次，记录候选与截图路径；不写 `discussion-lane-human-acceptance.json`。浏览器验收使用 `localhost` 且独立 browser profile/context（cookie 不区分端口，复用生产浏览器会覆盖 `:3001` 的登录 cookie）；证据记录主机与端口。
4. 不改产品代码；只新增脚本、测试与证据文档。
5. 本任务依赖 `gap-discussion-lane-app-integration` 先把讨论 lane 接到真实应用；未接线前不启动人工验收候选。

## AC

- [x] AC1 `node --test scripts/verify-discussion-lane-acceptance.test.mjs` 退出码 0，tests>0、fail=0。
- [x] AC2 在 `goal/GOAL-057` worktree 真实运行 `node scripts/verify-discussion-lane-acceptance.mjs --worktree . --out tmp/discussion-acceptance --json` 退出码 0；记录 candidate SHA、buildSha、URL/port/unit、真实浏览器截图路径；`docs/evidence/discussion-lane-candidate.md` 存在且明确“等待用户人工验收”。
- [x] AC3 `node -e 'const fs=require("fs");const f="docs/evidence/discussion-lane-human-acceptance.json";if(fs.existsSync(f)){console.error("executor must not create "+f+"; that record is written by the human only after actual use");process.exit(1)}console.log("no human approval record was written by the executor")'` 退出码 0；执行者不得代写 AC-478。
- [x] AC4 `npm run typecheck`、`npm run lint` 退出码 0；`git diff --name-only goal/GOAL-057...HEAD` 只含本任务 Touches 的路径（goal 分支既有落地不计；机械 anti-drift 以 merge-target 为准）。

## DoD

- 真实候选可访问：用户拿到 URL、测试账号与截图，可在隔离实例上实际使用；候选 SHA 与实际 `/health` buildSha 一致。
- 不把自动化截图或脚本通过当作人工通过；AC-478 仍红，等待用户明确结论。
- 失败时只清理本实例资源；改动范围与 Touches 一致。

## Evidence

- AC1 `node --test scripts/verify-discussion-lane-acceptance.test.mjs` → `tests 11 / pass 11 / fail 0`。用例注入假 instance/browser/resolveCandidate，覆盖：参数校验与 `--help`、非 goal 仓库按名拒绝、成功写记录并停实例、失败仍清理、checker 正控与 `buildSha` 突变/删截图负控、以及“执行者写 AC-478 必须被拒”。
- AC2 真实运行（candidate = 本任务提交，goal/GOAL-057 @ `2235e65a0`，worktree 干净）：`node scripts/verify-discussion-lane-acceptance.mjs --worktree . --out tmp/discussion-acceptance --json` → exit 0；candidateSha `04111b0b2b1f7fe124145ee1dc2c58bc149e913b`，`/health` buildSha 同值，unit `cloudpit-acceptance-9eb3a2dca477b4d8`，url `http://127.0.0.1:5375`（port 5375），截图 `docs/evidence/discussion-lane-candidate/login.png`、`session.png`；`docs/evidence/discussion-lane-candidate.md` 生成且含「等待用户人工验收」。
- AC2 真实读数（诚实记录，供人工核验/驳回）：`laneEntryVisible=false` — 真实 Chromium 登录 fixture 用户、打开 fixture 项目与会话后，assistant 尾部的「开始讨论」入口**未出现**。根因：服务端只在 `role==='user'` 的行盖 `transcriptAnchorId`（`claude-sessions.provider.ts` 的 `normalizeMessage`），assistant 行只被盖 `forkAnchorId`（供“fork from this answer”），而 `MessageComponent` 的讨论入口以 `message.type==='assistant' && message.transcriptAnchorId` 为条件，故该入口在真实 Claude 会话中永不渲染。本任务边界是「不改产品代码」，故只如实记录，不代修；AC-478 人工验收应据此驳回，直至 `gap-discussion-lane-app-integration` 的入口锚点修复。
- AC3 命令 exit 0（`no human approval record was written by the executor`）；`docs/evidence/discussion-lane-human-acceptance.json` 不存在。探针自身在记录存在时以 `human-record-precedes-probe` 拒绝运行。
- AC4 `npm run typecheck` exit 0（三份 tsconfig）；`npm run lint`（oxlint scripts/）exit 0；机械 anti-drift（`--merge-target goal/GOAL-057`，two-line base 排除 `develop`）只判本任务自身提交，改动集合与下方 Touches 一致（新增 record.json 与两张截图）。
- 隔离与安全：实例以独立 systemd --user unit 运行、`env -i` 重建环境、状态目录在 worktree `tmp/` 下且探针结束后停止；记录不含密码（密码仅在实例 `credentials.json`），`SECRET_PATTERN` 自检通过。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只新增验收探针脚本、自检测试与候选证据文档，未新增/拆分包、目录或模块环，架构暗轴无新读数。

## Touches

- scripts/verify-discussion-lane-acceptance.mjs (new)
- scripts/verify-discussion-lane-acceptance.test.mjs (new)
- docs/evidence/discussion-lane-candidate.md (new)
- docs/evidence/discussion-lane-candidate.json (new)
- docs/evidence/discussion-lane-candidate/login.png (new)
- docs/evidence/discussion-lane-candidate/session.png (new)
- tasks/gap-discussion-lane-acceptance-package.md
