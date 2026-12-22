---
id: gap-target-speaker-solospeech-same-corpus
title: SoloSpeech 完整模型同冻结语料增量评估：固定显式参考与既有榜单配对
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-target-speaker-tse-model-comparison
---
> **RETREATED / 搁置（用户要求放弃：完整 CPU SoloSpeech 运行过慢，停在 9/20，部分产物保留）**

## Proposal

根据用户试用 HF SoloSpeech demo 效果良好后提出的追加要求，在完全相同的冻结 Round1 语料和用户已确认的显式参考上，新增独立、CPU-only 的 SoloSpeech 完整模型实验。以用户试用的 `https://huggingface.co/spaces/OpenSound/SoloSpeech` 为工作流契约，不用简化版替代；完整跑全部 20 mixtures，以其中跨录音 user 8 条作为主要判断，保留 corpus 12 条及总体/按 SNR 的配对结果。模型不必胜过 baseline，负迁移也是有效结果；不宣称实时、全域 SOTA 或产品可部署。

<!-- dedup-ref -->
`gap-target-speaker-tse-model-comparison` 当前 ready，coordinator 的 fresh worker-dispatch 确认其在飞（workerPid=1615105，startedAt=1797872934392）；不扩展、改写它的代码、AC、报告或执行范围。本任务通过顶层 depends_on 链接它，只读消费其已集成且可校验的 evaluator/report baseline；`gap-target-speaker-separation-round1` 已 done，只提供冻结输入与旧 VoxLock 输出。SoloSpeech 及同机制关键词查重未发现重复。Granularity 决策：none found；coordinator instrument 已对本任务七个 experiments/voice-tse-solospeech 文件运行检查，返回 peers=[]、mentions=[]，本 agent 的逐路径 ABI 查询亦无匹配。保持独立是因为比较任务已 dispatched/in-flight 且本增量消费其交付，不是因为 LOC。

所有新参考副本、模型资产、环境、音频、逐样本结果和报告只留仓库/工作树外的新私有 run。旧输入、参考、代码和报告只读；不重新录音、重混、选择参考、自动注册或训练，不做 Voice Input/Settings/产品接线，不上传真实/合成音频、嵌入或权重，不调用外部音频 API，不创建任何 GPU runtime。

## Plan

1. 固定输入与消费边界。只读校验 `$HOME/.local/share/claudecodeui/voice-tse-round1/manifest.json` 整文件 SHA-256=`e89dff7e648908c69140dbea68e3eeebd2955151d717417a2ed0ac2a0b603b54`；解析恰好 5 clean、20 原 mixture、5 显式参考的完整 source/target 身份、窗口、WAV hash 及 float32 PCM hash，保持 8 user / 12 corpus 归组。两个用户确认参考为 `72722c13-8d2e-4e8d-a8fe-0f2ea072792f-0.wav` 的 samples [0:48000] 与 `e1230f2d-2f9c-4509-a1d2-11111862816e-0.wav` 的 samples [3849:51849]；target 绑定及所有完整身份从钉死 manifest 解析验证，不猜 ID、不改窗口。缺失/篡改即阻塞，不重新抽样替代。校验并记录比较任务已集成 evaluator 的代码身份、report/runID、baseline 文件/PCM hash；从自身目录写 adapter/导入绑定，不修改比较代码。不存在或不合规的上游产物不得伪造或借用未集成 WIP。

2. 固定公开来源与许可。Space app/requirements/README revision=`407d3b3d619ca3b8f937dea6e6947f3ce0503eb8`；app 原文 `https://huggingface.co/spaces/OpenSound/SoloSpeech/raw/407d3b3d619ca3b8f937dea6e6947f3ce0503eb8/app.py`。源码 `https://github.com/WangHelin1997/SoloSpeech`，核对 docs/quick_use.md、scripts/test_v2.py 并锁完整 commit；权重 `https://huggingface.co/OpenSound/SoloSpeech-models` 锁实际 repo SHA、发布方 LFS SHA-256 与下载字节数。只获取必需文件及依赖，不做 unrestricted snapshot，不用认证 cookie 或绕访问限制。candidates.json / requirements.lock 保存每个模块的源码、config/weight hash、URL/核实时间、解释器/包版本和加载方式。依赖必须包含 Fast-GeCo 的 `subdirectory=score_models`（完整 corrector 必需），所有直接/传递 git 依赖（含 Fast-GeCo、audiotools、SoloSpeech）固定实际完整 commit，不留浮动分支。ECAPA 的 hyperparams 配置及 `embedding_model.ckpt`、`classifier.ckpt`、`label_encoder.txt` 必须从 `yangwang825/ecapa-tdnn-vox2` 钉 repo revision 和文件哈希，不能只下载 embedding 权重后静默漏依赖。禁用 WandB/其他遥测及私有音频日志外传。Space/源码 cc-by-nc-4.0 与模型卡 cc-by-nc-sa-4.0 的差异逐项保存原文与适用对象；按研究用途及相应 NC/SA 限制处理，不把公开可下载等同宽松部署许可；无法确认必要权利则明确 blocker，不擅自推定授权。

