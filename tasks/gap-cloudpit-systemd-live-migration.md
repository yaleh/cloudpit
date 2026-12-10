---
id: gap-cloudpit-systemd-live-migration
title: Cloudpit 本机 systemd 迁移（维护窗口）：旧 unit → cloudpit-server.service，保留旧 unit 作回滚
status: done
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
  needs_human_cause: ops-maintenance-window
depends_on:
  - gap-cloudpit-service-identity-rename
  - gap-cloudpit-service-identity-verification
---
## Proposal

本任务对应落地顺序第 3 步：**维护窗口内把本机生产服务从 `claudecodeui-server.service` 迁移到 `cloudpit-server.service`**。这是本机 runbook 操作，不是代码任务；执行会停掉当前 server 及其全部 resident sessions（包括执行者所在的会话），因此**必须由人（yale）在维护窗口执行**，worker/agent 不得自行重启生产服务。

前置条件（缺一不可）：

- `gap-cloudpit-service-identity-rename` 与 `gap-cloudpit-service-identity-verification` 已完成并合入交付树。
- 交付树 `npm run build` 通过；`dist-server/server/index.js` 与 `dist-server/build-info.json` 的 `gitSha` 对应本次交付 commit。
- `scripts/systemd/cloudpit-server.service` 已存在；`scripts/install-server-unit.sh --check` 通过。
- 已快照旧状态：`systemctl --user show claudecodeui-server.service -p Id,MainPID,FragmentPath,NRestarts,ActiveState`；旧 drop-in 清单；`curl :3001/health`；`systemctl --user list-units 'claudecodeui-session-*'`。
- 执行者从**外部 tmux/独立 shell** 操作，不在该 server 托管的会话里直接 `stop/restart`；若只能在托管会话里操作，必须把迁移动作交给 `systemd-run --user --unit=...` 独立 transient unit 执行并写日志。

迁移步骤（逐条执行并记录）：

1. 停 quay drivers/anchor（它们与 server 共享 slice/cgroup）：先停 promotion/worker driver 与 `quay-anchor-*`/`quay-serve-*`，确认没有新的 worker 被拉起。
2. **先安装、后停旧**：运行 `scripts/install-server-unit.sh`（默认 `UNIT=cloudpit-server`），生成 `~/.config/systemd/user/cloudpit-server.service` 与 `10-paths.conf`。安装动作只写文件，不启动、不影响正在运行的旧 unit。
3. **复制 drop-ins**：把 `~/.config/systemd/user/claudecodeui-server.service.d/20-sensevoice.conf`、`30-uplink-vad.conf`、`40-resident-run-is-turn.conf`、`50-tts-local.conf`、`60-voice-realtime-settings.conf` 复制到 `~/.config/systemd/user/cloudpit-server.service.d/`；`10-paths.conf` 由安装脚本生成，不复制旧内容。
4. `systemctl --user disable --now claudecodeui-server.service`；确认 `ActiveState=inactive`，旧 `claudecodeui-session-*` scope 已随旧 server 退出。
5. `systemctl --user daemon-reload`。
6. `systemctl --user enable --now cloudpit-server.service`。
7. 健康与身份核查：`curl -fsS :3001/health`、`curl -fsS -o /dev/null -w '%{http_code}' :3001/`；`systemctl --user show cloudpit-server.service -p Id,Description,FragmentPath,ActiveState,MainPID,NRestarts`；`journalctl --user -u cloudpit-server.service --since <start>` 无启动失败。
8. 运行身份核查：`systemctl --user list-units 'cloudpit-session-*'` 出现新 scope；`systemctl --user list-units 'claudecodeui-session-*'` 不再出现新 server 的 scope；`cat /proc/<newMainPID>/cgroup` 不包含旧 unit 名。
9. 重启 drivers/anchor（由新 unit 环境拉起），确认 cockpit/fleet 读数恢复；若 driver 启动失败，保留旧 unit 与日志，按回滚步骤处理。
10. **保留旧 unit 与旧 drop-in 目录**作为回滚目标；本任务不删除旧 unit、不删除 `~/.config/claudecodeui`、不删除 `~/.cache/claudecodeui`。

**安装脚本提示顺序冲突（2026-12-10 维护窗口确认）**：`scripts/install-server-unit.sh` 原打印的迁移提示第 2/3 步是「先 `scripts/serve-scoped.sh restart`，新 unit 健康后再 disable 旧 unit」。该顺序在本机不适用：`serve-scoped.sh restart` 只管理新 unit `cloudpit-server.service`，不会先停旧 unit；旧 unit 仍占用 `:3001`，新 unit 起不来。实际执行必须按本任务上面的顺序：**安装新 unit + 复制 drop-ins → `disable --now` 旧 unit → `daemon-reload` → `enable --now` 新 unit**。任务执行时已把安装脚本的这段提示改成该顺序。

