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

- [ ] 默认臂：`CodebuddyProvider` 以无 opt-in 构造时，`CodebuddyHostDriver` 的 launch env 含 `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS='0'`，且 `PATH`/`HOME` 等原 env 键仍在。判据文件精确到文件路径，命令 exit 0。
- [ ] opt-in 臂：设置 Cloudpit opt-in（`CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1` 或任务中声明的 server setting）后，launch env 含 `='1'`；未设置时为 `'0'`。两臂不得只断言常量，必须读到 driver/provider 实际使用的 launch env。
- [ ] 所有启动路径：cold start（`startResidentSession`）、resident restore、on-demand start 使用同一个 helper；至少一个判据断言 `pendingLaunches`/`driverLaunch` 的 env 一致。
- [ ] 隔离实例实机：默认实例的 codebuddy host `/proc/<pid>/environ` 为 `=0`；opt-in 隔离实例为 `=1`；两实例都没有修改生产 :3001。
- [ ] 回归：codebuddy resident/ACP/feature 测试全绿；`npm run typecheck` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿；无新 provider-id 分支；oversize 基线不新增。
- [ ] 负控制：临时把 helper 的默认值改成 `'1'`，默认臂必须红；恢复后全绿，记录变异 diff。

## DoD

在隔离 Cloudpit 实例上真实启动一个 codebuddy resident host（不是 fake），从 `/proc/<pid>/environ` 读出 `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=0`；再用 `CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1` 启动第二个隔离实例，读出 `=1`。贴出两边的启动命令、pid、`/proc/<pid>/environ` 的相关行、server.log 片段。默认臂不得创建 team；opt-in 臂只需证明 gate 生效，不要求完成 Phase 1/2 的 team UI。生产 :3001 实例未重启、未改 env。

## Touches

- tasks/codebuddy-agent-teams-default-off.md (self)
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts (仅 launch env 传递)
- server/modules/providers/provider.registry.ts (若构造需要 deps)
- server/modules/providers/tests/codebuddy-resident-features.test.ts 或新增 codebuddy-agent-teams-gate.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs (若 fake 需要暴露 env)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)