3. 复现完整 Space 有效语义。`process_audio(test_wav,enroll_wav)` → `tse(mixture,explicit_ref)`，librosa 16 kHz mono 的实际解码/重采样/尺度语义需记录；冻结参考仍为同一个窗口。必须真实加载 Autoencoder 的 compressor.ckpt + config_compressor.json、SoloSpeech_TSE 的 extractor.pt + config_extractor.yaml（checkpoint['model']）、`yangwang825/ecapa-tdnn-vox2` ECAPA speaker encoder（单独 pin 来源/权重/许可），以及 ScoreModel 的 corrector.ckpt 和所需配置。固定 4 candidates、DDIM 200 steps、eta=0、extractor seed=42；按 enrollment embedding cosine 最大值选候选，再执行必需 corrector，保留候选分数/选择和各阶段加载/执行收据。Space 连续两次相同 sample_diffusion 调用、第一次结果被覆盖：检查并记录其 RNG/state，默认复现第二次调用的有效语义；只有证明 seed/state/output 等价才能删去冗余计算并保留等价证据。corrector 等随机阶段补齐并预先记录 Python/NumPy/Torch 等全部确定性 seed、RNG 策略和精度，不凭事后分数挑 seed。禁止用 fast_test.py、缩减 steps、candidate count=1、跳过 corrector、漏加载或随机初始化模块满足 full model；可选 fast 诊断必须独立标识且不满足任何全量 AC。

4. 审查后实现 CPU adapter。Space 有 hosting decorator、硬编码设备迁移及 import 时 pip install，不能直接导入执行。只提取/适配经审查的 inference-only 逻辑，CPU/map_location 正确、去 UI/hosting/安装/网络副作用，保留模型数学、config、权重、精度、ranking 与 corrector。逐项记录不可避免的 CPU 差异，禁止静默改算法。每个新下载/解包各放新空目录，自写脚本与其分开；不在下载目录运行解释器/构建器；先检查归档/第三方代码，再以 Python -I 及显式受控模块路径加载，不让下载目录成为隐式 cwd/import 路径。

5. 无人值守、有界且可续跑。run_solospeech.py 支持 --prepare / --run / --check 及顺序组合；所有 root/runID 显式绑定，无 stdin/用户交互。--prepare 在任何评分前写入不可变 preregistration，包含全流程 seeds、完整模型契约、数值磁盘/RAM/单 clip 与总墙钟预算、失败规则；约 6–9 GB 模型文件仅是研究阶段估计，实际以下载及 RSS 读数为准。一次一个模型、inference threads <=4，线程环境在数值库 import 前设置并由执行子进程读回；记录实际 CPU、线程、依赖/模型身份、wall/RSS/RTF，不冒充 realtime。仅 prepare 可联网抓公开资产；推理和离线 ASR 强制 deny-network 且失败关闭。逐 clip 原子 checkpoint；新 run 不覆盖旧 run，同 run 只校验复用完整 checkpoint。资源/许可/权重/依赖或运行失败保留精确错误、已完成输出及机器可读 blocked/resume 收据，返回非 0，不缩步骤换模型，不把 blocker 当完成，不要求用户介入。

6. 真实全量与公平评分。全部 20 条 genuine SoloSpeech 完整推理，不排除难例；保存原始 final corrected WAV、每条输入/参考/输出 hash、模块加载身份、4 候选/200 steps/ranking/corrector 执行证据。只读消费比较任务的 evaluator/report/baseline，按同一 item/reference/SNR 配对；baseline 复用必须验证并标 reused，不能算新推理。报告 SI-SDRi、raw-scale SNR、target-retention 和 interferer-projection leakage（明确只是投影代理），披露公式、静音/非有限处理、dtype、长度/采样率/带宽、模型自身增益与全部变换。只允许预声明固定延迟，禁止对 clean target 搜 oracle-best lag、事后 gain-fit 或峰值归一化优化分数；raw 与仅听音归一化输出分开且后者不入 raw scoring。跨模型采样率不同则提供相同 matched/common-bandwidth baseline，不把上采样当高频恢复。

