#!/usr/bin/env python3
"""Target-speaker-extraction (TSE) model comparison on the frozen Round-1 corpus.

Single unattended entry point with three stages:

    run_compare.py --prepare   # network phase: verify corpus, sources, weights,
                               # licence evidence, dependency lock, preregister
                               # the conditional MeanFlow admission
    run_compare.py --run       # offline CPU inference of the required backends
    run_compare.py --check     # equivalent to check_compare.py with all gates

``--prepare --run --check`` runs all three in order.  ``--prepare`` may be run on
its own first.  Everything the experiment creates lives under the private root
given by ``--out`` (default ``~/.local/share/claudecodeui/voice-tse-model-compare``),
never inside the git repository.

Design guarantees
-----------------
* The frozen manifest and every old WAV are hash-verified before use; the run
  never re-samples, re-mixes or substitutes an input.
* The five explicit references are re-derived from their pinned source windows
  and their float32 PCM hashes are checked against the manifest.
* WeSep and USEF are mandatory; MeanFlow is admitted only if licence +
  compatibility + resource gates pass *before* any quality scoring.  A licence
  blocker fails the gate first and is recorded as ``not-evaluated`` with the
  precise reason — never silently swapped for another model.
* Inference is CPU-only, serial, one model at a time, ``<= 4`` threads, with a
  socket guard proving the run phase performs no network I/O.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import pwd
import shutil
import subprocess
import sys
import time

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

# Thread caps must be set before NumPy/torch are imported.
for _k in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS",
           "NUMEXPR_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
    os.environ[_k] = str(4)

sys.path.insert(0, SCRIPT_DIR)

#: Provisioning artifacts (pydeps / src / weights) always live under the
#: account's *real* home, resolved from passwd — never from a possibly-isolated
#: ``$HOME`` the driver may set.  Run artifacts honour ``--out``.
try:
    REAL_HOME = pwd.getpwuid(os.getuid()).pw_dir
except KeyError:  # pragma: no cover
    REAL_HOME = os.path.expanduser("~")
PROVISION_ROOT = os.path.join(
    REAL_HOME, ".local", "share", "claudecodeui", "voice-tse-model-compare")
DEFAULT_OUT = PROVISION_ROOT
ROUND1_ROOT = os.path.join(
    REAL_HOME, ".local", "share", "claudecodeui", "voice-tse-round1")

#: Numeric budgets recorded *before* scoring and enforced afterwards.
BUDGET = {
    "max_wall_seconds": 3600,
    "max_disk_bytes": 8 * 1024 * 1024 * 1024,
    "max_rss_bytes": 8 * 1024 * 1024 * 1024,
    "max_threads": 4,
}


def _private_root_for(out: str) -> str:
    return os.path.abspath(os.path.expanduser(out))


def pydeps_dir(out: str) -> str:
    return os.path.join(PROVISION_ROOT, "pydeps")


def _maybe_reexec(out: str) -> None:
    """Re-exec once with the private dependency dir on ``PYTHONPATH``.

    The acceptance commands use ``python3 -I`` which ignores ``PYTHONPATH`` and
    the user site-packages (no torch/SciPy/soundfile/sherpa there).  Re-exec
    drops ``-I`` so the pinned private wheels become importable.  ``-I`` also
    implies ``-P``; we pass the absolute script path so ``sys.path[0]`` is the
    experiment dir.
    """
    if os.environ.get("VTMC_DEPS_READY") == "1":
        return
    deps = pydeps_dir(out)
    if not os.path.isdir(deps):
        return
    env = dict(os.environ)
    env["PYTHONPATH"] = deps + (
        os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    env["VTMC_DEPS_READY"] = "1"
    os.execve(sys.executable,
              [sys.executable, os.path.abspath(__file__)] + sys.argv[1:],
              env)


import backends as B  # noqa: E402  (after sys.path + thread env)


# --------------------------------------------------------------------------- #
# small helpers
# --------------------------------------------------------------------------- #

def now_utc() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def load_candidates() -> dict:
    return B.read_json(os.path.join(SCRIPT_DIR, "candidates.json"))


def candidate_map(candidates: dict) -> dict:
    return {c["id"]: c for c in candidates["candidates"]}


def run_dir(out: str, run_id: str) -> str:
    return os.path.join(_private_root_for(out), run_id)


def _module_version(name: str):
    try:
        mod = __import__(name)
    except Exception:
        return None
    return getattr(mod, "__version__", "unknown")


def dependency_lock() -> dict:
    versions = {}
    for name in ("torch", "torchaudio", "numpy", "scipy", "soundfile", "librosa",
                 "silero_vad", "sherpa_onnx", "hyperpyyaml", "kaldiio",
                 "python_speech_features", "yaml"):
        versions[name] = _module_version(name)
    return {
        "schema": "voice-tse-model-compare/deps@1",
        "python": sys.version.split()[0],
        "executable": sys.executable,
        "platform": platform.platform(),
        "modules": versions,
        "thread_env": {k: os.environ.get(k) for k in
                       ("OMP_NUM_THREADS", "MKL_NUM_THREADS",
                        "OPENBLAS_NUM_THREADS")},
        "source_pins": {
            "wesep": "4c899c49c300a83f9cfd0d06a4acde7894abae0c",
            "wespeaker": "820acb41d3ea1ffe2c465375189d7578f4553996",
            "usef": "bdaeb3609735b3a9dbedd1b0625343826f2cb5fe",
            "meanflow": "3955bed963d7c08bf7b9fbd6d99fea821e990c14",
        },
    }


# --------------------------------------------------------------------------- #
# source / weight provisioning (network phase; only --prepare)
# --------------------------------------------------------------------------- #

def src_dir(out: str) -> str:
    return os.path.join(PROVISION_ROOT, "src")


def weights_dir(out: str) -> str:
    return os.path.join(PROVISION_ROOT, "weights")


def _chmod_tree(root: str, dir_mode: int = 0o700, file_mode: int = 0o600) -> None:
    """Make a private tree owner-only (dirs 0700, files 0600)."""
    if not os.path.isdir(root):
        return
    os.chmod(root, dir_mode)
    for dp, dirs, files in os.walk(root):
        for d in dirs:
            try:
                os.chmod(os.path.join(dp, d), dir_mode)
            except OSError:
                pass
        for f in files:
            try:
                os.chmod(os.path.join(dp, f), file_mode)
            except OSError:
                pass


def _git_head(path: str):
    if not os.path.isdir(os.path.join(path, ".git")):
        return None
    try:
        return subprocess.run(["git", "-C", path, "rev-parse", "HEAD"],
                              capture_output=True, text=True,
                              check=True).stdout.strip()
    except Exception:
        return None


def _ensure_repo(out: str, name: str, url: str, revision: str,
                 tag: str | None = None) -> dict:
    """Ensure a pinned source checkout exists and report its identity."""
    path = os.path.join(src_dir(out), name)
    steps = []
    if not os.path.isdir(os.path.join(path, ".git")):
        B.ensure_dir(src_dir(out))
        proc = subprocess.run(["git", "clone", "--filter=blob:none", url, path],
                              capture_output=True, text=True)
        steps.append({"step": "clone", "repo": name, "returncode": proc.returncode,
                      "stderr_tail": proc.stderr[-500:]})
        if proc.returncode != 0:
            raise B.ContractError(f"clone failed for {name}: {proc.stderr[-300:]}")
    head = _git_head(path)
    if head != revision:
        # fetch the exact revision and check it out (detached or branch)
        subprocess.run(["git", "-C", path, "fetch", "-q", "origin", revision],
                       capture_output=True, text=True)
        proc = subprocess.run(["git", "-C", path, "checkout", "-q", revision],
                              capture_output=True, text=True)
        steps.append({"step": "checkout", "repo": name, "revision": revision,
                      "returncode": proc.returncode,
                      "stderr_tail": proc.stderr[-500:]})
        if proc.returncode != 0:
            raise B.ContractError(f"checkout {revision} failed for {name}")
        head = _git_head(path)
    if head != revision:
        raise B.ContractError(f"{name} head {head} != pinned {revision}")
    return {"repo": name, "path": path, "url": url, "revision": head,
            "tag": tag, "steps": steps}


def _verify_weights(out: str, cand: dict) -> list:
    """Verify (and if necessary download) each weight file for a candidate."""
    wdir = os.path.join(weights_dir(out), cand["id"])
    B.ensure_dir(wdir)
    verified = []
    for w in cand["weights"]:
        name = os.path.basename(w["url"].split("?")[0]).replace("%21", "!")
        path = os.path.join(wdir, name)
        if not os.path.isfile(path) or B.sha256_file(path) != w.get("sha256"):
            if "sha256" not in w:  # conditional model without a pinned hash
                verified.append({"url": w["url"], "role": w.get("role"),
                                 "present": os.path.isfile(path),
                                 "note": "conditional candidate: not fetched (licence gate)"})
                continue
            proc = subprocess.run(["curl", "-sSL", "-o", path, w["url"]],
                                  capture_output=True, text=True)
            if proc.returncode != 0 or not os.path.isfile(path):
                raise B.ContractError(f"download failed: {w['url']}")
        got = B.sha256_file(path)
        if got != w["sha256"]:
            raise B.ContractError(
                f"weight hash mismatch {name}: {got} != {w['sha256']}")
        verified.append({"url": w["url"], "role": w.get("role"), "path": path,
                         "sha256": got, "bytes": os.path.getsize(path)})
    return verified


def _extract_wesep(out: str, cand: dict) -> dict:
    """Extract the WeSep tarball and verify the member hashes."""
    wdir = os.path.join(weights_dir(out), "wesep")
    tar = os.path.join(wdir, "bsrnn_ecapa_vox1.tar.gz")
    dest = os.path.join(wdir, "extracted")
    members = cand["weights"][0].get("archive_members", {})
    need = os.path.join(dest, "avg_model.pt")
    if not os.path.isfile(need):
        B.ensure_dir(dest)
        proc = subprocess.run(["tar", "-xzf", tar, "-C", dest],
                              capture_output=True, text=True)
        if proc.returncode != 0:
            raise B.ContractError(f"tar extract failed: {proc.stderr[-300:]}")
    out_members = {}
    for name, meta in members.items():
        path = os.path.join(dest, name)
        if not os.path.isfile(path):
            raise B.ContractError(f"missing extracted member: {name}")
        got = B.sha256_file(path)
        if got != meta["sha256"]:
            raise B.ContractError(f"member hash mismatch {name}: {got}")
        out_members[name] = {"path": path, "sha256": got,
                             "bytes": os.path.getsize(path)}
    return {"dir": dest, "members": out_members}


# --------------------------------------------------------------------------- #
# MeanFlow conditional admission (BEFORE any quality scoring)
# --------------------------------------------------------------------------- #

def meanflow_admission(out: str, cand: dict) -> dict:
    """Pre-registered, fail-closed admission for the conditional candidate.

    Order is fixed: licence -> compatibility -> resource.  A licence blocker
    fails first and is recorded as ``not-evaluated`` with the precise reason.
    No quality metric is ever read here.
    """
    lic = cand["license"]
    weights_license = lic.get("weights")
    licence_ok = weights_license not in (None, "", "unverified", "unknown")
    record = {
        "candidate": "meanflow",
        "preregistered_order": ["license", "compatibility", "resource"],
        "license": {
            "code": lic.get("code"),
            "weights": weights_license,
            "ok": bool(licence_ok),
            "evidence": lic.get("evidence", []),
        },
        "compatibility": {"evaluated": False,
                          "reason": "license gate failed first (fail-closed)"},
        "resource": {"evaluated": False,
                     "reason": "license gate failed first (fail-closed)"},
        "admitted": False,
        "status": "not-evaluated",
    }
    if not licence_ok:
        record["blocker"] = (
            "weight licence unverifiable: the repository LICENSE is MIT for the "
            "*code* only; the checkpoints are distributed via Google Drive with "
            "no separate weight licence / model card. Public download is not a "
            "licence grant, so the weight terms cannot be established.")
        record["precise_reason"] = "weight-license-unverifiable"
        return record
    # If a future revision *does* ship a weight licence, the smoke path runs.
    record["compatibility"] = {"evaluated": True,
                               "reason": "would run CPU smoke on fixed input"}
    record["resource"] = {"evaluated": True, "budget": BUDGET}
    record["admitted"] = True
    record["status"] = "admitted"
    return record


# --------------------------------------------------------------------------- #
# --prepare
# --------------------------------------------------------------------------- #

def _readonly_snapshot() -> dict:
    """Hash the frozen Round-1 experiment + private run to prove it stays read-only."""
    snap = {"round1_root": ROUND1_ROOT, "files": {}}
    code_dir = os.path.join(SCRIPT_DIR, "..", "voice-tse-round1")
    for rel in ("run_round1.py", "check_round1.py",
                os.path.join("tests", "test_round1.py")):
        path = os.path.abspath(os.path.join(code_dir, rel))
        if os.path.isfile(path):
            snap["files"][path] = B.sha256_file(path)
    if os.path.isdir(ROUND1_ROOT):
        for dirpath, _dirs, files in os.walk(ROUND1_ROOT):
            for name in sorted(files):
                path = os.path.join(dirpath, name)
                snap["files"][path] = B.sha256_file(path)
    return snap


def prepare(out: str, run_id: str) -> int:
    rdir = run_dir(out, run_id)
    B.ensure_dir(rdir)
    candidates = load_candidates()
    cmap = candidate_map(candidates)
    manifest_path = os.path.join(ROUND1_ROOT, "manifest.json")

    steps = []
    # 1. frozen manifest + contract (re-derive, fail closed on any drift)
    if not os.path.isfile(manifest_path):
        raise B.ContractError(f"frozen manifest missing: {manifest_path}")
    manifest_sha = B.sha256_file(manifest_path)
    if manifest_sha != B.FROZEN_MANIFEST_SHA256:
        raise B.ContractError(
            f"manifest hash {manifest_sha} != frozen {B.FROZEN_MANIFEST_SHA256}")
    manifest = B.read_json(manifest_path)
    contract = B.build_contract(manifest, ROUND1_ROOT)
    steps.append({"step": "verify-manifest", "sha256": manifest_sha,
                  "items": len(contract["items"]),
                  "mixtures": contract["total_mixtures"],
                  "groups": contract["groups"]})

    # 2. references: copy the five windows into the private run (0700/0600)
    ref_dir = os.path.join(rdir, "references")
    B.ensure_dir(ref_dir)
    for ref in contract["references"]:
        info = B.read_wav_pcm16(ref["source_path"])
        start = ref["window_start_sample"]
        window = info["pcm"][start:start + B.ENROLL_SAMPLES]
        pcm_hash = B.float32_pcm_hash(window)
        if pcm_hash != ref["sample_sha256"]:
            raise B.ContractError(f"reference drift: {ref['item_id']}")
        wav_path = os.path.join(ref_dir, f"{ref['item_id']}.wav")
        B.write_wav_private(wav_path, window.astype("float64") / 32768.0)
        ref["copy_path"] = os.path.relpath(wav_path, rdir)
        ref["copy_sha256"] = B.sha256_file(wav_path)
    steps.append({"step": "references", "count": len(contract["references"])})

    # 3. sources (pinned commits)
    sources = {
        "wesep": _ensure_repo(out, "wesep", cmap["wesep"]["source"]["repo"],
                              cmap["wesep"]["source"]["revision"],
                              cmap["wesep"]["source"].get("branch")),
        "wespeaker": _ensure_repo(
            out, "wespeaker",
            cmap["wesep"]["auxiliary_sources"][0]["repo"],
            cmap["wesep"]["auxiliary_sources"][0]["revision"],
            cmap["wesep"]["auxiliary_sources"][0].get("tag")),
        "usef": _ensure_repo(out, "usef", cmap["usef"]["source"]["repo"],
                             cmap["usef"]["source"]["revision"]),
    }
    steps.append({"step": "sources", "revisions": {
        k: v["revision"] for k, v in sources.items()}})

    # 4. weights (required only; conditional is licence-gated first)
    weights = {
        "wesep": _verify_weights(out, cmap["wesep"]),
        "usef": _verify_weights(out, cmap["usef"]),
    }
    wesep_extract = _extract_wesep(out, cmap["wesep"])
    steps.append({"step": "weights", "verified": {
        k: [w.get("sha256") for w in v] for k, v in weights.items()}})

    # 5. candidate evidence (sources + licences + weight hashes)
    evidence = {
        "schema": "voice-tse-model-compare/evidence@1",
        "verification_utc": now_utc(),
        "sources": {k: {"repo": v["url"], "revision": v["revision"]}
                    for k, v in sources.items()},
        "weights": weights,
        "wesep_extracted": wesep_extract["members"],
        "licenses": {cid: cmap[cid]["license"] for cid in cmap},
        "paper_claims": {cid: cmap[cid].get("paper_claim") for cid in cmap},
    }
    B.write_json_private(os.path.join(rdir, "candidates_evidence.json"), evidence)

    # 6. dependency lock
    deps = dependency_lock()
    B.write_json_private(os.path.join(rdir, "deps.lock.json"), deps)

    # 7. MeanFlow admission (pre-scoring)
    admission = meanflow_admission(out, cmap["meanflow"])
    B.write_json_private(os.path.join(rdir, "preregistration.json"), {
        "schema": "voice-tse-model-compare/preregistration@1",
        "run_id": run_id,
        "created_utc": now_utc(),
        "budget": BUDGET,
        "smoke_input": "the first frozen mixture (librispeech-001__snr-5), 8 kHz "
                       "downsampled, fixed; never a quality metric",
        "meanflow_admission": admission,
    })

    # 8. readonly snapshot of the frozen Round-1 experiment
    snap = _readonly_snapshot()
    B.write_json_private(os.path.join(rdir, "readonly_snapshot.json"), snap)

    # 9. write contract (idempotent reuse / refuse overwrite)
    contract["contract_sha256"] = B.contract_sha256(contract)
    contract_path = os.path.join(rdir, "contract.json")
    if os.path.isfile(contract_path):
        existing = B.read_json(contract_path)
        if existing.get("contract_sha256") != contract["contract_sha256"]:
            raise B.ContractError(
                "existing contract differs from re-derived contract; refusing to "
                "overwrite a frozen run")
        steps.append({"step": "contract", "reused": True})
    else:
        B.write_json_private(contract_path, contract)
        steps.append({"step": "contract", "reused": False})

    B.write_json_private(os.path.join(rdir, "prepare_receipt.json"), {
        "run_id": run_id, "completed_utc": now_utc(), "steps": steps,
        "contract_sha256": contract["contract_sha256"],
        "manifest_sha256": manifest_sha,
    })
    # Enforce owner-only permissions across the private experiment tree.
    os.chmod(PROVISION_ROOT, 0o700)
    if _private_root_for(out) != PROVISION_ROOT:
        os.chmod(_private_root_for(out), 0o700)
    _chmod_tree(rdir)
    _chmod_tree(weights_dir(out))
    _chmod_tree(src_dir(out))
    print(json.dumps({"ok": True, "run_dir": rdir, "steps": steps,
                      "meanflow": admission["status"],
                      "meanflow_blocker": admission.get("precise_reason")},
                     indent=2))
    return 0


# --------------------------------------------------------------------------- #
# --run
# --------------------------------------------------------------------------- #

class NetworkBlocked(RuntimeError):
    pass


def _install_network_guard() -> dict:
    """Fail-closed socket guard + self-test proving the run phase is offline."""
    import socket
    real_connect = socket.socket.connect
    real_create = socket.create_connection

    def _blocked(*_a, **_k):
        raise NetworkBlocked("network access is disabled during the offline run")

    socket.socket.connect = _blocked
    socket.create_connection = _blocked
    blocked_ok = False
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(0.2)
        try:
            s.connect(("127.0.0.1", 9))
        except NetworkBlocked:
            blocked_ok = True
        finally:
            s.close()
    except Exception:
        blocked_ok = False
    # keep the guard installed for the rest of the process
    del real_connect, real_create
    return {"installed": True, "self_test_blocked": blocked_ok,
            "mechanism": "socket.socket.connect / socket.create_connection raise"}


def _load_wesep(out: str, cand: dict):
    import torch
    src = src_dir(out)
    for p in (os.path.join(src, "wesep"), os.path.join(src, "wespeaker")):
        if p not in sys.path:
            sys.path.insert(0, p)
    from wesep.cli.extractor import Extractor
    torch.set_num_threads(B.MAX_THREADS)
    model_dir = os.path.join(weights_dir(out), "wesep", "extracted")
    ext = Extractor(model_dir)
    ext.set_device("cpu")
    ext.set_output_norm(False)      # raw scoring: disable peak-normalise-to-0.9
    ext.set_wavform_norm(True)
    return ext


def _run_wesep(ext, mix, ref):
    import torch
    pm = torch.from_numpy(mix.astype("float32")).unsqueeze(0)
    pe = torch.from_numpy(ref.astype("float32")).unsqueeze(0)
    with torch.no_grad():
        out = ext.extract_speech_from_pcm(pm, B.SAMPLE_RATE, pe, B.SAMPLE_RATE)
    if out is None:
        raise B.ContractError("WeSep returned no output (joint_training disabled?)")
    return out[0].cpu().numpy().astype("float64"), {
        "normalization": {"output_norm": False, "wavform_norm": True},
        "delay_samples": 0,
        "native_rate": B.SAMPLE_RATE,
    }


def _load_usef(out: str, cand: dict):
    import torch
    from collections import OrderedDict
    from hyperpyyaml import load_hyperpyyaml
    src = src_dir(out)
    usef_root = os.path.join(src, "usef")
    if usef_root not in sys.path:
        sys.path.insert(0, usef_root)
    torch.set_num_threads(B.MAX_THREADS)
    wdir = os.path.join(weights_dir(out), "usef")
    with open(os.path.join(wdir, "config.yaml")) as fh:
        config = load_hyperpyyaml(fh, {})
    model = config["modules"]["masknet"]
    ckpt = torch.load(os.path.join(wdir, "temp_best.pth.tar"),
                      map_location="cpu", weights_only=False)
    sd = OrderedDict()
    for k, v in ckpt["model_state_dict"].items():
        sd[k.replace("module.", "").replace("convolution_", "convolution_module.")] = v
    model.load_state_dict(sd)
    model.eval()
    return model


def _run_usef(model, mix16, ref16):
    import torch
    mix8 = B.downsample_16k_to_8k(mix16).astype("float32")
    ref8 = B.downsample_16k_to_8k(ref16).astype("float32")
    with torch.no_grad():
        out = model(torch.from_numpy(mix8).unsqueeze(0),
                    torch.from_numpy(ref8).unsqueeze(0))
    return out.squeeze(0).cpu().numpy().astype("float64"), {
        "normalization": {"output_norm": False, "model_scale": "raw"},
        "delay_samples": 0,
        "native_rate": B.USEF_SAMPLE_RATE,
        "downsample": "anti-aliased 16k->8k polyphase",
    }


def _asr_recognizer():
    import sherpa_onnx
    model_dir = "/home/yale/work/sv-probe/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
    if not os.path.isfile(os.path.join(model_dir, "model.int8.onnx")):
        alt = os.path.join(os.path.expanduser("~/.local/share/claudecodeui"),
                           "voice-tse-round1", "models", "sensevoice")
        model_dir = alt
    if not os.path.isfile(os.path.join(model_dir, "model.int8.onnx")):
        raise B.ContractError("offline SenseVoice model not found")
    return sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=os.path.join(model_dir, "model.int8.onnx"),
        tokens=os.path.join(model_dir, "tokens.txt"),
        use_itn=True, num_threads=B.MAX_THREADS)


def _asr_text(rec, signal16):
    import numpy as np
    stream = rec.create_stream()
    stream.accept_waveform(B.SAMPLE_RATE, np.asarray(signal16, dtype=np.float32))
    rec.decode_stream(stream)
    return stream.result.text


def _text_agreement(ref_text: str, hyp_text: str, unit: str) -> dict:
    """Non-GT text-agreement proxy between two same-crop ASR transcripts."""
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
    # Levenshtein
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
            "label": "non-ground-truth same-crop clean-ASR text-agreement proxy"}


def _blocked_report(rdir, run_id, backend, reason, detail):
    path = os.path.join(rdir, f"{backend}_blocked.json")
    B.write_json_private(path, {
        "schema": "voice-tse-model-compare/blocked@1",
        "run_id": run_id, "backend": backend, "status": "blocked",
        "reason": reason, "detail": detail, "created_utc": now_utc(),
    })
    return path


def _samples_for_backend(contract):
    for item in contract["items"]:
        for mixture in item["mixtures"]:
            yield item, mixture


def _reconstruct(item, mixture):
    clean = B.read_wav_pcm16(os.path.join(ROUND1_ROOT, item["clean_path"]))["pcm"]
    mix = B.read_wav_pcm16(os.path.join(ROUND1_ROOT, mixture["mix_path"]))["pcm"]
    inter = B.read_wav_pcm16(mixture["interferer_path"])["pcm"]
    meta = {
        "peak_normalisation_gain": mixture["peak_normalisation_gain"],
        "interferer_gain": mixture["interferer_gain"],
        "interferer": {"window_start_sample":
                       mixture["interferer_window_start_sample"]},
    }
    return B.reconstruct_components(clean, mix, inter, meta)


def _truncate(arrays):
    n = min(a.size for a in arrays)
    return [a[:n] for a in arrays], n


def _score_native(native_rate, output, comps):
    if native_rate == B.SAMPLE_RATE:
        target, inter, mix = comps["target"], comps["interferer"], comps["mix"]
    else:  # 8 kHz native
        target = B.downsample_16k_to_8k(comps["target"])
        inter = B.downsample_16k_to_8k(comps["interferer"])
        mix = B.downsample_16k_to_8k(comps["mix"])
    (output, target, inter, mix), n = _truncate([output, target, inter, mix])
    metrics = B.score_arm(output, target, inter, mix)
    metrics["aligned_length"] = n
    metrics["scoring_rate"] = native_rate
    return metrics


def run(out: str, run_id: str) -> int:
    rdir = run_dir(out, run_id)
    contract_path = os.path.join(rdir, "contract.json")
    if not os.path.isfile(contract_path):
        raise B.ContractError("run --prepare first (contract.json missing)")
    contract = B.read_json(contract_path)
    if contract.get("contract_sha256") != B.contract_sha256(
            {k: v for k, v in contract.items() if k != "contract_sha256"}):
        raise B.ContractError("contract.json has been tampered with")
    prereg = B.read_json(os.path.join(rdir, "preregistration.json"))
    admission = prereg["meanflow_admission"]
    candidates = load_candidates()
    cmap = candidate_map(candidates)

    started = time.time()
    net = _install_network_guard()
    if not net["self_test_blocked"]:
        raise B.ContractError("network guard self-test failed; refusing to run")

    import resource
    run_manifest = {
        "schema": "voice-tse-model-compare/run@1",
        "run_id": run_id,
        "started_utc": now_utc(),
        "contract_sha256": contract["contract_sha256"],
        "budget": BUDGET,
        "threads": B.MAX_THREADS,
        "network_guard": net,
        "cpu": platform.processor(),
        "platform": platform.platform(),
        "backends": [],
        "admission": admission,
    }

    def _enforce_budget(stage):
        wall = time.time() - started
        usage = resource.getrusage(resource.RUSAGE_SELF)
        rss = int(getattr(usage, "ru_maxrss", 0)) * 1024
        disk = 0
        for dp, _d, fs in os.walk(rdir):
            for f in fs:
                try:
                    disk += os.path.getsize(os.path.join(dp, f))
                except OSError:
                    pass
        over = []
        if wall > BUDGET["max_wall_seconds"]:
            over.append(f"wall {wall:.0f}s")
        if rss > BUDGET["max_rss_bytes"]:
            over.append(f"rss {rss}")
        if disk > BUDGET["max_disk_bytes"]:
            over.append(f"disk {disk}")
        if over:
            _blocked_report(rdir, run_id, stage, "resource-budget-exceeded", over)
            raise B.ContractError(f"resource budget exceeded at {stage}: {over}")

    # ---- ASR reference proxy (clean same-crop) ------------------------------
    rec = _asr_recognizer()

    def _transcribe_clean(item, mixture):
        comps = _reconstruct(item, mixture)
        clean16 = B.read_wav_float16k(os.path.join(ROUND1_ROOT, item["clean_path"]))
        return clean16, _asr_text(rec, clean16)

    # ---- required backends, serial, one at a time --------------------------
    loaders = {"wesep": _load_wesep, "usef": _load_usef}
    runners = {"wesep": _run_wesep, "usef": _run_usef}

    for backend in B.REQUIRED_BACKENDS:
        bdir = os.path.join(rdir, backend)
        sig_dir = os.path.join(bdir, "signals")
        out_dir = os.path.join(bdir, "outputs")
        smp_dir = os.path.join(bdir, "samples")
        for d in (bdir, sig_dir, out_dir, smp_dir):
            B.ensure_dir(d)
        t_start = time.time()
        t0 = time.time()
        model = loaders[backend](out, cmap[backend])
        load_seconds = round(time.time() - t0, 3)
        identity = {
            "backend": backend,
            "weights_sha256": [w["sha256"] for w in cmap[backend]["weights"]],
            "source_revision": cmap[backend]["source"]["revision"],
            "load_seconds": load_seconds,
            "torch_threads": int(__import__("torch").get_num_threads()),
        }
        samples_meta = []
        for item, mixture in _samples_for_backend(contract):
            sid = mixture["sample_id"]
            sig_path = os.path.join(sig_dir, f"{sid}.npy")
            meta_path = os.path.join(smp_dir, f"{sid}.json")
            if os.path.isfile(sig_path) and os.path.isfile(meta_path):
                samples_meta.append(B.read_json(meta_path))
                continue
            comps = _reconstruct(item, mixture)
            mix16 = comps["mix"]
            ref16 = B.read_wav_float16k(
                os.path.join(rdir, next(
                    r["copy_path"] for r in contract["references"]
                    if r["item_id"] == item["item_id"])))
            t1 = time.time()
            output, prov = runners[backend](model, mix16, ref16)
            # Score the exact float32 array that is persisted, so the verifier's
            # re-derivation from the .npy is bit-identical.
            output = B.np.asarray(output, dtype=B.np.float32)
            infer_seconds = round(time.time() - t1, 3)
            finite = bool(B.np.isfinite(output).all())
            if not finite or output.size == 0 or float(B.np.max(B.np.abs(output))) > B.MAX_OUTPUT_ABS:
                raise B.ContractError(f"{backend} {sid}: non-finite/absurd output")
            B.write_npy_private(sig_path, output)
            native_rate = prov["native_rate"]
            metrics_native = _score_native(native_rate, output, comps)
            # listening 16 kHz wav (peak-normalised; NOT the scoring domain)
            if native_rate == B.SAMPLE_RATE:
                listen = output
            else:
                listen = B.upsample_8k_to_16k(output)
            peak = float(B.np.max(B.np.abs(listen))) or 1.0
            listen_norm = listen / peak * 0.9
            wav_path = os.path.join(out_dir, f"{sid}.wav")
            B.write_wav_private(wav_path, listen_norm, B.SAMPLE_RATE)
            record = {
                "backend": backend,
                "sample_id": sid,
                "item_id": item["item_id"],
                "group": item["group"],
                "language": item["language"],
                "snr_db": mixture["snr_db"],
                "weights_sha256": [w["sha256"] for w in cmap[backend]["weights"]
                                   if "sha256" in w],
                "source_revision": cmap[backend]["source"]["revision"],
                "reused": False,
                "native_rate": native_rate,
                "normalization": prov["normalization"],
                "delay_samples": prov["delay_samples"],
                "downsample": prov.get("downsample"),
                "length": int(output.size),
                "finite": finite,
                "max_abs": round(float(B.np.max(B.np.abs(output))), 6),
                "output_npy": os.path.relpath(sig_path, rdir),
                "output_npy_sha256": B.sha256_file(sig_path),
                "listening_wav": os.path.relpath(wav_path, rdir),
                "listening_wav_sha256": B.sha256_file(wav_path),
                "metrics_native": metrics_native,
                "infer_seconds": infer_seconds,
            }
            if backend == "usef":
                up16 = B.upsample_8k_to_16k(output)
                (up16, tgt, itr, mx), n = _truncate(
                    [up16, comps["target"], comps["interferer"], comps["mix"]])
                cb = B.score_arm(up16, tgt, itr, mx)
                cb["aligned_length"] = n
                cb["scoring_rate"] = B.SAMPLE_RATE
                cb["label"] = "common-bandwidth baseline (8 kHz output upsampled; HF not recovered)"
                record["metrics_common_bandwidth_16k"] = cb
            B.write_json_private(meta_path, record)
            samples_meta.append(record)
            _enforce_budget(f"{backend}:{sid}")

        # ASR proxy for this backend
        for rec_meta in samples_meta:
            item = next(i for i in contract["items"]
                        if i["item_id"] == rec_meta["item_id"])
            mixture = next(m for m in item["mixtures"]
                           if m["sample_id"] == rec_meta["sample_id"])
            clean16, clean_text = _transcribe_clean(item, mixture)
            listen = B.read_wav_float16k(
                os.path.join(rdir, rec_meta["listening_wav"]))
            out_text = _asr_text(rec, listen)
            rec_meta["asr_proxy"] = {
                "clean_asr": clean_text,
                "output_asr": out_text,
                "unit": item["unit"],
                **_text_agreement(clean_text, out_text, item["unit"]),
                "reference_full_transcript": item.get("reference"),
                "reference_source": item.get("reference_source"),
                "note": "same-crop clean-ASR is the reference; the stored full "
                        "transcript is NOT a same-crop ground truth and its old "
                        "WER/CER is not reported as truth",
            }
            B.write_json_private(os.path.join(smp_dir,
                                f"{rec_meta['sample_id']}.json"), rec_meta)

        run_manifest["backends"].append({
            **identity,
            "t_start": round(t_start, 3),
            "t_end": round(time.time(), 3),
            "count": len(samples_meta),
            "user": sum(1 for r in samples_meta if r["group"] == B.GROUP_USER),
            "corpus": sum(1 for r in samples_meta if r["group"] == B.GROUP_CORPUS),
        })

    # ---- conditional backend -----------------------------------------------
    if admission.get("admitted"):
        # A future admitted MeanFlow would run here, all 20 samples.
        raise B.ContractError(
            "MeanFlow admitted but no runner is wired; refusing to fake outputs")
    else:
        B.write_json_private(os.path.join(rdir, "meanflow_not_evaluated.json"), {
            "schema": "voice-tse-model-compare/not-evaluated@1",
            "candidate": "meanflow",
            "status": "not-evaluated",
            "precise_reason": admission.get("precise_reason"),
            "blocker": admission.get("blocker"),
            "license": admission["license"],
            "no_outputs": True,
            "created_utc": now_utc(),
        })

    # ---- reused VoxLock baseline (read-only) -------------------------------
    reused = _reused_voxlock(contract)
    B.write_json_private(os.path.join(rdir, "reused_voxlock.json"), reused)

    # ---- summary ------------------------------------------------------------
    summary = _summarise(rdir, contract, run_manifest)
    B.write_json_private(os.path.join(rdir, "summary.json"), summary)
    B.write_json_private(os.path.join(rdir, "listening_guide.md"), {
        "schema": "voice-tse-model-compare/listening@1",
        "note": "private listening guide",
    })
    run_manifest["finished_utc"] = now_utc()
    run_manifest["wall_seconds"] = round(time.time() - started, 3)
    B.write_json_private(os.path.join(rdir, "run_manifest.json"), run_manifest)
    _write_hash_manifest(rdir)
    print(json.dumps({"ok": True, "run_dir": rdir,
                      "backends": [b["backend"] for b in run_manifest["backends"]],
                      "meanflow": admission["status"],
                      "wall_seconds": run_manifest["wall_seconds"]}, indent=2))
    return 0


def _reused_voxlock(contract):
    """Read-only reuse of the Round-1 VoxLock separated outputs, marked reused."""
    rows = []
    for item in contract["items"]:
        for mixture in item["mixtures"]:
            comps = _reconstruct(item, mixture)
            sep = B.read_wav_pcm16(
                os.path.join(ROUND1_ROOT, mixture["separated_path"]))["pcm"]
            sep = B.pcm16_to_float(sep)
            (sep, tgt, itr, mx), n = _truncate(
                [sep, comps["target"], comps["interferer"], comps["mix"]])
            metrics = B.score_arm(sep, tgt, itr, mx)
            metrics["aligned_length"] = n
            rows.append({"sample_id": mixture["sample_id"],
                         "item_id": item["item_id"], "group": item["group"],
                         "snr_db": mixture["snr_db"], "reused": True,
                         "origin": "voice-tse-round1 VoxLock separated output",
                         "separated_sha256": mixture["separated_sha256"],
                         "metrics_native": metrics})
    return {"schema": "voice-tse-model-compare/reused@1",
            "backend": "voxlock", "reused": True,
            "note": "read-only reuse of frozen Round-1 outputs; not a new backend",
            "samples": rows}


def _aggregate(rows, key_fn):
    buckets = {}
    for r in rows:
        k = key_fn(r)
        buckets.setdefault(k, []).append(r)
    out = {}
    for k, rs in buckets.items():
        sis = [r["metrics_native"]["si_sdri_db"] for r in rs]
        out[k] = {"n": len(rs),
                  "si_sdri_mean": round(sum(sis) / len(sis), 6),
                  "si_sdri_min": round(min(sis), 6),
                  "si_sdri_max": round(max(sis), 6)}
    return out


def _summarise(rdir, contract, run_manifest):
    per_backend = {}
    for backend in B.REQUIRED_BACKENDS:
        smp_dir = os.path.join(rdir, backend, "samples")
        if not os.path.isdir(smp_dir):
            continue
        rows = []
        for name in sorted(os.listdir(smp_dir)):
            if name.endswith(".json"):
                rows.append(B.read_json(os.path.join(smp_dir, name)))
        if not rows:
            continue
        per_backend[backend] = {
            "overall": _aggregate(rows, lambda r: "all"),
            "by_group": _aggregate(rows, lambda r: r["group"]),
            "by_snr": _aggregate(rows, lambda r: f"snr{r['snr_db']:+.0f}"),
            "by_model_snr": _aggregate(rows, lambda r: f"{r['backend']}:snr{r['snr_db']:+.0f}"),
        }
    reused_path = os.path.join(rdir, "reused_voxlock.json")
    reused = B.read_json(reused_path) if os.path.isfile(reused_path) else None
    return {
        "schema": "voice-tse-model-compare/summary@1",
        "run_id": run_manifest["run_id"],
        "created_utc": now_utc(),
        "counts": {"overall": contract["total_mixtures"],
                   "user": contract["groups"][B.GROUP_USER],
                   "corpus": contract["groups"][B.GROUP_CORPUS]},
        "per_backend": per_backend,
        "reused_voxlock": None if reused is None else {
            "note": reused["note"],
            "overall": _aggregate(reused["samples"], lambda r: "all"),
        },
        "disclosures": {
            "snr_is_not_pure_dose_response": True,
            "different_interferers_per_snr": True,
            "no_target_absent_arm": True,
            "not_exhaustive_global_sota": True,
            "meanflow_status": run_manifest["admission"]["status"],
            "meanflow_reason": run_manifest["admission"].get("precise_reason"),
            "asr_metric": "non-ground-truth same-crop clean-ASR text-agreement proxy",
        },
    }


def _write_hash_manifest(rdir):
    files = {}
    for dp, _d, fs in os.walk(rdir):
        for f in sorted(fs):
            if f == "hash_manifest.json":
                continue
            path = os.path.join(dp, f)
            files[os.path.relpath(path, rdir)] = {
                "sha256": B.sha256_file(path), "bytes": os.path.getsize(path)}
    B.write_json_private(os.path.join(rdir, "hash_manifest.json"), {
        "schema": "voice-tse-model-compare/hashes@1", "files": files})


# --------------------------------------------------------------------------- #
# --check (delegates to check_compare.py)
# --------------------------------------------------------------------------- #

def run_check(out: str, run_id: str) -> int:
    import check_compare
    return check_compare.main([
        "--out", out, "--run-id", run_id,
        "--require-real-full-run", "--check-scoring",
        "--check-private", "--check-readonly", "--check-no-audio-in-repo",
        "--check-execution",
    ])


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #

def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare", action="store_true")
    parser.add_argument("--run", action="store_true")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--out", default=DEFAULT_OUT)
    parser.add_argument("--run-id", default="same-corpus-v1")
    args = parser.parse_args(argv)
    if not (args.prepare or args.run or args.check):
        parser.error("choose at least one of --prepare / --run / --check")

    _maybe_reexec(args.out)
    try:
        if args.prepare:
            rc = prepare(args.out, args.run_id)
            if rc != 0:
                return rc
        if args.run:
            rc = run(args.out, args.run_id)
            if rc != 0:
                return rc
        if args.check:
            return run_check(args.out, args.run_id)
    except B.ContractError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
