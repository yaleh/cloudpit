---
id: codebuddy-agent-teams-default-off
title: codebuddy Agent Teams 默认关闭：launch env 钉
  CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=0，隔离实验显式 =1
status: ready
labels:
  - gap
  - codebuddy
  - safety
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

codebuddy 2.190.0 的 Agent Teams 在 `TeamManager.isEnabled()` 中默认开启：只有 `process.env.CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS === '0'` 才返回 false；未设置或 `"false"` 都开启。Cloudpit 的 codebuddy resident host 由 `CodebuddyHostDriver` 以 `codebuddy --acp` 启动，`CodebuddyProvider` 当前用 `new CodebuddyProvider()` 构造、没有传 launch env，因此进程继承 server env；在本机当前 env 下 teams 是开启的。

这与 Cloudpit 的当前消费能力不匹配：normalizer 只读 `session_info_update.title`，不读 `codebuddy.ai/teamUpdate` / `memberEvent` / `turn`；driver 在没有 active turn 时丢弃 session/update；session synchronizer 不区分 teammate transcript。结果是模型可以创建 team，但 team roster 不可见、teammate 工具行没有归属、lead 被 teammate 唤醒的回合可能被丢弃、dock 可能显示 idle。短期必须先默认关闭，实验时在隔离实例显式开启。

本任务只做 gate，不做 Phase 1/2 的消费。默认 launch env 必须为 `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=0`；实验开关由 Cloudpit 自己的 opt-in 决定（建议 `CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1`，或等价 server setting），并把它映射成 codebuddy 的 `=1`。launch env 必须 merge `process.env`，不能丢掉 PATH/HOME/凭据变量。所有 host 启动路径（cold start、resident restore、on-demand start）必须走同一个 helper。

## Plan

1. 在 codebuddy provider 层增加一个纯函数 `resolveCodebuddyAgentTeamsEnv(env = process.env)`：默认返回 `{...env, CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS: '0'}`；当 Cloudpit opt-in 为真时返回 `{...env, CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS: '1'}`。opt-in 名与优先级写进注释。
2. 把该 env 接到 `CodebuddyProvider` 构造的 `CodebuddyHostDriverOptions.launch.env`，确保 `startResidentSession` 的 `pendingLaunches` / `driverLaunch` 都带它；不要在 `providers/list/` 外新增 provider-id 分支。
3. 若 opt-in 需要持久化，优先用现有 server settings 入口；若只做短期 gate，先支持 env `CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1`，并在任务 Evidence 里写清实验实例的启动方式。
4. 加判据：默认臂断言 launch env 的值为 `'0'`；opt-in 臂断言为 `'1'`；两臂都断言原 env 的其他键（至少 PATH/HOME）保留；再断言 cold start / restore 共用同一 helper。
5. 隔离实例实机验证：用独立 HOME、独立 DATABASE_PATH、独立端口启动 Cloudpit；启动一个 codebuddy resident host；读 `/proc/<pid>/environ` 断言 `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=0`；再用 `CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1` 重启隔离实例，断言 `=1`。不得改生产 :3001 实例。

## AC

- [x] 默认臂：`CodebuddyProvider` 以无 opt-in 构造时，`CodebuddyHostDriver` 的 launch env 含 `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS='0'`，且 `PATH`/`HOME` 等原 env 键仍在。判据文件精确到文件路径，命令 exit 0。
- [x] opt-in 臂：设置 Cloudpit opt-in（`CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1` 或任务中声明的 server setting）后，launch env 含 `='1'`；未设置时为 `'0'`。两臂不得只断言常量，必须读到 driver/provider 实际使用的 launch env。
- [x] 所有启动路径：cold start（`startResidentSession`）、resident restore、on-demand start 使用同一个 helper；至少一个判据断言 `pendingLaunches`/`driverLaunch` 的 env 一致。
- [x] 隔离实例实机：默认实例的 codebuddy host `/proc/<pid>/environ` 为 `=0`；opt-in 隔离实例为 `=1`；两实例都没有修改生产 :3001。
- [x] 回归：codebuddy resident/ACP/feature 测试全绿；`npm run typecheck` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿；无新 provider-id 分支；oversize 基线不新增。
- [x] 负控制：临时把 helper 的默认值改成 `'1'`，默认臂必须红；恢复后全绿，记录变异 diff。

## DoD

在隔离 Cloudpit 实例上真实启动一个 codebuddy resident host（不是 fake），从 `/proc/<pid>/environ` 读出 `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=0`；再用 `CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1` 启动第二个隔离实例，读出 `=1`。贴出两边的启动命令、pid、`/proc/<pid>/environ` 的相关行、server.log 片段。默认臂不得创建 team；opt-in 臂只需证明 gate 生效，不要求完成 Phase 1/2 的 team UI。生产 :3001 实例未重启、未改 env。

## Touches

- tasks/codebuddy-agent-teams-default-off.md (self)
- server/modules/providers/list/codebuddy/codebuddy-agent-teams.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts (仅 launch env 传递)
- server/modules/providers/provider.registry.ts (若构造需要 deps)
- server/modules/providers/tests/codebuddy-resident-features.test.ts 或新增 codebuddy-agent-teams-gate.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs (若 fake 需要暴露 env)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)