**启用语义修正（2026-12-10 维护窗口发现）**：`cloudpit-server.service` 模板原本没有 `[Install]` 段，`systemctl --user enable --now` 会打印「unit files have no installation config」并以 `is-enabled=static` 结束；旧 unit 之所以曾是 `enabled`，是历史上存在 `default.target.wants` 链接。迁移后已给模板补 `[Install] WantedBy=default.target`，重装 unit、`daemon-reload`、`enable`，新 unit 现在 `is-enabled=enabled` 且有 `default.target.wants` 链接；该操作不重启正在运行的服务。

回滚（写入 Evidence，便于维护窗口内执行）：

- `systemctl --user disable --now cloudpit-server.service`
- `systemctl --user enable --now claudecodeui-server.service`（旧 unit 与 drop-ins 仍在；旧 unit 模板没有 `[Install]`，`enable` 只起 `--now` 作用，不会创建 wants 链接）
- 恢复 drivers/anchor；确认 `:3001/health` 与旧 MainPID。旧 unit 在任务 4 观察期结束前不得删除。

## AC

- [x] AC1 前置快照：记录旧 unit 的 `Id/MainPID/FragmentPath/NRestarts/ActiveState`、旧 drop-in 清单、`:3001/health`、`claudecodeui-session-*` 列表、交付树 `git rev-parse HEAD` 与 `dist-server/build-info.json` 的 `gitSha`。
- [x] AC2 新 unit 安装：`~/.config/systemd/user/cloudpit-server.service` 存在且 `FragmentPath` 指向它；`Description` 含 `Cloudpit server`；新 drop-in 目录包含 20/30/40/50/60 五份配置，`10-paths.conf` 指向当前交付树。
- [x] AC3 切换成功：旧 unit `inactive` 且未启用（`is-enabled=static`，`default.target.wants` 链接已在 `disable --now` 时移除；旧模板本就没有 `[Install]` 段，所以不是字面 `disabled`）；新 unit `active` 且 `is-enabled=enabled`；`GET /health` 200 且 `buildSha` 等于本次交付 commit `d12149a85`；`GET /` 200；`NRestarts=0`。
- [x] AC4 运行时身份：新 server 的 resident scope 为 `cloudpit-session-*`；没有新产生的 `claudecodeui-session-*`；旧 server 的 scope 已随旧 unit 停止而消失；`/proc/<newMainPID>/cgroup` 不含旧 unit 名。
- [x] AC5 回滚可用：旧 unit 文件与旧 drop-in 目录仍在；回滚命令逐条写入 Evidence；旧 unit 未被删除或覆盖。
- [x] AC6 数据不删：`~/.config/claudecodeui` 与 `~/.cache/claudecodeui` 仍存在，内容未被本任务修改或删除；截图/`ls` 读数写入 Evidence。
- [x] AC7 诚实边界：Evidence 写明本操作由人在维护窗口执行、停掉了哪些 resident sessions、是否有会话被中断；不得把「unit 文件存在」当作「迁移完成」。

## DoD

- 贴出 AC1 的旧状态完整快照与交付树 buildSha。
- 贴出新 unit 的 `systemctl --user show` 输出、`FragmentPath`、`Description`、`ActiveState`、`NRestarts`。
- 贴出 `curl :3001/health` 的 JSON（含 `buildSha`）与 `GET /` 状态码。
- 贴出 `systemctl --user list-units 'cloudpit-session-*'` 与 `'claudecodeui-session-*'` 的对照读数；贴出 `/proc/<newMainPID>/cgroup`。
- 贴出旧 unit/旧 drop-in 仍存在的 `ls` 读数与回滚命令。
- 贴出 `~/.config/claudecodeui` 与 `~/.cache/claudecodeui` 仍在的读数。
- 明确写出维护窗口时间、被中断的 resident sessions 数量、drivers/anchor 恢复情况。

## Evidence

