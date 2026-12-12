---
id: dsh-profile-endpoint-verify
title: DSH profile 端点/模型写前校验与写后读回，避免 litellm 配置错误难定位
status: ready
labels:
  - gap
  - usability
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

12:12 用户把本地 litellm 配置写进 DSH profile（`baseURL:http://127.0.0.1:26510/v1`, `model:v4.1flash`），13 分钟后出现 120s 超时。虽然根因是客户端上限，但 profile 写入没有连通性/模型校验，排障时无法快速区分「配置错」与「长回合」。DSH 静态 fallback 是 `deepseek-v4-flash`，live `configOptions` 到达前 UI 会短暂错显模型。

## AC

- [ ] 保存 DSH profile 前对 baseURL/model 做一次最小校验（如 /v1/models 可达且含该 model，或一次最小 prompt），失败给出可见原因，不静默保存。
- [ ] 写后读回 `profile.json` 与实际生效的 patch（`llm-deepseek`/`acp` 行）一致。
- [ ] live `configOptions` 到达前，UI 显示 profile 中配置的模型而非静态 `deepseek-v4-flash`；到达后以 live 为准。
- [ ] 不泄露 apiKey 到 UI/日志/argv（沿用 per-host 0600 credentials 约束）。
- [ ] 负控制：把 baseURL 改成不可达地址后保存必须红。

## DoD

真实 app：改一次正确/错误端点各一遍，贴写前读数、写后读回、UI 模型显示与截图。

## Touches

- tasks/dsh-profile-endpoint-verify.md
- server/modules/providers/list/dsh/dsh-settings-service.ts
- server/modules/providers/list/dsh/dsh-settings-routes.ts
- src/modules/settings/tabs/agents-settings/sections/content/DshProfileSettingsContent.tsx
- src/modules/settings/hooks/useDshProfileSettings.ts
- server/modules/providers/tests/dsh-settings.test.ts
