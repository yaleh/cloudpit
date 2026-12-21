"""Shared primitives for the REAL-TSE ``tfmap_context_causal_100`` streaming
evaluation.

The module is importable with the standard library plus NumPy only, so the unit
tests (and ``check_eval.py``) work under ``python3 -I`` where torch,
torchaudio, SciPy, soundfile and sherpa-onnx are *not* importable.  Every heavy
dependency is imported lazily inside the function that needs it, except the
NumPy-only streaming framer / overlap-add core, which is always available.

Why a bounded adapter is possible
---------------------------------
The causal checkpoint only changes one thing versus the offline checkpoint:
``separator.causal: true`` makes the time-axis recurrences *unidirectional*.
Concretely, in ``wesep/models/tse_bsrnn_spk.py`` / ``bsrnn.py`` the ONLY
cross-time operation in the causal path is the per-band unidirectional LSTM
``BSNet.band_rnn``.  Everything else is per-frame:

* the ``ChannelWiseLayerNorm`` (cLN) used when ``causal`` normalises over
  channels *within one time frame*;
* the bidirectional ``band_comm`` LSTM runs over the *frequency-band* axis, one
  time frame at a time (the band axis is not time);
* the TF-Map feature is computed per mix frame against the whole (fixed)
  enrollment;
* the speaker-context cross-attention queries each mix frame against the
  enrollment frames only;
* the complex masker is a stack of 1-wide convolutions over feature channels.

The STFT/ISTFT use ``torch.stft``/``torch.istft`` with ``center=True`` on a
512-sample window / 128-sample hop, so each STFT frame uses ``win//2 = 256``
future samples: a *fixed* algorithmic lookahead of 16 ms.  A true bounded
streaming adapter therefore needs only (a) the six ``band_rnn`` LSTM states,
(b) a ``win``-sized analysis sample buffer, and (c) a ``win``-wide synthesis
overlap-add buffer.  Its per-step cost and memory are ``O(chunk)``/``O(win)``;
it never re-reads the prefix.  This adapter is verified equal to the official
full-sequence causal forward to float32 precision (max abs diff ``~4e-8`` on a
real clip) and is what ``run_eval.py`` drives.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import math
import os
import pwd
import struct
import sys
import time
import wave

import numpy as np

# --------------------------------------------------------------------------- #
# identity / frozen constants
# --------------------------------------------------------------------------- #

try:
    REAL_HOME = pwd.getpwuid(os.getuid()).pw_dir
except KeyError:  # pragma: no cover
    REAL_HOME = os.path.expanduser("~")

SHARE_ROOT = os.path.join(REAL_HOME, ".local", "share", "claudecodeui")
ROUND1_ROOT = os.path.join(SHARE_ROOT, "voice-tse-round1")
PROVISION_ROOT = os.path.join(SHARE_ROOT, "voice-tse-realtse-causal")
#: read-only integrated evaluator / corpus (consumed, never written)
UPSTREAM_ROOT = os.path.abspath(os.path.join(
    os.path.dirname(__file__), "..", "voice-tse-model-compare"))
UPSTREAM_RUN_ID = "same-corpus-v1"
UPSTREAM_RUN = os.path.join(SHARE_ROOT, "voice-tse-model-compare",
                            UPSTREAM_RUN_ID)
#: the parent offline-quality run (``tfmap_context_100``) — read-only baseline
PARENT_PROVISION_ROOT = os.path.join(SHARE_ROOT, "voice-tse-realtse-offline")
PARENT_RUN_ID = "same-corpus-v1"
PARENT_RUN = os.path.join(PARENT_PROVISION_ROOT, PARENT_RUN_ID)
PARENT_MODEL_ID = "realtse-tfmap_context_100"

SAMPLE_RATE = 16000
ENROLL_SECONDS = 3.0
ENROLL_SAMPLES = int(ENROLL_SECONDS * SAMPLE_RATE)  # 48000
SNR_LEVELS_DB = (-5.0, 0.0, 5.0, 10.0)
GROUP_USER = "user"
GROUP_CORPUS = "corpus"

#: Frozen Round-1 manifest (the same pin the comparison task verified).
FROZEN_MANIFEST_SHA256 = (
    "e89dff7e648908c69140dbea68e3eeebd2955151d717417a2ed0ac2a0b603b54"
)
FROZEN_MANIFEST_SCHEMA = "voice-tse-round1/manifest@1"

#: Read-only upstream evaluator pin (experiments/voice-tse-model-compare).
UPSTREAM_BACKENDS_SHA256 = (
    "497ea3ae02505c99162d1cb2ca1aac37076bbf873ce04e5f17fa096b5a0e79d2"
)
UPSTREAM_RUN_PINS = {
    "hash_manifest.json":
        "4be55bf3fd9cc747dc02ded35e87de75fedeec4cc9f342e377fbd696a797ddc8",
    "summary.json":
        "cf7dcb5593e84038a4a0a69814af226f3e7557c0d8fe1c1183bd2e4167c57108",
    "run_manifest.json":
        "8da93e9f43a326010ca7b71f8f2348236b23e18fbec13094222db65b07277b1a",
}

#: Parent offline-quality run pins (read-only; the shared baseline identity).
#: Values are recomputed at prepare time and re-verified by the checker.
PARENT_RUN_PINS = {
    "run_manifest.json":
        "a541fd9afe1fc945bfdd1c70b14e13b1154e838e24fb8609bf40bb54f2bb9aa2",
    "summary.json":
        "f6ac410e6a34f7d3a358fcf1ff57223c52f6c439546df1672ce078bb4dd5ae0b",
    "baseline_paired.json":
        "ae59b34e8a3d54da4d453bef11e22a044a470b979f63f4e1730e0ff9beeb76ce",
    "hash_manifest.json":
        "58740e4d6a8d4e06ee6428b5e7642ea85600de2dfa8198b75f09ac3734e8db70",
    "contract.json":
        "345343798f19b2be93be90daa258fe1342be57cc0768f37194c697e1cef22184",
    "preregistration.json":
        "183bc2fcc764c174319b246aed47602035212d107a603eed0111c80b820d16f5",
}
PARENT_CHECKPOINT_MEMBERS = {
    "tfmap_context_100/config.yaml":
        "6244ae88c64a1830c30542b8b90337256334601abd2d30c763d664cff34d2db0",
    "tfmap_context_100/avg_model.pt":
        "0447f4abe3d033620eef8a7a345c3f75226e36ce896c6a51a8cf9bd75d028215",
}

#: The model under test and the exact REAL-TSE commit / API.
MODEL_ID = "realtse-tfmap_context_causal_100"
CHECKPOINT_ID = "tfmap_context_causal_100"
REAL_TSE_REPO = "https://github.com/REAL-TSE/wesep-real-tse"
REAL_TSE_REVISION = "d9ed77d788e9bc8ca08d15854defe404e4593773"
REAL_TSE_FILES = {
    "evaluate.py":
        "c9c6ecb314e5f47a2ae874bddcc45cfd615d99061a50fffaa0c6f577429fa24e",
    "wesep/cli/extractor.py":
        "0e7d46020db1fc5574128250554474b35a491bcc915a3dc6d3cab84cd98f8d19",
    "wesep/models/tse_bsrnn_spk.py":
        "adc95703638ce4ca62637eef95fba832d5469e79d8b0f4cd8d0a26c0b5a07d9d",
    "wesep/modules/separator/bsrnn.py":
        "db77ef6facb7366909e82211044f4be7c0c60d67b03a5509ae528e379ea1c4f1",
    "wesep/modules/speaker/spk_frontend.py":
        "122826da5ca24e363545828123b0fe605146bcb6b2f2ab5a7169317bd0b409ce",
    "wesep/modules/speaker/encoder.py":
        "97ef5c84f7464fe317dfbbb921a4d3168c900b8b27619c38df8dad161cdb3f13",
    "README.md":
        "fc05a7d0de5e3765eb3c3f5367cad379444407c2ed629f57bcd31f16f5366b94",
}
WESPEAKER_REPO = "https://github.com/wenet-e2e/wespeaker"
WESPEAKER_REVISION = "8f53b6485d9f88a207bd17e7f8dba899495ec794"
WESPEAKER_FILES = {
    "wespeaker/models/speaker_model.py":
        "5122d218b2f1b25eeb489c0cf7771594438c35f0b6265e6234ef6d9ab4e7a5e7",
    "wespeaker/models/ecapa_tdnn.py":
        "a671c9944b77752eff3feb274f885ea1bd257ff745d5634093e42548bd194ecb",
}

#: Google-Drive bundle that ships the four official checkpoints.
BUNDLE_URL = (
    "https://drive.usercontent.google.com/download"
    "?id=1M4UqK2A2EeHmQ0pCevYqBgaYn3RvklgC&export=download&confirm=t"
)
BUNDLE_FILENAME = "real-tse-ckpt.zip"
BUNDLE_SHA256 = (
    "0a7e44050b1235db209181d7cda29ac93487fbb981ec768d3062b3243c49ce98"
)
BUNDLE_BYTES = 1048798335
#: the causal checkpoint members (verified by prepare from the bundle).
CHECKPOINT_MEMBERS = {
    "tfmap_context_causal_100/config.yaml": {
        "sha256": "786230c34b7f40f4a23eb1dd791d917010e74443a7e8125eee7e9f14fae0224b",
        "bytes": 2431,
    },
    "tfmap_context_causal_100/avg_model.pt": {
        "sha256": "97c01b79b0cf1a5b914a4a3bc1113c1864752ebdd320f528e77a53202447fef2",
        "bytes": 278268439,
    },
}

#: Fixed input/scoring protocol (identical to the parent offline task).
MODEL_API = "wesep.cli.extractor.Extractor.extract_speech_from_pcm"
DELAY_SAMPLES = 0
OUTPUT_NORM = False
WAVEFORM_NORM = True
VAD = False
RESAMPLE_RATE = 16000
DITHER = 1.0
SAMPLE_SEED = 42

MAX_THREADS = 4
BENCH_TRIALS = 2
BENCH_INFER_REPEATS = 2
MAX_OUTPUT_ABS = 64.0
MIN_RMS = 1e-5
TOL = 1e-4

#: Separator / STFT geometry (read from the checkpoint config, re-asserted).
WIN = 512
HOP = 128
ALGORITHMIC_LOOKAHEAD_SAMPLES = WIN // 2  # 256 samples = 16 ms STFT lookahead

#: Pre-registered chunk tiers (milliseconds and samples).  20/40/80/160 ms.
CHUNK_TIERS_MS = (20, 40, 80, 160)
CHUNK_TIERS_SAMPLES = tuple(int(round(ms * SAMPLE_RATE / 1000.0))
                            for ms in CHUNK_TIERS_MS)  # 320,640,1280,2560

#: Pre-registered numeric tolerances (declared BEFORE any scoring).
FULL_CHUNK_MAX_ABS_TOL = 1e-3      # |full - chunked| max abs (float32)
FULL_CHUNK_REL_RMS_TOL = 1e-4      # relative RMS error
FULL_CHUNK_SI_SDRI_TOL_DB = 1e-2   # |SI-SDRi(full) - SI-SDRi(chunked)| dB
FUTURE_LEAK_TOL = 1e-4             # prefix invariance under a perturbed future

BUDGET = {
    "max_wall_seconds": 7200,
    "max_disk_bytes": 12 * 1024 * 1024 * 1024,
    "max_rss_bytes": 8 * 1024 * 1024 * 1024,
    "max_threads": MAX_THREADS,
    "per_clip_seconds": 300,
    "per_clip_stream_seconds": 900,
    "bench_trials_per_tier": BENCH_TRIALS,
    "bench_infer_repeats": BENCH_INFER_REPEATS,
}

#: ASR (local, offline) identity — a same-crop clean-ASR *proxy*, never GT.
ASR_MODEL_DIR = "/home/yale/work/sv-probe/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
ASR_FILES = ("model.int8.onnx", "tokens.txt")
ASR_NOTE = ("non-ground-truth same-crop clean-ASR text-agreement proxy; the "
            "stored full-recording transcript is NOT a same-crop ground truth "
            "and its old CER/WER is not reported as truth")

MOCK_MARKERS = ("mock", "fixture", "placeholder", "random_weight", "dummy",
                "synthetic", "fake")


class ContractError(Exception):
    """Raised when a frozen contract / artifact is missing, tampered or invalid."""


# --------------------------------------------------------------------------- #
# hashing / IO helpers
# --------------------------------------------------------------------------- #

def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def ensure_dir(path: str, mode: int = 0o700) -> str:
    os.makedirs(path, exist_ok=True)
    os.chmod(path, mode)
    return path


def write_bytes_private(path: str, data: bytes) -> str:
    ensure_dir(os.path.dirname(path))
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    os.chmod(path, 0o600)
    return path


def write_json_private(path: str, obj) -> str:
    data = json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    return write_bytes_private(path, data.encode("utf-8"))


def read_json(path: str):
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def now_utc() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# --------------------------------------------------------------------------- #
# WAV / npy IO (16 kHz mono 16-bit PCM for the frozen corpus)
# --------------------------------------------------------------------------- #

def read_wav_pcm16(path: str) -> dict:
    if not os.path.isfile(path):
        raise ContractError(f"missing input: {path}")
    try:
        with wave.open(path, "rb") as wf:
            channels = wf.getnchannels()
            rate = wf.getframerate()
            width = wf.getsampwidth()
            frames = wf.getnframes()
            raw = wf.readframes(frames)
    except (wave.Error, EOFError) as exc:  # pragma: no cover - defensive
        raise ContractError(f"not a readable PCM wav: {path}: {exc}")
    if channels != 1:
        raise ContractError(f"non-mono input ({channels} channels): {path}")
    if width != 2:
        raise ContractError(f"sample width {width * 8} bit != 16 bit PCM: {path}")
    if frames <= 0:
        raise ContractError(f"empty audio (0 frames): {path}")
    pcm = np.frombuffer(raw, dtype="<i2").copy()
    if pcm.size != frames:
        raise ContractError(f"truncated audio ({pcm.size}/{frames} frames): {path}")
    return {"pcm": pcm, "sample_rate": rate, "frames": frames,
            "sha256": sha256_file(path)}


def read_wav_float16k(path: str) -> np.ndarray:
    info = read_wav_pcm16(path)
    if info["sample_rate"] != SAMPLE_RATE:
        raise ContractError(
            f"sample rate {info['sample_rate']} != {SAMPLE_RATE}: {path}")
    signal = info["pcm"].astype(np.float64) / 32768.0
    if signal.size == 0 or float(np.sqrt(np.mean(signal * signal))) < MIN_RMS:
        raise ContractError(f"zero-level audio: {path}")
    return signal


def pcm16_to_float(pcm) -> np.ndarray:
    return np.asarray(pcm, dtype=np.int16).astype(np.float64) / 32768.0


def quantize_float_to_pcm16(signal) -> np.ndarray:
    x = np.clip(np.asarray(signal, dtype=np.float64), -1.0, 1.0)
    return np.round(x * 32767.0).astype("<i2")


def wav_bytes_from_pcm16(pcm, sample_rate: int = SAMPLE_RATE) -> bytes:
    import io
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(np.asarray(pcm, dtype="<i2").tobytes())
    return buf.getvalue()


def write_wav_private(path: str, signal, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    pcm = quantize_float_to_pcm16(signal)
    write_bytes_private(path, wav_bytes_from_pcm16(pcm, sample_rate))
    return pcm.astype(np.float64) / 32768.0


def write_npy_private(path: str, arr) -> str:
    import io
    buf = io.BytesIO()
    np.save(buf, np.asarray(arr, dtype=np.float32), allow_pickle=False)
    return write_bytes_private(path, buf.getvalue())


def read_npy(path: str) -> np.ndarray:
    return np.load(path, allow_pickle=False)


def float32_pcm_hash(pcm_int16) -> str:
    values = [int(s) / 32768.0 for s in np.asarray(pcm_int16, dtype=np.int16)]
    packed = struct.pack("<%df" % len(values), *values)
    return sha256_bytes(packed)


def float32_array_hash(arr) -> str:
    return sha256_bytes(np.asarray(arr, dtype="<f4").tobytes())


# --------------------------------------------------------------------------- #
# upstream (read-only) evaluator
# --------------------------------------------------------------------------- #

def load_upstream_backends():
    """Import the integrated comparison evaluator after verifying its pin."""
    path = os.path.join(UPSTREAM_ROOT, "backends.py")
    if not os.path.isfile(path):
        raise ContractError(f"missing upstream evaluator: {path}")
    got = sha256_file(path)
    if got != UPSTREAM_BACKENDS_SHA256:
        raise ContractError(
            f"upstream evaluator changed: {got} != {UPSTREAM_BACKENDS_SHA256}")
    if "vtro_upstream_backends" in sys.modules:
        return sys.modules["vtro_upstream_backends"]
    spec = importlib.util.spec_from_file_location(
        "vtro_upstream_backends", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    sys.modules["vtro_upstream_backends"] = mod
    return mod


def verify_upstream_run() -> dict:
    """Verify the pinned, read-only comparison run and return its identity."""
    if not os.path.isdir(UPSTREAM_RUN):
        raise ContractError(f"missing upstream run: {UPSTREAM_RUN}")
    for name, want in UPSTREAM_RUN_PINS.items():
        path = os.path.join(UPSTREAM_RUN, name)
        if not os.path.isfile(path):
            raise ContractError(f"missing upstream artifact: {path}")
        got = sha256_file(path)
        if got != want:
            raise ContractError(f"upstream {name} changed: {got} != {want}")
    return {
        "root": UPSTREAM_RUN,
        "run_id": UPSTREAM_RUN_ID,
        "hash_manifest_sha256": UPSTREAM_RUN_PINS["hash_manifest.json"],
        "summary_sha256": UPSTREAM_RUN_PINS["summary.json"],
        "run_manifest_sha256": UPSTREAM_RUN_PINS["run_manifest.json"],
        "evaluator_sha256": UPSTREAM_BACKENDS_SHA256,
    }


def verify_parent_run() -> dict:
    """Verify the pinned parent offline-quality run (read-only baseline)."""
    if not os.path.isdir(PARENT_RUN):
        raise ContractError(f"missing parent run: {PARENT_RUN}")
    for name, want in PARENT_RUN_PINS.items():
        path = os.path.join(PARENT_RUN, name)
        if not os.path.isfile(path):
            raise ContractError(f"missing parent artifact: {path}")
        got = sha256_file(path)
        if got != want:
            raise ContractError(f"parent {name} changed: {got} != {want}")
    weights_dir = os.path.join(PARENT_PROVISION_ROOT, "weights", "realtse",
                               "tfmap_context_100")
    for rel, want in PARENT_CHECKPOINT_MEMBERS.items():
        p = os.path.join(PARENT_PROVISION_ROOT, "weights", "realtse", rel)
        if not os.path.isfile(p):
            raise ContractError(f"missing parent checkpoint member: {p}")
        got = sha256_file(p)
        if got != want:
            raise ContractError(f"parent {rel} changed: {got} != {want}")
    return {
        "root": PARENT_RUN,
        "run_id": PARENT_RUN_ID,
        "model_id": PARENT_MODEL_ID,
        "pins": dict(PARENT_RUN_PINS),
        "checkpoint_members": dict(PARENT_CHECKPOINT_MEMBERS),
        "weights_dir": weights_dir,
    }


def frozen_contract() -> dict:
    """Re-derive the frozen Round-1 contract through the upstream evaluator."""
    manifest = verify_manifest()
    B = load_upstream_backends()
    return B.build_contract(manifest, ROUND1_ROOT)


def verify_manifest(path: str | None = None,
                    expected_sha256: str = FROZEN_MANIFEST_SHA256) -> dict:
    manifest_path = path or os.path.join(ROUND1_ROOT, "manifest.json")
    if not os.path.isfile(manifest_path):
        raise ContractError(f"frozen manifest missing: {manifest_path}")
    got = sha256_file(manifest_path)
    if got != expected_sha256:
        raise ContractError(
            f"manifest hash {got} != frozen {expected_sha256}")
    return read_json(manifest_path)


def verify_reference_window(source_path: str, window_start_sample: int,
                            samples: int, expected_source_sha256: str,
                            expected_pcm_sha256: str) -> np.ndarray:
    info = read_wav_pcm16(source_path)
    if info["sha256"] != expected_source_sha256:
        raise ContractError(
            f"reference source hash {info['sha256']} != {expected_source_sha256}")
    window = info["pcm"][int(window_start_sample):int(window_start_sample) + samples]
    if window.size != samples:
        raise ContractError(
            f"reference window truncated: {window.size} != {samples}")
    got = float32_pcm_hash(window)
    if got != expected_pcm_sha256:
        raise ContractError(
            f"reference PCM hash {got} != {expected_pcm_sha256}")
    return window


def verify_output_artifact(record: dict, base_dir: str) -> dict:
    """Verify a stored output is a genuine, finite float32 artifact."""
    npy = os.path.join(base_dir, record.get("output_npy", ""))
    if not os.path.isfile(npy):
        raise ContractError(f"{record.get('sample_id')}: missing output npy")
    got = sha256_file(npy)
    if got != record.get("output_npy_sha256"):
        raise ContractError(
            f"{record.get('sample_id')}: output npy hash {got} != stored")
    arr = read_npy(npy)
    if arr.dtype.name != "float32":
        raise ContractError(f"{record.get('sample_id')}: output not float32")
    if arr.size != record.get("length"):
        raise ContractError(f"{record.get('sample_id')}: output length mismatch")
    if not bool(np.isfinite(arr).all()):
        raise ContractError(f"{record.get('sample_id')}: non-finite output")
    if float(np.max(np.abs(arr))) > MAX_OUTPUT_ABS:
        raise ContractError(f"{record.get('sample_id')}: output exceeds MAX_OUTPUT_ABS")
    if float32_array_hash(arr) != record.get("float32_output_sha256"):
        raise ContractError(f"{record.get('sample_id')}: float32 hash mismatch")
    wav = os.path.join(base_dir, record.get("listening_wav", ""))
    if not os.path.isfile(wav):
        raise ContractError(f"{record.get('sample_id')}: missing listening wav")
    if sha256_file(wav) != record.get("listening_wav_sha256"):
        raise ContractError(
            f"{record.get('sample_id')}: listening wav hash mismatch")
    return {"npy": npy, "wav": wav, "length": int(arr.size)}


def verify_stream_artifact(record: dict, base_dir: str) -> np.ndarray:
    """Verify a stored streaming output is a genuine finite float32 artifact."""
    npy = os.path.join(base_dir, record.get("output_npy", ""))
    if not os.path.isfile(npy):
        raise ContractError(f"{record.get('sample_id')}: missing stream npy")
    got = sha256_file(npy)
    if got != record.get("output_npy_sha256"):
        raise ContractError(
            f"{record.get('sample_id')}: stream npy hash {got} != stored")
    arr = read_npy(npy)
    if arr.dtype.name != "float32":
        raise ContractError(f"{record.get('sample_id')}: stream not float32")
    if arr.size != record.get("length"):
        raise ContractError(f"{record.get('sample_id')}: stream length mismatch")
    if not bool(np.isfinite(arr).all()):
        raise ContractError(f"{record.get('sample_id')}: non-finite stream output")
    if float(np.max(np.abs(arr))) > MAX_OUTPUT_ABS:
        raise ContractError(f"{record.get('sample_id')}: stream exceeds MAX_OUTPUT_ABS")
    if float32_array_hash(arr) != record.get("float32_output_sha256"):
        raise ContractError(f"{record.get('sample_id')}: stream float32 hash mismatch")
    return arr


# --------------------------------------------------------------------------- #
# network guard (deny-network during run + ASR)
# --------------------------------------------------------------------------- #

_GUARD_STATE = {}


def install_network_guard() -> dict:
    """Fail-closed socket guard; leaves the process unable to open sockets."""
    import socket
    if _GUARD_STATE.get("installed"):
        return {k: v for k, v in _GUARD_STATE.items() if k != "real"}
    real_connect = socket.socket.connect
    real_connect_ex = socket.socket.connect_ex
    real_create = socket.create_connection

    def _blocked(*_a, **_k):
        raise ContractError("network access is disabled during the offline run")

    socket.socket.connect = _blocked
    socket.socket.connect_ex = _blocked
    socket.create_connection = _blocked
    blocked_ok = False
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(0.2)
        try:
            s.connect(("127.0.0.1", 9))
        except ContractError:
            blocked_ok = True
        finally:
            s.close()
    except Exception:
        blocked_ok = False
    _GUARD_STATE.clear()
    _GUARD_STATE.update({
        "installed": True,
        "self_test_blocked": blocked_ok,
        "mechanism": "socket.socket.connect/connect_ex/create_connection raise",
        "real": (real_connect, real_connect_ex, real_create),
    })
    return {k: v for k, v in _GUARD_STATE.items() if k != "real"}


def restore_network_guard() -> None:
    import socket
    real = _GUARD_STATE.get("real")
    if real:
        socket.socket.connect, socket.socket.connect_ex, socket.create_connection = real
    _GUARD_STATE.clear()


def guard_evidence() -> dict:
    return {k: v for k, v in _GUARD_STATE.items() if k != "real"}


# --------------------------------------------------------------------------- #
# streaming framer (NumPy-only: analysis framing + synthesis OLA)
# --------------------------------------------------------------------------- #

def hann_window(win: int) -> np.ndarray:
    """Periodic Hann window, matching torch.hann_window(win) (periodic=True)."""
    n = np.arange(win, dtype=np.float64)
    return (0.5 - 0.5 * np.cos(2.0 * np.pi * n / win)).astype(np.float32)


class StreamFramer:
    """Bounded-memory sample -> analysis-frame -> synthesis-OLA streaming core.

    The only cross-frame work is delegated to ``frame_fn``:

        frame_fn(frames: np.ndarray[T_c, win] float32, state) \
            -> (out_frames: np.ndarray[T_c, win] float32, new_state)

    This core owns: reflect-centred analysis framing on the hop grid, the
    synthesis overlap-add with the Hann window and the ``sum(window^2)``
    envelope normalisation (matching ``torch.istft``), the decision of which
    output samples are final, and the tail drain.  It never buffers more than a
    ``win``-sized input history and a ``win``-wide synthesis window of *live*
    state; the emitted output is returned to the caller (who may accumulate it),
    which is not part of the adapter's streaming state.
    """

    def __init__(self, win: int, hop: int, frame_fn, state):
        self.win = int(win)
        self.hop = int(hop)
        self.pad = self.win // 2
        self.hann = hann_window(self.win)
        self.frame_fn = frame_fn
        self.state = state
        self.reset()

    def reset(self):
        self.hist = np.zeros(0, np.float32)
        self.hist_start = 0
        self.abs_in = 0
        self.next_frame = 0
        self.prefix = None
        self.ola = np.zeros(0, np.float32)
        self.env = np.zeros(0, np.float32)
        self.emit_pc = self.pad
        self.max_history = 0

    def _frame_vec(self, ws: int, flush: bool) -> np.ndarray:
        win = self.win
        pad = self.pad
        idx = np.arange(ws, ws + win)
        frame = np.zeros(win, np.float32)
        left = idx < 0
        if left.any():
            frame[left] = self.prefix[idx[left] + pad]
        mid = (idx >= 0) & (idx < self.abs_in)
        if mid.any():
            frame[mid] = self.hist[idx[mid] - self.hist_start]
        right = idx >= self.abs_in
        if right.any():
            if not flush:
                raise ContractError("streaming framer needed a future sample")
            L = self.abs_in
            rk = idx[right]
            # reflect right padding: input index L+k -> input[L-2-k]
            frame[right] = self.hist[(L - 2 - (rk - L)) - self.hist_start]
        return frame

    def _ola_add(self, ws: int, synth: np.ndarray) -> None:
        pc = ws + self.pad
        hi = pc + self.win
        if pc < 0:
            raise ContractError("negative OLA position")
        if hi > self.ola.size:
            g = hi - self.ola.size
            self.ola = np.concatenate([self.ola, np.zeros(g, np.float32)])
            self.env = np.concatenate([self.env, np.zeros(g, np.float32)])
        self.ola[pc:hi] += synth * self.hann
        self.env[pc:hi] += self.hann * self.hann

    def _drain(self, flush: bool) -> np.ndarray:
        if self.prefix is None:
            raise ContractError("stream is shorter than the STFT lookahead")
        win = self.win
        hop = self.hop
        pad = self.pad
        frames = []
        starts = []
        if flush:
            L = self.abs_in
            # torch.istft(center=True) returns (n_frames-1)*hop samples where
            # n_frames = 1 + L//hop, i.e. exactly (L//hop)*hop samples even when
            # L is not a multiple of hop.  Emit only that many output samples.
            last = L // hop
            while self.next_frame <= last:
                m = self.next_frame
                ws = m * hop - pad
                frames.append(self._frame_vec(ws, True))
                starts.append(ws)
                self.next_frame += 1
        else:
            while True:
                m = self.next_frame
                ws = m * hop - pad
                we = ws + win
                if we > self.abs_in:
                    break
                frames.append(self._frame_vec(ws, False))
                starts.append(ws)
                self.next_frame += 1
        if frames:
            arr = np.stack(frames)
            synth, self.state = self.frame_fn(arr, self.state)
            for ws, sy in zip(starts, synth):
                self._ola_add(ws, sy)
        if flush:
            out_len = (self.abs_in // hop) * hop
            end_pc = pad + out_len
        else:
            end_pc = self.next_frame * hop
        hi = min(end_pc, self.ola.size)
        out = np.zeros(0, np.float32)
        if hi > self.emit_pc:
            out = (self.ola[self.emit_pc:hi] /
                   np.maximum(self.env[self.emit_pc:hi], 1e-8)).astype(np.float32)
            self.emit_pc = hi
        # bound the input history to what the next analysis frame needs, but
        # never drop the last pad+2 samples (needed for the tail reflect at flush)
        keep_from = max(self.next_frame * hop - pad, 0)
        keep_from = min(keep_from, max(0, self.abs_in - (self.pad + 2)))
        if keep_from > self.hist_start:
            d = keep_from - self.hist_start
            if d <= self.hist.size:
                self.hist = self.hist[d:]
                self.hist_start = keep_from
        self.max_history = max(self.max_history, self.hist.size)
        return out

    def feed(self, chunk) -> np.ndarray:
        chunk = np.asarray(chunk, np.float32).reshape(-1)
        self.hist = np.concatenate([self.hist, chunk])
        self.abs_in += chunk.size
        if self.prefix is None and self.abs_in >= self.pad + 1:
            self.prefix = np.pad(self.hist[:self.pad + 1], (self.pad, 0),
                                 mode="reflect")[:self.pad].copy()
        return self._drain(False)

    def flush(self) -> np.ndarray:
        return self._drain(True)


# --------------------------------------------------------------------------- #
# torch causal streaming processor (lazy torch)
# --------------------------------------------------------------------------- #

def import_realtse(repo_root: str, wespeaker_root: str):
    """Import the official REAL-TSE package from the pinned checkout."""
    import types
    for p in (repo_root, wespeaker_root):
        if p not in sys.path:
            sys.path.insert(0, p)
    if "wespeaker" not in sys.modules:
        pkg = types.ModuleType("wespeaker")
        pkg.__path__ = [os.path.join(wespeaker_root, "wespeaker")]
        pkg.__file__ = os.path.join(wespeaker_root, "wespeaker", "__init__.py")
        sys.modules["wespeaker"] = pkg
    from wesep.cli.extractor import Extractor  # noqa: E402
    return Extractor


def load_model(model_dir: str, repo_root: str, wespeaker_root: str):
    """Load the official causal checkpoint (CPU, eval mode)."""
    import torch
    torch.set_num_threads(MAX_THREADS)
    Extractor = import_realtse(repo_root, wespeaker_root)
    t0 = time.time()
    ext = Extractor(model_dir)
    load_seconds = round(time.time() - t0, 6)
    ext.set_resample_rate(RESAMPLE_RATE)
    ext.set_vad(VAD)
    ext.set_device("cpu")
    ext.set_output_norm(OUTPUT_NORM)
    ext.set_wavform_norm(WAVEFORM_NORM)
    torch.set_num_threads(MAX_THREADS)
    return ext, {
        "load_seconds": load_seconds,
        "torch_threads": int(torch.get_num_threads()),
        "torch_version": torch.__version__,
        "device": "cpu",
        "pid": os.getpid(),
    }


class TorchCausalProcessor:
    """Frame-batched incremental evaluator of the causal separator.

    ``run(frames, state)`` maps a batch of ``(T_c, win)`` analysis frames to a
    batch of ``(T_c, win)`` raw synthesis frames, carrying the six per-band LSTM
    states.  It is exactly the official forward restricted to the frames that
    belong to the current chunk: the enrollment-side features (TF-Map reference
    magnitude and the speaker context) are computed once at session start, since
    the enrollment is fixed and known from the beginning.
    """

    def __init__(self, model, enroll16, seed: int = SAMPLE_SEED, win: int = WIN):
        import random
        import torch
        self.torch = torch
        self.model = model
        self.win = int(win)
        self.hann = torch.hann_window(self.win)
        np.random.seed(seed)
        random.seed(seed)
        torch.manual_seed(seed)
        e = torch.from_numpy(np.asarray(enroll16, np.float32)).unsqueeze(0)
        with torch.no_grad():
            self.enroll_mag = model.sep_model.stft(e)[0]
            self.enroll_context = model.spk_ft.context.compute(e)

    def init_state(self):
        return [None] * len(self.model.sep_model.separator.separation)

    def _bsnet(self, bsnet, inp, st):
        torch = self.torch
        B, N, T = inp.shape
        nband = bsnet.nband
        feat = bsnet.feature_dim
        x = inp.view(B * nband, feat, T)
        normed = bsnet.band_rnn.norm(x)
        seq = normed.transpose(1, 2).contiguous()
        if st is None:
            ro, (h, c) = bsnet.band_rnn.rnn(seq)
        else:
            ro, (h, c) = bsnet.band_rnn.rnn(seq, st)
        proj = bsnet.band_rnn.proj(
            ro.contiguous().view(-1, ro.shape[2])).view(B * nband, T, feat)
        bo = (x + proj.transpose(1, 2).contiguous()).view(B, nband, feat, T)
        bcin = bo.permute(0, 3, 2, 1).contiguous().view(B * T, -1, nband)
        bnorm = bsnet.band_comm.norm(bcin)
        bro, _ = bsnet.band_comm.rnn(bnorm.transpose(1, 2).contiguous())
        bproj = bsnet.band_comm.proj(
            bro.contiguous().view(-1, bro.shape[2])).view(B * T, nband, feat)
        out = (bcin + bproj.transpose(1, 2).contiguous()).view(
            B, T, -1, nband).permute(0, 3, 2, 1).contiguous().view(B, N, T)
        return out, (h, c)

    def run(self, frames_np, state):
        torch = self.torch
        m = self.model
        x = torch.from_numpy(np.asarray(frames_np, np.float32))
        spec = torch.fft.rfft(x * self.hann, dim=-1)   # (Tc, F)
        specT = spec.transpose(0, 1).unsqueeze(0)       # (1, F, Tc)
        spec_RI = torch.stack([specT.real, specT.imag], dim=1)
        with torch.no_grad():
            tf = m.spk_ft.tfmap.compute(self.enroll_mag, torch.abs(specT))
            spec_RI = m.spk_ft.tfmap.post(spec_RI, tf.unsqueeze(1))
            ss = m.sep_model.band_split(spec_RI)
            mixss = m.sep_model.band_split(specT)
            sf = m.sep_model.subband_norm(ss)
            sf = m.spk_ft.context.post(sf, self.enroll_context)
            sep = m.sep_model.separator
            B = sf.shape[0]
            xx = sf.view(B, sep.nband * sep.feature_dim, -1)
            newst = []
            for i, bs in enumerate(sep.separation):
                xx, s = self._bsnet(bs, xx, state[i])
                newst.append(s)
            xx = xx.view(B, sep.nband, sep.feature_dim, -1)
            est = m.sep_model.band_masker(xx, mixss)   # (1,2,1,F,Tc)
            estc = torch.complex(est[:, 0], est[:, 1])
            out = torch.fft.irfft(estc[0, 0].transpose(0, 1), n=self.win, dim=-1)
        return out.numpy(), newst


def new_stream_session(model, enroll16, win: int = WIN, hop: int = HOP,
                       seed: int = SAMPLE_SEED):
    """Fresh, state-isolated streaming session (reset = a new session)."""
    proc = TorchCausalProcessor(model, enroll16, seed=seed, win=win)
    return StreamFramer(win, hop, proc.run, proc.init_state())


def run_stream(model, enroll16, mix16, chunk_samples: int, win: int = WIN,
               hop: int = HOP, seed: int = SAMPLE_SEED) -> dict:
    """Drive one bounded-input streaming session; return output + per-chunk log.

    The caller feeds the session only the new samples of each chunk; the session
    holds a fixed-size recurrent state and a ``win``-sized analysis/synthesis
    buffer.  The returned ``per_chunk`` log records the exact input length,
    observed wall/CPU time and emitted-sample count per step, plus the input
    history high-water mark (proving the history stays bounded and the prefix is
    never re-fed).
    """
    framer = new_stream_session(model, enroll16, win=win, hop=hop, seed=seed)
    mix16 = np.asarray(mix16, np.float32).reshape(-1)
    per_chunk = []
    outs = []
    input_fed = 0
    emitted = 0
    first_output_after_input = None
    for i in range(0, mix16.size, chunk_samples):
        chunk = mix16[i:i + chunk_samples]
        before = process_usage()
        t0 = time.perf_counter()
        out = framer.feed(chunk)
        wall = time.perf_counter() - t0
        after = process_usage()
        input_fed += int(chunk.size)
        emitted += int(out.size)
        if first_output_after_input is None and out.size > 0:
            first_output_after_input = input_fed
        per_chunk.append({
            "i": len(per_chunk),
            "in_samples": int(chunk.size),
            "in_end_sample": input_fed,
            "emitted": int(out.size),
            "wall_seconds": round(wall, 6),
            "cpu_user_seconds": round(after["cpu_user_seconds"] -
                                      before["cpu_user_seconds"], 6),
            "cpu_system_seconds": round(after["cpu_system_seconds"] -
                                        before["cpu_system_seconds"], 6),
            "history_samples": int(framer.hist.size),
        })
        if out.size:
            outs.append(out)
    before = process_usage()
    t0 = time.perf_counter()
    tail = framer.flush()
    wall = time.perf_counter() - t0
    after = process_usage()
    emitted += int(tail.size)
    if tail.size:
        outs.append(tail)
    per_chunk.append({
        "i": len(per_chunk), "in_samples": 0, "in_end_sample": input_fed,
        "emitted": int(tail.size), "wall_seconds": round(wall, 6),
        "cpu_user_seconds": round(after["cpu_user_seconds"] -
                                  before["cpu_user_seconds"], 6),
        "cpu_system_seconds": round(after["cpu_system_seconds"] -
                                    before["cpu_system_seconds"], 6),
        "history_samples": int(framer.hist.size), "flush": True,
    })
    output = (np.concatenate(outs) if outs else np.zeros(0, np.float32))
    expected_len = (mix16.size // hop) * hop
    if output.size != expected_len:
        raise ContractError(
            f"streamed output length {output.size} != istft length "
            f"{expected_len} (input {mix16.size})")
    max_hist = max(c["history_samples"] for c in per_chunk)
    return {
        "output": output.astype(np.float32),
        "per_chunk": per_chunk,
        "num_chunks": sum(1 for c in per_chunk if c.get("in_samples", 0) > 0),
        "chunk_input_lengths_sum": int(sum(c["in_samples"] for c in per_chunk)),
        "input_length": int(mix16.size),
        "length": int(output.size),
        "max_input_history_samples": int(max_hist),
        "first_output_after_input_samples": first_output_after_input,
        "algorithmic_lookahead_samples": ALGORITHMIC_LOOKAHEAD_SAMPLES,
        "state_reset": True,
        "fresh_state_at_start": True,
        "chunk_samples": int(chunk_samples),
        "win": int(win),
        "hop": int(hop),
    }


def future_invariance_check(model, enroll16, prefix16, future_a16, future_b16,
                            win: int = WIN, hop: int = HOP,
                            seed: int = SAMPLE_SEED) -> dict:
    """Full causal inference on common-prefix + two futures; return prefix diff.

    ``prefix`` output must be identical (``<= FUTURE_LEAK_TOL``) whichever future
    is appended, for samples before the first future sample.
    """
    import random
    import torch
    prefix16 = np.asarray(prefix16, np.float32)
    sig_a = np.concatenate([prefix16, np.asarray(future_a16, np.float32)])
    sig_b = np.concatenate([prefix16, np.asarray(future_b16, np.float32)])

    def _full(sig):
        np.random.seed(seed)
        random.seed(seed)
        torch.manual_seed(seed)
        pm = torch.from_numpy(sig).unsqueeze(0)
        pe = torch.from_numpy(np.asarray(enroll16, np.float32)).unsqueeze(0)
        with torch.no_grad():
            out = model(pm, pe)
        return out.detach().cpu().numpy().reshape(-1).astype(np.float64)

    a = _full(sig_a)
    b = _full(sig_b)
    # Output sample s (given the center=True STFT/ISTFT) legitimately reads up to
    # the declared algorithmic lookahead (win//2) of future samples (plus frame
    # quantisation).  Future invariance therefore holds strictly up to that fixed
    # boundary; we exclude a win-sized margin at the prefix edge.
    margin = win
    comparable = max(0, prefix16.size - margin)
    n = min(a.size, b.size, comparable)
    diff = float(np.abs(a[:n] - b[:n]).max()) if n else 0.0
    return {"prefix_samples": int(prefix16.size),
            "prefix_compared_samples": int(n),
            "excluded_boundary_samples": int(margin),
            "max_abs_diff": diff,
            "tolerance": FUTURE_LEAK_TOL,
            "future_invariant": (n > 0 and diff <= FUTURE_LEAK_TOL)}


# --------------------------------------------------------------------------- #
# ASR proxy (local SenseVoice; never network)
# --------------------------------------------------------------------------- #

def asr_recognizer():
    import sherpa_onnx
    model_dir = ASR_MODEL_DIR
    if not os.path.isfile(os.path.join(model_dir, "model.int8.onnx")):
        raise ContractError("offline SenseVoice model not found")
    return sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=os.path.join(model_dir, "model.int8.onnx"),
        tokens=os.path.join(model_dir, "tokens.txt"),
        use_itn=True, num_threads=MAX_THREADS)


def asr_text(rec, signal16) -> str:
    stream = rec.create_stream()
    stream.accept_waveform(SAMPLE_RATE, np.asarray(signal16, dtype=np.float32))
    rec.decode_stream(stream)
    return stream.result.text


def text_agreement(ref_text: str, hyp_text: str, unit: str) -> dict:
    import re

    def norm(t):
        t = (t or "").lower()
        t = re.sub(r"[^\w\u4e00-\u9fff]+", " ", t).strip()
        return t

    if unit == "char":
        a = norm(ref_text).replace(" ", "")
        b = norm(hyp_text).replace(" ", "")
        ra, rb = list(a), list(b)
    else:
        ra, rb = norm(ref_text).split(), norm(hyp_text).split()
    prev = list(range(len(rb) + 1))
    for i, ca in enumerate(ra, 1):
        cur = [i]
        for j, cb in enumerate(rb, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1,
                           prev[j - 1] + (0 if ca == cb else 1)))
        prev = cur
    edits = prev[-1]
    denom = max(len(ra), 1)
    return {"edits": edits, "units": len(ra), "unit": unit,
            "text_agreement": round(max(0.0, min(1.0, 1.0 - edits / denom)), 6),
            "label": ASR_NOTE}


def asr_identity() -> dict:
    files = {}
    for name in ASR_FILES:
        p = os.path.join(ASR_MODEL_DIR, name)
        if not os.path.isfile(p):
            raise ContractError(f"missing ASR asset: {p}")
        files[name] = {"sha256": sha256_file(p), "bytes": os.path.getsize(p)}
    return {"model_dir": ASR_MODEL_DIR, "files": files,
            "role": "non-ground-truth same-crop clean-ASR text-agreement proxy"}


# --------------------------------------------------------------------------- #
# scoring helpers (delegated to the pinned upstream formulas)
# --------------------------------------------------------------------------- #

def score_native(B, native_rate: int, output, comps: dict) -> dict:
    if native_rate == SAMPLE_RATE:
        target, inter, mix = comps["target"], comps["interferer"], comps["mix"]
    else:  # pragma: no cover - this model is 16 kHz
        target = B.downsample_16k_to_8k(comps["target"])
        inter = B.downsample_16k_to_8k(comps["interferer"])
        mix = B.downsample_16k_to_8k(comps["mix"])
    n = min(output.size, target.size, inter.size, mix.size)
    metrics = B.score_arm(output[:n], target[:n], inter[:n], mix[:n])
    metrics["aligned_length"] = n
    metrics["scoring_rate"] = native_rate
    return metrics


def aggregate(rows, key_fn) -> dict:
    buckets = {}
    for r in rows:
        buckets.setdefault(key_fn(r), []).append(r)
    out = {}
    for k, rs in buckets.items():
        vals = [r["si_sdri_db"] for r in rs]
        out[k] = {"n": len(rs),
                  "si_sdri_mean": round(sum(vals) / len(vals), 6),
                  "si_sdri_min": round(min(vals), 6),
                  "si_sdri_max": round(max(vals), 6)}
    return out


def percentile_readings(values) -> dict:
    arr = np.asarray(values, dtype=np.float64)
    if arr.size == 0:
        return {"n": 0}
    return {
        "n": int(arr.size),
        "p50": round(float(np.percentile(arr, 50)), 6),
        "p95": round(float(np.percentile(arr, 95)), 6),
        "p99": round(float(np.percentile(arr, 99)), 6),
        "mean": round(float(arr.mean()), 6),
        "max": round(float(arr.max()), 6),
        "min": round(float(arr.min()), 6),
    }


# --------------------------------------------------------------------------- #
# resource / host readings
# --------------------------------------------------------------------------- #

def host_state() -> dict:
    state = {"utc": now_utc(), "pid": os.getpid()}
    try:
        with open("/proc/loadavg") as fh:
            state["loadavg"] = fh.read().strip()
    except OSError:
        state["loadavg"] = None
    psi = {}
    for name in ("cpu", "memory", "io"):
        path = f"/proc/pressure/{name}"
        try:
            with open(path) as fh:
                psi[name] = fh.read().strip()
        except OSError:
            psi[name] = None
    state["psi"] = psi
    state["cpu_count"] = os.cpu_count()
    return state


def process_usage() -> dict:
    import resource
    usage = resource.getrusage(resource.RUSAGE_SELF)
    return {
        "cpu_user_seconds": round(usage.ru_utime, 6),
        "cpu_system_seconds": round(usage.ru_stime, 6),
        "max_rss_bytes": int(usage.ru_maxrss) * 1024,
        "pid": os.getpid(),
    }


def dir_bytes(root: str) -> int:
    total = 0
    for dp, _d, fs in os.walk(root):
        for f in fs:
            try:
                total += os.path.getsize(os.path.join(dp, f))
            except OSError:
                pass
    return total


# --------------------------------------------------------------------------- #
# generic validation helpers shared by the checker and the unit tests
# --------------------------------------------------------------------------- #

def validate_sample_record(record: dict, expected: dict) -> None:
    """Validate one full-causal sample record's identity/provenance."""
    def need(cond, msg):
        if not cond:
            raise ContractError(msg)

    sid = record.get("sample_id")
    need(sid == expected.get("sample_id"), f"sample id mismatch: {sid}")
    need(record.get("model_id") == MODEL_ID, f"{sid}: wrong model id")
    need(record.get("backend") == MODEL_ID, f"{sid}: wrong backend id")
    need(record.get("item_id") == expected.get("item_id"),
         f"{sid}: wrong item id")
    need(record.get("group") == expected.get("group"), f"{sid}: wrong group")
    need(record.get("snr_db") == expected.get("snr_db"),
         f"{sid}: wrong SNR")
    need(record.get("enrollment_mode") == "explicit-frozen-window",
         f"{sid}: enrollment is not the explicit frozen window")
    need(record.get("enrollment_auto") is not True,
         f"{sid}: auto enrollment is forbidden")
    need(record.get("delay_samples") == DELAY_SAMPLES,
         f"{sid}: delay is not the pre-registered 0")
    need(record.get("seed") == SAMPLE_SEED, f"{sid}: seed not pre-registered")
    need(record.get("api") == MODEL_API, f"{sid}: wrong API")
    need(record.get("reused") is not True, f"{sid}: marked reused")
    norm = record.get("normalization", {})
    need(norm.get("output_norm") is False,
         f"{sid}: output_norm must be False (no gain fit)")
    need(norm.get("gain_fit") is not True, f"{sid}: gain fit is forbidden")
    need(record.get("mixture_sha256") == expected.get("mixture_sha256"),
         f"{sid}: mixture hash mismatch")
    need(record.get("reference_sha256") == expected.get("reference_sha256"),
         f"{sid}: reference hash mismatch")
    need(record.get("config_sha256") == expected.get("config_sha256"),
         f"{sid}: config hash mismatch")
    need(sorted(record.get("weights_sha256", [])) ==
         sorted(expected.get("weights_sha256", [])),
         f"{sid}: weight identity mismatch")
    prov = {k: record.get(k) for k in
            ("api", "model_id", "backend", "origin", "normalization",
             "enrollment_mode")}
    blob = json.dumps(prov).lower()
    for marker in MOCK_MARKERS:
        need(marker not in blob, f"{sid}: provenance contains {marker!r}")
    for key in ("output_npy_sha256", "listening_wav_sha256",
                "mix_input_sha256", "reference_input_sha256"):
        need(isinstance(record.get(key), str) and len(record[key]) == 64,
             f"{sid}: missing {key}")
    need(record.get("finite") is True, f"{sid}: non-finite output")
    need(isinstance(record.get("length"), int) and record["length"] > 0,
         f"{sid}: bad output length")
    need(record.get("load_receipt", {}).get("load_seconds") is not None,
         f"{sid}: missing model load receipt")
    need(record.get("load_receipt", {}).get("config_sha256") ==
         expected.get("config_sha256"), f"{sid}: load receipt config mismatch")


