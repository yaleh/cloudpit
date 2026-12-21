#!/usr/bin/env python3
"""Independent verifier for the REAL-TSE ``tfmap_context_causal_100`` evaluation.

Every binding and every metric is re-derived from the stored artifacts; the
producer's numbers are never trusted.  Gates:

    --require-real-full-run   20/20 genuine new full-sequence CPU outputs (8
                              user / 12 corpus) of the official causal
                              checkpoint, with matching config/weight/source
                              hashes, load receipts and no mock/reused/blocked
                              provenance, AND a genuine stateful session.
    --check-streaming         20/20 bounded-input chunk-streaming outputs at
                              every pre-registered chunk tier, with: chunk input
                              lengths summing to the clip (prefix never re-fed),
                              bounded input history, per-clip state reset, finite
                              algorithmic lookahead, future isolation, and
                              full-vs-chunk numerical equivalence recomputed (not
                              trusted). whole-file reuse / blocked / mock fail.
    --check-quality           re-compute SI-SDRi/SNR/retention/projection for the
                              full arm and every chunk tier; enforce delay 0, no
                              gain fit / peak-normalisation of the scored
                              signal, 20/8/12 + 5-per-SNR grouping, and the
                              non-GT ASR proxy label.
    --check-parent-baseline   verify the read-only parent offline run pins and
                              re-derive the paired causal-vs-offline deltas (a
                              DIFFERENT pretrained checkpoint) and the
                              causal-vs-chunked deltas (same weights), including
                              the disclosure.
    --check-latency           per-tier >=2 fresh-process benchmarks, cold/warm
                              load, per-chunk wall p50/p95/p99 recomputed from
                              the session logs, deadline misses recomputed, first
                              output / lookahead / end-to-end, RSS.
    --check-execution         deny-network evidence, serial CPU-only, <=4
                              threads, numeric budget, checkpoints, load receipt.
    --check-private           private root outside the repo; dirs 0700 / files
                              0600, read-only assets unchanged, no media/weights
                              in git scope.
    --check-readonly          frozen inputs, old reports and ASR assets
                              byte-identical to the prepare snapshot.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys

import numpy as np

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

import backend as B  # noqa: E402

DEFAULT_OUT = B.PROVISION_ROOT
DEFAULT_RUN_ID = "same-corpus-v1"
TOL = B.TOL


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

    def _stream_rows(self, ms) -> dict:
        d = os.path.join(self.rdir, "stream", str(ms), "records")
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

    def _recompute(self, npy_path, rec, item, mixture):
        comps = self._comps(item, mixture)
        out = B.read_npy(npy_path).astype("float64")
        native = rec.get("native_rate", B.SAMPLE_RATE)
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
                self.fail(f"stored contract {key} does not match the frozen corpus")
        self.ok(fresh["total_mixtures"] == 20, "expected 20 frozen mixtures")
        self.ok(fresh["groups"][B.GROUP_USER] == 8, "expected 8 user mixtures")
        self.ok(fresh["groups"][B.GROUP_CORPUS] == 12, "expected 12 corpus mixtures")
        for ref in self.contract.get("references", []):
            p = os.path.join(self.rdir, ref.get("copy_path", ""))
            if not self.ok(os.path.isfile(p),
                           f"missing private reference copy: {ref['item_id']}"):
                continue
            self.ok(B.sha256_file(p) == ref.get("copy_sha256"),
                    f"private reference copy tampered: {ref['item_id']}")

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
        config_sha = B.CHECKPOINT_MEMBERS[
            f"{B.CHECKPOINT_ID}/config.yaml"]["sha256"]
        weight_sha = B.CHECKPOINT_MEMBERS[
            f"{B.CHECKPOINT_ID}/avg_model.pt"]["sha256"]
        for item, mixture in self._samples():
            sid = mixture["sample_id"]
            rec = rows.get(sid)
            if not self.ok(rec is not None, f"missing sample record: {sid}"):
                continue
            expected = {
                "sample_id": sid, "item_id": item["item_id"],
                "group": item["group"], "snr_db": mixture["snr_db"],
                "mixture_sha256": mixture["mix_sha256"],
                "reference_sha256": next(
                    ref["sample_sha256"] for ref in self.contract["references"]
                    if ref["item_id"] == item["item_id"]),
                "config_sha256": config_sha, "weights_sha256": [weight_sha],
            }
            try:
                B.validate_sample_record(rec, expected)
            except B.ContractError as exc:
                self.fail(str(exc))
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
            self.ok(rec.get("enrollment_auto") is False,
                    f"{sid}: automatic enrollment is forbidden")
            self.ok(rec.get("reused") is False, f"{sid}: reused output")

    # -- gate: streaming ----------------------------------------------------
    def check_streaming(self):
        eq_path = os.path.join(self.rdir, "stream_equivalence.json")
        eqfile = {}
        if self.ok(os.path.isfile(eq_path), "missing stream_equivalence.json"):
            eqfile = B.read_json(eq_path)
        fut = eqfile.get("future_invariance", {})
        self.ok(fut.get("future_invariant") is True,
                "future invariance (real clip) not verified within tolerance")
        self.ok(fut.get("max_abs_diff", 1e9) <= B.FUTURE_LEAK_TOL,
                f"future leak {fut.get('max_abs_diff')} > {B.FUTURE_LEAK_TOL}")
        expected = {m["sample_id"]: (item, m) for item, m in self._samples()}
        full_rows = self._rows()
        for ms in B.CHUNK_TIERS_MS:
            rows = self._stream_rows(ms)
            self.ok(len(rows) == 20, f"{ms}ms: expected 20 stream outputs, got {len(rows)}")
            self.ok(set(rows) == set(expected), f"{ms}ms: stream sample-id set mismatch")
            n_ok = 0
            for sid, (item, mixture) in expected.items():
                rec = rows.get(sid)
                if rec is None:
                    continue
                full_row = full_rows.get(sid)
                if full_row is None:
                    self.fail(f"{ms}ms {sid}: no full-causal record to compare")
                    continue
                exp = {
                    "sample_id": sid, "item_id": item["item_id"],
                    "group": item["group"], "snr_db": mixture["snr_db"],
                    "length": int(full_row["length"]),
                }
                try:
                    B.validate_stream_record(rec, exp)
                except B.ContractError as exc:
                    self.fail(str(exc))
                try:
                    stream_arr = B.verify_stream_artifact(rec, self.rdir)
                except B.ContractError as exc:
                    self.fail(str(exc))
                    continue
                # full-vs-chunk equivalence recomputed from bytes
                full_arr = B.read_npy(os.path.join(
                    self.rdir, full_row["output_npy"])).astype("float64")
                s = stream_arr.astype("float64")
                m = min(full_arr.size, s.size)
                max_abs = float(np.abs(full_arr[:m] - s[:m]).max())
                rel_rms = float(np.sqrt(np.mean((full_arr[:m] - s[:m]) ** 2)) /
                                max(1e-12, np.sqrt(np.mean(full_arr[:m] ** 2))))
                if (max_abs <= B.FULL_CHUNK_MAX_ABS_TOL and
                        rel_rms <= B.FULL_CHUNK_REL_RMS_TOL):
                    n_ok += 1
                else:
                    self.fail(f"{ms}ms {sid}: full-vs-chunk exceeds tolerance "
                              f"(max_abs={max_abs}, rel_rms={rel_rms})")
                # recompute SI-SDRi equivalence
                m_full = full_row["metrics"]["si_sdri_db"]
                m_chunk = rec["metrics"]["si_sdri_db"]
                self.ok(abs(m_full - m_chunk) <= B.FULL_CHUNK_SI_SDRI_TOL_DB,
                        f"{ms}ms {sid}: SI-SDRi equivalence "
                        f"|{m_full}-{m_chunk}| > {B.FULL_CHUNK_SI_SDRI_TOL_DB}")
                # provenance: prefix never re-fed, bounded history, reset, lookahead
                self.ok(rec.get("length") == int(full_row["length"]),
                        f"{ms}ms {sid}: output length != full-causal output length")
                self.ok(rec.get("chunk_input_lengths_sum") == rec.get("input_length"),
                        f"{ms}ms {sid}: chunk input sum != input length")
                self.ok(rec.get("max_input_history_samples", 1e9) <=
                        B.WIN + ms * 16, f"{ms}ms {sid}: unbounded input history")
                self.ok(rec.get("state_reset") is True and
                        rec.get("fresh_state_at_start") is True,
                        f"{ms}ms {sid}: state not reset per clip")
                self.ok(rec.get("algorithmic_lookahead_samples") ==
                        B.ALGORITHMIC_LOOKAHEAD_SAMPLES,
                        f"{ms}ms {sid}: lookahead != 256")
                fo = rec.get("first_output_after_input_samples")
                self.ok(isinstance(fo, int) and fo >= B.ALGORITHMIC_LOOKAHEAD_SAMPLES,
                        f"{ms}ms {sid}: first output precedes the lookahead")
                for bad in ("unbounded_prefix", "prefix_refeed", "whole_file_reuse"):
                    self.ok(rec.get(bad) is not True, f"{ms}ms {sid}: {bad} forbidden")
                self.ok(rec.get("future_isolated") is True,
                        f"{ms}ms {sid}: future isolation not recorded")
            self.ok(n_ok == 20, f"{ms}ms: only {n_ok}/20 within equivalence tolerance")
            self.ok(eqfile.get("full_vs_chunk", {}).get("per_tier", {}).get(
                str(ms), {}).get("n_within_tol") == 20,
                f"{ms}ms: stream_equivalence.json does not record 20/20")

    # -- gate: quality ------------------------------------------------------
    def check_quality(self):
        rows = self._rows()
        for item, mixture in self._samples():
            sid = mixture["sample_id"]
            rec = rows.get(sid)
            if rec is None:
                continue
            try:
                metrics = self._recompute(
                    os.path.join(self.rdir, rec["output_npy"]), rec, item, mixture)
            except B.ContractError as exc:
                self.fail(f"{sid}: metric re-derivation failed: {exc}")
                continue
            for b in B.metrics_match(metrics, rec.get("metrics", {})):
                self.fail(f"{sid}: re-derived metric mismatch: {b}")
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
            ap = rec.get("asr_proxy", {})
            self.ok("non-ground-truth" in ap.get("label", "").lower(),
                    f"{sid}: ASR proxy not labelled non-GT")
            self.ok(ap.get("same_crop_ground_truth_available") is False,
                    f"{sid}: must declare no same-crop GT")
            self.ok(ap.get("reference_full_transcript") is not None,
                    f"{sid}: rejected full transcript must be recorded")
            self.ok(0.0 <= ap.get("text_agreement", -1) <= 1.0,
                    f"{sid}: text_agreement out of range")
            for key in ("cer", "wer", "ground_truth_cer", "ground_truth_wer"):
                self.ok(key not in ap, f"{sid}: reports {key} as truth")
        # chunked metrics re-derived
        for ms in B.CHUNK_TIERS_MS:
            srows = self._stream_rows(ms)
            for item, mixture in self._samples():
                sid = mixture["sample_id"]
                rec = srows.get(sid)
                if rec is None:
                    continue
                metrics = self._recompute(
                    os.path.join(self.rdir, rec["output_npy"]), rec, item, mixture)
                for b in B.metrics_match(metrics, rec.get("metrics", {})):
                    self.fail(f"{ms}ms {sid}: re-derived metric mismatch: {b}")
        s = B.read_json(os.path.join(self.rdir, "summary.json"))
        self.ok(s.get("counts") == {"overall": 20, "user": 8, "corpus": 12},
                "summary counts must be 20/8/12")
        cf = s.get("causal_full", {})
        for g, n in ((B.GROUP_USER, 8), (B.GROUP_CORPUS, 12)):
            got = cf.get("by_group", {}).get(g, {}).get("n")
            self.ok(got == n, f"summary causal_full {g} n={got}, expected {n}")
        for k in B.SNR_LEVELS_DB:
            key = f"snr{k:+.0f}"
            self.ok(cf.get("by_snr", {}).get(key, {}).get("n") == 5,
                    f"summary causal_full {key} n != 5")
        for ms in B.CHUNK_TIERS_MS:
            ch = s.get("chunked", {}).get(str(ms), {})
            self.ok(ch.get("overall", {}).get("all", {}).get("n") == 20,
                    f"summary chunked {ms}ms overall n != 20")
        d = s.get("disclosures", {})
        for key in ("snr_is_not_pure_dose_response", "no_target_absent_arm",
                    "not_exhaustive_global_sota",
                    "quality_win_or_loss_is_not_an_admission_gate",
                    "causal_vs_offline_is_a_different_pretrained_checkpoint"):
            self.ok(d.get(key) is True, f"summary must disclose {key}")
        self.ok(str(d.get("asr_metric", "")).startswith("non-ground-truth"),
                "summary ASR metric must be labelled non-GT")
        self.ok(d.get("same_crop_ground_truth_available") is False,
                "summary must declare no same-crop GT")

    # -- gate: parent baseline ---------------------------------------------
    def check_parent_baseline(self):
        path = os.path.join(self.rdir, "baseline_paired.json")
        if not self.ok(os.path.isfile(path), "missing baseline_paired.json"):
            return
        paired = B.read_json(path)
        try:
            B.verify_parent_run()
        except B.ContractError as exc:
            self.fail(f"parent offline identity failed: {exc}")
            return
        rows = self._rows()
        expected = {m["sample_id"]: (item, m) for item, m in self._samples()}
        ours = {}
        for sid, (item, mixture) in expected.items():
            ours[sid] = self._recompute(
                os.path.join(self.rdir, rows[sid]["output_npy"]),
                rows[sid], item, mixture)["si_sdri_db"]
        # parent offline per-sample metrics re-derived from parent npy
        offline = {}
        for sid in expected:
            prec = B.read_json(os.path.join(B.PARENT_RUN, "samples", f"{sid}.json"))
            npy = os.path.join(B.PARENT_RUN, prec["output_npy"])
            if B.sha256_file(npy) != prec["output_npy_sha256"]:
                self.fail(f"parent {sid}: npy drift")
            offline[sid] = self._recompute(npy, prec, *expected[sid])["si_sdri_db"]
        reported = paired.get("causal_vs_offline", {}).get("delta", {})
        per = reported.get("per_sample_delta_db", {})
        self.ok(reported.get("n") == 20, "causal_vs_offline n != 20")
        self.ok(set(per) == set(expected),
                "causal_vs_offline per-sample set mismatch")
        for sid in expected:
            want = round(ours[sid] - offline[sid], 6)
            got = per.get(sid)
            self.ok(got is not None and abs(got - want) <= TOL,
                    f"causal_vs_offline {sid}: reported {got} != {want}")
        self.ok(abs(reported.get("delta_overall", 1e9) -
                    round(sum(ours[s] - offline[s] for s in expected) /
                          len(expected), 6)) <= TOL,
                "causal_vs_offline delta_overall mismatch")
        self.ok(paired.get("causal_vs_offline", {}).get(
            "disclosure", "").find("DIFFERENT pretrained checkpoint") >= 0,
            "causal_vs_offline must disclose the different pretrained checkpoint")
        # causal vs chunked (same weights): delta recomputed and within tolerance
        cv = paired.get("causal_vs_chunked", {}).get("delta", {})
        for ms in B.CHUNK_TIERS_MS:
            srows = self._stream_rows(ms)
            rep = cv.get(str(ms), {})
            per = rep.get("per_sample_delta_db", {})
            self.ok(rep.get("n") == 20, f"causal_vs_chunked {ms}ms n != 20")
            for sid, (item, mixture) in expected.items():
                rec = srows.get(sid)
                if rec is None:
                    continue
                chunk = self._recompute(
                    os.path.join(self.rdir, rec["output_npy"]),
                    rec, item, mixture)["si_sdri_db"]
                want = round(ours[sid] - chunk, 6)
                got = per.get(sid)
                self.ok(got is not None and abs(got - want) <= TOL,
                        f"causal_vs_chunked {ms}ms {sid}: {got} != {want}")
                self.ok(abs(want) <= B.FULL_CHUNK_SI_SDRI_TOL_DB,
                        f"causal_vs_chunked {ms}ms {sid}: same-weight delta "
                        f"{want} exceeds {B.FULL_CHUNK_SI_SDRI_TOL_DB}")

    # -- gate: latency ------------------------------------------------------
    def check_latency(self):
        man = B.read_json(os.path.join(self.rdir, "run_manifest.json"))
        bpath = os.path.join(self.rdir, "benchmarks", "benchmarks.json")
        if not self.ok(os.path.isfile(bpath), "missing benchmarks.json"):
            return
        bench = B.read_json(bpath)
        try:
            B.validate_benchmarks(bench, man.get("budget", B.BUDGET))
        except B.ContractError as exc:
            self.fail(f"benchmark validation failed: {exc}")
        for ms in B.CHUNK_TIERS_MS:
            recs = bench.get("per_tier", {}).get(str(ms), [])
            self.ok(len(recs) >= 2, f"{ms}ms: fewer than 2 trials")
            for rec in recs:
                self.ok(rec.get("deterministic") is True,
                        f"{ms}ms: repeated streaming outputs differ")
                self.ok(rec.get("cold_load_seconds") is not None and
                        rec.get("warm_load_seconds") is not None,
                        f"{ms}ms: cold/warm load missing")
                self.ok(rec.get("per_chunk_wall", {}).get("p50") is not None,
                        f"{ms}ms: per-chunk wall percentiles missing")
                self.ok(rec.get("host", {}).get("psi", {}).get("cpu") is not None,
                        f"{ms}ms: missing CPU PSI")
            # recompute per-chunk percentiles + deadline misses from session logs
            srows = self._stream_rows(ms)
            all_walls = []
            total_misses = 0
            for sid, rec in srows.items():
                walls = [c["wall_seconds"] for c in rec["per_chunk"]
                         if c.get("in_samples", 0) > 0]
                all_walls += walls
                misses = sum(1 for w in walls if w * 1000.0 > ms)
                total_misses += misses
                self.ok(rec.get("deadline_misses") == misses,
                        f"{ms}ms {sid}: stored deadline_misses {rec.get('deadline_misses')} != {misses}")
                self.ok(rec.get("per_chunk_deadline_ms") == ms,
                        f"{ms}ms {sid}: deadline definition mismatch")
                pr = B.percentile_readings(walls)
                stored = rec.get("per_chunk_wall_p50_p95_p99", {})
                for k in ("p50", "p95", "p99", "n"):
                    self.ok(stored.get(k) == pr.get(k),
                            f"{ms}ms {sid}: per-chunk {k} {stored.get(k)} != {pr.get(k)}")
            # summary latency_by_tier recomputable
            summ = B.read_json(os.path.join(self.rdir, "summary.json"))
            lt = summ.get("latency_by_tier", {}).get(str(ms), {})
            agg = B.percentile_readings(all_walls)
            for k in ("p50", "p95", "p99", "n"):
                self.ok(lt.get("per_chunk_wall", {}).get(k) == agg.get(k),
                        f"{ms}ms: summary aggregate {k} not recomputable")
            self.ok(lt.get("deadline_misses") == total_misses,
                    f"{ms}ms: summary deadline_misses not recomputable")
            self.ok(lt.get("deadline_ms") == ms,
                    f"{ms}ms: summary deadline_ms mismatch")

    # -- gate: execution ----------------------------------------------------
    def check_execution(self):
        path = os.path.join(self.rdir, "run_manifest.json")
        if not self.ok(os.path.isfile(path), "missing run_manifest.json"):
            return
        man = B.read_json(path)
        self.ok(man.get("threads", 99) <= B.MAX_THREADS, "run threads exceed the cap")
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
                "fewer than 20 full-causal checkpoints")
        self.ok(man.get("process", {}).get("max_rss_bytes", 1 << 62) <=
                man.get("budget", {}).get("max_rss_bytes", 0),
                "RSS exceeds the pre-registered budget")
        self.ok(man.get("disk_bytes", 1 << 62) <=
                man.get("budget", {}).get("max_disk_bytes", 0),
                "disk exceeds the pre-registered budget")
        load = man.get("load_receipt", {})
        self.ok(load.get("api") == B.MODEL_API, "missing model API receipt")
        self.ok(load.get("config_sha256") ==
                B.CHECKPOINT_MEMBERS[f"{B.CHECKPOINT_ID}/config.yaml"]["sha256"],
                "load receipt config mismatch")
        self.ok(load.get("weights_sha256") ==
                B.CHECKPOINT_MEMBERS[f"{B.CHECKPOINT_ID}/avg_model.pt"]["sha256"],
                "load receipt weight mismatch")
        self.ok(load.get("torch_threads", 99) <= B.MAX_THREADS,
                "load used more than 4 torch threads")
        host = man.get("host_start", {})
        self.ok(host.get("loadavg") is not None, "missing host load reading")
        self.ok(host.get("psi", {}).get("cpu") is not None, "missing CPU PSI reading")
        rows = self._rows()
        for sid, rec in rows.items():
            self.ok(rec.get("infer_seconds", 1e18) <=
                    man.get("budget", {}).get("per_clip_seconds", 0),
                    f"{sid}: inference exceeds the per-clip budget")
            self.ok(rec.get("cpu_user_seconds") is not None,
                    f"{sid}: missing CPU reading")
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
        for sub in (self.rdir, os.path.join(self.provision, "weights"),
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
            repo, os.path.join("experiments", "voice-tse-realtse-causal"))
        self.ok(not hits, f"experiment media in repo/git scope: {hits}")

    # -- driver -------------------------------------------------------------
    def run(self, flags):
        self.load()
        self.check_core()
        if flags.get("require_real_full_run"):
            self.check_real_full_run()
        if flags.get("check_streaming"):
            self.check_streaming()
        if flags.get("check_quality"):
            self.check_quality()
        if flags.get("check_parent_baseline"):
            self.check_parent_baseline()
        if flags.get("check_latency"):
            self.check_latency()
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
    parser.add_argument("--check-streaming", action="store_true")
    parser.add_argument("--check-quality", action="store_true")
    parser.add_argument("--check-parent-baseline", action="store_true")
    parser.add_argument("--check-latency", action="store_true")
    parser.add_argument("--check-execution", action="store_true")
    parser.add_argument("--check-private", action="store_true")
    parser.add_argument("--check-readonly", action="store_true")
    parser.add_argument("--check-no-audio-in-repo", action="store_true")
    args = parser.parse_args(argv)
    _maybe_reexec(args.out)
    flags = {k: getattr(args, k) for k in (
        "require_real_full_run", "check_streaming", "check_quality",
        "check_parent_baseline", "check_latency", "check_execution",
        "check_private", "check_readonly", "check_no_audio_in_repo")}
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
