# REAL-TSE `tfmap_context_causal_100` — CPU bounded streaming evaluation

An independent, CPU-only, unattended evaluation of the official REAL-TSE causal
checkpoint **`tfmap_context_causal_100`** on the frozen Round-1 same-corpus set.
The questions this experiment answers, and answers with *executed* readings:

1. **Quality** of the causal checkpoint on the full 20-clip set, versus the
   offline checkpoint (`tfmap_context_100`) and versus its own bounded-streaming
   output. (A different pretrained checkpoint is involved in the offline
   comparison — this is disclosed and never attributed to causality alone.)
2. **Whether the causal model can be executed as true bounded streaming.** Not
   "does the checkpoint have `causal` in its name", but: does each step read
   *only* the current chunk and a fixed-size state, never re-running the prefix?
3. **Latency / deadline** behaviour of that streaming on CPU `<= 4` threads, per
   pre-registered chunk tier.

This is an evaluation only: no training, no product/Settings change, no model
substitution. A negative quality or performance result is a valid result and is
reported, not hidden.

## What is under test

| item | pinned identity |
| --- | --- |
| source | `REAL-TSE/wesep-real-tse` @ `d9ed77d788e9bc8ca08d15854defe404e4593773` |
| checkpoint | `tfmap_context_causal_100/config.yaml` `786230c3…0224b` (2 431 B), `avg_model.pt` `97c01b79…fef2` (278 268 439 B) |
| bundle | `real-tse-ckpt.zip` `0a7e4405…9ce98` (1 048 798 335 B, public Google Drive) |
| separator | `causal: true`, `nband = 32`, `win = 512`, `hop = 128`, `num_repeat = 6` |
| API | `wesep.load_model_local(model_dir)` → `Extractor`; `extract_speech_from_pcm(...)` (full-sequence only) |
| speaker builder | `wenet-e2e/wespeaker` @ `8f53b648…ec794` (spkemb disabled; ECAPA frame-level context path only) |

The publisher ships **no checksum or signature** for the Drive bundle; the
SHA-256 is a local reproducibility pin, **not** a publisher attestation
(`publisher_digest: null`).

## Genuine bounded streaming vs a rebranded whole-file forward

The official `Extractor` exposes **only** full-sequence inference — the runtime
audit (`api_stateful_audit` in `candidates_evidence.json`) resolves the causal
path's operators and finds no incremental/stateful method. Reading
`wesep/modules/separator/bsrnn.py` and `wesep/models/tse_bsrnn_spk.py`, the
**only** cross-time operator in the causal path is the per-band *unidirectional*
time LSTM `BSNet.band_rnn`. Everything else is per-frame:

* the `ChannelWiseLayerNorm` (cLN) normalises over channels *within one frame*;
* the bidirectional `band_comm` LSTM runs over the **frequency-band** axis, one
  time frame at a time (bands are not time);
* the TF-Map feature is computed per mix frame against the whole (fixed)
  enrollment;
* the speaker-context cross-attention queries each mix frame against the
  enrollment frames only;
* the complex masker is a stack of 1-wide convolutions.

`torch.stft`/`torch.istft` use `center=True` on a 512 window / 128 hop, so each
STFT frame uses `win//2 = 256` future samples: a **fixed algorithmic lookahead
of 16 ms**. A true bounded streaming adapter therefore needs only:

* the six `band_rnn` LSTM states `(h, c)` — fixed size, `O(1)` memory;
* a `win`-sized analysis sample buffer;
* a `win`-wide synthesis overlap-add buffer.

