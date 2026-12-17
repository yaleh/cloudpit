#!/usr/bin/env python3
"""NDJSON inference worker for Qwen3-ASR (transformers backend, CPU or GPU).

The Node harness spawns this once per model so weights load once and every frozen sample is
transcribed by the same in-memory model. Protocol:

  argv: --model <local checkpoint dir> [--max-new-tokens N] [--device cpu|cuda:0] [--dtype ...]
  stdout, first line:  {"event":"ready","loadMs":...}  or  {"event":"runtime-unavailable","reason":...}
  stdin : one JSON job per line  {"id":"...","audioPath":"...","context":"..."}
  stdout: one JSON result per line
          {"id","text","language","latencyMs","peakRssKb","promptTokens","audioTokens"} or
          {"id","error","latencyMs","peakRssKb"}

The worker is offline by construction: HF_HUB_OFFLINE / TRANSFORMERS_OFFLINE are forced before
the imports, and the checkpoint is a local directory. It never downloads weights.
"""

import argparse
import json
import os
import resource
import sys
import time

DTYPES = {"float32": "float32", "float16": "float16", "bfloat16": "bfloat16"}


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def peak_rss_kb():
    return int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--max-new-tokens", type=int, default=512)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--dtype", default="float32", choices=sorted(DTYPES))
    args = parser.parse_args()

    if not os.path.isdir(args.model):
        emit({"event": "load-error", "reason": f"checkpoint directory not found: {args.model}"})
        return 4

    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    try:
        import torch  # noqa: F401
        from qwen_asr import Qwen3ASRModel, parse_asr_output
    except Exception as exc:  # noqa: BLE001 - the reason must reach the report verbatim
        emit({
            "event": "runtime-unavailable",
            "reason": f"GPU/runtime unavailable ({type(exc).__name__}: {exc})",
        })
        return 3

    dtype = getattr(torch, DTYPES[args.dtype])
    started = time.time()
    try:
        model = Qwen3ASRModel.from_pretrained(
            args.model,
            dtype=dtype,
            device_map=args.device,
            max_new_tokens=args.max_new_tokens,
        )
    except Exception as exc:  # noqa: BLE001
        emit({"event": "load-error", "reason": f"{type(exc).__name__}: {exc}"})
        return 4
    emit({"event": "ready", "loadMs": round((time.time() - started) * 1000)})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            job = json.loads(line)
        except json.JSONDecodeError as exc:
            emit({"id": None, "error": f"bad job JSON: {exc}", "latencyMs": 0, "peakRssKb": peak_rss_kb()})
            continue
        started = time.perf_counter()
        try:
            results = model.transcribe(
                audio=job["audioPath"],
                context=(job.get("context") or None),
                language=None,
                return_time_stamps=False,
            )
            first = results[0] if isinstance(results, list) else results
            raw_text = getattr(first, "text", "") or ""
            language = getattr(first, "language", None)
            text = raw_text
            try:
                parsed_language, parsed_text = parse_asr_output(raw_text)
                language = language or parsed_language
                text = parsed_text
            except Exception:  # noqa: BLE001 - raw text is still a valid reading
                pass
            emit({
                "id": job.get("id"),
                "text": text,
                "language": language,
                "latencyMs": round((time.perf_counter() - started) * 1000),
                "peakRssKb": peak_rss_kb(),
                "promptTokens": None,
                "audioTokens": None,
            })
        except Exception as exc:  # noqa: BLE001 - one bad sample must not kill the worker
            emit({
                "id": job.get("id"),
                "error": f"{type(exc).__name__}: {exc}",
                "latencyMs": round((time.perf_counter() - started) * 1000),
                "peakRssKb": peak_rss_kb(),
            })
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
