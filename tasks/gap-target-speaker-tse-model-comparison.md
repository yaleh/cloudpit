---
id: gap-target-speaker-tse-model-comparison
title: 目标说话人提取新模型同冻结语料比较：WeSep、USEF 与条件准入 MeanFlow-TSE
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

按用户要求，以在线检索的公开论文、官方源码和预训练权重为依据，继续在 Round1 的完全相同冻结样本及用户已确认的显式参考上，自动完成一次独立的 CPU-only 目标说话人提取（TSE）模型比较。必测 WeSep 2024 BSRNN+ECAPA VoxCeleb1 与 USEF-TFGridNet WHAMR!；近期生成式候选 MeanFlow-TSE 必须经过预注册、仅依据兼容性/资源/许可的 CPU smoke 准入，准入则完整测全部 20 条，否则明确列 not-evaluated 及原因。不得依据分数筛模型，不要求新模型胜过 baseline。公开论文的限定榜单主张与本地实测结果必须分开，不能宣称穷尽 2026 年末全域 SOTA。

<!-- dedup-ref -->
相关但机制不同：`gap-target-speaker-separation-round1` 已 done，提供只读冻结语料与 VoxLock baseline，不负责新模型榜单；`voice-speaker-tracker-shadow`、`voice-speaker-model-provisioning`、`voice-speaker-tracking-settings-file` 已 done，分别是嵌入跟踪、嵌入模型安装及设置，不是本次波形提取比较。关键词查重未发现开放的同机制任务。Granularity 决策：none found；coordinator 已对 run_compare.py、check_compare.py、backends.py、tests/test_compare.py、README.md 的具体新路径执行 task-granularity-advice，返回 peers=[]、mentions=[]。新增 candidates.json / requirements.lock 仅承载此独立实验的候选契约与依赖锁定。

本任务是新的实验，不编辑 Round1 代码、原始音频、manifest、旧输出或旧报告。所有音频、参考、权重、下载源码、运行环境、逐样本结果和报告只留仓库外新私有根；不上传私有音频、不调用外部音频 API、不做 Settings/Voice Input/产品接线、不训练模型。用户已确认显式参考，不得重新自动选择、自动注册或按评分优化参考。

## Plan

1. 冻结契约与研究来源。首先只读验证 `$HOME/.local/share/claudecodeui/voice-tse-round1/manifest.json` 的完整文件 SHA-256 为 `e89dff7e648908c69140dbea68e3eeebd2955151d717417a2ed0ac2a0b603b54`；只消费其恰好 5 条 clean、20 条既有 mixture WAV 和 5 个显式参考的准确窗口/哈希，禁止重新抽样、重新混音或替换缺失输入。验证所有旧 WAV 哈希和参考 float32 PCM 哈希；将 manifest 的绑定及独立参考副本保存到新私有 runID。两个用户已确认 heldout 参考为 `72722c13-8d2e-4e8d-a8fe-0f2ea072792f-0.wav` 的 samples [0:48000] 对应 target `02e8fa2d...`，以及 `e1230f2d-2f9c-4509-a1d2-11111862816e-0.wav` 的 samples [3849:51849] 对应 target `0524db17...`；此处 target 前缀只作提示，完整 target/source/window/hash 身份必须从已钉 manifest 解析并交叉验证，不允许把省略号当真实 ID。全部 5 个参考使用原有窗口及 PCM dtype/hash 语义。

2. 在 candidates.json 固定候选及来源，公开网络检索只用于论文/官方代码/模型卡/许可/权重核实，不传用户信息或音频。新下载/解包各自放入新的空目录，项目自写脚本与下载目录分开，不在下载/解包目录中运行解释器或构建器；执行前检查第三方代码和归档安全，Python 使用 -I，显式受控加载必要模块。保存 source commit、权重/config SHA-256、下载字节数、URL/核实时间、依赖/解释器版本及代码与权重各自许可原文来源；观察到的 HTTP 200/大小不替代校验。禁止 bulk snapshot、认证 cookie 或访问控制绕过；仅公开下载，取资产阶段完成后禁网推理/ASR。

