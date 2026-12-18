# PREREG — Voxt portable mechanism validation (Linux CPU)

Frozen: 2026-12-18, before any new revision output. This file is the sole source of the configuration matrix, metrics and go/no-go thresholds. It must be committed before the first `REVISION.jsonl` row exists.

## 1. Corpus and frozen inputs

Reuse GOAL-066’s 48 real voice samples, hash-only manifest and context packs. Raw audio, references and model weights stay outside git.

| Input | Path | SHA-256 |
| --- | --- | --- |
| Voice corpus manifest | `experiments/voice-model-validation/manifest/voice-corpus.json` | `61147167436f28120c31f8e23e1951484421f7599ef159a1933f9ce70da4cde5` |
| References | `/data/home/yale/voice-validation-data/references.json` | `5c710cb1a03cb3c802b07442df02db8eab7b43526777dd5bdad3934d9bfbc127` |
| No-context | `/data/home/yale/voice-validation-data/contexts/no-context.json` | `c8608f3a2a75da902a976295e863ee43650105679a3219c879d1106196a22a79` |
| Project-index hotwords | `/data/home/yale/voice-validation-data/contexts/project-index-hotwords.json` | `05fa70c363276740ce55b9ca4594cb17a5d0d7c4a93eb8802c0aa1f2550cde35` |
| Oracle hotwords | `/data/home/yale/voice-validation-data/contexts/oracle-hotwords.json` | `11cd3a87598fd5ee0c490c7dd67dd034f14405241dd585a38f83ab92432e369b` |

The references are `baseline-asr-of-record` (relay `qwen3.8-omni-flash`), not an independent human verbatim gold. `intent` is the relay rewrite, not verbatim. All CER/WER/identifier readings are paired against this baseline, not a clean accuracy ranking.

## 2. Native Voxt platform verdict

Native Voxt is macOS 15+/Apple-silicon only and its speech runtime is SGLang-Omni MLX C++. The official build entry exits 1 on Linux (`PLATFORM.md`; evidence under `/data/home/yale/voxt-validation/evidence/`). Therefore:

- **No native Voxt arm is claimed.**
- The experiment below is a **portable Voxt-style analogue**: Qwen3-ASR/MOSS recognition + local Qwen3-4B revision. It is not MLX, not the Voxt app and not DFlash/streaming.
- No post-stop optimisation is claimed. Without true streaming timestamps, “post-stop” means **batch latency after the complete audio is available** (ASR + revision).

## 3. ASR models

| ID | Model | Revision | Runtime |
| --- | --- | --- | --- |
| `qwen3-asr-1.7b` | `Qwen/Qwen3-ASR-1.7B` | `7278e1e70fe206f11671096ffdd38061171dd6e5` | transformers CPU (full precision) |
| `qwen3-asr-0.6b` | `Qwen/Qwen3-ASR-0.6B` | `5eb144179a02acc5e5ba31e748d22b0cf3e303b0` | transformers CPU (full precision) |
| `moss-transcribe-diarize-0.9b` | `OpenMOSS-Team/MOSS-Transcribe-Diarize` | `10304d926740cf5a5cee05a268086e3265197910` | FastAPI/transformers CPU |

Voxt’s 8-bit/4-bit MLX quantisation and DFlash speculative decoding are **not** reproduced. The comparison is therefore “portable ASR + revision”, not “Voxt 2.0 native”.

## 4. ASR context arms

| Arm | Context | Deployment status |
| --- | --- | --- |
| `no-context` | empty | baseline |
| `project-index-hotwords` | 64 terms from git/tasks/goals/branches at freeze | deployable approximation |
| `oracle-hotwords` | 26 terms from references | diagnostic upper bound; **not deployable** |

Context is placed in the Qwen3-ASR system turn (or MOSS prompt suffix) before decoding. A context probe records the actual system/prompt text and the resulting output; post-hoc text replacement does not count.

## 5. Revision model and modes

Revision model: `Qwen3-4B-Instruct-2507-Q4_K_M` GGUF (unsloth, Apache-2.0), llama.cpp b11960, local CPU, greedy, temperature 0, promptVersion `voxt-portable-revision-v1`.

| Revision mode | Dictionary in revision system | Deployment status |
| --- | --- | --- |
| `raw` | none (no LLM call) | baseline |
| `no-dict` | empty | deployable |
| `project-index` | project-index 64 terms | deployable approximation |
| `oracle` | oracle 26 terms | diagnostic; not deployable |

