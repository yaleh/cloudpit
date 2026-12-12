---
id: gap-cloudpit-old-unit-cleanup
title: Cloudpit 旧服务身份清理（观察一轮后）：旧 unit / local-TTS unit / 空 slice，数据根不删
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
  needs_human_cause: ops-cleanup-after-observation
depends_on:
  - gap-cloudpit-systemd-live-migration
---
## Proposal

本任务对应落地顺序第 4 步：**新 unit 稳定运行并观察一轮后，清理旧 unit、旧 local-TTS unit 和空的旧 slice**。它是本机运维清理，必须由人（yale）在新 unit 已稳定后执行；worker/agent 不得自行删除生产 unit。

前置条件：

- `gap-cloudpit-systemd-live-migration` 已完成，`cloudpit-server.service` 为 active/enabled，`GET /health` 与 `GET /` 正常。
- 观察窗已满足：至少 **24 小时**，且期间覆盖一次正常重启或健康巡查；`NRestarts` 无异常增长，`journalctl --user -u cloudpit-server.service` 无重复启动失败。
- 已确认 `~/.config/cloudpit`（新配置根）与 `~/.config/cloudpit/server.settings.json` 正在被使用；`~/.config/claudecodeui` 仍可能被 reply-suggestions/voice-realtime 的兼容读取使用。
- 已确认 `~/.cache/cloudpit/tts` 是否存在；若任务 1 只做了「新路径优先、旧路径回退」，旧 `~/.cache/claudecodeui/tts` 可能仍被读取，不能删。

清理范围：

1. **旧 server unit**：先备份 `~/.config/systemd/user/claudecodeui-server.service` 与整个 `claudecodeui-server.service.d/` 到 `~/.local/state/cloudpit-migration-backup/<timestamp>/`（保留一个完整周期），再 `systemctl --user disable claudecodeui-server.service`（若仍 enabled）、删除 unit 文件与 drop-in 目录、`daemon-reload`；确认 `systemctl --user list-unit-files` 不再列出旧 unit。
2. **旧 local-TTS unit**：`claudecodeui-local-tts.service` 当前为 disabled。若仍在用，改名为 `cloudpit-local-tts.service`（安装新 unit、`daemon-reload`、按需 enable），再删除旧 unit；若已不再使用，直接删除旧 unit。两种路径都必须在 Evidence 写明依据。
3. **空的旧 slice**：检查 `cloudcli-resident.slice`（旧 hardcode 名）与 `claudecodeui.slice`（按开发目录 basename 生成）。只有在 `systemctl --user list-units` 无活动 scope、`/proc/*/cgroup` 无引用、且没有脚本会重新创建时才删除对应 unit 文件；若开发目录仍叫 `claudecodeui`，`claudecodeui.slice` 保留并记录原因（它会被 `start-drivers-scoped.sh` 重新创建）。
4. **明确不删**：`~/.config/claudecodeui`、`~/.cache/claudecodeui`、`~/.cloudcli` 及其中任何用户数据/配置/模型缓存；本任务只清理 systemd unit 文件与空 slice，不清理数据根。
5. **文档收尾**：确认当前运维文档不再把旧 unit 写成生产入口；如需记录迁移完成，写进 `docs/operations/process-isolation-and-memory-caps.md` 的迁移注记，并把旧 unit 备份路径写进 Evidence。

回滚：

- 从 `~/.local/state/cloudpit-migration-backup/<timestamp>/` 恢复旧 unit 与 drop-ins，`daemon-reload`，在维护窗口内可回退到旧 unit；备份至少保留一个完整观察周期后再删。

## AC