7. ASR、结论与私有产物。固定同一离线 ASR 对相同 crop 做配对；已有合法 same-crop 人工 GT 才可称 WER/CER 真值，否则使用 clean-ASR text-agreement proxy 并逐字段/表格明确 non-GT，不沿用 Round1 crop 对整段转写的绝对 WER/CER。独立列 user 8（主要结论）、corpus 12、总体 20 及 by-SNR，不能混成跨录音泛化结论；不同 SNR 干扰源不同，非纯 dose response，无 target-absent 臂。联合榜单仅含已验证实测的 VoxLock、WeSep、USEF 及实际上游已准入且完成模型；不存在的分数不造数，未评估行与原因分开，不声称 SoloSpeech 必须赢。新私有 run 保留 5 个参考副本、20 完整输出、逐项/汇总 JSON、provenance/哈希清单与覆盖 20 条 source/mix/separated 路径的比较听音指南，目录 0700、文件 0600。旧资产/代码/报告前后 hash 一致，仓库 tracked/staged/untracked 均无本实验音频、嵌入、权重；测试临时媒体同样只放仓库外并与生产 run 隔离。

## AC

- [ ] AC1：`python3 -I -m unittest discover -s experiments/voice-tse-solospeech/tests -p test_solospeech.py -v` exit 0；覆盖冻结 manifest/5 参考窗口及 float32 PCM hash、上游绑定、隐私/只读/禁止自动注册、网络阻断、预算/断点恢复、采样率/增益/固定延迟/ASR proxy；篡改/缺失输出、mock/复制输入/占位 provenance、随机或漏加载模块、减候选/steps、skip-corrector 和 fast 假全量均拒收。-I 下仅显式加入可信代码路径，单测成功不替代真实执行。
- [ ] AC2：`python3 -I experiments/voice-tse-solospeech/run_solospeech.py --prepare --out "$HOME/.local/share/claudecodeui/voice-tse-solospeech" --run-id same-corpus-v1` exit 0；prepare/preregistration 绑定指定 manifest SHA、5 clean+20 mixtures+5 原参考及全部窗口/hash、8/12 分组和已集成上游 evaluator/report/baseline 身份，保存 Space pin、源码/模型 repo SHA、所需全部模块 config/weight 发布方及本地 SHA-256/字节数、实际依赖锁与许可差异原文；评分前数值资源预算、seeds 和完整模型配置齐备；重复 prepare 仅校验复用或拒绝覆盖。
- [ ] AC3：`python3 -I experiments/voice-tse-solospeech/run_solospeech.py --run --out "$HOME/.local/share/claudecodeui/voice-tse-solospeech" --run-id same-corpus-v1` exit 0；真实 CPU 完整 SoloSpeech 生成恰好 20 条 final corrected outputs，含全部 user 8、corpus 12；逐 clip 核对 compressor/extractor/ECAPA/corrector 成功加载、4 candidates、DDIM 200/eta0/seed42、最大 cosine ranking、corrector 与完整 RNG 收据，重复 diffusion 的有效第二次调用语义或可复核等价证据齐全。缺模型/资源/依赖、部分完成或 fast 诊断不得返回成功全量。
- [ ] AC4：`python3 -I experiments/voice-tse-solospeech/check_solospeech.py --out "$HOME/.local/share/claudecodeui/voice-tse-solospeech" --run-id same-corpus-v1 --require-real-full-run` exit 0；严格复核 20/20、user 8/8、corpus 12/12，模块/配置/实际加载执行收据和全部输入/参考/输出文件及 PCM hash；拒收 blocked、缺/篡改产物、fixture/mock、复用旧模型输出冒充 SoloSpeech、未训练/漏模块或简化模型。重新派生全部逐样本指标及分组汇总，不仅核对 JSON 自报字段。
- [ ] AC5：`python3 -I experiments/voice-tse-solospeech/check_solospeech.py --out "$HOME/.local/share/claudecodeui/voice-tse-solospeech" --run-id same-corpus-v1 --check-scoring` exit 0；同一配对 item/reference/SNR、native 与 matched/common-bandwidth baseline 一致，SI-SDRi/raw SNR/retention/projection proxy 可重算，只有预声明延迟，无 oracle 对齐/事后 gain-fit；same-crop ASR 的 GT 或 non-GT proxy 标签正确，拒旧 full-transcript 真值；报告独立呈现 user8 主结论/corpus12/总20/by-SNR，与已验证真实 baseline 联合排名，不捏造缺失或未评模型分数。
- [ ] AC6：`python3 -I experiments/voice-tse-solospeech/check_solospeech.py --out "$HOME/.local/share/claudecodeui/voice-tse-solospeech" --run-id same-corpus-v1 --check-private --check-readonly --check-no-audio-in-repo` exit 0；新私有 run 在仓库及工作树外且 0700/0600，保留 5 参考、20 outputs、逐项/汇总/provenance/hash 和每条比较听音路径；旧 manifest/来源/混音/参考/输出/代码/报告前后 hash 一致，tracked/staged/untracked 无本实验音频/嵌入/权重，不将既有 fixtures 误判为新泄漏。
- [ ] AC7：`python3 -I experiments/voice-tse-solospeech/check_solospeech.py --out "$HOME/.local/share/claudecodeui/voice-tse-solospeech" --run-id same-corpus-v1 --check-execution` exit 0；实际 CPU、<=4 inference threads、单模型/固定 seeds、评分前数值 disk/RAM/time 上限和每 clip checkpoint、wall/RSS/RTF 均有执行读回；资产获取与推理/ASR 分阶段，后两者禁网、无上传/API/交互。AC1 隔离超限/缺权重/网络企图的真实失败路径留下 blocked+resume 且 strict verifier 非 0，续跑不覆盖完成产物。
- [ ] AC8：`python3 -I experiments/voice-tse-solospeech/run_solospeech.py --check --out "$HOME/.local/share/claudecodeui/voice-tse-solospeech" --run-id same-corpus-v1` exit 0，等价执行 AC4–AC7 全部严格检查；README 有一次无人值守 --prepare --run --check、分阶段/续跑命令，说明 full 与 fast、许可/CPU 差异、预算及读表边界；最终提交代码上实际执行 AC1–AC8 并记录命令、退出码、runID、代码及产物身份，报告结论能从 JSON/WAV 重算。