def validate_stream_record(record: dict, expected: dict,
                           tiers_ms=CHUNK_TIERS_MS) -> None:
    """Validate one bounded-input streaming session record (raises on tamper)."""
    def need(cond, msg):
        if not cond:
            raise ContractError(msg)

    sid = record.get("sample_id")
    need(sid == expected.get("sample_id"), f"stream sample id mismatch: {sid}")
    need(record.get("model_id") == MODEL_ID, f"{sid}: stream wrong model id")
    need(record.get("item_id") == expected.get("item_id"),
         f"{sid}: stream wrong item id")
    need(record.get("group") == expected.get("group"),
         f"{sid}: stream wrong group")
    need(record.get("snr_db") == expected.get("snr_db"),
         f"{sid}: stream wrong SNR")
    need(record.get("reused") is not True, f"{sid}: stream marked reused")
    need(record.get("blocked") is not True, f"{sid}: stream marked blocked")
    need(record.get("chunk_ms") in tiers_ms,
         f"{sid}: chunk_ms {record.get('chunk_ms')} not pre-registered")
    need(record.get("chunk_samples") ==
         int(round(record["chunk_ms"] * SAMPLE_RATE / 1000.0)),
         f"{sid}: chunk_samples does not match chunk_ms")
    length = expected.get("length")
    need(record.get("length") == length,
         f"{sid}: stream output length {record.get('length')} != {length}")
    input_length = record.get("input_length")
    need(isinstance(input_length, int) and input_length > 0,
         f"{sid}: missing stream input_length")
    need(input_length >= length,
         f"{sid}: input_length {input_length} < output length {length}")
    # bounded input: chunk input lengths sum to the input length, prefix never re-fed
    need(record.get("chunk_input_lengths_sum") == input_length,
         f"{sid}: chunk input sum {record.get('chunk_input_lengths_sum')} "
         f"!= input length {input_length}")
    hist = record.get("max_input_history_samples")
    need(isinstance(hist, int) and hist <= WIN + record["chunk_samples"],
         f"{sid}: input history {hist} exceeds win+chunk (unbounded prefix)")
    # no unbounded-prefix rerun / whole-file reuse markers
    for bad in ("unbounded_prefix", "prefix_refeed", "whole_file_reuse"):
        need(record.get(bad) is not True, f"{sid}: {bad} is forbidden")
    need(record.get("state_reset") is True, f"{sid}: state not reset per session")
    need(record.get("fresh_state_at_start") is True,
         f"{sid}: session did not start from a fresh state")
    need(record.get("algorithmic_lookahead_samples") ==
         ALGORITHMIC_LOOKAHEAD_SAMPLES,
         f"{sid}: lookahead not the finite declared 256 samples")
    fc = record.get("future_isolated")
    need(fc is True, f"{sid}: future isolation not verified")
    # per-chunk log must be present and internally consistent
    chunks = record.get("per_chunk")
    need(isinstance(chunks, list) and len(chunks) >= 1,
         f"{sid}: missing per-chunk log")
    s = 0
    for c in chunks:
        need(c.get("in_samples", -1) >= 0, f"{sid}: bad chunk in_samples")
        need(c.get("wall_seconds", -1) >= 0.0, f"{sid}: bad chunk wall")
        s += int(c.get("in_samples", 0))
    need(s == input_length, f"{sid}: per-chunk input sum {s} != {input_length}")
    need(record.get("first_output_after_input_samples") is not None,
         f"{sid}: missing first-output latency")
    need(isinstance(record.get("output_npy_sha256"), str) and
         len(record["output_npy_sha256"]) == 64,
         f"{sid}: missing stream output hash")
    need(record.get("finite") is True, f"{sid}: stream output non-finite")
    prov = {k: record.get(k) for k in ("model_id", "origin", "definition")}
    blob = json.dumps(prov).lower()
    for marker in MOCK_MARKERS:
        need(marker not in blob, f"{sid}: stream provenance contains {marker!r}")


