"""Unit tests for the REAL-TSE tfmap_context_100 offline evaluation harness.

These run under ``python3 -I`` with only the standard library + NumPy (no
torch / SciPy / soundfile / sherpa-onnx).  They exercise the *guards*: tamper
and missing detection, fake outputs, wrong model identity, automatic
enrollment, private-path leaks, the network guard, metric re-derivation and
the cold/warm resource bounds.  Passing these tests is not evidence of a real
inference run; the run/check gates carry that evidence.
"""

from __future__ import annotations

import json
import os
import socket
import sys
import tempfile
import unittest

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
EXP = os.path.dirname(HERE)
sys.path.insert(0, EXP)

import backend as B  # noqa: E402


def _sample_record(base: str, sid: str = "s1") -> tuple:
    signal = (np.sin(np.arange(1600) / 25.0) * 0.1).astype("float32")
    B.ensure_dir(os.path.join(base, "signals"))
    B.ensure_dir(os.path.join(base, "outputs"))
    npy = os.path.join(base, "signals", f"{sid}.npy")
    wav = os.path.join(base, "outputs", f"{sid}.wav")
    B.write_npy_private(npy, signal)
    B.write_wav_private(wav, signal)
    record = {
        "schema": "voice-tse-realtse-offline/sample@1",
        "backend": B.MODEL_ID,
        "model_id": B.MODEL_ID,
        "sample_id": sid,
        "item_id": "i1",
        "group": B.GROUP_USER,
        "snr_db": 0.0,
        "source_revision": B.REAL_TSE_REVISION,
        "api": B.MODEL_API,
        "enrollment_mode": "explicit-frozen-window",
        "enrollment_auto": False,
        "reference_window_start_sample": 0,
        "reference_sha256": "b" * 64,
        "mixture_sha256": "a" * 64,
        "config_sha256": "c" * 64,
        "weights_sha256": ["d" * 64],
        "delay_samples": 0,
        "seed": 42,
        "dither": 1.0,
        "normalization": {"output_norm": False, "wavform_norm": True,
                          "gain_fit": False,
                          "peak_normalisation_of_scored_signal": False},
        "native_rate": 16000,
        "length": int(signal.size),
        "finite": True,
        "output_npy": os.path.relpath(npy, base),
        "output_npy_sha256": B.sha256_file(npy),
        "float32_output_sha256": B.float32_array_hash(signal),
        "listening_wav": os.path.relpath(wav, base),
        "listening_wav_sha256": B.sha256_file(wav),
        "mix_input_sha256": "e" * 64,
        "reference_input_sha256": "f" * 64,
        "load_receipt": {"load_seconds": 0.3, "config_sha256": "c" * 64},
        "reused": False,
    }
    expected = {
        "sample_id": sid,
        "item_id": "i1",
        "group": B.GROUP_USER,
        "snr_db": 0.0,
        "mixture_sha256": "a" * 64,
        "reference_sha256": "b" * 64,
        "config_sha256": "c" * 64,
        "weights_sha256": ["d" * 64],
    }
    return record, expected


class NetworkGuardTest(unittest.TestCase):
    def test_guard_blocks_connect_and_self_tests(self):
        net = B.install_network_guard()
        try:
            self.assertTrue(net["self_test_blocked"])
            with self.assertRaises(B.ContractError):
                socket.create_connection(("example.com", 80))
            with self.assertRaises(B.ContractError):
                socket.socket(socket.AF_INET, socket.SOCK_STREAM).connect(
                    ("127.0.0.1", 9))
        finally:
            B.restore_network_guard()
        self.assertFalse(B.guard_evidence())


