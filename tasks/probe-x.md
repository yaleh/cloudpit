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

- [x] 对 probe-x 运行 targeted 晋升判定时，输出 `fourArtifacts=true` 且缺失工件清单为空，证明 Proposal / AC / DoD 三段均达到内容下限
- [x] 同一判定输出 `selfTouchOk=true`，即 `## Touches` 含 `tasks/probe-x.md` 且该条目未标注 `(new)`

## DoD

在仓库根目录对 `probe-x` 跑一次 ready-pool-check 的 targeted 判定并保留 stdout：`checks.fourArtifacts` 与 `checks.selfTouchOk` 均为 `true`，且 `missingArtifacts` 为空数组；该读数即可作为晋升前闸门通过的证据。

## 验证记录

- 运行于任务 worktree 根（repo root），读取晋升前 `status: todo` 的任务体（ref `8600e3402`，即 dc8482056「todo→ready」的直接父提交）：
  `node --no-warnings <plugin>/scripts/dist/ready-pool-check.js --root <worktree> --targeted probe-x --develop 8600e3402 --json`
- 说明：不带 `--develop 8600e3402` 时，checker 按设计从 `develop` ref 读取任务（`taskReadRef: develop`），当前 develop 已含晋升提交，targeted 路径早退为 `reason: status-ready`、不输出 `checks`；改指晋升前提交即可复现培育该任务时的同一判定面。
- 读数：`targeted_promotion.status=todo`，`targeted_promotion.eligible=true`
- `checks.fourArtifacts=true`
- `checks.missingArtifacts=[]`
- `checks.selfTouchOk=true`
- `checks.touchesResolve=true`，`checks.depsReady=true`
- AC1 依据 `fourArtifacts=true` 且 `missingArtifacts=[]` 勾选；AC2 依据 `selfTouchOk=true` 勾选。

该轴仍暗,理由:本任务为晋升闸探针，未改动任何产品代码，无新增模块/依赖边，L_D/L_G 不适用。

## Touches

- tasks/probe-x.md