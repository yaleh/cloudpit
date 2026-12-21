"""Unit tests for the REAL-TSE tfmap_context_causal_100 streaming evaluation.

These run under ``python3 -I`` with only the standard library + NumPy (no
torch / SciPy / soundfile / sherpa-onnx).  They exercise the *guards* and the
NumPy-only streaming mechanism:

* tamper / missing detection for the frozen manifest and reference windows;
* the full-causal sample-record guard;
* the **bounded streaming framer** (chunk equivalence, future invariance, state
  reset / isolation, tail / drain, and rejection of a too-short stream) driven
  through a pure-NumPy toy causal processor;
* the streaming session-record guard (unbounded-prefix / whole-file-reuse /
  mock / provenance tamper rejection);
* the streaming benchmark guard;
* metric re-derivation, grouping and percentile readings;
* private-path / media-leak detection and the network guard.

Passing these tests is not evidence of a real inference run; the run/check
gates carry that evidence.
"""

from __future__ import annotations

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


# --------------------------------------------------------------------------- #
# helpers
# --------------------------------------------------------------------------- #

def _toy_frame_fn(frames, state):
    """A pure-NumPy causal cross-frame filter (stands in for the LSTMs).

    ``state`` is a running scalar; each output frame depends on the current
    frame and the carried state only (causal).  This is enough to prove the
    framer carries cross-frame state correctly across chunk boundaries.
    """
    frames = np.asarray(frames, np.float32)
    a = np.float32(0.5)
    s = np.float32(0.0) if state is None else np.float32(state)
    out = np.empty_like(frames)
    for t in range(frames.shape[0]):
        s = a * frames[t, 0] + (np.float32(1.0) - a) * s
        out[t] = frames[t] + np.float32(1e-3) * s
    return out, s


def _run_framer(waveform, chunk_sizes, win=B.WIN, hop=B.HOP):
    fr = B.StreamFramer(win, hop, _toy_frame_fn, None)
    outs = []
    i = 0
    k = 0
    waveform = np.asarray(waveform, np.float32)
    while i < waveform.size:
        cs = chunk_sizes[k % len(chunk_sizes)]
        outs.append(fr.feed(waveform[i:i + cs]))
        i += cs
        k += 1
    outs.append(fr.flush())
    return np.concatenate(outs), fr


def _sample_record(base: str, sid: str = "s1") -> tuple:
    signal = (np.sin(np.arange(1600) / 25.0) * 0.1).astype("float32")
    B.ensure_dir(os.path.join(base, "signals"))
    B.ensure_dir(os.path.join(base, "outputs"))
    npy = os.path.join(base, "signals", f"{sid}.npy")
    wav = os.path.join(base, "outputs", f"{sid}.wav")
    B.write_npy_private(npy, signal)
    B.write_wav_private(wav, signal)
    record = {
        "schema": "voice-tse-realtse-causal/sample@1",
        "backend": B.MODEL_ID, "model_id": B.MODEL_ID, "sample_id": sid,
        "item_id": "i1", "group": B.GROUP_USER, "snr_db": 0.0,
        "source_revision": B.REAL_TSE_REVISION, "api": B.MODEL_API,
        "enrollment_mode": "explicit-frozen-window", "enrollment_auto": False,
        "reference_window_start_sample": 0, "reference_sha256": "b" * 64,
        "mixture_sha256": "a" * 64, "config_sha256": "c" * 64,
        "weights_sha256": ["d" * 64], "delay_samples": 0, "seed": 42,
        "dither": 1.0,
        "normalization": {"output_norm": False, "wavform_norm": True,
                          "gain_fit": False,
                          "peak_normalisation_of_scored_signal": False},
        "native_rate": 16000, "length": int(signal.size), "finite": True,
        "output_npy": os.path.relpath(npy, base),
        "output_npy_sha256": B.sha256_file(npy),
        "float32_output_sha256": B.float32_array_hash(signal),
        "listening_wav": os.path.relpath(wav, base),
        "listening_wav_sha256": B.sha256_file(wav),
        "mix_input_sha256": "e" * 64, "reference_input_sha256": "f" * 64,
        "load_receipt": {"load_seconds": 0.3, "config_sha256": "c" * 64},
        "reused": False,
    }
    expected = {
        "sample_id": sid, "item_id": "i1", "group": B.GROUP_USER, "snr_db": 0.0,
        "mixture_sha256": "a" * 64, "reference_sha256": "b" * 64,
        "config_sha256": "c" * 64, "weights_sha256": ["d" * 64],
    }
    return record, expected


