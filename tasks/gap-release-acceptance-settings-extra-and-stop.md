---
id: gap-release-acceptance-settings-extra-and-stop
title: 隔离实例 start 支持 --settings-extra，stop 容忍同 unit 重启
status: ready
labels:
  - gap
  - defect
  - P1
parent: null
children: []
extra:
  schema: execution
  priority: P1
---
## Proposal

`scripts/acceptance-instance.mjs:1377` 在每次 `start` 时把 `SERVER_SETTINGS_PATH` 重写为 `{residentRestore:{enabled:false}}`，因此截图运行必须在 start 之后手工把 `cockpit.fixtureCards` 与 `quay.entrypoints` 写进该文件，再 `systemctl --user restart` 这个 transient unit。重启后 `scripts/acceptance-instance.mjs:1745` 以 identity-mismatch 拒绝 `stop --state-dir`（procStart/invocationId 已变），文档化的采集流程无法停掉自己启动的实例。

Proposal：新增 `--settings-extra <absolute-json>`（0600、schema 校验的浅合并），在隔离写之后、boot 之前写入，并在 instance.json 记录其规范化哈希；让 stop 接受同名 unit 的重启（或提供仅限 manifest unit 的 `--force`），仍拒绝不同 unit。

<!-- dedup-ref --> 机制去重：开放任务（todo/ready/needs-human 共 6 个）无一涉及 acceptance-instance 的 settings 注入或 stop identity；`gap-ac540-final-acceptance-docs-wip-typecheck`（needs-human）只读引用 capture 脚本，机制是 TS7006 WIP，不同。独立立案。

## Plan

1. `scripts/acceptance-instance.mjs`：解析并校验 `--settings-extra`（绝对路径、JSON、匹配 settings schema 的浅合并；文件写 0600），在 `:1377` 的隔离写之后、boot 之前合并写入；把额外设置的规范化哈希写进 `instance.json`。
2. stop 识别：`instance.json` 记录 unit 名；`stop --state-dir` 在 procStart/invocationId 变化但 unit 名相同（同 unit 重启）时继续并重建当前身份；不同 unit 名或不同 state-dir 仍以 identity-mismatch 失败。可选 `--force` 仅限 manifest unit。
3. `scripts/acceptance-instance.test.mjs`：覆盖 (a) 合并生效、(b) 省略 flag 时逐字节不变、(c) 重启后 stop 退出 0 且 unit inactive、(d) 外来 unit 负控非零。
4. 文档：`docs/operations/isolated-acceptance-environment.md` 与 `docs/user/screenshots.md` 记录 `--settings-extra`、重启后 stop 的行为与边界。

## AC

- [x] AC1 `node --test scripts/acceptance-instance.test.mjs` 退出 0，含一例：带 `--settings-extra <tmp.json>` 启动后，boot 读到的 settings（`GET /api/diagnostics/features` 或 boot 时写出的 settings 文件）包含 fixtureCards、entrypoints 与基础 `residentRestore.enabled=false` 的浅合并结果。
- [x] AC2 同一测试断言：省略 `--settings-extra` 时写出的 settings 与当前实现逐字节一致（负对照：额外字段不得凭空出现）。
- [x] AC3 同一测试断言：`systemctl --user restart <manifest unit>` 之后 `stop --state-dir` 退出 0，且该 unit 变为 inactive（`systemctl --user is-active` 非 0）。
- [x] AC4 负控：`stop --state-dir` 对 manifest 之外的 unit 名退出非零并打印 identity-mismatch 类错误；测试断言该非零。
- [x] AC5 新增的 `instance.json` 字段被测试读取：settings-extra 哈希与 unit 名存在；`npm run typecheck` 退出 0。

## DoD

真实操作过的实例：用隔离实例 start（带 --settings-extra）→ 读到合并后的 features/设置 → 重启同一 unit → stop 退出 0 且 unit inactive；负控（外来 unit）真实退出非零。测试与两处文档同步更新，读数（命令、exit、settings diff、module 状态）写入任务 Evidence。

## Evidence

真实实例 DoD（worktree HEAD `62abec21cb66e81cbad0a5b7fe82f8669f6b5085`，state 在 worktree 的 `tmp/dod-settings-extra/state`）：

- 单测：`node --test scripts/acceptance-instance.test.mjs` → exit 0，19/19 pass（含新增 AC1/AC2/AC3/AC4/AC5 用例）。
- 类型检查：`npm run typecheck` → exit 0（root + server + scripts 三段 tsc）。
- start（带 extra）：`node scripts/acceptance-instance.mjs start --worktree <WT> --state-dir <WT>/tmp/dod-settings-extra/state --candidate 62abec2… --settings-extra <abs 0600 json>` → exit 0；unit `cloudpit-acceptance-91103a6422b98b51.service`；MainPID 3558641，InvocationID `39678220ad8b4888bedb83609d00d155`。
- 合并后的 settings 文件（`<state>/home/.config/cloudpit/server.settings.json`，mode 0600）：`{"residentRestore":{"enabled":false},"cockpit":{"enabled":true,"fixtureCards":true},"quay":{"entrypoints":{"/tmp/demo-project":"/opt/quay/bin/quay"}}}`（浅合并；`residentRestore.enabled` 合并后仍为 false）。
- boot 读到的 features：`GET /api/settings/features`（fixture 登录 token）→ 200 `{"cockpit":{"enabled":true}}`。
- `instance.json`：`unit` 与 `settingsExtra:{path,sha256:"570b5999cb5f5ad9a61a8b74b2af8f5dda2e672bfb81e614ba26ddca5e1d6b5b",keys:["cockpit","quay"]}` 存在；sha256 等于 extra 文档的规范化（key 排序）哈希。
- 同 unit 重启：`systemctl --user restart cloudpit-acceptance-91103a6422b98b51` → exit 0；身份变化 MainPID 3558641→3626415，InvocationID `39678220…`→`8e60d3ad…`。
- 重启后 stop：`node scripts/acceptance-instance.mjs stop --state-dir <state> --json` → exit 0，`state:"stopped"`，residuals 全 0；`systemctl --user is-active <unit>` → exit 4（`inactive`）；manifest 记录 `restartObserved.changed=["invocationId","mainPid","procStart"]`。
- 负控（外来 unit）：把 manifest 的 `unit` 临时改成 `cloudpit-server.service`（先备份、后恢复）→ stop exit 1 `{"ok":false,"error":"unit-not-owned","message":"refusing to stop cloudpit-server.service: only cloudpit-acceptance-91103a6422b98b51 is owned …"}`；真实实例保持 `active`（未被 signal）。

ADR-007 dark axis:
该轴仍暗,理由:本任务只改 scripts/ 验收工具与两处文档，不新增 server/shared 模块依赖边，未产生可读的 L_D/L_G 数值。

## Touches

- tasks/gap-release-acceptance-settings-extra-and-stop.md
- scripts/acceptance-instance.mjs
- scripts/acceptance-instance.test.mjs
- docs/operations/isolated-acceptance-environment.md
- docs/user/screenshots.md