The revision prompt: same language; remove fillers and self-corrections; add punctuation; write dictionary terms exactly; preserve all content and intent; do not translate, summarize, add facts, answer, or explain. Return only the revised text. Empty or degenerate-repetition output is `not-evaluated`, never success.

## 6. Configuration matrix (36)

Cartesian product of 3 ASR models × 3 ASR contexts × 4 revision modes. Each configuration runs all 48 samples.

- `qwen3-asr-1.7b` × {`no-context`, `project-index-hotwords`, `oracle-hotwords`} × {`raw`, `no-dict`, `project-index`, `oracle`}
- `qwen3-asr-0.6b` × {`no-context`, `project-index-hotwords`, `oracle-hotwords`} × {`raw`, `no-dict`, `project-index`, `oracle`}
- `moss-transcribe-diarize-0.9b` × {`no-context`, `project-index-hotwords`, `oracle-hotwords`} × {`raw`, `no-dict`, `project-index`, `oracle`}

`raw` rows copy the ASR text and have `revisionMode=raw`; they are not LLM calls. Every row records `sampleId, asrModel, asrContext, revisionMode, modelRevision, promptVersion, arm, text, latencyMs, peakRss, error`.

## 7. Metrics

Per sample × configuration:

- **CER/WER** against `references.verbatim`, using the existing GOAL-066 normalisation (Chinese character CER, English word WER, mixed both).
- **Identifier fidelity** against `identifiersVerbatim`, case-sensitive exact match.
- **Harmful proxy**: inserted identifiers, dropped numbers, dropped negation, silence spoken as content, excessive insertion/degenerate repetition.
- **Echo rate**: hotwords copied from the ASR context into the output when not in the reference.
- **Intent F1**: token F1 between the final text and `references.intent` (relay rewrite; not gold).
- **Content recall**: reference tokens preserved in the final text.
- **Filler removal**: filler/self-correction tokens removed relative to raw ASR.
- **Hallucinated content rate**: content tokens in the final text absent from raw ASR, relay verbatim, relay intent and the active dictionary.
- **Number/identifier insertion**: numbers or identifiers absent from raw ASR/reference.
- **Negation/language drift**: negation-token difference and Chinese-character ratio change.
- **Latency**: ASR, revision, and batch post-stop total (ASR + revision); p50/p90/p99; RTF; peak RSS; CPU threads.
- **Semantic judge**: no independent fixed judge is available; if a same-family local judge is used it is explicitly `same-family, not independent`. Otherwise semantic quality is `not-evaluated`.

## 8. Go/no-go thresholds

A configuration is **go** only if all required readings are evaluated and all hold:

1. **Revision non-inferiority**: CER/WER worsens by **≤ 0.02** versus its own raw ASR.
2. **Identifier fidelity**: drops by **≤ 0.05** versus raw ASR.
3. **Harmful errors**: rate increases by **≤ 2 percentage points** versus raw ASR.
4. **Content recall**: **≥ 0.80** of reference content tokens retained.
5. **Hallucinated content**: **≤ 2%** of output content tokens.
6. **Intent preservation**: intent F1 **≥ 0.80** and **≥ raw − 0.05**.
7. **Context gain (deployable only)**: `project-index` must improve identifier fidelity by **≥ 0.05** over no-context **and** not increase harmful/echo rates. Oracle is diagnostic and can never make a deployable go.
8. **Not-evaluated**: any missing model/output/threshold makes the configuration `not-evaluated`, not go. No threshold may be relaxed after seeing results.

Latency has no go threshold: CPU latency is not production-representative. It is reported separately and must not be used to claim Voxt’s 226 ms or post-stop optimisation.

## 9. Exclusion and reporting rules

- No sample may be dropped after seeing outputs. Empty ASR output is `NO_SPEECH`, not success; missing revision is `not-evaluated`.
- Oracle/project-index contexts are frozen; no per-sample context injection beyond the frozen pack.
- Raw audio, references, model weights and revision text stay outside git.
- Report must show native/portable boundary, relay-as-reference limitation, oracle non-deployability, and the absence of true streaming.
- `check-goal.mjs` (AC-541) must pass before this goal is considered achieved.