def validate_benchmarks(bench: dict, budget: dict = BUDGET) -> None:
    """Validate the pre-registered cold/warm streaming benchmarks per tier."""
    def need(cond, msg):
        if not cond:
            raise ContractError(msg)
    need(isinstance(bench, dict) and bench, "missing benchmark record")
    per = bench.get("per_tier", {})
    for ms in CHUNK_TIERS_MS:
        rec = per.get(str(ms), [])
        need(len(rec) >= budget["bench_trials_per_tier"],
             f"{ms}ms: fewer than {budget['bench_trials_per_tier']} trials")
        for i, trial in enumerate(rec):
            need(trial.get("chunk_ms") == ms,
                 f"{ms}ms trial {i}: chunk_ms mismatch")
            need(trial.get("cold_load_seconds") is not None and
                 trial.get("warm_load_seconds") is not None,
                 f"{ms}ms trial {i}: missing cold/warm load time")
            need(len(trial.get("infer_seconds", [])) >=
                 budget["bench_infer_repeats"],
                 f"{ms}ms trial {i}: too few inference repeats")
            need(trial.get("max_rss_bytes", 1 << 62) <= budget["max_rss_bytes"],
                 f"{ms}ms trial {i}: RSS over budget")
            need(trial.get("process", {}).get("cpu_user_seconds") is not None,
                 f"{ms}ms trial {i}: missing CPU reading")
            need(trial.get("host", {}).get("psi") is not None,
                 f"{ms}ms trial {i}: missing PSI reading")
            need(trial.get("network_guard", {}).get("self_test_blocked") is True,
                 f"{ms}ms trial {i}: network was reachable")


