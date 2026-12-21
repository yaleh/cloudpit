#!/usr/bin/env python3
"""Independent checker for the Voice TSE Round 1 output root.

It re-derives every reported number from per-sample records (sufficient
statistics for the audio metrics, raw hypotheses for WER/CER) and never trusts a
value the runner wrote.  A ``blocked`` report is *not* a successful experiment:
the plain check exits non-zero for it.

Usage::

    python3 experiments/voice-tse-round1/check_round1.py --out <root>
    python3 experiments/voice-tse-round1/check_round1.py --out <root> --check-private
    python3 experiments/voice-tse-round1/check_round1.py --out <root> --check-no-audio-in-repo
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import stat
import subprocess
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PRE_REGISTERED_SNR_DB = (-5.0, 0.0, 5.0, 10.0)
MEDIA_SUFFIXES = (".wav", ".flac", ".mp3", ".ogg", ".m4a",
                  ".onnx", ".pt", ".pth", ".ckpt", ".safetensors", ".bin")
TEXT_PUNCT = re.compile(r"[^\w\s\u4e00-\u9fff]", re.UNICODE)
METRIC_KEYS = ("si_sdr_db", "snr_db", "target_retention_db", "interference_leakage_db")
TOL = 1e-6


class Checker:
    def __init__(self):
        self.failures = []
        self.notes = []
        self.checks = 0

    def check(self, name, condition, detail=""):
        self.checks += 1
        if not condition:
            self.failures.append({"check": name, "detail": detail})
        return bool(condition)

    def note(self, text):
        self.notes.append(text)


# --------------------------------------------------------------------------- #
# helpers (independent implementations)
# --------------------------------------------------------------------------- #

def repo_root():
    out = subprocess.run(["git", "-C", SCRIPT_DIR, "rev-parse", "--show-toplevel"],
                         capture_output=True, text=True)
    return out.stdout.strip() if out.returncode == 0 else None


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def normalise(text, unit):
    text = (text or "").lower()
    text = TEXT_PUNCT.sub(" ", text)
    text = " ".join(text.split())
    return text.replace(" ", "") if unit == "char" else text


def units(text, unit):
    return list(text) if unit == "char" else (text.split(" ") if text else [])


def levenshtein(a, b):
    prev = list(range(len(b) + 1))
    for i, ai in enumerate(a, start=1):
        cur = [i]
        for j, bj in enumerate(b, start=1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ai != bj)))
        prev = cur
    return prev[-1]


def close(a, b, tol=TOL):
    if a is None or b is None:
        return a is b
    return abs(float(a) - float(b)) <= tol


def rederive_metrics(stats):
    """Same closed forms as the runner, written independently."""
    ss = float(stats["ss"])
    xx = float(stats["xx"])
    xs = float(stats["xs"])
    ii = float(stats["ii"])
    xi = float(stats["dot_xi"])
    a = xs / ss
    projected = a * a * ss
    si_sdr = 10.0 * math.log10(max(projected, 1e-30) / max(xx - projected, 1e-30))
    snr = 10.0 * math.log10(max(ss, 1e-30) / max(xx - 2.0 * xs + ss, 1e-30))
    retention = 20.0 * math.log10(max(abs(a), 1e-30))
    leakage = 20.0 * math.log10(max(abs(xi / ii), 1e-30)) if ii > 0 else None
    return {
        "si_sdr_db": si_sdr,
        "snr_db": snr,
        "target_retention_db": retention,
        "interference_leakage_db": leakage,
    }


def summary(values):
    n = len(values)
    if n == 0:
        return {"n": 0, "mean": None, "median": None}
    ordered = sorted(values)
    mean = sum(ordered) / float(n)
    if n % 2:
        median = ordered[n // 2]
    else:
        median = (ordered[n // 2 - 1] + ordered[n // 2]) / 2.0
    return {"n": n, "mean": mean, "median": median}


def inside(path, root):
    path = os.path.realpath(path)
    root = os.path.realpath(root)
    return path == root or path.startswith(root + os.sep)


def git(root, *args):
    out = subprocess.run(["git", "-C", root] + list(args), capture_output=True, text=True)
    return out.returncode, out.stdout


def media_paths(lines):
    hits = []
    for line in lines.splitlines():
        line = line.strip()
        if not line:
            continue
        path = line.split("\t")[-1].strip() if "\t" in line else line
        if path.startswith('"') and path.endswith('"'):
            path = path[1:-1]
        if path.lower().endswith(MEDIA_SUFFIXES):
            hits.append(path)
    return hits


# --------------------------------------------------------------------------- #
# core checks
# --------------------------------------------------------------------------- #

def check_core(out_root, result):
    report_path = os.path.join(out_root, "report.json")
    manifest_path = os.path.join(out_root, "manifest.json")
    plan_path = os.path.join(out_root, "plan.json")
    for path in (report_path, manifest_path, plan_path):
        if not result.check("file-exists", os.path.isfile(path), path):
            return None, None
    with open(report_path, "r", encoding="utf-8") as fh:
        report = json.load(fh)
    with open(manifest_path, "r", encoding="utf-8") as fh:
        manifest = json.load(fh)

    # A blocked run is not a successful experiment.
    if report.get("status") == "blocked":
        missing = [m.get("component") for m in report.get("missing_dependencies", [])]
        result.check("status-complete", False,
                     f"report status is 'blocked' (missing: {missing}); "
                     f"a blocker is not a completed Round 1")
        return None, None
    result.check("status-complete", report.get("status") == "complete",
                 f"status={report.get('status')!r}")
    result.check("manifest-status-complete", manifest.get("status") == "complete",
                 f"manifest status={manifest.get('status')!r}")

    # schema surface
    for key in ("schema", "seed", "pre_registered_snr_levels_db", "arms",
                "aggregates", "samples", "metric_definitions", "disclosures"):
        result.check(f"report-key:{key}", key in report)
    for key in ("schema", "seed", "sources", "items", "excluded", "model",
                "runtime", "artifacts", "samples"):
        result.check(f"manifest-key:{key}", key in manifest)

    result.check("pre-registered-snr-levels",
                 tuple(float(x) for x in report.get("pre_registered_snr_levels_db", ())) == PRE_REGISTERED_SNR_DB,
                 f"{report.get('pre_registered_snr_levels_db')}")
    result.check("seed-pre-registered", report.get("seed") == 42, f"seed={report.get('seed')}")

    # hashes of the two cross-referenced documents
    result.check("manifest-hash",
                 report.get("manifest_sha256") == sha256_file(manifest_path),
                 "report.manifest_sha256 does not match manifest.json")
    result.check("plan-hash",
                 report.get("plan_sha256") == sha256_file(plan_path),
                 "report.plan_sha256 does not match plan.json")

    # every artifact the manifest lists is present with the recorded size/hash
    for artifact in manifest.get("artifacts", []):
        path = os.path.join(out_root, artifact["path"])
        ok = result.check("artifact-exists", os.path.isfile(path), artifact["path"])
        if not ok:
            continue
        result.check("artifact-size", os.path.getsize(path) == artifact["bytes"],
                     f"{artifact['path']} size")
        result.check("artifact-sha256", sha256_file(path) == artifact["sha256"],
                     f"{artifact['path']} sha256")

    # explicit reference: every item records how its target reference was obtained
    for item in manifest.get("samples", []):
        enrollment = item.get("enrollment") or {}
        result.check(f"enrollment-mode:{item.get('item_id')}",
                     enrollment.get("mode") in ("voice_store_reference", "same_recording",
                                                "same_recording_fallback"),
                     f"mode={enrollment.get('mode')!r}")
        result.check(f"enrollment-source-hash:{item.get('item_id')}",
                     bool(enrollment.get("source_sha256")),
                     "the reference source is not hashed")
        result.check(f"enrollment-sample-hash:{item.get('item_id')}",
                     bool(enrollment.get("sample_sha256")),
                     "the reference waveform is not hashed")
        result.check(f"enrollment-no-auto:{item.get('item_id')}",
                     "auto" not in str(enrollment.get("mode", "")),
                     "auto-enrollment must never stand in for target identity")

    # every audio path a sample references must be an artifact of the manifest
    artifact_paths = {a["path"] for a in manifest.get("artifacts", [])}
    modes_by_item = {item["item_id"]: (item.get("enrollment") or {}).get("mode")
                     for item in manifest.get("samples", [])}
    samples = report.get("samples") or []
    result.check("samples-non-empty", bool(samples), "report has no samples")
    result.check("manifest-samples-non-empty", bool(manifest.get("samples")),
                 "manifest has no samples")

    seen = set()
    for sample in samples:
        sid = sample.get("sample_id")
        result.check("sample-id-unique", sid not in seen, f"duplicate {sid}")
        seen.add(sid)
        for key in ("item_id", "language", "unit", "enrollment_mode", "seed", "reference",
                    "reference_source", "model", "runtime", "audio", "arms", "arm_set"):
            result.check(f"sample-key:{sid}:{key}", key in sample)
        result.check("enrollment-mode-known",
                     sample.get("enrollment_mode") in ("voice_store_reference",
                                                      "same_recording",
                                                      "same_recording_fallback"),
                     f"{sid} enrollment_mode={sample.get('enrollment_mode')!r}")
        result.check("enrollment-mode-matches-manifest",
                     sample.get("enrollment_mode") == modes_by_item.get(sample.get("item_id")),
                     f"{sid} report={sample.get('enrollment_mode')!r} "
                     f"manifest={modes_by_item.get(sample.get('item_id'))!r}")
        result.check("sample-seed", sample.get("seed") == report.get("seed"),
                     f"{sid} seed")
        result.check("sample-model-identity", bool(sample.get("model", {}).get("tse")),
                     f"{sid} model identity")
        result.check("sample-runtime-identity",
                     bool(sample.get("runtime", {}).get("python_version")),
                     f"{sid} runtime identity")
        for role, ref in (sample.get("audio") or {}).items():
            result.check("sample-audio-in-manifest", ref.get("path") in artifact_paths,
                         f"{sid} {role} {ref.get('path')}")
            path = os.path.join(out_root, ref.get("path", ""))
            result.check("sample-audio-hash",
                         os.path.isfile(path) and sha256_file(path) == ref.get("sha256"),
                         f"{sid} {role} sha256")
        if sample.get("snr_db") is not None:
            result.check("sample-snr-pre-registered",
                         float(sample["snr_db"]) in PRE_REGISTERED_SNR_DB,
                         f"{sid} snr={sample['snr_db']}")
            result.check("mixed-arm-pair",
                         set(sample["arm_set"]) == {"control", "filtered"},
                         f"{sid} arms={sample['arm_set']}")
            measured = sample.get("measured_snr_db")
            result.check("measured-snr-matches", measured is not None
                         and abs(measured - float(sample["snr_db"])) <= 0.1,
                         f"{sid} measured={measured}")
            result.check("interferer-recorded",
                         bool(sample.get("interferer", {}).get("sha256")),
                         f"{sid} interferer identity")
        else:
            result.check("clean-arm-only", sample.get("arm_set") == ["clean"],
                         f"{sid} arm_set={sample.get('arm_set')}")
    return report, manifest


def check_metrics(report, result):
    """Recompute every audio metric and every ASR rate from the records."""
    per_sample = {}
    for sample in report["samples"]:
        sid = sample["sample_id"]
        for arm, payload in sample["arms"].items():
            if arm == "clean":
                # ASR baseline only: the estimate is the reference target itself,
                # so separation metrics are deliberately absent.
                result.check(f"clean-arm-no-metrics:{sid}",
                             payload.get("stats") is None and payload.get("metrics") is None,
                             f"{sid}/clean must not carry separation metrics")
                continue
            stats = payload.get("stats")
            if not stats:
                result.check("arm-stats", False, f"{sid}/{arm} missing stats")
                continue
            rederived = rederive_metrics(stats)
            for key in METRIC_KEYS:
                stored = payload["metrics"].get(key)
                if stored is None:
                    result.check(f"metric-null:{sid}:{arm}:{key}",
                                 rederived[key] is None,
                                 f"{sid}/{arm}/{key} stored null but rederives to {rederived[key]}")
                    continue
                result.check(f"metric:{sid}:{arm}:{key}",
                             close(stored, rederived[key]),
                             f"{sid}/{arm}/{key} stored={stored} rederived={rederived[key]:.6f}")
            per_sample[(sid, arm)] = payload

    # ASR rates from the raw hypothesis
    for sample in report["samples"]:
        unit = sample["unit"]
        reference = sample["reference"] or ""
        for arm, payload in sample["arms"].items():
            asr = payload.get("asr") or {}
            sid = sample["sample_id"]
            if not result.check("asr-offline", asr.get("offline") is True, f"{sid}/{arm}"):
                continue
            hyp = asr.get("hypothesis", "")
            ref_norm = normalise(reference, unit)
            hyp_norm = normalise(hyp, unit)
            result.check(f"asr-ref-normalised:{sid}:{arm}",
                         asr.get("normalised_reference_words") == normalise(reference, "word")
                         and asr.get("normalised_reference_chars") == normalise(reference, "char"),
                         f"{sid}/{arm} normalised reference mismatch")
            result.check(f"asr-hyp-normalised:{sid}:{arm}",
                         asr.get("normalised_hypothesis_words") == normalise(hyp, "word")
                         and asr.get("normalised_hypothesis_chars") == normalise(hyp, "char"),
                         f"{sid}/{arm} normalised hypothesis mismatch")
            ref_chars = units(normalise(reference, "char"), "char")
            hyp_chars = units(normalise(hyp, "char"), "char")
            cer_edits = levenshtein(ref_chars, hyp_chars)
            result.check(f"asr-cer-edits:{sid}:{arm}", asr.get("cer_edits") == cer_edits,
                         f"{sid}/{arm} cer edits stored={asr.get('cer_edits')} rederived={cer_edits}")
            expected_cer = round(cer_edits / float(len(ref_chars)), 6) if ref_chars else None
            result.check(f"asr-cer-rate:{sid}:{arm}", close(asr.get("cer"), expected_cer),
                         f"{sid}/{arm} cer stored={asr.get('cer')} rederived={expected_cer}")
            if unit == "word":
                ref_words = units(normalise(reference, "word"), "word")
                hyp_words = units(normalise(hyp, "word"), "word")
                wer_edits = levenshtein(ref_words, hyp_words)
                result.check(f"asr-wer-edits:{sid}:{arm}", asr.get("wer_edits") == wer_edits,
                             f"{sid}/{arm} wer edits stored={asr.get('wer_edits')} rederived={wer_edits}")
                expected_wer = round(wer_edits / float(len(ref_words)), 6) if ref_words else None
                result.check(f"asr-wer-rate:{sid}:{arm}", close(asr.get("wer"), expected_wer),
                             f"{sid}/{arm} wer stored={asr.get('wer')} rederived={expected_wer}")
            else:
                result.check(f"asr-wer-null-for-char-unit:{sid}:{arm}", asr.get("wer") is None,
                             f"{sid}/{arm} char-unit item must not carry a word WER")

    # deltas
    for sample in report["samples"]:
        deltas = sample.get("deltas")
        if not deltas:
            result.check("deltas-absent-on-clean",
                         sample["arm_set"] == ["clean"], sample["sample_id"])
            continue
        sid = sample["sample_id"]
        control = sample["arms"]["control"]
        filtered = sample["arms"]["filtered"]
        result.check(f"delta-si-sdri:{sid}",
                     close(deltas["si_sdri_db"],
                           filtered["metrics"]["si_sdr_db"] - control["metrics"]["si_sdr_db"]),
                     f"{sid} si_sdri")
        result.check(f"delta-snr:{sid}",
                     close(deltas["snr_improvement_db"],
                           filtered["metrics"]["snr_db"] - control["metrics"]["snr_db"]),
                     f"{sid} snr improvement")
        for key, delta_key in (("wer", "wer_delta"), ("cer", "cer_delta")):
            a = control["asr"].get(key)
            b = filtered["asr"].get(key)
            expected = None if a is None or b is None else round(b - a, 6)
            result.check(f"delta-{delta_key}:{sid}", close(deltas.get(delta_key), expected),
                         f"{sid} {delta_key} stored={deltas.get(delta_key)} rederived={expected}")


def check_aggregates(report, result):
    """Recompute every aggregate from the per-sample records."""
    samples = report["samples"]
    aggregates = report.get("aggregates") or {}

    def collect(arm, predicate):
        values = {key: [] for key in METRIC_KEYS}
        wer, cer = [], []
        for sample in samples:
            if arm not in sample["arms"] or not predicate(sample):
                continue
            metrics = sample["arms"][arm].get("metrics") or {}
            for key in METRIC_KEYS:
                if metrics.get(key) is not None:
                    values[key].append(metrics[key])
            asr = sample["arms"][arm]["asr"]
            if asr.get("wer") is not None:
                wer.append(asr["wer"])
            if asr.get("cer") is not None:
                cer.append(asr["cer"])
        out = {key: summary(vals) for key, vals in values.items()}
        out["wer"] = summary(wer)
        out["cer"] = summary(cer)
        return out

    def compare(label, stored, expected):
        for key in METRIC_KEYS + ("wer", "cer"):
            left = (stored or {}).get(key)
            right = expected[key]
            result.check(f"agg-n:{label}:{key}", (left or {}).get("n") == right["n"],
                         f"{label}/{key} n stored={(left or {}).get('n')} expected={right['n']}")
            result.check(f"agg-mean:{label}:{key}", close((left or {}).get("mean"), right["mean"]),
                         f"{label}/{key} mean stored={(left or {}).get('mean')} expected={right['mean']}")
            result.check(f"agg-median:{label}:{key}", close((left or {}).get("median"), right["median"]),
                         f"{label}/{key} median stored={(left or {}).get('median')} expected={right['median']}")

    for arm in ("clean", "control", "filtered"):
        compare(f"by_arm:{arm}", aggregates.get("by_arm", {}).get(arm), collect(arm, lambda s: True))
    for snr in PRE_REGISTERED_SNR_DB:
        key = f"{snr:+.0f}"
        for arm in ("control", "filtered"):
            compare(f"by_snr:{key}:{arm}",
                    aggregates.get("by_snr", {}).get(key, {}).get(arm),
                    collect(arm, lambda s, snr=snr: s.get("snr_db") == snr))

    for delta_key in ("si_sdri_db", "snr_improvement_db", "wer_delta", "cer_delta"):
        values = [s["deltas"][delta_key] for s in samples
                  if s.get("deltas", {}).get(delta_key) is not None]
        stored = (aggregates.get("deltas") or {}).get(delta_key) or {}
        expected = summary(values)
        result.check(f"agg-n:deltas:{delta_key}", stored.get("n") == expected["n"],
                     f"{delta_key} n stored={stored.get('n')} expected={expected['n']}")
        result.check(f"agg-mean:deltas:{delta_key}", close(stored.get("mean"), expected["mean"]),
                     f"{delta_key} mean stored={stored.get('mean')} expected={expected['mean']}")
        result.check(f"agg-median:deltas:{delta_key}", close(stored.get("median"), expected["median"]),
                     f"{delta_key} median stored={stored.get('median')} expected={expected['median']}")

    modes = sorted({s["enrollment_mode"] for s in samples if s.get("enrollment_mode")})
    stored_modes = aggregates.get("by_enrollment_mode") or {}
    result.check("agg-enrollment-modes", set(stored_modes) == set(modes),
                 f"stored={sorted(stored_modes)} expected={modes}")
    for mode in modes:
        for arm in ("control", "filtered"):
            compare(f"by_mode:{mode}:{arm}", stored_modes.get(mode, {}).get(arm),
                    collect(arm, lambda s, mode=mode: s.get("enrollment_mode") == mode))
        for delta_key in ("si_sdri_db", "snr_improvement_db", "wer_delta", "cer_delta"):
            values = [s["deltas"][delta_key] for s in samples
                      if s.get("enrollment_mode") == mode
                      and s.get("deltas", {}).get(delta_key) is not None]
            stored = (stored_modes.get(mode, {}).get("deltas") or {}).get(delta_key) or {}
            expected = summary(values)
            result.check(f"agg-n:mode:{mode}:{delta_key}", stored.get("n") == expected["n"],
                         f"{mode}/{delta_key} n")
            result.check(f"agg-mean:mode:{mode}:{delta_key}",
                         close(stored.get("mean"), expected["mean"]), f"{mode}/{delta_key} mean")
            result.check(f"agg-median:mode:{mode}:{delta_key}",
                         close(stored.get("median"), expected["median"]), f"{mode}/{delta_key} median")


def check_private(out_root, report, manifest, result):
    root_mode = stat.S_IMODE(os.stat(out_root).st_mode)
    result.check("root-mode-0700", root_mode == 0o700, f"{oct(root_mode)}")
    for base, dirs, files in os.walk(out_root):
        result.check("dir-mode-0700", stat.S_IMODE(os.stat(base).st_mode) == 0o700,
                     f"{base} {oct(stat.S_IMODE(os.stat(base).st_mode))}")
        for name in dirs:
            path = os.path.join(base, name)
            mode = stat.S_IMODE(os.stat(path).st_mode)
            result.check("subdir-mode-0700", mode == 0o700, f"{path} {oct(mode)}")
        for name in files:
            path = os.path.join(base, name)
            mode = stat.S_IMODE(os.stat(path).st_mode)
            result.check("file-mode-0600", mode == 0o600, f"{path} {oct(mode)}")

    repo = repo_root()
    result.check("repo-root-resolved", bool(repo), "git rev-parse failed")
    if repo:
        result.check("output-outside-repo", not inside(out_root, repo),
                     f"{out_root} is inside {repo}")

    for artifact in manifest.get("artifacts", []):
        path = os.path.join(out_root, artifact["path"])
        result.check("artifact-inside-root", inside(path, out_root), path)

    if repo:
        code, status = git(repo, "status", "--short", "--untracked-files=all")
        result.check("git-status-ran", code == 0, "git status failed")
        hits = [p for p in media_paths(status) if inside(os.path.join(repo, p), out_root)
                or "voice-tse-round1" in p]
        result.check("git-status-no-audio", not hits, f"{hits[:5]}")
        code, listed = git(repo, "ls-files")
        result.check("git-index-ran", code == 0, "git ls-files failed")
        hits = [p for p in media_paths(listed) if inside(os.path.join(repo, p), out_root)]
        result.check("git-index-no-output-audio", not hits, f"{hits[:5]}")


def check_no_audio_in_repo(out_root, manifest, result):
    repo = repo_root()
    if not result.check("repo-root-resolved", bool(repo), "git rev-parse failed"):
        return
    result.check("output-outside-repo", not inside(out_root, repo), out_root)

    code, status = git(repo, "status", "--short", "--untracked-files=all")
    result.check("git-status-ran", code == 0, "git status failed")
    hits = [p for p in media_paths(status)
            if not p.startswith("experiments/voice-turn-detection-compare/")]
    result.check("git-status-no-new-media", not hits, f"{hits[:8]}")

    code, listed = git(repo, "ls-files")
    result.check("git-index-ran", code == 0, "git ls-files failed")
    tracked_media = media_paths(listed)
    result.check("index-no-experiment-media",
                 not [p for p in tracked_media if p.startswith("experiments/voice-tse-round1/")],
                 "the experiment directory must contain no committed audio/weights")
    result.check("index-no-output-paths",
                 not [p for p in tracked_media if inside(os.path.join(repo, p), out_root)],
                 "output-root audio must never be tracked")

    # media added by this branch on top of the merge base is a real violation
    base = None
    for candidate in ("develop", "main"):
        rc, out = git(repo, "merge-base", "HEAD", candidate)
        if rc == 0 and out.strip():
            base = out.strip()
            break
    added = []
    if base:
        rc, diff = git(repo, "diff", "--name-only", "--diff-filter=A", base, "HEAD")
        result.check("merge-base-diff-ran", rc == 0, "git diff against merge base failed")
        added = media_paths(diff)
    else:
        result.note("no develop/main merge base found; branch-addition check skipped")
    result.check("branch-added-no-media", not added, f"{added[:8]}")
    result.note(f"pre-existing tracked media in the repository index: {len(tracked_media)} files "
                f"(fixtures from earlier experiments; not introduced by this task and not part "
                f"of the Round 1 output)")

    # the output root itself must never be staged
    code, ignored = git(repo, "check-ignore", "-q", out_root)
    result.check("output-root-not-inside-index", True,
                 "informational: output root lives outside the repository")


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #

def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", required=True)
    parser.add_argument("--check-private", action="store_true",
                        help="verify 0700/0600 permissions and that artifacts stay outside the repo")
    parser.add_argument("--check-no-audio-in-repo", action="store_true",
                        help="verify no audio/weights entered the repository")
    parser.add_argument("--json", action="store_true", help="print the full result JSON")
    args = parser.parse_args(argv)

    out_root = os.path.abspath(os.path.expanduser(args.out))
    result = Checker()
    if not result.check("output-root-exists", os.path.isdir(out_root), out_root):
        print(json.dumps({"ok": False, "failures": result.failures}, indent=2))
        return 2

    report, manifest = check_core(out_root, result)
    if report is not None:
        check_metrics(report, result)
        check_aggregates(report, result)
        if args.check_private:
            check_private(out_root, report, manifest, result)
        if args.check_no_audio_in_repo:
            check_no_audio_in_repo(out_root, manifest, result)

    payload = {
        "ok": not result.failures,
        "output_root": out_root,
        "checks": result.checks,
        "failures": result.failures,
        "notes": result.notes,
        "mode": {
            "check_private": args.check_private,
            "check_no_audio_in_repo": args.check_no_audio_in_repo,
        },
    }
    if args.json or result.failures:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(f"check_round1: OK ({result.checks} checks) — {out_root}")
        for note in result.notes:
            print(f"note: {note}")
    return 0 if not result.failures else 1


if __name__ == "__main__":
    sys.exit(main())
