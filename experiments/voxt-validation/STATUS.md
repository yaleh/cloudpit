# GOAL-068 status — Voxt portable validation

| Item | Status |
| --- | --- |
| Goal | `GOAL-068` — Voxt portable mechanism validation (Linux CPU) |
| Criterion | `AC-541` — `node experiments/voxt-validation/check-goal.mjs --prereg experiments/voxt-validation/PREREG.md --report experiments/voxt-validation/REPORT.md` |
| Platform task | `gap-voxt-platform-audit` — done |
| PREREG task | `gap-voxt-prereg-corpus` — done |
| Harness task | `gap-voxt-portable-harness` — done |
| CPU run task | `gap-voxt-cpu-run` — done |
| Scoring task | `gap-voxt-scoring-report` — done |
| Criterion reading | `check-goal: PASS` (36 configs × 48 samples, 1728 rows, 0 not-evaluated) |

## Evidence paths

- Platform audit: `experiments/voxt-validation/PLATFORM.md`
  - Native Linux build attempt: `/data/home/yale/voxt-validation/evidence/build-omni.stderr.log`, `build-omni.exit.txt`
  - Official commit: `6f74c278c5d2399ef1fe091e2d53ace4a09111b2`
- PREREG: `experiments/voxt-validation/PREREG.md`
- Harness: `experiments/voxt-validation/lib/revision.mjs`, `run-revision.mjs`, `context-probe.mjs`
- CPU run:
  - `/data/home/yale/voice-validation-data/out/REVISION-final.jsonl` (1728 rows)
  - `/data/home/yale/voice-validation-data/out/REVISION-final.report.json`
  - `/data/home/yale/voice-validation-data/out/REVISION-final.run.json`
  - `/data/home/yale/voice-validation-data/out/REVISION-final.server.log`
  - `/data/home/yale/voice-validation-data/out/context-probe.jsonl` (24 rows = 8 samples x 3 tiers, shape declared by the report)
  - `/data/home/yale/voice-validation-data/out/context-probe.report.json`
- Scoring: `/data/home/yale/voice-validation-data/out/scores.json`
- Report: `experiments/voxt-validation/REPORT.md`
- Adjudication: `experiments/voxt-validation/ADJUDICATION.md`
- Unit: `voxt-revision-cpu-final.service` (exit 0; 14h25m CPU; 4.9G peak)

## Result

- Native Voxt is **not runnable on Linux CPU** (official build exits 1; MLX/CoreFoundation/Apple-silicon only). The experiment is a **portable analogue**, not native Voxt.
- 36 configurations = 3 ASR models × 3 ASR contexts × 4 revision modes; 1728/1728 evaluated.
- No deployable configuration is `go`; 27 revision configs `no-go`, 9 raw baselines. No deployable context gain from project-index; oracle is diagnostic only.
- No true streaming timestamps; “post-stop” is batch-only. No post-stop optimisation is claimed.
- Production paths zero diff; audio/weights/references outside git; no audio/text sent to a new third party.
- The context probe shape is **declared by its report** (4-8 samples x 3 tiers) and validated, not pinned to a fixed row count; a sample whose three tiers are identical must record an output-derived `reason`.

## Known limits

- Relay `verbatim` is baseline-asr-of-record, not independent human verbatim gold.
- Qwen3-4B is a local revision model, not Voxt’s local LLM stack; no MLX, 8-bit/4-bit, DFlash, live preview, KV reuse, speculative or turn-based revision.
- G6 (intent F1 ≥ 0.80) is structurally hard against the relay rewrite; all revisions fail it. It is reported, not relaxed.
