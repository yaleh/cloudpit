"""Acceptance unit tests for the TSE model comparison.

These run under ``python3 -I -m unittest discover`` — i.e. with only the standard
library plus NumPy (1.26.x); SciPy, torch, soundfile and sherpa-onnx are absent
in that interpreter.  So every heavy dependency must stay lazy, and the tests
exercise the pure contract / scoring / admission / verifier logic on synthetic
fixtures.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
import wave

# ``-I`` implies ``-P``: the experiment directory is not on sys.path.
_HERE = os.path.dirname(os.path.abspath(__file__))
_EXP = os.path.dirname(_HERE)
if _EXP not in sys.path:
    sys.path.insert(0, _EXP)

import numpy as np  # noqa: E402

import backends as B  # noqa: E402
import check_compare as C  # noqa: E402
import run_compare as R  # noqa: E402


# --------------------------------------------------------------------------- #
# fixture builders
# --------------------------------------------------------------------------- #

def _write_wav(path, samples_int16, rate=16000):
    import array
    a = array.array("h", [int(x) for x in samples_int16])
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(a.tobytes())


def _tone(n, seed):
    # deterministic, non-zero, non-clipping int16 tone
    x = np.arange(n, dtype=np.float64)
    return (3000.0 * np.sin(2 * np.pi * (0.01 + seed * 0.001) * x)).astype(np.int16)


def _build_synthetic_corpus(root):
    """Create a valid 5-sample / 20-mixture corpus + manifest under ``root``."""
    os.makedirs(os.path.join(root, "audio"), exist_ok=True)
    items = []
    samples = []
    for idx in range(5):
        lang = "en" if idx < 3 else "zh"
        item_id = f"item-{idx}"
        # reference source (3 s = 48000 samples at 16k)
        src = _tone(48000, idx)
        src_path = os.path.join(root, f"{item_id}-src.wav")
        _write_wav(src_path, src)
        src_sha = B.sha256_file(src_path)
        pcm_hash = B.float32_pcm_hash(src[0:48000])
        # clean evaluation segment
        clean = _tone(4000, idx + 10)
        clean_path = os.path.join(root, "audio", f"{item_id}-clean.wav")
        _write_wav(clean_path, clean)
        clean_sha = B.sha256_file(clean_path)
        mixtures = []
        for snr in B.SNR_LEVELS_DB:
            sid = f"{item_id}__snr{snr:+.0f}"
            mix = _tone(4000, idx + 20)
            sep = _tone(4000, idx + 30)
            inter = _tone(4000, idx + 40)
            mix_path = os.path.join(root, "audio", f"{sid}-mix.wav")
            sep_path = os.path.join(root, "audio", f"{sid}-sep.wav")
            inter_path = os.path.join(root, f"{sid}-inter.wav")
            _write_wav(mix_path, mix)
            _write_wav(sep_path, sep)
            _write_wav(inter_path, inter)
            mixtures.append({
                "sample_id": sid,
                "snr_db": snr,
                "measured_snr_db": snr,
                "interferer": {
                    "path": inter_path, "sha256": B.sha256_file(inter_path),
                    "relative_path": os.path.basename(inter_path),
                    "window_start_sample": 0,
                },
                "interferer_gain": 1.0,
                "peak_normalisation_gain": 1.0,
                "mix": {"path": os.path.relpath(mix_path, root),
                        "sha256": B.sha256_file(mix_path)},
                "separated": {"path": os.path.relpath(sep_path, root),
                              "sha256": B.sha256_file(sep_path)},
            })
        samples.append({
            "item_id": item_id, "language": lang,
            "reference": "hello world", "reference_source": "synthetic",
            "unit": "word", "evaluation_seconds": 0.25,
            "enrollment": {
                "mode": "same_recording", "seconds": 3.0,
                "source_path": src_path, "source_sha256": src_sha,
                "source_record_id": item_id, "window_start_sample": 0,
                "sample_sha256": pcm_hash,
            },
            "clean": {"path": os.path.relpath(clean_path, root),
                      "sha256": clean_sha},
            "mixtures": mixtures,
        })
        items.append({"item_id": item_id})
    manifest = {"schema": B.FROZEN_MANIFEST_SCHEMA, "status": "complete",
                "samples": samples, "items": items}
    mpath = os.path.join(root, "manifest.json")
    with open(mpath, "w") as fh:
        json.dump(manifest, fh)
    return manifest, mpath


# --------------------------------------------------------------------------- #
# contract / frozen-corpus tests
# --------------------------------------------------------------------------- #

class ContractTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vtmc-test-")
        self.manifest, self.mpath = _build_synthetic_corpus(self.tmp)

    def test_valid_contract(self):
        contract = B.build_contract(self.manifest, self.tmp)
        self.assertEqual(contract["total_mixtures"], 20)
        self.assertEqual(contract["groups"][B.GROUP_USER], 8)
        self.assertEqual(contract["groups"][B.GROUP_CORPUS], 12)
        self.assertEqual(len(contract["references"]), 5)

    def test_tampered_clean_rejected(self):
        clean = self.manifest["samples"][0]["clean"]
        _write_wav(os.path.join(self.tmp, clean["path"]), _tone(4000, 99))
        with self.assertRaises(B.ContractError):
            B.build_contract(self.manifest, self.tmp)

    def test_missing_mixture_rejected(self):
        mix = self.manifest["samples"][0]["mixtures"][0]["mix"]
        os.remove(os.path.join(self.tmp, mix["path"]))
        with self.assertRaises(B.ContractError):
            B.build_contract(self.manifest, self.tmp)

    def test_reference_pcm_hash_mismatch_rejected(self):
        self.manifest["samples"][0]["enrollment"]["sample_sha256"] = "0" * 64
        with self.assertRaises(B.ContractError):
            B.build_contract(self.manifest, self.tmp)

    def test_reference_source_tampered_rejected(self):
        enroll = self.manifest["samples"][1]["enrollment"]
        _write_wav(enroll["source_path"], _tone(48000, 77))
        with self.assertRaises(B.ContractError):
            B.build_contract(self.manifest, self.tmp)

    def test_wrong_group_split_rejected(self):
        # turn a zh item into en -> 4 user / 16 corpus
        self.manifest["samples"][3]["language"] = "en"
        with self.assertRaises(B.ContractError):
            B.build_contract(self.manifest, self.tmp)

    def test_missing_source_rejected(self):
        os.remove(self.manifest["samples"][2]["enrollment"]["source_path"])
        with self.assertRaises(B.ContractError):
            B.build_contract(self.manifest, self.tmp)

    def test_read_wav_rejects_wrong_rate(self):
        p = os.path.join(self.tmp, "bad-rate.wav")
        _write_wav(p, _tone(100, 1), rate=8000)
        with self.assertRaises(B.ContractError):
            B.read_wav_float16k(p)


# --------------------------------------------------------------------------- #
# scoring tests
# --------------------------------------------------------------------------- #

class ScoringTests(unittest.TestCase):
    def test_float32_pcm_hash_matches_manifest_formula(self):
        pcm = np.array([0, 1000, -1000, 32767, -32768], dtype=np.int16)
        # struct-packed float32 must equal NumPy's float32 of value/32768
        expected = B.sha256_bytes(
            (np.asarray(pcm, dtype=np.float64) / 32768.0).astype("<f4").tobytes())
        self.assertEqual(B.float32_pcm_hash(pcm), expected)

    def test_scale_invariance_of_si_sdr(self):
        rng = np.random.default_rng(0)
        s = rng.standard_normal(2000)
        noise = rng.standard_normal(2000)
        x = s + 0.3 * noise  # non-degenerate residual
        m = B.metrics_from_stats(B.stats_for(x, s, None))
        m2 = B.metrics_from_stats(B.stats_for(3.0 * x, 5.0 * s, None))
        self.assertAlmostEqual(m["si_sdr_db"], m2["si_sdr_db"], places=5)

    def test_si_sdri_is_difference_from_mixture(self):
        rng = np.random.default_rng(1)
        s = rng.standard_normal(2000)
        i = rng.standard_normal(2000)
        mix = s + i
        out = s + 0.1 * i
        metrics = B.score_arm(out, s, i, mix)
        expect = (B.metrics_from_stats(B.stats_for(out, s, i))["si_sdr_db"]
                  - B.metrics_from_stats(B.stats_for(mix, s, i))["si_sdr_db"])
        self.assertAlmostEqual(metrics["si_sdri_db"], round(expect, 6), places=6)
        self.assertIn("target_retention_db", metrics)
        self.assertIn("interference_leakage_db", metrics)

    def test_length_mismatch_rejected(self):
        with self.assertRaises(B.ContractError):
            B.stats_for(np.zeros(10), np.zeros(11), None)

    def test_resample_length_arithmetic(self):
        self.assertEqual(B.resample_length(128000, 1, 2), 64000)
        self.assertEqual(B.resample_length(110400, 1, 2), 55200)
        self.assertEqual(B.resample_length(64000, 2, 1), 128000)

    def test_fixed_delay_alignment_preserves_length(self):
        x = np.arange(10, dtype=np.float64)
        y = B.align_fixed_delay(x, 2)
        self.assertEqual(y.size, x.size)
        self.assertEqual(list(y[:8]), list(x[2:]))
        self.assertEqual(list(y[8:]), [0.0, 0.0])
        # negative delay prepends zeros
        z = B.align_fixed_delay(x, -2)
        self.assertEqual(list(z[:2]), [0.0, 0.0])
        self.assertEqual(list(z[2:]), list(x[:8]))

    def test_zero_delay_is_identity(self):
        x = np.arange(5, dtype=np.float64)
        self.assertTrue(np.array_equal(B.align_fixed_delay(x, 0), x))


# --------------------------------------------------------------------------- #
# MeanFlow admission tests (pre-scoring, fail-closed)
# --------------------------------------------------------------------------- #

class AdmissionTests(unittest.TestCase):
    def _cand(self, weights_license):
        return {
            "id": "meanflow",
            "license": {"code": "MIT", "weights": weights_license,
                        "evidence": ["LICENSE=MIT (code)", "no weight licence"]},
        }

    def test_unverified_weight_license_blocks(self):
        rec = R.meanflow_admission("/tmp", self._cand("unverified"))
        self.assertFalse(rec["admitted"])
        self.assertEqual(rec["status"], "not-evaluated")
        self.assertEqual(rec["precise_reason"], "weight-license-unverifiable")
        self.assertTrue(rec["blocker"])
        # compatibility / resource not evaluated because licence failed first
        self.assertFalse(rec["compatibility"]["evaluated"])
        self.assertFalse(rec["resource"]["evaluated"])
        # no quality metric is read during admission
        self.assertNotIn("metrics", json.dumps(rec).lower())

    def test_verified_weight_license_admits(self):
        rec = R.meanflow_admission("/tmp", self._cand("Apache-2.0"))
        self.assertTrue(rec["admitted"])
        self.assertEqual(rec["status"], "admitted")

    def test_candidates_meanflow_is_not_admitted(self):
        cands = B.read_json(os.path.join(_EXP, "candidates.json"))
        cmap = {c["id"]: c for c in cands["candidates"]}
        rec = R.meanflow_admission("/tmp", cmap["meanflow"])
        self.assertFalse(rec["admitted"])
        self.assertEqual(rec["precise_reason"], "weight-license-unverifiable")


# --------------------------------------------------------------------------- #
# verifier tests — mock / reused / tampered runs are rejected
# --------------------------------------------------------------------------- #

class VerifierTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vtmc-run-")
        self.manifest, _ = _build_synthetic_corpus(self.tmp)
        self.contract = B.build_contract(self.manifest, self.tmp)
        self.contract["contract_sha256"] = B.contract_sha256(self.contract)
        self.rdir = os.path.join(self.tmp, "run")
        os.makedirs(self.rdir)
        self._write_contract_and_prereg()
        self.cands = B.read_json(os.path.join(_EXP, "candidates.json"))
        self.cmap = {c["id"]: c for c in self.cands["candidates"]}

    def _write_contract_and_prereg(self):
        B.write_json_private(os.path.join(self.rdir, "contract.json"), self.contract)
        B.write_json_private(os.path.join(self.rdir, "preregistration.json"), {
            "meanflow_admission": {"admitted": False, "status": "not-evaluated",
                                   "precise_reason": "weight-license-unverifiable",
                                   "blocker": "no weight licence",
                                   "license": {}},
        })
        B.write_json_private(os.path.join(self.rdir, "meanflow_not_evaluated.json"), {
            "status": "not-evaluated", "precise_reason": "weight-license-unverifiable",
            "no_outputs": True,
        })

    def _checker(self):
        ck = C.Checker(self.tmp, "run")
        ck.contract = self.contract
        ck.cmap = self.cmap
        ck.admission = {"admitted": False, "status": "not-evaluated",
                        "precise_reason": "weight-license-unverifiable"}
        return ck

    def _make_backend_samples(self, backend, mutate=None):
        d = os.path.join(self.rdir, backend, "samples")
        os.makedirs(d, exist_ok=True)
        sig = os.path.join(self.rdir, backend, "signals")
        out = os.path.join(self.rdir, backend, "outputs")
        os.makedirs(sig, exist_ok=True)
        os.makedirs(out, exist_ok=True)
        cand = self.cmap[backend]
        for item in self.contract["items"]:
            for m in item["mixtures"]:
                sid = m["sample_id"]
                arr = np.zeros(4000, dtype=np.float32)
                np.save(os.path.join(sig, f"{sid}.npy"), arr)
                B.write_wav_private(os.path.join(out, f"{sid}.wav"), arr)
                rec = {
                    "backend": backend, "sample_id": sid,
                    "item_id": item["item_id"], "group": item["group"],
                    "language": item["language"], "snr_db": m["snr_db"],
                    "weights_sha256": [w["sha256"] for w in cand["weights"]
                                       if "sha256" in w],
                    "source_revision": cand["source"]["revision"],
                    "reused": False, "length": 4000, "finite": True,
                    "native_rate": 16000,
                    "normalization": {"output_norm": False},
                    "delay_samples": 0,
                    "output_npy": os.path.relpath(os.path.join(sig, f"{sid}.npy"), self.rdir),
                    "output_npy_sha256": B.sha256_file(os.path.join(sig, f"{sid}.npy")),
                    "listening_wav": os.path.relpath(os.path.join(out, f"{sid}.wav"), self.rdir),
                    "listening_wav_sha256": B.sha256_file(os.path.join(out, f"{sid}.wav")),
                    "metrics_native": {"si_sdr_db": 0.0, "snr_db": 0.0,
                                       "target_retention_db": 0.0,
                                       "si_sdri_db": 0.0, "aligned_length": 4000},
                }
                if mutate and sid == mutate[0]:
                    rec.update(mutate[1])
                B.write_json_private(os.path.join(d, f"{sid}.json"), rec)

    def test_full_run_passes(self):
        self._make_backend_samples("wesep")
        self._make_backend_samples("usef")
        ck = self._checker()
        ck.check_real_full_run()
        self.assertEqual(ck.failures, [])

    def test_mock_provenance_rejected(self):
        self._make_backend_samples("wesep")
        self._make_backend_samples("usef",
                                   mutate=("item-0__snr-5", {"downsample": "mock"}))
        ck = self._checker()
        ck.check_real_full_run()
        self.assertTrue(any("mock" in f for f in ck.failures))

    def test_random_weights_rejected(self):
        self._make_backend_samples("wesep")
        self._make_backend_samples("usef",
                                   mutate=("item-0__snr-5",
                                           {"weights_sha256": ["0" * 64]}))
        ck = self._checker()
        ck.check_real_full_run()
        self.assertTrue(any("weight identity" in f for f in ck.failures))

    def test_reused_backend_rejected(self):
        self._make_backend_samples("wesep")
        self._make_backend_samples("usef",
                                   mutate=("item-0__snr-5", {"reused": True}))
        ck = self._checker()
        ck.check_real_full_run()
        self.assertTrue(any("reused" in f for f in ck.failures))

    def test_missing_output_rejected(self):
        self._make_backend_samples("wesep")
        self._make_backend_samples("usef")
        os.remove(os.path.join(self.rdir, "usef", "samples", "item-0__snr-5.json"))
        ck = self._checker()
        ck.check_real_full_run()
        self.assertTrue(any("20 outputs" in f for f in ck.failures))

    def test_tampered_output_rejected(self):
        self._make_backend_samples("wesep")
        self._make_backend_samples("usef")
        # overwrite the npy without updating the recorded hash
        p = os.path.join(self.rdir, "wesep", "signals", "item-0__snr-5.npy")
        np.save(p, np.ones(4000, dtype=np.float32))
        ck = self._checker()
        ck.check_real_full_run()
        self.assertTrue(any("hash mismatch" in f for f in ck.failures))

    def test_blocked_report_rejected(self):
        self._make_backend_samples("wesep")
        self._make_backend_samples("usef")
        B.write_json_private(os.path.join(self.rdir, "wesep_blocked.json"),
                             {"status": "blocked"})
        ck = self._checker()
        ck.check_real_full_run()
        self.assertTrue(any("blocked" in f for f in ck.failures))

    def test_meanflow_outputs_without_admission_rejected(self):
        self._make_backend_samples("wesep")
        self._make_backend_samples("usef")
        self._make_backend_samples("meanflow")
        ck = self._checker()
        ck.check_real_full_run()
        self.assertTrue(any("meanflow" in f for f in ck.failures))


if __name__ == "__main__":
    unittest.main()
