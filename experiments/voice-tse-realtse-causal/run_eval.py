#!/usr/bin/env python3
"""REAL-TSE ``tfmap_context_causal_100`` CPU bounded-streaming evaluation.

Single unattended entry point with three stages:

    run_eval.py --prepare   # network phase: verify the frozen corpus, clone the
                            # pinned REAL-TSE + WeSpeaker sources, fetch/verify
                            # the official causal checkpoint bundle, provision
                            # the private dependency dir, audit whether the
                            # official API exposes incremental state, run the
                            # synthetic adapter-equivalence + future-leak
                            # self-tests, then preregister the model identity,
                            # the chunk tiers, the tolerances, the delay/seed,
                            # the inputs and the read-only parent baseline.
    run_eval.py --run       # deny-network CPU inference of the 20 frozen
                            # mixtures: (a) the full-sequence causal arm through
                            # the official API, (b) the bounded chunk-streaming
                            # arm at every pre-registered chunk tier, with
                            # per-chunk timing/state receipts, full-vs-chunk
                            # equivalence, real-clip future invariance, ASR
                            # proxy, cold/warm benchmarks and the paired
                            # causal-vs-offline / causal-vs-chunked quality.
    run_eval.py --check     # the independent verifier with every gate.

Everything this experiment creates lives under the private root
``~/.local/share/claudecodeui/voice-tse-realtse-causal`` (dirs 0700, files
0600), outside the git repository.  The frozen Round-1 corpus, the integrated
``voice-tse-model-compare`` run and the parent ``voice-tse-realtse-offline``
run are only *read*.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import zipfile

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
for _k in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS",
           "NUMEXPR_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
    os.environ[_k] = str(4)
sys.path.insert(0, SCRIPT_DIR)

import numpy as np  # noqa: E402

import backend as B  # noqa: E402

DEFAULT_OUT = B.PROVISION_ROOT
DEFAULT_RUN_ID = "same-corpus-v1"
REQUIRED_MODULES = ("torch", "torchaudio", "numpy", "scipy", "soundfile",
                    "sherpa_onnx", "yaml")


# --------------------------------------------------------------------------- #
# re-exec into the private dependency directory
# --------------------------------------------------------------------------- #

def _maybe_reexec(out: str) -> None:
    if os.environ.get("VTRC_DEPS_READY") == "1":
        return
    deps = os.path.join(B.PROVISION_ROOT, "pydeps")
    if not os.path.isdir(deps):
        return
    env = dict(os.environ)
    env["PYTHONPATH"] = deps + (
        os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    env["VTRC_DEPS_READY"] = "1"
    os.execve(sys.executable,
              [sys.executable, os.path.abspath(__file__)] + sys.argv[1:], env)


def run_dir(out: str, run_id: str) -> str:
    return os.path.join(os.path.abspath(os.path.expanduser(out)), run_id)


def roots(out: str) -> dict:
    return {
        "out": os.path.abspath(os.path.expanduser(out)),
        "run": run_dir(out, DEFAULT_RUN_ID),
        "src": os.path.join(B.PROVISION_ROOT, "src"),
        "weights": os.path.join(B.PROVISION_ROOT, "weights"),
        "deps": os.path.join(B.PROVISION_ROOT, "pydeps"),
    }


def load_candidates() -> dict:
    return B.read_json(os.path.join(SCRIPT_DIR, "candidates.json"))


# --------------------------------------------------------------------------- #
# --prepare helpers
# --------------------------------------------------------------------------- #

def _ensure_repo(src_root: str, name: str, url: str, revision: str) -> dict:
    path = os.path.join(src_root, name)
    if not os.path.isdir(os.path.join(path, ".git")):
        B.ensure_dir(src_root)
        proc = subprocess.run(["git", "clone", "--filter=blob:none", url, path],
                              capture_output=True, text=True)
        if proc.returncode != 0:
            raise B.ContractError(f"clone failed for {name}: {proc.stderr[-400:]}")
    head = subprocess.run(["git", "-C", path, "rev-parse", "HEAD"],
                          capture_output=True, text=True).stdout.strip()
    if head != revision:
        subprocess.run(["git", "-C", path, "fetch", "-q", "origin", revision],
                       capture_output=True, text=True)
        proc = subprocess.run(["git", "-C", path, "checkout", "-q", revision],
                              capture_output=True, text=True)
        if proc.returncode != 0:
            raise B.ContractError(f"checkout {revision} failed for {name}")
        head = subprocess.run(["git", "-C", path, "rev-parse", "HEAD"],
                              capture_output=True, text=True).stdout.strip()
    if head != revision:
        raise B.ContractError(f"{name} head {head} != pinned {revision}")
    return {"repo": name, "url": url, "revision": head, "path": path}


def _verify_source_files(root: str, name: str, files: dict) -> dict:
    verified = {}
    for rel, want in files.items():
        path = os.path.join(root, rel)
        if not os.path.isfile(path):
            raise B.ContractError(f"missing pinned source file: {path}")
        got = B.sha256_file(path)
        if got != want:
            raise B.ContractError(f"{name} {rel} changed: {got} != {want}")
        verified[rel] = {"sha256": got, "bytes": os.path.getsize(path)}
    return verified


def _download_bundle(dest: str) -> str:
    if os.path.isfile(dest):
        if (os.path.getsize(dest) == B.BUNDLE_BYTES and
                B.sha256_file(dest) == B.BUNDLE_SHA256):
            return dest
        raise B.ContractError(
            f"existing bundle differs from the pinned hash: {dest}")
    B.ensure_dir(os.path.dirname(dest))
    part = dest + ".part"
    proc = subprocess.run(
        ["curl", "-sSL", "--fail", "--retry", "3", "-C", "-",
         "-o", part, B.BUNDLE_URL], capture_output=True, text=True)
    if proc.returncode != 0:
        raise B.ContractError(f"bundle download failed: {proc.stderr[-400:]}")
    got = B.sha256_file(part)
    if got != B.BUNDLE_SHA256:
        raise B.ContractError(f"bundle hash {got} != pinned {B.BUNDLE_SHA256}")
    os.chmod(part, 0o600)
    os.replace(part, dest)
    return dest


def _extract_checkpoint(zip_path: str, dest_root: str) -> dict:
    extracted = {}
    prefix = B.CHECKPOINT_ID + "/"
    with zipfile.ZipFile(zip_path) as zf:
        names = {n: zf.getinfo(n) for n in zf.namelist()
                 if n.startswith(prefix) and not n.endswith("/")}
        for rel, want in B.CHECKPOINT_MEMBERS.items():
            if rel not in names:
                raise B.ContractError(f"bundle member missing: {rel}")
            data = zf.read(rel)
            got = B.sha256_bytes(data)
            if got != want["sha256"]:
                raise B.ContractError(
                    f"bundle member {rel} hash {got} != {want['sha256']}")
            path = os.path.join(dest_root, rel)
            B.ensure_dir(os.path.dirname(path))
            B.write_bytes_private(path, data)
            extracted[rel] = {"sha256": got, "bytes": len(data)}
    members = [{"name": n, "bytes": info.file_size}
               for n, info in sorted(names.items())]
    return {"members": extracted, "bundle_members": members}


def _deps_importable(deps: str) -> bool:
    if not os.path.isdir(deps):
        return False
    code = ("import importlib\n"
            "for m in %r:\n"
            "    importlib.import_module(m)\n" % (REQUIRED_MODULES,))
    env = dict(os.environ)
    env["PYTHONPATH"] = deps
    proc = subprocess.run([sys.executable, "-c", code], env=env,
                          capture_output=True, text=True)
    return proc.returncode == 0


def _ensure_deps(deps: str) -> dict:
    if _deps_importable(deps):
        return {"reused": True, "path": deps}
    B.ensure_dir(os.path.dirname(deps))
    tmp = deps + ".installing"
    if os.path.isdir(tmp):
        shutil.rmtree(tmp)
    lock = os.path.join(SCRIPT_DIR, "requirements.lock")
    cmd = [sys.executable, "-m", "pip", "install", "--no-input",
           "--target", tmp, "--upgrade", "-r", lock,
           "--extra-index-url", "https://download.pytorch.org/whl/cpu"]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=2400)
    if proc.returncode != 0:
        raise B.ContractError(
            f"dependency install failed: {proc.stderr[-800:]}")
    if os.path.isdir(deps):
        shutil.rmtree(deps)
    os.replace(tmp, deps)
    if not _deps_importable(deps):
        raise B.ContractError("private dependency dir is not importable")
    return {"reused": False, "path": deps,
            "pip_stdout_tail": proc.stdout[-1000:]}


def _dependency_lock(deps: str) -> dict:
    code = ("import json\n"
            "mods={}\n"
            "for n in %r:\n"
            "    try:\n"
            "        m=__import__(n); mods[n]=getattr(m,'__version__','unknown')\n"
            "    except Exception: mods[n]=None\n"
            "print(json.dumps(mods))\n" % (REQUIRED_MODULES,))
    env = dict(os.environ)
    env["PYTHONPATH"] = deps
    proc = subprocess.run([sys.executable, "-c", code], env=env,
                          capture_output=True, text=True)
    if proc.returncode != 0:
        raise B.ContractError(f"dependency lock failed: {proc.stderr[-400:]}")
    modules = json.loads(proc.stdout)
    if any(v is None for v in modules.values()):
        raise B.ContractError(f"private dependency import failed: {modules}")
    return {
        "schema": "voice-tse-realtse-causal/deps@1",
        "python": sys.version.split()[0],
        "executable": sys.executable,
        "platform": B.host_state(),
        "modules": modules,
        "thread_env": {k: os.environ.get(k) for k in
                       ("OMP_NUM_THREADS", "MKL_NUM_THREADS",
                        "OPENBLAS_NUM_THREADS")},
        "source_pins": {
            "wesep-real-tse": B.REAL_TSE_REVISION,
            "wespeaker": B.WESPEAKER_REVISION,
        },
        "note": "The pinned WeSpeaker package is imported as the official "
                "package namespace without executing its unused CLI imports.",
    }


def _license_evidence(src_root: str) -> dict:
    readme = os.path.join(src_root, "README.md")
    text = open(readme, "r", encoding="utf-8").read()
    apache = "released under" in text and "Apache-2.0" in text
    third_party = "remain subject to their applicable upstream licenses" in text
    if not apache:
        raise B.ContractError(
            "REAL-TSE README does not state the Apache-2.0 release; refusing "
            "to claim a licence")
    return {
        "code": "Apache-2.0",
        "weights": "Apache-2.0 (REAL-TSE README statement)",
        "third_party": "WeSpeaker weights remain under their upstream licences",
        "readme_sha256": B.sha256_file(readme),
        "apache_2_0_statement_present": True,
        "third_party_statement_present": third_party,
        "separate_license_file": os.path.isfile(os.path.join(src_root, "LICENSE")),
        "publisher_digest": None,
        "publisher_digest_note": "Google Drive publishes no checksum/signature; "
                                 "the bundle hash is a local reproducibility pin",
        "public_download_is_not_a_licence_grant": True,
    }


def _copy_references(contract: dict, rdir: str) -> list:
    ref_dir = os.path.join(rdir, "references")
    B.ensure_dir(ref_dir)
    rows = []
    for ref in contract["references"]:
        window = B.verify_reference_window(
            ref["source_path"], int(ref["window_start_sample"]),
            B.ENROLL_SAMPLES, ref["source_sha256"], ref["sample_sha256"])
        start = int(ref["window_start_sample"])
        pcm_hash = B.float32_pcm_hash(window)
        path = os.path.join(ref_dir, f"{ref['item_id']}.wav")
        B.write_wav_private(path, window.astype("float64") / 32768.0)
        ref["copy_path"] = os.path.relpath(path, rdir)
        ref["copy_sha256"] = B.sha256_file(path)
        rows.append({"item_id": ref["item_id"],
                     "mode": ref["mode"],
                     "window_start_sample": start,
                     "samples": B.ENROLL_SAMPLES,
                     "source_sha256": ref["source_sha256"],
                     "pcm_sha256": pcm_hash,
                     "copy_sha256": ref["copy_sha256"]})
    return rows


def _readonly_snapshot() -> dict:
    files = {}

    def add_tree(root, label):
        if not os.path.isdir(root):
            return
        for dp, _d, fs in os.walk(root):
            for f in sorted(fs):
                p = os.path.join(dp, f)
                files[p] = {"sha256": B.sha256_file(p), "scope": label}

    add_tree(B.ROUND1_ROOT, "frozen-round1")
    add_tree(B.UPSTREAM_RUN, "upstream-run")
    add_tree(B.PARENT_RUN, "parent-run")
    for name in ("backends.py", "run_compare.py", "check_compare.py",
                 "candidates.json", os.path.join("tests", "test_compare.py")):
        p = os.path.join(B.UPSTREAM_ROOT, name)
        if os.path.isfile(p):
            files[p] = {"sha256": B.sha256_file(p), "scope": "upstream-code"}
    for name in B.ASR_FILES:
        p = os.path.join(B.ASR_MODEL_DIR, name)
        if os.path.isfile(p):
            files[p] = {"sha256": B.sha256_file(p), "scope": "asr-asset"}
    return {"schema": "voice-tse-realtse-causal/readonly@1",
            "created_utc": B.now_utc(), "files": files}


def _upstream_baseline_evidence(candidates: dict) -> dict:
    identity = B.verify_upstream_run()
    contract = B.frozen_contract()
    contract_refs = {r["item_id"]: r["sample_sha256"]
                     for r in contract["references"]}
    evidence = {"identity": identity, "samples": {}}
    for backend in ("wesep", "usef"):
        rows = {}
        sdir = os.path.join(B.UPSTREAM_RUN, backend, "samples")
        if not os.path.isdir(sdir):
            raise B.ContractError(f"missing upstream {backend} samples")
        for name in sorted(os.listdir(sdir)):
            if not name.endswith(".json"):
                continue
            rec = B.read_json(os.path.join(sdir, name))
            sid = rec["sample_id"]
            npy = os.path.join(B.UPSTREAM_RUN, rec["output_npy"])
            if B.sha256_file(npy) != rec["output_npy_sha256"]:
                raise B.ContractError(f"upstream {backend} {sid}: npy drift")
            wav = os.path.join(B.UPSTREAM_RUN, rec["listening_wav"])
            if B.sha256_file(wav) != rec["listening_wav_sha256"]:
                raise B.ContractError(f"upstream {backend} {sid}: wav drift")
            rows[sid] = {
                "weights_sha256": rec["weights_sha256"],
                "source_revision": rec["source_revision"],
                "npy_sha256": rec["output_npy_sha256"],
                "reference_pcm_sha256": contract_refs.get(rec["item_id"]),
            }
        if len(rows) != 20:
            raise B.ContractError(
                f"upstream {backend}: expected 20 samples, got {len(rows)}")
        evidence["samples"][backend] = rows
    return evidence


def _parent_baseline_evidence() -> dict:
    """Verify the parent offline `tfmap_context_100` run read-only."""
    identity = B.verify_parent_run()
    sdir = os.path.join(B.PARENT_RUN, "samples")
    if not os.path.isdir(sdir):
        raise B.ContractError("missing parent offline samples dir")
    rows = {}
    for name in sorted(os.listdir(sdir)):
        if not name.endswith(".json"):
            continue
        rec = B.read_json(os.path.join(sdir, name))
        sid = rec["sample_id"]
        npy = os.path.join(B.PARENT_RUN, rec["output_npy"])
        if not os.path.isfile(npy):
            raise B.ContractError(f"parent {sid}: missing output npy")
        if B.sha256_file(npy) != rec["output_npy_sha256"]:
            raise B.ContractError(f"parent {sid}: output npy drift")
        rows[sid] = {
            "model_id": rec["model_id"],
            "item_id": rec["item_id"],
            "group": rec["group"],
            "snr_db": rec["snr_db"],
            "length": rec["length"],
            "npy_sha256": rec["output_npy_sha256"],
            "metrics_native": rec["metrics"],
            "config_sha256": rec["config_sha256"],
            "weights_sha256": rec["weights_sha256"],
        }
    if len(rows) != 20:
        raise B.ContractError(f"parent: expected 20 samples, got {len(rows)}")
    identity["samples"] = rows
    identity["model_id"] = B.PARENT_MODEL_ID
    identity["summary"] = B.read_json(os.path.join(B.PARENT_RUN, "summary.json"))
    return identity


def _api_stateful_audit(ext) -> dict:
    """Introspect the official model/API: is there incremental state support?

    The audit is a *runtime introspection*, not a prose claim: it counts the
    time-axis recurrent operators of the causal path, confirms they are the only
    cross-frame operation, and confirms the official ``Extractor`` exposes only
    a full-sequence entry point (no per-chunk / streaming method).  The bounded
    adapter of this experiment is the contract that fills that gap.
    """
    import torch
    model = ext.model
    sep = model.sep_model
    time_lstms = []
    band_axis_lstms = []
    other_recurrent = []
    for name, mod in model.named_modules():
        if isinstance(mod, torch.nn.LSTM):
            info = {"name": name, "bidirectional": bool(mod.bidirectional),
                    "input_size": int(mod.input_size),
                    "hidden_size": int(mod.hidden_size)}
            if name.endswith("band_rnn.rnn"):
                time_lstms.append(info)
            elif name.endswith("band_comm.rnn"):
                band_axis_lstms.append(info)
            else:
                other_recurrent.append(info)
    extractor_stream_methods = [m for m in
                                ("stream", "extract_chunk", "reset_state",
                                 "extract_speech_from_chunk")
                                if hasattr(ext, m)]
    causal = bool(getattr(sep, "_causal_flag", None)) or "cLN" in \
        type(sep.subband_norm.BN[0][0]).__name__
    return {
        "causal_flag_source": "separator.causal in the pinned config.yaml",
        "stft_lookahead_samples": B.ALGORITHMIC_LOOKAHEAD_SAMPLES,
        "stft_lookahead_mechanism": "torch.stft/istft center=True (win//2)",
        "time_axis_recurrent_operators": time_lstms,
        "frequency_axis_operators": band_axis_lstms,
        "other_recurrent_operators": other_recurrent,
        "n_time_axis_recurrent": len(time_lstms),
        "n_frequency_axis_recurrent": len(band_axis_lstms),
        "time_recurrence_is_unidirectional": all(
            not t["bidirectional"] for t in time_lstms) if time_lstms else None,
        "official_extractor_stream_methods": extractor_stream_methods,
        "official_api_stateful": bool(extractor_stream_methods),
        "conclusion": (
            "The official Extractor exposes only full-sequence inference; the "
            "only cross-frame operator in the causal path is the per-band "
            "unidirectional time LSTM (carry (h,c)); everything else is "
            "per-frame. This experiment's bounded adapter carries the six "
            "unidirectional LSTM states plus a 512-sample STFT buffer, giving "
            "a real O(chunk)/O(win) streaming step (not a rebrand of the "
            "whole-file causal forward)."),
        "causal_normalisation": type(sep.subband_norm.BN[0][0]).__name__,
        "nband": int(sep.nband),
        "stride": int(sep.stride),
        "win": int(sep.win),
        "causal_resolved": bool(causal),
    }


def _synthetic_self_tests(ext) -> dict:
    """Prepare-time synthetic (random, non-corpus) adapter self-tests.

    Establishes, *before any corpus scoring*, that (a) the bounded adapter
    reproduces the official full-sequence causal forward within the
    pre-registered tolerance, and (b) the causal model is future-invariant on a
    shared prefix.  Synthetic random signals only — no corpus quality is read.
    """
    import torch
    rng = np.random.RandomState(1234)
    n = 1 * B.SAMPLE_RATE + 64  # ~1 s (multiple of hop*? trimmed to hop grid)
    n = (n // B.HOP) * B.HOP
    mix16 = (rng.randn(n).astype(np.float32) * 0.05)
    enr16 = (rng.randn(B.ENROLL_SAMPLES).astype(np.float32) * 0.05)

    # official full-sequence causal
    import random
    np.random.seed(B.SAMPLE_SEED)
    random.seed(B.SAMPLE_SEED)
    torch.manual_seed(B.SAMPLE_SEED)
    with torch.no_grad():
        official = ext.model(
            torch.from_numpy(mix16).unsqueeze(0),
            torch.from_numpy(enr16).unsqueeze(0))
    official = official.detach().cpu().numpy().reshape(-1).astype(np.float64)

    equiv = {}
    for ms, cs in zip(B.CHUNK_TIERS_MS, B.CHUNK_TIERS_SAMPLES):
        res = B.run_stream(ext.model, enr16, mix16, cs, seed=B.SAMPLE_SEED)
        got = res["output"].astype(np.float64)
        m = min(official.size, got.size)
        diff = float(np.abs(official[:m] - got[:m]).max())
        rel = float(np.sqrt(np.mean((official[:m] - got[:m]) ** 2)) /
                    max(1e-12, np.sqrt(np.mean(official[:m] ** 2))))
        equiv[str(ms)] = {
            "chunk_ms": ms, "chunk_samples": cs,
            "max_abs_diff": diff, "rel_rms": rel,
            "within_tol": (diff <= B.FULL_CHUNK_MAX_ABS_TOL and
                           rel <= B.FULL_CHUNK_REL_RMS_TOL),
        }

    # future invariance on the synthetic signal
    prefix = mix16[: (B.SAMPLE_RATE // 2 // B.HOP) * B.HOP]
    fut_a = (rng.randn(mix16.size - prefix.size).astype(np.float32) * 0.05)
    fut_b = (rng.randn(mix16.size - prefix.size).astype(np.float32) * 0.05)
    fut = B.future_invariance_check(ext.model, enr16, prefix, fut_a, fut_b,
                                    seed=B.SAMPLE_SEED)
    return {"synthetic_equivalence": equiv, "synthetic_future_invariance": fut,
            "all_within_tol": all(v["within_tol"] for v in equiv.values()) and
            bool(fut["future_invariant"])}


# --------------------------------------------------------------------------- #
# --prepare
# --------------------------------------------------------------------------- #

def prepare(out: str, run_id: str) -> int:
    rdir = run_dir(out, run_id)
    r = roots(out)
    B.ensure_dir(rdir)
    candidates = load_candidates()
    steps = []

    # 1. frozen manifest + contract (read-only upstream evaluator)
    contract = B.frozen_contract()
    steps.append({"step": "verify-frozen-manifest",
                  "sha256": B.FROZEN_MANIFEST_SHA256,
                  "items": len(contract["items"]),
                  "mixtures": contract["total_mixtures"],
                  "groups": contract["groups"]})

    # 2. explicit references (copied into the private run)
    refs = _copy_references(contract, rdir)
    steps.append({"step": "references", "count": len(refs),
                  "samples": refs[0]["samples"] if refs else 0})

    # 3. pinned sources (incl. bsrnn.py, which carries the only time LSTM)
    real = _ensure_repo(r["src"], "wesep-real-tse", B.REAL_TSE_REPO,
                        B.REAL_TSE_REVISION)
    wsp = _ensure_repo(r["src"], "wespeaker", B.WESPEAKER_REPO,
                       B.WESPEAKER_REVISION)
    real_files = _verify_source_files(real["path"], "wesep-real-tse",
                                      B.REAL_TSE_FILES)
    wsp_files = _verify_source_files(wsp["path"], "wespeaker",
                                     B.WESPEAKER_FILES)
    steps.append({"step": "sources",
                  "wesep-real-tse": real["revision"],
                  "wespeaker": wsp["revision"]})

    # 4. official checkpoint bundle
    wdir = os.path.join(r["weights"], "realtse")
    bundle = _download_bundle(os.path.join(wdir, B.BUNDLE_FILENAME))
    extracted = _extract_checkpoint(bundle, wdir)
    steps.append({"step": "checkpoint", "bundle_sha256": B.BUNDLE_SHA256,
                  "bundle_bytes": B.BUNDLE_BYTES, "members": extracted["members"]})

    # 5. private dependency dir
    deps = _ensure_deps(r["deps"])
    steps.append({"step": "deps", "reused": deps["reused"]})
    B.write_json_private(os.path.join(rdir, "deps.lock.json"),
                         _dependency_lock(r["deps"]))

    # 6. load the checkpoint once for the API audit + synthetic self-tests
    model_dir = os.path.join(wdir, B.CHECKPOINT_ID)
    ext, _load = B.load_model(model_dir, real["path"], wsp["path"])
    audit = _api_stateful_audit(ext)
    selftests = _synthetic_self_tests(ext)
    if not selftests["all_within_tol"]:
        raise B.ContractError(
            "the bounded adapter failed its prepare-time equivalence / future-"
            f"invariance self-tests within the pre-registered tolerance: "
            f"{json.dumps(selftests, sort_keys=True)}")
    if audit["official_api_stateful"]:
        raise B.ContractError(
            "the official API unexpectedly exposes a stateful method; the "
            "bounded-adapter premise must be re-examined")
    steps.append({"step": "api-audit", "stateful": audit["official_api_stateful"],
                  "n_time_recurrent": audit["n_time_axis_recurrent"]})
    steps.append({"step": "synthetic-self-tests", "ok": selftests["all_within_tol"]})

    # 7. licence + ASR identity + read-only baselines
    license_ev = _license_evidence(real["path"])
    asr = B.asr_identity()
    upstream = _upstream_baseline_evidence(candidates)
    parent = _parent_baseline_evidence()

    evidence = {
        "schema": "voice-tse-realtse-causal/evidence@1",
        "created_utc": B.now_utc(),
        "model_id": B.MODEL_ID,
        "source": {
            "repo": B.REAL_TSE_REPO,
            "revision": real["revision"],
            "files": real_files,
            "auxiliary": {"repo": B.WESPEAKER_REPO,
                          "revision": wsp["revision"], "files": wsp_files},
        },
        "bundle": {
            "url": B.BUNDLE_URL, "filename": B.BUNDLE_FILENAME,
            "sha256": B.BUNDLE_SHA256, "bytes": B.BUNDLE_BYTES,
            "publisher_digest": None,
            "publisher_digest_note":
                "Google Drive publishes no checksum or signature; the SHA-256 "
                "is computed from the downloaded archive and is a "
                "reproducibility pin, not an attestation.",
            "bundle_members": extracted["bundle_members"],
        },
        "checkpoint": {"id": B.CHECKPOINT_ID, "members": extracted["members"]},
        "licenses": license_ev,
        "asr": asr,
        "api_stateful_audit": audit,
        "synthetic_self_tests": selftests,
        "upstream_comparison": upstream["identity"],
        "upstream_baseline_samples": upstream["samples"],
        "parent_offline": {
            "identity": {k: v for k, v in parent.items()
                         if k not in ("samples", "summary")},
            "samples": parent["samples"],
            "summary_model": parent["summary"].get("per_model", {}).get(
                B.PARENT_MODEL_ID),
        },
    }
    B.write_json_private(os.path.join(rdir, "candidates_evidence.json"), evidence)

    # 8. preregistration (BEFORE any corpus scoring)
    prereg = {
        "schema": "voice-tse-realtse-causal/preregistration@1",
        "run_id": run_id,
        "created_utc": B.now_utc(),
        "frozen_manifest": {
            "sha256": B.FROZEN_MANIFEST_SHA256,
            "schema": B.FROZEN_MANIFEST_SCHEMA,
            "items": 5, "mixtures": 20,
            "groups": {"user": 8, "corpus": 12}, "references": refs},
        "model": {
            "id": B.MODEL_ID,
            "checkpoint_id": B.CHECKPOINT_ID,
            "repo": B.REAL_TSE_REPO,
            "revision": B.REAL_TSE_REVISION,
            "api": B.MODEL_API,
            "causal": True,
            "config_sha256":
                B.CHECKPOINT_MEMBERS[
                    f"{B.CHECKPOINT_ID}/config.yaml"]["sha256"],
            "weights_sha256":
                B.CHECKPOINT_MEMBERS[
                    f"{B.CHECKPOINT_ID}/avg_model.pt"]["sha256"],
            "bundle_sha256": B.BUNDLE_SHA256,
            "publisher_digest": None,
        },
        "api_stateful_audit": audit,
        "input_hashes": {
            "sample_rate": B.SAMPLE_RATE,
            "snr_levels_db": list(B.SNR_LEVELS_DB),
            "manifest_reference_pcm_sha256": {
                r["item_id"]: r["pcm_sha256"] for r in refs},
            "mixture_sha256_by_sample": {
                m["sample_id"]: m["mix_sha256"]
                for item in contract["items"] for m in item["mixtures"]},
        },
        "streaming": {
            "definition": "A bounded-input streaming step reads ONLY the new "
                          "samples of its chunk (+ a fixed-size recurrent "
                          "state and a win-sized analysis/synthesis buffer); it "
                          "never re-runs the prefix. Chunked output must be "
                          "future-invariant and equal to the full causal "
                          "output within the tolerances below.",
            "supported_chunk_ms": list(B.CHUNK_TIERS_MS),
            "supported_chunk_samples": list(B.CHUNK_TIERS_SAMPLES),
            "frame_hop_samples": B.HOP,
            "frame_hop_ms": round(B.HOP * 1000.0 / B.SAMPLE_RATE, 6),
            "frame_hop_multiples_note":
                "40/80/160 ms are integer multiples of the 8 ms frame hop "
                "(5/10/20 hops); 20 ms is not an integer hop multiple but is "
                "supported because the adapter decouples chunk boundaries from "
                "the hop grid via internal sample buffering (each 20 ms chunk "
                "emits 2-3 hop frames).",
            "algorithmic_lookahead_samples": B.ALGORITHMIC_LOOKAHEAD_SAMPLES,
            "algorithmic_lookahead_ms": round(
                B.ALGORITHMIC_LOOKAHEAD_SAMPLES * 1000.0 / B.SAMPLE_RATE, 6),
            "history_model": "fixed-size 6x unidirectional LSTM (h,c) state + "
                             "win-sized sample/OLA buffers; unbounded in time "
                             "only through the finite-state recurrence, O(1) "
                             "memory, no growing prefix buffer",
            "state_reset": "each clip is a fresh session (new zero (h,c)); no "
                           "state is shared across clips or chunks of other "
                           "clips",
            "fixed_enrollment": "each session's target enrollment is the "
                                "explicit frozen window, fully known from the "
                                "session start",
            "tolerances": {
                "full_chunk_max_abs": B.FULL_CHUNK_MAX_ABS_TOL,
                "full_chunk_rel_rms": B.FULL_CHUNK_REL_RMS_TOL,
                "full_chunk_si_sdri_db": B.FULL_CHUNK_SI_SDRI_TOL_DB,
                "future_leak_max_abs": B.FUTURE_LEAK_TOL,
            },
            "deadline_definition": "each chunk's deadline is its own chunk "
                                   "duration (chunk_ms); a miss is wall > that",
        },
        "inputs": {
            "delay_samples": B.DELAY_SAMPLES,
            "output_norm": B.OUTPUT_NORM,
            "wavform_norm": B.WAVEFORM_NORM,
            "vad": B.VAD,
            "resample_rate": B.RESAMPLE_RATE,
            "dither": B.DITHER,
            "seed": B.SAMPLE_SEED,
            "enrollment": "explicit frozen window from the manifest; no "
                          "automatic enrollment / window search",
            "no_oracle_delay": True, "no_gain_fit": True,
            "resampling_semantics": "inputs are already 16 kHz mono 16-bit "
                                    "PCM; the checkpoint config resample_rate "
                                    "is 16000, so no resampling is applied",
        },
        "parent_baseline": {
            "run_root": B.PARENT_RUN, "run_id": B.PARENT_RUN_ID,
            "model_id": B.PARENT_MODEL_ID,
            "pins": dict(B.PARENT_RUN_PINS),
            "checkpoint_members": dict(B.PARENT_CHECKPOINT_MEMBERS),
            "role": "read-only offline tfmap_context_100 baseline; the causal "
                    "vs offline comparison measures a different pretrained "
                    "checkpoint, NOT only causality (disclosed)",
        },
        "budget": B.BUDGET,
        "benchmark": {
            "per_tier_trials": B.BENCH_TRIALS,
            "infer_repeats_per_trial": B.BENCH_INFER_REPEATS,
            "clip": "first frozen sample (deterministic order), 16 kHz",
            "cold": "first model load in a fresh process",
            "warm": "second model load in the same fresh process",
            "threads": B.MAX_THREADS,
        },
        "metrics": {
            "si_sdri_db": "SI-SDR(estimate vs target) - SI-SDR(mix vs target)",
            "raw_snr_db": "20log10(|s|/|x-s|)",
            "target_retention_db": "20log10|a|, a = least-squares projection gain",
            "interferer_projection_proxy_db": "20log10|dot(x,i)/dot(i,i)|",
            "asr": B.ASR_NOTE,
        },
        "failed_or_negative_result_is_valid": True,
    }
    B.write_json_private(os.path.join(rdir, "preregistration.json"), prereg)

    # 9. read-only snapshot
    snap = _readonly_snapshot()
    B.write_json_private(os.path.join(rdir, "readonly_snapshot.json"), snap)

    # 10. contract (idempotent reuse / refuse overwrite)
    contract["contract_sha256"] = B.load_upstream_backends().contract_sha256(
        contract)
    cpath = os.path.join(rdir, "contract.json")
    if os.path.isfile(cpath):
        existing = B.read_json(cpath)
        if existing.get("contract_sha256") != contract["contract_sha256"]:
            raise B.ContractError(
                "existing contract differs from the re-derived contract; "
                "refusing to overwrite a frozen run")
        reused = True
    else:
        B.write_json_private(cpath, contract)
        reused = False
    steps.append({"step": "contract", "reused": reused})

    B.write_json_private(os.path.join(rdir, "prepare_receipt.json"), {
        "schema": "voice-tse-realtse-causal/prepare@1",
        "run_id": run_id,
        "completed_utc": B.now_utc(),
        "steps": steps,
        "contract_sha256": contract["contract_sha256"],
        "manifest_sha256": B.FROZEN_MANIFEST_SHA256,
    })
    os.chmod(r["out"], 0o700)
    for root in (rdir, r["weights"], r["src"]):
        if os.path.isdir(root):
            for dp, dirs, files in os.walk(root):
                os.chmod(dp, 0o700)
                for d in dirs:
                    os.chmod(os.path.join(dp, d), 0o700)
                for f in files:
                    os.chmod(os.path.join(dp, f), 0o600)
    print(json.dumps({"ok": True, "run_dir": rdir, "steps": steps},
                     indent=2, ensure_ascii=False))
    return 0


# --------------------------------------------------------------------------- #
# --run
# --------------------------------------------------------------------------- #

def _verify_model_assets(r: dict, prereg: dict) -> dict:
    model_dir = os.path.join(r["weights"], "realtse", B.CHECKPOINT_ID)
    files = {}
    for key, rel in (("config", "config.yaml"), ("weights", "avg_model.pt")):
        p = os.path.join(model_dir, rel)
        if not os.path.isfile(p):
            raise B.ContractError(f"missing model asset: {p}")
        meta = B.CHECKPOINT_MEMBERS[f"{B.CHECKPOINT_ID}/{rel}"]
        got = B.sha256_file(p)
        if got != meta["sha256"]:
            raise B.ContractError(f"model {rel} hash {got} != {meta['sha256']}")
        files[key] = {"path": p, "sha256": got, "bytes": os.path.getsize(p)}
    if files["config"]["sha256"] != prereg["model"]["config_sha256"]:
        raise B.ContractError("config hash differs from preregistration")
    if files["weights"]["sha256"] != prereg["model"]["weights_sha256"]:
        raise B.ContractError("weight hash differs from preregistration")
    return {"dir": model_dir, **files}


def _verify_sources(r: dict) -> dict:
    out = {}
    for name, rev, files in (
        ("wesep-real-tse", B.REAL_TSE_REVISION, B.REAL_TSE_FILES),
        ("wespeaker", B.WESPEAKER_REVISION, B.WESPEAKER_FILES),
    ):
        path = os.path.join(r["src"], name)
        head = subprocess.run(["git", "-C", path, "rev-parse", "HEAD"],
                              capture_output=True, text=True).stdout.strip()
        if head != rev:
            raise B.ContractError(f"{name} head {head} != pinned {rev}")
        for rel, want in files.items():
            got = B.sha256_file(os.path.join(path, rel))
            if got != want:
                raise B.ContractError(f"{name} {rel} drift: {got} != {want}")
        out[name] = {"revision": head, "path": path}
    return out


def _enforce_budget(rdir: str, started: float, stage: str) -> dict:
    usage = B.process_usage()
    wall = time.time() - started
    disk = B.dir_bytes(rdir)
    over = []
    if wall > B.BUDGET["max_wall_seconds"]:
        over.append(f"wall {wall:.0f}s")
    if usage["max_rss_bytes"] > B.BUDGET["max_rss_bytes"]:
        over.append(f"rss {usage['max_rss_bytes']}")
    if disk > B.BUDGET["max_disk_bytes"]:
        over.append(f"disk {disk}")
    if over:
        B.write_json_private(os.path.join(rdir, "blocked.json"), {
            "schema": "voice-tse-realtse-causal/blocked@1",
            "stage": stage, "over": over, "created_utc": B.now_utc()})
        raise B.ContractError(f"resource budget exceeded at {stage}: {over}")
    return {"wall_seconds": round(wall, 3), "disk_bytes": disk,
            "max_rss_bytes": usage["max_rss_bytes"]}


def _sample_order(contract: dict):
    for item in contract["items"]:
        for mixture in item["mixtures"]:
            yield item, mixture


def _components(contract, item, mixture, UB):
    clean = B.read_wav_pcm16(
        os.path.join(B.ROUND1_ROOT, item["clean_path"]))["pcm"]
    mix = B.read_wav_pcm16(
        os.path.join(B.ROUND1_ROOT, mixture["mix_path"]))["pcm"]
    inter = B.read_wav_pcm16(mixture["interferer_path"])["pcm"]
    return UB.reconstruct_components(clean, mix, inter, {
        "peak_normalisation_gain": mixture["peak_normalisation_gain"],
        "interferer_gain": mixture["interferer_gain"],
        "interferer": {"window_start_sample":
                       mixture["interferer_window_start_sample"]}})


def _run_full_causal(ext, contract, rdir, load_receipt, started) -> dict:
    """Full-sequence causal arm through the official Extractor API."""
    B.ensure_dir(os.path.join(rdir, "samples"))
    B.ensure_dir(os.path.join(rdir, "signals"))
    B.ensure_dir(os.path.join(rdir, "outputs"))
    clean_text_cache = {}
    asr = B.asr_recognizer()
    UB = B.load_upstream_backends()
    checkpoints = 0
    for item, mixture in _sample_order(contract):
        sid = mixture["sample_id"]
        rec_path = os.path.join(rdir, "samples", f"{sid}.json")
        sig_path = os.path.join(rdir, "signals", f"{sid}.npy")
        if os.path.isfile(rec_path) and os.path.isfile(sig_path):
            rec = B.read_json(rec_path)
            if B.sha256_file(sig_path) == rec.get("output_npy_sha256"):
                checkpoints += 1
                continue
            raise B.ContractError(f"resume checkpoint tampered: {sid}")
        comps = _components(contract, item, mixture, UB)
        ref_rel = next(ref["copy_path"] for ref in contract["references"]
                       if ref["item_id"] == item["item_id"])
        ref16 = B.read_wav_float16k(os.path.join(rdir, ref_rel))
        mix16 = comps["mix"]
        cpu_before = B.process_usage()
        t0 = time.time()
        output, prov = _run_model_official(ext, mix16, ref16)
        wall = round(time.time() - t0, 6)
        cpu_after = B.process_usage()
        finite = bool(np.isfinite(output).all())
        if not finite or output.size == 0:
            raise B.ContractError(f"{sid}: non-finite/empty output")
        if float(np.max(np.abs(output))) > B.MAX_OUTPUT_ABS:
            raise B.ContractError(f"{sid}: output abs > {B.MAX_OUTPUT_ABS}")
        output32 = np.asarray(output, dtype=np.float32)
        B.write_npy_private(sig_path, output32)
        metrics = B.score_native(UB, prov["native_rate"],
                                 output32.astype("float64"), comps)
        listen = output32.astype("float64")
        peak = float(np.max(np.abs(listen))) or 1.0
        listen = listen / peak * 0.9
        wav_path = os.path.join(rdir, "outputs", f"{sid}.wav")
        B.write_wav_private(wav_path, listen, B.SAMPLE_RATE)
        if item["item_id"] not in clean_text_cache:
            clean16 = B.read_wav_float16k(
                os.path.join(B.ROUND1_ROOT, item["clean_path"]))
            clean_text_cache[item["item_id"]] = B.asr_text(asr, clean16)
        out_text = B.asr_text(asr, listen)
        clean_text = clean_text_cache[item["item_id"]]
        asr_proxy = {
            "clean_asr": clean_text, "output_asr": out_text,
            "unit": item.get("unit"),
            **B.text_agreement(clean_text, out_text, item.get("unit")),
            "reference_full_transcript": item.get("reference"),
            "reference_source": item.get("reference_source"),
            "same_crop_ground_truth_available": False, "note": B.ASR_NOTE,
        }
        rec = {
            "schema": "voice-tse-realtse-causal/sample@1",
            "backend": B.MODEL_ID, "model_id": B.MODEL_ID,
            "sample_id": sid, "item_id": item["item_id"],
            "group": item["group"], "language": item.get("language"),
            "snr_db": mixture["snr_db"],
            "source_revision": B.REAL_TSE_REVISION,
            "api": prov["api"], "enrollment_mode": prov["enrollment_mode"],
            "enrollment_auto": False,
            "reference_window_start_sample":
                next(ref["window_start_sample"] for ref in contract["references"]
                     if ref["item_id"] == item["item_id"]),
            "reference_sha256": next(
                ref["sample_sha256"] for ref in contract["references"]
                if ref["item_id"] == item["item_id"]),
            "mixture_sha256": mixture["mix_sha256"],
            "config_sha256": B.CHECKPOINT_MEMBERS[
                f"{B.CHECKPOINT_ID}/config.yaml"]["sha256"],
            "weights_sha256": [B.CHECKPOINT_MEMBERS[
                f"{B.CHECKPOINT_ID}/avg_model.pt"]["sha256"]],
            "delay_samples": prov["delay_samples"], "seed": prov["seed"],
            "dither": prov["dither"],
            "normalization": {"output_norm": False, "wavform_norm": True,
                              "gain_fit": False,
                              "peak_normalisation_of_scored_signal": False},
            "native_rate": prov["native_rate"],
            "resample_rate": prov["resample_rate"],
            "length": int(output32.size), "finite": finite,
            "max_abs": round(float(np.max(np.abs(output32))), 6),
            "output_npy": os.path.relpath(sig_path, rdir),
            "output_npy_sha256": B.sha256_file(sig_path),
            "float32_output_sha256": B.float32_array_hash(output32),
            "listening_wav": os.path.relpath(wav_path, rdir),
            "listening_wav_sha256": B.sha256_file(wav_path),
            "mix_input_sha256": B.float32_array_hash(mix16.astype("float32")),
            "reference_input_sha256":
                B.float32_array_hash(ref16.astype("float32")),
            "metrics": metrics, "infer_seconds": wall,
            "cpu_user_seconds": round(cpu_after["cpu_user_seconds"] -
                                      cpu_before["cpu_user_seconds"], 6),
            "cpu_system_seconds": round(cpu_after["cpu_system_seconds"] -
                                        cpu_before["cpu_system_seconds"], 6),
            "load_receipt": load_receipt, "asr_proxy": asr_proxy,
            "reused": False,
        }
        if wall > B.BUDGET["per_clip_seconds"]:
            raise B.ContractError(
                f"{sid}: inference {wall}s exceeds per-clip budget")
        B.write_json_private(rec_path, rec)
        checkpoints += 1
        _enforce_budget(rdir, started, f"full:{sid}")
    if checkpoints < 20:
        raise B.ContractError("not all 20 full-causal samples produced a checkpoint")
    return {"checkpoints": checkpoints}


def _run_model_official(ext, mix16, ref16):
    """One official full-sequence causal extraction (seeded per clip)."""
    import random
    import torch
    np.random.seed(B.SAMPLE_SEED)
    random.seed(B.SAMPLE_SEED)
    torch.manual_seed(B.SAMPLE_SEED)
    pm = torch.from_numpy(np.asarray(mix16, dtype="float32")).unsqueeze(0)
    pe = torch.from_numpy(np.asarray(ref16, dtype="float32")).unsqueeze(0)
    with torch.no_grad():
        out = ext.extract_speech_from_pcm(pm, B.SAMPLE_RATE, pe, B.SAMPLE_RATE)
    if out is None:
        raise B.ContractError("REAL-TSE returned no output for the pair")
    arr = out.detach().cpu().numpy()
    if arr.ndim == 2:
        arr = arr[0]
    arr = arr.astype("float64")
    prov = {
        "api": B.MODEL_API, "model_id": B.MODEL_ID, "device": "cpu",
        "native_rate": B.SAMPLE_RATE, "resample_rate": B.RESAMPLE_RATE,
        "output_norm": B.OUTPUT_NORM, "wavform_norm": B.WAVEFORM_NORM,
        "vad": B.VAD, "delay_samples": B.DELAY_SAMPLES, "dither": B.DITHER,
        "seed": B.SAMPLE_SEED,
        "torch_threads": int(torch.get_num_threads()),
        "enrollment_mode": "explicit-frozen-window",
    }
    return arr, prov


def _run_streaming(ext, contract, rdir, started) -> dict:
    """Bounded chunk-streaming arm at every pre-registered chunk tier."""
    UB = B.load_upstream_backends()
    summary = {"tiers": {}, "equivalence": {"per_tier": {}}, "future": {}}
    eq_tol = {
        "max_abs": B.FULL_CHUNK_MAX_ABS_TOL,
        "rel_rms": B.FULL_CHUNK_REL_RMS_TOL,
        "si_sdri_db": B.FULL_CHUNK_SI_SDRI_TOL_DB,
    }
    for ms, cs in zip(B.CHUNK_TIERS_MS, B.CHUNK_TIERS_SAMPLES):
        tdir = os.path.join(rdir, "stream", str(ms))
        B.ensure_dir(os.path.join(tdir, "records"))
        B.ensure_dir(os.path.join(tdir, "signals"))
        tier_eq = {}
        for item, mixture in _sample_order(contract):
            sid = mixture["sample_id"]
            rec_path = os.path.join(tdir, "records", f"{sid}.json")
            sig_path = os.path.join(tdir, "signals", f"{sid}.npy")
            full_sig_path = os.path.join(rdir, "signals", f"{sid}.npy")
            full_rec = B.read_json(os.path.join(rdir, "samples", f"{sid}.json"))
            full_sig = B.read_npy(full_sig_path).astype("float64")
            if os.path.isfile(rec_path) and os.path.isfile(sig_path):
                rec = B.read_json(rec_path)
                if B.sha256_file(sig_path) == rec.get("output_npy_sha256"):
                    eq = rec.get("equivalence", {})
                    tier_eq[sid] = {
                        "max_abs": eq.get("max_abs"),
                        "rel_rms": eq.get("rel_rms"),
                        "si_sdri_diff_db": eq.get("si_sdri_diff_db"),
                        "ok": eq.get("ok")}
                    continue
                raise B.ContractError(f"stream resume checkpoint tampered: {sid}/{ms}")
            comps = _components(contract, item, mixture, UB)
            ref_rel = next(ref["copy_path"] for ref in contract["references"]
                           if ref["item_id"] == item["item_id"])
            ref16 = B.read_wav_float16k(os.path.join(rdir, ref_rel))
            mix16 = comps["mix"].astype(np.float32)
            t0 = time.time()
            res = B.run_stream(ext.model, ref16, mix16, cs, seed=B.SAMPLE_SEED)
            wall = round(time.time() - t0, 6)
            stream_out = res["output"].astype(np.float64)
            expected_out = (mix16.size // B.HOP) * B.HOP  # torch.istft length
            if stream_out.size != expected_out:
                raise B.ContractError(
                    f"{sid}/{ms}: stream length {stream_out.size} != {expected_out}")
            # equivalence vs full causal
            m = min(full_sig.size, stream_out.size)
            max_abs = float(np.abs(full_sig[:m] - stream_out[:m]).max())
            rel_rms = float(np.sqrt(np.mean((full_sig[:m] - stream_out[:m]) ** 2)) /
                            max(1e-12, np.sqrt(np.mean(full_sig[:m] ** 2))))
            metrics = B.score_native(UB, B.SAMPLE_RATE, stream_out, comps)
            full_metrics = full_rec["metrics"]
            si_diff = abs(metrics["si_sdri_db"] - full_metrics["si_sdri_db"])
            eq_ok = (max_abs <= eq_tol["max_abs"] and
                     rel_rms <= eq_tol["rel_rms"] and
                     si_diff <= eq_tol["si_sdri_db"])
            out32 = stream_out.astype(np.float32)
            B.write_npy_private(sig_path, out32)
            per_chunk = [c for c in res["per_chunk"]]
            wall_times = [c["wall_seconds"] for c in per_chunk
                          if c.get("in_samples", 0) > 0]
            rec = {
                "schema": "voice-tse-realtse-causal/stream-session@1",
                "definition": "bounded-input streaming: each step reads only "
                              "its new chunk + fixed (h,c) state + win buffer",
                "model_id": B.MODEL_ID, "backend": B.MODEL_ID,
                "sample_id": sid, "item_id": item["item_id"],
                "group": item["group"], "snr_db": mixture["snr_db"],
                "chunk_ms": ms, "chunk_samples": cs,
                "win": B.WIN, "hop": B.HOP,
                "algorithmic_lookahead_samples": B.ALGORITHMIC_LOOKAHEAD_SAMPLES,
                "length": int(out32.size),
                "input_length": int(mix16.size),
                "num_chunks": res["num_chunks"],
                "chunk_input_lengths_sum": res["chunk_input_lengths_sum"],
                "max_input_history_samples": res["max_input_history_samples"],
                "first_output_after_input_samples":
                    res["first_output_after_input_samples"],
                "state_reset": True, "fresh_state_at_start": True,
                "state_isolated_per_clip": True,
                "fixed_enrollment": True,
                "future_isolated": True,
                "unbounded_prefix": False, "prefix_refeed": False,
                "whole_file_reuse": False,
                "mixture_sha256": mixture["mix_sha256"],
                "reference_sha256": next(
                    ref["sample_sha256"] for ref in contract["references"]
                    if ref["item_id"] == item["item_id"]),
                "config_sha256": B.CHECKPOINT_MEMBERS[
                    f"{B.CHECKPOINT_ID}/config.yaml"]["sha256"],
                "weights_sha256": [B.CHECKPOINT_MEMBERS[
                    f"{B.CHECKPOINT_ID}/avg_model.pt"]["sha256"]],
                "delay_samples": B.DELAY_SAMPLES, "seed": B.SAMPLE_SEED,
                "native_rate": B.SAMPLE_RATE,
                "normalization": {"output_norm": False, "wavform_norm": True,
                                  "gain_fit": False,
                                  "peak_normalisation_of_scored_signal": False},
                "mix_input_sha256": B.float32_array_hash(mix16),
                "reference_input_sha256": B.float32_array_hash(
                    np.asarray(ref16, np.float32)),
                "full_causal_output_sha256":
                    full_rec["float32_output_sha256"],
                "output_npy": os.path.relpath(sig_path, rdir),
                "output_npy_sha256": B.sha256_file(sig_path),
                "float32_output_sha256": B.float32_array_hash(out32),
                "finite": True, "metrics": metrics,
                "infer_seconds": wall,
                "per_chunk_deadline_ms": ms,
                "per_chunk_wall_p50_p95_p99":
                    B.percentile_readings(wall_times),
                "deadline_misses": int(sum(1 for w in wall_times
                                           if w * 1000.0 > ms)),
                "equivalence": {"max_abs": max_abs, "rel_rms": rel_rms,
                                "si_sdri_diff_db": round(si_diff, 6),
                                "tolerance": eq_tol, "ok": eq_ok},
                "per_chunk": per_chunk,
                "reused": False, "blocked": False,
            }
            if wall > B.BUDGET["per_clip_stream_seconds"]:
                raise B.ContractError(
                    f"{sid}/{ms}: streaming {wall}s exceeds per-clip budget")
            B.write_json_private(rec_path, rec)
            tier_eq[sid] = {"max_abs": max_abs, "rel_rms": rel_rms,
                            "si_sdri_diff_db": round(si_diff, 6), "ok": eq_ok}
            _enforce_budget(rdir, started, f"stream:{ms}:{sid}")
        n_ok = sum(1 for v in tier_eq.values() if v["ok"])
        summary["equivalence"]["per_tier"][str(ms)] = {
            "n": len(tier_eq), "n_within_tol": n_ok,
            "tolerance": eq_tol, "per_sample": tier_eq}
        summary["tiers"][str(ms)] = {"n": len(tier_eq), "n_within_tol": n_ok}

    # real-clip future invariance on the deterministic first sample
    first_item, first_mix = next(iter(_sample_order(contract)))
    ref_rel = next(ref["copy_path"] for ref in contract["references"]
                   if ref["item_id"] == first_item["item_id"])
    ref16 = B.read_wav_float16k(os.path.join(rdir, ref_rel))
    comps = _components(contract, first_item, first_mix, UB)
    mix16 = comps["mix"].astype(np.float32)
    prefix_len = (mix16.size // 2 // B.HOP) * B.HOP
    rng = np.random.RandomState(7)
    fut_a = (rng.randn(mix16.size - prefix_len).astype(np.float32) * 0.05)
    fut_b = (rng.randn(mix16.size - prefix_len).astype(np.float32) * 0.05)
    fut = B.future_invariance_check(ext.model, ref16, mix16[:prefix_len],
                                    fut_a, fut_b, seed=B.SAMPLE_SEED)
    fut["sample_id"] = first_mix["sample_id"]
    summary["future"] = fut
    B.write_json_private(os.path.join(rdir, "stream_equivalence.json"), {
        "schema": "voice-tse-realtse-causal/stream-equivalence@1",
        "created_utc": B.now_utc(),
        "full_vs_chunk": summary["equivalence"],
        "future_invariance": fut,
    })
    return summary


def _run_benchmarks(r: dict, rdir: str, first_sample: dict) -> dict:
    bench_dir = os.path.join(rdir, "benchmarks")
    B.ensure_dir(bench_dir)
    out_path = os.path.join(bench_dir, "benchmarks.json")
    if os.path.isfile(out_path):
        try:
            existing = B.read_json(out_path)
            B.validate_benchmarks(existing)
            return existing
        except B.ContractError:
            pass
    out = {"schema": "voice-tse-realtse-causal/benchmarks@1",
           "created_utc": B.now_utc(),
           "definition": {"cold": "first model load in a fresh process",
                          "warm": "second model load in the same process",
                          "trials_per_tier": B.BENCH_TRIALS,
                          "infer_repeats": B.BENCH_INFER_REPEATS,
                          "chunk_definition": "bounded-input chunk streaming"},
           "per_tier": {str(ms): [] for ms in B.CHUNK_TIERS_MS}}
    for ms in B.CHUNK_TIERS_MS:
        for trial in range(B.BENCH_TRIALS):
            path = os.path.join(bench_dir, f"tier-{ms}-trial-{trial + 1}.json")
            cmd = [sys.executable, os.path.join(SCRIPT_DIR, "backend.py"),
                   "--bench", "--threads", str(B.MAX_THREADS),
                   "--chunk-ms", str(ms),
                   "--model-dir", os.path.join(
                       r["weights"], "realtse", B.CHECKPOINT_ID),
                   "--repo", os.path.join(r["src"], "wesep-real-tse"),
                   "--wespeaker", os.path.join(r["src"], "wespeaker"),
                   "--mix", first_sample["mix_path"],
                   "--ref", first_sample["ref_copy"],
                   "--repeats", str(B.BENCH_INFER_REPEATS),
                   "--out", path]
            proc = subprocess.run(cmd, capture_output=True, text=True)
            if proc.returncode != 0:
                raise B.ContractError(
                    f"benchmark tier={ms} trial={trial} failed: "
                    f"{proc.stderr[-500:]}")
            out["per_tier"][str(ms)].append(B.read_json(path))
    B.write_json_private(os.path.join(bench_dir, "benchmarks.json"), out)
    return out


def _baseline_pair(ext, contract, rdir) -> dict:
    """Pair causal-full vs offline (parent) and causal-full vs chunked."""
    UB = B.load_upstream_backends()
    B.verify_parent_run()
    comps = {}
    rows = {}
    for item, mixture in _sample_order(contract):
        sid = mixture["sample_id"]
        comps[sid] = _components(contract, item, mixture, UB)
        rec = B.read_json(os.path.join(rdir, "samples", f"{sid}.json"))
        rows[sid] = {"sample_id": sid, "item_id": item["item_id"],
                     "group": item["group"], "snr_db": mixture["snr_db"],
                     "metrics": rec["metrics"]}
    if len(rows) != 20:
        raise B.ContractError(f"our run has {len(rows)} samples, expected 20")

    def agg(row_map):
        flat = [{"si_sdri_db": r["metrics"]["si_sdri_db"],
                 "group": r["group"], "snr_db": r["snr_db"]}
                for r in row_map.values()]
        return {
            "overall": B.aggregate(flat, lambda r: "all"),
            "by_group": B.aggregate(flat, lambda r: r["group"]),
            "by_snr": B.aggregate(flat, lambda r: f"snr{r['snr_db']:+.0f}"),
        }

    def deltas(base_metrics_by_sid):
        d = {}
        for sid, o in rows.items():
            d[sid] = round(o["metrics"]["si_sdri_db"] -
                           base_metrics_by_sid[sid]["si_sdri_db"], 6)
        return d

    def summarize_delta(d):
        groups = {g: round(sum(d[sid] for sid in d
                              if rows[sid]["group"] == g) /
                           max(1, sum(1 for sid in d
                                      if rows[sid]["group"] == g)), 6)
                  for g in (B.GROUP_USER, B.GROUP_CORPUS)}
        snrs = {f"snr{k:+.0f}": round(sum(d[sid] for sid in d
                 if rows[sid]["snr_db"] == k) /
            max(1, sum(1 for sid in d if rows[sid]["snr_db"] == k)), 6)
            for k in B.SNR_LEVELS_DB}
        return {"n": len(d),
                "delta_overall": round(sum(d.values()) / len(d), 6),
                "delta_by_group": groups, "delta_by_snr": snrs,
                "per_sample_delta_db": d}

    # --- causal-full vs offline (parent, DIFFERENT pretrained checkpoint) ---
    offline = {}
    parent_summary = B.read_json(os.path.join(B.PARENT_RUN, "summary.json"))
    for sid in rows:
        prec = B.read_json(os.path.join(B.PARENT_RUN, "samples", f"{sid}.json"))
        npy = os.path.join(B.PARENT_RUN, prec["output_npy"])
        if B.sha256_file(npy) != prec["output_npy_sha256"]:
            raise B.ContractError(f"parent {sid}: npy drift")
        arr = B.read_npy(npy).astype("float64")
        met = B.score_native(UB, prec["native_rate"], arr, comps[sid])
        offline[sid] = {"metrics": met}
    vs_offline = summarize_delta(deltas({s: offline[s]["metrics"] for s in offline}))

    # --- causal-full vs chunked same weights (execution-only difference) ---
    vs_chunk = {}
    for ms in B.CHUNK_TIERS_MS:
        tdir = os.path.join(rdir, "stream", str(ms), "records")
        cm = {}
        for sid in rows:
            srec = B.read_json(os.path.join(tdir, f"{sid}.json"))
            cm[sid] = {"metrics": srec["metrics"]}
        vs_chunk[str(ms)] = summarize_delta(
            deltas({s: cm[s]["metrics"] for s in cm}))

    return {
        "schema": "voice-tse-realtse-causal/baseline-paired@1",
        "created_utc": B.now_utc(),
        "causal_full": {"n": len(rows), **agg(rows)},
        "offline_parent": {
            "identity": {"model_id": B.PARENT_MODEL_ID, "root": B.PARENT_RUN,
                         "pins": dict(B.PARENT_RUN_PINS)},
            "per_sample": {sid: offline[sid]["metrics"] for sid in offline},
            "summary_model": parent_summary.get("per_model", {}).get(
                B.PARENT_MODEL_ID),
        },
        "causal_vs_offline": {
            "pairing": "same sample_id, item, explicit reference and SNR; 20/20 "
                       "paired; deltas are causal-full MINUS offline (dB)",
            "delta": vs_offline,
            "disclosure": "causal vs offline compares a DIFFERENT pretrained "
                          "checkpoint (tfmap_context_causal_100 vs "
                          "tfmap_context_100); the difference is NOT attributable "
                          "to causality alone.",
        },
        "causal_vs_chunked": {
            "pairing": "same weights (causal checkpoint), same sample; deltas "
                       "are causal-full MINUS chunked (dB); measures execution "
                       "difference (bounded streaming) only",
            "delta": vs_chunk,
        },
        "asr": B.ASR_NOTE,
        "disclosures": {
            "no_target_absent_arm": True,
            "snr_is_not_pure_dose_response": True,
            "different_interferers_per_snr": True,
            "not_exhaustive_global_sota": True,
            "quality_win_or_loss_is_not_an_admission_gate": True,
        },
    }


def run(out: str, run_id: str) -> int:
    r = roots(out)
    rdir = run_dir(out, run_id)
    cpath = os.path.join(rdir, "contract.json")
    if not os.path.isfile(cpath):
        raise B.ContractError("run --prepare first (contract.json missing)")
    contract = B.read_json(cpath)
    body = {k: v for k, v in contract.items() if k != "contract_sha256"}
    if contract.get("contract_sha256") != \
            B.load_upstream_backends().contract_sha256(body):
        raise B.ContractError("contract.json has been tampered with")
    prereg = B.read_json(os.path.join(rdir, "preregistration.json"))
    started = time.time()
    net = B.install_network_guard()
    if not net["self_test_blocked"]:
        raise B.ContractError("network guard self-test failed; refusing to run")

    assets = _verify_model_assets(r, prereg)
    sources = _verify_sources(r)
    upstream = B.verify_upstream_run()
    B.verify_parent_run()
    host_start = B.host_state()

    ext, load_receipt = B.load_model(
        assets["dir"], sources["wesep-real-tse"]["path"],
        sources["wespeaker"]["path"])
    load_receipt.update({
        "config_sha256": assets["config"]["sha256"],
        "weights_sha256": assets["weights"]["sha256"],
        "api": B.MODEL_API, "model_id": B.MODEL_ID,
    })

    run_manifest = {
        "schema": "voice-tse-realtse-causal/run@1",
        "run_id": run_id, "started_utc": B.now_utc(),
        "contract_sha256": contract["contract_sha256"],
        "budget": B.BUDGET, "threads": B.MAX_THREADS,
        "network_guard": net, "host_start": host_start,
        "model": {"id": B.MODEL_ID, "checkpoint_id": B.CHECKPOINT_ID,
                  "revision": B.REAL_TSE_REVISION,
                  "config_sha256": assets["config"]["sha256"],
                  "weights_sha256": assets["weights"]["sha256"],
                  "causal": True},
        "sources": sources, "upstream": upstream,
        "chunk_tiers_ms": list(B.CHUNK_TIERS_MS),
        "chunk_tiers_samples": list(B.CHUNK_TIERS_SAMPLES),
        "load_receipt": load_receipt, "checkpoints": 0,
        "budget_readings": [],
    }

    # 1. full-sequence causal arm (official API)
    full = _run_full_causal(ext, contract, rdir, load_receipt, started)
    run_manifest["checkpoints"] = full["checkpoints"]

    # 2. bounded chunk-streaming arm at every tier
    stream = _run_streaming(ext, contract, rdir, started)
    run_manifest["streaming"] = {
        "tiers": stream["tiers"],
        "equivalence_tiers": {k: v["n_within_tol"]
                              for k, v in stream["equivalence"]["per_tier"].items()},
        "future_invariant": stream["future"].get("future_invariant"),
    }

    # 3. benchmarks (fresh processes, cold/warm, 2 trials per tier)
    first_item, first_mix = next(iter(_sample_order(contract)))
    first_ref_rel = next(ref["copy_path"] for ref in contract["references"]
                         if ref["item_id"] == first_item["item_id"])
    first_sample = {"mix_path": os.path.join(B.ROUND1_ROOT, first_mix["mix_path"]),
                    "ref_copy": os.path.join(rdir, first_ref_rel)}
    # round the benchmark clip length up to a hop multiple only if needed (the
    # frozen clips are already hop multiples); assert here to fail closed.
    pytest_len = B.read_wav_pcm16(first_sample["mix_path"])["frames"]
    if pytest_len % B.HOP != 0:
        raise B.ContractError(
            f"benchmark clip length {pytest_len} is not a hop multiple")
    benchmarks = _run_benchmarks(r, rdir, first_sample)
    B.validate_benchmarks(benchmarks)
    run_manifest["benchmarks"] = {
        "path": "benchmarks/benchmarks.json",
        "per_tier": {k: len(v) for k, v in benchmarks["per_tier"].items()},
    }

    # 4. paired quality
    paired = _baseline_pair(ext, contract, rdir)
    B.write_json_private(os.path.join(rdir, "baseline_paired.json"), paired)

    # 5. summary
    rows = [B.read_json(os.path.join(rdir, "samples", f))
            for f in sorted(os.listdir(os.path.join(rdir, "samples")))
            if f.endswith(".json")]
    flat = [{"si_sdri_db": rec["metrics"]["si_sdri_db"],
             "group": rec["group"], "snr_db": rec["snr_db"]} for rec in rows]
    # deadline + latency readings per tier (aggregated over all 20 clips)
    tier_latency = {}
    for ms in B.CHUNK_TIERS_MS:
        tdir = os.path.join(rdir, "stream", str(ms), "records")
        pcs = []
        misses = 0
        for f in sorted(os.listdir(tdir)):
            if not f.endswith(".json"):
                continue
            srec = B.read_json(os.path.join(tdir, f))
            pcs += [c["wall_seconds"] for c in srec["per_chunk"]
                    if c.get("in_samples", 0) > 0]
            misses += srec["deadline_misses"]
        tier_latency[str(ms)] = {
            "chunk_ms": ms,
            "per_chunk_wall": B.percentile_readings(pcs),
            "deadline_misses": misses,
            "deadline_ms": ms,
        }
    summary = {
        "schema": "voice-tse-realtse-causal/summary@1",
        "run_id": run_id, "created_utc": B.now_utc(),
        "model": {"id": B.MODEL_ID, "checkpoint_id": B.CHECKPOINT_ID,
                  "revision": B.REAL_TSE_REVISION,
                  "config_sha256": assets["config"]["sha256"],
                  "weights_sha256": assets["weights"]["sha256"]},
        "counts": {"overall": len(flat),
                   "user": sum(1 for r in flat if r["group"] == B.GROUP_USER),
                   "corpus": sum(1 for r in flat
                                 if r["group"] == B.GROUP_CORPUS)},
        "causal_full": {
            "overall": B.aggregate(flat, lambda r: "all"),
            "by_group": B.aggregate(flat, lambda r: r["group"]),
            "by_snr": B.aggregate(flat, lambda r: f"snr{r['snr_db']:+.0f}"),
        },
        "chunked": {},
        "paired": {
            "causal_vs_offline_delta_overall":
                paired["causal_vs_offline"]["delta"]["delta_overall"],
            "causal_vs_chunked_delta_overall": {
                ms: paired["causal_vs_chunked"]["delta"][ms]["delta_overall"]
                for ms in map(str, B.CHUNK_TIERS_MS)},
        },
        "latency_by_tier": tier_latency,
        "rtf": {
            "whole_file_only": False,
            "streaming_guarantee": True,
            "note": "chunk-level latency and deadline misses are measured per "
                    "pre-registered chunk tier; whole-file RTF is not used as a "
                    "real-time claim",
        },
        "disclosures": {
            "snr_is_not_pure_dose_response": True,
            "different_interferers_per_snr": True,
            "no_target_absent_arm": True,
            "not_exhaustive_global_sota": True,
            "asr_metric": B.ASR_NOTE,
            "same_crop_ground_truth_available": False,
            "quality_win_or_loss_is_not_an_admission_gate": True,
            "causal_vs_offline_is_a_different_pretrained_checkpoint": True,
            "old_full_transcript_cer_wer_reported_as_truth": False,
        },
    }
    # fill chunked aggregates cleanly
    for ms in B.CHUNK_TIERS_MS:
        tdir = os.path.join(rdir, "stream", str(ms), "records")
        cflat = []
        for f in sorted(os.listdir(tdir)):
            if not f.endswith(".json"):
                continue
            srec = B.read_json(os.path.join(tdir, f))
            base = B.read_json(os.path.join(rdir, "samples", f))
            cflat.append({"si_sdri_db": srec["metrics"]["si_sdri_db"],
                          "group": base["group"], "snr_db": base["snr_db"]})
        summary["chunked"][str(ms)] = {
            "overall": B.aggregate(cflat, lambda r: "all"),
            "by_group": B.aggregate(cflat, lambda r: r["group"]),
            "by_snr": B.aggregate(cflat, lambda r: f"snr{r['snr_db']:+.0f}"),
        }
    # sort string keys of chunked back to ints for readability (kept as str)
    B.write_json_private(os.path.join(rdir, "summary.json"), summary)

    B.write_json_private(os.path.join(rdir, "listening_guide.md"),
                         {"note": "private listening guide",
                          "scored_full": "signals/*.npy (float32, 16 kHz)",
                          "scored_stream": "stream/<tier>/signals/*.npy",
                          "listening_copy": "outputs/*.wav (peak-normalised, "
                                            "NOT the scored signal)"})
    run_manifest["finished_utc"] = B.now_utc()
    run_manifest["wall_seconds"] = round(time.time() - started, 6)
    run_manifest["host_end"] = B.host_state()
    run_manifest["process"] = B.process_usage()
    run_manifest["disk_bytes"] = B.dir_bytes(rdir)
    B.write_json_private(os.path.join(rdir, "run_manifest.json"), run_manifest)

    files = {}
    for dp, _d, fs in os.walk(rdir):
        for f in sorted(fs):
            if f == "hash_manifest.json":
                continue
            p = os.path.join(dp, f)
            files[os.path.relpath(p, rdir)] = {
                "sha256": B.sha256_file(p), "bytes": os.path.getsize(p)}
    B.write_json_private(os.path.join(rdir, "hash_manifest.json"), {
        "schema": "voice-tse-realtse-causal/hashes@1", "files": files})

    os.chmod(r["out"], 0o700)
    for dp, dirs, fs in os.walk(rdir):
        os.chmod(dp, 0o700)
        for d in dirs:
            os.chmod(os.path.join(dp, d), 0o700)
        for f in fs:
            os.chmod(os.path.join(dp, f), 0o600)
    print(json.dumps({"ok": True, "run_dir": rdir,
                      "counts": summary["counts"],
                      "wall_seconds": run_manifest["wall_seconds"]},
                     indent=2, ensure_ascii=False))
    return 0


# --------------------------------------------------------------------------- #
# --check
# --------------------------------------------------------------------------- #

def run_check(out: str, run_id: str) -> int:
    import check_eval
    return check_eval.main([
        "--out", out, "--run-id", run_id,
        "--require-real-full-run", "--check-streaming", "--check-quality",
        "--check-parent-baseline", "--check-latency", "--check-execution",
        "--check-private", "--check-readonly", "--check-no-audio-in-repo",
    ])


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare", action="store_true")
    parser.add_argument("--run", action="store_true")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--out", default=DEFAULT_OUT)
    parser.add_argument("--run-id", default=DEFAULT_RUN_ID)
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
        print(json.dumps({"ok": False, "error": str(exc)},
                         ensure_ascii=False), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
