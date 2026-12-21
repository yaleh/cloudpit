---
id: gap-target-speaker-realtse-tfmap-causal-cpu
title: REAL-TSE tfmap_context_causal_100 CPU 有界流式评估
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-target-speaker-realtse-tfmap-offline-quality
---
## Proposal

在同一冻结 Round1 语料上实际评估 REAL-TSE 官方 causal checkpoint `tfmap_context_causal_100` 的完整序列质量，以及严格有界输入的 CPU chunk-streaming 运行语义和成本。因果 checkpoint 本身不等于流式执行；必须先检查官方 API 是否真实支持增量 state，否则实现经验证的 causal cached/bounded-context adapter。unbounded-prefix 重跑、未来帧/完整 utterance 输入不得称真 streaming。研究不训练、不接产品/Settings；质量或性能负结果可接受，虚构或未运行的流式结论不接受。

<!-- dedup-ref -->
与 `gap-target-speaker-realtse-tfmap-offline-quality` 同属 REAL-TSE 项目但机制独立：前项只做 `tfmap_context_100` 完整序列质量与资源读数，本项专门做 causal checkpoint 的有界流式执行、跨 chunk 状态、延迟和 deadline 行为；本项的 AC 只有在前项质量基线可用后才能完成。在线增量任务只消费前项已产出的质量 baseline/helper，不编辑其代码或 Touches 文件。granularity instrument 对两个精确 Touches 集返回 peers=[]、mentions=[]，因此按两个独立验收交付分别建项；非共享声明文件面。

## Plan

1. 固定官方来源和继承输入。核实 `https://github.com/REAL-TSE/wesep-real-tse` 的实际 causal inference API、配置、窗口/帧移、padding、上下文、STFT/ISTFT、OLA、尾帧/drain 和是否有可复位的 stateful API；钉源代码完整 commit、config、实际 `tfmap_context_causal_100` 权重 SHA-256/bytes、发布方摘要（若有）、完整依赖及各自代码/权重/第三方许可。不得因名称里有 causal 就断言 streaming。依赖 `gap-target-speaker-realtse-tfmap-offline-quality` 已产出的共享冻结输入合同、指标/helper 和同宿主 offline benchmark；只读核验该任务完整产物。固定同一 manifest SHA `e89dff7e648908c69140dbea68e3eeebd2955151d717417a2ed0ac2a0b603b54`、20 原 mixtures（8 user/12 corpus）、5 原参考/窗口与 float32 PCM hashes，禁止新选参考、换窗、重混或以质量选择 chunk size。

2. 首先预注册真实运行模型和 chunk 档。按官方支持的 frame-hop 倍数采用 20/40/80/160 ms；如果 API 只支持其他明确倍数，prepare 阶段写下唯一受支持 chunk 集及 frame-hop 对应，之后不得按输出质量挑档。声明每档固定 target enrollment 从 session 开始即已知、各 session 独立且状态显式 reset；录音不串状态。检验 causal future invariance：给共同 prefix 配两条不同 future，prefix 的输出在预声明数值容差内一致；检验 chunked 输出与同权重 full causal 输出 consistency（容差须在评分前写定）、长度单调性、序列顺序和 finite context/algorithmic lookahead。记录实际输入可见范围。若官方没有增量 API，构造只读取当前/既往及有限缓存的 causal adapter，逐项说明与官方模型差异并给出等价/容差验证；若不能保有有界 history 或无法验证状态/未来隔离，则保持 task 未完成并报告 blocker，不能把全文件 causal 推理包装成 streaming。

3. 对完全相同 20 条（user 8、corpus 12）执行两个互相区分的臂：完整 utterance 的 causal inference；以及每个预注册支持 chunk size 的真正 chunked bounded-input inference。公开逐 chunk prediction/config/时间与 state reset 记录。分别呈现 causal-full 对前项 `tfmap_context_100` offline 质量差异，以及 causal-full 与 chunked same-weights 一致性/质量；不宣称不同预训练 checkpoint 的分差只由 causality 造成。按组与 SNR 报 paired SI-SDRi、raw SNR、target retention、interferer-projection proxy，固定预声明 delay，不做 oracle alignment、事后 gain fit、峰值归一化；ASR 的同 crop 结果只有合法 exact-crop GT 可称真值，其他一律清楚标为 clean-ASR agreement proxy 非 GT。不同 SNR interferer 不同且无 target-absent 结论。

4. 测流式性能而不是 whole-file 替代。串行、CPU-only、<=4 inference threads；每档和 full-causal 至少两次重复，同一 CPU protocol 重测并与前项 offline baseline 短基准对照，记录 host load/PSI、cold/warm 与 reference setup。报告 per-chunk CPU/wall p50/p95/p99、deadline misses（截止为该预注册 chunk duration）、首个输出、buffering、algorithmic lookahead/delay 与实测 end-to-end 分开，另报全序列 RTF/RSS；不得以 whole-file RTF 证明实时。设置评分前的数值 RAM/disk/time budget 和逐 chunk 原子 checkpoint；超限/不支持时保留精确 blocked/resume 状态，不删 chunk/样本、不改预算后再称完整。

5. 安全与私有复现。资产只可在 prepare 阶段按需从官方公开来源取得；下载/解包各进新空目录，先检查来源/归档，脚本与下载目录分离，以 Python -I 和显式可信路径加载。真实推理/ASR 必须 fail-closed 禁网，无上传/外部 API/telemetry/交互，不创建 GPU runtime。所有新样本级 chunk outputs、参考副本、权重、报告、hash/provenance 和听音路径均在仓库外新私有根 `$HOME/.local/share/claudecodeui/voice-tse-realtse-causal/` 内独立 runID（dirs 0700/files 0600）；旧数据及父任务/比较任务的输入、代码、报告哈希前后不变，repo/worktree 没有此实验媒体/权重。测试覆盖状态泄漏/未来泄漏、篡改、缺失/fake、reset、chunk 边界/tail/drain 和 bounded-history 负控。

