# Voxt portable validation (Linux CPU)

This experiment validates the **portable mechanisms** described in the Voxt 2.0 launch post against the frozen GOAL-066 voice corpus. It is not the native Voxt app and not the MLX runtime.

- `PLATFORM.md` — official implementation, license, model and Linux CPU verdict; native vs portable boundary.
- `PREREG.md` — frozen 48-sample design, 36 configurations, metrics and go/no-go thresholds (written before new revision runs).
- `run-revision.mjs` — local llama.cpp Qwen3-4B revision ablation over the 36 configurations.
- `context-probe.mjs` — captures Qwen3-ASR system context and output to show ASR-time context, not post-hoc polish. The probe sample count is declared by its report (4-8 samples), not a hard-coded constant; `check-goal.mjs` validates the declared shape and identity through `lib/probe-check.mjs`, and any sample whose three tiers are identical must carry an output-derived `reason`.
- `score.mjs`, `report.mjs`, `adjudicate.mjs`, `check-goal.mjs` — scoring, report, verdict and AC-541 criterion.
- `REPORT.md`, `ADJUDICATION.md` — generated after the CPU run.

Data root: `/data/home/yale/voice-validation-data` (outside git).
Models: `/data/home/yale/models/voice-validation` and `/data/home/yale/models/voxt-validation` (outside git).

No production path (`server/`, `src/`, `shared/`, `package.json`) is modified. No audio or weights are committed.
