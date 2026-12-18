---
id: gap-voxt-platform-audit
title: Voxt 验证：官方实现、许可证、模型与 Linux CPU 可运行性审计
status: ready
labels:
  - gap
  - voxt
  - observation
parent: null
children: []
extra:
  schema: plan
depends_on: []
goal_ac: AC-541
---
## Proposal

实际核实 Voxt 的官方实现、许可证、模型与 Linux CPU 可运行性，先把「原生 Voxt」与「可移植机制复现」分开。只读官方仓库，不安装 macOS 应用、不修改生产代码；所有克隆/构建日志/模型审计放仓库外。

## Plan

1. 克隆官方 `sgl-project/sglang-omni` 固定 commit 到 `/data/home/yale/voxt-validation/sglang-omni-src`，记录 commit、Voxt 目录、LICENSE/NOTICE。
2. 读 `Voxt/README.md`、`docs/development.md`、`docs/architecture.md`、`Voxt/scripts/build-omni.sh`、`sglang_omni_mlx/native/CMakeLists.txt`，抽取平台、MLX、CoreFoundation、Apple silicon 要求。
3. 在 Linux CPU 实际执行 `Voxt/scripts/build-omni.sh`（预期 exit 1），记录完整 stderr；再检查 CMake 的 MLX/CoreFoundation 链接，作为不可运行证据。
4. 核实 Voxt 使用的模型：Qwen3-ASR-1.7B (8bit)+DFlash、Qwen3-ASR-0.6B (4bit)、MOSS-Transcribe-Diarize；记录 HF 模型卡、license、revision、DFlash 的 CUDA/H200 训练说明与无 Linux/CPU 运行时说明。
5. 写 `experiments/voxt-validation/PLATFORM.md`：原生 Apple 优化 vs 可移植机制（ASR context、decoupled revision、streaming window/KV、speculative revision）逐项标注；给出「native Voxt not runnable on Linux CPU」与「portable analogue」边界。

## AC

- [ ] 官方仓库固定 commit 与 Voxt 目录存在，记录 `git rev-parse HEAD`、LICENSE 首行、Apache-2.0。
- [ ] `bash Voxt/scripts/build-omni.sh` 在 Linux 上 exit 1，stderr 含 `the Omni runtime builds on an Apple silicon Mac`；证据文件保存 stdout/stderr/exit code。
- [ ] `sglang_omni_mlx/native/CMakeLists.txt` 的 `find_package(MLX ...)`、`-framework CoreFoundation`、`.dylib`/`mlx.metallib` 安装证据被引用；`docs/development.md` 的 Apple silicon/macOS 15/Xcode 要求被引用。
- [ ] 模型审计含 Qwen3-ASR 1.7B/0.6B、MOSS、DFlash 的 license/revision/平台限制；明确 DFlash 模型卡未在 Linux CPU 上测量。
- [ ] `experiments/voxt-validation/PLATFORM.md` 明确区分原生 Voxt 与 portable 复现，未把模拟实现称作原生 Voxt。
- [ ] `git diff --name-only develop -- server src shared package.json` 为空；未新增音频/权重。

## DoD

`PLATFORM.md` 与构建日志存在；native Voxt 在 Linux CPU 的不可运行性有命令退出码与源码/文档双重证据；portable 机制边界清楚，可被后续 harness 直接引用。只写博客摘要不算完成。

## Touches

- tasks/gap-voxt-platform-audit.md
- experiments/voxt-validation/PLATFORM.md (new)
- experiments/voxt-validation/evidence/platform-build.log (new, external or ignored)
- experiments/voxt-validation/README.md (new)