3. 必测 WeSep 2024：官方仓库 `https://github.com/wenet-e2e/wesep/tree/wesep_2024`，固定 revision `4c899c49c300a83f9cfd0d06a4acde7894abae0c`；预训练包 `https://www.modelscope.cn/datasets/wenet/wesep_pretrained_models/resolve/master/bsrnn_ecapa_vox1.tar.gz`，研究读数 HTTP 200 / 261570027 bytes，含 config.yaml 与 avg_model.pt。采用 `wesep/cli/extractor.py` 的显式波形 CPU 接口语义：`wesep --pretrain MODEL_DIR --audio_file MIX --audio_file2 REF --output_file OUT --device cpu`。正确使用 CPU map_location，记录归一化开关；默认可能 peak normalize 至 0.9，若支持则为 raw scoring 禁用，否则披露真实变换，不把归一化后数值冒充原始尺度。官方模型卡声明 code+weights Apache-2.0，准备阶段保存证据并核实。

4. 必测 USEF-TFGridNet WHAMR!：`https://github.com/ZBang/USEF-TSE` 固定 revision `bdaeb3609735b3a9dbedd1b0625343826f2cb5fe`；权重 `https://huggingface.co/ZBang/USEF-TSE/resolve/main/chkpt/USEF-TFGridNet/whamr%21/temp_best.pth.tar`（研究读数 188051307 bytes），配置 `https://huggingface.co/ZBang/USEF-TSE/resolve/main/chkpt/USEF-TFGridNet/config.yaml`。官方评测脚本不是 CPU 波形导出入口，编写实际 `model(mixture, reference)` 的 CPU adapter，不伪造 WAV。8 kHz 模型：冻结 16 kHz 输入与参考确定性抗混叠降采样，native 8 kHz 的 clean/mix/output 用相同处理匹配计分，并提供 16 kHz common-bandwidth 公平 baseline；不得用上采样伪装恢复高频。记录全部滤波/带宽/长度/延迟。许可 CC BY-NC 4.0，仅研究评估，不表示批准产品部署。论文 `https://arxiv.org/html/2409.02615` 报告 WSJ0 23.3 / WHAM 17.6 / WHAMR 16.1 dB SI-SDRi，属于特定 benchmark，非全域 SOTA。

5. MeanFlow-TSE 必须执行条件准入：官方 `https://github.com/rikishimizu/MeanFlow-TSE`，论文 `https://arxiv.org/html/2512.18572v1`（Interspeech 2026，生成式 one-step SOTA 限定）；准备阶段解析并锁定实际源码完整 commit 后才允许 smoke。MIT 是代码许可，权重许可必须单独查证，公开可下载不等于许可宽松。noisy extractor `https://drive.google.com/file/d/1_ngNHWx2ClfUciyBhOmC8BD2VCuj0hN3/view`（约 1.375 GB），noisy predictor `https://drive.google.com/file/d/1JJkI85nrKyNG0ZPjfat-KgUz-dbG2WKP/view`（约 62 MB）。采用官方 inference_sample.ipynb 的 CPU 推理语义，必须加载 extractor 与 predictor 两个 state_dict 并记录加载核验，不用 reportedly 未加载 predictor 权重的 eval_steps.py 路径，不准随机权重。16 kHz、3 s 原参考保持不变。任何数据集评分前写入不可变 preregistration：固定 smoke 输入、兼容性断言、许可证据要求及数值 disk/time/memory 上限；smoke 只判断有限/正确长度波形、CPU 兼容、实际权重加载与资源/许可，不读取质量指标。admitted=true 则 20 条全量必做；否则保留 not-evaluated、具体未满足规则和真实错误/许可 blocker，不静默换模型，也不称其已评估。其许可无法验证时必须明示 blocker；只有按预注册允许的候选排除分支可结束，不得借此豁免两个必测模型。

6. 单一无人值守入口 run_compare.py，支持 --prepare / --run / --check；同次调用可顺序执行三阶段，--prepare 也可先独立运行。入口/README 给出可复现命令，所有 root/runID 显式绑定，非交互、无 stdin 等待。新 runID 不覆盖任何既有 run；同 run 的续跑仅复用经校验且完整的 checkpoint，不覆盖已完成产物。CPU-only，不创建任何 GPU runtime；一次一个模型，推理线程 <=4，数值磁盘/墙钟/内存上限在评分前记录并执行；线程环境在 import 前设置，并由推理子进程记录实际配置。资产获取与离线推理分阶段，解码阶段确实禁网且失败关闭。超限保留 checkpoint 与机器可读 blocked 报告和可重现续跑信息，不算成功完成。