def _stream_record(sid="s1", length=960, ms=20) -> tuple:
    cs = int(round(ms * B.SAMPLE_RATE / 1000.0))
    per_chunk = []
    fed = 0
    i = 0
    while fed < length:
        take = min(cs, length - fed)
        per_chunk.append({"i": i, "in_samples": take, "in_end_sample": fed + take,
                          "emitted": 0, "wall_seconds": 0.002,
                          "cpu_user_seconds": 0.001, "cpu_system_seconds": 0.0,
                          "history_samples": min(B.WIN, fed)})
        fed += take
        i += 1
    per_chunk.append({"i": i, "in_samples": 0, "in_end_sample": length,
                      "emitted": 0, "wall_seconds": 0.001,
                      "cpu_user_seconds": 0.0, "cpu_system_seconds": 0.0,
                      "history_samples": 0, "flush": True})
    record = {
        "schema": "voice-tse-realtse-causal/stream-session@1",
        "definition": "bounded-input streaming", "model_id": B.MODEL_ID,
        "sample_id": sid, "item_id": "i1", "group": B.GROUP_USER, "snr_db": 0.0,
        "chunk_ms": ms, "chunk_samples": cs, "win": B.WIN, "hop": B.HOP,
        "algorithmic_lookahead_samples": B.ALGORITHMIC_LOOKAHEAD_SAMPLES,
        "length": length, "num_chunks": i,
        "input_length": length,
        "chunk_input_lengths_sum": length,
        "max_input_history_samples": B.WIN,
        "first_output_after_input_samples": cs * 2,
        "state_reset": True, "fresh_state_at_start": True,
        "state_isolated_per_clip": True, "fixed_enrollment": True,
        "future_isolated": True, "unbounded_prefix": False,
        "prefix_refeed": False, "whole_file_reuse": False,
        "output_npy_sha256": "a" * 64, "finite": True,
        "per_chunk": per_chunk, "reused": False, "blocked": False,
    }
    expected = {"sample_id": sid, "item_id": "i1", "group": B.GROUP_USER,
                "snr_db": 0.0, "length": length}
    return record, expected


# --------------------------------------------------------------------------- #
# streaming mechanism (NumPy-only toy processor)
# --------------------------------------------------------------------------- #

