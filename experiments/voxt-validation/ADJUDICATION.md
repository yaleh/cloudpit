# GOAL-068 Adjudication — Voxt portable mechanisms

**Native Voxt cannot run on Linux CPU.** This adjudication covers the portable Voxt-style analogue only: Qwen3-ASR/MOSS recognition with a local Qwen3-4B revision model. It is not MLX, not the Voxt app, and not DFlash/streaming.

The reference layer is the recorded relay output (`baseline-asr-of-record`), not independent human verbatim. `oracle-hotwords` is diagnostic and **not deployable**; it cannot make a deployable go. No true streaming timestamps exist; “post-stop” is batch only and no post-stop optimisation is claimed.

## Per-configuration verdicts

| configuration | ASR context | revision | CER | id | intent F1 | halluc. | gate | verdict |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| qwen3-asr-1.7b/no-context/raw | no-context | raw | 0.1266 | 45.0% | 0.2692 | 0.0% | baseline | baseline |
| qwen3-asr-1.7b/no-context/no-dict | no-context | no-dict | 0.1429 | 55.0% | 0.2659 | 0.8% | no-go | no-go |
| qwen3-asr-1.7b/no-context/project-index | no-context | project-index | 0.1333 | 50.0% | 0.2679 | 0.2% | no-go | no-go |
| qwen3-asr-1.7b/no-context/oracle | no-context | oracle | 0.1345 | 50.0% | 0.2681 | 0.2% | no-go | no-go |
| qwen3-asr-1.7b/project-index-hotwords/raw | project-index-hotwords | raw | 0.1289 | 55.0% | 0.2685 | 0.0% | baseline | baseline |
| qwen3-asr-1.7b/project-index-hotwords/no-dict | project-index-hotwords | no-dict | 0.1426 | 65.0% | 0.2658 | 0.7% | no-go | no-go |
| qwen3-asr-1.7b/project-index-hotwords/project-index | project-index-hotwords | project-index | 0.1353 | 60.0% | 0.2669 | 0.1% | no-go | no-go |
| qwen3-asr-1.7b/project-index-hotwords/oracle | project-index-hotwords | oracle | 0.1382 | 60.0% | 0.2652 | 0.2% | no-go | no-go |
| qwen3-asr-1.7b/oracle-hotwords/raw | oracle-hotwords | raw | 0.1219 | 60.0% | 0.2697 | 0.0% | baseline | baseline |
| qwen3-asr-1.7b/oracle-hotwords/no-dict | oracle-hotwords | no-dict | 0.1371 | 65.0% | 0.2670 | 0.9% | no-go | no-go |
| qwen3-asr-1.7b/oracle-hotwords/project-index | oracle-hotwords | project-index | 0.1269 | 65.0% | 0.2685 | 0.2% | no-go | no-go |
| qwen3-asr-1.7b/oracle-hotwords/oracle | oracle-hotwords | oracle | 0.1301 | 65.0% | 0.2687 | 0.2% | no-go | no-go |
| qwen3-asr-0.6b/no-context/raw | no-context | raw | 0.1595 | 35.0% | 0.2652 | 0.0% | baseline | baseline |
| qwen3-asr-0.6b/no-context/no-dict | no-context | no-dict | 0.1816 | 35.0% | 0.2627 | 0.6% | no-go | no-go |
| qwen3-asr-0.6b/no-context/project-index | no-context | project-index | 0.1671 | 35.0% | 0.2630 | 0.4% | no-go | no-go |
| qwen3-asr-0.6b/no-context/oracle | no-context | oracle | 0.1609 | 35.0% | 0.2641 | 0.4% | no-go | no-go |
| qwen3-asr-0.6b/project-index-hotwords/raw | project-index-hotwords | raw | 0.1548 | 35.0% | 0.2673 | 0.0% | baseline | baseline |
| qwen3-asr-0.6b/project-index-hotwords/no-dict | project-index-hotwords | no-dict | 0.1761 | 45.0% | 0.2639 | 0.7% | no-go | no-go |
| qwen3-asr-0.6b/project-index-hotwords/project-index | project-index-hotwords | project-index | 0.1641 | 35.0% | 0.2657 | 0.4% | no-go | no-go |
| qwen3-asr-0.6b/project-index-hotwords/oracle | project-index-hotwords | oracle | 0.1621 | 35.0% | 0.2662 | 0.3% | no-go | no-go |
| qwen3-asr-0.6b/oracle-hotwords/raw | oracle-hotwords | raw | 0.1548 | 35.0% | 0.2659 | 0.0% | baseline | baseline |
| qwen3-asr-0.6b/oracle-hotwords/no-dict | oracle-hotwords | no-dict | 0.1743 | 45.0% | 0.2637 | 0.7% | no-go | no-go |
| qwen3-asr-0.6b/oracle-hotwords/project-index | oracle-hotwords | project-index | 0.1639 | 35.0% | 0.2649 | 0.3% | no-go | no-go |
| qwen3-asr-0.6b/oracle-hotwords/oracle | oracle-hotwords | oracle | 0.1598 | 35.0% | 0.2645 | 0.3% | no-go | no-go |
| moss-transcribe-diarize-0.9b/no-context/raw | no-context | raw | 0.1487 | 40.0% | 0.2655 | 0.0% | baseline | baseline |
| moss-transcribe-diarize-0.9b/no-context/no-dict | no-context | no-dict | 0.1545 | 40.0% | 0.2656 | 0.5% | no-go | no-go |
| moss-transcribe-diarize-0.9b/no-context/project-index | no-context | project-index | 0.1470 | 40.0% | 0.2668 | 0.3% | no-go | no-go |
| moss-transcribe-diarize-0.9b/no-context/oracle | no-context | oracle | 0.1426 | 40.0% | 0.2670 | 0.4% | no-go | no-go |
| moss-transcribe-diarize-0.9b/project-index-hotwords/raw | project-index-hotwords | raw | 0.1281 | 45.0% | 0.2665 | 0.0% | baseline | baseline |
| moss-transcribe-diarize-0.9b/project-index-hotwords/no-dict | project-index-hotwords | no-dict | 0.1362 | 55.0% | 0.2664 | 0.9% | no-go | no-go |
| moss-transcribe-diarize-0.9b/project-index-hotwords/project-index | project-index-hotwords | project-index | 0.1263 | 55.0% | 0.2668 | 0.2% | no-go | no-go |
| moss-transcribe-diarize-0.9b/project-index-hotwords/oracle | project-index-hotwords | oracle | 0.1243 | 55.0% | 0.2669 | 0.1% | no-go | no-go |
| moss-transcribe-diarize-0.9b/oracle-hotwords/raw | oracle-hotwords | raw | 0.1333 | 45.0% | 0.2658 | 0.0% | baseline | baseline |
| moss-transcribe-diarize-0.9b/oracle-hotwords/no-dict | oracle-hotwords | no-dict | 0.1406 | 50.0% | 0.2637 | 0.4% | no-go | no-go |
| moss-transcribe-diarize-0.9b/oracle-hotwords/project-index | oracle-hotwords | project-index | 0.1330 | 45.0% | 0.2641 | 0.2% | no-go | no-go |
| moss-transcribe-diarize-0.9b/oracle-hotwords/oracle | oracle-hotwords | oracle | 0.1298 | 45.0% | 0.2651 | 0.1% | no-go | no-go |