def private_mode_violations(root: str) -> list:
    """Return paths whose mode is not dirs-0700 / files-0600 under ``root``."""
    import stat
    bad = []
    if not os.path.isdir(root):
        return [f"missing private root: {root}"]
    for dp, dirs, files in os.walk(root):
        for d in dirs:
            p = os.path.join(dp, d)
            mode = stat.S_IMODE(os.stat(p).st_mode)
            if mode & 0o077:
                bad.append(f"dir not private: {p} ({oct(mode)})")
        for f in files:
            p = os.path.join(dp, f)
            mode = stat.S_IMODE(os.stat(p).st_mode)
            if mode & 0o077:
                bad.append(f"file not private: {p} ({oct(mode)})")
    return bad


def repo_media_hits(repo: str, rel_dir: str) -> list:
    """Return experiment media / weight files inside the repo or git scope."""
    import subprocess
    exts = (".wav", ".npy", ".npz", ".pt", ".pth", ".ckpt", ".tar", ".gz",
            ".zip", ".onnx", ".safetensors", ".flac", ".mp3")
    hits = []
    root = os.path.join(repo, rel_dir)
    if os.path.isdir(root):
        for dp, _d, fs in os.walk(root):
            for f in fs:
                if f.lower().endswith(exts):
                    hits.append(os.path.join(dp, f))
    for cmd in (["git", "-C", repo, "ls-files", rel_dir],
                ["git", "-C", repo, "status", "--porcelain", rel_dir]):
        try:
            out = subprocess.run(cmd, capture_output=True, text=True).stdout
        except Exception:  # pragma: no cover
            continue
        for line in out.splitlines():
            if any(line.lower().rstrip().endswith(e) for e in exts):
                hits.append(line)
    return hits