class FrozenInputTest(unittest.TestCase):
    def test_manifest_missing_and_tampered(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "manifest.json")
            B.write_bytes_private(p, b'{"schema":"x"}')
            sha = B.sha256_file(p)
            self.assertEqual(B.verify_manifest(p, sha)["schema"], "x")
            with self.assertRaises(B.ContractError):
                B.verify_manifest(p, "0" * 64)
            with self.assertRaises(B.ContractError):
                B.verify_manifest(os.path.join(d, "missing.json"), sha)
            B.write_bytes_private(p, b'{"schema":"y"}')
            with self.assertRaises(B.ContractError):
                B.verify_manifest(p, sha)

    def test_reference_window_hash_and_window_tamper(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "src.wav")
            pcm = (np.arange(2000) % 100).astype(np.int16) * 100
            B.write_bytes_private(p, B.wav_bytes_from_pcm16(pcm))
            info = B.read_wav_pcm16(p)
            src_sha = info["sha256"]
            want = B.float32_pcm_hash(info["pcm"][100:1100])
            got = B.verify_reference_window(p, 100, 1000, src_sha, want)
            self.assertEqual(got.size, 1000)
            with self.assertRaises(B.ContractError):
                B.verify_reference_window(p, 100, 1000, src_sha, "0" * 64)
            with self.assertRaises(B.ContractError):
                B.verify_reference_window(p, 1900, 1000, src_sha, want)
            with self.assertRaises(B.ContractError):
                B.verify_reference_window(p, 100, 1000, "0" * 64, want)


class SampleRecordTest(unittest.TestCase):
    def test_accepts_a_valid_record(self):
        with tempfile.TemporaryDirectory() as d:
            rec, exp = _sample_record(d)
            B.validate_sample_record(rec, exp)
            B.verify_output_artifact(rec, d)

    def test_rejects_wrong_model_and_backend(self):
        with tempfile.TemporaryDirectory() as d:
            rec, exp = _sample_record(d)
            rec["model_id"] = "wesep"
            with self.assertRaises(B.ContractError):
                B.validate_sample_record(rec, exp)
            rec["model_id"] = B.MODEL_ID
            rec["backend"] = "usef"
            with self.assertRaises(B.ContractError):
                B.validate_sample_record(rec, exp)

    def test_rejects_auto_enrollment(self):
        with tempfile.TemporaryDirectory() as d:
            rec, exp = _sample_record(d)
            rec["enrollment_mode"] = "auto"
            with self.assertRaises(B.ContractError):
                B.validate_sample_record(rec, exp)
            rec["enrollment_mode"] = "explicit-frozen-window"
            rec["enrollment_auto"] = True
            with self.assertRaises(B.ContractError):
                B.validate_sample_record(rec, exp)

    def test_rejects_mock_provenance(self):
        with tempfile.TemporaryDirectory() as d:
            rec, exp = _sample_record(d)
            rec["origin"] = "fixture"
            with self.assertRaises(B.ContractError):
                B.validate_sample_record(rec, exp)

    def test_rejects_gain_fit_and_searched_delay(self):
        with tempfile.TemporaryDirectory() as d:
            rec, exp = _sample_record(d)
            rec["delay_samples"] = 7
            with self.assertRaises(B.ContractError):
                B.validate_sample_record(rec, exp)
            rec["delay_samples"] = 0
            rec["normalization"]["gain_fit"] = True
            with self.assertRaises(B.ContractError):
                B.validate_sample_record(rec, exp)

    def test_rejects_wrong_weight_or_config_identity(self):
        with tempfile.TemporaryDirectory() as d:
            rec, exp = _sample_record(d)
            rec["weights_sha256"] = ["9" * 64]
            with self.assertRaises(B.ContractError):
                B.validate_sample_record(rec, exp)

    def test_rejects_tampered_and_fake_outputs(self):
        with tempfile.TemporaryDirectory() as d:
            rec, exp = _sample_record(d)
            npy = os.path.join(d, rec["output_npy"])
            B.write_npy_private(npy, np.zeros(rec["length"], dtype="float32"))
            with self.assertRaises(B.ContractError):
                B.verify_output_artifact(rec, d)
            # fake / non-finite output recomputed with a matching hash
            bad = np.full(rec["length"], np.nan, dtype="float32")
            B.write_npy_private(npy, bad)
            rec["output_npy_sha256"] = B.sha256_file(npy)
            rec["float32_output_sha256"] = B.float32_array_hash(bad)
            with self.assertRaises(B.ContractError):
                B.verify_output_artifact(rec, d)
            os.remove(npy)
            with self.assertRaises(B.ContractError):
                B.verify_output_artifact(rec, d)


