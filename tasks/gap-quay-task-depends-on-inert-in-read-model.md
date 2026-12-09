---
id: gap-quay-task-depends-on-inert-in-read-model
title: task_get 回读丢掉 depends_on：关系边写进 frontmatter、读模型不暴露，落地顺序只剩 AC 散文（toViewModel 漏字段）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
<!-- dedup-ref --> 机制去重（立案时实测，按机制不按关键词）：本仓 `grep -lF depends_on tasks/*.md` 命中 470 个任务文件，其中在飞（todo/ready）只有 `gap-ac390-resident-reconcile-observability`，它讲的是 resident reconcile 的观测读数，不是读模型漏字段；`gap-cli-write-surface-lacks-toplevel-fields`（quay 仓，done）补的是**写**面（CLI 的 `--depends-on` flag），本条是**读**面，方向相反且互补。quay 仓 store 里 `grep -lniE 'depends_on.*(缺失|dropped|不暴露|missing from)'` 命中的都是别的机制（写面、promote 解析、reverse import）。separate。

## Finding

**症状（本会话实测，不是推断）。** `tasks/gap-agy-acp-turn-row-granularity-mismatch.md` 的 frontmatter 第 13 行写着

```
depends_on:
  - gap-agy-acp-thought-rows-one-per-chunk
```

而 `task_get` 对同一个 id 回读出的键集是 `id,title,status,labels,parent,children,role,extra,body,goal_ac,updatedAt`——`depends_on` 为 `undefined`。也就是说这条边在磁盘上存在，在 agent 的回读面上不存在。

**根因（读代码核实）。** `packages/quay-native/src/store.ts` 的 `toViewModel()` 是一个逐字段构造器：`id` / `title` / `status` / `labels` / `parent` / `children` / `role`（派生）/ `extra` / `body` / `goal_ac`，`updatedAt` 条件添加。前后没有任何一行把 `frontmatter.depends_on` 搬进视图模型。写面是完好的：`packages/quay/src/mcp-handlers.ts` 的 `task_write` 声明了 `depends_on: z.array(z.string()).optional()`，`store.write()` 也把它写回 frontmatter（store.ts 的 `if (depends_on !== undefined) frontmatter.depends_on = depends_on`）。所以这是**同一个字段的写读不对称**，与 `goal_ac` 当初的缺陷同形：store.ts 里那段注释逐字写着「Previously goal_ac was WRITE-only: task_write accepted it, task_list silently dropped it — the relationship was recorded but no read surface could see it」，`goal_ac` 后来被补进视图模型，`depends_on` 同批没补。

**后果要分两侧说，别夸大。**

- **派发侧不受影响**：`plugin/scripts/driver-filters.ts` 的 `depsSatisfied` 直接读 `tasks/<id>.md` 的 frontmatter（`readDependsOn`），`ready-pool-check.ts` 也自己解析文件。所以「依赖没 done 就不派发」是机械生效的，读模型坏掉不会让一个未就绪的任务被派出去。
- **读者侧受影响**：`task_get` / `task_list --json` 是 agent 与 Web UI 的回读面。任何「用 `task_get` 核对落地顺序」的动作读回 `None`，于是顺序只剩 AC 散文一条保证——本会话两条 agy 任务（先落 thought-rows-one-per-chunk，再落 turn-row-granularity-mismatch）正是这种状态：声明写了，回读看不见，机制没有介入点。
- **本仓已经为此打过一次补丁**：`server/modules/quay/read/quay-carrier-readers.ts` 的 `enrichTaskRecordsWithStoreEdges` 专门反向读任务文件补 `depends_on`，注释写着「the installed CLI's `task list --json` document omits `depends_on`」。那是消费者各自打补丁，不是读模型修好；每多一个消费者就多一份补丁，而 agent 走 MCP 时没有「再读一遍文件」的强制路径。

**为什么必须修在读模型而不是再打一个补丁。** 判据是「回读面能不能自证」：一个任务的顺序保证若只能靠人读散文验证，它就不是机制；读模型补齐字段是让 `task_get` 变成可核对物，成本是一个构造器里的一行加一条用例。

