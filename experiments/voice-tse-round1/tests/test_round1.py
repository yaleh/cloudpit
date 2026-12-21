#!/usr/bin/env python3
"""Round-1 tests: determinism, SNR accuracy, input validation, blocked reports.

Run from the repository root::

    python3 -m unittest discover -s experiments/voice-tse-round1/tests -v

Every test that executes the pipeline uses a temporary output root; nothing is
written under the real private root and no audio enters the repository.
"""

from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
EXPERIMENT_DIR = os.path.dirname(HERE)
sys.path.insert(0, EXPERIMENT_DIR)

import run_round1 as run  # noqa: E402


def write_wav(path, samples, sample_rate=16000, channels=1, width=2):
    """Write a tiny PCM wav (test fixture); values are int16-domain integers."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(width)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for value in samples:
            frames += int(value).to_bytes(2, "little", signed=True)
        if channels != 1:  # duplicate the mono stream across channels
            interleaved = bytearray()
            for i in range(0, len(frames), 2):
                interleaved += frames[i:i + 2] * channels
            frames = interleaved
        wf.writeframes(bytes(frames))
    return path


def tone(seconds, amplitude=8000, frequency=220.0, sample_rate=16000):
    n = int(seconds * sample_rate)
    return [
        int(amplitude * math.sin(2 * math.pi * frequency * i / sample_rate))
        for i in range(n)
    ]


class MixingContractTest(unittest.TestCase):
    """AC1: reproduced PCM + manifest core parameters + measured SNR."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="tse-round1-mix-")
        self.np = run._numpy()
        self.target = tone(2.0, amplitude=9000, frequency=180.0)
        self.interferer = tone(2.0, amplitude=11000, frequency=340.0)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_mixed_pcm_is_reproducible(self):
        np = self.np
        t = np.asarray(self.target, dtype=np.float64) / 32768.0
        i = np.asarray(self.interferer, dtype=np.float64) / 32768.0

        first = run.mix_at_snr(t, i, 0.0)
        second = run.mix_at_snr(t, i, 0.0)
        self.assertTrue(np.array_equal(first["mix"], second["mix"]),
                        "equal inputs must give bit-identical mixtures")

        first_wav = write_wav(os.path.join(self.tmp, "a.wav"), np.round(first["mix"] * 32767))
        second_wav = write_wav(os.path.join(self.tmp, "b.wav"), np.round(second["mix"] * 32767))
        with open(first_wav, "rb") as fa, open(second_wav, "rb") as fb:
            self.assertEqual(fa.read(), fb.read(), "stored mixture PCM must be identical")

    def test_measured_snr_matches_every_pre_registered_level(self):
        np = self.np
        t = np.asarray(self.target, dtype=np.float64) / 32768.0
        i = np.asarray(self.interferer, dtype=np.float64) / 32768.0
        for snr in run.SNR_LEVELS_DB:
            mixed = run.mix_at_snr(t, i, snr)
            self.assertLessEqual(abs(mixed["measured_snr_db"] - snr), 0.1,
                                 f"requested {snr} dB, measured {mixed['measured_snr_db']}")
            self.assertLessEqual(float(np.max(np.abs(mixed["mix"]))), run.PEAK_CEILING + 1e-9)
            # the mixture really is target + interferer
            self.assertTrue(np.allclose(mixed["mix"], mixed["target"] + mixed["interferer"]))

    def test_manifest_core_parameters_are_reproducible(self):
        args_a = run.parse_args(["--dry-run", "--out", os.path.join(self.tmp, "a")])
        args_b = run.parse_args(["--dry-run", "--out", os.path.join(self.tmp, "b")])
        args_a.snr_levels = tuple(run.SNR_LEVELS_DB)
        args_b.snr_levels = tuple(run.SNR_LEVELS_DB)
        plan_a = run.build_plan(os.path.join(self.tmp, "a"), args_a)
        plan_b = run.build_plan(os.path.join(self.tmp, "b"), args_b)
        core = lambda p: {
            "seed": p["seed"],
            "snr": p["pre_registered_snr_levels_db"],
            "rule": p["selection_rule"],
            "snr_definition": p["snr_definition"],
            "items": [(i["item_id"], i["sha256"]) for i in p["items"]],
            "sources": [(s["root_name"], s["pool_digest_sha256"]) for s in p["sources"]],
            "probe_order": p["probe_order"],
        }
        self.assertEqual(core(plan_a), core(plan_b),
                         "the same seed and inputs must give the same manifest core")
        self.assertEqual(plan_a["seed"], 42)
        self.assertEqual(tuple(plan_a["pre_registered_snr_levels_db"]), (-5.0, 0.0, 5.0, 10.0))

    def test_interferer_choice_is_deterministic(self):
        pool = [
            {"path": f"/x/{name}.wav", "sha256": name, "relative_path": name,
             "duration_seconds": 12.0}
            for name in ("a", "b", "c", "d")
        ]
        picks = {run.pick_interferer(pool, "item-1", 0.0, 8.0)["sha256"] for _ in range(5)}
        self.assertEqual(len(picks), 1, "interferer selection must be deterministic")
        other = run.pick_interferer(pool, "item-2", 0.0, 8.0)
        self.assertIn(other["sha256"], {p["sha256"] for p in pool})