## DoD

在最终提交代码上实际跑完并保留完整 SoloSpeech 的全部 20 条真实同语料输出，严格 verifier、计分、执行、只读与私有检查均通过；user 8 条主结论、corpus 12 条和既有模型公平配对报告可独立复核。4 候选/200 steps/ranking/corrector 与所有已训练模块不可省略；单测、smoke、provision、fast 结果、计划或仅 blocker report 都不算完成，合并也不替代实验验收。

模型分数差或不胜 baseline 不是阻塞；缺权重/许可/依赖/资源、部分样本或未验证上游产物才是未完成，保留准确 blocked/续跑收据和剩余步骤，不减弱 AC、不伪填、不以 not-evaluated 自动 done。旧任务及其 AC/代码/报告不改，旧私有资产只读，新私有完整参考/输出/报告持续保留，无数据上传或入 git。本任务不手工 promotion/complete。

## Touches

- experiments/voice-tse-solospeech/run_solospeech.py (new)
- experiments/voice-tse-solospeech/check_solospeech.py (new)
- experiments/voice-tse-solospeech/backend.py (new)
- experiments/voice-tse-solospeech/tests/test_solospeech.py (new)
- experiments/voice-tse-solospeech/README.md (new)
- experiments/voice-tse-solospeech/candidates.json (new)
- experiments/voice-tse-solospeech/requirements.lock (new)
- tasks/gap-target-speaker-solospeech-same-corpus.md
- ~/.local/share/claudecodeui/voice-tse-solospeech/ (new)

## ADR-007 dark-axis record

该轴仍暗,理由:本任务只新增 experiments/voice-tse-solospeech/ 独立 Python 研究实验、候选和依赖契约，不修改 TS 产品依赖图或服务端架构机制；不得虚构 L_D/L_G 读数，最终 Evidence 只记录可复核的真实实验与检查结果。

## 放弃记录

用户请求放弃（2026-12-22）：完整 CPU SoloSpeech 流程过慢，已停止并保留 9/20 部分产物。任务不再派发；除非用户重新立案，否则不恢复。
