# Repository guidance

## Backend code

For every task that creates, modifies, refactors, or reviews backend code under `server/`, load and follow `$backend-module-standards` from `.agents/skills/backend-module-standards/SKILL.md`. Apply it only to backend code; do not impose those architecture rules on the frontend.

## Frontend code

For every task that creates, modifies, refactors, or reviews frontend code under `src/`, load and follow `$frontend-module-standards` from `.agents/skills/frontend-module-standards/SKILL.md`. Apply it only to frontend code; do not impose those architecture rules on the backend.

### UI 验证

凡改动 UI 的任务，Definition of Done 必须包含下面两条：

1. **MCP 浏览器实际操作 + 截图**：在真实运行的页面上把改动涉及的交互亲手走一遍，截图存 `tmp/`，并在任务里贴出。
2. **场景运行器报告**：存在可用场景时，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图；大颗粒度的业务场景回归以运行器为准，MCP 浏览器用于视觉验证与探索。

排查失败步时，优先用 `browser_evaluate('window.__cloudpitScenario.read()')` 一次取结构化读数（焦点、可见集、托盘、输入包、各步耗时），不要用整页 snapshot 反推。语义面只在开发构建、且 `?ui-scenario=1` 或 `localStorage['ui-scenario'] = 'on'` 时挂载，生产构建里不存在。

## Running tests

Never run an unbounded multi-file `--test` fan-out, or the full suite, from inside a session: the
session's cgroup caps at 8G and the kernel OOM-kills it (exit 137). Scale the runner to what you
are about to run — one file directly, a glob under `with-memory-cap.sh` with a concurrency clamp,
the full suite only in quay's fan-in. The rules and the table are in
`docs/operations/process-isolation-and-memory-caps.md` → "Running tests from a Claude session".

## 工具调用：提交前先自查

harness 的 `run_command` / `edit_file` schema 不在本仓库；提交前先按下面两条自查，再用
`scripts/tool-call-prevalidate.mjs` 把这一步做成机械的。一次被 harness 退回就是一个整回合（10–40 s），
这些错全部可以在提交前本地拦下。

1. **参数名精确照抄 schema**（大小写敏感）：`run_command` 只接受 `CommandLine` / `WaitMsBeforeAsync` /
   `toolSummary`，其余名字会被整调用退回；`edit_file` 用 `path` + `edits[{ "Target", "Replacement" }]`，
   整文件写用 `FileContent`，覆盖已存在路径必须显式带 `"Overwrite": true`。
2. **每次改文件前先重读**：`edit_file` 的 `Target` 必须与文件**当前**文本逐字一致（多一个空格也算不匹配）；
   同一调用里两段 `Target` 不允许嵌套；整文件写向已存在路径时，先确认 `Overwrite` 再提交。

提交前自检（把要提交的调用写成 `{ "tool": "run_command" | "edit_file", "arguments": { … } }`）：

```bash
node scripts/tool-call-prevalidate.mjs --root . --call-file /tmp/tool-call.json
```

退出 `0` 才提交；退出 `1` 时标准错误里就是 harness 会回给你的原文，照它改完再提交。夹具与 14 条
真/假载荷见 `scripts/fixtures/tool-call-prevalidate.cases.json`，测试见
`scripts/tool-call-prevalidate.test.mjs`。