class InputValidationTest(unittest.TestCase):
    """AC1: fail closed on non-mono, wrong rate, empty and zero-level audio."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="tse-round1-input-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_rejects_non_mono(self):
        path = write_wav(os.path.join(self.tmp, "stereo.wav"), tone(0.5), channels=2)
        with self.assertRaises(run.InputError):
            run.read_wav(path)

    def test_rejects_wrong_sample_rate(self):
        path = write_wav(os.path.join(self.tmp, "8k.wav"), tone(0.5, sample_rate=8000),
                         sample_rate=8000)
        with self.assertRaises(run.InputError):
            run.read_wav(path)

    def test_rejects_empty_audio(self):
        path = write_wav(os.path.join(self.tmp, "empty.wav"), [])
        with self.assertRaises(run.InputError):
            run.read_wav(path)

    def test_rejects_non_16bit_pcm(self):
        path = os.path.join(self.tmp, "8bit.wav")
        with wave.open(path, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(1)
            wf.setframerate(16000)
            wf.writeframes(bytes([128] * 100))
        with self.assertRaises(run.InputError):
            run.read_wav(path)

    def test_zero_level_audio_fails_closed(self):
        silent = write_wav(os.path.join(self.tmp, "silent.wav"), [0] * 16000)
        with self.assertRaises(run.InputError):
            run.read_wav(silent)
        np = run._numpy()
        with self.assertRaises(run.InputError):
            run.mix_at_snr(np.zeros(1000), np.ones(1000) * 0.1, 0.0)
        with self.assertRaises(run.InputError):
            run.mix_at_snr(np.ones(1000) * 0.1, np.zeros(1000), 0.0)


class BackendClassificationTest(unittest.TestCase):
    """AC2: embeddings are classified as speaker embeddings, never TSE."""

    def test_embedding_backends_are_not_tse(self):
        by_id = {entry["id"]: entry for entry in run.CANDIDATE_BACKENDS}
        for name in ("sherpa-onnx-campplus-embedding", "wespeaker-embedding"):
            entry = by_id[name]
            self.assertEqual(entry["kind"], "speaker_embedding")
            self.assertFalse(entry["round1_selectable"])
            self.assertIn("NOT", entry["note"])
        self.assertEqual(by_id["voxlock"]["kind"], "tse")
        self.assertTrue(by_id["voxlock"]["round1_selectable"])
        self.assertEqual(by_id["sherpa-onnx-sense-voice"]["kind"], "asr_offline")

    def test_only_a_tse_kind_can_be_selected_as_separation_backend(self):
        probes = [
            {"id": "embedding", "kind": "speaker_embedding", "round1_selectable": True,
             "available": True, "probe": "x", "detail": "x"},
            {"id": "asr", "kind": "asr_offline", "round1_selectable": True,
             "available": True, "probe": "x", "detail": "x"},
        ]
        self.assertIsNone(run.select_backend(probes, run.TSE_KINDS))

    def test_plan_lists_sources_snr_seed_probe_order_and_private_root(self):
        result = subprocess.run(
            [sys.executable, os.path.join(EXPERIMENT_DIR, "run_round1.py"),
             "--dry-run", "--out", os.path.join(tempfile.mkdtemp(prefix="tse-plan-"), "root")],
            capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["mode"], "dry-run")
        self.assertEqual(len(payload["sources"]), 2, "both pre-registered source roots")
        self.assertEqual(payload["snr_levels_db"], [-5.0, 0.0, 5.0, 10.0])
        self.assertEqual(payload["seed"], 42)
        self.assertTrue(payload["probe_order"])
        self.assertFalse(payload["network"]["dry_run_online"])


class BlockedReportTest(unittest.TestCase):
    """AC5: a missing backend keeps samples and yields a blocked report."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="tse-round1-blocked-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _run(self, backend):
        out_root = os.path.join(self.tmp, backend)
        result = subprocess.run(
            [sys.executable, os.path.join(EXPERIMENT_DIR, "run_round1.py"),
             "--out", out_root, "--block-backend", backend, "--no-provision",
             "--quota", "en=1,zh=1", "--snr-levels", "0"],
            capture_output=True, text=True,
        )
        with open(os.path.join(out_root, "report.json"), "r", encoding="utf-8") as fh:
            report = json.load(fh)
        with open(os.path.join(out_root, "manifest.json"), "r", encoding="utf-8") as fh:
            manifest = json.load(fh)
        return result, out_root, report, manifest

    def test_missing_tse_backend_reports_blocked_and_keeps_samples(self):
        result, out_root, report, manifest = self._run("tse")
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertEqual(report["status"], "blocked")
        self.assertEqual(manifest["status"], "blocked")
        missing = {entry["component"] for entry in report["missing_dependencies"]}
        self.assertIn("voxlock", missing)
        for entry in report["missing_dependencies"]:
            self.assertTrue(entry["probe"], "each blocker names its probe command")
            self.assertTrue(entry["error"], "each blocker carries the probe error")
        self.assertTrue(report["completed_steps"], "completed steps are recorded")
        self.assertTrue(report["remaining_steps"], "remaining steps are recorded")
        # samples that were generated before the blocker remain on disk
        mixes = [entry for entry in manifest["artifacts"] if entry["role"] == "mix"]
        self.assertTrue(mixes, "mixtures must survive a blocked run")
        for entry in mixes:
            self.assertTrue(os.path.isfile(os.path.join(out_root, entry["path"])))
        # no fabricated metrics
        self.assertIsNone(report["aggregates"])
        self.assertEqual(report["samples"], [])
        self.assertIsNone(report["metric_claims"])

    def test_missing_asr_backend_reports_blocked(self):
        result, _out_root, report, _manifest = self._run("both")
        self.assertEqual(result.returncode, 3, result.stderr)
        missing = {entry["component"] for entry in report["missing_dependencies"]}
        self.assertIn("sherpa-onnx-sense-voice", missing,
                      "the offline ASR backend must be named when it is unavailable")
        self.assertIsNone(report["aggregates"])

    def test_checker_rejects_a_blocked_report(self):
        _result, out_root, _report, _manifest = self._run("tse")
        check = subprocess.run(
            [sys.executable, os.path.join(EXPERIMENT_DIR, "check_round1.py"),
             "--out", out_root, "--json"],
            capture_output=True, text=True,
        )
        self.assertNotEqual(check.returncode, 0,
                            "a blocked report must never be judged a completed experiment")
        payload = json.loads(check.stdout)
        self.assertFalse(payload["ok"])
        self.assertTrue(any("blocked" in failure["detail"]
                            for failure in payload["failures"]))

    def test_blocked_run_does_not_wait_for_input(self):
        # subprocess with stdin closed: a prompt would raise EOFError or hang
        out_root = os.path.join(self.tmp, "no-stdin")
        result = subprocess.run(
            [sys.executable, os.path.join(EXPERIMENT_DIR, "run_round1.py"),
             "--out", out_root, "--block-backend", "tse", "--no-provision",
             "--quota", "en=1,zh=0", "--snr-levels", "0"],
            capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=300,
        )
        self.assertEqual(result.returncode, 3, result.stderr)