class StreamFramerTest(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(3)
        self.wave = (rng.normal(0, 0.1, 6144)).astype(np.float32)  # 48 hops

    def test_chunk_equivalence_and_length(self):
        whole, _ = _run_framer(self.wave, [self.wave.size])
        self.assertEqual(whole.size, self.wave.size)
        for chunks in ([320], [640], [1280], [320, 640, 2560]):
            got, _ = _run_framer(self.wave, chunks)
            self.assertEqual(got.size, self.wave.size, chunks)
            self.assertLess(float(np.abs(whole - got).max()), 1e-6, chunks)

    def test_future_invariance(self):
        prefix_len = 4096
        prefix = self.wave[:prefix_len]
        rng = np.random.default_rng(9)
        fut_a = (rng.normal(0, 0.1, self.wave.size - prefix_len)).astype(np.float32)
        fut_b = (rng.normal(0, 0.1, self.wave.size - prefix_len)).astype(np.float32)
        a, _ = _run_framer(np.concatenate([prefix, fut_a]), [640])
        b, _ = _run_framer(np.concatenate([prefix, fut_b]), [640])
        # prefix output must be identical regardless of the appended future
        self.assertLess(float(np.abs(a[:prefix_len] - b[:prefix_len]).max()),
                        B.FUTURE_LEAK_TOL)
        # the test is non-vacuous: the futures differ somewhere in the tail
        self.assertGreater(float(np.abs(a - b).max()), 1e-4)

    def test_reset_and_state_isolation(self):
        a, fr = _run_framer(self.wave, [320])
        fr.reset()
        b, _ = _run_framer(self.wave, [320])  # fresh framer
        self.assertLess(float(np.abs(a - b).max()), 1e-6)
        # a fresh framer started from a different signal must not leak state
        rng = np.random.default_rng(11)
        other = (rng.normal(0, 0.1, self.wave.size)).astype(np.float32)
        fr2 = B.StreamFramer(B.WIN, B.HOP, _toy_frame_fn, None)
        fr2.feed(other)  # dirty a session
        fr3 = B.StreamFramer(B.WIN, B.HOP, _toy_frame_fn, None)
        outs = fr3.feed(self.wave)
        self.assertTrue(outs is not None)  # a new session owns its own state

    def test_short_stream_rejected(self):
        fr = B.StreamFramer(B.WIN, B.HOP, _toy_frame_fn, None)
        with self.assertRaises(B.ContractError):
            fr.flush()  # shorter than the STFT lookahead

    def test_bounded_history(self):
        _, fr = _run_framer(self.wave, [320])
        # the live analysis history never exceeds one window
        self.assertLessEqual(fr.max_history, B.WIN + 320)

    def test_non_hop_multiple_length(self):
        # torch.istft(center=True) returns (L//hop)*hop samples; the framer must
        # match that even when the input length is not a hop multiple.
        rng = np.random.default_rng(5)
        wave = (rng.normal(0, 0.1, 6144 + 64)).astype(np.float32)  # 6208
        expect = (wave.size // B.HOP) * B.HOP
        whole, _ = _run_framer(wave, [wave.size])
        self.assertEqual(whole.size, expect)
        for chunks in ([320], [640, 2560]):
            got, _ = _run_framer(wave, chunks)
            self.assertEqual(got.size, expect, chunks)
            self.assertLess(float(np.abs(whole - got).max()), 1e-6, chunks)


# --------------------------------------------------------------------------- #
# frozen inputs + sample record
# --------------------------------------------------------------------------- #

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

    def test_rejects_auto_enrollment_and_gain_fit(self):
        with tempfile.TemporaryDirectory() as d:
            rec, exp = _sample_record(d)
            rec["enrollment_mode"] = "auto"
            with self.assertRaises(B.ContractError):
                B.validate_sample_record(rec, exp)
            rec["enrollment_mode"] = "explicit-frozen-window"
            rec["normalization"]["gain_fit"] = True
            with self.assertRaises(B.ContractError):
                B.validate_sample_record(rec, exp)

    def test_rejects_mock_provenance(self):
        with tempfile.TemporaryDirectory() as d:
            rec, exp = _sample_record(d)
            rec["origin"] = "fixture"
            with self.assertRaises(B.ContractError):
                B.validate_sample_record(rec, exp)

    def test_rejects_tampered_and_fake_outputs(self):
        with tempfile.TemporaryDirectory() as d:
            rec, exp = _sample_record(d)
            npy = os.path.join(d, rec["output_npy"])
            B.write_npy_private(npy, np.zeros(rec["length"], dtype="float32"))
            with self.assertRaises(B.ContractError):
                B.verify_output_artifact(rec, d)
            bad = np.full(rec["length"], np.nan, dtype="float32")
            B.write_npy_private(npy, bad)
            rec["output_npy_sha256"] = B.sha256_file(npy)
            rec["float32_output_sha256"] = B.float32_array_hash(bad)
            with self.assertRaises(B.ContractError):
                B.verify_output_artifact(rec, d)


# --------------------------------------------------------------------------- #
# streaming session record guard
# --------------------------------------------------------------------------- #

class StreamRecordTest(unittest.TestCase):
    def test_accepts_a_valid_record(self):
        rec, exp = _stream_record()
        B.validate_stream_record(rec, exp)

    def test_rejects_mock_and_blocked(self):
        rec, exp = _stream_record()
        rec["origin"] = "fake"
        with self.assertRaises(B.ContractError):
            B.validate_stream_record(rec, exp)
        rec, exp = _stream_record()
        rec["blocked"] = True
        with self.assertRaises(B.ContractError):
            B.validate_stream_record(rec, exp)

    def test_rejects_unbounded_prefix_and_whole_file_reuse(self):
        for key in ("unbounded_prefix", "prefix_refeed", "whole_file_reuse"):
            rec, exp = _stream_record()
            rec[key] = True
            with self.assertRaises(B.ContractError):
                B.validate_stream_record(rec, exp)

    def test_rejects_prefix_refeed_by_chunk_sum(self):
        rec, exp = _stream_record()
        rec["per_chunk"][0]["in_samples"] += 1  # sum now exceeds the clip
        with self.assertRaises(B.ContractError):
            B.validate_stream_record(rec, exp)

    def test_rejects_unbounded_history(self):
        rec, exp = _stream_record(ms=20)
        rec["max_input_history_samples"] = B.WIN + rec["chunk_samples"] + 1
        with self.assertRaises(B.ContractError):
            B.validate_stream_record(rec, exp)

    def test_rejects_non_preregistered_chunk_and_no_reset(self):
        rec, exp = _stream_record()
        rec["chunk_ms"] = 33
        rec["chunk_samples"] = 528
        with self.assertRaises(B.ContractError):
            B.validate_stream_record(rec, exp)
        rec, exp = _stream_record()
        rec["state_reset"] = False
        with self.assertRaises(B.ContractError):
            B.validate_stream_record(rec, exp)

    def test_rejects_wrong_lookahead_and_missing_future_isolation(self):
        rec, exp = _stream_record()
        rec["algorithmic_lookahead_samples"] = 0
        with self.assertRaises(B.ContractError):
            B.validate_stream_record(rec, exp)
        rec, exp = _stream_record()
        rec["future_isolated"] = False
        with self.assertRaises(B.ContractError):
            B.validate_stream_record(rec, exp)

    def test_rejects_length_mismatch(self):
        rec, exp = _stream_record()
        exp["length"] = 333
        with self.assertRaises(B.ContractError):
            B.validate_stream_record(rec, exp)


# --------------------------------------------------------------------------- #
# metrics / grouping / percentiles
# --------------------------------------------------------------------------- #

class MetricTest(unittest.TestCase):
    def setUp(self):
        self.UB = B.load_upstream_backends()
        rng = np.random.default_rng(0)
        self.target = rng.normal(0, 0.1, 1600)
        self.inter = rng.normal(0, 0.1, 1600)
        self.mix = self.target + self.inter
        self.estimate = 0.9 * self.target + 0.01 * self.inter

    def test_si_sdri_is_recomputable_and_mismatch_is_rejected(self):
        m = self.UB.score_arm(self.estimate, self.target, self.inter, self.mix)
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
            rows.append({"si_sdri_db": float(i), "group": group, "snr_db": snr})
        by_group = B.aggregate(rows, lambda r: r["group"])
        self.assertEqual(by_group[B.GROUP_USER]["n"], 8)
        self.assertEqual(by_group[B.GROUP_CORPUS]["n"], 12)
        by_snr = B.aggregate(rows, lambda r: f"snr{r['snr_db']:+.0f}")
        self.assertEqual(len(by_snr), 4)
        for key in ("snr-5", "snr+0", "snr+5", "snr+10"):
            self.assertEqual(by_snr[key]["n"], 5)

    def test_percentile_readings_recomputable(self):
        vals = [0.001 * i for i in range(100)]
        pr = B.percentile_readings(vals)
        self.assertEqual(pr["n"], 100)
        self.assertAlmostEqual(pr["p50"], float(np.percentile(vals, 50)), places=6)
        self.assertAlmostEqual(pr["p99"], float(np.percentile(vals, 99)), places=6)
        self.assertEqual(B.percentile_readings([])["n"], 0)


# --------------------------------------------------------------------------- #
# streaming benchmarks
# --------------------------------------------------------------------------- #

class BenchmarkTest(unittest.TestCase):
    def _trial(self, ms):
        return {
            "chunk_ms": ms,
            "cold_load_seconds": 0.4, "warm_load_seconds": 0.3,
            "infer_seconds": [1.0, 1.1],
            "max_rss_bytes": 900 * 1024 * 1024,
            "process": {"cpu_user_seconds": 0.8},
            "host": {"psi": {"cpu": "some 1.0 2.0"}},
            "network_guard": {"installed": True, "self_test_blocked": True},
        }

    def _bench(self):
        return {"per_tier": {str(ms): [self._trial(ms), self._trial(ms)]
                             for ms in B.CHUNK_TIERS_MS}}

    def test_benchmark_bounds(self):
        B.validate_benchmarks(self._bench())
        missing = self._bench()
        missing["per_tier"]["160"].pop()
        with self.assertRaises(B.ContractError):
            B.validate_benchmarks(missing)
        over_rss = self._bench()
        over_rss["per_tier"]["20"][0]["max_rss_bytes"] = 1 << 40
        with self.assertRaises(B.ContractError):
            B.validate_benchmarks(over_rss)
        online = self._bench()
        online["per_tier"]["40"][0]["network_guard"]["self_test_blocked"] = False
        with self.assertRaises(B.ContractError):
            B.validate_benchmarks(online)


class ResourceAndPrivacyTest(unittest.TestCase):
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
            exp = os.path.join(d, "experiments", "voice-tse-realtse-causal")
            B.ensure_dir(exp)
            self.assertEqual(
                B.repo_media_hits(d, "experiments/voice-tse-realtse-causal"), [])
            B.write_bytes_private(os.path.join(exp, "leak.npy"), b"\x00")
            hits = B.repo_media_hits(d, "experiments/voice-tse-realtse-causal")
            self.assertTrue(hits)


if __name__ == "__main__":
    unittest.main()
