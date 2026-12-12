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

- [x] 保存 DSH profile 前对 baseURL/model 做一次最小校验（如 /v1/models 可达且含该 model，或一次最小 prompt），失败给出可见原因，不静默保存。
- [x] 写后读回 `profile.json` 与实际生效的 patch（`llm-deepseek`/`acp` 行）一致。
- [x] live `configOptions` 到达前，UI 显示 profile 中配置的模型而非静态 `deepseek-v4-flash`；到达后以 live 为准。
- [x] 不泄露 apiKey 到 UI/日志/argv（沿用 per-host 0600 credentials 约束）。
- [x] 负控制：把 baseURL 改成不可达地址后保存必须红。

## DoD

真实 app：改一次正确/错误端点各一遍，贴写前读数、写后读回、UI 模型显示与截图。

## Evidence

Worktree `task/dsh-profile-endpoint-verify`；实现提交后 `npm run typecheck` exit 0；`tsx --test server/modules/providers/tests/dsh-settings.test.ts` → 13 pass / 0 fail。真实 app 读数落在 `docs/evidence/dsh-profile-endpoint-verify/`（shipped server entry `tsx server/index.ts` + shipped client bundle，私有 HOME/DB/端口，Playwright 走标准登录表单）。

1. 写前探针：正确端点 `http://127.0.0.1:<port>/v1` + `v4.1flash` → gateway 只收到一次 `GET /v1/models`，`Authorization: Bearer <sentinel>`，PUT 200。不可达 `http://127.0.0.1:1/v1` → PUT **502 `DSH_ENDPOINT_UNREACHABLE`**，可见原因 `The LiteLLM endpoint http://127.0.0.1:1/v1/models could not be reached. Check the base URL and that the gateway is running.`；读回 revision 与 endpoint 均未变（未静默保存）。可达但不含该 model 的 gateway → `DSH_MODEL_NOT_OFFERED`（单测臂）。
2. 写后读回：磁盘 `profile.json` 的 endpoint 与响应 profile 一致（`diskMatchesReading=true`）；`appliedPatch` = `llm-deepseek {baseURL, apiKeyEnv, models:[{id,name}]}` + `acp {provider:'deepseek-official', model:v4.1flash}`。单测把这两行与 `prepareDshAcpLaunch` 真正写出的 patch 逐字段比对，避免第二份形状自证。
3. UI 模型：无 live `configOptions` 时 `GET /api/providers/dsh/models` → `DEFAULT=v4.1flash`、label `v4.1flash`、描述 `Configured in this user’s DSH profile.`；截图里 Model ID 字段为 `v4.1flash`。生产链路为 `provider.routes.ts` 传已认证 owner id → `provider-models.service.getProviderModels` → `DshProviderModels` 回落 profile model；live `recordConfigOptions` 到达后覆盖回落（单测断言 `live-v4.1flash` 胜出）。
4. 不泄露 key：`responseContainsKey=false`、`sentinelInServerLog=false`、`sentinelInReadings=false`；key 只走 `Authorization` 请求头，凭据文件 0600（既有断言）。
5. 负控制：不可达 baseURL 的 PUT 为红（502），且磁盘 state 未变（revision + endpoint 读回一致）。

真实 app 截图与原始读数：`docs/evidence/dsh-profile-endpoint-verify/README.md`、`readings.json`、`01-chat-after-login.png`、`02-settings.png`、`03-dsh-profile-settings.png`。

该轴仍暗,理由:本次只改 DSH settings 保存前探针与读回字段，未改模块依赖/持久层结构，无 L_D/L_G 读数可记。

## Touches

- tasks/dsh-profile-endpoint-verify.md
- server/modules/providers/list/dsh/dsh-settings-service.ts
- server/modules/providers/list/dsh/dsh-settings-routes.ts
- src/modules/settings/tabs/agents-settings/sections/content/DshProfileSettingsContent.tsx
- src/modules/settings/hooks/useDshProfileSettings.ts
- server/modules/providers/tests/dsh-settings.test.ts
- docs/evidence/dsh-profile-endpoint-verify/README.md
- docs/evidence/dsh-profile-endpoint-verify/readings.json
- docs/evidence/dsh-profile-endpoint-verify/01-chat-after-login.png
- docs/evidence/dsh-profile-endpoint-verify/02-settings.png
- docs/evidence/dsh-profile-endpoint-verify/03-dsh-profile-settings.png

## Blocker

**2026-12-12T06:20:30.030Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts:   AssertionError [ERR_ASSERTION]: the frame's title must be the transcript's own newest title byte for byte (frame=null transcript="镜像延迟标题 775d1114 latency title") [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts,server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts]
- run_id：wk-prod-anchor
- session_id：bf74ee4c-7189-4ca5-a03e-13819cfb9b5a