class IndependentRecomputeTest(unittest.TestCase):
    """The checker's formulas must agree with the runner's on arbitrary stats."""

    def test_metric_formulas_agree(self):
        import check_round1 as check
        cases = [
            {"ss": 1.0, "xx": 2.0, "xs": 0.5, "dot_xi": 0.3, "ii": 1.0},
            {"ss": 3.7, "xx": 9.1, "xs": 2.2, "dot_xi": 1.1, "ii": 4.4},
            {"ss": 0.25, "xx": 0.26, "xs": 0.25, "dot_xi": 0.0, "ii": 0.0},
        ]
        for stats in cases:
            runner = run.metrics_from_stats(stats)
            checker = check.rederive_metrics(stats)
            for key in ("si_sdr_db", "snr_db", "target_retention_db"):
                self.assertAlmostEqual(runner[key], checker[key], places=6,
                                       msg=f"{key} diverges for {stats}")
            if runner["interference_leakage_db"] is None:
                self.assertIsNone(checker["interference_leakage_db"])
            else:
                self.assertAlmostEqual(runner["interference_leakage_db"],
                                       checker["interference_leakage_db"], places=6)

    def test_asr_scoring_agrees_with_checker(self):
        import check_round1 as check
        reference = "The quick brown fox jumps over the lazy dog"
        hypothesis = "the quick brown fox jumped over lazy dog"
        scored = run.asr_score(reference, hypothesis, "word")
        ref_units = check.units(check.normalise(reference, "word"), "word")
        hyp_units = check.units(check.normalise(hypothesis, "word"), "word")
        self.assertEqual(scored["wer_edits"], check.levenshtein(ref_units, hyp_units))
        self.assertAlmostEqual(scored["wer"],
                               round(scored["wer_edits"] / float(len(ref_units)), 6))

    def test_chinese_reference_uses_character_units(self):
        scored = run.asr_score("保持现在的识别功能不变", "保持现在识别功能不变", "char")
        self.assertIsNone(scored["wer"], "char-unit items carry no word WER")
        self.assertEqual(scored["cer_units"], len("保持现在的识别功能不变"))
        self.assertGreater(scored["cer_edits"], 0)

    def test_aggregate_matches_checker_summary(self):
        import check_round1 as check
        values = [1.0, -2.5, 3.25, 0.0, 7.5, -0.5]
        runner = run._summary(values)
        checker = check.summary(values)
        self.assertEqual(runner["n"], checker["n"])
        self.assertAlmostEqual(runner["mean"], checker["mean"], places=6)
        self.assertAlmostEqual(runner["median"], checker["median"], places=6)


