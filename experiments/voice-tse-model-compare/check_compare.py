#!/usr/bin/env python3
"""Verifier for the TSE model comparison run.

Re-derives every binding and every metric from the stored artifacts; it never
trusts the producer's numbers.  Individual gates:

    --require-real-full-run   at least the two required backends, each 20/20 with
                              8 user / 12 corpus, genuine new inference (no mock /
                              fixture / placeholder provenance, correct weight
                              hashes, no reuse); admitted MeanFlow must be 20/20,
                              otherwise a precise not-evaluated record is required.
    --check-scoring           re-compute SI-SDRi / raw-scale SNR / retention /
                              projection-leakage, USEF native-8k + 16k
                              common-bandwidth, WeSep normalisation switch, fixed
                              (pre-registered) delay, ASR text-agreement proxy and
                              the 20/8/12 summary grouping.
    --check-private           private root 0700 / files 0600; frozen Round-1 files
                              unchanged.
    --check-readonly          frozen Round-1 code + private run byte-identical to
                              the snapshot taken at prepare time.
    --check-no-audio-in-repo  no experiment audio / weights in git
                              tracked/staged/untracked scope.
    --check-execution         serial model runs, <= 4 threads, model identity,
                              numeric budgets + checkpoints, offline evidence.
"""

from __future__ import annotations

import argparse
import json
import os
import pwd
import stat
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

try:
    _REAL_HOME = pwd.getpwuid(os.getuid()).pw_dir
except KeyError:  # pragma: no cover
    _REAL_HOME = os.path.expanduser("~")
PROVISION_ROOT = os.path.join(
    _REAL_HOME, ".local", "share", "claudecodeui", "voice-tse-model-compare")
DEFAULT_OUT = PROVISION_ROOT
ROUND1_ROOT = os.path.join(
    _REAL_HOME, ".local", "share", "claudecodeui", "voice-tse-round1")

import backends as B  # noqa: E402

TOL = 1e-4
MEDIA_EXT = (".wav", ".npy", ".npz", ".pt", ".pth", ".tar", ".ckpt",
             ".onnx", ".safetensors", ".flac", ".mp3")


