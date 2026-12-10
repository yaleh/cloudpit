---
id: agy-route-aware-model-fallback
title: agy 静态模型兜底改为 route-aware 或 fail closed：official OAuth 与 gateway 不能共用
  gateway-only 的 AGY_PREDEFINED_MODELS，未验证 id 不再交给 set_model
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - agy-permission-mode-effective
---
## Proposal

现状：`AGY_PREDEFINED_MODELS` 已从过期的 `gemini-4-hydrogen-{high,xhigh,medium,low}` 收敛为 gateway 路由的两个 builtin：

```ts
OPTIONS: [
  { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Medium)' },
  { value: 'gemini-4-neon', label: 'Gemini 4 Neon (High)' },
],
DEFAULT: 'gemini-4-hydrogen',
```

但这张表是 **route-dependent** 的：`agy-builtin-models.ts` 的注释和 `gap-agy-builtin-model-catalog-stale` 的 evidence 都承认，official OAuth 路由公布的是另一组 tier-suffixed id，并对 `gemini-4-hydrogen`/`neon` 回 `-32602 Unknown model ID`；gateway 路由才接受这两个 id。该常量只在 `listModels()` 抛错/超时/回空时生效（`agy-models.provider.ts` 的 `discover()`），所以一旦在 official 路由上 discovery 失败，它会交给 picker / `set_model` 一组必然被拒的 id。`src/modules/chat-session/hooks/providerFallbacks.ts` 的 `FALLBACK_DEFAULT_MODEL.agy = 'gemini-4-hydrogen'` 是同一机制的第二个触点。

本任务把兜底改成 route-aware，或在无法判定 route 时 fail closed：不提供静态 id，明确显示 catalog 不可用，保留会话当前模型；绝不再把未验证的 id 交给 `session/set_model`。

<!-- dedup-ref -->
- 与 `gap-agy-builtin-model-catalog-stale`（done）不同：那条修的是“gateway 路由的静态表不要过期”；本条修的是“official/gateway 两个路由不能共用一张静态表”。
- 与 `gap-agy-turn-model-authoritative-resolution` / `gap-agy-stale-profile-model-repair`（done）不同：那两条在 turn 时校验/修复已选模型；本条决定“没有 live catalog 时是否应该给静态清单”。
- 与 `codebuddy-resident-apply-selection` 的 model_fallback 不同：那条是 codebuddy 的 advertised-list 回退；本条是 agy 的 static fallback 路由选择。

## AC

- [ ] 路由判定臂：`agyDefaultBuiltinModel()` / fallback 选择能读到当前 service profile 是 `google-official` 还是 gateway；测试用注入的 profile 分别驱动，断言 official 与 gateway 得到不同的 fallback（或 official fail closed）。
- [ ] official 路由 + discovery 失败臂：`getSupportedModels()` 不返回 gateway-only 的 `gemini-4-hydrogen`/`gemini-4-neon` 作为可选项；若没有当次 official route 的实测捕获，则返回空 OPTIONS + 可见 `catalog-unavailable` 状态（不得伪造一个 id）。断言 `session/set_model` 不会收到被 official 路由拒绝的 id。
- [ ] gateway 路由回归臂：现有两个 builtin 仍在 OPTIONS 中，`DEFAULT` 仍被 live gateway `set_model` 接受；`gap-agy-builtin-model-catalog-stale` 的 `agy-builtin-models.test.ts` 仍绿。
- [ ] 前端 fallback 臂：`FALLBACK_DEFAULT_MODEL.agy` 不再无条件写 `'gemini-4-hydrogen'`；无 live catalog 时不把未验证 id 带进建会话请求，或按当前 route 选择；测试断言 official/gateway 两臂不同。
- [ ] `agyDefaultBuiltinModel` 的 legacy/custom id 归一臂：unknown id 在 official 路由不得落到 gateway-only builtin；在 gateway 路由仍可落到 `gemini-4-hydrogen`。
- [ ] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-builtin-models.test.ts server/modules/providers/tests/agy-model-catalog.test.ts server/modules/providers/tests/agy-turn-model-advertisement.test.ts` exit 0；`agy-resident-acp` / `agy-profile-launch-restore` / `architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [ ] 负控制：让 official 路由仍返回 gateway-only 静态表，AC2 必须红；恢复后全绿。

## DoD

真实 agy：在 official OAuth 路由上让 `listModels()` 失败（例如私有 PATH 不含 agy，或注入超时），建一个 agy 会话；页面模型选择器必须显示 catalog 不可用/空白而不是 gateway-only 的两个 id，且第一次发送不会出现 `-32602 Unknown model ID` 的模型失败。再在 gateway profile 上重复一次，两个 builtin 仍可选且 `set_model` 回 `{}`。把 `agy models` 捕获、`set_model` 探针、页面截图贴进 Evidence。若 official route 当次捕获不可得，记录 fail-closed 的页面读数，不得声称已支持 official 静态目录。

## Touches

- tasks/agy-route-aware-model-fallback.md (self)
- server/modules/providers/list/agy/host/agy-builtin-models.ts
- server/modules/providers/list/agy/host/agy-resident-launch.ts
- server/modules/providers/list/agy/agy-models.provider.ts
- src/modules/chat-session/hooks/providerFallbacks.ts
- server/modules/providers/tests/agy-builtin-models.test.ts
- server/modules/providers/tests/agy-model-catalog.test.ts
- server/modules/providers/tests/agy-turn-model-advertisement.test.ts
- server/modules/providers/tests/agy-route-fallback.test.ts (new)
- docs/evidence/agy-models-catalog/README.md
- scripts/suite-duration-baseline.tsv