class EnrollmentReferenceTest(unittest.TestCase):
    """Round 1 requires an explicit, stored target reference — never auto-enrollment."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="tse-round1-enroll-")
        args = run.parse_args(["--dry-run", "--out", cls.tmp])
        args.snr_levels = tuple(run.SNR_LEVELS_DB)
        cls.plan = run.build_plan(cls.tmp, args)
        cls.user_pool = [
            dict(entry, duration_seconds=run.read_wav(entry["path"])["duration_seconds"])
            for entry in cls.plan["sources"][1]["samples"]
        ]

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_user_voice_item_uses_a_held_out_reference_from_the_voice_store(self):
        item = next((i for i in self.plan["items"] if i["language"] == "zh"), None)
        if item is None:
            self.skipTest("no user-voice item available in this environment")
        reference = run.target_reference(item, self.user_pool)
        self.assertEqual(reference["mode"], "voice_store_reference")
        self.assertNotEqual(reference["source_record_id"], run.record_id_of(item["path"]),
                            "the reference must come from a *different* recording")
        self.assertEqual(len(reference["sample"]), int(run.ENROLL_SECONDS * run.SAMPLE_RATE),
                         "the reference must be exactly the model's 3 s sample")
        self.assertTrue(reference["source_sha256"])

    def test_corpus_item_uses_its_own_disjoint_prefix(self):
        item = next((i for i in self.plan["items"] if i["language"] == "en"), None)
        if item is None:
            self.skipTest("no corpus item available in this environment")
        reference = run.target_reference(item, self.user_pool)
        self.assertEqual(reference["mode"], "same_recording")
        self.assertEqual(reference["source_path"], item["path"])

    def test_runner_has_no_auto_enrollment_path(self):
        with open(os.path.join(EXPERIMENT_DIR, "run_round1.py"), "r", encoding="utf-8") as fh:
            source = fh.read()
        self.assertIn("isolate(", source)
        self.assertIn("sample=", source)
        for token in (".live(", "loud_sample(", "auto_enroll("):
            self.assertNotIn(token, source,
                             f"auto-enrollment path {token!r} must not exist in the runner")


class NoUploadPathTest(unittest.TestCase):
    """AC4: the runner offers no upload / network recognition path."""

    def test_runner_has_no_network_code(self):
        with open(os.path.join(EXPERIMENT_DIR, "run_round1.py"), "r", encoding="utf-8") as fh:
            source = fh.read()
        for token in ("urllib", "requests.", "ftplib", "paramiko", "socket.",
                      "http://", "https://"):
            self.assertNotIn(token, source, f"runner must not contain {token!r}")
        self.assertNotIn("input(", source, "the runner must never prompt")


if __name__ == "__main__":
    unittest.main()
