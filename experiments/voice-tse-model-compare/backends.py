"""Shared library for the target-speaker-extraction (TSE) model comparison.

This module is deliberately importable with *only* the standard library plus
NumPy, so the acceptance tests can run under ``python3 -I`` (which disables the
user site-packages where SciPy, torch, soundfile and sherpa-onnx live).  Every
heavy dependency (SciPy's polyphase resampler, torch, soundfile, sherpa-onnx)
is imported lazily inside the function that needs it.

The scoring formulas here are byte-for-byte the ones used by the frozen Round-1
experiment (``experiments/voice-tse-round1``); the comparison reuses them so the
new backends are directly comparable to the stored VoxLock baseline.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import struct
import wave

import numpy as np

# --------------------------------------------------------------------------- #
# frozen contract constants
# --------------------------------------------------------------------------- #

SAMPLE_RATE = 16000
USEF_SAMPLE_RATE = 8000
ENROLL_SECONDS = 3.0
ENROLL_SAMPLES = int(ENROLL_SECONDS * SAMPLE_RATE)  # 48000
SNR_LEVELS_DB = (-5.0, 0.0, 5.0, 10.0)
MIN_RMS = 1e-5

#: The manifest file hash is pinned by the task and re-verified on every run.
FROZEN_MANIFEST_SHA256 = (
    "e89dff7e648908c69140dbea68e3eeebd2955151d717417a2ed0ac2a0b603b54"
)
FROZEN_MANIFEST_SCHEMA = "voice-tse-round1/manifest@1"

#: Item languages that make up the two reported groups.
USER_LANGUAGE = "zh"      # user-voice, cross-recording references (8 mixtures)
CORPUS_LANGUAGE = "en"    # corpus speakers, same-recording references (12)

#: ``user`` = cross-recording (user voice store); ``corpus`` = same-recording.
GROUP_USER = "user"
GROUP_CORPUS = "corpus"

REQUIRED_BACKENDS = ("wesep", "usef")
CONDITIONAL_BACKENDS = ("meanflow",)
ALL_BACKENDS = REQUIRED_BACKENDS + CONDITIONAL_BACKENDS

#: Maximum inference threads; the harness sets these before importing numpy.
MAX_THREADS = 4

#: A backend's ``output`` must be finite and the right length before it may be
#: admitted as a genuine full-run output.
MAX_OUTPUT_ABS = 64.0


class ContractError(Exception):
    """Raised when a frozen contract / artifact is missing, tampered or invalid."""


# --------------------------------------------------------------------------- #
# hashing / small IO helpers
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


# --------------------------------------------------------------------------- #
# WAV IO (16 kHz mono 16-bit PCM for the frozen corpus)
# --------------------------------------------------------------------------- #

def read_wav_pcm16(path: str) -> dict:
    """Read a 16-bit PCM wav without numpy-only libraries.

    Returns the raw ``int16`` array, its sample rate and metadata.  Raises
    :class:`ContractError` for a missing / non-PCM / non-mono / wrong-rate file.
    """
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
    """Read a 16 kHz mono 16-bit PCM wav as float64 in ``[-1, 1)``."""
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
    """Quantize a float signal to int16 exactly like the frozen Round-1 writer."""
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
    """Quantize ``signal`` to 16-bit PCM, write 0600, return stored-domain float."""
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
    """SHA-256 of the float32 little-endian PCM of a 16-bit window.

    This is the exact quantity the frozen manifest stores as
    ``enrollment.sample_sha256`` (verified against ``librispeech-001``).
    Implemented with :mod:`struct` so it works with no NumPy casting surprises.
    """
    values = [int(s) / 32768.0 for s in np.asarray(pcm_int16, dtype=np.int16)]
    packed = struct.pack("<%df" % len(values), *values)
    return sha256_bytes(packed)


def float32_bytes_hash(arr) -> str:
    return sha256_bytes(np.asarray(arr, dtype="<f4").tobytes())


# --------------------------------------------------------------------------- #
# scoring — identical formulas to the frozen Round-1 experiment
# --------------------------------------------------------------------------- #

def stats_for(estimate, target, interferer) -> dict:
    """Sufficient statistics of one estimate against target + interferer."""
    x = np.asarray(estimate, dtype=np.float64)
    s = np.asarray(target, dtype=np.float64)
    if x.shape != s.shape:
        raise ContractError(f"estimate/target length mismatch: {x.shape} vs {s.shape}")
    stats = {
        "ss": float(np.dot(s, s)),
        "xx": float(np.dot(x, x)),
        "xs": float(np.dot(x, s)),
        "dot_xi": 0.0,
        "ii": 0.0,
    }
    if interferer is not None:
        i = np.asarray(interferer, dtype=np.float64)
        if i.shape != s.shape:
            raise ContractError("interferer/target length mismatch")
        stats["dot_xi"] = float(np.dot(x, i))
        stats["ii"] = float(np.dot(i, i))
    return stats


def metrics_from_stats(st: dict) -> dict:
    """Closed-form SI-SDR / SNR / retention / projection-leakage from stats."""
    ss = float(st["ss"])
    xx = float(st["xx"])
    xs = float(st["xs"])
    ii = float(st["ii"])
    xi = float(st["dot_xi"])
    if ss <= 0:
        raise ContractError("clean target has no energy")
    a = xs / ss
    proj = a * a * ss
    residual = max(xx - proj, 1e-30)
    si_sdr = 10.0 * math.log10(max(proj, 1e-30) / residual)
    plain_residual = max(xx - 2.0 * xs + ss, 1e-30)
    snr = 10.0 * math.log10(max(ss, 1e-30) / plain_residual)
    retention = 20.0 * math.log10(max(abs(a), 1e-30))
    leakage = None
    if ii > 0:
        leakage = 20.0 * math.log10(max(abs(xi / ii), 1e-30))
    return {
        "si_sdr_db": round(si_sdr, 6),
        "snr_db": round(snr, 6),
        "target_retention_db": round(retention, 6),
        "interference_leakage_db": None if leakage is None else round(leakage, 6),
    }


def si_sdri_db(mix_stats: dict, out_stats: dict) -> float:
    """SI-SDR improvement of an estimate over the mixture (both vs the target)."""
    return round(metrics_from_stats(out_stats)["si_sdr_db"]
                 - metrics_from_stats(mix_stats)["si_sdr_db"], 6)


def score_arm(estimate, target, interferer, mix_signal) -> dict:
    """Full per-arm reading: metrics + SI-SDRi relative to the mixture."""
    out_stats = stats_for(estimate, target, interferer)
    mix_stats = stats_for(mix_signal, target, interferer)
    metrics = metrics_from_stats(out_stats)
    metrics["si_sdri_db"] = si_sdri_db(mix_stats, out_stats)
    metrics["mix_si_sdr_db"] = metrics_from_stats(mix_stats)["si_sdr_db"]
    return metrics


# --------------------------------------------------------------------------- #
# mixture component reconstruction (no audio written by the frozen run)
# --------------------------------------------------------------------------- #

def take_interferer_window(signal, length: int) -> np.ndarray:
    """Zero-pad / truncate an interferer to exactly ``length`` samples."""
    x = np.asarray(signal, dtype=np.float64)
    if x.size < length:
        x = np.concatenate([x, np.zeros(length - x.size, dtype=np.float64)])
    return x[:length]


def reconstruct_components(clean_pcm, mix_pcm, interferer_source_pcm, mixture) -> dict:
    """Rebuild the mixture's target / interferer components exactly as mixed.

    ``mix = peak_normalisation_gain * (target + interferer_gain * interferer)``
    with the target being the *whole* frozen clean evaluation segment (Round-1
    writes the clean wav as the evaluation segment, not the source recording).
    """
    n = int(np.asarray(mix_pcm).size)
    norm = float(mixture["peak_normalisation_gain"])
    gain = float(mixture["interferer_gain"])
    target = pcm16_to_float(clean_pcm) * norm
    if target.size < n:
        raise ContractError("clean segment shorter than mixture")
    target = target[:n]
    start = int(mixture["interferer"]["window_start_sample"])
    inter_src = pcm16_to_float(interferer_source_pcm)[start:start + n]
    inter = take_interferer_window(inter_src, n) * gain * norm
    mix = pcm16_to_float(mix_pcm)
    return {"target": target, "interferer": inter, "mix": mix, "length": n}


# --------------------------------------------------------------------------- #
# resampling (lazy SciPy polyphase, anti-aliased)
# --------------------------------------------------------------------------- #

def _scipy_resample_poly(signal, up: int, down: int) -> np.ndarray:
    from scipy.signal import resample_poly  # lazy: absent under ``python3 -I``
    return resample_poly(np.asarray(signal, dtype=np.float64), up, down)


def downsample_16k_to_8k(signal) -> np.ndarray:
    """Anti-aliased 16 kHz -> 8 kHz (polyphase FIR, Kaiser-windowed)."""
    return _scipy_resample_poly(signal, 1, 2)


def upsample_8k_to_16k(signal) -> np.ndarray:
    """8 kHz -> 16 kHz polyphase interpolation (does *not* invent HF content)."""
    return _scipy_resample_poly(signal, 2, 1)


def resample_length(n_in: int, up: int, down: int) -> int:
    """Exact output length of ``resample_poly`` for a given input length."""
    g = math.gcd(up, down)
    up, down = up // g, down // g
    return int(math.ceil(n_in * up / down))


def align_fixed_delay(estimate, delay_samples: int) -> np.ndarray:
    """Shift an estimate by a *pre-declared* fixed delay (no oracle search).

    A positive ``delay_samples`` means the model's output lags the reference by
    that many samples; we trim it from the front and zero-pad the tail so the
    estimate stays the same length.  ``delay_samples`` must be pre-registered;
    this helper never searches for the best lag.
    """
    x = np.asarray(estimate, dtype=np.float64)
    d = int(delay_samples)
    if d == 0:
        return x
    if d > 0:
        return np.concatenate([x[d:], np.zeros(d, dtype=np.float64)])[: x.size]
    pad = np.zeros(-d, dtype=np.float64)
    return np.concatenate([pad, x])[: x.size]


# --------------------------------------------------------------------------- #
# frozen contract verification
# --------------------------------------------------------------------------- #

def _expected_reference_hash(manifest, sample, root: str) -> dict:
    """Recompute a reference window + its float32 PCM hash from the source."""
    enroll = sample["enrollment"]
    source_path = enroll["source_path"]
    # The source may live in the shared checkout / home; the manifest records an
    # absolute path.  If it is missing we fail closed rather than skip.
    if not os.path.isfile(source_path):
        raise ContractError(f"reference source missing: {source_path}")
    info = read_wav_pcm16(source_path)
    if info["sha256"] != enroll["source_sha256"]:
        raise ContractError(
            f"reference source hash mismatch for {sample['item_id']}: "
            f"{info['sha256']} != {enroll['source_sha256']}")
    start = int(enroll["window_start_sample"])
    window = info["pcm"][start:start + ENROLL_SAMPLES]
    if window.size != ENROLL_SAMPLES:
        raise ContractError(
            f"reference window truncated for {sample['item_id']}: "
            f"{window.size} != {ENROLL_SAMPLES}")
    pcm_hash = float32_pcm_hash(window)
    if pcm_hash != enroll["sample_sha256"]:
        raise ContractError(
            f"reference PCM hash mismatch for {sample['item_id']}: "
            f"{pcm_hash} != {enroll['sample_sha256']}")
    return {
        "item_id": sample["item_id"],
        "mode": enroll["mode"],
        "source_path": source_path,
        "source_sha256": enroll["source_sha256"],
        "source_record_id": enroll["source_record_id"],
        "window_start_sample": start,
        "seconds": ENROLL_SECONDS,
        "sample_sha256": pcm_hash,
    }


def item_group(language: str) -> str:
    return GROUP_USER if language == USER_LANGUAGE else GROUP_CORPUS


def build_contract(manifest: dict, root: str) -> dict:
    """Validate the frozen manifest end-to-end and return the stored contract."""
    if manifest.get("schema") != FROZEN_MANIFEST_SCHEMA:
        raise ContractError(f"unexpected manifest schema: {manifest.get('schema')}")
    if manifest.get("status") != "complete":
        raise ContractError(f"manifest is not complete: {manifest.get('status')}")
    samples = manifest.get("samples") or []
    if len(samples) != 5:
        raise ContractError(f"expected 5 samples, got {len(samples)}")

    references = []
    clean_hashes = {}
    mix_hashes = {}
    separated_hashes = {}
    groups = {GROUP_USER: 0, GROUP_CORPUS: 0}
    total_mixtures = 0

    for sample in samples:
        item_id = sample["item_id"]
        group = item_group(sample.get("language"))
        # clean segment (the whole frozen clean wav is the evaluation segment)
        clean_path = os.path.join(root, sample["clean"]["path"])
        if not os.path.isfile(clean_path):
            raise ContractError(f"missing clean wav: {clean_path}")
        clean_hash = sha256_file(clean_path)
        if clean_hash != sample["clean"]["sha256"]:
            raise ContractError(f"clean wav hash mismatch: {clean_path}")
        clean_hashes[sample["clean"]["path"]] = clean_hash

        references.append(_expected_reference_hash(manifest, sample, root))

        mixtures = sample.get("mixtures") or []
        if len(mixtures) != len(SNR_LEVELS_DB):
            raise ContractError(
                f"{item_id}: expected {len(SNR_LEVELS_DB)} mixtures, got {len(mixtures)}")
        for mixture in mixtures:
            sid = mixture["sample_id"]
            mix_path = os.path.join(root, mixture["mix"]["path"])
            sep_path = os.path.join(root, mixture["separated"]["path"])
            inter_path = mixture["interferer"]["path"]
            if not os.path.isfile(inter_path):
                raise ContractError(f"missing interferer wav: {inter_path}")
            ih = sha256_file(inter_path)
            if ih != mixture["interferer"]["sha256"]:
                raise ContractError(f"interferer wav hash mismatch: {inter_path}")
            for path, table, key in (
                (mix_path, mix_hashes, "mix"),
                (sep_path, separated_hashes, "separated"),
            ):
                if not os.path.isfile(path):
                    raise ContractError(f"missing {key} wav: {path}")
                h = sha256_file(path)
                if h != mixture[key]["sha256"]:
                    raise ContractError(f"{key} wav hash mismatch: {path}")
                table[mixture[key]["path"]] = h
            total_mixtures += 1
            groups[group] += 1

    if total_mixtures != 20:
        raise ContractError(f"expected 20 mixtures, got {total_mixtures}")
    if groups[GROUP_USER] != 8 or groups[GROUP_CORPUS] != 12:
        raise ContractError(f"expected 8 user / 12 corpus, got {groups}")
    if len(references) != 5:
        raise ContractError(f"expected 5 references, got {len(references)}")

    return {
        "schema": "voice-tse-model-compare/contract@1",
        "manifest_sha256": FROZEN_MANIFEST_SHA256,
        "manifest_schema": FROZEN_MANIFEST_SCHEMA,
        "sample_rate": SAMPLE_RATE,
        "snr_levels_db": list(SNR_LEVELS_DB),
        "enroll_seconds": ENROLL_SECONDS,
        "enroll_samples": ENROLL_SAMPLES,
        "items": [
            {
                "item_id": s["item_id"],
                "language": s.get("language"),
                "group": item_group(s.get("language")),
                "reference": s.get("reference"),
                "reference_source": s.get("reference_source"),
                "unit": s.get("unit"),
                "clean_path": s["clean"]["path"],
                "clean_sha256": s["clean"]["sha256"],
                "evaluation_seconds": s.get("evaluation_seconds"),
                "mixtures": [
                    {
                        "sample_id": m["sample_id"],
                        "snr_db": m["snr_db"],
                        "measured_snr_db": m["measured_snr_db"],
                        "mix_path": m["mix"]["path"],
                        "mix_sha256": m["mix"]["sha256"],
                        "separated_path": m["separated"]["path"],
                        "separated_sha256": m["separated"]["sha256"],
                        "interferer_path": m["interferer"]["path"],
                        "interferer_sha256": m["interferer"]["sha256"],
                        "interferer_window_start_sample":
                            m["interferer"]["window_start_sample"],
                        "interferer_gain": m["interferer_gain"],
                        "peak_normalisation_gain": m["peak_normalisation_gain"],
                    }
                    for m in (s.get("mixtures") or [])
                ],
            }
            for s in samples
        ],
        "references": references,
        "clean_hashes": clean_hashes,
        "mix_hashes": mix_hashes,
        "separated_hashes": separated_hashes,
        "groups": groups,
        "total_mixtures": total_mixtures,
    }


def contract_sha256(contract: dict) -> str:
    canonical = json.dumps(contract, ensure_ascii=False, sort_keys=True,
                           separators=(",", ":"))
    return sha256_text(canonical)
