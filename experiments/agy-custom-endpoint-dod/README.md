# agy custom-endpoint DoD probe (AC-485 / M4)

Runs the SHIPPING agy custom-endpoint path against the real `agy` binary (1.5.25) and a real
local Gemini-compatible HTTP endpoint.

```bash
npx tsx --tsconfig server/tsconfig.json experiments/agy-custom-endpoint-dod/probe.mts
```

The probe:

1. Saves an endpoint with `createAgyCustomEndpointSource` (the source `settings.module.ts`
   owns) into a throwaway `HOME`, including a write-only `GEMINI_API_KEY`.
2. Asserts agy's own `settings.json` received `modelProvider`, `modelName` and the
   object-form `customModelsConfig.customModels`, and that neither JSON document contains the
   secret.
3. Reads the launch environment with `agyCustomEndpointEnvironment` and starts a real
   `agy acp` process through `AgyAcpConnection`/`AgyAcpClient` with `agyResidentLaunchFacts`'s
   environment. One text turn must reach the mock with `x-goog-api-key` and return its text.
4. Forces the mock to answer a `run_command` function call and records the multi-step
   round-trip: permission request → tool call → `functionResponse` → final text.
5. Runs one headless `agy -p --model gemini-api://v4.1flash` turn to record the real request
   path carrying the custom model name.

The printed JSON is the reading to paste into the task's Evidence. Nothing is written outside
the temporary `HOME`/workspace under the OS temp directory (and the task's own probe log).

Boundary measured on 1.5.25: `agy acp`'s `session/new` advertises only built-in models, and
`session/set_model` rejects both a customModels id and its `gemini-api://` URL (`Unknown model
ID`). The resident path therefore dials the custom endpoint with agy's default model; the
custom model NAME is exercised through the headless arm (and is the path M5's per-run adapter
uses).