## AC

- [x] AC1 红态基线：改动前对 `gap-agy-acp-turn-row-granularity-mismatch` 发 `task_get`，返回体**不含** `depends_on` 键（把键集原样记进证据）。
- [x] AC2 读模型暴露：改动后同一调用返回 `depends_on: ["gap-agy-acp-thought-rows-one-per-chunk"]`；另取一个未声明依赖的任务回读，`depends_on` 为 `[]` 且**键存在**（与「读失败 / 漏字段」可区分，不可用缺键冒充空数组）。
- [x] AC3 判据文件：`packages/quay-native/test/store.test.mjs` 新增用例断言两向（有声明 → 数组；无声明 → `[]` 且键在），`node --test packages/quay-native/test/store.test.mjs` 退出 0。
- [x] AC4 ABI 对称：`packages/quay-native/test/abi-symmetry.mjs` 的键集比较覆盖新增字段（CLI `task view --json` 与 MCP `task_get` 的 structuredContent 键集相同），跑该文件退出 0。
- [x] AC5 取假形态：删掉 `toViewModel` 里搬 `depends_on` 的那一处 ⇒ AC2/AC3 红；还原恢复绿。红必须落在这一行本身，不是别的断言。
- [x] AC6 补偿读路不被打红：`server/modules/quay/tests/quay-blockers-summary.test.ts` 与 `node --test packages/quay-native/test/store.test.mjs` 同时绿——前者断言的是「从文件读边」那条腿，读模型修好后它仍必须工作（两条腿并存，不是二选一）。
- [ ] AC7 刷新的 vendored bundle 生效：`~/.local/share/quay/vendor/quay-native/dist/quay-native.js` 更新后，会话真实加载的那个 MCP `task_get` 返回数组（待外部）。

## DoD

上线判据（不是「测试存在」）：在交付树上用**会话实际加载的那个 MCP** 对 `gap-agy-acp-turn-row-granularity-mismatch` 发一次 `task_get`，返回体里 `depends_on` 是那条数组；同时对一个未声明依赖的任务回读，`depends_on` 为 `[]` 且键存在。再把 `toViewModel` 里那一行删掉，同样的两次回读分别退化为 `undefined` / 键消失 ⇒ 判据会红。证据里贴两次回读的 JSON 片段与 `git diff`（只含 `store.ts` 的一行、判据文件、本任务文件）。

## Evidence

**实现（quay 仓 branch `task/gap-quay-task-depends-on-inert-in-read-model`，commit `9dae89053d553c2e58f1f801e6c6854e3ae500ec`）。** `packages/quay-native/src/store.ts` 的 `toViewModel` 在 `goal_ac` 之后补一行 `depends_on: (frontmatter.depends_on as string[] | undefined) ?? []`（键恒在：无声明是 `[]`，不是缺键）；`packages/quay/src/core/types.ts` 的 `Task` 接口声明 `depends_on?: string[]`。

**AC1（红态基线，改动前）** 对同一个 id 跑 `node packages/quay-native/bin/quay-native.ts task get <id> --json`（worktree 源码，未改）：
```
gap-agy-acp-turn-row-granularity-mismatch: keys=["body","children","extra","goal_ac","id","labels","parent","role","status","title","updatedAt"]  depends_on=undefined
gap-quay-task-depends-on-inert-in-read-model: 同上（键缺失）
```

**AC2（读模型暴露，改动后）** 同一调用：
```
gap-agy-acp-turn-row-granularity-mismatch: hasKey=true depends_on=["gap-agy-acp-thought-rows-one-per-chunk"]
gap-quay-task-depends-on-inert-in-read-model:  hasKey=true depends_on=[]
```

**AC3（判据文件）** `node --test packages/quay-native/test/store.test.mjs` → exit 0，`tests 24 / pass 24 / fail 0`；新增用例 `depends_on: a declared edge is exposed by get() and list(); an undeclared task reads [] with the key PRESENT` 通过（两向 + get/list 两表面 + 写面 top-level 断言）。

