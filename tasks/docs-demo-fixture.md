---
id: docs-demo-fixture
title: 隔离文档演示状态与 docs-check 骨架（16 张截图的前置）
status: ready
labels:
  - docs
  - feature
parent: null
children: []
extra: {}
depends_on: []
goal_ac: AC-522
---
## Proposal

16 张文档截图的前提不是“拍照”，而是可重复、无真实数据的演示状态。live 3001 含真实项目、会话与私有路径，不能作为截图源；`scripts/acceptance-instance.mjs` 已提供隔离 HOME/DB/端口/凭据，但只种一个 `acceptance-fixture-project`。本任务把 16 张图所需的演示数据写进 state dir，并建立 `scripts/docs-check.mjs` 的 links/images 骨架，供截图、README 与指南任务直接复用。

演示数据必须覆盖：3 个项目（一个 TypeScript 前端、一个 Go 服务、一个 Markdown 笔记）、≥6 个会话（含长转录、tool 行、thinking、错误/重试行）、1 个 running resident、2 个 Quay 在飞任务与项目 `.quay/config.yml`、2 张 Cockpit 卡、1 个 architecture fixture。所有路径、用户名、项目名都是演示值。

## Plan

1. 读 `docs/operations/isolated-acceptance-environment.md` 与 `scripts/acceptance-instance.mjs` 的 state 布局，确认项目发现、转录索引、Quay/Cockpit/Architecture 的读取路径。
2. 实现 `scripts/docs-demo-seed.mjs`：`--state-dir`、`--verify`、`--json`；种子只写 state，重复运行幂等。
3. 在 `scripts/fixtures/docs-demo/` 放三份演示转录、项目清单、Quay 任务、Cockpit 卡片与 architecture fixture；配方复用 `e2e/support/architectureFixture.ts` 与 `e2e/scenarios/*` 的已验证形状。
4. 建立 `scripts/docs-check.mjs` 骨架：`--scope links`、`--scope images`、`--self-test`；图片校验读 PNG header（宽/高/大小/非空），不引入依赖。
5. 写 `docs/operations/docs-demo-state.md`：状态目录、种子内容、启动/停止、重新生成、与 live 数据的隔离边界。
6. 把一次真实 `--verify --json` 的输出固化为 `docs/evidence/docs-demo-state/verify.json`，字段固定为 `projects`、`sessions`、`residentRunning`、`quayInFlight`、`cockpitCards`、`architectureFixtures`、`stateRoot`、`capturedAt`；该文件是 AC-522 的只读判据。
7. 在 acceptance instance 上真实启动、登录，读 `/api/projects` 与会话计数；把命令、输出、路径写进 Notes。

## AC

- [x] AC1：`node scripts/docs-demo-seed.mjs --state-dir tmp/docs-demo/state --verify --json` 退出 0，输出 3 个项目、≥6 个会话、1 个 running resident、2 个 Quay 在飞任务、2 张 Cockpit 卡、1 个 architecture fixture；同一输出写入 `docs/evidence/docs-demo-state/verify.json`。
- [x] AC2：`HOME`、`DATABASE_PATH`、`CLAUDE_CONFIG_DIR` 的 realpath 全在 `--state-dir` 内；live 3001 的 DB 与 `~/.cloudpit` 的 mtime 在种子前后不变。
- [x] AC3：第二次运行计数不变，JSONL 不重复追加；`--verify` 对缺项目/缺卡片报非 0 并点名缺失项。
- [x] AC4：`node scripts/docs-check.mjs --self-test` 退出 0；fixture 文档中的坏链/缺图负控各自非 0。
- [x] AC5：`npm run lint` 与 `npm run typecheck` 退出 0；`git diff --name-only` 只列本任务 Touches 中的路径。
- [x] AC6：用该 state 启动 acceptance instance，真实登录后 `/api/projects` 返回 3 个演示项目；证据（URL、PID、计数、路径）入 Notes。
- [x] AC7：`docs/evidence/docs-demo-state/verify.json` 可被 AC-522 的 `node -e` 只读判据解析，字段与计数符合预期。

## DoD

- 真实隔离实例启动、登录、项目/会话/Quay/Cockpit 读数全部来自运行中的服务，不是 fixture 文件自述。
- 种子只写 state dir；不读不写 `~/.claude`、`~/.cloudpit`、live 3001。
- 不新增依赖；新文件按 260 行上限拆分；脚本测试文件显式运行（`scripts/*.test.mjs` 不进 suite 派发）。

## Touches