def metrics_match(rederived: dict, stored: dict) -> list:
    bad = []
    for k in ("si_sdr_db", "snr_db", "target_retention_db", "si_sdri_db"):
        if k not in stored or abs(rederived[k] - stored[k]) > TOL:
            bad.append(f"{k}: {stored.get(k)} != {rederived[k]}")
    return bad


# --------------------------------------------------------------------------- #
# streaming benchmark subprocess (one trial = one fresh process)
# --------------------------------------------------------------------------- #

def _bench_main(argv) -> int:
    import argparse
    import gc
    import torch

    parser = argparse.ArgumentParser(description="cold/warm streaming benchmark")
    parser.add_argument("--bench", action="store_true")
    parser.add_argument("--threads", type=int, required=True)
    parser.add_argument("--chunk-ms", type=int, required=True)
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--wespeaker", required=True)
    parser.add_argument("--mix", required=True)
    parser.add_argument("--ref", required=True)
    parser.add_argument("--repeats", type=int, default=BENCH_INFER_REPEATS)
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    if args.threads < 1 or args.threads > MAX_THREADS:
        print(f"threads must be 1..{MAX_THREADS}", file=sys.stderr)
        return 2
    if args.chunk_ms not in CHUNK_TIERS_MS:
        print(f"chunk-ms must be one of {CHUNK_TIERS_MS}", file=sys.stderr)
        return 2
    net = install_network_guard()
    if not net["self_test_blocked"]:
        print("network guard self-test failed", file=sys.stderr)
        return 2
    torch.set_num_threads(args.threads)
    Extractor = import_realtse(args.repo, args.wespeaker)
    host = host_state()
    t0 = time.time()
    ext = Extractor(args.model_dir)
    cold = round(time.time() - t0, 6)
    t0 = time.time()
    ext_warm = Extractor(args.model_dir)
    warm = round(time.time() - t0, 6)
    del ext_warm
    gc.collect()
    ext.set_resample_rate(RESAMPLE_RATE)
    ext.set_vad(VAD)
    ext.set_device("cpu")
    ext.set_output_norm(OUTPUT_NORM)
    ext.set_wavform_norm(WAVEFORM_NORM)
    torch.set_num_threads(args.threads)

    mix16 = read_wav_float16k(args.mix)
    ref16 = read_wav_float16k(args.ref)
    chunk_samples = int(round(args.chunk_ms * SAMPLE_RATE / 1000.0))
    infer = []
    cpu_after = []
    stream_walls = []
    per_chunk_all = []
    out_hashes = []
    for _ in range(args.repeats):
        before = process_usage()
        t0 = time.perf_counter()
        res = run_stream(ext.model, ref16, mix16, chunk_samples,
                         seed=SAMPLE_SEED)
        infer.append(round(time.perf_counter() - t0, 6))
        after = process_usage()
        cpu_after.append({
            "cpu_user_seconds": round(
                after["cpu_user_seconds"] - before["cpu_user_seconds"], 6),
            "cpu_system_seconds": round(
                after["cpu_system_seconds"] - before["cpu_system_seconds"], 6)})
        stream_walls.append([c["wall_seconds"] for c in res["per_chunk"]
                             if c.get("in_samples", 0) > 0])
        per_chunk_all.append(c["wall_seconds"] for c in res["per_chunk"]
                             if c.get("in_samples", 0) > 0)
        out_hashes.append(float32_array_hash(res["output"]))
    usage = process_usage()
    record = {
        "schema": "voice-tse-realtse-causal/benchmark-trial@1",
        "created_utc": now_utc(),
        "model_id": MODEL_ID,
        "chunk_ms": args.chunk_ms,
        "chunk_samples": chunk_samples,
        "threads": args.threads,
        "deterministic_seed": SAMPLE_SEED,
        "cold_load_seconds": cold,
        "warm_load_seconds": warm,
        "infer_seconds": infer,
        "infer_cpu": cpu_after,
        "per_chunk_wall": percentile_readings(
            [w for run in per_chunk_all for w in run]),
        "deterministic": len(set(out_hashes)) == 1,
        "max_rss_bytes": usage["max_rss_bytes"],
        "process": usage,
        "host": host,
        "network_guard": net,
        "input": {"mix_sha256": sha256_file(args.mix),
                  "ref_sha256": sha256_file(args.ref),
                  "mix_path": args.mix, "ref_path": args.ref},
    }
    write_json_private(args.out, record)
    restore_network_guard()
    print(json.dumps({"ok": True, "out": args.out, "chunk_ms": args.chunk_ms,
                      "cold": cold, "warm": warm, "infer": infer}))
    return 0


if __name__ == "__main__":
    sys.exit(_bench_main(sys.argv[1:]))
