---
id: gap-develop-suite-memory-ceiling
title: scripts/test.sh 服务端并发上限按 effective memory 夹取（8G ⇒ 4）
status: ready
labels:
  - gap
  - test-infra
  - suite
parent: null
children: []
extra: {}
---
## Proposal

On 2026-12-17 this host runs under `memory.max=8192` with `effective_cpu=128`. The existing adaptive ceiling in `scripts/test.sh` is CPU-only: `min(16, effective_cpu × K)`, so on this host it yields 16 and ignores the cgroup memory limit entirely. A canonical server-phase request of `--test-concurrency=16` produced the recorded `fail 0 / cancelled 593` mass-cancellation shape; the same tree at c4 (the script's own default) produced `cancelled 0`. The 8G memory cap is the binding constraint, not CPU.

This task makes the adaptive ceiling memory-aware: `min(16, effective_cpu × K, memory_derived)`, where `memory_derived = max(1, floor((effective_mem_mb × 75% − 2048MB reserve) / 1024MB per-file))`. The 75% fraction matches `scripts/with-memory-cap.sh`'s existing `DEFAULT_CAP_FRACTION`; 2048MB is reserved for the suite anchor and non-test siblings; 1024MB is the conservative per-file `tsx --test` budget. 8G ⇒ 4, 16G ⇒ 10, 32G ⇒ 16; ≥32G behavior is unchanged from the old CPU-only formula.

`QUAY_TEST_CONCURRENCY_CEILING` keeps its explicit-override semantics (it still wins), and a missing/unparseable `effective_mem_mb` falls open to the CPU-only ceiling rather than clamping to 1.

## AC

- [x] `bash scripts/server-phase-concurrency-check.sh` exits 0 and its ⑥ memory section proves 4G→1, 8G→4, 16G→10, 32G→16 for both a huge request and `--test-concurrency=16`; the 8G→4 assertion is red against the old CPU-only formula (negative control).
- [x] On this host (`effective_mem_mb=8192`, `effective_cpu=128`), `env -u QUAY_TEST_CONCURRENCY_CEILING QUAY_TEST_DRY=1 bash scripts/test.sh --test-concurrency=100000` prints `concurrency=4` and stderr reports `basis=adaptive`; `--test-concurrency=4` stays 4; explicit `QUAY_TEST_CONCURRENCY_CEILING=16` stays 16 and reports `basis=explicit`.
- [x] Fail-open is preserved: with no usable memory reading the ceiling stays at the CPU-only value (16 on this host), and the script never clamps to 1 solely because the memory line is absent. Existing `--test-concurrency` lowering semantics (4/2/1 unchanged) still hold.
- [x] `bash -n scripts/test.sh` and `bash -n scripts/server-phase-concurrency-check.sh` exit 0; `npm run typecheck` exits 0; `server/shared/tests/quay-test-script.test.ts` passes 20/20.
- [x] Evidence records effective_mem_mb=8192 / effective_cpu=128, the 8G c16 negative-control reading (`fail 0 / cancelled shape) vs c4 `cancelled 0`, and states that `CONTRACT_TESTS_ALLOW_MISSING_FLEET=1` is only an environment escape, not a product-green signal.

## DoD

The memory-aware formula and its ⑥ guard are committed on the task branch; the checker's full readout and the host dry-run readings are recorded in Evidence. No product test assertion is weakened and no test is skipped. The change is limited to the test entrypoint and its concurrency checker.

## Touches

- tasks/gap-develop-suite-memory-ceiling.md
- scripts/test.sh
- scripts/server-phase-concurrency-check.sh

## ADR-007

该轴仍暗,理由:本任务只改测试入口脚本的并发夹取公式与判据脚本，未新增/搬移生产模块，架构暗轴没有新的可测量读数。

## Evidence

- Branch `task/gap-develop-suite-memory-ceiling`, worktree `/data/home/yale/work/claudecodeui-worktrees/gap-develop-suite-memory-ceiling`, commit `790ef82dd fix(test): clamp server-phase concurrency by effective memory` (based on develop `02861aeaf`, which includes the task commit).
- Host readings: `effective_cpu=128`, `effective_mem_mb=8192`, `mem_source=cgroup-memory-max`, `scope_mem_source=cgroup-memory-max`.
- Host dry-run (adaptive): `QUAY_TEST_DRY=1 bash scripts/test.sh --test-concurrency=100000` → `effective-concurrency requested=100000 actual=4 ceiling=4 basis=adaptive clamped=true`; `--test-concurrency=4` → `actual=4 basis=adaptive clamped=false`; explicit `QUAY_TEST_CONCURRENCY_CEILING=16` → `actual=16 ceiling=16 basis=explicit`.
- `bash scripts/server-phase-concurrency-check.sh` → PASS, exit 0. ⑥ readout: `mem=4096MB 极大→1/要求16→1(期望 1)`, `mem=8192MB 极大→4/要求16→4(期望 4)`, `mem=16384MB 极大→10/要求16→10(期望 10)`, `mem=32768MB 极大→16/要求16→16(期望 16)`. The 8G→4 assertion is the negative control: the old CPU-only formula prints 16 on the same 8G seam, so ⑥ would red.
- Fail-open probe: copied `scripts/test.sh` plus a fake `scripts/effective-capacity.sh` that prints only `effective_cpu=128` into a temporary tree; `--test-concurrency=100000` printed `actual=16 ceiling=16 basis=adaptive`, i.e. no memory line ⇒ CPU-only ceiling, not 1.
- Motivating negative control (recorded 2026-12-17 on develop `97f2ad877`): `--test-concurrency=16` on this 8G cgroup produced `fail 0 / cancelled 593`; the canonical c4 run produced `cancelled 0` (its only remaining red was the notification test's install-dir legacy-DB stdout pollution, fixed separately by `gap-develop-full-suite-cancellation`). `CONTRACT_TESTS_ALLOW_MISSING_FLEET=1` is only an environment escape, not a product-green signal.
- `npm run typecheck` → exit 0 (root + server + scripts). `server/shared/tests/quay-test-script.test.ts` → `tests 20 / pass 20 / fail 0 / cancelled 0`. `bash -n` on both changed scripts → exit 0.