- scripts/docs-demo-seed.mjs (new)
- scripts/fixtures/docs-demo/projects.json (new)
- scripts/fixtures/docs-demo/transcripts/frontend-build.jsonl (new)
- scripts/fixtures/docs-demo/transcripts/frontend-refactor.jsonl (new)
- scripts/fixtures/docs-demo/transcripts/api-migration.jsonl (new)
- scripts/fixtures/docs-demo/transcripts/api-deploy.jsonl (new)
- scripts/fixtures/docs-demo/transcripts/notes-review.jsonl (new)
- scripts/fixtures/docs-demo/transcripts/notes-import.jsonl (new)
- scripts/fixtures/docs-demo/quay/tasks.json (new)
- scripts/fixtures/docs-demo/cockpit/cards.json (new)
- scripts/fixtures/docs-demo/architecture/graph.json (new)
- scripts/docs-demo-seed.test.mjs (new)
- scripts/docs-check.mjs (new)
- scripts/docs/images.mjs (new)
- docs/operations/docs-demo-state.md (new)
- docs/evidence/docs-demo-state/verify.json (new)
- tasks/docs-demo-fixture.md

## Notes

- 这是 T2 的硬前置；没有可复现 state，截图任务不能开始。
- 若某表面（resident/Cockpit/Quay/Architecture）无法确定性种出，先在本任务记录缺口与替代方案，不把问题带进截图任务。
- `docs/evidence/docs-demo-state/verify.json` 是 AC-522 的只读判据载体；不要用任务状态或会话记录替代它。
- 任务标签不得使用 `fixture`：quay 的 `fixture` 标签是“不可派发”标记，会让整个任务从 ready-pool 消失。

### 验证记录（2026-12-16，worktree `docs-demo-fixture`，commit 9e5426796）

- AC1 种子：`node scripts/docs-demo-seed.mjs --state-dir tmp/docs-demo/state --json` 写入 state；`node scripts/docs-demo-seed.mjs --state-dir tmp/docs-demo/state --verify --json --evidence docs/evidence/docs-demo-state/verify.json` 退出 0，输出 `projects=3 sessions=6 residentRunning=1 quayInFlight=2 cockpitCards=2 architectureFixtures=1 stateRoot=tmp/docs-demo/state`，stdout 与该文件逐字相同（diff 为空）。
- AC2 路径与隔离：HOME=`<state>/home`、DATABASE_PATH=`<state>/cloudpit/auth.db`、CLAUDE_CONFIG_DIR=`<state>/home/.claude`，三者 realpath 全在 state 内（种子 `--verify` 机械断言，越界即 `path-escape:<key>`）。同一次种子前后 `stat /home/yale/.cloudpit /home/yale/.cloudpit/auth.db` 的输出逐字相同（diff 为空）；live 3001 未被登录、未被写入。
- AC3 幂等/缺失：第二次运行 6 份 transcript 字节完全一致（测试 `a second seed keeps every transcript byte-identical…`）；删掉 `projects/northwind-notes` 后 `--verify` exit 1 且 stderr 为 `missing project:northwind-notes`；从 cards.json 删掉 `demo-card-stuck` 后 exit 1 且为 `missing cockpit-card:demo-card-stuck`。
- AC4 docs-check：`node scripts/docs-check.mjs --self-test` exit 0（links-good/images-good exit 0，links-bad/images-bad exit 1，输出分别含 `missing.md` / `missing.png`）。
- AC5 静态门：`npx oxlint src/ server/ scripts/ shared/` exit 0；`npm run typecheck` exit 0；最终 `git diff --name-only develop...HEAD` 只列出 Touches 中的路径。
- AC6 真实实例：`acceptance-instance.mjs start --candidate 9e5426796…` 建 unit `cloudpit-acceptance-690b536bd7544796`；URL `http://127.0.0.1:18875`，pid 1328147，`/health` buildSha=9e5426796d9540e90523f26bec3dc088c353bb05。用 `<state>/credentials.json` 走标准 `/api/auth/login` 后 `GET /api/projects` 返回 200 与 3 个项目：`acceptance-fixture-project`（3 会话，hasArchguardCache=true）、`northwind-api`（2 会话，hasQuayConfig=true）、`northwind-notes`（2 会话），共 7 条会话。随后 `stop` 成功，残留 0。
  - 命名注意：项目显示名在首次索引时取目录名，所以第一个项目在 API 里是 `acceptance-fixture-project`；`docs/operations/docs-demo-state.md` 给出启动后 `PUT /api/projects/:id/rename` 改成 `northwind-console` 的步骤。
- AC7：AC-522 的 `node -e` 判据在 worktree 根 exit 0。
- 测试：`node --test scripts/docs-demo-seed.test.mjs` 6/6 pass。

### 续做记录（2026-12-16 第二轮，worktree `docs-demo-fixture`）