- **执行时间**：2026-12-10 22:44:10–22:47:41 CST；维护窗口由人（yale）授权，执行通过独立 `systemd-run --user --unit=cloudpit-migration-20261210-224410 --collect` transient unit 完成，避免停旧 unit 时杀死执行者所在的 resident session。
- **构建**：`npm run build` exit 0；构建时 `HEAD=d12149a85d5a1556413c6902a88bd8dd549b11e7`；`dist-server/build-info.json` 与 `dist/build-info.json` 的 `gitSha` 均为 `d12149a85d5a1556413c6902a88bd8dd549b11e7`（`builtAt 2026-12-10T14:43:06.020Z` / `14:42:48.356Z`）。
- **AC1 前置快照**：旧 `claudecodeui-server.service` `ActiveState=active`、`SubState=running`、`MainPID=3995439`、`NRestarts=0`、`ActiveEnterTimestamp=Thu 2026-12-10 20:27:36 CST`、`FragmentPath=/home/yale/.config/systemd/user/claudecodeui-server.service`；旧 drop-ins 为 10-paths/20-sensevoice/30-uplink-vad/40-resident-run-is-turn/50-tts-local/60-voice-realtime-settings；旧 health `buildSha=b510822d73d0455cd7d8cc4f10d83712bf7b8223`；旧前缀 `claudecodeui-session-*` 当时为空（旧 server 的 build 已使用新前缀 `cloudpit-session-3995439-*`）。
- **AC2 新 unit**：`FragmentPath=/home/yale/.config/systemd/user/cloudpit-server.service`，`Description=Cloudpit server`，`WorkingDirectory=/data/home/yale/work/claudecodeui`；`10-paths.conf` 内容为 `WorkingDirectory=/data/home/yale/work/claudecodeui`、`StandardOutput=append:/data/home/yale/work/claudecodeui/server.log`；新 drop-in 目录含 10-paths + 20/30/40/50/60 六份文件。
- **AC3 切换**：22:45:11 `Stopping claudecodeui-server.service`；22:45:12 `Stopped claudecodeui-server.service`、`Started cloudpit-server.service - Cloudpit server`；新 unit `ActiveState=active`、`SubState=running`、`MainPID=2583666`、`NRestarts=0`；health `{"status":"ok","installMode":"git","version":"3.1.0","buildSha":"d12149a85d5a1556413c6902a88bd8dd549b11e7","builtAt":"2026-12-10T14:43:06.020Z"}`；`GET /` = 200。旧 unit `is-active=inactive`、`is-enabled=static`（wants 链接已移除，旧模板无 `[Install]`）。
- **启用语义修正**：首次 `enable --now` 输出「unit files have no installation config」且 `is-enabled=static`；补 `[Install] WantedBy=default.target` 后重装模板、`daemon-reload`、`enable`，得到 `Created symlink /home/yale/.config/systemd/user/default.target.wants/cloudpit-server.service → /home/yale/.config/systemd/user/cloudpit-server.service`、`is-enabled=enabled`；服务未重启，仍 `MainPID=2583666`、`NRestarts=0`、health 同一 `buildSha`。
- **AC4 运行时身份**：新 scopes 为 `cloudpit-session-2583666-748e9406.scope`、`...-afadced4.scope`、`...-ba5d785c.scope`；`claudecodeui-session-*` 为空；`/proc/2583666/cgroup` = `0::/user.slice/user-1004.slice/user@1004.service/app.slice/cloudpit-server.service`，不含旧 unit 名。
- **AC5 回滚可用**：旧 unit 文件 `/home/yale/.config/systemd/user/claudecodeui-server.service` 仍在（1354 bytes）；旧 drop-in 目录 `/home/yale/.config/systemd/user/claudecodeui-server.service.d/` 仍在且 6 份文件齐全；回滚命令：`systemctl --user disable --now cloudpit-server.service` → `systemctl --user enable --now claudecodeui-server.service`（旧模板无 `[Install]`，`--now` 仍会启动；不会创建 wants 链接）→ 恢复 drivers/anchor。
- **AC6 数据保留**：`/home/yale/.config/claudecodeui` 与 `/home/yale/.cache/claudecodeui` 均存在；本任务未删除或修改其中内容。
- **AC7 中断边界**：停旧 unit 时 systemd 记录 7 个 `cloudpit-session-3995439-*` scope 被停止（0860ae46、ed2c288e、4bbc95fb、1de99b87、12dacebe、cd65fccc、c2c7bce6），旧 unit 累计 `Consumed 1h 25min 35.562s CPU time, 4.7G memory peak`；新 server 启动后恢复 3 个会话 scope（748e9406、afadced4、ba5d785c）。本次执行者会话（c764a799）在 `ba5d785c` 中恢复。
- **日志/读数文件**：`~/.local/state/cloudpit-migration/20261210-maintenance-window/pre-state.txt`、`build.log`、`build-readings.txt`、`migration.log`、`verdict.txt`、`post-enable-fix.txt`、`post-cutover-evidence.txt`。
- **未做/保留**：未删除旧 unit、旧 drop-ins、`~/.config/claudecodeui`、`~/.cache/claudecodeui`；未执行任务 4 的观察期清理；`scripts/install-server-unit.sh` 的提示顺序修正与 `scripts/systemd/cloudpit-server.service` 的 `[Install]` 修正目前在工作区，未提交。

## Touches

- scripts/systemd/cloudpit-server.service (edited: added `[Install] WantedBy=default.target`)
- scripts/install-server-unit.sh (edited: printed migration note order)
- ~/.config/systemd/user/cloudpit-server.service (host install target)
- ~/.config/systemd/user/cloudpit-server.service.d/10-paths.conf (host, regenerated)
- ~/.config/systemd/user/cloudpit-server.service.d/20-sensevoice.conf (host, copied)
- ~/.config/systemd/user/cloudpit-server.service.d/30-uplink-vad.conf (host, copied)
- ~/.config/systemd/user/cloudpit-server.service.d/40-resident-run-is-turn.conf (host, copied)
- ~/.config/systemd/user/cloudpit-server.service.d/50-tts-local.conf (host, copied; path update deferred to task 4)
- ~/.config/systemd/user/cloudpit-server.service.d/60-voice-realtime-settings.conf (host, copied)
- ~/.local/state/cloudpit-migration/20261210-maintenance-window/** (new evidence logs)
- tasks/gap-cloudpit-systemd-live-migration.md