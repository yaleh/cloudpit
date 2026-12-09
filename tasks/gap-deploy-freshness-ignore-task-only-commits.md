---
id: gap-deploy-freshness-ignore-task-only-commits
title: 部署 freshness 将 task-only commits 误判为 STALE
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

`check-deploy-freshness.mjs` 当前在 build SHA 是 ref 祖先时用 `git rev-list --count <build>..<ref>` 计数，并只要计数非零就返回 `STALE`。这把 `tasks/*.md` 等 Quay 任务记录提交也当作部署代码落后：已观测到 HEAD 比 build 多 8 个提交，但 `git diff <build>..HEAD -- server/ src/ scripts/ package.json` 为空，导致无运行时代码变化仍误报 STALE。调整 freshness 语义为比较部署相关文件变化，而不是提交数量：仅任务记录或其它非部署输入的提交不应使构建过期；服务端、前端、构建脚本及其明确纳入的部署输入变化仍须判 STALE。保留 FRESH、DIVERGED、UNKNOWN/UNREACHABLE 既有边界。

## AC

- [x] 用隔离的临时 git 仓库或等价可控 fixture 构造 build SHA 到 ref 之间仅含任务文件变更的提交；运行 `check-deploy-freshness.mjs` 的可测试路径时结果为 FRESH（exit 0），而非仅仅因为提交数非零报 STALE。
- [x] 在同一 fixture 的 build SHA 与 ref 之间加入 `server/` 或 `src/` 运行时代码改动；结果仍为 STALE（exit 1），机器 JSON 的 `behindBy`/变化说明与实际部署相关变化一致且可读。
- [x] 对仅修改 `tasks/*.md` 后再修改部署相关文件、以及仅修改部署相关文件两种历史均验证判定正确；新增测试不得依赖当前 checkout 的 HEAD、线上服务或固定提交数。
- [x] 运行 freshness 检查器对应的定向测试及 `node --check scripts/check-deploy-freshness.mjs`，全部退出 0；已有 CLI 的文本输出、`--json` 格式和 DIVERGED/UNKNOWN 分支保持兼容。

## DoD

真实落点是 `scripts/check-deploy-freshness.mjs` 的部署输入判定逻辑由“祖先提交数”改为可审计的部署相关文件变化判定，并用隔离 git 历史实际驱动同一检查器路径。记录 task-only 变化返回 FRESH、代码变化返回 STALE 的 JSON/exit code；不通过修改任务/文件列表来使单个既有案例变绿，也不触碰重启或自动部署行为。

## Touches

- tasks/gap-deploy-freshness-ignore-task-only-commits.md (self-touch)
- scripts/check-deploy-freshness.mjs
- scripts/check-deploy-freshness.test.mjs

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只改部署 freshness 检测脚本及其定向测试，不新增或搬动模块/import 边，架构轴无新读数可采。
