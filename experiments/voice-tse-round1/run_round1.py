#!/usr/bin/env python3
"""Voice target-speaker separation, Round 1 — offline, deterministic, auto-driven.

Round 1 answers one question: does an available local target-speaker extraction
(TSE) model actually lift a known target voice out of a controlled mixture, and
does that lift survive into an offline ASR transcript?

Pipeline (no interactive prompts; audio never leaves the machine):

  1. inventory the two pre-registered source roots
       * ``experiments/voice-turn-detection-compare/worst-cases-replay/data/``
       * ``~/.cloudcli/voice-data/``
  2. select target items by a fixed, recorded selection rule
  3. synthesize mixtures at the pre-registered SNR levels with a fixed seed
  4. probe candidate TSE / ASR backends in a fixed order (:data:`CANDIDATE_BACKENDS`)
  5. run the TSE with an explicit 3 s target reference and never with the model's
     auto-enrollment path: user-voice items use a held-out reference from a
     *different* recording of the same user in the voice store, corpus items use
     the first 3 s of the same recording (those speakers are not the user).  In
     both cases the evaluation segment is disjoint from the reference audio.
  6. run an offline ASR on three arms: clean target, unfiltered mixture (control),
     separated output (filtered)
  7. write audio / manifest / report under a private root (0700 dirs, 0600 files)

Backend classes
---------------
CAM++, WeSpeaker and the 3D-Speaker ``campplus_sv_*`` ONNX file shipped for the
speaker tracker are **speaker embedding** models: they map a waveform to a
verification embedding and never produce separated audio.  They are classified
``speaker_embedding`` below and are *not* TSE.  Only entries whose ``kind`` is
``tse`` may be selected as the separation backend; only entries whose ``kind`` is
``asr_offline`` may transcribe audio.

Usage::

    python3 experiments/voice-tse-round1/run_round1.py --dry-run --out <root>
    python3 experiments/voice-tse-round1/run_round1.py --out <root>
    python3 experiments/voice-tse-round1/run_round1.py --provision
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import pwd
import re
import shutil
import subprocess
import sys
import wave

# --------------------------------------------------------------------------- #
# pre-registered constants
# --------------------------------------------------------------------------- #

SAMPLE_RATE = 16000
SNR_LEVELS_DB = (-5.0, 0.0, 5.0, 10.0)
SEED = 42
ENROLL_SECONDS = 3.0           # the TSE model takes an explicit 3 s enrollment sample
MAX_EVAL_SECONDS = 8.0         # evaluation segment cap; keeps a CPU round short
MIN_EVAL_SECONDS = 5.0         # below this the item is too short to be informative
#: Round 1 keeps the run small and covers both pre-registered source roots.
DEFAULT_QUOTA = {"en": 3, "zh": 2}
PEAK_CEILING = 0.7             # mixture peak ceiling (same gain on both sources)
MIN_RMS = 1e-5                 # below this an input or component counts as silent

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

ROOT_REL = {
    "corpus": os.path.join(
        "experiments", "voice-turn-detection-compare", "worst-cases-replay", "data"
    ),
    "user_voice": os.path.join(".cloudcli", "voice-data"),
}

CORPUS_MANIFEST_REL = os.path.join(
    "experiments", "voice-turn-detection-compare", "manifest.json"
)

DEFAULT_OUT_REL = os.path.join(".local", "share", "claudecodeui", "voice-tse-round1")
RUNTIME_REL = os.path.join(".local", "share", "claudecodeui", "voice-tse-round1-runtime")

#: Pinned so a re-run resolves the same code.  ``--provision`` installs these.
PINNED_WHEELS = ("onnxruntime==1.32.0", "voxlock==1.3.1", "sherpa-onnx==2.0.4")

AUDIO_SUFFIXES = (".wav",)

#: Classified so nothing downstream can confuse a speaker embedding with TSE.
#: Probe order is exactly this tuple order, filtered by ``kind``.
CANDIDATE_BACKENDS = (
    {
        "id": "voxlock",
        "kind": "tse",
        "round1_selectable": True,
        "probe": "python-import:voxlock",
        "note": (
            "local ONNX target-speaker extraction; enroll + recurrent chunk networks, "
            "waveform in / waveform out; explicit voice sample, not auto-enrollment"
        ),
    },
    {
        "id": "sherpa-onnx-voxlock-bundle",
        "kind": "tse",
        "round1_selectable": False,
        "probe": "file:<runtime>/models/voxlock-sherpa",
        "note": (
            "official k2-fsa speech-enhancement VoxLock int8 bundle (same model class, "
            "sherpa-onnx runtime); probed and reported, Round 1 selects the voxlock "
            "runtime above. Documented to pass audio through for <3 s input."
        ),
    },
    {
        "id": "open-voicefilter-lite",
        "kind": "tse",
        "round1_selectable": False,
        "probe": "python-import:open_voicefilter_lite",
        "note": (
            "local ONNX; the in-repo prior eval measured ~0 dB SI-SDRi on speech, i.e. "
            "pass-through; probed and reported but not selected in Round 1"
        ),
    },
    {
        "id": "sherpa-onnx-campplus-embedding",
        "kind": "speaker_embedding",
        "round1_selectable": False,
        "probe": "file:<repo>/models/speaker/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
        "note": (
            "CAM++ speaker verification embedding (192-D vector). A speaker embedding, "
            "NOT target-speaker extraction: it emits no separated audio"
        ),
    },
    {
        "id": "wespeaker-embedding",
        "kind": "speaker_embedding",
        "round1_selectable": False,
        "probe": "file:<runtime>/models/wespeaker",
        "note": (
            "WeSpeaker embedding models are speaker embeddings, NOT TSE; they score a "
            "speaker and never separate a mixture"
        ),
    },
    {
        "id": "sherpa-onnx-sense-voice",
        "kind": "asr_offline",
        "round1_selectable": True,
        "probe": "python-import:sherpa_onnx + file:<runtime>/models/sensevoice/model.int8.onnx",
        "note": "offline CPU SenseVoice ASR through sherpa-onnx; no network at decode time",
    },
    {
        "id": "sherpa-onnx-whisper",
        "kind": "asr_offline",
        "round1_selectable": False,
        "probe": "python-import:sherpa_onnx",
        "note": "offline Whisper ASR through sherpa-onnx; probed only, Round 1 uses SenseVoice",
    },
)

TSE_KINDS = ("tse",)
ASR_KINDS = ("asr_offline",)

TEXT_PUNCT = re.compile(r"[^\w\s\u4e00-\u9fff]", re.UNICODE)
CJK = re.compile(r"[\u4e00-\u9fff]", re.UNICODE)


class InputError(Exception):
    """An input file violates the contract (fail closed, never silently skip)."""


class BackendMissing(Exception):
    """A required model/backend is unavailable in this environment."""


# --------------------------------------------------------------------------- #
# paths / io helpers
# --------------------------------------------------------------------------- #

def real_home():
    """The account's home from passwd, not $HOME.

    The driver may run with an isolated $HOME; the private runtime (pinned
    dependencies + weights) must stay findable regardless.
    """
    try:
        return pwd.getpwuid(os.getuid()).pw_dir
    except KeyError:  # pragma: no cover - no passwd entry
        return os.path.expanduser("~")


def runtime_dir():
    return os.path.join(real_home(), RUNTIME_REL)


def pydeps_dir():
    return os.path.join(runtime_dir(), "pydeps")


def tse_model_dir():
    return os.path.join(runtime_dir(), "models", "voxlock")


def asr_model_dirs():
    out = []
    env = os.environ.get("VOICE_TSE_ROUND1_ASR_MODEL_DIR")
    if env:
        out.append(env)
    out.append(os.path.join(runtime_dir(), "models", "sensevoice"))
    out.append("/home/yale/work/sv-probe/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17")
    return out


def repo_root():
    out = subprocess.run(
        ["git", "-C", SCRIPT_DIR, "rev-parse", "--show-toplevel"],
        capture_output=True, text=True,
    )
    if out.returncode == 0 and out.stdout.strip():
        return out.stdout.strip()
    return os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))


def shared_checkout_root():
    """The canonical checkout that owns the shared ``.git`` directory.

    The corpus under ``worst-cases-replay/data/`` is git-ignored and therefore
    absent from a fresh worktree; when this run executes inside a worktree the
    shared checkout is where the pre-registered source root actually lives.
    """
    out = subprocess.run(
        ["git", "-C", SCRIPT_DIR, "rev-parse", "--path-format=absolute", "--git-common-dir"],
        capture_output=True, text=True,
    )
    if out.returncode == 0 and out.stdout.strip():
        return os.path.dirname(out.stdout.strip())
    return None


def resolve_source_root(rel):
    """First existing candidate, in a recorded order.

    The corpus under ``worst-cases-replay/data/`` is git-ignored, so a fresh
    worktree does not carry it; the shared checkout does.  ``~/.cloudcli`` is
    home-relative, so the account home is a candidate too.
    """
    tried = []
    candidates = [("worktree", os.path.join(repo_root(), rel))]
    shared = shared_checkout_root()
    if shared:
        candidates.append(("shared-checkout", os.path.join(shared, rel)))
    candidates.append(("home", os.path.join(real_home(), rel)))
    for kind, candidate in candidates:
        tried.append(candidate)
        if os.path.isdir(candidate) and audio_files(candidate):
            return candidate, {"root": candidate, "resolution": kind, "candidates": tried}
    return tried[0], {"root": tried[0], "resolution": "missing", "candidates": tried}


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def ensure_dir(path, mode=0o700):
    os.makedirs(path, exist_ok=True)
    os.chmod(path, mode)
    return path


def write_bytes_private(path, data):
    ensure_dir(os.path.dirname(path))
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.chmod(tmp, 0o600)
    finally:
        pass
    os.replace(tmp, path)
    os.chmod(path, 0o600)
    return path


def write_json_private(path, obj):
    data = json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    return write_bytes_private(path, data.encode("utf-8"))


def _module_version(name):
    try:
        mod = __import__(name)
    except Exception:
        return None
    return getattr(mod, "__version__", "unknown")


def module_available(name):
    """Availability without importing: current interpreter, then the private deps dir.

    A dry-run must report the same backend availability a real run would get
    without loading anything or touching the network.
    """
    version = _module_version(name)
    if version is not None:
        return True, f"current interpreter ({version})"
    deps = pydeps_dir()
    if os.path.isdir(deps):
        normalized = name.replace("-", "_").lower()
        for entry in os.listdir(deps):
            stem = entry.split("-")[0].replace("-", "_").lower()
            if entry == name or entry == name + ".py" or stem == normalized:
                return True, f"private pydeps ({os.path.join(deps, entry)})"
    return False, None


def _numpy():
    try:
        import numpy
    except ImportError as exc:
        raise BackendMissing(f"numpy unavailable: {exc}")
    return numpy


def _is_under(path, parent):
    path = os.path.realpath(path)
    parent = os.path.realpath(parent)
    return path == parent or path.startswith(parent + os.sep)


# --------------------------------------------------------------------------- #
# audio I/O + validation (AC1: fail closed on bad input)
# --------------------------------------------------------------------------- #

def read_wav(path):
    """Read a 16 kHz mono 16-bit PCM wav.  Raises :class:`InputError` otherwise."""
    np = _numpy()
    if not os.path.isfile(path):
        raise InputError(f"missing input: {path}")
    try:
        with wave.open(path, "rb") as wf:
            channels = wf.getnchannels()
            rate = wf.getframerate()
            width = wf.getsampwidth()
            frames = wf.getnframes()
            raw = wf.readframes(frames)
    except (wave.Error, EOFError) as exc:
        raise InputError(f"not a readable PCM wav: {path}: {exc}")
    if channels != 1:
        raise InputError(f"non-mono input ({channels} channels): {path}")
    if rate != SAMPLE_RATE:
        raise InputError(f"sample rate {rate} != {SAMPLE_RATE}: {path}")
    if width != 2:
        raise InputError(f"sample width {width * 8} bit != 16 bit PCM: {path}")
    if frames <= 0:
        raise InputError(f"empty audio (0 frames): {path}")
    signal = np.frombuffer(raw, dtype="<i2").astype(np.float64) / 32768.0
    if signal.size != frames:
        raise InputError(f"truncated audio ({signal.size}/{frames} frames): {path}")
    if signal.size == 0:
        raise InputError(f"empty audio (0 samples): {path}")
    rms = float(np.sqrt(np.mean(signal * signal)))
    if rms < MIN_RMS:
        raise InputError(f"zero-level audio (rms={rms:.3e}) — fail closed: {path}")
    return {
        "signal": signal,
        "sample_rate": rate,
        "channels": channels,
        "duration_seconds": round(frames / float(rate), 6),
        "frames": frames,
        "rms": rms,
        "sha256": sha256_file(path),
    }


def write_wav_private(path, signal):
    """Quantize to 16-bit PCM, write with 0600, and return the stored-domain signal."""
    np = _numpy()
    x = np.clip(np.asarray(signal, dtype=np.float64), -1.0, 1.0)
    pcm = np.round(x * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm.tobytes())
    write_bytes_private(path, buf.getvalue())
    return np.asarray(pcm, dtype=np.float64) / 32768.0


# --------------------------------------------------------------------------- #
# mixing (AC1: measured SNR must match the requested level)
# --------------------------------------------------------------------------- #

def mix_at_snr(target, interferer, snr_db):
    """Scale ``interferer`` so rms(target)/rms(g*interferer) == ``snr_db``.

    Both components take the same peak-normalisation gain, so the ratio holds.
    """
    np = _numpy()
    t = np.asarray(target, dtype=np.float64)
    i = np.asarray(interferer, dtype=np.float64)
    if t.shape != i.shape:
        raise InputError(f"target/interferer length mismatch: {t.shape} vs {i.shape}")
    n = t.size
    if n == 0:
        raise InputError("cannot mix empty audio")
    rms_t = float(np.sqrt(np.sum(t * t) / n))
    rms_i = float(np.sqrt(np.sum(i * i) / n))
    if rms_t < MIN_RMS:
        raise InputError(f"target is zero-level (rms={rms_t:.3e}) — fail closed")
    if rms_i < MIN_RMS:
        raise InputError(f"interferer is zero-level (rms={rms_i:.3e}) — fail closed")
    gain = (rms_t / rms_i) * (10.0 ** (-snr_db / 20.0))
    t2 = t.copy()
    i2 = gain * i
    mix = t2 + i2
    peak = float(np.max(np.abs(mix)))
    norm = 1.0
    if peak > PEAK_CEILING:
        norm = PEAK_CEILING / peak
        t2 = t2 * norm
        i2 = i2 * norm
        mix = mix * norm
    measured = 20.0 * math.log10(
        float(np.sqrt(np.mean(t2 * t2))) / float(np.sqrt(np.mean(i2 * i2)))
    )
    if abs(measured - snr_db) > 0.01:
        raise AssertionError(f"mixing is off: requested {snr_db} dB, measured {measured} dB")
    return {
        "mix": mix,
        "target": t2,
        "interferer": i2,
        "interferer_gain": gain,
        "peak_normalisation_gain": norm,
        "measured_snr_db": measured,
    }


# --------------------------------------------------------------------------- #
# metrics — sufficient statistics make every reported value re-derivable
# --------------------------------------------------------------------------- #

def stats_for(estimate, target, interferer):
    """Dot products of one arm against the clean target and the interferer.

    ``si_sdr``, ``snr``, target retention and interference leakage are all
    functions of these five numbers, so the checker recomputes them without audio.
    """
    np = _numpy()
    x = np.asarray(estimate, dtype=np.float64)
    s = np.asarray(target, dtype=np.float64)
    if x.shape != s.shape:
        raise InputError(f"estimate/target length mismatch: {x.shape} vs {s.shape}")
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
            raise InputError("interferer/target length mismatch")
        stats["dot_xi"] = float(np.dot(x, i))
        stats["ii"] = float(np.dot(i, i))
    return stats


def metrics_from_stats(st):
    """Closed-form metrics from :func:`stats_for` output."""
    ss = float(st["ss"])
    xx = float(st["xx"])
    xs = float(st["xs"])
    ii = float(st["ii"])
    xi = float(st["dot_xi"])
    if ss <= 0:
        raise InputError("clean target has no energy")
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


# --------------------------------------------------------------------------- #
# ASR text scoring (WER / CER)
# --------------------------------------------------------------------------- #

def normalise_text(text, unit):
    text = (text or "").lower()
    text = TEXT_PUNCT.sub(" ", text)
    text = re.sub(r"\s+", " ", text).strip()
    if unit == "char":
        return text.replace(" ", "")
    return text


def tokenise(text, unit):
    if unit == "char":
        return list(text)
    return text.split(" ") if text else []


def unit_of(reference):
    return "char" if CJK.search(reference or "") else "word"


def edit_distance(ref_units, hyp_units):
    prev = list(range(len(hyp_units) + 1))
    for r, ru in enumerate(ref_units, start=1):
        cur = [r]
        for h, hu in enumerate(hyp_units, start=1):
            cur.append(min(
                prev[h] + 1,
                cur[h - 1] + 1,
                prev[h - 1] + (0 if ru == hu else 1),
            ))
        prev = cur
    return prev[-1]


def asr_score(reference, hypothesis, unit):
    """WER (whitespace words) and CER (characters), both fully re-derivable."""
    ref_word = normalise_text(reference, "word")
    hyp_word = normalise_text(hypothesis, "word")
    ref_char = normalise_text(reference, "char")
    hyp_char = normalise_text(hypothesis, "char")
    word_ref_units = tokenise(ref_word, "word")
    char_ref_units = tokenise(ref_char, "char")
    word_edits = edit_distance(word_ref_units, tokenise(hyp_word, "word"))
    char_edits = edit_distance(char_ref_units, tokenise(hyp_char, "char"))
    wer = None
    if unit == "word" and word_ref_units:
        wer = round(word_edits / float(len(word_ref_units)), 6)
    return {
        "unit": unit,
        "wer": wer,
        "wer_units": len(word_ref_units) if unit == "word" else None,
        "wer_edits": word_edits if unit == "word" else None,
        "cer": round(char_edits / float(len(char_ref_units)), 6) if char_ref_units else None,
        "cer_units": len(char_ref_units),
        "cer_edits": char_edits,
        "normalised_reference_words": ref_word,
        "normalised_hypothesis_words": hyp_word,
        "normalised_reference_chars": ref_char,
        "normalised_hypothesis_chars": hyp_char,
    }


# --------------------------------------------------------------------------- #
# inventory / item selection
# --------------------------------------------------------------------------- #

def audio_files(root):
    found = []
    for base, _dirs, files in os.walk(root):
        for name in files:
            if name.lower().endswith(AUDIO_SUFFIXES):
                found.append(os.path.join(base, name))
    found.sort()
    return found


def inventory_root(root):
    entries = []
    for path in audio_files(root):
        entries.append({
            "path": path,
            "relative_path": os.path.relpath(path, root),
            "bytes": os.path.getsize(path),
            "sha256": sha256_file(path),
        })
    pool_digest = sha256_text("\n".join(
        f"{e['relative_path']}:{e['bytes']}:{e['sha256']}" for e in entries
    ))
    return {
        "root": root,
        "readable_audio_files": len(entries),
        "samples": entries,
        "pool_digest_sha256": pool_digest,
    }


def load_reference_texts():
    path = os.path.join(repo_root(), CORPUS_MANIFEST_REL)
    refs = {}
    if not os.path.isfile(path):
        return refs, None
    with open(path, "r", encoding="utf-8") as fh:
        doc = json.load(fh)
    for sample in doc.get("samples", []):
        sid = sample.get("id")
        ref = sample.get("reference")
        if sid and ref:
            refs[sid] = ref
    return refs, {"path": path, "sha256": sha256_file(path)}


def user_voice_reference(wav_path):
    """The provider transcript stored next to a user-voice clip (pseudo-reference).

    User clips are written as ``<recordId>-<segmentIndex>.wav`` with a sidecar
    named ``<recordId>.json``, so try the exact stem first and then the
    segment-number-stripped stem.
    """
    stem = os.path.splitext(wav_path)[0]
    sidecars = [stem + ".json"]
    stripped = re.sub(r"-\d+$", "", stem)
    if stripped != stem:
        sidecars.append(stripped + ".json")
    for sidecar in sidecars:
        if not os.path.isfile(sidecar):
            continue
        try:
            with open(sidecar, "r", encoding="utf-8") as fh:
                doc = json.load(fh)
        except (OSError, ValueError):
            continue
        text = None
        segments = doc.get("segments") or []
        if segments and isinstance(segments[0], dict):
            text = segments[0].get("text")
        if text:
            return text, {"path": sidecar, "sha256": sha256_file(sidecar)}
    return None, None


def select_items(inv_corpus, inv_user, quota=None):
    """Deterministic target selection; every exclusion is recorded.

    ``quota`` caps how many items each source root contributes.  Candidates are
    sorted (language, item id) and the first ``quota`` long-enough ones per
    language are taken; everything else is listed under ``excluded``.
    """
    quota = DEFAULT_QUOTA if quota is None else quota
    refs, _ref_source = load_reference_texts()
    excluded = []
    items = []

    for entry in inv_corpus["samples"]:
        if not entry["relative_path"].startswith("corpus-a/"):
            continue
        sid = os.path.splitext(os.path.basename(entry["path"]))[0]
        ref = refs.get(sid)
        if not ref:
            excluded.append({"path": entry["path"], "reason": "no committed reference text"})
            continue
        items.append(dict(entry, item_id=sid, language="en", reference=ref,
                          reference_source="committed-manifest"))

    for entry in inv_user["samples"]:
        sid = os.path.splitext(os.path.basename(entry["path"]))[0]
        ref, sidecar = user_voice_reference(entry["path"])
        if not ref:
            excluded.append({"path": entry["path"], "reason": "no stored transcript sidecar"})
            continue
        items.append(dict(entry, item_id=sid, language="zh", reference=ref,
                          reference_source="stored-provider-transcript", sidecar=sidecar))

    items.sort(key=lambda e: (0 if e["language"] == "en" else 1, e["item_id"]))

    usable_by_language = {"en": [], "zh": []}
    for entry in items:
        try:
            info = read_wav(entry["path"])
        except InputError as exc:
            excluded.append({"path": entry["path"], "reason": str(exc)})
            continue
        needed = ENROLL_SECONDS + MIN_EVAL_SECONDS
        if info["duration_seconds"] < needed:
            excluded.append({
                "path": entry["path"],
                "reason": (f"shorter than enrollment {ENROLL_SECONDS:.0f} s + minimum "
                           f"evaluation {MIN_EVAL_SECONDS:.0f} s ({info['duration_seconds']:.2f} s)"),
            })
            continue
        usable_by_language[entry["language"]].append(
            dict(entry, duration_seconds=info["duration_seconds"])
        )

    selected = []
    for language, cap in quota.items():
        chosen = usable_by_language[language][:cap]
        selected.extend(chosen)
        for entry in usable_by_language[language][cap:]:
            excluded.append({"path": entry["path"],
                             "reason": f"{language} quota {cap} for Round 1"})
    selected.sort(key=lambda e: (0 if e["language"] == "en" else 1, e["item_id"]))
    return selected, excluded


def pick_interferer(pool, item_id, snr_db, min_seconds):
    usable = [e for e in pool if e.get("duration_seconds", 0) >= min_seconds]
    if not usable:
        raise InputError(f"no interferer long enough (>= {min_seconds:.1f} s)")
    key = f"{SEED}:{item_id}:{snr_db:.1f}".encode("utf-8")
    start = int.from_bytes(hashlib.sha256(key).digest()[:8], "big") % len(usable)
    return usable[start]


def loudest_window(signal, length):
    """Start index of the ``length``-sample window with the most energy.

    Some interferer clips open with silence (the span that was captured was a
    pause); taking a fixed prefix would mix silence.  The window is a pure
    function of the samples, so the choice stays deterministic.
    """
    np = _numpy()
    x = np.asarray(signal, dtype=np.float64)
    if len(x) <= length:
        return 0
    energy = x * x
    cumulative = np.concatenate(([0.0], np.cumsum(energy)))
    sums = cumulative[length:] - cumulative[:-length]
    return int(np.argmax(sums))


def take_interferer_window(signal, length):
    np = _numpy()
    x = np.asarray(signal, dtype=np.float64)
    if len(x) < length:
        x = np.concatenate([x, np.zeros(length - len(x), dtype=np.float64)])
    start = loudest_window(x, length)
    return x[start:start + length]


# --------------------------------------------------------------------------- #
# runtime / backend probing
# --------------------------------------------------------------------------- #

def dependency_state():
    return {
        "python": sys.executable,
        "python_version": "%d.%d.%d" % sys.version_info[:3],
        "numpy": _module_version("numpy"),
        "onnxruntime": _module_version("onnxruntime"),
        "voxlock": _module_version("voxlock"),
        "sherpa_onnx": _module_version("sherpa_onnx"),
        "open_voicefilter_lite": _module_version("open_voicefilter_lite"),
    }


def maybe_reexec_with_pydeps(argv, steps):
    """Add the private dependency dir to PYTHONPATH and re-exec once."""
    if os.environ.get("VOICE_TSE_ROUND1_DEPS_READY") == "1":
        return
    deps = pydeps_dir()
    if not os.path.isdir(deps):
        return
    env = dict(os.environ)
    env["PYTHONPATH"] = deps + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    env["VOICE_TSE_ROUND1_DEPS_READY"] = "1"
    steps.append({"step": "reexec", "reason": "load pinned private dependencies",
                  "pythonpath": env["PYTHONPATH"]})
    os.execve(sys.executable,
              [sys.executable, os.path.abspath(__file__)] + list(argv),
              env)


def provision():
    """Install the pinned wheels into the private runtime dir; mirror weights."""
    deps = ensure_dir(pydeps_dir())
    steps = []
    cmd = [sys.executable, "-m", "pip", "install", "--quiet", "--target", deps, *PINNED_WHEELS]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    steps.append({"step": "pip-install", "command": " ".join(cmd),
                  "returncode": proc.returncode, "stderr_tail": proc.stderr[-2000:]})
    if proc.returncode != 0:
        return 1, {"ok": False, "steps": steps}

    env = dict(os.environ)
    env["PYTHONPATH"] = deps + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    env["VOICE_TSE_ROUND1_DEPS_READY"] = "1"
    dst = os.path.join(runtime_dir(), "models", "voxlock")
    code = (
        "import json, os, shutil\n"
        "from voxlock import download\n"
        "src = download('int8')\n"
        "dst = %r\n"
        "os.makedirs(dst, exist_ok=True)\n"
        "out = []\n"
        "for name in sorted(os.listdir(src)):\n"
        "    if name.endswith('.onnx') or name.endswith('.yaml'):\n"
        "        shutil.copy2(os.path.join(src, name), os.path.join(dst, name))\n"
        "        out.append(name)\n"
        "print(json.dumps(out))\n"
    ) % dst
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env)
    steps.append({"step": "fetch-tse-weights", "returncode": proc.returncode,
                  "stderr_tail": proc.stderr[-2000:], "files": proc.stdout.strip() or None})
    if proc.returncode != 0:
        return 1, {"ok": False, "steps": steps}

    src_dir = os.environ.get(
        "VOICE_TSE_ROUND1_SENSEVOICE_SRC",
        "/home/yale/work/sv-probe/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17",
    )
    dst_dir = ensure_dir(os.path.join(runtime_dir(), "models", "sensevoice"))
    copied = []
    for name in ("model.int8.onnx", "tokens.txt"):
        src = os.path.join(src_dir, name)
        if os.path.isfile(src):
            target = os.path.join(dst_dir, name)
            shutil.copy2(src, target)
            os.chmod(target, 0o600)
            copied.append(name)
    steps.append({"step": "copy-asr-weights", "source": src_dir, "files": copied})
    ok = len(copied) == 2
    return (0 if ok else 1), {"ok": ok, "steps": steps}


def probe_backends(blocked=()):
    """Probe every candidate in the fixed table order, classify, report."""
    asr_dir = next((d for d in asr_model_dirs()
                    if os.path.isfile(os.path.join(d, "model.int8.onnx"))), None)
    results = []
    for cand in CANDIDATE_BACKENDS:
        entry = {
            "id": cand["id"],
            "kind": cand["kind"],
            "round1_selectable": cand["round1_selectable"],
            "note": cand["note"],
            "probe": cand["probe"],
            "blocked_for_test": cand["kind"] in blocked,
            "available": False,
            "detail": None,
        }
        probe = cand["probe"]
        if entry["blocked_for_test"]:
            entry["detail"] = "fault injection: backend disabled by --block-backend"
        elif cand["id"] == "sherpa-onnx-sense-voice":
            sherpa_ok, sherpa_detail = module_available("sherpa_onnx")
            entry["available"] = sherpa_ok and asr_dir is not None
            entry["detail"] = (f"sherpa_onnx={'yes' if sherpa_ok else 'no'} "
                               f"({sherpa_detail}); model_dir={asr_dir}")
        elif probe.startswith("python-import:"):
            name = probe.split(":", 1)[1]
            ok, detail = module_available(name)
            entry["available"] = ok
            entry["detail"] = f"import {name} -> {'available' if ok else 'missing'} ({detail})"
        elif probe.startswith("file:"):
            target = probe.split(":", 1)[1]
            if target.startswith("<repo>"):
                suffix = target[len("<repo>"):].lstrip("/")
                options = [os.path.join(repo_root(), suffix)]
                shared = shared_checkout_root()
                if shared:
                    options.append(os.path.join(shared, suffix))
                target = next((o for o in options if os.path.exists(o)), options[0])
                entry["detail"] = f"path {target} exists={os.path.exists(target)} (checked {options})"
            else:
                target = target.replace("<runtime>", runtime_dir())
                entry["detail"] = f"path {target} exists={os.path.exists(target)}"
            entry["available"] = os.path.exists(target)
        results.append(entry)
    return results


def select_backend(probes, kinds):
    for probe in probes:
        if probe["kind"] in kinds and probe["round1_selectable"] and probe["available"]:
            return probe
    return None


def missing_report(probes, kinds):
    return [
        {"component": probe["id"], "kind": probe["kind"], "probe": probe["probe"],
         "error": probe["detail"]}
        for probe in probes
        if probe["kind"] in kinds and probe["round1_selectable"] and not probe["available"]
    ]


# --------------------------------------------------------------------------- #
# plan
# --------------------------------------------------------------------------- #

def block_targets(value):
    if value in (None, "", "none"):
        return ()
    if value == "both":
        return ("tse", "asr_offline")
    if value == "tse":
        return ("tse",)
    if value == "asr":
        return ("asr_offline",)
    raise SystemExit(f"unknown --block-backend value: {value}")


def _model_files(directory):
    if not directory or not os.path.isdir(directory):
        return []
    out = []
    for name in sorted(os.listdir(directory)):
        path = os.path.join(directory, name)
        if os.path.isfile(path):
            out.append({"file": name, "bytes": os.path.getsize(path),
                        "sha256": sha256_file(path)})
    return out


def build_plan(out_root, args):
    root = repo_root()
    corpus_root, corpus_resolution = resolve_source_root(ROOT_REL["corpus"])
    user_root, user_resolution = resolve_source_root(ROOT_REL["user_voice"])

    plan = {
        "schema": "voice-tse-round1/plan@1",
        "mode": "dry-run" if args.dry_run else "run",
        "seed": args.seed,
        "pre_registered_snr_levels_db": list(SNR_LEVELS_DB),
        "active_snr_levels_db": list(args.snr_levels),
        "sample_rate": SAMPLE_RATE,
        "enroll_seconds": ENROLL_SECONDS,
        "max_eval_seconds": MAX_EVAL_SECONDS,
        "peak_ceiling": PEAK_CEILING,
        "selection_rule": (
            "English: every corpus-a clip with a committed reference long enough for "
            "enrollment + evaluation; Chinese: every user-voice clip with a stored "
            "transcript sidecar and the same length rule; sorted (English first, then "
            "item id); the first --max-items are taken."
        ),
        "snr_definition": (
            "rms(target)/rms(interferer) over the whole evaluation window; both "
            "components receive the same peak-normalisation gain"
        ),
        "output_root": out_root,
        "output_root_outside_repo": not _is_under(out_root, root),
        "probe_order": [c["id"] for c in CANDIDATE_BACKENDS],
        "candidate_backends": [],
        "runtime": dependency_state(),
        "runtime_dir": runtime_dir(),
        "pydeps_dir": pydeps_dir(),
        "pydeps_present": os.path.isdir(pydeps_dir()),
        "sources": [],
        "items": [],
        "excluded": [],
        "network": {
            "dry_run_online": False,
            "recognition_online": False,
            "network_only_for_provisioning": True,
        },
    }

    blocked = block_targets(args.block_backend)
    probes = probe_backends(blocked)
    plan["candidate_backends"] = probes
    plan["selected_tse"] = (select_backend(probes, TSE_KINDS) or {}).get("id")
    plan["selected_asr"] = (select_backend(probes, ASR_KINDS) or {}).get("id")
    plan["missing_tse"] = missing_report(probes, TSE_KINDS)
    plan["missing_asr"] = missing_report(probes, ASR_KINDS)
    plan["tse_model_files"] = _model_files(tse_model_dir())
    asr_dir = next((d for d in asr_model_dirs()
                    if os.path.isfile(os.path.join(d, "model.int8.onnx"))), None)
    plan["asr_model"] = {"dir": asr_dir,
                         "files": _model_files(asr_dir) if asr_dir else []}

    for name, path, resolution in (
        ("corpus", corpus_root, corpus_resolution),
        ("user_voice", user_root, user_resolution),
    ):
        if not os.path.isdir(path):
            plan["sources"].append({"root_name": name, "root": path,
                                    "root_resolution": resolution,
                                    "readable_audio_files": 0, "samples": [],
                                    "pool_digest_sha256": None, "missing_root": True})
            continue
        plan["sources"].append(dict(inventory_root(path), root_name=name,
                                    root_resolution=resolution))

    corpus_inv = plan["sources"][0]
    user_inv = plan["sources"][1]
    if not corpus_inv.get("missing_root") and not user_inv.get("missing_root"):
        items, excluded = select_items(corpus_inv, user_inv, args.quota)
        _refs, ref_source = load_reference_texts()
        plan["reference_manifest"] = ref_source
        pool = []
        for entry in corpus_inv["samples"]:
            if entry["relative_path"].startswith("eot-bench-audio/"):
                try:
                    pool.append(dict(entry, duration_seconds=read_wav(entry["path"])["duration_seconds"]))
                except InputError:
                    continue
        plan["interferer_pool_size"] = len(pool)
        plan["excluded"] = excluded
        for entry in items:
            plan["items"].append({
                "item_id": entry["item_id"],
                "path": entry["path"],
                "sha256": entry["sha256"],
                "duration_seconds": entry["duration_seconds"],
                "language": entry["language"],
                "unit": unit_of(entry.get("reference")),
                "reference": entry.get("reference"),
                "reference_source": entry.get("reference_source"),
            })
    return plan


# --------------------------------------------------------------------------- #
# model execution
# --------------------------------------------------------------------------- #

_TSE_CACHE = {}


def run_tse(backend, mix_signal, enroll_signal, np):
    if backend["id"] != "voxlock":
        raise BackendMissing(f"no runner implemented for TSE backend {backend['id']}")
    from voxlock import VoxLock
    from voxlock.core import fit_sample

    model_dir = tse_model_dir()
    if not os.path.isdir(model_dir):
        raise BackendMissing(f"voxlock weights missing at {model_dir}")
    if "vl" not in _TSE_CACHE:
        threads = int(os.environ.get("VOICE_TSE_ROUND1_THREADS", "4"))
        _TSE_CACHE["vl"] = VoxLock(model_dir=model_dir, precision="int8", threads=threads)
    vl = _TSE_CACHE["vl"]
    sample = fit_sample(np.asarray(enroll_signal, dtype=np.float32))
    out = vl.isolate(np.asarray(mix_signal, dtype=np.float32), sample=sample)
    return np.asarray(out, dtype=np.float64)[: len(mix_signal)]


def sense_voice_recognizer():
    import sherpa_onnx

    model_dir = next((d for d in asr_model_dirs()
                      if os.path.isfile(os.path.join(d, "model.int8.onnx"))), None)
    if not model_dir:
        raise BackendMissing("no offline SenseVoice model directory found")
    threads = int(os.environ.get("VOICE_TSE_ROUND1_THREADS", "4"))
    return sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=os.path.join(model_dir, "model.int8.onnx"),
        tokens=os.path.join(model_dir, "tokens.txt"),
        use_itn=True,
        num_threads=threads,
    )


def run_asr(backend, signal, np, recognizer=None):
    if backend["id"] != "sherpa-onnx-sense-voice":
        raise BackendMissing(f"no runner implemented for ASR backend {backend['id']}")
    rec = recognizer or sense_voice_recognizer()
    stream = rec.create_stream()
    stream.accept_waveform(SAMPLE_RATE, np.asarray(signal, dtype=np.float32))
    rec.decode_stream(stream)
    return stream.result.text


# --------------------------------------------------------------------------- #
# execution
# --------------------------------------------------------------------------- #

def item_segments(item):
    """First 3 s as enrollment, a disjoint evaluation segment after it."""
    info = read_wav(item["path"])
    enroll_n = int(ENROLL_SECONDS * SAMPLE_RATE)
    eval_n = int(min(MAX_EVAL_SECONDS, info["duration_seconds"] - ENROLL_SECONDS) * SAMPLE_RATE)
    if eval_n <= 0:
        raise InputError(f"{item['item_id']}: no evaluation audio left after enrollment")
    enroll = info["signal"][:enroll_n]
    evaluation = info["signal"][enroll_n:enroll_n + eval_n]
    return info, enroll, evaluation


def record_id_of(path):
    """The user-voice record id, without the ``-<segment>`` suffix."""
    stem = os.path.splitext(os.path.basename(path))[0]
    return re.sub(r"-\d+$", "", stem)


def voice_store_reference(item, user_pool):
    """A held-out >=3 s reference of the *same user* from another recording.

    Round 1 must not score auto-enrollment as target identity: the reference is
    an explicit waveform selected deterministically from the user's voice store,
    stored in the manifest with its provenance and hash, and passed as the TSE
    voice sample.  If no other recording of the user exists the same-recording
    prefix is used and the fallback is disclosed.
    """
    np = _numpy()
    own = record_id_of(item["path"])
    candidates = [
        entry for entry in user_pool
        if record_id_of(entry["path"]) != own and entry["duration_seconds"] >= ENROLL_SECONDS
    ]
    if not candidates:
        return None
    key = f"{SEED}:reference:{own}".encode("utf-8")
    pick = candidates[int.from_bytes(hashlib.sha256(key).digest()[:8], "big") % len(candidates)]
    signal = read_wav(pick["path"])["signal"]
    window = loudest_window(signal, int(ENROLL_SECONDS * SAMPLE_RATE))
    sample = signal[window:window + int(ENROLL_SECONDS * SAMPLE_RATE)]
    return {
        "mode": "voice_store_reference",
        "source_path": pick["path"],
        "source_sha256": pick["sha256"],
        "source_record_id": record_id_of(pick["path"]),
        "window_start_sample": window,
        "sample": np.asarray(sample, dtype=np.float64),
    }


def target_reference(item, user_pool):
    """The explicit 3 s target reference for one item.

    The user's own clips (``zh``) are enrolled from a *different* recording in
    the user's voice store — the deployable "stored user reference" condition.
    The English corpus speakers are not the user, so their reference can only
    come from the same recording; that is recorded and disclosed.
    """
    _info, same_recording, _evaluation = item_segments(item)
    if item["language"] == "zh":
        held_out = voice_store_reference(item, user_pool)
        if held_out is not None:
            return held_out
        return {
            "mode": "same_recording_fallback",
            "source_path": item["path"],
            "source_sha256": item["sha256"],
            "source_record_id": record_id_of(item["path"]),
            "window_start_sample": 0,
            "sample": same_recording,
        }
    return {
        "mode": "same_recording",
        "source_path": item["path"],
        "source_sha256": item["sha256"],
        "source_record_id": record_id_of(item["path"]),
        "window_start_sample": 0,
        "sample": same_recording,
    }


def _artifact(path, out_root, role, sample_id):
    return {
        "role": role,
        "sample_id": sample_id,
        "path": os.path.relpath(path, out_root),
        "bytes": os.path.getsize(path),
        "sha256": sha256_file(path),
    }


def _blocked(out_root, steps, missing, reason, plan_digest=None):
    report = {
        "schema": "voice-tse-round1/report@1",
        "status": "blocked",
        "reason": reason,
        "missing_dependencies": missing,
        "completed_steps": steps,
        "remaining_steps": [
            "provision the missing backend (run_round1.py --provision) and re-run",
            "then run check_round1.py on the same output root",
        ],
        "generated_samples_preserved": True,
        "output_root": out_root,
        "aggregates": None,
        "samples": [],
        "metric_claims": None,
    }
    if plan_digest:
        report["plan_sha256"] = plan_digest
    write_json_private(os.path.join(out_root, "report.json"), report)
    print(json.dumps({"status": "blocked", "reason": reason,
                      "missing": [m["component"] for m in missing],
                      "output_root": out_root}, ensure_ascii=False))
    return 3


def execute(out_root, args, steps):
    np = _numpy()
    plan = build_plan(out_root, args)
    ensure_dir(out_root)
    for sub in ("audio", "audio/clean", "audio/mix", "audio/separated"):
        ensure_dir(os.path.join(out_root, sub))
    plan_path = os.path.join(out_root, "plan.json")
    write_json_private(plan_path, plan)

    probes = plan["candidate_backends"]
    missing_tse = missing_report(probes, TSE_KINDS)
    missing_asr = missing_report(probes, ASR_KINDS)

    if not plan["items"]:
        return _blocked(out_root, steps, [{
            "component": "inputs", "kind": "source", "probe": "inventory",
            "error": "no selectable target items in the two source roots",
        }], "no inputs", sha256_file(plan_path))

    manifest = {
        "schema": "voice-tse-round1/manifest@1",
        "mode": "run",
        "seed": plan["seed"],
        "pre_registered_snr_levels_db": list(SNR_LEVELS_DB),
        "active_snr_levels_db": list(args.snr_levels),
        "sample_rate": SAMPLE_RATE,
        "enroll_seconds": ENROLL_SECONDS,
        "max_eval_seconds": MAX_EVAL_SECONDS,
        "peak_ceiling": PEAK_CEILING,
        "snr_definition": plan["snr_definition"],
        "selection_rule": plan["selection_rule"],
        "sources": plan["sources"],
        "items": plan["items"],
        "excluded": plan["excluded"],
        "model": {
            "tse": {
                "backend": plan["selected_tse"],
                "package_version": plan["runtime"]["voxlock"],
                "precision": "int8",
                "enrollment": (
                    "explicit 3 s voice sample only (never auto-enrollment); user-voice "
                    "items use a held-out reference from a different recording in the "
                    "voice store, corpus items use the first 3 s of the same recording"
                ),
                "files": plan["tse_model_files"],
            },
            "asr": {
                "backend": plan["selected_asr"],
                "package_version": plan["runtime"]["sherpa_onnx"],
                "dir": plan["asr_model"]["dir"],
                "files": plan["asr_model"]["files"],
            },
        },
        "runtime": plan["runtime"],
        "artifacts": [],
        "samples": [],
        "status": "running",
    }

    # ---- stage 1: clean references + mixtures (kept even if a backend fails) --
    pool = []
    for entry in plan["sources"][0]["samples"]:
        if entry["relative_path"].startswith("eot-bench-audio/"):
            try:
                pool.append(dict(entry, duration_seconds=read_wav(entry["path"])["duration_seconds"]))
            except InputError:
                continue

    user_pool = []
    for entry in plan["sources"][1]["samples"]:
        try:
            user_pool.append(dict(entry,
                                  duration_seconds=read_wav(entry["path"])["duration_seconds"]))
        except InputError:
            continue

    prepared = []
    for item in plan["items"]:
        _info, _same_recording, evaluation = item_segments(item)
        reference = target_reference(item, user_pool)
        clean_path = os.path.join(out_root, "audio", "clean", f"{item['item_id']}.wav")
        clean_signal = write_wav_private(clean_path, evaluation)
        manifest["artifacts"].append(_artifact(clean_path, out_root, "clean", item["item_id"]))
        record = {
            "item_id": item["item_id"],
            "source_path": item["path"],
            "source_sha256": item["sha256"],
            "language": item["language"],
            "unit": item["unit"],
            "reference": item["reference"],
            "reference_source": item["reference_source"],
            "enrollment": {
                "mode": reference["mode"],
                "seconds": ENROLL_SECONDS,
                "source_path": reference["source_path"],
                "source_sha256": reference["source_sha256"],
                "source_record_id": reference["source_record_id"],
                "window_start_sample": reference["window_start_sample"],
                "sample_sha256": sha256_bytes(
                    np.asarray(reference["sample"], dtype="<f4").tobytes()),
            },
            "evaluation_seconds": round(len(evaluation) / float(SAMPLE_RATE), 6),
            "clean": {"path": os.path.relpath(clean_path, out_root),
                      "sha256": sha256_file(clean_path)},
            "mixtures": [],
        }
        for snr in args.snr_levels:
            inter = pick_interferer(pool, item["item_id"], snr,
                                    len(evaluation) / float(SAMPLE_RATE))
            inter_source = read_wav(inter["path"])["signal"]
            inter_signal = take_interferer_window(inter_source, len(evaluation))
            mixed = mix_at_snr(evaluation, inter_signal, snr)
            sample_id = f"{item['item_id']}__snr{snr:+.0f}"
            mix_path = os.path.join(out_root, "audio", "mix", f"{sample_id}.wav")
            mix_signal = write_wav_private(mix_path, mixed["mix"])
            manifest["artifacts"].append(_artifact(mix_path, out_root, "mix", sample_id))
            mixture = {
                "sample_id": sample_id,
                "snr_db": snr,
                "measured_snr_db": round(mixed["measured_snr_db"], 6),
                "interferer": {
                    "path": inter["path"],
                    "sha256": inter["sha256"],
                    "relative_path": inter["relative_path"],
                    "window_start_sample": loudest_window(inter_source, len(evaluation)),
                },
                "interferer_gain": round(mixed["interferer_gain"], 9),
                "peak_normalisation_gain": round(mixed["peak_normalisation_gain"], 9),
                "mix": {"path": os.path.relpath(mix_path, out_root),
                        "sha256": sha256_file(mix_path)},
            }
            record["mixtures"].append(mixture)
            prepared.append({
                "item": item,
                "sample": mixture,
                "target": mixed["target"],
                "interferer": mixed["interferer"],
                "mix_signal": mix_signal,
                "clean_signal": clean_signal,
                "enroll": reference["sample"],
                "enrollment_mode": reference["mode"],
            })
        manifest["samples"].append(record)
    manifest["artifacts"].append(_artifact(plan_path, out_root, "plan", "plan"))
    steps.append({"step": "synthesize", "items": len(manifest["samples"]),
                  "mixtures": len(prepared)})
    _write_manifest(out_root, manifest)

    # ---- stage 2: TSE -------------------------------------------------------
    tse = select_backend(probes, TSE_KINDS)
    asr = select_backend(probes, ASR_KINDS)
    if tse is None:
        manifest["status"] = "blocked"
        _write_manifest(out_root, manifest)
        missing = missing_tse + (missing_asr if asr is None else [])
        return _blocked(out_root, steps, missing, "tse backend unavailable",
                        sha256_file(plan_path))
    steps.append({"step": "tse-probe", "backend": tse["id"], "detail": tse["detail"]})
    for entry in prepared:
        try:
            separated = run_tse(tse, entry["mix_signal"], entry["enroll"], np)
        except BackendMissing as exc:
            manifest["status"] = "blocked"
            _write_manifest(out_root, manifest)
            return _blocked(out_root, steps, [{
                "component": tse["id"], "kind": "tse", "probe": tse["probe"],
                "error": str(exc),
            }], "tse failed to load", sha256_file(plan_path))
        sep_path = os.path.join(out_root, "audio", "separated",
                                f"{entry['sample']['sample_id']}.wav")
        sep_signal = write_wav_private(sep_path, separated)
        entry["sample"]["separated"] = {"path": os.path.relpath(sep_path, out_root),
                                        "sha256": sha256_file(sep_path)}
        entry["separated_signal"] = sep_signal
        manifest["artifacts"].append(_artifact(sep_path, out_root, "separated",
                                               entry["sample"]["sample_id"]))
    steps.append({"step": "tse", "backend": tse["id"], "samples": len(prepared)})

    # ---- stage 3: ASR -------------------------------------------------------
    if asr is None:
        manifest["status"] = "blocked"
        _write_manifest(out_root, manifest)
        return _blocked(out_root, steps, missing_asr, "offline ASR backend unavailable",
                        sha256_file(plan_path))
    steps.append({"step": "asr-probe", "backend": asr["id"], "detail": asr["detail"]})
    try:
        recognizer = sense_voice_recognizer()
    except Exception as exc:  # model load failure is a blocker, not a crash
        manifest["status"] = "blocked"
        _write_manifest(out_root, manifest)
        return _blocked(out_root, steps, [{
            "component": asr["id"], "kind": "asr_offline", "probe": asr["probe"],
            "error": f"{type(exc).__name__}: {exc}",
        }], "asr failed to load", sha256_file(plan_path))

    model_identity = {
        "tse": manifest["model"]["tse"]["backend"],
        "tse_version": manifest["model"]["tse"]["package_version"],
        "asr": manifest["model"]["asr"]["backend"],
        "asr_version": manifest["model"]["asr"]["package_version"],
    }
    samples_out = []
    for record in manifest["samples"]:
        prep = next(p for p in prepared if p["item"]["item_id"] == record["item_id"])
        hyp = run_asr(asr, prep["clean_signal"], np, recognizer)
        samples_out.append({
            "sample_id": f"{record['item_id']}__clean",
            "item_id": record["item_id"],
            "language": record["language"],
            "unit": record["unit"],
            "enrollment_mode": record["enrollment"]["mode"],
            "snr_db": None,
            "measured_snr_db": None,
            "arm_set": ["clean"],
            "seed": plan["seed"],
            "reference": record["reference"],
            "reference_source": record["reference_source"],
            "model": model_identity,
            "runtime": plan["runtime"],
            "audio": {"clean": record["clean"]},
            # The clean arm is the ASR baseline: the estimate *is* the reference
            # target, so separation metrics are undefined and deliberately absent.
            "arms": {"clean": {
                "stats": None,
                "metrics": None,
                "asr": _asr_record(asr["id"], record, hyp),
            }},
        })
    steps.append({"step": "asr-clean", "samples": len(samples_out)})

    for prep in prepared:
        record = next(r for r in manifest["samples"] if r["item_id"] == prep["item"]["item_id"])
        sample = prep["sample"]
        hyp_mix = run_asr(asr, prep["mix_signal"], np, recognizer)
        hyp_sep = run_asr(asr, prep["separated_signal"], np, recognizer)
        st_mix = stats_for(prep["mix_signal"], prep["target"], prep["interferer"])
        st_sep = stats_for(prep["separated_signal"], prep["target"], prep["interferer"])
        m_mix = metrics_from_stats(st_mix)
        m_sep = metrics_from_stats(st_sep)
        asr_mix = _asr_record(asr["id"], record, hyp_mix)
        asr_sep = _asr_record(asr["id"], record, hyp_sep)
        samples_out.append({
            "sample_id": sample["sample_id"],
            "item_id": record["item_id"],
            "language": record["language"],
            "unit": record["unit"],
            "enrollment_mode": prep["enrollment_mode"],
            "snr_db": sample["snr_db"],
            "measured_snr_db": sample["measured_snr_db"],
            "arm_set": ["control", "filtered"],
            "seed": plan["seed"],
            "reference": record["reference"],
            "reference_source": record["reference_source"],
            "model": model_identity,
            "runtime": plan["runtime"],
            "audio": {"clean": record["clean"], "mix": sample["mix"],
                      "separated": sample["separated"]},
            "interferer": sample["interferer"],
            "arms": {
                "control": {"stats": st_mix, "metrics": m_mix, "asr": asr_mix},
                "filtered": {"stats": st_sep, "metrics": m_sep, "asr": asr_sep},
            },
            "deltas": {
                "si_sdri_db": round(m_sep["si_sdr_db"] - m_mix["si_sdr_db"], 6),
                "snr_improvement_db": round(m_sep["snr_db"] - m_mix["snr_db"], 6),
                "wer_delta": _delta(asr_mix.get("wer"), asr_sep.get("wer")),
                "cer_delta": _delta(asr_mix.get("cer"), asr_sep.get("cer")),
            },
        })
    steps.append({"step": "asr", "samples": len(prepared)})

    report = {
        "schema": "voice-tse-round1/report@1",
        "status": "complete",
        "seed": plan["seed"],
        "pre_registered_snr_levels_db": list(SNR_LEVELS_DB),
        "snr_definition": plan["snr_definition"],
        "arms": {
            "clean": "target speech alone (ASR baseline, no separation)",
            "control": "mixture, unfiltered (no separation)",
            "filtered": "target-speaker extraction output",
        },
        "enrollment_policy": {
            "explicit_reference_only": True,
            "auto_enrollment_used": False,
            "methods": {
                "voice_store_reference": (
                    "user-voice items: a held-out >=3 s explicit reference selected "
                    "deterministically from a different recording of the same user in "
                    "the voice store, passed as the TSE voice sample"
                ),
                "same_recording": (
                    "corpus items: the first 3 s of the same recording (those speakers "
                    "are not in the user's voice store, so no held-out user reference "
                    "can exist); disjoint from the evaluation segment"
                ),
                "same_recording_fallback": (
                    "user-voice item with no other recording available: fell back to the "
                    "same-recording prefix, and the fallback is disclosed"
                ),
            },
        },
        "metric_definitions": {
            "si_sdr_db": "10log10(||a*s||^2 / ||x - a*s||^2), a = <x,s>/<s,s>",
            "snr_db": "10log10(||s||^2 / ||x - s||^2)",
            "target_retention_db": "20log10|<x,s>/<s,s>|",
            "interference_leakage_db": "20log10|<x,i>/<i,i>| (interferer energy in x)",
            "si_sdri_db": "si_sdr_db(filtered) - si_sdr_db(control)",
            "snr_improvement_db": "snr_db(filtered) - snr_db(control)",
            "wer": "word edits / reference words (whitespace tokens); null for char-unit items",
            "cer": "character edits / reference characters",
        },
        "plan_sha256": sha256_file(plan_path),
        "manifest_sha256": sha256_file(os.path.join(out_root, "manifest.json")),
        "aggregates": aggregate(samples_out),
        "samples": samples_out,
        "disclosures": _disclosures(manifest),
        "missing_dependencies": [],
        "completed_steps": steps,
        "remaining_steps": [],
    }
    manifest["status"] = "complete"
    _write_manifest(out_root, manifest)
    report["manifest_sha256"] = sha256_file(os.path.join(out_root, "manifest.json"))
    write_json_private(os.path.join(out_root, "report.json"), report)
    print(json.dumps({
        "status": "complete",
        "output_root": out_root,
        "samples": len(samples_out),
        "si_sdri_median_db": report["aggregates"]["deltas"]["si_sdri_db"]["median"],
        "wer_delta_median": report["aggregates"]["deltas"]["wer_delta"]["median"],
        "cer_delta_median": report["aggregates"]["deltas"]["cer_delta"]["median"],
    }, ensure_ascii=False))
    return 0


def _write_manifest(out_root, manifest):
    write_json_private(os.path.join(out_root, "manifest.json"), manifest)


def _asr_record(backend_id, record, hypothesis):
    scored = asr_score(record["reference"], hypothesis, record["unit"])
    scored["backend"] = backend_id
    scored["offline"] = True
    scored["hypothesis"] = hypothesis
    return scored


def _delta(control, filtered):
    if control is None or filtered is None:
        return None
    return round(filtered - control, 6)


def _disclosures(manifest):
    return [
        "Target identity comes from an explicit >=3 s voice sample only — the runner "
        "never calls the model's auto-enrollment path and never scores it as identity. "
        "Every sample records the reference mode, source path, source hash, window "
        "offset and the reference waveform hash.",
        "User-voice items are enrolled from a *different* held-out recording of the same "
        "user in the voice store (the deployable stored-reference condition). Corpus "
        "items are enrolled from the first 3 s of the same recording, disjoint from the "
        "evaluation segment, because those speakers are not in the user's voice store.",
        "English references are the committed LibriSpeech transcripts. Chinese "
        "references are the provider ASR transcripts stored next to the user "
        "recordings — pseudo-references, not human ground truth; their WER/CER is a "
        "relative diagnostic.",
        "All recognition runs through the local offline sherpa-onnx SenseVoice model. "
        "No audio is uploaded anywhere; the only network use is the one-time "
        "--provision step that fetches pinned wheels and weights.",
        "CAM++ / WeSpeaker models are speaker embeddings, not TSE; they are probed and "
        "classified in the plan but never produce separated audio.",
        f"Inputs: {len(manifest['samples'])} target items; every excluded item is "
        "listed in the manifest.",
        "VoxLock passes audio through for inputs shorter than 3 s; Round 1 feeds an "
        "explicit 3 s enrollment and 5-8 s mixtures, so that documented short-input "
        "passthrough never applies.",
    ]


def aggregate(samples):
    """Per-arm aggregates; every value is a function of the per-sample records."""
    metric_keys = ("si_sdr_db", "snr_db", "target_retention_db", "interference_leakage_db")
    out = {"by_arm": {}, "by_snr": {}, "deltas": {}}

    def collect(arm, pred):
        values = {k: [] for k in metric_keys}
        wer, cer = [], []
        for sample in samples:
            if arm not in sample["arms"] or not pred(sample):
                continue
            metrics = sample["arms"][arm].get("metrics") or {}
            for key in metric_keys:
                if metrics.get(key) is not None:
                    values[key].append(metrics[key])
            asr = sample["arms"][arm]["asr"]
            if asr.get("wer") is not None:
                wer.append(asr["wer"])
            if asr.get("cer") is not None:
                cer.append(asr["cer"])
        result = {key: _summary(vals) for key, vals in values.items()}
        result["wer"] = _summary(wer)
        result["cer"] = _summary(cer)
        return result

    for arm in ("clean", "control", "filtered"):
        out["by_arm"][arm] = collect(arm, lambda s: True)
    for snr in SNR_LEVELS_DB:
        out["by_snr"][f"{snr:+.0f}"] = {
            arm: collect(arm, lambda s, snr=snr: s.get("snr_db") == snr)
            for arm in ("control", "filtered")
        }
    for key in ("si_sdri_db", "snr_improvement_db", "wer_delta", "cer_delta"):
        out["deltas"][key] = _summary([
            sample["deltas"][key] for sample in samples
            if sample.get("deltas", {}).get(key) is not None
        ])
    out["by_enrollment_mode"] = {}
    modes = sorted({s["enrollment_mode"] for s in samples if s.get("enrollment_mode")})
    for mode in modes:
        subset = [s for s in samples if s.get("enrollment_mode") == mode]
        entry = {
            "control": collect("control", lambda s, mode=mode: s.get("enrollment_mode") == mode),
            "filtered": collect("filtered", lambda s, mode=mode: s.get("enrollment_mode") == mode),
        }
        entry["deltas"] = {
            key: _summary([s["deltas"][key] for s in subset
                           if s.get("deltas", {}).get(key) is not None])
            for key in ("si_sdri_db", "snr_improvement_db", "wer_delta", "cer_delta")
        }
        out["by_enrollment_mode"][mode] = entry
    return out


def _summary(values):
    n = len(values)
    if n == 0:
        return {"n": 0, "mean": None, "median": None}
    ordered = sorted(values)
    return {
        "n": n,
        "mean": round(sum(ordered) / float(n), 6),
        "median": round(_median(ordered), 6),
    }


def _median(ordered):
    n = len(ordered)
    if n % 2 == 1:
        return ordered[n // 2]
    return (ordered[n // 2 - 1] + ordered[n // 2]) / 2.0


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #

def parse_args(argv):
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--out", default=None,
                        help="private output root (default: $HOME/.local/share/claudecodeui/voice-tse-round1)")
    parser.add_argument("--dry-run", action="store_true",
                        help="write the plan only: no audio, no model load, no network")
    parser.add_argument("--provision", action="store_true",
                        help="install pinned private dependencies and mirror weights, then exit")
    parser.add_argument("--block-backend", default="none",
                        choices=("none", "tse", "asr", "both"),
                        help="fault injection for the blocked-report path (tests)")
    parser.add_argument("--no-provision", action="store_true",
                        help="never install dependencies; report a blocked run instead")
    parser.add_argument("--seed", type=int, default=SEED)
    parser.add_argument("--quota", default="en=3,zh=2",
                        help="items taken per source language, e.g. en=3,zh=2")
    parser.add_argument("--snr-levels", default=None,
                        help="override the active SNR list (testing only)")
    args = parser.parse_args(argv)
    args.quota = parse_quota(args.quota)
    return args


def parse_quota(text):
    quota = {}
    for part in (text or "").split(","):
        part = part.strip()
        if not part:
            continue
        key, _, value = part.partition("=")
        key = key.strip()
        if key not in ("en", "zh"):
            raise SystemExit(f"unknown language in --quota: {key}")
        quota[key] = int(value)
    return quota if quota else dict(DEFAULT_QUOTA)


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    args = parse_args(argv)
    if args.snr_levels:
        args.snr_levels = tuple(float(x) for x in args.snr_levels.split(",") if x.strip())
    else:
        args.snr_levels = tuple(SNR_LEVELS_DB)
    out_root = os.path.abspath(os.path.expanduser(
        args.out or os.path.join(os.path.expanduser("~"), DEFAULT_OUT_REL)))

    if args.provision:
        code, detail = provision()
        print(json.dumps(detail, ensure_ascii=False, indent=2))
        return code

    steps = []
    if _module_version("numpy") is None and os.path.isdir(pydeps_dir()):
        maybe_reexec_with_pydeps(argv, steps)

    if args.dry_run:
        plan = build_plan(out_root, args)
        ensure_dir(out_root)
        # A dry-run plan has its own filename so it can never clobber the plan of
        # a completed run (whose hash the report pins).
        dry_plan_path = os.path.join(out_root, "plan.dry-run.json")
        write_json_private(dry_plan_path, plan)
        print(json.dumps({
            "mode": "dry-run",
            "plan": dry_plan_path,
            "sources": [{"root": s["root"],
                         "readable_audio_files": s["readable_audio_files"],
                         "pool_digest_sha256": s["pool_digest_sha256"]}
                        for s in plan["sources"]],
            "items": [i["item_id"] for i in plan["items"]],
            "snr_levels_db": plan["pre_registered_snr_levels_db"],
            "seed": plan["seed"],
            "probe_order": plan["probe_order"],
            "selected_tse": plan["selected_tse"],
            "selected_asr": plan["selected_asr"],
            "missing_tse": [m["component"] for m in plan["missing_tse"]],
            "missing_asr": [m["component"] for m in plan["missing_asr"]],
            "network": plan["network"],
        }, ensure_ascii=False, indent=2))
        return 0

    model_modules = ("onnxruntime", "voxlock", "sherpa_onnx")
    missing = [name for name in ("numpy",) + model_modules if _module_version(name) is None]
    if missing and os.path.isdir(pydeps_dir()):
        # the private dependency dir exists: re-exec once with it on PYTHONPATH
        maybe_reexec_with_pydeps(argv, steps)
    elif missing and not args.no_provision and args.block_backend == "none":
        code, detail = provision()
        steps.append({"step": "provision", "returncode": code, "detail": detail})
        if code == 0:
            maybe_reexec_with_pydeps(argv, steps)

    if _module_version("numpy") is None:
        ensure_dir(out_root)
        return _blocked(out_root, steps, [{
            "component": "numpy", "kind": "runtime", "probe": "python-import:numpy",
            "error": "numpy unavailable (run --provision)",
        }], "numpy unavailable")
    return execute(out_root, args, steps)


if __name__ == "__main__":
    sys.exit(main())