7. 全量评分与解释。两个必测新 backend 各跑全部 20 mixtures；MeanFlow 准入后同样跑全部 20。保留逐条真实输出、执行 provenance、模型/权重/输入/参考哈希；VoxLock 旧输出可只读复用，但须验证来源/哈希并标 reused，不能算新 backend 或伪称重新推理。所有模型按同一 item/SNR/reference 配对，报告总体 20、user 跨录音 8、corpus 同录音 12 及各 SNR 子组，不混成一个参考泛化结论。不同 SNR 使用不同 interferer，不声称纯 SNR dose response；这 20 条没有 target-absent 臂，不声称测过该能力。

8. 修正 ASR 口径：Round1 的裁剪为 3..11 s，但 _asr_record 比较整段原转写，故旧绝对 WER/CER 不作真值。若已存在对应同 crop 的人工 GT 则验证来源/窗口后使用；否则固定同一离线 SenseVoice，以 clean-ASR 文本为参照报告 text-agreement proxy，字段及表格明确标注非 ground-truth CER/WER，不新要求人工转写，不把代理升级为识别准确率。重新对相同 crop 计算模型间配对读数。

9. 计分器输出 SI-SDRi、raw-scale SNR、target-retention 及 interferer projection leakage（投影代理，不是真实源分解），明确公式、静音/非有限处理、dtype、样本长度、对齐与模型增益。只允许模型预声明的固定延迟，禁止逐模型对 clean target 搜 oracle-best lag；不为评分事后做 gain-fit/峰值归一化。跨采样率公平比较须同时披露 native 与 matched/common-bandwidth 读数，不能混用不匹配 baseline。summary、逐项 JSON、哈希清单和私有听音指南可从产物重算，论文排名证据与实测结论分列。

## AC

- [x] AC1：`python3 -I -m unittest discover -s experiments/voice-tse-model-compare/tests -p test_compare.py -v` exit 0，覆盖 manifest/source/output 缺失与篡改拒收、5 个参考窗口及 float32 PCM 哈希不符拒收、禁止自动注册/上传、采样率/抗混叠/带宽/增益/固定延迟与长度对齐计分、ASR proxy 标签、MeanFlow 评分前准入及 admitted 后全量要求；mock/复制输入/随机权重/复用 VoxLock 不能满足真实全量新 backend 验证。-I 下 sibling import 必须显式限定可信源码路径，不加入下载目录为隐式 cwd。
- [x] AC2：`python3 -I experiments/voice-tse-model-compare/run_compare.py --prepare --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" --run-id same-corpus-v1` exit 0；新私有 run 的 prepare/preregistration JSON 验证钉死 manifest SHA、5 clean+20 mixtures、5 个原参考及其窗口/PCM hash、8 user+12 corpus 分组和所有旧 WAV hash；保存候选官方来源/许可证据、固定 source commit、已下载 config/weights 哈希和实际依赖锁；MeanFlow 完成评分前兼容性/资源/许可准入判定，或明确 not-evaluated 原因，不看质量分数。新 run 不覆盖旧产物，重复 prepare 仅校验复用或明确拒绝覆盖。
- [x] AC3：`python3 -I experiments/voice-tse-model-compare/run_compare.py --run --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" --run-id same-corpus-v1` exit 0；WeSep 与 USEF 两个新真实 backend 各生成 20 条输出，每个各含全部 8 条 user；MeanFlow admitted 时第三个 backend 亦必须 20/20，未准入仅允许预注册原因对应 not-evaluated 行。记录 CPU 执行、checkpoint 成功加载/身份、输入/参考/输出哈希及真实推理收据；无假推理、无静默替代、无输入样本排除。两个必测 backend 的任何资源/权重/运行依赖缺失均不得返回成功实验。
- [x] AC4：`python3 -I experiments/voice-tse-model-compare/check_compare.py --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" --run-id same-corpus-v1 --require-real-full-run` exit 0；机器校验至少 2 个指定新 backend、各 20/20 且各 user 8/8、其余 corpus 12/12，及 admitted MeanFlow 全量；拒收测试 fixture、mock、占位 provenance、随机/漏加载 predictor 权重、缺失/篡改产物、blocked 状态。复算全部文件/PCM 哈希、逐样本 SI-SDRi/raw-scale SNR/retention/projection-leakage、长度/采样率/dtype/增益/延迟元数据与所有配对/分组汇总；unit tests 绿不能替代此真实全量判据。
- [x] AC5：`python3 -I experiments/voice-tse-model-compare/check_compare.py --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" --run-id same-corpus-v1 --check-scoring` exit 0；验证 USEF native 8 kHz matched metrics 与 16 kHz common-bandwidth baseline、WeSep normalization 实际开关/变换、仅预声明延迟且无 oracle lag；ASR 使用验证过的 same-crop 人工 GT 或明确 non-GT clean-ASR text-agreement proxy，拒绝旧 full-transcript WER/CER 作为真值；summary 独立呈现 20/8/12 及 by-SNR/model 配对，不误称 pure SNR dose response、target-absent 结果或穷尽全域 SOTA。
- [x] AC6：`python3 -I experiments/voice-tse-model-compare/check_compare.py --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" --run-id same-corpus-v1 --check-private --check-readonly --check-no-audio-in-repo` exit 0；所有新参考/输出音频/权重/源码下载/报告在仓库外新 root，目录 0700 文件 0600；旧 manifest、全部来源/混音/参考和旧输出前后哈希相同，所有旧代码/报告未编辑。检查 tracked、staged、untracked 范围无本实验私有音频/权重，勿把既有仓库 fixtures 当新产物；保留私有 run manifest、5 参考、20 wav/已评 backend、汇总/哈希与听音指南，不写入 git。
- [x] AC7：`python3 -I experiments/voice-tse-model-compare/check_compare.py --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" --run-id same-corpus-v1 --check-execution` exit 0；检查串行模型运行、<=4 inference threads、实际 CPU/deps/model 身份、评分前数值 disk/time/memory 限额与 checkpoint、所有资产先获取/推理与离线 SenseVoice 阶段禁网证据，零上传/外部音频 API/交互等待。AC1 中隔离超限/缺权重/网络企图用例必须保留 blocked 报告且真实完成 verifier 返回非 0，续跑不破坏已完成产物。
- [x] AC8：`python3 -I experiments/voice-tse-model-compare/run_compare.py --check --out "$HOME/.local/share/claudecodeui/voice-tse-model-compare" --run-id same-corpus-v1` exit 0，等价执行 AC4–AC7 所有严格检查；README 包含一次全自动 `--prepare --run --check` 命令、分阶段/续跑命令、预算与许可边界及正确读表方式。候选来源/权重许可、paper-rank evidence、实测结果、MeanFlow admitted/not-evaluated 和精确原因均可由 JSON 及文档交叉核对。所有 AC 均在最终代码提交上执行并记录命令、退出码、runID、代码与产物身份。

