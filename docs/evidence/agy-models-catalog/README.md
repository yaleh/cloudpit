# agy model catalog — route-aware static fallback

Task: `agy-route-aware-model-fallback`
Measured: 2026-12-11 (agy 1.5.28, `/home/yale/.local/bin/agy`)
Route under test: **Google Official OAuth** (ambient env, no gateway variables) and the configured
**gateway** service profile (`tokyo-alpha`, `http://127.0.0.1:26510`, wire protocol `openai`).

## The fact this directory had to split

`AGY_PREDEFINED_MODELS` (`server/modules/providers/list/agy/host/agy-builtin-models.ts`) was measured
on ONE route: the gateway. This directory used to hold a single capture and a single
`set_model` probe, which made the table look universal. It is not:

| Route | Advertised catalog | `gemini-4-hydrogen` | `gemini-4-neon` |
| --- | --- | --- | --- |
| Google Official OAuth | four `gemini-4-hydrogen-{high,xhigh,medium,low}` tiers | accepted (undocumented alias) | **`-32602 Unknown model ID`** |
| Gateway (`tokyo-alpha`) | 21 rows; the two unsuffixed Gemini builtins | `{}` | `{}` |

A static fallback is only trustworthy for the route it was measured on. Serving the gateway table
on the official route handed the picker (and the resident turn resolver) at least one id the live
official session refuses. The fix makes the fallback **route-scoped**: the official route serves an
**empty catalog** and reports `catalog-unavailable`; the gateway route keeps the measured table. The
live advertised list remains the turn-time authority on both routes.

Measured 2026-12-11: the official session **does** accept `gemini-4-hydrogen` as an undocumented
alias even though it is absent from `availableModels`. That does not rescue the static table — a
turn must never select an unadvertised id (the turn guard's rule), and the table's second id is
refused outright — but it is recorded here so nobody re-derives "the table is fine, only neon was
broken" from a single `set_model` reply.

## Official OAuth route — `agy models` (verbatim)

Command:

```sh
env -u AGY_ACP_ENABLE_GATEWAY_AUTH -u AGY_LLM_GATEWAY_URL \
    -u AGY_LLM_GATEWAY_API_KEY -u AGY_LLM_GATEWAY_WIRE_PROTOCOL agy models
```

stdout (stderr is `Fetching available models...`):

```text
gemini-4-hydrogen-high	Gemini 4 Hydrogen (High)
gemini-4-hydrogen-xhigh	Gemini 4 Hydrogen (XHigh)
gemini-4-hydrogen-medium	Gemini 4 Hydrogen (Medium)
gemini-4-hydrogen-low	Gemini 4 Hydrogen (Low)
```

## Official OAuth route — live `session/set_model` probe

Run with `docs/evidence/agy-models-catalog/probe-set-model.mjs` under the same ambient env (no
`AGY_LLM_GATEWAY_*`). Selected lines:

```json
{"kind":"spawn","route":{"gatewayEnabled":false,"gatewayUrl":null,"wireProtocol":null,"hasGatewayKey":false}}
{"kind":"session","currentModelId":"gemini-4-hydrogen-high","advertised":["gemini-4-hydrogen-high","gemini-4-hydrogen-xhigh","gemini-4-hydrogen-medium","gemini-4-hydrogen-low"]}
{"kind":"set-model-ok","modelId":"gemini-4-hydrogen","result":{}}
{"kind":"set-model-error","modelId":"gemini-4-neon","error":{"code":-32602,"message":"Unknown model ID: gemini-4-neon"}}
{"kind":"set-model-ok","modelId":"gemini-4-hydrogen-high","result":{}}
{"kind":"set-model-ok","modelId":"gemini-4-hydrogen-xhigh","result":{}}
{"kind":"set-model-ok","modelId":"gemini-4-hydrogen-medium","result":{}}
{"kind":"set-model-ok","modelId":"gemini-4-hydrogen-low","result":{}}
```

## Gateway route — live `session/set_model` probe

Run with the `tokyo-alpha` profile's env (`AGY_ACP_ENABLE_GATEWAY_AUTH=1`,
`AGY_LLM_GATEWAY_URL=http://127.0.0.1:26510`, `AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai`). The full
transcript is the committed `set-model-probe.jsonl`; the two static-table ids:

```json
{"kind":"session","currentModelId":"qwen3.8-omni-flash","advertised":["qwen3.8-omni-flash","v4.1flash","v4pro","gpt-6-sol","glm-5.3","gemini-4-hydrogen","gemini-4-neon"]}
{"kind":"set-model-ok","modelId":"gemini-4-hydrogen","result":{}}
{"kind":"set-model-ok","modelId":"gemini-4-neon","result":{}}
```

Both builtins remain selectable on the gateway route (AC3).

## Fail-closed catalog reading (official route, discovery failure)

The picker reads `AgyProviderModels.getSupportedModels()` (via
`GET /api/providers/agy/models`). With `agy models` failing and no gateway profile configured:

```text
[agy] model catalog unavailable: official discovery failed and no gateway profile offered a
catalog; the picker serves no model rather than an unverified id
```

```json
{
  "input": { "listModels": "null (discovery failed)", "gatewayProfile": "none configured" },
  "catalog": { "OPTIONS": [], "DEFAULT": "" },
  "catalogStatus": "catalog-unavailable",
  "lastCatalogSource": "fallback",
  "resolveBuiltinModel_official": null,
  "resolveBuiltinModel_gateway": null
}
```

The page therefore renders an **empty model picker** (no fabricated id) and the first send omits the
model, so the session keeps its current model. No `-32602 Unknown model ID` can be produced by a
static selection because no static selection exists.

## Page reading — limitation stated honestly

No browser screenshot is committed here. The environment that produced this evidence has the real
`agy` CLI, so the official route's failure mode was exercised at the CLI/ACP layer (above) and the
fail-closed state was read from the adapter the models route calls. The picker UI was **not**
driven in a browser; the rendered state follows from `OPTIONS: []` (the picker renders no rows) and
`catalogStatus: 'catalog-unavailable'`. **This directory does not claim the official OAuth route has
a supported static catalog** — it has none, and the picker fails closed.

## Mechanical criteria

```sh
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/agy-builtin-models.test.ts \
  server/modules/providers/tests/agy-model-catalog.test.ts \
  server/modules/providers/tests/agy-route-fallback.test.ts \
  server/modules/providers/tests/agy-turn-model-advertisement.test.ts \
  server/modules/providers/tests/agy-resident-acp.test.ts \
  server/modules/providers/tests/agy-read-facets.test.ts
npm run typecheck
```

- `agy-model-catalog.test.ts` — route-scoped static catalog, fail-closed official arm, gateway
  regression arm, and the negative control (feeding the gateway table to the official predicate
  reds it).
- `agy-route-fallback.test.ts` — `agyModelRouteForProfile` / `agyDefaultBuiltinModel` two arms and
  the real `AgyHostDriver` on both routes: the gateway-only id never reaches official
  `session/set_model`, and a turn with no runnable model settles a visible error.
- `agy-builtin-models.test.ts` — the gateway capture/probe pins are unchanged; the frontend
  first-paint fallback asserts the empty (fail-closed) id.
