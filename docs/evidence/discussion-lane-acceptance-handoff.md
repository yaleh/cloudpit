# 讨论 lane 人工验收候选 handoff

> 本文件只做交接，不构成人工通过。`docs/evidence/discussion-lane-human-acceptance.json`
> 仍由用户在实际使用后亲自写入；执行者不得预填或代写。

## 为什么需要这份 recipe

隔离验收候选要真的发送一个讨论回合，就必须有一个可用的 provider。此前 `--fixture-model`
只写进 fixture transcript，scanner 创建的 session 行 `sessions.model` 仍是 `NULL`；讨论创建后
`launch.model` 为空，provider 回落 `claude-opus-5-5`，本地 gateway 以 `Invalid model name` 400
拒绝。现在 `--fixture-model` 同时写 transcript 的 assistant 行与 fixture session 行，`launch.model`
直接取到显式模型。

`launch.model` 的读取链（产品代码，不是本 harness 的假设）：

- `server/modules/discussions/discussion.routes.ts` — `resolveSourceSession()` 返回 `model: row.model`
- `server/modules/discussions/discussion-lane.service.ts` — 把 `record.model` 编进 launch

## 启动隔离候选

前提：

- state dir 必须放在 worktree 内（本仓的 node_modules 解析与清理都跟随 worktree）；
  例如 `<worktree>/tmp/acceptance-state`。
- provider env file 必须是**绝对路径**且 mode `0600`。只允许三个键：
  `ANTHROPIC_BASE_URL`、`ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`。
  文件里的值是凭据，**不得**写进实例 manifest、证据或 handoff。
- 模型 token 必须满足 `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`（单个不透明 token，不是命令/路径）。

```bash
WT=<worktree 绝对路径>
STATE="$WT/tmp/acceptance-state"
CANDIDATE="$(git -C "$WT" rev-parse HEAD)"

# 1) 写 provider env file（示例只列键名；值从自己的密钥来源读取，命令历史里不要出现值）
umask 077
printf 'ANTHROPIC_BASE_URL=%s\n' 'http://127.0.0.1:26510/' > "$HOME/.acceptance-provider.env"
# 如有需要：
# printf 'ANTHROPIC_AUTH_TOKEN=%s\n' "$(cat <token 来源>)" >> "$HOME/.acceptance-provider.env"
chmod 600 "$HOME/.acceptance-provider.env"

# 2) 起候选；--fixture-model 会同时写 transcript 与 session 行
node scripts/acceptance-instance.mjs start \
  --worktree "$WT" \
  --state-dir "$STATE" \
  --candidate "$CANDIDATE" \
  --fixture-model v4.1flash-anthropic \
  --provider-env-file "$HOME/.acceptance-provider.env" \
  --json
```

读回（`$STATE/instance.json`）：

- `fixture.model` 必须是 `v4.1flash-anthropic`；
- `fixture.sessionId` 对应的 `sessions.model` 必须是同一个值，而不是 `NULL`；
- `providerEnv` 只有 `{ "variables": [...], "endpoint": "…" }`，任何凭据值都不出现。

可直接用只读 SQL 复核 session 行（数据库路径 `<state>/cloudpit/auth.db`）：

```bash
sqlite3 "$STATE/cloudpit/auth.db" \
  "select session_id, model from sessions where session_id = '<instance.json 的 fixture.sessionId>';"
```

之后从隔离实例打开 fixture 项目 → fixture 会话，使用「开始讨论」入口。讨论创建后，
`launch.model` 应等于 `v4.1flash-anthropic`；发送回合由本地 gateway 接受，不再出现
`Invalid model name`。

## 停止与清理

```bash
node scripts/acceptance-instance.mjs stop --state-dir "$STATE" --json
```

`stop` 只按 manifest 记录的 unit/invocation/pid 身份停止；返回的 residuals 必须全为 0。
`stop` 是幂等的：重复调用成功且 `idempotent: true`。

## 边界

- 不停止、不复用旧实例端口 `30723` / `30724` / `20045`；验收端口由脚本挑选或显式 `--port`，
  冲突会以命名失败退出，绝不回落到生产配置。
- 不在证据里写任何 key/token/密码；只记录变量名与 endpoint。
- 本 handoff 只记录可复跑步骤，不是人工验收通过记录。
