---
id: docs-admin-reference
title: 编写 8 篇运维与参考文档并用真实命令验证
status: ready
labels:
  - docs
  - feature
  - ops
parent: null
children: []
extra: {}
depends_on:
  - docs-index
goal_ac: AC-526
---
## Proposal

README 的 Quick Start 只覆盖安装；自托管者需要部署、鉴权、数据/备份、诊断、升级与配置/Provider/API 参考。现有 `docs/operations/` 混有一次性实验记录，不能直接当运维文档。本任务写 8 篇稳定页面，每篇至少一条命令/路由在隔离实例上真实执行，并把错误命令作为负控。

## Plan

1. 读 `docs/operations/`、`.env.example`、`server/index.ts`、`server/modules/providers/provider.registry.ts`、`src/modules/settings`，提取真实配置与路由。
2. 写 5 篇 admin：deployment、auth-and-access、data-and-backup、diagnostics、upgrading。
3. 写 3 篇 reference：configuration（环境变量/设置文件）、providers（7 Provider 能力矩阵）、api（REST/WS 入口）。
4. 在隔离实例上执行每篇至少一条命令/路由；错误命令作负控，记录退出码与错误文本。
5. 在 `docs/README.md` 的 admin/reference 组链接全部 8 页；跑链接检查。

## AC

- [ ] AC1：8 篇文件存在；`node -e` 文件检查退出 0；全部从 `docs/README.md` 链接。
- [ ] AC2：`reference/configuration` 的环境变量表与 `.env.example` 对齐；`reference/providers` 与 provider registry / capability service 实读一致。
- [ ] AC3：每篇至少 1 条命令或路由在隔离实例上真实执行，退出码/响应入 Notes；错误命令负控会失败。
- [ ] AC4：部署页从空环境走到登录页；数据页列出真实目录、备份与迁移边界；诊断页指向真实日志抽屉/健康端点。
- [ ] AC5：相对链接 0 死链；`git diff --name-only` 只列 8 个页面 + 任务文件。

## DoD

- 文档中的命令可复制执行；没有“应该/大概”的占位。
- 不泄露真实主机路径、token、JWT secret；示例值明确标注为占位。
- 不在本任务翻译正文。

## Touches

- docs/admin/deployment.md (new)
- docs/admin/auth-and-access.md (new)
- docs/admin/data-and-backup.md (new)
- docs/admin/diagnostics.md (new)
- docs/admin/upgrading.md (new)
- docs/reference/configuration.md (new)
- docs/reference/providers.md (new)
- docs/reference/api.md (new)
- tasks/docs-admin-reference.md

## Notes

- 现有 `docs/operations/isolated-acceptance-environment.md` 可作为“如何安全试跑”的参考，但本任务不重复其一次性证据。
- 路径引用使用相对链接；不引入外部文档站。
