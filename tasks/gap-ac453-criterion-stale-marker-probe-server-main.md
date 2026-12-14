---
id: gap-ac453-criterion-stale-marker-probe-server-main
title: AC-453 判据 AC5 探针过期：bootstrap 拆分把 marker 写入方搬到 server/main.ts，判据仍读
  server/index.ts
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-453
---
## Proposal

来源：本轮 gap-filing 对 AC-453 判据的直接复跑（不是台账转述）。AC-453 当前 `status: achieved`，但其 GOAL-054 已不 active；唯一以 `goal_ac: AC-453` claim 过它的任务 `gap-cloudpit-desktop-identity-migration` 已是 `done`。本轮直接运行判据命令：12 项中 11 绿、1 红 ⇒ 判据当前 FALSE。

### 当前红读数（逐字）

命令：`npx tsx --tsconfig server/tsconfig.json --test electron/tests/cloudpit-desktop-identity.test.mjs`

- `✔` 11 项（含 AC2、AC3、AC4、AC6、AC7 全部）
- `✖ AC5: server/index.ts writes the marker under .cloudpit`（electron/tests/cloudpit-desktop-identity.test.mjs:235）
- `AssertionError [ERR_ASSERTION]: The input did not match the regular expression /const LOCAL_SERVER_MARKER_PATH = path\.join\(os\.homedir\(\), '\.cloudpit', 'local-server\.json'\);/`
- `actual` 是 `server/index.ts` 现在的 bootstrap 源码：`import './load-env.js'; … const { main } = await import('./main.js'); await main();`

### 机制（为什么 done 的修法没有兜住）

- 提交 `e177b3b77 refactor(server): make the bootstrap an explicit pre-evaluation phase` 把 `server/index.ts` 的 767 行实现拆成 `server/main.ts`（758 行）＋ `server/index.ts` 的 ≤20 行 bootstrap stub；`LOCAL_SERVER_MARKER_PATH` 随实现搬到 `server/main.ts:274`。
- 该拆分的判据文件 `electron/tests/cloudpit-desktop-identity.test.mjs` 未同步：其 `SERVER_INDEX_PATH = path.join(REPO_ROOT, 'server', 'index.ts')`（:44）仍读旧入口，AC5 按字面量断言 → 产品保证（marker 写 `.cloudpit`）仍在，读数却指向被搬空的 stub。
- 事实核验：`grep -n "LOCAL_SERVER_MARKER_PATH" server/main.ts` 命中 :274/:477/:478/:483/:491，字面量为 `path.join(os.homedir(), '.cloudpit', 'local-server.json')`；`server/index.ts` 中 0 命中。故这是 probe path 过期，不是 AC 的保证失效。

### 修法（判据语义不动）

1. 把 AC5 的 probe 指向真实写入方 `server/main.ts`：新增 `const SERVER_MAIN_PATH = path.join(REPO_ROOT, 'server', 'main.ts')`，测试名改为 `AC5: server/main.ts writes the marker under .cloudpit`，断言正则逐字保留。
2. 同一判据文件新增一条轻量守卫：读取 `server/index.ts` 并断言其中不出现 `LOCAL_SERVER_MARKER_PATH`，防止未来把写入方塞回 stub、或再次搬走而 probe 静默失效。
3. 负控制：临时把 `server/main.ts:274` 的 `'.cloudpit'` 改成 `'.cloudcli'`，判据必须红；还原后必须绿——证明更新后的 probe 仍能吃 AC-453 的假形态（marker 路径错位）。
4. 不改 `criterion:` 命令与 `expect:` 全文；不改 `server/main.ts` 的产品常量（负控制为临时改动且已还原）；不回退 bootstrap 拆分。

⛔ 不做的偷懒：不改判据命令、不把 AC5 改成 skip/todo、不放宽正则（例如允许 `.cloudcli`）、不把 `server/index.ts` 恢复成巨型入口、不以「测试文件改了」替代负控制实测。

<!-- dedup-ref -->机制去重（本轮读数）：`grep -rl '^goal_ac: AC-453' tasks/*.md` 只命中 `gap-cloudpit-desktop-identity-migration`（done）——它不是重复，而是「更早修法没兜住」的证据（拆分提交后 probe 未跟随）。在飞扫描（todo/ready/needs-human 且 `goal_ac: AC-453`）0 命中；机制词扫描（stale probe / bootstrap split / server/index.ts marker）未命中其他 in-flight 任务。`task-granularity-advice.js --touches electron/tests/cloudpit-desktop-identity.test.mjs --touches server/main.ts --json` ⇒ `peers: []`、`mentions: []` ⇒ kept separate（独立验收面：判据 probe 跟随实现边界）。

## AC

