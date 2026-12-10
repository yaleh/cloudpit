---
id: probe-x
title: probe
status: ready
labels: []
parent: null
children: []
extra: {}
---
## Proposal

`probe-x` 是 todo→ready 晋升闸（ready-pool-check）的探针任务：它以最小的自足任务体声明四类工件（Proposal、AC、DoD 与 Touches），用于验证「工件齐全且自带 self-touch 的任务可被机械晋升」这一路径本身。

## AC

- [ ] 对 probe-x 运行 targeted 晋升判定时，输出 `fourArtifacts=true` 且缺失工件清单为空，证明 Proposal / AC / DoD 三段均达到内容下限
- [ ] 同一判定输出 `selfTouchOk=true`，即 `## Touches` 含 `tasks/probe-x.md` 且该条目未标注 `(new)`

## DoD

在仓库根目录对 `probe-x` 跑一次 ready-pool-check 的 targeted 判定并保留 stdout：`checks.fourArtifacts` 与 `checks.selfTouchOk` 均为 `true`，且 `missingArtifacts` 为空数组；该读数即可作为晋升前闸门通过的证据。

## Touches

- tasks/probe-x.md
