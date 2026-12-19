# GOAL-066 Adjudication

Generated from `/data/home/yale/voice-validation-data/out/goal-066/scores.json` (corpus `voice-corpus-0c2e455b90e9b149`, N=48).

## 1. What this can and cannot decide

The reference layer is the recorded relay output (`verbatim`), not an independent human transcript. Therefore R1 (CER/WER non-inferiority), R2 (identifier fidelity) and R3 (harmful errors) compare a candidate against a reference that is the current system output itself; the baseline is 0 by construction and any non-identical candidate fails. These failures are **not** a model-quality ranking. R5 (semantic) is `not-evaluated` because no fixed judge model with a recorded revision was available. The verdict below is therefore a **mechanical no-go plus a semantic not-evaluated**, not a clean “model X is worse than model Y” result.

## 2. Per-arm readings

| model | tier | status | CER pooled | id fidelity | harmful | echo | p50/p90 ms | gate | verdict |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| lfm3-audio-2b-gguf | no-context | evaluated | 0.8606 | 57.1% (12/21) | 5 | 0.0% | 1260/2626 | no-go | no-go |
| lfm3-audio-2b-gguf | oracle-hotwords | evaluated | 0.7401 | 42.9% (9/21) | 29 | 39.6% | 2046/21373 | no-go | no-go |
| lfm3-audio-2b-gguf | project-index-hotwords | evaluated | 0.9066 | 42.9% (9/21) | 36 | 29.2% | 4113/43969 | no-go | no-go |
| lfm3-omni-2b-gguf | no-context | evaluated | 0.2707 | 42.9% (9/21) | 8 | 0.0% | 1245/2293 | no-go | no-go |
| lfm3-omni-2b-gguf | oracle-hotwords | evaluated | 0.5274 | 47.6% (10/21) | 18 | 18.8% | 1430/2640 | no-go | no-go |
| lfm3-omni-2b-gguf | project-index-hotwords | evaluated | 0.8909 | 42.9% (9/21) | 34 | 18.8% | 1878/3702 | no-go | no-go |
| moss-transcribe-diarize-0.9b | no-context | evaluated | 0.1487 | 57.1% (12/21) | 19 | 0.0% | 10553/28761 | no-go | no-go |
| moss-transcribe-diarize-0.9b | oracle-hotwords | evaluated | 0.1333 | 47.6% (10/21) | 13 | 10.4% | 10474/31684 | no-go | no-go |
| moss-transcribe-diarize-0.9b | project-index-hotwords | evaluated | 0.1281 | 47.6% (10/21) | 11 | 6.3% | 9929/24168 | no-go | no-go |
| qwen3-asr-0.6b | no-context | evaluated | 0.1595 | 52.4% (11/21) | 5 | 0.0% | 7037/22949 | no-go | no-go |
| qwen3-asr-0.6b | oracle-hotwords | evaluated | 0.1548 | 38.1% (8/21) | 7 | 4.2% | 4734/13767 | no-go | no-go |
| qwen3-asr-0.6b | project-index-hotwords | evaluated | 0.1548 | 38.1% (8/21) | 7 | 6.3% | 4576/11896 | no-go | no-go |
| qwen3-asr-1.7b | no-context | evaluated | 0.1266 | 57.1% (12/21) | 7 | 0.0% | 11877/28821 | no-go | no-go |
| qwen3-asr-1.7b | oracle-hotwords | evaluated | 0.1219 | 66.7% (14/21) | 7 | 8.3% | 17882/65496 | no-go | no-go |
| qwen3-asr-1.7b | project-index-hotwords | evaluated | 0.1289 | 52.4% (11/21) | 9 | 8.3% | 10807/26909 | no-go | no-go |

## 3. Per-model conclusion

- **lfm3-audio-2b-gguf**: 3/3 tiers evaluated; gate=no-go / no-go / no-go. No go arm; mechanical no-go, semantic not-evaluated.
- **lfm3-omni-2b-gguf**: 3/3 tiers evaluated; gate=no-go / no-go / no-go. No go arm; mechanical no-go, semantic not-evaluated.
- **moss-transcribe-diarize-0.9b**: 3/3 tiers evaluated; gate=no-go / no-go / no-go. No go arm; mechanical no-go, semantic not-evaluated.
- **qwen3-asr-0.6b**: 3/3 tiers evaluated; gate=no-go / no-go / no-go. No go arm; mechanical no-go, semantic not-evaluated.
- **qwen3-asr-1.7b**: 3/3 tiers evaluated; gate=no-go / no-go / no-go. No go arm; mechanical no-go, semantic not-evaluated.

## 4. Decision

**No candidate reads as go under the frozen PREREG.** Do not replace `qwen3.8-omni-flash` on the strength of this run. The mechanical failures are dominated by the baseline design described in §1, and the semantic axis is not evaluated; a production decision would need an independent human verbatim reference and a fixed semantic judge. The only context-gain reading that is positive is `qwen3-asr-1.7b / oracle-hotwords` (oracle is not deployable); `project-index-hotwords` shows no gain for any model.

## 5. Evidence

- PREREG: `experiments/voice-model-validation/PREREG.md`
- Scores: `/data/home/yale/voice-validation-data/out/goal-066/scores.json`
- Report: `experiments/voice-model-validation/REPORT.md`
- Thresholds: {"cerWerAbsolute":0.02,"identifierAbsolute":-0.05,"echoRateMax":0.02,"semanticAbsolute":-0.05,"expectedSamples":48}
- CPU latency is not production latency; model weights and raw audio are outside git.