## Evidence

实现提交：`96069dd33`（worktree 合并 develop 后 `fc42c88f2`）。改动：新增纯函数模块 `server/modules/providers/list/codebuddy/codebuddy-agent-teams.ts`；`CodebuddyProvider` 构造时把 `launch.env` 解析为同一份 `resolveCodebuddyAgentTeamsEnv(...)`；`codebuddy-host-driver.ts` 未改（`driverLaunch` 与 `startResidentSession` 的 `pendingLaunches` 已共用它）。未新增 provider-id 分支，未新增 oversize 基线条目（host-driver 仍 923 行）。

**判据（默认臂 / opt-in 臂 / 路径一致 / 纯函数）** — `server/modules/providers/tests/codebuddy-resident-features.test.ts` 的 `(g)(h)(i)`，读取的是 `createConnection` 实际收到的 launch env：

```
npx tsx --tsconfig server/tsconfig.json --test --test-name-pattern "agent teams gate" \
  server/modules/providers/tests/codebuddy-resident-features.test.ts
✔ (g) ... default launch env pins =0 on every start path and keeps PATH/HOME
✔ (h) ... CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1 opens =1 for the isolated experiment
✔ (i) ... only the literal Cloudpit opt-in 1 opens it, and the input env is untouched
pass 3 / fail 0
```

(g) 同时断言 cold `startResidentSession` 与 restore 式直接 `startHost` 收到的 env `deepEqual`，且 `PATH`/`HOME` 保留、输入 `process.env` 未被改写；即使 ambient `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=1` 也被压回 `'0'`。

**回归** —

```
npx tsx ... --test server/modules/providers/tests/codebuddy-*.test.ts
tests 150 / pass 148 / fail 0 / skipped 2（两个真实 CLI opt-in 臂按设计跳过）

npx tsc --noEmit -p server/tsconfig.json            → rc=0
architecture-ratchet + server-import-cycle-budget   → tests 22 / pass 22 / fail 0
oxlint changed files                                → rc=0
```

**负控制（AC-6）** — 临时变异：

```diff
-    [CODEBUDDY_AGENT_TEAMS_ENV]: enabled ? '1' : '0',
+    [CODEBUDDY_AGENT_TEAMS_ENV]: enabled ? '1' : '1',
```

默认臂 (g)(i) 红（`'1' !== '0'`，rc=1）；恢复后三臂全绿（pass 3 / fail 0）。

**隔离实例 DoD（真实 codebuddy 2.190.0，非 fake）** — 先提交、再 `npm run build:server`、再启动隔离 server（独立 HOME / DATABASE_PATH / 端口，`residentRestore.enabled=false`），经 `POST /api/providers/sessions`（lifecycleMode=resident）建会话，再 `POST /api/session-hosts/<sessionId>/start` 拉起真实 resident host。两臂命令相同，仅 opt-in env 不同：

```
node dist-server/server/index.js     # env: HOME=<iso>/home, DATABASE_PATH=<iso>/cloudpit/auth.db,
                                     #      SERVER_PORT=<iso port>, HOST=127.0.0.1, 独立 XDG/TMPDIR
默认臂:     SERVER_PORT=31337, 无 CLOUDPIT_CODEBUDDY_AGENT_TEAMS
opt-in 臂:  SERVER_PORT=20699, CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1
```

`ps` 与 `/proc/<pid>/environ` 读数：

```
默认臂:    3389437  3387660  yale  node .../codebuddy --acp
           /proc/3389437/environ: CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=0
opt-in 臂: 3394538  3392786  yale  node .../codebuddy --acp
           /proc/3394538/environ: CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=1
两臂 HOME 均为各自隔离 HOME，PATH 均含 codebuddy 所在 bin 目录。
```

server.log 片段（默认臂）：

```
2026-12-12T06:55:11.598Z No .env file found ... open '<worktree>/.env'
2026-12-12T06:55:12.076Z [INFO] Installed at: <worktree>
2026-12-12T06:55:12.089Z     codebuddy: 0,
```

默认臂不创建 team：host 只 `start`、未发 prompt；且 shipped 2.190.0 的开关表达式为 `return "boolean"==typeof eA?eA:"0"!==process.env.CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS`（`@tencent-ai/codebuddy-code/dist/codebuddy.js`），env 为 `'0'` 时 `TeamManager.isEnabled()` 恒 false，`createTeam` 不可达。opt-in 臂只证明 gate 生效，未做 Phase 1/2 team UI。

生产 :3001 未重启、未改 env：pid 1731965 `starttime=190609953` 在运行前后一致，`/proc/1731965/environ` 不含 `CLOUDPIT_CODEBUDDY_AGENT_TEAMS`。

证据原文：`tmp/codebuddy-agent-teams-dod/evidence.json`（worktree 内，未提交）。

- 该轴仍暗,理由:本任务只钉 codebuddy launch env 的 Agent Teams 开关，不涉及 archguard 设计轴/循环读数变化