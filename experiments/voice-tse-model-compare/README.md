# Target-speaker-extraction model comparison (same frozen corpus)

An independent, CPU-only, unattended comparison of two mandatory target-speaker
extraction (TSE) backends on the **exact frozen corpus** of Round 1, plus a
strictly pre-registered conditional admission of a generative candidate.

* **WeSep 2024 BSRNN + ECAPA (VoxCeleb1)** — `wenet-e2e/wesep` @ `4c899c49…`,
  weights `bsrnn_ecapa_vox1.tar.gz` (ModelScope, Apache-2.0).
* **USEF-TFGridNet (WHAMR!)** — `ZBang/USEF-TSE` @ `bdaeb360…`, weights
  `temp_best.pth.tar` (Hugging Face, CC BY-NC 4.0, research only). 8 kHz model.
* **MeanFlow-TSE** — conditional. Admitted only if **licence + compatibility +
  resource** gates pass *before* any quality scoring. The repository `LICENSE` is
  MIT for the **code**; the checkpoints ship via Google Drive with **no separate
  weight licence**, so the weight terms are unverifiable and the candidate is
  recorded `not-evaluated` with that precise blocker. It is never silently
  swapped for another model and is never claimed to have been evaluated.

No model is filtered by score. A negative transfer or a loss to the reused
VoxLock baseline is still a valid result and is reported, not hidden.

## What is frozen and re-verified

The comparison only *reads* Round-1's outputs:

* `manifest.json` SHA-256 must equal `e89dff7e…b603b54`.
* 5 clean segments, 20 mixtures (4 SNR levels × 5 items), 5 explicit references.
* Every old WAV (clean / mix / separated / interferer) is re-hashed.
* Each reference is re-derived from its pinned source window and its **float32
  PCM hash** is checked against the manifest.
* Grouping is fixed: **8 user** mixtures (2 Chinese user-voice items,
  cross-recording references) and **12 corpus** mixtures (3 English corpus items,
  same-recording references).

The run never re-samples, re-mixes or substitutes an input. Round-1 code, audio,
manifest and report are byte-identical before and after (checked).

## Reproduce

All artifacts live **outside the git repository** under the private root
`~/.local/share/claudecodeui/voice-tse-model-compare` (dirs `0700`, files `0600`).
Nothing here uploads audio or calls an external audio API.

```bash
# one-shot, fully automatic: prepare (network) -> run (offline) -> check
python3 -I experiments/voice-tse-model-compare/run_compare.py \
  --prepare --run --check \
  --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" \
  --run-id same-corpus-v1

# or stage by stage
python3 -I experiments/voice-tse-model-compare/run_compare.py \
  --prepare --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" \
  --run-id same-corpus-v1
python3 -I experiments/voice-tse-model-compare/run_compare.py \
  --run --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" \
  --run-id same-corpus-v1
python3 -I experiments/voice-tse-model-compare/run_compare.py \
  --check --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" \
  --run-id same-corpus-v1
```

The run is resumable: an interrupted `--run` reuses the per-sample checkpoints
(`<backend>/signals/*.npy` + `<backend>/samples/*.json`) that are already
verified, and never overwrites a completed run.

`--prepare` is idempotent: re-running it re-verifies and reuses a matching
contract, and refuses to overwrite one that differs.

## Layout of a run

```
<out>/<run-id>/
  contract.json              # frozen bindings (manifest + refs + hashes + groups)
  preregistration.json       # budgets + MeanFlow admission rule & verdict
  candidates_evidence.json   # source commits, weight hashes, licences
  deps.lock.json             # live interpreter + module + source-pin identity
  references/*.wav           # the five 3 s references (0600)
  readonly_snapshot.json     # Round-1 hashes (proves read-only)
  wesep/{signals,outputs,samples}/...   # 20 samples: .npy (exact) + .wav + .json
  usef/{signals,outputs,samples}/...    # 20 samples (native 8 kHz .npy)
  meanflow_not_evaluated.json           # precise licence blocker
  reused_voxlock.json        # read-only reuse of Round-1 outputs (flagged reused)
  summary.json               # 20 / 8 / 12 + by-SNR + by-model pairing + disclosures
  run_manifest.json          # execution receipts (serial, threads, offline guard)
  hash_manifest.json         # every artifact hash
  listening_guide.md         # private listening guide
```

The `.npy` is the **exact scoring-domain** signal (native rate; float32). The
`.wav` is a 16 kHz listening copy (USEF's is upsampled and peak-normalised for
listening only — it is *not* the scored signal and never invents high-frequency
content).

## Reading the numbers

* **SI-SDRi** = SI-SDR(estimate vs target) − SI-SDR(mixture vs target).
* **raw-scale SNR**, **target-retention** (`20·log10|a|`, `a` = least-squares
  projection gain) and **interferer projection leakage** are all re-derivable
  from five sufficient statistics stored per sample.
* **Gain / delay:** no per-model gain fit or peak normalisation is applied to the
  scored signal; only the pre-registered fixed delay (0 for both backends) is
  applied. There is no oracle-best-lag search.
* **USEF bandwidth:** two readings are reported — `native_8k` (matched, the fair
  one) and `common_bandwidth_16k` (8 kHz output upsampled to 16 kHz; HF is *not*
  recovered, so it is disclosed, not headlined).
* **WeSep normalisation:** `output_norm` is disabled (`set_output_norm(False)`),
  so the model's default peak-normalise-to-0.9 is **off** and raw output is
  scored.
* **ASR:** the stored Round-1 reference is the *full-recording* transcript and is
  **not** a same-crop ground truth. The old absolute WER/CER is therefore **not**
  reported as truth. Instead the same offline SenseVoice transcribes the clean
  same-crop segment and each output, and a **non-ground-truth text-agreement
  proxy** is reported.
* **Not a pure SNR dose response:** different SNR levels use different
  interferers. **No target-absent arm** exists in this corpus. This is **not an
  exhaustive 2026 global-SOTA ranking**; paper-reported numbers are listed
  separately from local measurements.

## Reproduce / verify

```bash
# unit tests (stdlib + NumPy only; no torch/SciPy needed)
python3 -I -m unittest discover \
  -s experiments/voice-tse-model-compare/tests -p test_compare.py -v

# full verifier (equivalent to --check)
python3 -I experiments/voice-tse-model-compare/check_compare.py \
  --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" \
  --run-id same-corpus-v1 \
  --require-real-full-run --check-scoring --check-private \
  --check-readonly --check-no-audio-in-repo --check-execution
```

## Licence boundaries

* WeSep code + weights: Apache-2.0 (ModelScope model card).
* USEF: CC BY-NC 4.0 — **research evaluation only**, not approved for product
  deployment.
* MeanFlow-TSE: MIT for the **code**; weight licence unverifiable → not evaluated.

## Requirements

See `requirements.lock`. CPU-only (`torch`/`torchaudio` `+cpu`); no GPU runtime
is created; inference is serial, one model at a time, `<= 4` threads; a socket
guard proves the run phase performs no network I/O.
