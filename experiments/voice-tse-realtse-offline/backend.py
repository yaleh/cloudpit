"""Shared primitives for the REAL-TSE ``tfmap_context_100`` offline evaluation.

The module is importable with the standard library plus NumPy only, so the
unit tests (and ``check_eval.py``) work under ``python3 -I`` where torch,
torchaudio, SciPy, soundfile and sherpa-onnx are *not* importable.  Every heavy
dependency is imported lazily inside the function that needs it.

The frozen corpus, its manifest and the scoring formulas are **consumed
read-only** from the already-integrated ``gap-target-speaker-tse-model-comparison``
experiment (``experiments/voice-tse-model-compare``).  The SHA-256 of its
``backends.py`` is pinned here and verified before the module is imported, so a
drifted upstream evaluator can never silently change the numbers.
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
PROVISION_ROOT = os.path.join(SHARE_ROOT, "voice-tse-realtse-offline")
#: The integrated evaluator source lives in this repository (read-only); its
#: run artifacts live in the private share root.  Resolve the code relative to
#: this file so a worktree reads its own checked-out evaluator, never the main
#: develop checkout.
UPSTREAM_ROOT = os.path.abspath(os.path.join(
    os.path.dirname(__file__), "..", "voice-tse-model-compare"))
UPSTREAM_RUN_ID = "same-corpus-v1"
UPSTREAM_RUN = os.path.join(SHARE_ROOT, "voice-tse-model-compare",
                            UPSTREAM_RUN_ID)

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

#: The model under test and the exact REAL-TSE commit / API.
MODEL_ID = "realtse-tfmap_context_100"
REAL_TSE_REPO = "https://github.com/REAL-TSE/wesep-real-tse"
REAL_TSE_REVISION = "d9ed77d788e9bc8ca08d15854defe404e4593773"
REAL_TSE_FILES = {
    "evaluate.py":
        "c9c6ecb314e5f47a2ae874bddcc45cfd615d99061a50fffaa0c6f577429fa24e",
    "wesep/cli/extractor.py":
        "0e7d46020db1fc5574128250554474b35a491bcc915a3dc6d3cab84cd98f8d19",
    "wesep/models/tse_bsrnn_spk.py":
        "adc95703638ce4ca62637eef95fba832d5469e79d8b0f4cd8d0a26c0b5a07d9d",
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
CHECKPOINT_MEMBERS = {
    "tfmap_context_100/config.yaml": {
        "sha256": "6244ae88c64a1830c30542b8b90337256334601abd2d30c763d664cff34d2db0",
        "bytes": 2394,
    },
    "tfmap_context_100/avg_model.pt": {
        "sha256": "0447f4abe3d033620eef8a7a345c3f75226e36ce896c6a51a8cf9bd75d028215",
        "bytes": 309111559,
    },
}

#: Fixed input/scoring protocol.  ``delay_samples`` is pre-registered, never
#: searched; ``output_norm`` is disabled so the raw model output is scored.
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

BUDGET = {
    "max_wall_seconds": 3600,
    "max_disk_bytes": 8 * 1024 * 1024 * 1024,
    "max_rss_bytes": 8 * 1024 * 1024 * 1024,
    "max_threads": MAX_THREADS,
    "per_clip_seconds": 300,
    "bench_trials_per_thread_count": BENCH_TRIALS,
    "bench_infer_repeats": BENCH_INFER_REPEATS,
}

#: ASR (local, offline) identity — a same-crop clean-ASR *proxy*, never GT.
ASR_MODEL_DIR = "/home/yale/work/sv-probe/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
ASR_FILES = ("model.int8.onnx", "tokens.txt")
ASR_NOTE = ("non-ground-truth same-crop clean-ASR text-agreement proxy; the "
            "stored full-recording transcript is NOT a same-crop ground truth "
            "and its old CER/WER is not reported as truth")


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


def frozen_contract() -> dict:
    """Re-derive the frozen Round-1 contract through the upstream evaluator."""
    manifest = verify_manifest()
    B = load_upstream_backends()
    return B.build_contract(manifest, ROUND1_ROOT)


def verify_manifest(path: str | None = None,
                    expected_sha256: str = FROZEN_MANIFEST_SHA256) -> dict:
    """Verify the frozen manifest hash and return it (raises on drift)."""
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
    """Re-derive one explicit reference window and verify both hashes."""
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
    """Verify a stored output is a genuine, finite float32 artifact.

    ``base_dir`` is the run directory the record's relative paths resolve
    against.  Raises :class:`ContractError` on a missing / tampered / fake
    output or listening copy.
    """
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


# --------------------------------------------------------------------------- #
# network guard (deny-network during run + ASR)
# --------------------------------------------------------------------------- #

_GUARD_STATE = {}


def install_network_guard() -> dict:
    """Fail-closed socket guard; leaves the process unable to open sockets."""
    import socket
    if _GUARD_STATE.get("installed"):
        return _GUARD_STATE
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
# REAL-TSE model (lazy torch)
# --------------------------------------------------------------------------- #

def import_realtse(repo_root: str, wespeaker_root: str):
    """Import the official REAL-TSE package from the pinned checkout.

    The pinned WeSpeaker package ``__init__`` eagerly imports its CLI
    (diarization: s3prl, umap, hdbscan, ...) which inference never uses.  We
    load the official ``wespeaker`` *package namespace* without executing those
    unused CLI imports; the speaker model modules themselves are untouched.
    """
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
    """Load the official ``tfmap_context_100`` checkpoint (CPU, eval mode)."""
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
    # silero_vad/model.py calls torch.set_num_threads(1) at import time (it is
    # imported by the official Extractor).  Re-assert the preregistered cap
    # *after* the model is built so the measurement reflects <=4 threads.
    torch.set_num_threads(MAX_THREADS)
    return ext, {
        "load_seconds": load_seconds,
        "torch_threads": int(torch.get_num_threads()),
        "torch_version": torch.__version__,
        "device": "cpu",
        "pid": os.getpid(),
    }


def run_model(ext, mix16, ref16) -> tuple:
    """Run one deterministic REAL-TSE extraction and return (signal, provenance)."""
    import random
    import torch
    np.random.seed(SAMPLE_SEED)
    random.seed(SAMPLE_SEED)
    torch.manual_seed(SAMPLE_SEED)
    pm = torch.from_numpy(np.asarray(mix16, dtype="float32")).unsqueeze(0)
    pe = torch.from_numpy(np.asarray(ref16, dtype="float32")).unsqueeze(0)
    t0 = time.time()
    with torch.no_grad():
        out = ext.extract_speech_from_pcm(
            pm, SAMPLE_RATE, pe, SAMPLE_RATE)
    wall = round(time.time() - t0, 6)
    if out is None:
        raise ContractError("REAL-TSE returned no output for the pair")
    arr = out.detach().cpu().numpy()
    if arr.ndim == 2:
        arr = arr[0]
    arr = arr.astype("float64")
    prov = {
        "api": MODEL_API,
        "model_id": MODEL_ID,
        "device": "cpu",
        "native_rate": SAMPLE_RATE,
        "resample_rate": RESAMPLE_RATE,
        "output_norm": OUTPUT_NORM,
        "wavform_norm": WAVEFORM_NORM,
        "vad": VAD,
        "delay_samples": DELAY_SAMPLES,
        "dither": DITHER,
        "seed": SAMPLE_SEED,
        "torch_threads": int(torch.get_num_threads()),
        "wall_seconds": wall,
        "enrollment_mode": "explicit-frozen-window",
    }
    return arr, prov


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

MOCK_MARKERS = ("mock", "fixture", "placeholder", "random_weight", "dummy",
                "synthetic", "fake")


def validate_sample_record(record: dict, expected: dict) -> None:
    """Validate one sample record's identity/provenance (raises ContractError).

    ``expected`` carries the frozen facts for the sample: ``sample_id``,
    ``item_id``, ``group``, ``snr_db``, ``mixture_sha256``,
    ``reference_sha256``, ``config_sha256``, ``weights_sha256``.
    """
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


def metrics_match(rederived: dict, stored: dict) -> list:
    """Return human-readable mismatches between re-derived and stored metrics."""
    bad = []
    for k in ("si_sdr_db", "snr_db", "target_retention_db", "si_sdri_db"):
        if k not in stored or abs(rederived[k] - stored[k]) > TOL:
            bad.append(f"{k}: {stored.get(k)} != {rederived[k]}")
    return bad


def validate_benchmarks(bench: dict, budget: dict = BUDGET) -> None:
    """Validate the pre-registered cold/warm 1- and 4-thread benchmark set."""
    def need(cond, msg):
        if not cond:
            raise ContractError(msg)
    need(isinstance(bench, dict) and bench, "missing benchmark record")
    per = bench.get("per_threads", {})
    for threads in ("1", "4"):
        rec = per.get(threads, [])
        need(len(rec) >= budget["bench_trials_per_thread_count"],
             f"{threads}-thread: fewer than "
             f"{budget['bench_trials_per_thread_count']} trials")
        for i, trial in enumerate(rec):
            need(trial.get("threads") == int(threads),
                 f"{threads}-thread trial {i}: thread count mismatch")
            need(int(threads) <= budget["max_threads"],
                 f"{threads}-thread trial {i}: exceeds thread cap")
            need(trial.get("cold_load_seconds") is not None and
                 trial.get("warm_load_seconds") is not None,
                 f"{threads}-thread trial {i}: missing cold/warm load time")
            need(len(trial.get("infer_seconds", [])) >=
                 budget["bench_infer_repeats"],
                 f"{threads}-thread trial {i}: too few inference repeats")
            need(trial.get("max_rss_bytes", 1 << 62) <= budget["max_rss_bytes"],
                 f"{threads}-thread trial {i}: RSS over budget")
            need(trial.get("process", {}).get("cpu_user_seconds") is not None,
                 f"{threads}-thread trial {i}: missing CPU reading")
            need(trial.get("host", {}).get("psi") is not None,
                 f"{threads}-thread trial {i}: missing PSI reading")
            need(trial.get("network_guard", {}).get("self_test_blocked") is True,
                 f"{threads}-thread trial {i}: network was reachable")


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


# --------------------------------------------------------------------------- #
# cold/warm benchmark subprocess (one trial = one fresh process)
# --------------------------------------------------------------------------- #

def _bench_main(argv) -> int:
    import argparse
    import gc
    import torch

    parser = argparse.ArgumentParser(description="cold/warm CPU benchmark")
    parser.add_argument("--bench", action="store_true")
    parser.add_argument("--threads", type=int, required=True)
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
    # silero_vad's module-level import resets torch to 1 thread; restore the
    # trial's preregistered thread count after all model construction.
    torch.set_num_threads(args.threads)

    mix16 = read_wav_float16k(args.mix)
    ref16 = read_wav_float16k(args.ref)
    infer = []
    cpu = []
    out_hashes = []
    for _ in range(args.repeats):
        before = process_usage()
        t0 = time.time()
        out, prov = run_model(ext, mix16, ref16)
        infer.append(round(time.time() - t0, 6))
        after = process_usage()
        cpu.append({
            "cpu_user_seconds": round(
                after["cpu_user_seconds"] - before["cpu_user_seconds"], 6),
            "cpu_system_seconds": round(
                after["cpu_system_seconds"] - before["cpu_system_seconds"], 6)})
        out_hashes.append(float32_array_hash(out.astype("float32")))
    usage = process_usage()
    record = {
        "schema": "voice-tse-realtse-offline/benchmark-trial@1",
        "created_utc": now_utc(),
        "model_id": MODEL_ID,
        "api": MODEL_API,
        "threads": args.threads,
        "deterministic_seed": SAMPLE_SEED,
        "cold_load_seconds": cold,
        "warm_load_seconds": warm,
        "infer_seconds": infer,
        "infer_cpu": cpu,
        "output_float32_sha256": out_hashes,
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
    print(json.dumps({"ok": True, "out": args.out,
                      "cold": cold, "warm": warm, "infer": infer}))
    return 0


if __name__ == "__main__":
    sys.exit(_bench_main(sys.argv[1:]))