- [x] AC1 观察窗证据：`systemctl --user show cloudpit-server.service -p ActiveState,NRestarts,ActiveEnterTimestamp` 与 `journalctl --user -u cloudpit-server.service --since <migration+24h>` 证明观察期内无异常重启；`GET /health` 200。
- [x] AC2 旧 unit 备份：`~/.local/state/cloudpit-migration-backup/<timestamp>/` 含旧 unit 文件与 5 份 drop-in；`tar -tf` 列表写入 Evidence。
- [x] AC3 旧 unit 清理：旧 `claudecodeui-server.service` 与 drop-in 目录已删除；`systemctl --user list-unit-files | grep claudecodeui-server` 为空；`daemon-reload` 后新 unit 仍 active。
- [x] AC4 local-TTS：旧 `claudecodeui-local-tts.service` 已删除；若仍在用，`cloudpit-local-tts.service` 存在且状态符合预期；Evidence 写明「改名」或「不再使用」的依据。
- [x] AC5 旧 slice：`cloudcli-resident.slice` 已无活动 scope 且被删除/停用；`claudecodeui.slice` 若仍被开发目录使用则保留并写明原因，否则删除；删除前记录 `list-units` 与 cgroup 读数为空。
- [x] AC6 数据保留：`~/.config/claudecodeui`、`~/.cache/claudecodeui`、`~/.cloudcli` 仍存在；`ls`/`du` 读数写入 Evidence；本任务没有删除任何用户数据。
- [x] AC7 文档一致：当前运维文档不再把 `claudecodeui-server.service` 写成生产入口；`grep` 读数写入 Evidence；保留的旧名均标注为 legacy/upstream。
- [x] AC8 回滚可用：备份目录与恢复命令写入 Evidence；备份至少保留到本任务完成后一个完整观察周期。

## DoD

- 贴出观察窗读数：`ActiveState`、`NRestarts`、`ActiveEnterTimestamp`、`journalctl` 关键行、`/health`。
- 贴出备份目录 `tar -tf` 列表与旧 unit/drop-in 文件内容摘要。
- 贴出旧 unit 删除后的 `systemctl --user list-unit-files`、`list-units` 读数；新 unit 仍 active 的读数。
- 贴出 local-TTS 的处置依据与 `list-unit-files` 读数。
- 贴出 `cloudcli-resident.slice` / `claudecodeui.slice` 的删除或保留依据、活动 scope 与 cgroup 读数。
- 贴出 `~/.config/claudecodeui`、`~/.cache/claudecodeui`、`~/.cloudcli` 仍存在的 `ls`/`du` 读数。
- 贴出当前文档 grep 读数与备份/回滚命令。
- 明确写出：本任务只清理 systemd unit 与空 slice，未删除任何用户数据。


## Verification record（2026-12-12，human ops，yale 授权）

**执行窗口**：2026-12-12 10:57–10:59 CST。观察窗自 2026-12-11 09:39:26 CST 起约 25h20m。

### AC1 观察窗
- `systemctl --user show cloudpit-server.service -p ActiveState -p SubState -p UnitFileState -p NRestarts -p ActiveEnterTimestamp` → `ActiveState=active, SubState=running, UnitFileState=enabled, NRestarts=0, ActiveEnterTimestamp=Fri 2026-12-11 09:39:26 CST`
- `journalctl --user -u cloudpit-server.service --since '2026-12-11 09:39:00'` → 0 行匹配 `Failed|failed|Main process exited|Scheduled restart`；窗口内最后一次 `Started` = 2026-12-11 09:39:26
- `GET /health` → 200

### AC2 备份
- 备份根：`~/.local/state/cloudpit-migration-backup/20261212-105750`
- `tar -tzf units-backup.tar.gz`：
```
claudecodeui-server.service
claudecodeui-server.service.d/
claudecodeui-server.service.d/10-paths.conf
claudecodeui-server.service.d/20-sensevoice.conf
claudecodeui-server.service.d/30-uplink-vad.conf
claudecodeui-server.service.d/40-resident-run-is-turn.conf
claudecodeui-server.service.d/50-tts-local.conf
claudecodeui-server.service.d/60-voice-realtime-settings.conf
claudecodeui-local-tts.service
claudecodeui.slice
```
- 实测 drop-in 为 **6 份**（任务正文写 5 份，漏了 `10-paths.conf`；备份与删除都覆盖了 6 份）
- `manifest.sha256` 记录上述 9 个文件的 SHA；`README-rollback.txt` 记录恢复命令

### AC3 旧 server unit
- 删除前：`active=inactive`、`enabled=static`（static ⇒ 不能也不需要 `disable`）
- 已删除 `~/.config/systemd/user/claudecodeui-server.service` 与整个 `claudecodeui-server.service.d/`；随后 `systemctl --user daemon-reload` + `reset-failed`
- `systemctl --user list-unit-files | grep -E 'claudecodeui-server|claudecodeui-local-tts'` → 空
- `cloudpit-server.service` 仍 `active/running`，`/health` 200；未重启，`NRestarts` 保持 0