class MetricTest(unittest.TestCase):
    def setUp(self):
        self.UB = B.load_upstream_backends()
        rng = np.random.default_rng(0)
        self.target = rng.normal(0, 0.1, 1600)
        self.inter = rng.normal(0, 0.1, 1600)
        self.mix = self.target + self.inter
        self.estimate = 0.9 * self.target + 0.01 * self.inter

    def test_si_sdri_is_recomputable_and_mismatch_is_rejected(self):
        m = self.UB.score_arm(self.estimate, self.target,
                              self.inter, self.mix)
        self.assertAlmostEqual(
            m["si_sdri_db"], m["si_sdr_db"] - m["mix_si_sdr_db"], places=6)
        self.assertEqual(B.metrics_match(m, m), [])
        bad = dict(m)
        bad["si_sdri_db"] = round(bad["si_sdri_db"] + 0.5, 6)
        self.assertTrue(B.metrics_match(m, bad))

    def test_groups_and_snr_pairing_are_complete(self):
        rows = []
        for i in range(20):
            snr = B.SNR_LEVELS_DB[i % 4]
            group = B.GROUP_USER if i < 8 else B.GROUP_CORPUS
            rows.append({"si_sdri_db": float(i), "group": group,
                         "snr_db": snr})
        by_group = B.aggregate(rows, lambda r: r["group"])
        self.assertEqual(by_group[B.GROUP_USER]["n"], 8)
        self.assertEqual(by_group[B.GROUP_CORPUS]["n"], 12)
        by_snr = B.aggregate(rows, lambda r: f"snr{r['snr_db']:+.0f}")
        self.assertEqual(len(by_snr), 4)
        for key in ("snr-5", "snr+0", "snr+5", "snr+10"):
            self.assertEqual(by_snr[key]["n"], 5)


class ResourceAndPrivacyTest(unittest.TestCase):
    def _trial(self, threads=1):
        return {
            "threads": threads,
            "cold_load_seconds": 0.4,
            "warm_load_seconds": 0.3,
            "infer_seconds": [1.0, 1.1],
            "max_rss_bytes": 900 * 1024 * 1024,
            "process": {"cpu_user_seconds": 0.8},
            "host": {"psi": {"cpu": "some 1.0 2.0"}},
            "network_guard": {"installed": True, "self_test_blocked": True},
        }

    def _bench(self):
        return {"per_threads": {
            "1": [self._trial(1), self._trial(1)],
            "4": [self._trial(4), self._trial(4)]}}

    def test_benchmark_bounds(self):
        B.validate_benchmarks(self._bench())
        missing = self._bench()
        missing["per_threads"]["4"].pop()
        with self.assertRaises(B.ContractError):
            B.validate_benchmarks(missing)
        too_many_threads = self._bench()
        too_many_threads["per_threads"]["4"][0]["threads"] = 8
        with self.assertRaises(B.ContractError):
            B.validate_benchmarks(too_many_threads)
        over_rss = self._bench()
        over_rss["per_threads"]["1"][0]["max_rss_bytes"] = 1 << 40
        with self.assertRaises(B.ContractError):
            B.validate_benchmarks(over_rss)
        no_warm = self._bench()
        no_warm["per_threads"]["1"][0]["warm_load_seconds"] = None
        with self.assertRaises(B.ContractError):
            B.validate_benchmarks(no_warm)
        online = self._bench()
        online["per_threads"]["1"][0]["network_guard"][
            "self_test_blocked"] = False
        with self.assertRaises(B.ContractError):
            B.validate_benchmarks(online)

    def test_private_modes(self):
        with tempfile.TemporaryDirectory() as d:
            root = os.path.join(d, "run")
            B.ensure_dir(root)
            p = os.path.join(root, "a.json")
            B.write_json_private(p, {"x": 1})
            self.assertEqual(B.private_mode_violations(root), [])
            os.chmod(p, 0o644)
            self.assertTrue(B.private_mode_violations(root))

    def test_media_leak_detection(self):
        with tempfile.TemporaryDirectory() as d:
            exp = os.path.join(d, "experiments", "voice-tse-realtse-offline")
            B.ensure_dir(exp)
            self.assertEqual(B.repo_media_hits(d, "experiments/voice-tse-realtse-offline"), [])
            B.write_bytes_private(os.path.join(exp, "leak.wav"), b"RIFF")
            hits = B.repo_media_hits(
                d, "experiments/voice-tse-realtse-offline")
            self.assertTrue(hits)


if __name__ == "__main__":
    unittest.main()
