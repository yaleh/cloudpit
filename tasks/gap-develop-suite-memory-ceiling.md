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

- [ ] `bash scripts/server-phase-concurrency-check.sh` exits 0 and its ⑥ memory section proves 4G→1, 8G→4, 16G→10, 32G→16 for both a huge request and `--test-concurrency=16`; the 8G→4 assertion is red against the old CPU-only formula (negative control).
- [ ] On this host (`effective_mem_mb=8192`, `effective_cpu=128`), `env -u QUAY_TEST_CONCURRENCY_CEILING QUAY_TEST_DRY=1 bash scripts/test.sh --test-concurrency=100000` prints `concurrency=4` and stderr reports `basis=adaptive`; `--test-concurrency=4` stays 4; explicit `QUAY_TEST_CONCURRENCY_CEILING=16` stays 16 and reports `basis=explicit`.
- [ ] Fail-open is preserved: with no usable memory reading the ceiling stays at the CPU-only value (16 on this host), and the script never clamps to 1 solely because the memory line is absent. Existing `--test-concurrency` lowering semantics (4/2/1 unchanged) still hold.
- [ ] `bash -n scripts/test.sh` and `bash -n scripts/server-phase-concurrency-check.sh` exit 0; `npm run typecheck` exits 0; `server/shared/tests/quay-test-script.test.ts` passes 20/20.
- [ ] Evidence records effective_mem_mb=8192 / effective_cpu=128, the 8G c16 negative-control reading (`fail 0 / cancelled` shape) vs c4 `cancelled 0`, and states that `CONTRACT_TESTS_ALLOW_MISSING_FLEET=1` is only an environment escape, not a product-green signal.

## DoD

The memory-aware formula and its ⑥ guard are committed on the task branch; the checker's full readout and the host dry-run readings are recorded in Evidence. No product test assertion is weakened and no test is skipped. The change is limited to the test entrypoint and its concurrency checker.

## Touches

- tasks/gap-develop-suite-memory-ceiling.md
- scripts/test.sh
- scripts/server-phase-concurrency-check.sh

## ADR-007

该轴仍暗,理由:本任务只改测试入口脚本的并发夹取公式与判据脚本，未新增/搬移生产模块，架构暗轴没有新的可测量读数。

## Evidence

- Pending: patched in worktree `/data/home/yale/work/claudecodeui-worktrees/gap-develop-suite-memory-ceiling`; checker PASS and host dry-run `concurrency=4` observed; full evidence to be recorded after the branch is committed and verified.
