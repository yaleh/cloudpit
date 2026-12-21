#!/usr/bin/env python3
"""REAL-TSE ``tfmap_context_100`` CPU offline quality evaluation.

Single unattended entry point with three stages:

    run_eval.py --prepare   # network phase: verify the frozen corpus, clone the
                            # pinned REAL-TSE + WeSpeaker sources, fetch/verify
                            # the official checkpoint bundle, provision the
                            # private dependency dir, preregister the budget /
                            # delay / seed / inputs, snapshot read-only assets
    run_eval.py --run       # deny-network CPU inference of the 20 frozen
                            # mixtures, ASR proxy, 1/4-thread benchmarks,
                            # read-only baseline pairing, hashes and receipts
    run_eval.py --check     # the independent verifier with every gate

Everything this experiment creates lives under the private root
``~/.local/share/claudecodeui/voice-tse-realtse-offline`` (dirs 0700, files
0600), outside the git repository.  The frozen Round-1 corpus and the
integrated ``voice-tse-model-compare`` run are only *read*.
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

import backend as B  # noqa: E402

DEFAULT_OUT = B.PROVISION_ROOT
DEFAULT_RUN_ID = "same-corpus-v1"
REQUIRED_MODULES = ("torch", "torchaudio", "numpy", "scipy", "soundfile",
                    "sherpa_onnx", "yaml")


# --------------------------------------------------------------------------- #
# re-exec into the private dependency directory
# --------------------------------------------------------------------------- #

def _maybe_reexec(out: str) -> None:
    """Re-exec once with the private deps dir on ``PYTHONPATH``.

    The acceptance commands use ``python3 -I`` (ignores PYTHONPATH and the user
    site-packages).  Re-exec without ``-I`` after verification.
    """
    if os.environ.get("VTRO_DEPS_READY") == "1":
        return
    deps = os.path.join(B.PROVISION_ROOT, "pydeps")
    if not os.path.isdir(deps):
        return
    env = dict(os.environ)
    env["PYTHONPATH"] = deps + (
        os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    env["VTRO_DEPS_READY"] = "1"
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
# --prepare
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
            raise B.ContractError(
                f"{name} {rel} changed: {got} != {want}")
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
    prefix = "tfmap_context_100/"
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
    # No other tfmap member may be needed; record the full member list size.
    members = [{"name": n, "bytes": info.file_size}
               for n, info in sorted(names.items())]
    return {"members": extracted, "bundle_members": members}


def _deps_importable(deps: str) -> bool:
    if not os.path.isdir(deps):
        return False
    code = ("import importlib,sys\n"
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
            "    except Exception as e: mods[n]=None\n"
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
        "schema": "voice-tse-realtse-offline/deps@1",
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
                "package namespace without executing its unused CLI imports "
                "(s3prl/umap/hdbscan), which inference never uses.",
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
        for dp, _d, fs in os.walk(root):
            for f in sorted(fs):
                p = os.path.join(dp, f)
                files[p] = {"sha256": B.sha256_file(p), "scope": label}

    add_tree(B.ROUND1_ROOT, "frozen-round1")
    add_tree(B.UPSTREAM_RUN, "upstream-run")
    for name in ("backends.py", "run_compare.py", "check_compare.py",
                 "candidates.json", os.path.join("tests", "test_compare.py")):
        p = os.path.join(B.UPSTREAM_ROOT, name)
        if os.path.isfile(p):
            files[p] = {"sha256": B.sha256_file(p), "scope": "upstream-code"}
    for name in B.ASR_FILES:
        p = os.path.join(B.ASR_MODEL_DIR, name)
        if os.path.isfile(p):
            files[p] = {"sha256": B.sha256_file(p), "scope": "asr-asset"}
    return {"schema": "voice-tse-realtse-offline/readonly@1",
            "created_utc": B.now_utc(), "files": files}


def _upstream_baseline_evidence(candidates: dict) -> dict:
    """Verify the integrated comparison run read-only; return its identity."""
    identity = B.verify_upstream_run()
    UB = B.load_upstream_backends()
    contract = B.frozen_contract()
    contract_refs = {r["item_id"]: r["sample_sha256"]
                     for r in contract["references"]}
    evidence = {"identity": identity, "samples": {}, "run_manifest": None}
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
                "native_rate": rec["native_rate"],
                "reference_pcm_sha256":
                    contract_refs.get(rec["item_id"]),
            }
        if len(rows) != 20:
            raise B.ContractError(
                f"upstream {backend}: expected 20 samples, got {len(rows)}")
        evidence["samples"][backend] = rows
    vox = B.read_json(os.path.join(B.UPSTREAM_RUN, "reused_voxlock.json"))
    if len(vox["samples"]) != 20:
        raise B.ContractError("upstream voxlock: expected 20 samples")
    evidence["samples"]["voxlock"] = {
        r["sample_id"]: {"separated_sha256": r["separated_sha256"]}
        for r in vox["samples"]}
    evidence["run_manifest"] = B.read_json(
        os.path.join(B.UPSTREAM_RUN, "run_manifest.json"))
    return evidence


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

    # 3. pinned sources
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
                  "bundle_bytes": B.BUNDLE_BYTES,
                  "members": extracted["members"]})

    # 5. private dependency dir
    deps = _ensure_deps(r["deps"])
    steps.append({"step": "deps", "reused": deps["reused"]})

    # 6. read-only upstream baseline identity + licence + ASR identity
    upstream = _upstream_baseline_evidence(candidates)
    license_ev = _license_evidence(real["path"])
    asr = B.asr_identity()
    evidence = {
        "schema": "voice-tse-realtse-offline/evidence@1",
        "created_utc": B.now_utc(),
        "model_id": B.MODEL_ID,
        "source": {
            "repo": B.REAL_TSE_REPO,
            "revision": real["revision"],
            "files": real_files,
            "auxiliary": {
                "repo": B.WESPEAKER_REPO,
                "revision": wsp["revision"],
                "files": wsp_files,
            },
        },
        "bundle": {
            "url": B.BUNDLE_URL,
            "filename": B.BUNDLE_FILENAME,
            "sha256": B.BUNDLE_SHA256,
            "bytes": B.BUNDLE_BYTES,
            "publisher_digest": None,
            "publisher_digest_note":
                "Google Drive publishes no checksum or signature for this "
                "public bundle; the SHA-256 is computed from the downloaded "
                "archive and is a reproducibility pin, not an attestation.",
            "bundle_members": extracted["bundle_members"],
        },
        "checkpoint": {"id": "tfmap_context_100",
                       "members": extracted["members"]},
        "licenses": license_ev,
        "asr": asr,
        "upstream_comparison": upstream["identity"],
        "upstream_baseline_samples": upstream["samples"],
        "upstream_run_manifest_base": {
            "backends": upstream["run_manifest"].get("backends"),
            "threads": upstream["run_manifest"].get("threads"),
        },
    }
    B.write_json_private(os.path.join(rdir, "candidates_evidence.json"), evidence)

    # 7. dependency lock
    B.write_json_private(os.path.join(rdir, "deps.lock.json"),
                         _dependency_lock(r["deps"]))

    # 8. preregistration (BEFORE any scoring)
    prereg = {
        "schema": "voice-tse-realtse-offline/preregistration@1",
        "run_id": run_id,
        "created_utc": B.now_utc(),
        "frozen_manifest": {"sha256": B.FROZEN_MANIFEST_SHA256,
                            "schema": B.FROZEN_MANIFEST_SCHEMA,
                            "items": 5, "mixtures": 20,
                            "groups": {"user": 8, "corpus": 12},
                            "references": refs},
        "inputs": {
            "sample_rate": B.SAMPLE_RATE,
            "snr_levels_db": list(B.SNR_LEVELS_DB),
            "delay_samples": B.DELAY_SAMPLES,
            "output_norm": B.OUTPUT_NORM,
            "wavform_norm": B.WAVEFORM_NORM,
            "vad": B.VAD,
            "resample_rate": B.RESAMPLE_RATE,
            "dither": B.DITHER,
            "seed": B.SAMPLE_SEED,
            "enrollment": "explicit frozen window from the manifest; no "
                          "automatic enrollment / window search",
            "no_oracle_delay": True,
            "no_gain_fit": True,
            "resampling_semantics": "inputs are already 16 kHz mono 16-bit "
                                    "PCM; the model config resample_rate is "
                                    "16000, so no resampling is applied",
        },
        "model": {
            "id": B.MODEL_ID,
            "repo": B.REAL_TSE_REPO,
            "revision": B.REAL_TSE_REVISION,
            "api": B.MODEL_API,
            "config_sha256":
                B.CHECKPOINT_MEMBERS["tfmap_context_100/config.yaml"]["sha256"],
            "weights_sha256":
                B.CHECKPOINT_MEMBERS["tfmap_context_100/avg_model.pt"]["sha256"],
        },
        "upstream_baseline": upstream["identity"],
        "asr": asr,
        "budget": B.BUDGET,
        "benchmark": {
            "thread_counts": [1, 4],
            "trials_per_thread_count": B.BENCH_TRIALS,
            "infer_repeats_per_trial": B.BENCH_INFER_REPEATS,
            "clip": "first frozen sample (deterministic order), 16 kHz",
            "cold": "first model load in a fresh process",
            "warm": "second model load in the same fresh process",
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
        "schema": "voice-tse-realtse-offline/prepare@1",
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
    model_dir = os.path.join(r["weights"], "realtse", "tfmap_context_100")
    files = {}
    for key, rel in (("config", "config.yaml"), ("weights", "avg_model.pt")):
        p = os.path.join(model_dir, rel)
        if not os.path.isfile(p):
            raise B.ContractError(f"missing model asset: {p}")
        meta = B.CHECKPOINT_MEMBERS[f"tfmap_context_100/{rel}"]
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
            "schema": "voice-tse-realtse-offline/blocked@1",
            "stage": stage, "over": over, "created_utc": B.now_utc()})
        raise B.ContractError(f"resource budget exceeded at {stage}: {over}")
    return {"wall_seconds": round(wall, 3), "disk_bytes": disk,
            "max_rss_bytes": usage["max_rss_bytes"]}


def _sample_order(contract: dict):
    for item in contract["items"]:
        # preserve the manifest order (deterministic, preregistered)
        for mixture in item["mixtures"]:
            yield item, mixture


def _run_benchmarks(r: dict, rdir: str, first_sample: dict) -> dict:
    bench_dir = os.path.join(rdir, "benchmarks")
    B.ensure_dir(bench_dir)
    out = {"schema": "voice-tse-realtse-offline/benchmarks@1",
           "created_utc": B.now_utc(),
           "definition": {"cold": "first model load in a fresh process",
                          "warm": "second model load in the same process",
                          "trials_per_thread_count": B.BENCH_TRIALS,
                          "infer_repeats": B.BENCH_INFER_REPEATS},
           "per_threads": {"1": [], "4": []}}
    for threads in (1, 4):
        for trial in range(B.BENCH_TRIALS):
            path = os.path.join(bench_dir, f"threads-{threads}-trial-{trial + 1}.json")
            cmd = [sys.executable, os.path.join(SCRIPT_DIR, "backend.py"),
                   "--bench", "--threads", str(threads),
                   "--model-dir", os.path.join(
                       r["weights"], "realtse", "tfmap_context_100"),
                   "--repo", os.path.join(r["src"], "wesep-real-tse"),
                   "--wespeaker", os.path.join(r["src"], "wespeaker"),
                   "--mix", first_sample["mix_path"],
                   "--ref", first_sample["ref_copy"],
                   "--repeats", str(B.BENCH_INFER_REPEATS),
                   "--out", path]
            proc = subprocess.run(cmd, capture_output=True, text=True)
            if proc.returncode != 0:
                raise B.ContractError(
                    f"benchmark threads={threads} trial={trial} failed: "
                    f"{proc.stderr[-500:]}")
            rec = B.read_json(path)
            out["per_threads"][str(threads)].append(rec)
    B.write_json_private(os.path.join(bench_dir, "benchmarks.json"), out)
    return out


def _read_upstream_sample(backend: str, sid: str) -> dict:
    return B.read_json(os.path.join(B.UPSTREAM_RUN, backend, "samples",
                                    f"{sid}.json"))


def _baseline_pair(contract: dict, rdir: str, candidates: dict) -> dict:
    """Read-only pairing with the integrated WeSep / USEF / VoxLock results."""
    identity = B.verify_upstream_run()
    UB = B.load_upstream_backends()
    # rebuild components once per sample
    comps = {}
    contract_ref = {}
    for item, mixture in _sample_order(contract):
        sid = mixture["sample_id"]
        clean = B.read_wav_pcm16(
            os.path.join(B.ROUND1_ROOT, item["clean_path"]))["pcm"]
        mix = B.read_wav_pcm16(
            os.path.join(B.ROUND1_ROOT, mixture["mix_path"]))["pcm"]
        inter = B.read_wav_pcm16(mixture["interferer_path"])["pcm"]
        comps[sid] = B.load_upstream_backends().reconstruct_components(
            clean, mix, inter, {
                "peak_normalisation_gain": mixture["peak_normalisation_gain"],
                "interferer_gain": mixture["interferer_gain"],
                "interferer": {"window_start_sample":
                               mixture["interferer_window_start_sample"]}})
        contract_ref[sid] = (item, mixture)

    models = {}
    for backend in ("wesep", "usef"):
        cand = candidates["upstream_comparison"]["baselines"][backend]
        rows = {}
        for sid, (item, mixture) in contract_ref.items():
            rec = _read_upstream_sample(backend, sid)
            if rec.get("reused") is True:
                raise B.ContractError(f"upstream {backend} {sid}: reused marker")
            if rec["source_revision"] != cand["source_revision"]:
                raise B.ContractError(f"upstream {backend} {sid}: revision drift")
            if sorted(rec["weights_sha256"]) != sorted(cand["weights_sha256"]):
                raise B.ContractError(f"upstream {backend} {sid}: weight drift")
            npy = os.path.join(B.UPSTREAM_RUN, rec["output_npy"])
            if B.sha256_file(npy) != rec["output_npy_sha256"]:
                raise B.ContractError(f"upstream {backend} {sid}: npy drift")
            arr = B.read_npy(npy).astype("float64")
            native = rec["native_rate"]
            c = comps[sid]
            if native == B.SAMPLE_RATE:
                tgt, itr, mix = c["target"], c["interferer"], c["mix"]
            else:
                tgt = UB.downsample_16k_to_8k(c["target"])
                itr = UB.downsample_16k_to_8k(c["interferer"])
                mix = UB.downsample_16k_to_8k(c["mix"])
            n = min(arr.size, tgt.size, itr.size, mix.size)
            metrics = UB.score_arm(arr[:n], tgt[:n], itr[:n], mix[:n])
            bad = B.metrics_match(metrics, rec["metrics_native"])
            if bad:
                raise B.ContractError(
                    f"upstream {backend} {sid}: stored metrics do not "
                    f"re-derive: {bad}")
            rows[sid] = {
                "sample_id": sid, "item_id": item["item_id"],
                "group": item["group"], "snr_db": mixture["snr_db"],
                "native_rate": native, "npy_sha256": B.sha256_file(npy),
                "metrics": metrics, "reused": False,
            }
        models[backend] = rows

    vox_rec = B.read_json(os.path.join(B.UPSTREAM_RUN, "reused_voxlock.json"))
    vox_rows = {}
    for row in vox_rec["samples"]:
        sid = row["sample_id"]
        item, mixture = contract_ref[sid]
        sep_path = os.path.join(B.ROUND1_ROOT, mixture["separated_path"])
        if B.sha256_file(sep_path) != mixture["separated_sha256"]:
            raise B.ContractError(f"voxlock {sid}: separated wav drift")
        sep = B.pcm16_to_float(B.read_wav_pcm16(sep_path)["pcm"])
        c = comps[sid]
        n = min(sep.size, c["target"].size, c["interferer"].size, c["mix"].size)
        metrics = UB.score_arm(sep[:n], c["target"][:n],
                              c["interferer"][:n], c["mix"][:n])
        vox_rows[sid] = {
            "sample_id": sid, "item_id": item["item_id"],
            "group": item["group"], "snr_db": mixture["snr_db"],
            "native_rate": B.SAMPLE_RATE,
            "npy_sha256": mixture["separated_sha256"],
            "metrics": metrics, "reused": True,
        }
    models["voxlock"] = vox_rows

    ours = {}
    for sid, (item, mixture) in contract_ref.items():
        rec = B.read_json(os.path.join(rdir, "samples", f"{sid}.json"))
        ours[sid] = {"sample_id": sid, "item_id": item["item_id"],
                     "group": item["group"], "snr_db": mixture["snr_db"],
                     "native_rate": rec["native_rate"],
                     "metrics": rec["metrics"]}
    if len(ours) != 20:
        raise B.ContractError(f"our run has {len(ours)} samples, expected 20")

    def agg(rows):
        flat = [{"si_sdri_db": r["metrics"]["si_sdri_db"],
                 "group": r["group"], "snr_db": r["snr_db"]}
                for r in rows.values()]
        return {
            "overall": B.aggregate(flat, lambda r: "all"),
            "by_group": B.aggregate(flat, lambda r: r["group"]),
            "by_snr": B.aggregate(flat, lambda r: f"snr{r['snr_db']:+.0f}"),
        }

    paired = {}
    for backend in ("wesep", "usef", "voxlock"):
        rows = models[backend]
        if set(rows) != set(ours):
            raise B.ContractError(f"{backend}: sample-id set differs")
        deltas = {}
        for sid, o in ours.items():
            b = rows[sid]
            if (o["item_id"], o["snr_db"]) != (b["item_id"], b["snr_db"]):
                raise B.ContractError(f"{backend} {sid}: pairing mismatch")
            deltas[sid] = round(o["metrics"]["si_sdri_db"] -
                                b["metrics"]["si_sdri_db"], 6)
        paired[backend] = {
            "n": len(deltas),
            "delta_overall": round(sum(deltas.values()) / len(deltas), 6),
            "delta_by_group": {
                g: round(sum(deltas[sid] for sid in deltas
                              if ours[sid]["group"] == g) /
                          max(1, sum(1 for sid in deltas
                                     if ours[sid]["group"] == g)), 6)
                for g in (B.GROUP_USER, B.GROUP_CORPUS)},
            "delta_by_snr": {
                f"snr{k:+.0f}": round(
                    sum(deltas[sid] for sid in deltas
                        if ours[sid]["snr_db"] == k) /
                    max(1, sum(1 for sid in deltas
                               if ours[sid]["snr_db"] == k)), 6)
                for k in B.SNR_LEVELS_DB},
            "per_sample_delta_db": deltas,
        }

    return {
        "schema": "voice-tse-realtse-offline/baseline-paired@1",
        "created_utc": B.now_utc(),
        "upstream": identity,
        "baseline_identity": candidates["upstream_comparison"]["baselines"],
        "pairing": "same sample_id, item, explicit reference and SNR; 20/20 "
                   "paired; deltas are ours minus baseline SI-SDRi (dB)",
        "ours": {"n": len(ours), **agg(ours)},
        "baselines": {b: {"n": len(models[b]), **agg(models[b])}
                      for b in models},
        "paired_deltas": paired,
        "voxlock": {"reused": True, "read_only": True,
                    "origin": "voice-tse-round1 VoxLock separated outputs",
                    "note": "reused baseline, not re-run and not counted as a "
                            "new backend"},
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
    candidates = load_candidates()
    started = time.time()
    net = B.install_network_guard()
    if not net["self_test_blocked"]:
        raise B.ContractError("network guard self-test failed; refusing to run")

    assets = _verify_model_assets(r, prereg)
    sources = _verify_sources(r)
    upstream = B.verify_upstream_run()
    asr = B.asr_recognizer()
    host_start = B.host_state()

    run_manifest = {
        "schema": "voice-tse-realtse-offline/run@1",
        "run_id": run_id,
        "started_utc": B.now_utc(),
        "contract_sha256": contract["contract_sha256"],
        "budget": B.BUDGET,
        "threads": B.MAX_THREADS,
        "network_guard": net,
        "host_start": host_start,
        "model": {"id": B.MODEL_ID, "revision": B.REAL_TSE_REVISION,
                  "config_sha256": assets["config"]["sha256"],
                  "weights_sha256": assets["weights"]["sha256"]},
        "sources": sources,
        "upstream": upstream,
        "checkpoints": 0,
        "budget_readings": [],
    }

    # ---- model load (one serial load) ------------------------------------
    ext, load_receipt = B.load_model(
        assets["dir"], sources["wesep-real-tse"]["path"],
        sources["wespeaker"]["path"])
    load_receipt.update({
        "config_sha256": assets["config"]["sha256"],
        "weights_sha256": assets["weights"]["sha256"],
        "api": B.MODEL_API,
        "model_id": B.MODEL_ID,
    })
    run_manifest["load_receipt"] = load_receipt

    B.ensure_dir(os.path.join(rdir, "samples"))
    B.ensure_dir(os.path.join(rdir, "signals"))
    B.ensure_dir(os.path.join(rdir, "outputs"))
    clean_text_cache = {}
    first_sample = None

    for item, mixture in _sample_order(contract):
        sid = mixture["sample_id"]
        if first_sample is None:
            first_sample = {
                "mix_path": os.path.join(B.ROUND1_ROOT, mixture["mix_path"]),
                "ref_copy": os.path.join(
                    rdir, next(ref["copy_path"] for ref in contract["references"]
                               if ref["item_id"] == item["item_id"])),
            }
        rec_path = os.path.join(rdir, "samples", f"{sid}.json")
        sig_path = os.path.join(rdir, "signals", f"{sid}.npy")
        if os.path.isfile(rec_path) and os.path.isfile(sig_path):
            # resume: reuse a completed, hash-verified checkpoint
            rec = B.read_json(rec_path)
            if B.sha256_file(sig_path) == rec.get("output_npy_sha256"):
                run_manifest["checkpoints"] += 1
                continue
            raise B.ContractError(f"resume checkpoint tampered: {sid}")

        clean = B.read_wav_pcm16(
            os.path.join(B.ROUND1_ROOT, item["clean_path"]))["pcm"]
        mix_pcm = B.read_wav_pcm16(
            os.path.join(B.ROUND1_ROOT, mixture["mix_path"]))["pcm"]
        inter = B.read_wav_pcm16(mixture["interferer_path"])["pcm"]
        comps = B.load_upstream_backends().reconstruct_components(
            clean, mix_pcm, inter, {
                "peak_normalisation_gain": mixture["peak_normalisation_gain"],
                "interferer_gain": mixture["interferer_gain"],
                "interferer": {"window_start_sample":
                               mixture["interferer_window_start_sample"]}})
        ref_rel = next(ref["copy_path"] for ref in contract["references"]
                       if ref["item_id"] == item["item_id"])
        ref16 = B.read_wav_float16k(os.path.join(rdir, ref_rel))
        mix16 = comps["mix"]

        cpu_before = B.process_usage()
        t0 = time.time()
        output, prov = B.run_model(ext, mix16, ref16)
        wall = round(time.time() - t0, 6)
        cpu_after = B.process_usage()
        finite = bool(B.np.isfinite(output).all())
        if not finite or output.size == 0:
            raise B.ContractError(f"{sid}: non-finite/empty output")
        if float(B.np.max(B.np.abs(output))) > B.MAX_OUTPUT_ABS:
            raise B.ContractError(f"{sid}: output abs > {B.MAX_OUTPUT_ABS}")

        output32 = B.np.asarray(output, dtype=B.np.float32)
        B.write_npy_private(sig_path, output32)
        metrics = B.score_native(B.load_upstream_backends(), prov["native_rate"],
                                output32.astype("float64"), comps)
        # listening copy: 16 kHz peak-normalised, explicitly NOT the scored signal
        listen = output32.astype("float64")
        peak = float(B.np.max(B.np.abs(listen))) or 1.0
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
            "clean_asr": clean_text,
            "output_asr": out_text,
            "unit": item.get("unit"),
            **B.text_agreement(clean_text, out_text, item.get("unit")),
            "reference_full_transcript": item.get("reference"),
            "reference_source": item.get("reference_source"),
            "same_crop_ground_truth_available": False,
            "note": B.ASR_NOTE,
        }

        rec = {
            "schema": "voice-tse-realtse-offline/sample@1",
            "backend": B.MODEL_ID,
            "model_id": B.MODEL_ID,
            "sample_id": sid,
            "item_id": item["item_id"],
            "group": item["group"],
            "language": item.get("language"),
            "snr_db": mixture["snr_db"],
            "source_revision": B.REAL_TSE_REVISION,
            "api": prov["api"],
            "enrollment_mode": prov["enrollment_mode"],
            "enrollment_auto": False,
            "reference_window_start_sample":
                next(ref["window_start_sample"] for ref in contract["references"]
                     if ref["item_id"] == item["item_id"]),
            "reference_sha256": next(
                ref["sample_sha256"] for ref in contract["references"]
                if ref["item_id"] == item["item_id"]),
            "mixture_sha256": mixture["mix_sha256"],
            "config_sha256": assets["config"]["sha256"],
            "weights_sha256": [assets["weights"]["sha256"]],
            "delay_samples": prov["delay_samples"],
            "seed": prov["seed"],
            "dither": prov["dither"],
            "normalization": {"output_norm": False,
                              "wavform_norm": True,
                              "gain_fit": False,
                              "peak_normalisation_of_scored_signal": False},
            "native_rate": prov["native_rate"],
            "resample_rate": prov["resample_rate"],
            "length": int(output32.size),
            "finite": finite,
            "max_abs": round(float(B.np.max(B.np.abs(output32))), 6),
            "output_npy": os.path.relpath(sig_path, rdir),
            "output_npy_sha256": B.sha256_file(sig_path),
            "float32_output_sha256": B.float32_array_hash(output32),
            "listening_wav": os.path.relpath(wav_path, rdir),
            "listening_wav_sha256": B.sha256_file(wav_path),
            "mix_input_sha256": B.float32_array_hash(mix16.astype("float32")),
            "reference_input_sha256":
                B.float32_array_hash(ref16.astype("float32")),
            "metrics": metrics,
            "infer_seconds": wall,
            "cpu_user_seconds": round(
                cpu_after["cpu_user_seconds"] - cpu_before["cpu_user_seconds"], 6),
            "cpu_system_seconds": round(
                cpu_after["cpu_system_seconds"] - cpu_before["cpu_system_seconds"], 6),
            "load_receipt": load_receipt,
            "asr_proxy": asr_proxy,
            "reused": False,
        }
        if wall > B.BUDGET["per_clip_seconds"]:
            raise B.ContractError(
                f"{sid}: inference {wall}s exceeds per-clip budget")
        B.write_json_private(rec_path, rec)
        run_manifest["checkpoints"] += 1
        run_manifest["budget_readings"].append(
            _enforce_budget(rdir, started, sid))

    if run_manifest["checkpoints"] < 20:
        raise B.ContractError("not all 20 samples produced a checkpoint")

    # ---- benchmarks (fresh processes; cold/warm; 1 and 4 threads) ---------
    benchmarks = _run_benchmarks(r, rdir, first_sample)
    B.validate_benchmarks(benchmarks)
    run_manifest["benchmarks"] = {
        "path": "benchmarks/benchmarks.json",
        "per_threads": {k: len(v) for k, v in benchmarks["per_threads"].items()},
    }

    # ---- read-only baseline pairing --------------------------------------
    paired = _baseline_pair(contract, rdir, candidates)
    B.write_json_private(os.path.join(rdir, "baseline_paired.json"), paired)

    # ---- summary ----------------------------------------------------------
    rows = [B.read_json(os.path.join(rdir, "samples", f))
            for f in sorted(os.listdir(os.path.join(rdir, "samples")))
            if f.endswith(".json")]
    flat = [{"si_sdri_db": rec["metrics"]["si_sdri_db"],
             "group": rec["group"], "snr_db": rec["snr_db"]} for rec in rows]
    summary = {
        "schema": "voice-tse-realtse-offline/summary@1",
        "run_id": run_id,
        "created_utc": B.now_utc(),
        "model": {"id": B.MODEL_ID, "revision": B.REAL_TSE_REVISION,
                  "config_sha256": assets["config"]["sha256"],
                  "weights_sha256": assets["weights"]["sha256"]},
        "counts": {"overall": len(flat),
                   "user": sum(1 for r in flat if r["group"] == B.GROUP_USER),
                   "corpus": sum(1 for r in flat
                                 if r["group"] == B.GROUP_CORPUS)},
        "per_model": {
            B.MODEL_ID: {
                "overall": B.aggregate(flat, lambda r: "all"),
                "by_group": B.aggregate(flat, lambda r: r["group"]),
                "by_snr": B.aggregate(flat,
                                      lambda r: f"snr{r['snr_db']:+.0f}"),
            },
            **{b: paired["baselines"][b] for b in paired["baselines"]},
        },
        "paired_deltas": paired["paired_deltas"],
        "rtf": {
            "whole_file_inference_only": True,
            "streaming_guarantee": False,
            "note": "whole-file RTF is not a real-time streaming guarantee",
            "per_sample_infer_seconds": {
                rec["sample_id"]: rec["infer_seconds"] for rec in rows},
        },
        "disclosures": {
            "snr_is_not_pure_dose_response": True,
            "different_interferers_per_snr": True,
            "no_target_absent_arm": True,
            "not_exhaustive_global_sota": True,
            "asr_metric": B.ASR_NOTE,
            "same_crop_ground_truth_available": False,
            "quality_win_or_loss_is_not_an_admission_gate": True,
            "baselines_reused_read_only": ["wesep", "usef", "voxlock"],
            "old_full_transcript_cer_wer_reported_as_truth": False,
        },
    }
    B.write_json_private(os.path.join(rdir, "summary.json"), summary)

    B.write_json_private(os.path.join(rdir, "listening_guide.md"),
                         {"note": "private listening guide",
                          "scored_signal": "signals/*.npy (float32, 16 kHz)",
                          "listening_copy": "outputs/*.wav (peak-normalised, "
                                            "NOT the scored signal)"})
    run_manifest["finished_utc"] = B.now_utc()
    run_manifest["wall_seconds"] = round(time.time() - started, 6)
    run_manifest["host_end"] = B.host_state()
    run_manifest["process"] = B.process_usage()
    run_manifest["disk_bytes"] = B.dir_bytes(rdir)
    B.write_json_private(os.path.join(rdir, "run_manifest.json"), run_manifest)

    # ---- hash manifest of every artifact in the run ----------------------
    files = {}
    for dp, _d, fs in os.walk(rdir):
        for f in sorted(fs):
            if f == "hash_manifest.json":
                continue
            p = os.path.join(dp, f)
            files[os.path.relpath(p, rdir)] = {
                "sha256": B.sha256_file(p), "bytes": os.path.getsize(p)}
    B.write_json_private(os.path.join(rdir, "hash_manifest.json"), {
        "schema": "voice-tse-realtse-offline/hashes@1", "files": files})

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
        "--require-real-full-run", "--check-scoring", "--check-baseline",
        "--check-execution", "--check-private", "--check-readonly",
        "--check-no-audio-in-repo",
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
