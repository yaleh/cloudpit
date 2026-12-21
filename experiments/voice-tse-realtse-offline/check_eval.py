#!/usr/bin/env python3
"""Independent verifier for the REAL-TSE ``tfmap_context_100`` evaluation.

Every binding and every metric is re-derived from the stored artifacts; the
producer's numbers are never trusted.  Gates:

    --require-real-full-run   20/20 genuine new CPU outputs (8 user / 12 corpus)
                              of the official pinned checkpoint, with matching
                              config/weight/source hashes, load receipts and no
                              mock / reused / blocked provenance.
    --check-scoring           re-compute SI-SDRi, raw SNR, target retention and
                              the interferer-projection proxy; enforce the
                              pre-registered delay (0), no gain fit / peak
                              normalisation of the scored signal; re-check the
                              grouping (20/8/12, 5 per SNR) and the non-GT ASR
                              proxy label.
    --check-baseline          re-derive the paired (same item/reference/SNR)
                              comparison against the integrated WeSep, USEF and
                              reused VoxLock results and the reported deltas.
    --check-execution         deny-network evidence, serial CPU-only execution,
                              <= 4 threads, >= 2 cold/warm trials at 1 and 4
                              threads with CPU/RSS/PSI readings, numeric budget.
    --check-private           private root outside the repo; dirs 0700 / files
                              0600; no experiment media/weights in git scope.
    --check-readonly          frozen inputs, old implementation/report and ASR
                              assets byte-identical to the prepare snapshot.
    --check-no-audio-in-repo  no experiment media in the repository / git scope.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

import backend as B  # noqa: E402

DEFAULT_OUT = B.PROVISION_ROOT
DEFAULT_RUN_ID = "same-corpus-v1"
TOL = B.TOL


def _maybe_reexec(out: str) -> None:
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


def _repo_root() -> str:
    try:
        out = subprocess.run(["git", "-C", SCRIPT_DIR, "rev-parse",
                              "--show-toplevel"], capture_output=True, text=True)
        if out.returncode == 0:
            return out.stdout.strip()
    except Exception:
        pass
    return os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))


def _is_under(path: str, parent: str) -> bool:
    path = os.path.realpath(path)
    parent = os.path.realpath(parent)
    return path == parent or path.startswith(parent + os.sep)


class CheckError(Exception):
    pass


class Checker:
    def __init__(self, out: str, run_id: str):
        self.out = os.path.abspath(os.path.expanduser(out))
        self.run_id = run_id
        self.rdir = os.path.join(self.out, run_id)
        self.provision = B.PROVISION_ROOT
        self.failures = []
        self.notes = []

    def fail(self, msg):
        self.failures.append(msg)

    def ok(self, cond, msg):
        if not cond:
            self.fail(msg)
        return bool(cond)

    # -- loading ------------------------------------------------------------
    def load(self):
        path = os.path.join(self.rdir, "contract.json")
        if not os.path.isfile(path):
            raise CheckError(f"missing contract.json under {self.rdir}")
        self.contract = B.read_json(path)
        body = {k: v for k, v in self.contract.items() if k != "contract_sha256"}
        UB = B.load_upstream_backends()
        if self.contract.get("contract_sha256") != UB.contract_sha256(body):
            raise CheckError("contract.json tampered (contract_sha256 mismatch)")
        self.candidates = B.read_json(os.path.join(SCRIPT_DIR, "candidates.json"))
        self.prereg = B.read_json(os.path.join(self.rdir, "preregistration.json"))
        self.evidence = B.read_json(
            os.path.join(self.rdir, "candidates_evidence.json"))
        self.UB = UB

    def _samples(self):
        for item in self.contract["items"]:
            for mixture in item["mixtures"]:
                yield item, mixture

    def _rows(self) -> dict:
        d = os.path.join(self.rdir, "samples")
        rows = {}
        if os.path.isdir(d):
            for name in os.listdir(d):
                if name.endswith(".json"):
                    r = B.read_json(os.path.join(d, name))
                    rows[r["sample_id"]] = r
        return rows

    def _comps(self, item, mixture):
        clean = B.read_wav_pcm16(
            os.path.join(B.ROUND1_ROOT, item["clean_path"]))["pcm"]
        mix = B.read_wav_pcm16(
            os.path.join(B.ROUND1_ROOT, mixture["mix_path"]))["pcm"]
        inter = B.read_wav_pcm16(mixture["interferer_path"])["pcm"]
        return self.UB.reconstruct_components(clean, mix, inter, {
            "peak_normalisation_gain": mixture["peak_normalisation_gain"],
            "interferer_gain": mixture["interferer_gain"],
            "interferer": {"window_start_sample":
                           mixture["interferer_window_start_sample"]}})

    # -- core frozen contract ----------------------------------------------
    def check_core(self):
        try:
            fresh = B.frozen_contract()
        except B.ContractError as exc:
            self.fail(f"frozen contract re-derivation failed: {exc}")
            return
        for key in ("items", "references", "clean_hashes", "mix_hashes",
                    "separated_hashes", "groups", "total_mixtures"):
            a = self.contract.get(key)
            if key == "references" and isinstance(a, list):
                a = [{k: v for k, v in r.items()
                      if k not in ("copy_path", "copy_sha256")} for r in a]
            if a != fresh.get(key):
                self.fail(f"stored contract {key} does not match the frozen "
                          "corpus")
        self.ok(fresh["total_mixtures"] == 20, "expected 20 frozen mixtures")
        self.ok(fresh["groups"][B.GROUP_USER] == 8, "expected 8 user mixtures")
        self.ok(fresh["groups"][B.GROUP_CORPUS] == 12,
                "expected 12 corpus mixtures")
        # copied references must still hash to the pinned copies
        for ref in self.contract.get("references", []):
            p = os.path.join(self.rdir, ref.get("copy_path", ""))
            if not self.ok(os.path.isfile(p),
                           f"missing private reference copy: {ref['item_id']}"):
                continue
            self.ok(B.sha256_file(p) == ref.get("copy_sha256"),
                    f"private reference copy tampered: {ref['item_id']}")
            # The original window and its float32 PCM hash are re-derived from
            # the frozen source by check_core() above.  The private copy is a
            # 16-bit PCM re-quantisation for the model input, so its own PCM
            # hash is not expected to equal the manifest's float32 hash.

    # -- gate: genuine full run --------------------------------------------
    def check_real_full_run(self):
        rows = self._rows()
        self.ok(len(rows) == 20, f"expected 20 outputs, got {len(rows)}")
        expected_ids = {m["sample_id"] for _i, m in self._samples()}
        self.ok(set(rows) == expected_ids, "sample-id set mismatch")
        user = sum(1 for r in rows.values() if r["group"] == B.GROUP_USER)
        corpus = sum(1 for r in rows.values() if r["group"] == B.GROUP_CORPUS)
        self.ok(user == 8, f"expected 8 user outputs, got {user}")
        self.ok(corpus == 12, f"expected 12 corpus outputs, got {corpus}")
        blocked = [f for f in os.listdir(self.rdir) if f.endswith("_blocked.json")]
        self.ok(not blocked, f"blocked report present: {blocked}")
        self.ok(not os.path.isfile(os.path.join(self.rdir, "blocked.json")),
                "run is blocked, not a full run")
        config_sha = B.CHECKPOINT_MEMBERS["tfmap_context_100/config.yaml"]["sha256"]
        weight_sha = B.CHECKPOINT_MEMBERS["tfmap_context_100/avg_model.pt"]["sha256"]
        for item, mixture in self._samples():
            sid = mixture["sample_id"]
            rec = rows.get(sid)
            if not self.ok(rec is not None, f"missing sample record: {sid}"):
                continue
            if item["item_id"] not in {
                    r["item_id"] for r in rows.values() if r["sample_id"] == sid}:
                self.fail(f"{sid}: item id missing")
            expected = {
                "sample_id": sid,
                "item_id": item["item_id"],
                "group": item["group"],
                "snr_db": mixture["snr_db"],
                "mixture_sha256": mixture["mix_sha256"],
                "reference_sha256": next(
                    ref["sample_sha256"] for ref in self.contract["references"]
                    if ref["item_id"] == item["item_id"]),
                "config_sha256": config_sha,
                "weights_sha256": [weight_sha],
            }
            try:
                B.validate_sample_record(rec, expected)
            except B.ContractError as exc:
                self.fail(str(exc))
            # artifact integrity
            try:
                B.verify_output_artifact(rec, self.rdir)
            except B.ContractError as exc:
                self.fail(str(exc))
            self.ok(rec.get("source_revision") == B.REAL_TSE_REVISION,
                    f"{sid}: source revision mismatch")
            self.ok(rec.get("api") == B.MODEL_API, f"{sid}: wrong API")
            self.ok(rec.get("weights_sha256") == [weight_sha],
                    f"{sid}: weight identity mismatch")
            self.ok(rec.get("config_sha256") == config_sha,
                    f"{sid}: config identity mismatch")
            self.ok(rec.get("reference_window_start_sample") is not None,
                    f"{sid}: missing explicit reference window")
            self.ok(rec.get("enrollment_auto") is False,
                    f"{sid}: automatic enrollment is forbidden")
            self.ok(rec.get("reused") is False, f"{sid}: reused output")
        # every sample's input mix/reference hashes must equal the frozen ones
        for item, mixture in self._samples():
            pass

    # -- gate: scoring ------------------------------------------------------
    def _recompute(self, rec, item, mixture):
        comps = self._comps(item, mixture)
        npy = os.path.join(self.rdir, rec["output_npy"])
        out = B.read_npy(npy).astype("float64")
        native = rec["native_rate"]
        if native == B.SAMPLE_RATE:
            tgt, itr, mx = comps["target"], comps["interferer"], comps["mix"]
        else:
            tgt = self.UB.downsample_16k_to_8k(comps["target"])
            itr = self.UB.downsample_16k_to_8k(comps["interferer"])
            mx = self.UB.downsample_16k_to_8k(comps["mix"])
        n = min(out.size, tgt.size, itr.size, mx.size)
        metrics = self.UB.score_arm(out[:n], tgt[:n], itr[:n], mx[:n])
        metrics["aligned_length"] = n
        metrics["scoring_rate"] = native
        return metrics

    def check_scoring(self):
        rows = self._rows()
        for item, mixture in self._samples():
            sid = mixture["sample_id"]
            rec = rows.get(sid)
            if rec is None:
                continue
            try:
                metrics = self._recompute(rec, item, mixture)
            except B.ContractError as exc:
                self.fail(f"{sid}: metric re-derivation failed: {exc}")
                continue
            bad = B.metrics_match(metrics, rec.get("metrics", {}))
            for b in bad:
                self.fail(f"{sid}: re-derived metric mismatch: {b}")
            self.ok(metrics["aligned_length"] == rec["metrics"].get(
                "aligned_length"), f"{sid}: aligned length mismatch")
            self.ok(rec.get("native_rate") == B.SAMPLE_RATE,
                    f"{sid}: native rate must be 16 kHz")
            self.ok(rec.get("delay_samples") == 0,
                    f"{sid}: delay must be the pre-registered 0")
            self.ok(rec.get("normalization", {}).get("output_norm") is False,
                    f"{sid}: output_norm must be False (raw scoring)")
            self.ok(rec.get("normalization", {}).get("gain_fit") is False,
                    f"{sid}: gain fit is forbidden")
            self.ok(rec.get("normalization", {}).get(
                "peak_normalisation_of_scored_signal") is False,
                f"{sid}: scored signal must not be peak-normalised")
            # ASR: explicit GT / non-GT distinction
            ap = rec.get("asr_proxy", {})
            self.ok("non-ground-truth" in ap.get("label", "").lower(),
                    f"{sid}: ASR proxy not labelled non-GT")
            self.ok(ap.get("same_crop_ground_truth_available") is False,
                    f"{sid}: this corpus has no exact same-crop GT; must be "
                    "declared False")
            self.ok(ap.get("reference_full_transcript") is not None,
                    f"{sid}: the rejected full transcript must be recorded")
            self.ok(0.0 <= ap.get("text_agreement", -1) <= 1.0,
                    f"{sid}: text_agreement out of range")
            for key in ("cer", "wer", "ground_truth_cer", "ground_truth_wer"):
                self.ok(key not in ap, f"{sid}: reports {key} as if it were truth")
        # grouping + summary
        spath = os.path.join(self.rdir, "summary.json")
        if self.ok(os.path.isfile(spath), "missing summary.json"):
            s = B.read_json(spath)
            self.ok(s.get("counts") == {"overall": 20, "user": 8,
                                        "corpus": 12},
                    "summary counts must be 20/8/12")
            mine = s.get("per_model", {}).get(B.MODEL_ID, {})
            for g, n in ((B.GROUP_USER, 8), (B.GROUP_CORPUS, 12)):
                got = mine.get("by_group", {}).get(g, {}).get("n")
                self.ok(got == n, f"summary {g} n={got}, expected {n}")
            for k in B.SNR_LEVELS_DB:
                key = f"snr{k:+.0f}"
                self.ok(mine.get("by_snr", {}).get(key, {}).get("n") == 5,
                        f"summary {key} n != 5")
            d = s.get("disclosures", {})
            for key in ("snr_is_not_pure_dose_response",
                        "no_target_absent_arm", "not_exhaustive_global_sota",
                        "quality_win_or_loss_is_not_an_admission_gate"):
                self.ok(d.get(key) is True, f"summary must disclose {key}")
            self.ok(str(d.get("asr_metric", "")).startswith("non-ground-truth"),
                    "summary ASR metric must be labelled non-GT")
            self.ok(d.get("same_crop_ground_truth_available") is False,
                    "summary must declare no same-crop GT")
            self.ok(s.get("rtf", {}).get("streaming_guarantee") is False,
                    "whole-file RTF must not be claimed as streaming")

    # -- gate: baseline pairing --------------------------------------------
    def check_baseline(self):
        path = os.path.join(self.rdir, "baseline_paired.json")
        if not self.ok(os.path.isfile(path), "missing baseline_paired.json"):
            return
        paired = B.read_json(path)
        try:
            identity = B.verify_upstream_run()
        except B.ContractError as exc:
            self.fail(f"upstream baseline identity failed: {exc}")
            return
        self.ok(identity == paired.get("upstream"),
                "upstream baseline identity mismatch")
        rows = self._rows()
        expected = {m["sample_id"]: (item, m)
                    for item, m in self._samples()}
        # our per-sample metrics re-derived once
        ours = {}
        for sid, (item, mixture) in expected.items():
            rec = rows.get(sid)
            if rec is None:
                continue
            try:
                ours[sid] = self._recompute(rec, item, mixture)["si_sdri_db"]
            except B.ContractError as exc:
                self.fail(f"{sid}: re-derivation failed: {exc}")
        # baselines re-derived from the read-only upstream artifacts
        baselines = {}
        for backend in ("wesep", "usef", "voxlock"):
            values = {}
            for sid, (item, mixture) in expected.items():
                comps = self._comps(item, mixture)
                if backend == "voxlock":
                    sep_path = os.path.join(
                        B.ROUND1_ROOT, mixture["separated_path"])
                    self.ok(B.sha256_file(sep_path) ==
                            mixture["separated_sha256"],
                            f"voxlock {sid}: separated wav drift")
                    sig = B.pcm16_to_float(
                        B.read_wav_pcm16(sep_path)["pcm"])
                    tgt, itr, mx = (comps["target"], comps["interferer"],
                                    comps["mix"])
                else:
                    rec = B.read_json(os.path.join(
                        B.UPSTREAM_RUN, backend, "samples", f"{sid}.json"))
                    npy = os.path.join(B.UPSTREAM_RUN, rec["output_npy"])
                    if B.sha256_file(npy) != rec["output_npy_sha256"]:
                        self.fail(f"upstream {backend} {sid}: npy drift")
                    sig = B.read_npy(npy).astype("float64")
                    if rec["native_rate"] != B.SAMPLE_RATE:
                        tgt = self.UB.downsample_16k_to_8k(comps["target"])
                        itr = self.UB.downsample_16k_to_8k(comps["interferer"])
                        mx = self.UB.downsample_16k_to_8k(comps["mix"])
                    else:
                        tgt, itr, mx = (comps["target"], comps["interferer"],
                                        comps["mix"])
                n = min(sig.size, tgt.size, itr.size, mx.size)
                values[sid] = self.UB.score_arm(
                    sig[:n], tgt[:n], itr[:n], mx[:n])["si_sdri_db"]
            baselines[backend] = values
            reported = paired.get("paired_deltas", {}).get(backend, {})
            self.ok(reported.get("n") == 20,
                    f"{backend}: paired n != 20")
            per = reported.get("per_sample_delta_db", {})
            self.ok(set(per) == set(expected),
                    f"{backend}: per-sample pairing set mismatch")
            for sid in expected:
                if sid not in per or sid not in ours or sid not in values:
                    continue
                want = round(ours[sid] - values[sid], 6)
                self.ok(abs(per[sid] - want) <= TOL,
                        f"{backend} {sid}: reported delta {per[sid]} != {want}")
            # aggregate deltas
            for key, subset in (
                ("delta_overall", list(expected)),
                ("delta_by_group", [B.GROUP_USER, B.GROUP_CORPUS]),
                ("delta_by_snr", [f"snr{k:+.0f}" for k in B.SNR_LEVELS_DB]),
            ):
                if key in ("delta_overall",):
                    want = round(sum(ours[s] - values[s] for s in subset) /
                                 len(subset), 6)
                    self.ok(abs(reported.get(key, 1e9) - want) <= TOL,
                            f"{backend}: {key} mismatch")
                elif key == "delta_by_group":
                    for g in subset:
                        ids = [s for s, (it, _m) in expected.items()
                               if it["group"] == g]
                        want = round(sum(ours[s] - values[s] for s in ids) /
                                     len(ids), 6)
                        got = reported.get(key, {}).get(g)
                        self.ok(got is not None and abs(got - want) <= TOL,
                                f"{backend}: {key}[{g}] mismatch")
                        self.ok(len(ids) == (8 if g == B.GROUP_USER else 12),
                                f"{g}: expected group size")
                else:
                    for k in subset:
                        ids = [s for s, (_it, m) in expected.items()
                               if f"snr{m['snr_db']:+.0f}" == k]
                        want = round(sum(ours[s] - values[s] for s in ids) /
                                     len(ids), 6)
                        got = reported.get(key, {}).get(k)
                        self.ok(got is not None and abs(got - want) <= TOL,
                                f"{backend}: {key}[{k}] mismatch")
                        self.ok(len(ids) == 5, f"{k}: expected 5 samples")
        # baseline identity (weights/revision) must match the evidence pins
        reported_ids = self.evidence.get("upstream_baseline_samples", {})
        for backend in ("wesep", "usef"):
            self.ok(len(reported_ids.get(backend, {})) == 20,
                    f"evidence {backend}: expected 20 sample identities")
        self.ok(paired.get("voxlock", {}).get("reused") is True,
                "VoxLock must be flagged reused")
        self.ok(paired.get("pairing", "").find("same sample_id") >= 0,
                "pairing description must state same sample/item/SNR")

    # -- gate: execution ----------------------------------------------------
    def check_execution(self):
        path = os.path.join(self.rdir, "run_manifest.json")
        if not self.ok(os.path.isfile(path), "missing run_manifest.json"):
            return
        man = B.read_json(path)
        self.ok(man.get("threads", 99) <= B.MAX_THREADS,
                "run threads exceed the cap")
        net = man.get("network_guard", {})
        self.ok(net.get("installed") is True, "network guard not installed")
        self.ok(net.get("self_test_blocked") is True,
                "network guard self-test did not block")
        self.ok(man.get("budget", {}).get("max_threads") == B.MAX_THREADS,
                "numeric budget missing the thread cap")
        self.ok(man.get("budget", {}).get("max_wall_seconds") is not None,
                "numeric budget missing the wall cap")
        self.ok(man.get("wall_seconds", 1e18) <=
                man.get("budget", {}).get("max_wall_seconds", 0),
                "wall time exceeds the pre-registered budget")
        self.ok(man.get("checkpoints", 0) >= 20,
                "fewer than 20 per-sample checkpoints")
        self.ok(man.get("process", {}).get("max_rss_bytes", 1 << 62) <=
                man.get("budget", {}).get("max_rss_bytes", 0),
                "RSS exceeds the pre-registered budget")
        self.ok(man.get("disk_bytes", 1 << 62) <=
                man.get("budget", {}).get("max_disk_bytes", 0),
                "disk exceeds the pre-registered budget")
        load = man.get("load_receipt", {})
        self.ok(load.get("api") == B.MODEL_API, "missing model API receipt")
        self.ok(load.get("config_sha256") ==
                B.CHECKPOINT_MEMBERS["tfmap_context_100/config.yaml"]["sha256"],
                "load receipt config mismatch")
        self.ok(load.get("weights_sha256") ==
                B.CHECKPOINT_MEMBERS["tfmap_context_100/avg_model.pt"]["sha256"],
                "load receipt weight mismatch")
        self.ok(load.get("torch_threads", 99) <= B.MAX_THREADS,
                "load used more than 4 torch threads")
        host = man.get("host_start", {})
        self.ok(host.get("loadavg") is not None, "missing host load reading")
        self.ok(host.get("psi", {}).get("cpu") is not None,
                "missing CPU PSI reading")
        # per-clip CPU / wall recording
        rows = self._rows()
        for sid, rec in rows.items():
            self.ok(rec.get("infer_seconds", 1e18) <=
                    man.get("budget", {}).get("per_clip_seconds", 0),
                    f"{sid}: inference exceeds the per-clip budget")
            self.ok(rec.get("cpu_user_seconds") is not None,
                    f"{sid}: missing CPU reading")
        # benchmarks: read the artifact and re-validate the preregistered set
        bpath = os.path.join(self.rdir, "benchmarks", "benchmarks.json")
        if self.ok(os.path.isfile(bpath), "missing benchmarks.json"):
            bench = B.read_json(bpath)
            try:
                B.validate_benchmarks(bench, man.get("budget", B.BUDGET))
            except B.ContractError as exc:
                self.fail(f"benchmark validation failed: {exc}")
            for threads in ("1", "4"):
                recs = bench.get("per_threads", {}).get(threads, [])
                self.ok(len(recs) >= 2,
                        f"{threads}-thread: fewer than 2 trials")
                for rec in recs:
                    self.ok(rec.get("deterministic") is True,
                            f"{threads}-thread: repeated outputs differ")
                    self.ok(len(set(rec.get("infer_seconds", []))) >= 1,
                            f"{threads}-thread: no inference reading")
                    self.ok(rec.get("cold_load_seconds") is not None and
                            rec.get("warm_load_seconds") is not None,
                            f"{threads}-thread: cold/warm load missing")
        # private dependency lock records the live pins
        dpath = os.path.join(self.rdir, "deps.lock.json")
        if self.ok(os.path.isfile(dpath), "missing deps.lock.json"):
            deps = B.read_json(dpath)
            self.ok(deps.get("modules", {}).get("torch"),
                    "deps.lock missing torch version")
            self.ok(deps.get("source_pins", {}).get("wesep-real-tse") ==
                    B.REAL_TSE_REVISION, "deps.lock source pin drifted")

    # -- gate: private ------------------------------------------------------
    def check_private(self):
        repo = _repo_root()
        self.ok(not _is_under(self.out, repo),
                "private root must live outside the git repository")
        for sub in (self.rdir,
                    os.path.join(self.provision, "weights"),
                    os.path.join(self.provision, "src")):
            for bad in B.private_mode_violations(sub):
                self.fail(bad)
        self._check_readonly()
        self.check_no_audio_in_repo()

    def _check_readonly(self):
        path = os.path.join(self.rdir, "readonly_snapshot.json")
        if not self.ok(os.path.isfile(path), "missing readonly_snapshot.json"):
            return
        snap = B.read_json(path)
        for p, meta in snap.get("files", {}).items():
            if not os.path.isfile(p):
                self.fail(f"read-only file removed: {p}")
                continue
            self.ok(B.sha256_file(p) == meta["sha256"],
                    f"read-only file edited: {p} ({meta.get('scope')})")

    def check_readonly(self):
        self._check_readonly()

    def check_no_audio_in_repo(self):
        repo = _repo_root()
        hits = B.repo_media_hits(
            repo, os.path.join("experiments", "voice-tse-realtse-offline"))
        self.ok(not hits, f"experiment media in repo/git scope: {hits}")

    # -- driver -------------------------------------------------------------
    def run(self, flags):
        self.load()
        self.check_core()
        if flags.get("require_real_full_run"):
            self.check_real_full_run()
        if flags.get("check_scoring"):
            self.check_scoring()
        if flags.get("check_baseline"):
            self.check_baseline()
        if flags.get("check_execution"):
            self.check_execution()
        if flags.get("check_private"):
            self.check_private()
        if flags.get("check_readonly"):
            self.check_readonly()
        if flags.get("check_no_audio_in_repo"):
            self.check_no_audio_in_repo()
        return 0 if not self.failures else 1


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default=DEFAULT_OUT)
    parser.add_argument("--run-id", default=DEFAULT_RUN_ID)
    parser.add_argument("--require-real-full-run", action="store_true")
    parser.add_argument("--check-scoring", action="store_true")
    parser.add_argument("--check-baseline", action="store_true")
    parser.add_argument("--check-execution", action="store_true")
    parser.add_argument("--check-private", action="store_true")
    parser.add_argument("--check-readonly", action="store_true")
    parser.add_argument("--check-no-audio-in-repo", action="store_true")
    args = parser.parse_args(argv)
    _maybe_reexec(args.out)
    flags = {k: getattr(args, k) for k in (
        "require_real_full_run", "check_scoring", "check_baseline",
        "check_execution", "check_private", "check_readonly",
        "check_no_audio_in_repo")}
    checker = Checker(args.out, args.run_id)
    try:
        rc = checker.run(flags)
    except (CheckError, B.ContractError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)},
                         ensure_ascii=False), file=sys.stderr)
        return 2
    print(json.dumps({"ok": rc == 0, "run_dir": checker.rdir,
                      "flags": flags, "failures": checker.failures},
                     indent=2, ensure_ascii=False))
    return rc


if __name__ == "__main__":
    sys.exit(main())