## DoD

在最终提交代码上完成并保留可独立复核的真实同语料实验：WeSep 与 USEF 各全部 20 条 genuine 新推理输出（分别覆盖全部 8 user / 12 corpus），MeanFlow 严格依预注册准入规则决定是否需要第三套全部 20 条。--require-real-full-run、计分/私有性/只读/执行检查和总 --check 均通过，完整运行入口无需人工交互；只跑 unit tests、只 provision、smoke 或只有 blocker report 均不算完成。模型分数差、负迁移或未胜过 VoxLock 仍是有效实验，不能据此隐藏结果。

MeanFlow 因预注册兼容性/资源/许可规则未准入时，必须有 not-evaluated 与精确 blocker，不能宣称其被评估；两个必测模型缺任何资源或任何 admitted 模型未跑完，任务保持未完成，附 checkpoint 和准确剩余步骤，不降低要求或伪填指标。完整保留新私有 run、参考、输出、可重算 manifest/汇总/听音指南及 provenance/许可证据，Round1 及原始来源只读且所有旧产物保留；无私有数据上传，无音频/权重进入 git。不得以合并替代实验验收，不做手工 promotion/done。

## Touches

- experiments/voice-tse-model-compare/run_compare.py (new)
- experiments/voice-tse-model-compare/check_compare.py (new)
- experiments/voice-tse-model-compare/backends.py (new)
- experiments/voice-tse-model-compare/tests/test_compare.py (new)
- experiments/voice-tse-model-compare/README.md (new)
- experiments/voice-tse-model-compare/candidates.json (new)
- experiments/voice-tse-model-compare/requirements.lock (new)
- tasks/gap-target-speaker-tse-model-comparison.md
- ~/.local/share/claudecodeui/voice-tse-model-compare/ (new)

## ADR-007 dark-axis record

