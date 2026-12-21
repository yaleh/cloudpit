# REAL-TSE `tfmap_context_100` — CPU offline quality evaluation

An independent, CPU-only, unattended evaluation of the official REAL-TSE
baseline checkpoint **`tfmap_context_100`** on the frozen Round-1 same-corpus
set. This is an evaluation only: no training, no product/Settings change, no
model substitution. A negative result or a loss to an existing model is a
valid result and is reported, not hidden.

## What is under test

| item | pinned identity |
| --- | --- |
| source | `REAL-TSE/wesep-real-tse` @ `d9ed77d788e9bc8ca08d15854defe404e4593773` |
| API | `wesep.load_model_local(model_dir)` → `Extractor.extract_speech_from_pcm(pcm_mix, sr, pcm_enroll, sr)` (the same path `evaluate.py --pretrain --mixture --enroll --output` drives) |
| checkpoint | `tfmap_context_100/config.yaml` `6244ae88…d2db0` (2 394 B), `avg_model.pt` `0447f4ab…28215` (309 111 559 B) |
| bundle | `real-tse-ckpt.zip` `0a7e4405…9ce98` (1 048 798 335 B) from the public [Google Drive link](https://drive.google.com/uc?export=download&id=1M4UqK2A2EeHmQ0pCevYqBgaYn3RvklgC) |
| speaker builder | `wenet-e2e/wespeaker` @ `8f53b6485d9f88a207bd17e7f8dba899495ec794` (the commit the REAL-TSE README pins; `spkemb` is disabled, only the ECAPA frame-level context path is used) |

The publisher ships **no checksum or signature** for the Drive bundle. The
SHA-256 above is computed from the downloaded archive and is a reproducibility
pin, **not** a publisher attestation (`publisher_digest: null`).

## Frozen inputs and read-only reuse

The run only *reads* the integrated comparison:

* `manifest.json` SHA-256 must equal `e89dff7e…b603b54`; 5 clean segments,
  20 mixtures (8 user / 12 corpus), 5 explicit references, 20/8/12 groups.
* Every old WAV is re-hashed; each reference is re-derived from its pinned
  source window and its float32 PCM hash is checked.
* The read-only upstream evaluator is
  `experiments/voice-tse-model-compare/backends.py`, SHA-256 `497ea3ae…79d2`;
  its pinned run artifacts (`hash_manifest.json`, `summary.json`,
  `run_manifest.json`) are re-hashed before use. Upstream code, audio, weights
  and reports are never edited.
* The five references are exactly the manifest windows:
  `72722c13-…-0.wav` samples `[0:48000]` and `e1230f2d-…-0.wav` samples
  `[3849:51849]`. No automatic enrollment, no window search, no re-mixing.
* No per-model gain fit, no peak normalisation of the scored signal, no
  oracle-best delay. `delay_samples = 0` is pre-registered (the models are
  aligned by construction).

## Model semantics

Input is already 16 kHz mono 16-bit PCM; the checkpoint config sets
`dataset_args.resample_rate = 16000`, so no resampling is applied.
`set_output_norm(False)` disables the model's default peak-normalise-to-0.9 —
the **raw** output is scored. `set_vad(False)`. The speaker frontend applies
fbank dither (`dither=1.0`, the official config); the harness re-seeds
`torch`/NumPy per sample (`seed=42`), so each clip is reproducible
independently of the order it is run in. `silero_vad`'s import calls
`torch.set_num_threads(1)`; the harness re-asserts the preregistered cap
*after* model construction (4 threads for the run, 1/4 for the benchmarks).

## Reproduce

Everything the experiment creates lives outside the git repository under
`~/.local/share/claudecodeui/voice-tse-realtse-offline` (dirs `0700`, files
`0600`):

```
<root>/pydeps/                     pinned CPU dependency dir
<root>/src/{wesep-real-tse,wespeaker}/
<root>/weights/realtse/            bundle + extracted tfmap_context_100
<root>/same-corpus-v1/             the private run
```

The three acceptance stages are the exact AC commands:

```bash
python3 -I experiments/voice-tse-realtse-offline/run_eval.py \
  --prepare --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-offline" \
  --run-id same-corpus-v1
python3 -I experiments/voice-tse-realtse-offline/run_eval.py \
  --run --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-offline" \
  --run-id same-corpus-v1
python3 -I experiments/voice-tse-realtse-offline/run_eval.py \
  --check --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-offline" \
  --run-id same-corpus-v1
```

`--prepare` downloads the public source/weights, installs the pinned wheels
and preregisters budgets. It rejects a mismatched existing bundle, reuses a
matching contract and refuses to overwrite a differing frozen run.
`--run` is deny-network (a fail-closed socket guard; the self-test must block)
and resumable: a completed sample checkpoint is reused only if its `.npy` hash
still matches; no completed run is overwritten.
`--check` is the independent verifier with all gates.

### Recorded acceptance commands (final code, real full run)

| command | exit |
| --- | --- |
| `python3 -I -m unittest discover -s experiments/voice-tse-realtse-offline/tests -p test_eval.py -v` | `0` (15 tests OK) |
| `run_eval.py --prepare …` | `0` |
| `run_eval.py --run …` | `0` (20/20, 83.8 s wall) |
| `check_eval.py --require-real-full-run` | `0` |
| `check_eval.py --check-scoring --check-baseline` | `0` |
| `check_eval.py --check-execution --check-private --check-readonly` | `0` |
| `run_eval.py --check …` | `0` |

Run/artifact identities (this run):

```
contract.json       345343798f19b2be93be90daa258fe1342be57cc0768f37194c697e1cef22184
preregistration.json 183bc2fcc764c174319b246aed47602035212d107a603eed0111c80b820d16f5
run_manifest.json   a541fd9afe1fc945bfdd1c70b14e13b1154e838e24fb8609bf40bb54f2bb9aa2
summary.json        f6ac410e6a34f7d3a358fcf1ff57223c52f6c439546df1672ce078bb4dd5ae0b
baseline_paired.json ae59b34e8a3d54da4d453bef11e22a044a470b979f63f4e1730e0ff9beeb76ce
hash_manifest.json  58740e4d6a8d4e06ee6428b5e7642ea85600de2dfa8198b75f09ac3734e8db70
```

## Results (SI-SDRi, dB)

20/20 real CPU outputs of the official checkpoint. Deltas are **ours minus
baseline** on the same sample/item/reference/SNR.

| set | n | REAL-TSE | WeSep 2024 | USEF | VoxLock (reused) |
| --- | ---: | ---: | ---: | ---: | ---: |
| overall | 20 | **11.17** | 15.71 | 0.72 | 7.63 |
| user | 8 | **1.69** | 16.58 | −11.57 | −2.72 |
| corpus | 12 | **17.49** | 15.12 | 8.92 | 14.53 |
| SNR −5 | 5 | 16.79 | 18.69 | 8.64 | 6.99 |
| SNR 0 | 5 | 17.33 | 17.99 | −1.15 | 8.53 |
| SNR +5 | 5 | 7.01 | 13.98 | 4.52 | 7.84 |
| SNR +10 | 5 | 3.56 | 12.16 | −9.12 | 7.15 |

Paired deltas (dB): vs WeSep **−4.53** overall (corpus +2.37, user −14.89);
vs USEF **+10.45**; vs VoxLock **+3.54**. So `tfmap_context_100` beats WeSep on
the English corpus but loses heavily on the cross-recording user group; it
also loses to WeSep at every SNR. This is the measured result, not an
admission verdict.

## CPU readings

Serial, one model at a time, `<= 4` inference threads; no GPU runtime, no
network during inference/ASR. Two fresh-process trials per thread count, each
with a cold load (first load in the process) and a warm load (second load),
plus two inference repeats on the first frozen clip:

| threads | cold load (s) | warm load (s) | inference (s) | max RSS |
| --- | --- | --- | --- | --- |
| 1 | 0.901, 0.348 | 0.303, 0.298 | 5.162 / 5.126; 5.158 / 5.155 | 1.13 GB |
| 4 | 0.337, 0.347 | 0.301, 0.291 | 1.959 / 1.957; 1.918 / 1.914 | 1.13 GB |

Full 20-clip run: 83.8 s wall, 1.95 s mean per 8 s clip at 4 threads, model
load 0.331 s, 1.13 GB max RSS. Host load/PSI readings are recorded in each
benchmark trial and in `run_manifest.json`. These are **whole-file** RTF
figures; they are **not** a real-time streaming guarantee.

## Budget / resume

Pre-registered before scoring: wall ≤ 3 600 s, disk ≤ 8 GiB, max RSS ≤ 8 GiB,
threads ≤ 4, per-clip inference ≤ 300 s, 2 benchmark trials × 2 inference
repeats per thread count. A per-sample checkpoint (`signals/<id>.npy` +
`samples/<id>.json`) lets an interrupted `--run` resume; a completed run is
never overwritten. Exceeding a budget fails closed.

## ASR

The same-crop reference is the clean segment transcribed by the local offline
SenseVoice model (`model.int8.onnx` sha256
`c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51`, 239 233 841 B;
`tokens.txt` sha256
`f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc`). There is
**no exact same-crop ground truth** in this corpus, so the reported ASR number
is a **non-ground-truth text-agreement proxy**, never CER/WER truth. The stored
full-recording transcript is recorded only as the rejected reference; the old
full-transcript CER/WER is not reported as truth.

## Licence boundaries

REAL-TSE's README states the inference code and the model parameters are
**Apache-2.0**, with third-party pretrained parameters (including the
WeSpeaker ECAPA-TDNN weights) remaining under their upstream licences. The
pinned repository has **no separate LICENSE/NOTICE file**; the README
statement is the recorded evidence. A public download is not by itself a
licence grant. This is a research evaluation; it makes no product-deployment
claim for the checkpoint.

## Reading limits

* Not a pure SNR dose-response: different SNR levels use different
  interferers. There is **no target-absent arm**.
* This is **not** an exhaustive 2026 global-SOTA ranking; paper-reported
  numbers are separate from these local measurements.
* The baseline comparison reuses the already-integrated WeSep / USEF / VoxLock
  artifacts read-only; VoxLock is flagged `reused`, not re-run.
* A quality win or loss is not an admission gate: a negative or partial
  result is still a completed evaluation.
* One frozen corpus (5 items, 20 mixtures) — no claim beyond it.