- [x] AC1 判据转绿：`npx tsx --tsconfig server/tsconfig.json --test electron/tests/cloudpit-desktop-identity.test.mjs` exit 0；输出 `tests 12`、`pass 12`、`fail 0`。
- [x] AC2 probe 指向真实写入方：`grep -n "SERVER_MAIN_PATH = path.join(REPO_ROOT, 'server', 'main.ts')" electron/tests/cloudpit-desktop-identity.test.mjs` 命中 1 行；`grep -c "SERVER_INDEX_PATH" electron/tests/cloudpit-desktop-identity.test.mjs` == 0；AC5 的断言正则与修改前逐字相同（`git diff` 中该正则行不出现在 `-` 侧）。
- [x] AC3 负控制承重：临时把 `server/main.ts` 的 `path.join(os.homedir(), '.cloudpit', 'local-server.json')` 改成 `'.cloudcli'`，跑判据 ⇒ exit ≠ 0 且失败用例名含 `AC5: server/main.ts writes the marker under .cloudpit`；`git checkout -- server/main.ts` 还原后同一命令 exit 0，且 `git status --porcelain server/main.ts` 为空。贴红/绿两段原始输出。
- [x] AC4 stub 守卫生效：判据文件断言 `server/index.ts` 不含 `LOCAL_SERVER_MARKER_PATH`；`grep -c LOCAL_SERVER_MARKER_PATH server/index.ts` == 0；把该守卫复制到临时副本并注入一行假常量时它能红（证明守卫非空转），副本删除后判据仍绿。
- [x] AC5 静态门：`npm run typecheck` exit 0（改动只动 `.mjs` 判据，仍须证明没有连带红）。

## DoD

判据命令在本任务 worktree 真实退出 0（12/12）；负控制臂在临时错位后真实变红、还原后真实转绿；改动只落在判据文件（与任务文件），`git diff -- server/main.ts server/index.ts` 为空；任务分支合入 develop 后，driver 对 AC-453 的直接复跑读到 pass，台账尾部由 fail 翻为 pass。任务体同时记录拆分提交 `e177b3b77` 与本次 probe 修复的对应关系，说明判据重新跟随实现边界，而不是回退拆分。

## Touches

- `electron/tests/cloudpit-desktop-identity.test.mjs`
- `server/main.ts`（仅 AC3 负控制临时改动，验证后还原）
- `tasks/gap-ac453-criterion-stale-marker-probe-server-main.md`

## Evidence

实现提交：`bd975f64d test(electron): point AC-453 marker probe at server/main.ts`（分支 `task/gap-ac453-criterion-stale-marker-probe-server-main`）。与拆分提交 `e177b3b77` 的对应关系：拆分把 `LOCAL_SERVER_MARKER_PATH` 搬进 `server/main.ts`（:274），本修复把 AC5 probe 从被搬空的 `server/index.ts` 改指 `server/main.ts`，并加 stub 守卫；不恢复巨型入口、不回退拆分。

- AC1（绿，exit 0）：`ℹ tests 12 / ℹ pass 12 / ℹ fail 0`，`✔ AC5: server/main.ts writes the marker under .cloudpit`。
- AC2：`grep -c "SERVER_MAIN_PATH = path.join(REPO_ROOT, 'server', 'main.ts')"` = 1（:44）；`grep -c "SERVER_INDEX_PATH"` = 0；`git diff -U0` 中 AC5 断言正则行只出现在上下文侧，不在 `-` 侧。
- AC3 负控制红（临时把 :274 的 `.cloudpit` 改为 `.cloudcli`，exit 1）：
  `✖ AC5: server/main.ts writes the marker under .cloudpit (1.81235ms)` / `ℹ tests 12 / ℹ pass 11 / ℹ fail 1`。
  还原后绿（exit 0）：`ℹ tests 12 / ℹ pass 12 / ℹ fail 0`；`git status --porcelain server/main.ts` 空。
- AC4：`grep -c LOCAL_SERVER_MARKER_PATH server/index.ts` = 0；把判据中的守卫（`assert.doesNotMatch(bootstrapSource, /LOCAL_SERVER_MARKER_PATH/)`）复制到临时目录对 `server/index.ts` 副本（追加一行假 `LOCAL_SERVER_MARKER_PATH` 常量）运行 ⇒ `AssertionError ... expected to not match`，exit 1（非空转）；同一守卫对真实 `server/index.ts` ⇒ exit 0；临时副本目录已删除，判据复跑仍 12/12 绿。
- AC5：`npm run typecheck` exit 0（三份 tsconfig：root / server / scripts）。

## ADR-007 暗轴记录

- 该轴仍暗,理由:改动仅 `electron/tests` 的 `.mjs` 判据文件（加一行守卫），不触及 `server/` 或 `src/` 的模块导入图，L_G 与 develop 同值、本任务不承担该轴。