## AC

- [ ] AC1：`python3 -I -m unittest discover -s experiments/voice-tse-realtse-causal/tests -p test_eval.py -v` exit 0；覆盖精确 manifest/reference windows、篡改/缺失/fake provenance、未来泄漏共同 prefix、跨 session state leak、reset、chunk/frame-hop/OLA tail/drain、有限 context 与 unbounded-prefix 假流式拒收、full-vs-chunk 容差和配对统计。测试使用隔离媒体，不写生产 run 或仓库媒体。
- [ ] AC2：`python3 -I experiments/voice-tse-realtse-causal/run_eval.py --prepare --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-causal" --run-id same-corpus-v1` exit 0；preregistration 固定 causal 完整 commit、准确 checkpoint ID/config/hash/publisher digest/bytes、API stateful 能力审计、manifest 与所有 20/5 输入 hashes、继承父任务 baseline identity、支持 chunk sizes/frame-hop、容差、状态复位、预算、许可证据和未来泄漏检查，所有值在评分前固定。重复 prepare 不覆盖旧 run；缺上游完整 quality baseline 或 source/asset/许可不可核验时保持 blocked，而不是伪造准入完成。
- [ ] AC3：`python3 -I experiments/voice-tse-realtse-causal/run_eval.py --run --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-causal" --run-id same-corpus-v1` exit 0；全部 20 条均有真实完整序列 causal 输出，且每个预注册 supported chunk size 均有 20/20 真正 bounded-input chunk-session 输出（8 user/12 corpus），每段输入只含当前/历史许可上下文，保存 chunk 和 state/reset provenance、输入/参考/输出 hashes。mock、整条 utterance 伪装切片、未来帧或事后去掉困难 clip 均被拒绝。
- [ ] AC4：`python3 -I experiments/voice-tse-realtse-causal/check_eval.py --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-causal" --run-id same-corpus-v1 --require-real-full-run --check-streaming` exit 0；独立 checker 验证 20/20 每档、full-vs-chunk same-weight 容差、每 session reset、固定 enrollment、有限历史、未来帧不可见、frame/OLA/tail/drain 和 finite declared lookahead，重新计算每 chunk/逐样本指标；unbounded prefix rerun、整序列结果复用、mock、blocked 或篡改一律失败。
- [ ] AC5：`python3 -I experiments/voice-tse-realtse-causal/check_eval.py --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-causal" --run-id same-corpus-v1 --check-quality --check-parent-baseline` exit 0；paired 报告分别呈现 user8/corpus12/20/by-SNR 的 causal-full vs offline 质量，和 causal-full vs chunked same-weight 质量/一致性；固定 delay、ASR GT/proxy 标签准确、全部组与汇总可重算，并将 pretrained-weight 差异与因果执行差异分开解释。
- [ ] AC6：`python3 -I experiments/voice-tse-realtse-causal/check_eval.py --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-causal" --check-latency --check-execution --check-private --check-readonly` exit 0；实际 CPU/<=4 threads/网络禁用收据、每档>=2次重复、同宿主 offline 对照、主机负载/PSI、每 chunk wall/CPU p50/p95/p99、misses、首输出/buffering/lookahead/end-to-end、冷暖/RSS均可重算；新私有产物 0700/0600，冻结源/父基线/旧报告 hash 未变且没有媒体/权重进仓库。
- [ ] AC7：`python3 -I experiments/voice-tse-realtse-causal/run_eval.py --check --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-causal" --run-id same-corpus-v1` exit 0，等价 AC4–AC6；README 提供无人值守 prepare/run/check、真实 bounded streaming 定义、适配器偏差/受支持 chunk 档、预算/续跑及正确延迟与质量解释。实际全量命令与退出码、模型/代码/产物身份均有记录；只有 causal full-file 证据或只有 blocked 报告不能完成。

## DoD

在最终提交上实际执行并保留 causal checkpoint 全 20 条 full-causal 与每档 20/20 真正有界 chunk streaming 输出，权重/输入/参考/每 chunk 时间与状态收据齐全；future-invariance、状态隔离/重置、frame/OLA/tail、full-vs-chunk 容差、配对质量、latency/deadline、CPU/私有/只读检查全部由独立 checker 通过。因果模型无法支持可验证的 bounded execution 时任务明确保持未完成，不把整段因果推理改名为流式，不假设 causal checkpoint 即实时。性能没有硬性胜出门槛；模型负结果可完成，计划、测试或 partial/full-file-only 结果不可完成。不得改产品设置、旧任务或手工晋升/完成。

## Touches

- experiments/voice-tse-realtse-causal/run_eval.py (new)
- experiments/voice-tse-realtse-causal/check_eval.py (new)
- experiments/voice-tse-realtse-causal/backend.py (new)
- experiments/voice-tse-realtse-causal/candidates.json (new)
- experiments/voice-tse-realtse-causal/requirements.lock (new)
- experiments/voice-tse-realtse-causal/README.md (new)
- experiments/voice-tse-realtse-causal/tests/test_eval.py (new)
- tasks/gap-target-speaker-realtse-tfmap-causal-cpu.md
- ~/.local/share/claudecodeui/voice-tse-realtse-causal/ (new)

## ADR-007 dark-axis record

该轴仍暗,理由:本任务只增加 `experiments/voice-tse-realtse-causal/` 下独立 Python 研究实验，不修改 TS 产品依赖图或服务端架构机制；不虚构 L_D/L_G 读数，最终报告记录实测结果。
