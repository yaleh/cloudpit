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

- [ ] AC1 `node --test scripts/acceptance-instance.test.mjs` 退出 0，含一例：带 `--settings-extra <tmp.json>` 启动后，boot 读到的 settings（`GET /api/diagnostics/features` 或 boot 时写出的 settings 文件）包含 fixtureCards、entrypoints 与基础 `residentRestore.enabled=false` 的浅合并结果。
- [ ] AC2 同一测试断言：省略 `--settings-extra` 时写出的 settings 与当前实现逐字节一致（负对照：额外字段不得凭空出现）。
- [ ] AC3 同一测试断言：`systemctl --user restart <manifest unit>` 之后 `stop --state-dir` 退出 0，且该 unit 变为 inactive（`systemctl --user is-active` 非 0）。
- [ ] AC4 负控：`stop --state-dir` 对 manifest 之外的 unit 名退出非零并打印 identity-mismatch 类错误；测试断言该非零。
- [ ] AC5 新增的 `instance.json` 字段被测试读取：settings-extra 哈希与 unit 名存在；`npm run typecheck` 退出 0。

## DoD

真实操作过的实例：用隔离实例 start（带 --settings-extra）→ 读到合并后的 features/设置 → 重启同一 unit → stop 退出 0 且 unit inactive；负控（外来 unit）真实退出非零。测试与两处文档同步更新，读数（命令、exit、settings diff、module 状态）写入任务 Evidence。

## Touches

- tasks/gap-release-acceptance-settings-extra-and-stop.md
- scripts/acceptance-instance.mjs
- scripts/acceptance-instance.test.mjs
- docs/operations/isolated-acceptance-environment.md
- docs/user/screenshots.md