**AC4（ABI 对称）** `node --test packages/quay-native/test/abi-symmetry.mjs` → exit 0，`ALL FOUR SURFACES SYMMETRIC`；新增块 `task_get_depends_on_equivalence`：CLI 与 MCP 的 `task_get` 对 T-1 都返回 `["P-1","P-2"]`，对无声明任务都返回 `[]` 且 `hasOwnProperty("depends_on")` 为 true，`match:true`。

**AC5（取假形态）** 删掉 `toViewModel` 里搬 `depends_on` 的那一行 ⇒ `node --test packages/quay-native/test/store.test.mjs` → `tests 23 / pass 22 / fail 1`，唯一失败就是新增用例 `✖ depends_on: a declared edge is exposed by get() and list(); ...`；`cp` 还原后复绿 `tests 24 / pass 24 / fail 0`。红落在这一行本身（其余 23 条全绿）。

**AC6（补偿读路不被打红）** `npx tsx --test server/modules/quay/tests/quay-blockers-summary.test.ts`（claudecodeui worktree）→ exit 0，`tests 7 / pass 7 / fail 0`；同轮 `node --test packages/quay-native/test/store.test.mjs` 24/24 绿。两条腿并存。

**AC7（待外部）** 未勾。当前会话真实加载的 MCP 是已安装的 `~/.claude/plugins/cache/quay/quay/0.33.0/vendor/quay-native/dist/quay-native.js`（PID 255990，常驻进程）；对本 id 发 `task_get` 回读仍**无** `depends_on` 键——进程内是旧 bundle，重装/重连前不生效。**交付物层面已证**：worktree 重新构建的 `packages/quay-native/dist/quay-native.js` 经一个全新 stdio MCP 客户端（`node <dist> mcp`，`QUAY_NATIVE_TASKS_DIR=claudecodeui/tasks`）回读：`gap-agy-acp-turn-row-granularity-mismatch` → `hasKey=true depends_on=["gap-agy-acp-thought-rows-one-per-chunk"]`，无声明任务 → `hasKey=true depends_on=[]`。注意 `dist/` 在 quay 仓被 `.gitignore` 忽略（构建产物，不是提交物）；Touches 里的 `dist/quay-native.js` 指这份交付产物，不是 git 差异。宿主的 install refresh（`quay init --reconcile` / 插件重装）与 MCP 重连是外部步骤。

**DoD 口径。** 源码 + 构建产物 + 真 MCP 客户端回读均已证（两条 JSON 片段见 AC7）；`toViewModel` 那一行删掉后 AC2 回读退化、AC3 用例红（AC5 读数），判据有区分力。真正「会话已加载进程」的读数待 AC7 的外部刷新。

该轴仍暗,理由: 本任务只补齐 toViewModel 的一个视图字段与两条用例（quay 仓 ABI 读面），未新增或移动模块/包边界，L_D/L_G 无变化可读（archguard 未运行）。

## Touches

- tasks/gap-quay-task-depends-on-inert-in-read-model.md (self-touch)
- ../quay/packages/quay-native/src/store.ts
- ../quay/packages/quay/src/core/types.ts
- ../quay/packages/quay-native/test/store.test.mjs
- ../quay/packages/quay-native/test/abi-symmetry.mjs
- ../quay/packages/quay-native/dist/quay-native.js

## Notes

落点在上游 quay 检出（`/data/home/yale/work/quay`），Touches 里带 `../quay/` 前缀的条目是相对本 workspace 根的路径。因此本条不能由本仓的 driver 在 worktree 里静默开工：要么由人授权跨仓改动，要么在 quay 仓另立一条同机制任务并让本条只保留回读判据。AC7 依赖一次 vendored bundle 刷新（`quay init --reconcile` 或插件重装），在此之前 ABI 的回读仍是旧 bundle，属已知的「修好但没生效」区间，不许用这一段去冒充 AC2 已满足。