该轴仍暗,理由:本任务只新增 experiments/voice-tse-model-compare/ 下独立 Python 研究实验及候选/依赖契约，不改 TS 产品依赖图或服务端架构机制；不得虚构 L_D/L_G 量化读数，最终 Evidence 仍须报告实际实验与检查结果。

## Evidence

- 最终代码提交：`429d77f5f`（任务分支 `task/gap-target-speaker-tse-model-comparison`），全部 AC 在该提交上执行。
- runID：`same-corpus-v1`；私有 root：`~/.local/share/claudecodeui/voice-tse-model-compare/same-corpus-v1`（仓库外，目录 0700 / 文件 0600）。
- 冻结 manifest SHA-256：`e89dff7e648908c69140dbea68e3eeebd2955151d717417a2ed0ac2a0b603b54`（与钉死值一致）；contract SHA-256：`e9e6a9841ee44ad4ed5ca56a5501e0d29562e0092486710554b81b6eaaf1b859`。
- 冻结语料：5 clean + 20 mixtures + 5 显式参考（窗口 + float32 PCM hash 全部重算一致）；分组 user=8 / corpus=12；全部旧 WAV（clean/mix/separated/interferer）hash 一致。

### AC 执行（在最终提交上，逐条命令 + 退出码）
- AC1 `python3 -I -m unittest discover -s experiments/voice-tse-model-compare/tests -p test_compare.py -v` → exit 0（26 tests OK）。
- AC2 `run_compare.py --prepare --out … --run-id same-corpus-v1` → exit 0。
- AC3 `run_compare.py --run …` → exit 0。
- AC4 `check_compare.py --require-real-full-run` → exit 0。
- AC5 `check_compare.py --check-scoring` → exit 0。
- AC6 `check_compare.py --check-private --check-readonly --check-no-audio-in-repo` → exit 0。
- AC7 `check_compare.py --check-execution` → exit 0。
- AC8 `run_compare.py --check …`（等价 AC4–AC7 全部严格检查）→ exit 0，failures=[]。

### 真实全量推理结果（20 条 / 每个 backend，8 user + 12 corpus）
- WeSep 2024 BSRNN+ECAPA（原生 16 kHz，output_norm=False 原始尺度）：n=20 mean=+15.705 min=+7.486 max=+22.262 dB SI-SDRi。
- USEF-TFGridNet WHAMR!（native 8 kHz matched）：n=20 mean=+0.724 min=-37.150 max=+17.962 dB SI-SDRi；另记 16 kHz common-bandwidth 读数（8 kHz 输出上采样、不恢复高频，仅披露）。
- 只读复用 Round-1 VoxLock（标记 reused，非新 backend）：n=20 mean=+7.629 min=-15.075 max=+18.551 dB SI-SDRi。
- 负迁移/未胜 baseline 如实保留，不据此隐藏或筛选模型。

### 条件准入与执行 provenance
- MeanFlow-TSE：status=`not-evaluated`，precise_reason=`weight-license-unverifiable`。blocker：weight licence unverifiable: the repository LICENSE is MIT for the *code* only; the checkpoints are distributed via Google Drive with no separate weight licence / model card. Public download is not a licence grant, so the weight terms cannot be established.
- 源码固定 commit：wesep `4c899c49c300a83f9cfd0d06a4acde7894abae0c`、wespeaker `820acb41d3ea1ffe2c465375189d7578f4553996`（v1.2.0）、usef `bdaeb3609735b3a9dbedd1b0625343826f2cb5fe`；MeanFlow 源码 `3955bed963d7c08bf7b9fbd6d99fea821e990c14`（未准入，不下载权重）。
- 权重 SHA 全部校验：wesep tar `a129b824…`（成员 avg_model.pt/config.yaml 亦校验）、usef `temp_best.pth.tar` `2ef45e02…` + config `88567179…`。
- 依赖（live）：torch=2.5.1+cpu torchaudio=2.5.1+cpu numpy=2.5.5 scipy=1.18.1 sherpa_onnx=2.0.4；CPU-only。
- 执行：串行（wesep→usef，时间窗不重叠），threads=4（torch 实测 4）；socket guard installed 且 self_test_blocked=True（推理阶段禁网、零上传、无外部音频 API、非交互）。
- 只读：Round-1 代码/音频/manifest/report 前后 hash 一致（readonly_snapshot 全绿）；实验音频/权重/源码均在仓库外，git tracked/staged/untracked 无本实验私有媒体。