### AC4 local-TTS
- 删除前：`inactive`、`disabled`；端口 18801 未监听；无 `local-tts` / `server.cjs` 进程
- 当前 server 使用**进程内** local TTS：运行环境 `VOICE_REALTIME_TTS_LOCAL=1`、`VOICE_REALTIME_TTS_LOCAL_DIR=/data/home/yale/.cache/claudecodeui/tts/kokoro-multi-lang-v1_1`、`VOICE_REALTIME_TTS_LOCAL_SID=3`；实现为 `server/modules/voice-realtime/voice-realtime-tts-local.ts` 的 `createLocalVoiceRealtimeTtsSeam`，不依赖旧 loopback 18801 服务
- 结论：**不再使用** ⇒ 直接删除旧 unit；未创建 `cloudpit-local-tts.service`（该文件本就不存在）

### AC5 slice
- `cloudcli-resident.slice`：无 unit 文件（transient），但 `list-units --all` 显示 `loaded/active`，`/proc/*/cgroup` 命中 **35** 个引用 ⇒ 仍在使用，⛔ 未删除
- `claudecodeui.slice`：文件存在，`ActiveState=active`，`MemoryHigh=51539607552`、`MemoryMax=68719476736`；开发目录仍名 `claudecodeui`，`start-drivers-scoped.sh` 会重建 ⇒ 保留并记录原因
- 未删除或停用任何 slice

### AC6 数据保留
- `~/.config/claudecodeui` 12K；`~/.cache/claudecodeui` 756M；`~/.cloudcli` 241M；三者均存在
- 本任务只删 systemd unit 文件（旧 server unit、drop-in 目录、旧 local-TTS unit），未删除任何用户数据/配置/模型缓存

### AC7 文档
- `grep -rn 'claudecodeui-server' docs/operations/` → 仅 2 处，且均为 legacy/migration 标注：
  - `isolated-acceptance-environment.md:129`：未迁移宿主在维护窗口前的显式回退说明
  - `process-isolation-and-memory-caps.md:678`：「Legacy readings … current names are `cloudpit-server.service` …」
- 当前生产入口在文档中均为 `cloudpit-server.service`（`ACCEPTANCE_PRODUCTION_UNIT=cloudpit-server.service` 等）
- 未改文档（无需改），未产生产品代码提交

### AC8 回滚
- 备份目录保留；`README-rollback.txt` 记录：
```
cp -a unit-files/claudecodeui-server.service ~/.config/systemd/user/
cp -a unit-files/claudecodeui-server.service.d ~/.config/systemd/user/
cp -a unit-files/claudecodeui-local-tts.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user start claudecodeui-server.service   # 仅在有意回滚 server 入口时
```
- 备份至少保留一个完整观察周期后再删

**残差**：`cloudpit-server.service.d/40-resident-run-is-turn.conf` 的注释里仍有一句旧重启名 `systemctl --user restart claudecodeui-server`（纯注释、不影响运行）；该文件不在本任务声明的 host Touches 内，未改，如需可另立一条文案清理。

## Touches

- ~/.config/systemd/user/claudecodeui-server.service (backup then remove)
- ~/.config/systemd/user/claudecodeui-server.service.d/20-sensevoice.conf (backup then remove)
- ~/.config/systemd/user/claudecodeui-server.service.d/30-uplink-vad.conf (backup then remove)
- ~/.config/systemd/user/claudecodeui-server.service.d/40-resident-run-is-turn.conf (backup then remove)
- ~/.config/systemd/user/claudecodeui-server.service.d/50-tts-local.conf (backup then remove)
- ~/.config/systemd/user/claudecodeui-server.service.d/60-voice-realtime-settings.conf (backup then remove)
- ~/.config/systemd/user/claudecodeui-local-tts.service (remove or rename source)
- ~/.config/systemd/user/cloudpit-local-tts.service (new, only if renaming)
- ~/.config/systemd/user/claudecodeui.slice (remove only if unused)
- ~/.config/systemd/user/cloudcli-resident.slice (remove only if unused)
- ~/.local/state/cloudpit-migration-backup/** (new backup root)
- docs/operations/process-isolation-and-memory-caps.md (migration note, if needed)
- tasks/gap-cloudpit-old-unit-cleanup.md