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

- [ ] AC1：`node scripts/docs-demo-seed.mjs --state-dir tmp/docs-demo/state --verify --json` 退出 0，输出 3 个项目、≥6 个会话、1 个 running resident、2 个 Quay 在飞任务、2 张 Cockpit 卡、1 个 architecture fixture；同一输出写入 `docs/evidence/docs-demo-state/verify.json`。
- [ ] AC2：`HOME`、`DATABASE_PATH`、`CLAUDE_CONFIG_DIR` 的 realpath 全在 `--state-dir` 内；live 3001 的 DB 与 `~/.cloudpit` 的 mtime 在种子前后不变。
- [ ] AC3：第二次运行计数不变，JSONL 不重复追加；`--verify` 对缺项目/缺卡片报非 0 并点名缺失项。
- [ ] AC4：`node scripts/docs-check.mjs --self-test` 退出 0；fixture 文档中的坏链/缺图负控各自非 0。
- [ ] AC5：`npm run lint` 与 `npm run typecheck` 退出 0；`git diff --name-only` 只列本任务 Touches 中的路径。
- [ ] AC6：用该 state 启动 acceptance instance，真实登录后 `/api/projects` 返回 3 个演示项目；证据（URL、PID、计数、路径）入 Notes。
- [ ] AC7：`docs/evidence/docs-demo-state/verify.json` 可被 AC-522 的 `node -e` 只读判据解析，字段与计数符合预期。

## DoD

- 真实隔离实例启动、登录、项目/会话/Quay/Cockpit 读数全部来自运行中的服务，不是 fixture 文件自述。
- 种子只写 state dir；不读不写 `~/.claude`、`~/.cloudpit`、live 3001。
- 不新增依赖；新文件按 260 行上限拆分；脚本测试文件显式运行（`scripts/*.test.mjs` 不进 suite 派发）。

## Touches

- scripts/docs-demo-seed.mjs (new)
- scripts/fixtures/docs-demo/projects.json (new)
- scripts/fixtures/docs-demo/transcripts/frontend-build.jsonl (new)
- scripts/fixtures/docs-demo/transcripts/api-migration.jsonl (new)
- scripts/fixtures/docs-demo/transcripts/notes-review.jsonl (new)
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