## Model-level conclusions

- **qwen3-asr-1.7b**: 12 configurations; go=0, baseline=3, no-go=9, not-evaluated=0.
  - no-go: qwen3-asr-1.7b/no-context/no-dict, qwen3-asr-1.7b/no-context/project-index, qwen3-asr-1.7b/no-context/oracle, qwen3-asr-1.7b/project-index-hotwords/no-dict, qwen3-asr-1.7b/project-index-hotwords/project-index, qwen3-asr-1.7b/project-index-hotwords/oracle, qwen3-asr-1.7b/oracle-hotwords/no-dict, qwen3-asr-1.7b/oracle-hotwords/project-index, qwen3-asr-1.7b/oracle-hotwords/oracle
- **qwen3-asr-0.6b**: 12 configurations; go=0, baseline=3, no-go=9, not-evaluated=0.
  - no-go: qwen3-asr-0.6b/no-context/no-dict, qwen3-asr-0.6b/no-context/project-index, qwen3-asr-0.6b/no-context/oracle, qwen3-asr-0.6b/project-index-hotwords/no-dict, qwen3-asr-0.6b/project-index-hotwords/project-index, qwen3-asr-0.6b/project-index-hotwords/oracle, qwen3-asr-0.6b/oracle-hotwords/no-dict, qwen3-asr-0.6b/oracle-hotwords/project-index, qwen3-asr-0.6b/oracle-hotwords/oracle
- **moss-transcribe-diarize-0.9b**: 12 configurations; go=0, baseline=3, no-go=9, not-evaluated=0.
  - no-go: moss-transcribe-diarize-0.9b/no-context/no-dict, moss-transcribe-diarize-0.9b/no-context/project-index, moss-transcribe-diarize-0.9b/no-context/oracle, moss-transcribe-diarize-0.9b/project-index-hotwords/no-dict, moss-transcribe-diarize-0.9b/project-index-hotwords/project-index, moss-transcribe-diarize-0.9b/project-index-hotwords/oracle, moss-transcribe-diarize-0.9b/oracle-hotwords/no-dict, moss-transcribe-diarize-0.9b/oracle-hotwords/project-index, moss-transcribe-diarize-0.9b/oracle-hotwords/oracle

## Deployable context finding

Only a `project-index-hotwords` configuration that improves identifier fidelity by at least 5 percentage points over no-context, without increasing harmful/echo rates, can be a deployable context gain. Oracle is excluded by construction. See `REPORT.md` §3 for the per-configuration failed checks. **No project-index configuration met G7; there is no deployable context gain in this run.**

## Limits

- Native Voxt platform evidence: `PLATFORM.md` and `/data/home/yale/voxt-validation/evidence/`.
- Portable analogue only: no MLX, no 8-bit/4-bit MLX quantisation, no DFlash, no live preview/KV reuse, no speculative/turn-based revision.
- CPU latency is not production-representative; no post-stop optimisation is claimed.
- Semantic quality is not an independent judge verdict; intent F1 is against the relay rewrite.
- Production paths zero diff; raw audio/references/weights outside git.