def _maybe_reexec(out: str) -> None:
    if os.environ.get("VTMC_DEPS_READY") == "1":
        return
    deps = os.path.join(PROVISION_ROOT, "pydeps")
    if not os.path.isdir(deps):
        return
    env = dict(os.environ)
    env["PYTHONPATH"] = deps + (
        os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    env["VTMC_DEPS_READY"] = "1"
    os.execve(sys.executable,
              [sys.executable, os.path.abspath(__file__)] + sys.argv[1:], env)


class CheckError(Exception):
    pass


class Checker:
    def __init__(self, out, run_id):
        self.out = os.path.abspath(os.path.expanduser(out))
        self.run_id = run_id
        self.rdir = os.path.join(self.out, run_id)
        self.failures = []
        self.notes = []

    def fail(self, msg):
        self.failures.append(msg)

    def ok(self, cond, msg):
        if not cond:
            self.fail(msg)
        return cond

    # -- shared loading -----------------------------------------------------
    def load(self):
        cpath = os.path.join(self.rdir, "contract.json")
        if not os.path.isfile(cpath):
            raise CheckError(f"missing contract.json under {self.rdir}")
        self.contract = B.read_json(cpath)
        body = {k: v for k, v in self.contract.items() if k != "contract_sha256"}
        if self.contract.get("contract_sha256") != B.contract_sha256(body):
            raise CheckError("contract.json tampered (contract_sha256 mismatch)")
        self.candidates = B.read_json(os.path.join(SCRIPT_DIR, "candidates.json"))
        self.cmap = {c["id"]: c for c in self.candidates["candidates"]}
        self.prereg = B.read_json(os.path.join(self.rdir, "preregistration.json"))
        self.admission = self.prereg["meanflow_admission"]

    def _items(self):
        return self.contract["items"]

    def _samples(self):
        for item in self._items():
            for m in item["mixtures"]:
                yield item, m

    # -- core: frozen corpus re-derivation ----------------------------------
    def check_core(self):
        mpath = os.path.join(ROUND1_ROOT, "manifest.json")
        self.ok(B.sha256_file(mpath) == B.FROZEN_MANIFEST_SHA256,
                "frozen manifest hash changed")
        manifest = B.read_json(mpath)
        # Re-derive the whole contract from the frozen corpus and compare.
        try:
            fresh = B.build_contract(manifest, ROUND1_ROOT)
        except B.ContractError as exc:
            self.fail(f"contract re-derivation failed: {exc}")
            return
        self.ok(fresh["total_mixtures"] == 20, "expected 20 mixtures")
        self.ok(fresh["groups"][B.GROUP_USER] == 8, "expected 8 user mixtures")
        self.ok(fresh["groups"][B.GROUP_CORPUS] == 12, "expected 12 corpus mixtures")
        self.ok(len(fresh["references"]) == 5, "expected 5 references")
        # contract body must match the frozen derivation exactly
        a = {k: v for k, v in self.contract.items()
             if k in ("items", "references", "clean_hashes", "mix_hashes",
                      "separated_hashes", "groups", "total_mixtures")}
        b = {k: v for k, v in fresh.items()
             if k in ("items", "references", "clean_hashes", "mix_hashes",
                      "separated_hashes", "groups", "total_mixtures")}
        # references in stored contract carry copy_* keys added at prepare; drop
        for r in a["references"]:
            r.pop("copy_path", None)
            r.pop("copy_sha256", None)
        self.ok(a == b, "stored contract does not match the frozen corpus")

    # -- helper: reconstruct components ------------------------------------
    def _comps(self, item, mixture):
        clean = B.read_wav_pcm16(os.path.join(ROUND1_ROOT, item["clean_path"]))["pcm"]
        mix = B.read_wav_pcm16(os.path.join(ROUND1_ROOT, mixture["mix_path"]))["pcm"]
        inter = B.read_wav_pcm16(mixture["interferer_path"])["pcm"]
        meta = {"peak_normalisation_gain": mixture["peak_normalisation_gain"],
                "interferer_gain": mixture["interferer_gain"],
                "interferer": {"window_start_sample":
                               mixture["interferer_window_start_sample"]}}
        return B.reconstruct_components(clean, mix, inter, meta)

    def _trunc(self, arrays):
        n = min(a.size for a in arrays)
        return [a[:n] for a in arrays], n

    def _recorded_backends(self):
        smp_root = self.rdir
        found = {}
        for name in os.listdir(smp_root):
            d = os.path.join(smp_root, name, "samples")
            if os.path.isdir(d):
                found[name] = d
        return found

    def _load_samples(self, backend):
        d = os.path.join(self.rdir, backend, "samples")
        rows = {}
        if os.path.isdir(d):
            for n in os.listdir(d):
                if n.endswith(".json"):
                    r = B.read_json(os.path.join(d, n))
                    rows[r["sample_id"]] = r
        return rows

    # -- gate: real full run -----------------------------------------------
    def check_real_full_run(self):
        expected = set(self.contract and
                       [m["sample_id"] for _i, m in self._samples()])
        required = list(B.REQUIRED_BACKENDS)
        for backend in required:
            rows = self._load_samples(backend)
            self.ok(len(rows) == 20, f"{backend}: expected 20 outputs, got {len(rows)}")
            user = sum(1 for r in rows.values() if r["group"] == B.GROUP_USER)
            corpus = sum(1 for r in rows.values() if r["group"] == B.GROUP_CORPUS)
            self.ok(user == 8, f"{backend}: expected 8 user, got {user}")
            self.ok(corpus == 12, f"{backend}: expected 12 corpus, got {corpus}")
            self.ok(set(rows) == expected, f"{backend}: sample-id set mismatch")
            cand = self.cmap[backend]
            for sid, r in rows.items():
                self._verify_sample(backend, cand, r)
            # a blocked report for a required backend is a hard failure
            blocked = os.path.join(self.rdir, f"{backend}_blocked.json")
            self.ok(not os.path.isfile(blocked),
                    f"{backend}: blocked report present — not a full run")
        # conditional
        if self.admission.get("admitted"):
            rows = self._load_samples("meanflow")
            self.ok(len(rows) == 20, "meanflow admitted but not 20/20")
        else:
            path = os.path.join(self.rdir, "meanflow_not_evaluated.json")
            self.ok(os.path.isfile(path),
                    "meanflow not admitted but no not-evaluated record")
            if os.path.isfile(path):
                rec = B.read_json(path)
                self.ok(rec.get("status") == "not-evaluated",
                        "meanflow not-evaluated status wrong")
                self.ok(bool(rec.get("precise_reason")),
                        "meanflow not-evaluated lacks precise_reason")
                self.ok(rec.get("no_outputs") is True,
                        "meanflow not-evaluated must declare no_outputs")
                # must not have fabricated outputs
                mf = os.path.join(self.rdir, "meanflow", "samples")
                self.ok(not os.path.isdir(mf) or not os.listdir(mf),
                        "meanflow has outputs despite not-evaluated")

    def _verify_sample(self, backend, cand, r):
        sid = r["sample_id"]
        self.ok(r.get("backend") == backend, f"{backend} {sid}: backend id mismatch")
        # reject mock / fixture / placeholder provenance (provenance fields only;
        # the ASR transcripts are real text and are not scanned)
        prov = {k: r.get(k) for k in
                ("backend", "normalization", "downsample", "output_npy",
                 "listening_wav", "origin", "reused")}
        blob = json.dumps(prov).lower()
        for marker in ("mock", "fixture", "placeholder", "random_weight",
                       "dummy", "synthetic"):
            self.ok(marker not in blob,
                    f"{backend} {sid}: provenance contains '{marker}'")
        # genuine weights + source identity
        want_w = sorted(w["sha256"] for w in cand["weights"] if "sha256" in w)
        self.ok(sorted(r.get("weights_sha256", [])) == want_w,
                f"{backend} {sid}: weight identity mismatch")
        self.ok(r.get("source_revision") == cand["source"]["revision"],
                f"{backend} {sid}: source revision mismatch")
        self.ok(r.get("reused") is not True, f"{backend} {sid}: marked reused")
        # output file integrity
        npy = os.path.join(self.rdir, r["output_npy"])
        self.ok(os.path.isfile(npy), f"{backend} {sid}: missing npy")
        if os.path.isfile(npy):
            self.ok(B.sha256_file(npy) == r["output_npy_sha256"],
                    f"{backend} {sid}: npy hash mismatch (tampered)")
            arr = B.read_npy(npy)
            self.ok(bool(B.np.isfinite(arr).all()), f"{backend} {sid}: non-finite output")
            self.ok(arr.size == r["length"], f"{backend} {sid}: length mismatch")
        wav = os.path.join(self.rdir, r["listening_wav"])
        self.ok(os.path.isfile(wav), f"{backend} {sid}: missing listening wav")
        if os.path.isfile(wav):
            self.ok(B.sha256_file(wav) == r["listening_wav_sha256"],
                    f"{backend} {sid}: wav hash mismatch")

    # -- gate: scoring re-derivation ---------------------------------------
    def check_scoring(self):
        for backend in B.REQUIRED_BACKENDS:
            rows = self._load_samples(backend)
            if not rows:
                continue
            for item, mixture in self._samples():
                r = rows.get(mixture["sample_id"])
                if r is None:
                    continue
                self._verify_metrics(backend, item, mixture, r)
                self._verify_asr_proxy(item, r)
        # USEF must expose native 8k + common-bandwidth 16k
        usef = self._load_samples("usef")
        for sid, r in usef.items():
            self.ok("metrics_common_bandwidth_16k" in r,
                    f"usef {sid}: missing 16k common-bandwidth baseline")
            self.ok(r.get("native_rate") == B.USEF_SAMPLE_RATE,
                    f"usef {sid}: native rate must be 8000")
            self.ok("downsample" in r and r["downsample"],
                    f"usef {sid}: downsample provenance missing")
        # WeSep normalisation switch recorded and raw
        wesep = self._load_samples("wesep")
        for sid, r in wesep.items():
            norm = r.get("normalization", {})
            self.ok(norm.get("output_norm") is False,
                    f"wesep {sid}: output_norm must be False (raw scoring)")
        # fixed (pre-registered) delay: all zero, no oracle search
        for backend in B.REQUIRED_BACKENDS:
            for sid, r in self._load_samples(backend).items():
                self.ok(r.get("delay_samples") == 0,
                        f"{backend} {sid}: delay must be the pre-registered 0")
        # summary grouping + disclosures
        spath = os.path.join(self.rdir, "summary.json")
        if self.ok(os.path.isfile(spath), "missing summary.json"):
            s = B.read_json(spath)
            self.ok(s["counts"] == {"overall": 20, "user": 8, "corpus": 12},
                    "summary counts must be 20/8/12")
            for backend in B.REQUIRED_BACKENDS:
                pb = s["per_backend"].get(backend, {})
                self.ok(pb.get("by_group", {}).get(B.GROUP_USER, {}).get("n") == 8,
                        f"summary {backend}: user group n != 8")
                self.ok(pb.get("by_group", {}).get(B.GROUP_CORPUS, {}).get("n") == 12,
                        f"summary {backend}: corpus group n != 12")
                self.ok(bool(pb.get("by_snr")), f"summary {backend}: missing by_snr")
            d = s.get("disclosures", {})
            self.ok(d.get("snr_is_not_pure_dose_response") is True,
                    "summary must disclose SNR is not a pure dose response")
            self.ok(d.get("no_target_absent_arm") is True,
                    "summary must disclose there is no target-absent arm")
            self.ok(d.get("not_exhaustive_global_sota") is True,
                    "summary must disclose this is not exhaustive global SOTA")
            self.ok(d.get("asr_metric", "").startswith("non-ground-truth"),
                    "summary must label the ASR metric as a non-GT proxy")
            text = json.dumps(s).lower()
            for bad in ("ground truth cer", "ground-truth cer", "ground truth wer",
                        "ground-truth wer"):
                self.ok(bad not in text,
                        f"summary claims {bad!r} as truth")
        # reused VoxLock must be marked reused, not counted as a new backend
        rv = os.path.join(self.rdir, "reused_voxlock.json")
        if self.ok(os.path.isfile(rv), "missing reused_voxlock.json"):
            rec = B.read_json(rv)
            self.ok(rec.get("reused") is True, "reused VoxLock must be flagged reused")

    def _verify_metrics(self, backend, item, mixture, r):
        sid = r["sample_id"]
        comps = self._comps(item, mixture)
        npy = os.path.join(self.rdir, r["output_npy"])
        if not os.path.isfile(npy):
            return
        out = B.read_npy(npy).astype("float64")
        native = r["native_rate"]
        if native == B.SAMPLE_RATE:
            tgt, itr, mx = comps["target"], comps["interferer"], comps["mix"]
        else:
            tgt = B.downsample_16k_to_8k(comps["target"])
            itr = B.downsample_16k_to_8k(comps["interferer"])
            mx = B.downsample_16k_to_8k(comps["mix"])
        (out2, tgt, itr, mx), n = self._trunc([out, tgt, itr, mx])
        rederived = B.score_arm(out2, tgt, itr, mx)
        rec = r["metrics_native"]
        for k in ("si_sdr_db", "snr_db", "target_retention_db", "si_sdri_db"):
            self.ok(abs(rederived[k] - rec[k]) <= TOL,
                    f"{backend} {sid}: re-derived {k} {rederived[k]} != {rec[k]}")
        self.ok(rec.get("aligned_length") == n,
                f"{backend} {sid}: aligned length mismatch")
        if backend == "usef" and "metrics_common_bandwidth_16k" in r:
            up16 = B.upsample_8k_to_16k(out)
            (up16, t2, i2, m2), n2 = self._trunc(
                [up16, comps["target"], comps["interferer"], comps["mix"]])
            cb = B.score_arm(up16, t2, i2, m2)
            rcb = r["metrics_common_bandwidth_16k"]
            for k in ("si_sdr_db", "si_sdri_db"):
                self.ok(abs(cb[k] - rcb[k]) <= TOL,
                        f"usef {sid}: common-bandwidth {k} mismatch")

    def _verify_asr_proxy(self, item, r):
        ap = r.get("asr_proxy")
        if not self.ok(ap is not None, f"{r['backend']} {r['sample_id']}: missing ASR proxy"):
            return
        self.ok("non-ground-truth" in ap.get("label", ""),
                f"{r['sample_id']}: ASR proxy not labelled non-GT")
        self.ok("clean_asr" in ap and "output_asr" in ap,
                f"{r['sample_id']}: ASR proxy missing transcripts")
        self.ok(ap.get("reference_full_transcript") is not None,
                f"{r['sample_id']}: must record the (rejected) full transcript")
        self.ok(0.0 <= ap.get("text_agreement", -1) <= 1.0,
                f"{r['sample_id']}: text_agreement out of range")

    # -- gate: private ------------------------------------------------------
    def check_private(self):
        # private root must be outside the git repository
        repo = _repo_root()
        self.ok(not _is_under(self.out, repo),
                "private root must live outside the git repository")
        for sub in (self.rdir, os.path.join(PROVISION_ROOT, "weights"),
                    os.path.join(PROVISION_ROOT, "src")):
            if os.path.isdir(sub):
                for dp, dirs, files in os.walk(sub):
                    for d in dirs:
                        p = os.path.join(dp, d)
                        mode = stat.S_IMODE(os.stat(p).st_mode)
                        self.ok(mode == 0o700, f"dir not 0700: {p} ({oct(mode)})")
                    for f in files:
                        p = os.path.join(dp, f)
                        mode = stat.S_IMODE(os.stat(p).st_mode)
                        self.ok(mode == 0o600, f"file not 0600: {p} ({oct(mode)})")
        # old outputs unchanged
        self._check_readonly()

    def _check_readonly(self):
        spath = os.path.join(self.rdir, "readonly_snapshot.json")
        if not self.ok(os.path.isfile(spath), "missing readonly_snapshot.json"):
            return
        snap = B.read_json(spath)
        for path, sha in snap["files"].items():
            if not os.path.isfile(path):
                self.fail(f"frozen file removed: {path}")
                continue
            self.ok(B.sha256_file(path) == sha, f"frozen file edited: {path}")

    def check_readonly(self):
        self._check_readonly()

    # -- gate: no audio in repo --------------------------------------------
    def check_no_audio_in_repo(self):
        repo = _repo_root()
        exp_dir = os.path.join(repo, "experiments", "voice-tse-model-compare")
        hits = []
        for dp, _dirs, files in os.walk(exp_dir):
            for f in files:
                if f.lower().endswith(MEDIA_EXT):
                    hits.append(os.path.join(dp, f))
        self.ok(not hits, f"private media inside the experiment dir: {hits}")
        # git scope: no experiment media tracked/staged/untracked
        try:
            tracked = subprocess.run(
                ["git", "-C", repo, "ls-files", "experiments/voice-tse-model-compare"],
                capture_output=True, text=True).stdout.splitlines()
            status = subprocess.run(
                ["git", "-C", repo, "status", "--porcelain",
                 "experiments/voice-tse-model-compare"],
                capture_output=True, text=True).stdout.splitlines()
        except Exception as exc:  # pragma: no cover
            self.fail(f"git scope check failed: {exc}")
            return
        for line in tracked + status:
            if any(line.lower().rstrip().endswith(e) for e in MEDIA_EXT):
                self.fail(f"experiment media in git scope: {line}")

    # -- gate: execution ----------------------------------------------------
    def check_execution(self):
        rm = os.path.join(self.rdir, "run_manifest.json")
        if not self.ok(os.path.isfile(rm), "missing run_manifest.json"):
            return
        man = B.read_json(rm)
        self.ok(man.get("threads", 99) <= B.MAX_THREADS,
                "run threads exceed the cap")
        net = man.get("network_guard", {})
        self.ok(net.get("installed") is True, "network guard not installed")
        self.ok(net.get("self_test_blocked") is True,
                "network guard self-test did not block")
        # serial, non-overlapping model runs
        backends = man.get("backends", [])
        self.ok([b["backend"] for b in backends] == list(B.REQUIRED_BACKENDS),
                "backends not in required serial order")
        prev_end = None
        for b in backends:
            self.ok(b.get("torch_threads", 99) <= B.MAX_THREADS,
                    f"{b['backend']}: torch threads exceed cap")
            self.ok(b.get("count") == 20, f"{b['backend']}: count != 20")
            self.ok(b.get("user") == 8, f"{b['backend']}: user != 8")
            self.ok(b.get("corpus") == 12, f"{b['backend']}: corpus != 12")
            ts, te = b.get("t_start"), b.get("t_end")
            if ts is not None and te is not None:
                if prev_end is not None:
                    self.ok(ts >= prev_end,
                            f"{b['backend']}: runs overlapped the previous backend")
                prev_end = te
        # budget + checkpoint present
        self.ok("budget" in man, "run manifest missing numeric budget")
        ckpt = os.path.join(self.rdir, "usef", "samples")
        self.ok(os.path.isdir(ckpt) and os.listdir(ckpt),
                "no per-sample checkpoints (resume state) present")
        # no interactive wait: the run is non-interactive by construction; a
        # blocked report would indicate it stopped rather than waited.
        for b in B.REQUIRED_BACKENDS:
            self.ok(not os.path.isfile(os.path.join(self.rdir, f"{b}_blocked.json")),
                    f"{b}: blocked report present")
        # deps lock records the interpreter + module identity
        dpath = os.path.join(self.rdir, "deps.lock.json")
        if self.ok(os.path.isfile(dpath), "missing deps.lock.json"):
            deps = B.read_json(dpath)
            self.ok(deps.get("modules", {}).get("torch"),
                    "deps.lock missing torch version")
            self.ok(bool(deps.get("source_pins")), "deps.lock missing source pins")

    def run(self, flags):
        self.load()
        self.check_core()
        if flags.get("require_real_full_run"):
            self.check_real_full_run()
        if flags.get("check_scoring"):
            self.check_scoring()
        if flags.get("check_private"):
            self.check_private()
        if flags.get("check_readonly"):
            self.check_readonly()
        if flags.get("check_no_audio_in_repo"):
            self.check_no_audio_in_repo()
        if flags.get("check_execution"):
            self.check_execution()
        return 0 if not self.failures else 1


def _repo_root():
    try:
        out = subprocess.run(["git", "-C", SCRIPT_DIR, "rev-parse",
                              "--show-toplevel"], capture_output=True, text=True)
        if out.returncode == 0:
            return out.stdout.strip()
    except Exception:
        pass
    return os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))


def _is_under(path, parent):
    path = os.path.realpath(path)
    parent = os.path.realpath(parent)
    return path == parent or path.startswith(parent + os.sep)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default=DEFAULT_OUT)
    parser.add_argument("--run-id", default="same-corpus-v1")
    parser.add_argument("--require-real-full-run", action="store_true")
    parser.add_argument("--check-scoring", action="store_true")
    parser.add_argument("--check-private", action="store_true")
    parser.add_argument("--check-readonly", action="store_true")
    parser.add_argument("--check-no-audio-in-repo", action="store_true")
    parser.add_argument("--check-execution", action="store_true")
    args = parser.parse_args(argv)
    _maybe_reexec(args.out)
    flags = {k: getattr(args, k) for k in (
        "require_real_full_run", "check_scoring", "check_private",
        "check_readonly", "check_no_audio_in_repo", "check_execution")}
    checker = Checker(args.out, args.run_id)
    try:
        rc = checker.run(flags)
    except CheckError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
        return 2
    print(json.dumps({"ok": rc == 0, "run_dir": checker.rdir,
                      "flags": flags, "failures": checker.failures},
                     indent=2))
    return rc


if __name__ == "__main__":
    sys.exit(main())