`backend.StreamFramer` owns the reflect-centred analysis framing, the synthesis
overlap-add (matching `torch.istft`'s `sum(window²)` envelope), the finalized-
sample decision and the tail drain. `backend.TorchCausalProcessor` runs only the
frames that belong to the current chunk through the model, carrying the six
`(h,c)` states. Each step reads **only the new samples of its chunk** plus the
fixed state and the `win` buffer; the prefix is never re-fed, and the input
history stays bounded to `win`. This is verified, not asserted:

* **Full-vs-chunk equivalence:** the bounded adapter reproduces the official
  full-sequence causal forward to float32 precision — `max_abs ≈ 4e-8`,
  `rel_rms ≈ 3e-7` on real clips, well inside the pre-registered tolerances.
* **Future invariance:** on a shared prefix with two different futures, the
  prefix output is identical up to the declared 256-sample lookahead.
* **State isolation / reset:** every clip is a fresh session starting from zero
  `(h,c)`; no state crosses clips or chunks of other clips.

### Supported chunk tiers

Pre-registered chunk tiers are **20 / 40 / 80 / 160 ms** (320 / 640 / 1280 /
2560 samples). The official frame hop is 128 samples = 8 ms, so 40/80/160 ms are
integer hop multiples (5/10/20 hops). 20 ms is *not* an integer hop multiple; it
is supported because the adapter decouples chunk boundaries from the hop grid via
internal sample buffering (each 20 ms chunk emits 2–3 hop frames). All tiers are
fixed before scoring; tiers are never chosen by output quality.

### Pre-registered tolerances (declared before any scoring)

| quantity | tolerance |
| --- | --- |
| full vs chunk max abs | `1e-3` |
| full vs chunk relative RMS | `1e-4` |
| full vs chunk SI-SDRi | `1e-2` dB |
| future-leak max abs (prefix beyond lookahead) | `1e-4` |

## Reproduce

Everything the experiment creates lives outside the git repository under
`~/.local/share/claudecodeui/voice-tse-realtse-causal` (dirs `0700`, files
`0600`):

```
<root>/pydeps/                     pinned CPU dependency dir
<root>/src/{wesep-real-tse,wespeaker}/
<root>/weights/realtse/            bundle + extracted tfmap_context_causal_100
<root>/same-corpus-v1/             the private run
```

The three acceptance stages are the exact AC commands:

```bash
python3 -I experiments/voice-tse-realtse-causal/run_eval.py \
  --prepare --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-causal" \
  --run-id same-corpus-v1
python3 -I experiments/voice-tse-realtse-causal/run_eval.py \
  --run --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-causal" \
  --run-id same-corpus-v1
python3 -I experiments/voice-tse-realtse-causal/run_eval.py \
  --check --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-causal" \
  --run-id same-corpus-v1
```

`--prepare` verifies the frozen corpus, clones the pinned sources, obtains and
verifies the pinned checkpoint bundle (a previously downloaded, SHA-verified
copy is reused rather than re-downloaded), provisions the private dependency
dir, audits whether the official API exposes incremental state, runs the
**synthetic** adapter-equivalence + future-leak self-tests, and only then
preregisters the model identity, chunk tiers, tolerances, delay/seed, inputs and
the read-only parent baseline. It refuses to overwrite a differing frozen run
and fails closed if the upstream quality baseline or licences cannot be verified.

`--run` is deny-network (a fail-closed socket guard; the self-test must block)
and resumable. A completed per-sample checkpoint is reused only if its `.npy`
hash still matches. It never overwrites a completed run. It produces (a) the
full-sequence causal arm through the official API, (b) the bounded chunk-
streaming arm at every pre-registered tier with per-chunk timing/state receipts,
(c) full-vs-chunk equivalence + real-clip future invariance, (d) the ASR proxy,
(e) cold/warm streaming benchmarks (2 trials per tier, 2 repeats each), and
(f) the paired quality (causal vs offline; causal vs chunked).

`--check` is the independent verifier: it re-derives every binding and metric
from the stored bytes; the producer's numbers are never trusted.

## Acceptance commands (final code, real run)

| command | exit |
| --- | --- |
| `python3 -I -m unittest discover -s experiments/voice-tse-realtse-causal/tests -p test_eval.py -v` | `0` (28 tests OK) |
| `run_eval.py --prepare …` | `0` |
| `run_eval.py --run …` | `0` |
| `check_eval.py --require-real-full-run --check-streaming` | `0` |
| `check_eval.py --check-quality --check-parent-baseline` | `0` |
| `check_eval.py --check-latency --check-execution --check-private --check-readonly` | `0` |
| `run_eval.py --check …` | `0` |

Environment: `causal-full` = full-sequence causal through the official API;
`chunked` = the bounded adapter at the given tier. Deltas are dB, SI-SDRi.

| set | n | causal-full | chunked 20/40/80/160 ms | causal−offline |
| --- | ---: | ---: | ---: | ---: |
| overall | 20 | **10.07** | 10.07 (all tiers) | **−1.10** |
| user | 8 | 1.46 | 1.46 | — |
| corpus | 12 | 15.82 | 15.82 | — |
| SNR −5 | 5 | 8.96 | 8.96 | — |
| SNR 0 | 5 | 12.31 | 12.31 | — |
| SNR +5 | 5 | 9.43 | 9.43 | — |
| SNR +10 | 5 | 9.60 | 9.60 | — |

* **Full vs chunked (same weights):** the two arms agree to `−1e-6` dB
  (SI-SDRi) and `≤ 6e-8` (`max_abs`) at every tier — the bounded streaming
  execution is the same model, exactly.
* **Causal vs offline (`tfmap_context_100`):** causal-full is `−1.10` dB below
  the offline checkpoint overall. This is **two different pretrained
  checkpoints**, not a causality ablation; it is disclosed as such.
* **Future invariance (real clip):** identical prefix output (`max_abs 0.0`
  over 63 488 prefix samples, beyond the 512-sample boundary margin) for two
  different futures.

### Per-chunk latency (deadline = the chunk's own duration)

Serial CPU, `<= 4` threads, per-chunk wall over all 20 clips at each tier:

| tier | p50 | p95 | p99 | deadline misses |
| ---: | ---: | ---: | ---: | ---: |
| 20 ms | 43.0 ms | 50.1 ms | 57.9 ms | 7 780 (all chunks) |
| 40 ms | 46.9 ms | 49.8 ms | 59.4 ms | 3 892 |
| 80 ms | 53.4 ms | 55.8 ms | 57.6 ms | 1 |
| 160 ms | 64.1 ms | 67.4 ms | 69.8 ms | 0 |

This is an honest negative performance result: on this shared CPU host the
adapter cannot meet a 20 ms or 40 ms per-chunk deadline (per-step Python/torch
dispatch dominates a ~2-3-frame chunk), and only the 160 ms tier is comfortably
real-time. Whole-file RTF is never used as a streaming claim; the lookahead is
the declared 256 samples (16 ms), and the first output appears one chunk after
the lookahead is available.

## Artifact identities (this run)

```
contract.json        345343798f19b2be93be90daa258fe1342be57cc0768f37194c697e1cef22184
preregistration.json f67e8e308ea14bc57ed298072dae288eff4511ea17b5bda5c5efaef9432dc374
run_manifest.json    010a7b0cbf072f6f13dc01afe5638194152772ca2a3c82301163b76d2bd21e0e
summary.json         c27ad7bd1421aab16e069a1d7d3a4f5484bbfe6ee0e8ae8a89e9d7df05f3ebd8
baseline_paired.json f9db760fc9dabbf25a1ac9012c9f6c4138e40f24121d8c897f71a44b4c481a9d
hash_manifest.json   6945df3d0cf8e139a1bb323847ca566581d3aaa36b77de1931a185038125c366
stream_equivalence.json e2737e3b5229242144b0fce2e941328a27daa575f6a816204a4ddb7fe04a8c47
checkpoint config.yaml 786230c34b7f40f4a23eb1dd791d917010e74443a7e8125eee7e9f14fae0224b
checkpoint avg_model.pt 97c01b79b0cf1a5b914a4a3bc1113c1864752ebdd320f528e77a53202447fef2
```

The run is checkpointed and resumable across invocations; `run_manifest.json`'s
`wall_seconds` is the completing invocation while the per-chunk / per-clip
records carry the actual execution cost. Max RSS ≈ 797 MB, run disk ≈ 59 MB.

## Budget / resume

Pre-registered before scoring: wall ≤ 7 200 s, disk ≤ 12 GiB, max RSS ≤ 8 GiB,
threads ≤ 4, per-clip full-causal inference ≤ 300 s, per-clip streaming ≤ 900 s,
2 benchmark trials × 2 repeats per tier. A per-sample checkpoint
(`signals/<id>.npy` + `samples/<id>.json`, and per tier
`stream/<tier>/signals/<id>.npy` + `stream/<tier>/records/<id>.json`) lets an
interrupted `--run` resume. A completed run is never overwritten. Exceeding a
budget fails closed.

## ASR

The same-crop reference is the clean segment transcribed by the local offline
SenseVoice model (`model.int8.onnx` sha256
`c71f0ce0…cd51`, 239 233 841 B; `tokens.txt` sha256 `f449eb28…a1dc`). There is
**no exact same-crop ground truth** in this corpus, so the reported ASR number is
a **non-ground-truth text-agreement proxy**, never CER/WER truth. The stored
full-recording transcript is recorded only as the rejected reference.

## Licence boundaries

REAL-TSE's README (pinned `fc05a7d0…6b94`) states the inference code and the
model parameters are **Apache-2.0**, with third-party pretrained parameters
(including the WeSpeaker ECAPA-TDNN weights) remaining under their upstream
licences. The pinned repository has **no separate LICENSE/NOTICE file**. A public
download is not by itself a licence grant. This is a research evaluation; it
makes no product-deployment claim for the checkpoint.

## Reading limits

* Not a pure SNR dose-response: different SNR levels use different interferers.
  There is **no target-absent arm**.
* The causal-vs-offline comparison is a **different pretrained checkpoint**, not
  a causality ablation; the causal-vs-chunked comparison (same weights) isolates
  the execution difference.
* This is **not** an exhaustive 2026 global-SOTA ranking.
* A quality win or loss is not an admission gate: a negative or partial result is
  still a completed evaluation.
* One frozen corpus (5 items, 20 mixtures) — no claim beyond it.
* The bounded streaming adapter is *this experiment's* contract, built because
  the official API is full-sequence only; it is verified equal to the official
  causal forward within tolerance, and is not presented as an official REAL-TSE
  streaming product.