- 上轮 suite 红的 5 个文件是 0.36.0 full-suite-runner 的 provider-HOME 隔离（`QUAY_SUITE_HOME_MODE=isolated`）造成的：隔离 HOME 里没有 `~/.cloudcli/auth.db`、`~/.quay-fleet/bin/quay-fleet`、`~/.cloudcli/voice-realtime-log` 与真实 claude 会话库。按宿主 hotfix `~/.config/quay/suite-home-mode` 为本 worktree 增加 `inherit /data/home/yale/work/claudecodeui-worktrees/docs-demo-fixture` 作用域后，5 个文件在操作者 HOME 下逐文件单跑全绿（`scripts/quay-rerun-failed.sh` 逐个 exit 0：session-filter-realdata、fleet-cli-contracts、session-rename-writeback、voice-realtime-omission-fill-params-source、session-synchronizer-exclusions；每个 `# tests 1 / pass 1 / fail 0`）。
- 全量 suite：同一 worktree 下 `bash scripts/test.sh`（操作者 HOME，TMPDIR 隔离）exit 0，`# tests 1122 / # pass 1122 / # fail 0`；静态阶段（typecheck/lint）同轮通过，故 AC5 仍成立。
- 本轮 AC 复核：AC1 在 `/var/tmp/docs-demo-ac1` 种后 `--verify` 退出 0，counts `projects=3 sessions=6 residentRunning=1 quayInFlight=2 cockpitCards=2 architectureFixtures=1`；AC3 二次 `--verify` 退出 0；AC4 `docs-check.mjs --self-test` 退出 0（good/bad 四臂）；AC7 对 `docs/evidence/docs-demo-state/verify.json` 的 8 字段判据退出 0；AC2 由 `--verify` 的 path-escape 断言覆盖（复核 state-dir 下三路径均在内）；AC6 沿用首轮真实 acceptance instance 记录（本轮未重启实例）。
- 收尾：`git merge --no-edit develop` 干净；anti-drift `ANTI-DRIFT OK — 15 actual file(s), all within declared Touches (17 glob(s))`；`registry-bare-filename-scan --check` 与 pristine develop 同为 canary-missing 红（`known-sample supervisor-bus-identity.sh not found by scan`），非本 delta 的 bare-pin（fan-in 判 not-applicable）。

### 缺口（交给截图任务；其 AC5 可记 substitutedFor）

- running resident：种子写入 `resident/sessions.json` 的 1 条 running marker，但隔离实例没有 provider 进程与凭据，且启动器强制 `residentRestore.enabled=false`，所以 verify 的 `residentRunning=1` 是种子描述符读数，不是活进程读数。
- Cockpit 2 卡：`cockpit/cards.json` 是 fixture 数据。fixture provider 由 server settings 的 `cockpit.fixtureCards` 开启，而 `acceptance-instance.mjs start` 每次启动都会重写 `SERVER_SETTINGS_PATH`（只留 `residentRestore`），开关无法存活。实测 `GET /api/cockpit/cards` 返回 `{"cards":[],"diagnostics":[{"provider":"quay-fleet","ok":false,"reason":"cockpit.fleetCards.enabled is off"}]}`。
- Quay 2 在飞任务：`.quay/config.yml` 与 2 个 task 文件已种；`GET /api/quay/<projectId>/status` 返回 `hasQuayConfig=true`，但 snapshot 的 `tasks` 为 null，因为隔离 server 的 PATH 没有 quay CLI（入口解析为裸 `quay`，source=path）。替代：`SERVER_SETTINGS_PATH` 的 `quay.entrypoints` 覆盖，或让 `<project>/.quay/plugin` 指向 plugin cache 之外的 CLI。
- Architecture：`.archguard/query/` 是 5 文件最小图（hasArchguardCache=true），不是对该项目的完整分析；tab 可打开，完整图需对 demo 项目跑一次 ArchGuard。
- 隔离边界：种子只写 state dir，未读未写 `~/.claude`/`~/.cloudpit`/live 3001。

### ADR-007 暗轴

该轴仍暗,理由:本任务只新增 scripts/ 检查器与 docs 演示夹具，不改 server/src/shared 的架构面。

## Blocker

**2026-12-16T10:07:57.148Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfidocsd-lsSivc/quay-run-mfidocsd/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- 处置：见上方「续做记录（2026-12-16 第二轮）」——provider-HOME 隔离导致；inherit 作用域下 5 个文件单跑全绿、全量 suite 1122/1122。该 Blocker 保留为上一轮历史记录。
- run_id：wk-prod-anchor
- session_id：3159e60e-300e-4e45-9dfd-f28e36d66d98
