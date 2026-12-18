# Voxt validation — platform audit

This directory contains a **Linux CPU** validation of the mechanisms described in the Voxt 2.0 launch post. It is deliberately split into two claims:

1. **Native Voxt** — the official macOS app and its SGLang-Omni MLX native C++ runtime.
2. **Portable Voxt-style analogue** — a local, CPU-only reconstruction of the recognition-context and revision mechanisms, built on Qwen3-ASR 1.7B/0.6B and MOSS-0.9B with a local Qwen3-4B revision model.

The portable analogue is **not** Voxt, is **not** MLX, and must not be reported as “native Voxt”.

## Official source

| Item | Reading |
| --- | --- |
| Repository | `https://github.com/sgl-project/sglang-omni.git` |
| Commit | `6f74c278c5d2399ef1fe091e2d53ace4a09111b2` |
| Voxt directory | `Voxt/` |
| License | Apache License 2.0 (`Voxt/LICENSE`); `Voxt/NOTICE` copyright ActNow and the SGLang-Omni Team |
| App platform | macOS 15 or later, Apple silicon; Intel Macs explicitly unsupported (`Voxt/README.md`, “Requirements”) |
| Native speech runtime | `sglang_omni_mlx/native`, C++ on MLX, no Python |
| App stack | Go on MyGo, with a Swift helper for microphone/accessibility/paste |

## Native Linux CPU verdict

**Native Voxt does not run on Linux CPU.** This is a platform restriction, not a missing optional dependency.

Evidence:

- `Voxt/scripts/build-omni.sh:26-28` rejects any host that is not `Darwin`/`arm64`:
  `the Omni runtime builds on an Apple silicon Mac: scripts/mac.sh scripts/build-omni.sh`.
- Executing the official build entry on this Linux host exits 1 with exactly that message:
  `/data/home/yale/voxt-validation/evidence/build-omni.stderr.log` and `build-omni.exit.txt`.
- `sglang_omni_mlx/native/CMakeLists.txt:16` requires `find_package(MLX ... EXACT CONFIG REQUIRED ...)`;
  line 87 links `-framework CoreFoundation`; lines 168-173 install `libmlx.dylib` and `mlx.metallib` beside the binaries.
  These are macOS/Apple-silicon runtime artifacts.
- `Voxt/docs/development.md:14` requires “an Apple silicon Mac with macOS 15 or later, Xcode”.
- `Voxt/docs/development.md:57` says the non-Swift Go code is tested on Linux with **fakes** of the helper and runtimes. That is a unit-test statement; it does not make the native MLX runtime or the macOS app runnable on Linux.
- `Voxt/scripts/wsl-inference/README.md` documents a **WSL2 + NVIDIA GPU** deployment of the Python `sglang-omni serve` endpoint, not the Voxt native runtime and not CPU. It is not evidence of Linux CPU support.

The official build attempt was run on 2026-12-18; the captured exit code is 1.

## Models used by Voxt

| Model | Voxt role | License | Revision | Platform note |
| --- | --- | --- | --- | --- |
| `Qwen/Qwen3-ASR-1.7B` | recommended ASR, 8-bit in Voxt | Apache-2.0 | `7278e1e70fe206f11671096ffdd38061171dd6e5` | model card documents transformers/vLLM; vLLM streaming uses CUDA |
| `Qwen/Qwen3-ASR-0.6B` | quicker ASR, 4-bit in Voxt | Apache-2.0 | `5eb144179a02acc5e5ba31e748d22b0cf3e303b0` | same |
| `OpenMOSS-Team/MOSS-Transcribe-Diarize` | diarizing ASR | Apache-2.0 | `10304d926740cf5a5cee05a268086e3265197910` | model card recommends SGLang-Omni/vLLM with CUDA; CPU path is a separate runtime |
| `wilsonzheng0327/Qwen3-ASR-1.7B-dflash` | DFlash draft for speculative decoding | Apache-2.0 | `d62bd4051e68282e02f93de774036a35f22f1373` | card: 0.4B BF16 draft, trained on two H200s; results “have not been measured on a serving runtime (vLLM, MLX) or with a quantized target” |

Voxt’s own model table also lists Qwen3-ASR 1.7B (8bit/6bit), Qwen3-ASR 0.6B (4bit), MOSS-Transcribe-Diarize, and optional DFlash drafts. The portable experiment uses the already-downloaded full-precision CPU checkpoints for the first three; it does **not** reproduce Voxt’s 8-bit/4-bit MLX quantization or DFlash speculative decoding.

## Native Apple optimisations vs portable mechanisms

### Native, Apple-specific

- macOS app, Swift helper, Accessibility/microphone integration.
- MLX C++ runtime; `libmlx.dylib` / `mlx.metallib`.
- FP16 audio encoder, MLX fused ops, queued decoding, load-time quantization, MLX buffer/6-bit QMV patches.
- Experimental Metal/NAX kernels (kept off main).
- Benchmarks on M4/M5 Max/M5 Pro.

### Portable pipeline mechanisms

These are algorithmic and can be reconstructed without MLX, but the official project does not demonstrate them on Linux CPU:

- **Decoupled recognition and revision**: ASR first, then an LLM rewrites fillers, false starts and punctuation; revision sees the transcript plus a static dictionary, not screen/repo context.
- **ASR dictionary/context**: terms are passed to the speech model as recognition context (system turn/prompt), not only as post-ASR cleanup.
- **Live preview / KV reuse**: 8-second encoder windows, `guessed_text`, background dictionary prefill, tail decode.
- **Speculative revision**: cached revision at 0.5 s VAD pauses, then reuse/patch/re-request at stop.
- **Turn-based revision** for long dictations (from 45 s, split at Silero pauses).

The portable experiment implements only the **ASR context** and **decoupled LLM revision** parts. It does **not** implement live preview, KV reuse, guessed-text verification, DFlash, or true streaming. Therefore:

- It reports **batch post-stop** latency (ASR + revision after the full audio is available).
- It does **not** claim post-stop optimisation, constant post-stop latency, or Voxt’s 226 ms median.
- It does **not** claim Voxt’s 8-bit/4-bit or MOSS diarization behaviour.

## Data and privacy

- Reuses the frozen GOAL-066 48-sample voice corpus and its hash-only manifest; raw audio and references stay under `/data/home/yale/voice-validation-data`.
- No audio or text is sent to a new third-party service. ASR and revision run locally; the only network use is downloading the public Qwen3-4B GGUF from Hugging Face.
- Model weights stay under `/data/home/yale/models/voxt-validation` and are not committed.
