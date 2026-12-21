---
id: gap-target-speaker-separation-round1
title: Voice Input 前最小目标说话人分离实验（Round 1）
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

在 Voice Input 实现之前，以完全自动、无需用户交互的离线实验验证目标说话人提取（TSE）的第一轮最小可行性。输入仅来自现有单人网络语音语料 `experiments/voice-turn-detection-compare/worst-cases-replay/data/` 与用户真实语音目录 `~/.cloudcli/voice-data/`；以固定随机种子生成受控混合语音，报告目标语音相对干扰语音的预注册 SNR 档位（建议 −5/0/+5/+10 dB）和 clean/control 臂。Round 1 不引入外部噪声源，必要背景噪声由确定性程序合成。

对目标语音与混合语音运行可兼容的候选 TSE，再对原混合、分离输出及未过滤目标参考分别运行可用的本地/离线 ASR；按配对样本计算客观分离指标（至少 SI-SDRi、输出 SNR 改善及目标/干扰泄漏读数）与 ASR 指标（至少 WER、CER），区分 unfiltered 与 filtered 结果，并在 JSON 报告中保留逐样本及聚合数值。模型可用性/接口兼容性必须先验证：CAM++/WeSpeaker 说话人嵌入提取不等同于波形分离，不能冒充 TSE；ASR 必须确认本地离线执行，禁止把音频发往外部服务。

生成的合成混音、TSE 输出、逐样本结果、manifest 与报告必须保存在工作树及仓库之外的私有持久目录（默认 `~/.local/share/claudecodeui/voice-tse-round1/`），目录权限 0700、文件权限 0600；manifest 记录来源文件 SHA-256、确定性混合参数/种子、模型与运行时身份、输出路径和哈希。不得提交或上传任何真实或合成语音，也不得将音频复制到仓库。若 TSE 或离线 ASR 不可用/不兼容，仍生成并保留已能生成的样本，输出带精确缺失依赖、探测命令/错误和已完成步骤的机器可读 blocker report；不要求用户交互，不得伪报分数或声称实验完成。既有 speaker-tracker-shadow、voice-speaker-model-provisioning 与 voice-speaker-tracking-settings-file 任务已完成，但它们的嵌入/跟踪/服务端设置不是本实验的 TSE 机制；本任务与之独立。

本轮保持单一实验交付物，不做 Voice Input 产品接线、训练新模型、外部 API 调用或多轮模型榜单。

## AC

- [ ] AC1：`python3 -m unittest discover -s experiments/voice-tse-round1/tests -v` 退出 0；测试断言固定种子下混合 PCM 与 manifest 核心参数可重现、SNR 档位按目标/干扰 RMS 实测值吻合（误差 ≤0.1 dB）、输入校验阻止非单声道/非法采样率/空音频，并覆盖零级别音频的 fail-closed 行为。
- [ ] AC2：`python3 experiments/voice-tse-round1/run_round1.py --dry-run --out "$HOME/.local/share/claudecodeui/voice-tse-round1"` 退出 0，且生成的 JSON plan 列出两个指定来源根、可读到的输入样本數/hash、固定 SNR 档位、seed、候选模型/runtime 探测次序、离线 ASR 探测结果及私有输出根；dry-run 不生成音频、不联网，源码中候选 CAM++/WeSpeaker embedding API 被明确分类为 speaker embedding 而非 TSE。
- [ ] AC3：在可用模型/ASR 的成功臂中，`python3 experiments/voice-tse-round1/run_round1.py --out "$HOME/.local/share/claudecodeui/voice-tse-round1"` 退出 0；`python3 experiments/voice-tse-round1/check_round1.py --out "$HOME/.local/share/claudecodeui/voice-tse-round1"` 退出 0，并验证 machine-readable manifest/report schema、所有音频与报告哈希、per-item source/SNR/seed/model/runtime、unfiltered/filtered 两臂指标、SI-SDRi/SNR/leakage、WER/CER，以及各聚合值均可从逐样本记录重算。执行期间不得提示或等待用户输入。
- [ ] AC4：成功臂 `python3 experiments/voice-tse-round1/check_round1.py --out "$HOME/.local/share/claudecodeui/voice-tse-round1" --check-private` 退出 0；输出根及所有子目录权限为 0700、每个产物权限为 0600，所有生成混音/分离音频及报告实际位于该输出根外部仓库路径；`git status --short --untracked-files=all` 不包含真实语音或生成音频，且 `git ls-files` 对这些音频路径无命中。脚本不得提供上传行为，所有识别调用须经确认的本地/offline backend。
- [ ] AC5：以缺失 TSE backend 或缺失离线 ASR backend 的隔离探测用例运行 `python3 -m unittest discover -s experiments/voice-tse-round1/tests -v` 退出 0；被测执行路径仍保留已成功生成的样本，生成 `status: "blocked"` 的 JSON 报告，列出缺失组件、探测命令/错误、已完成步骤及剩余步骤，不填造指标、不调用在线服务、不等待用户输入，且 blocker 状态不被 checker 判为成功实验完成。
- [ ] AC6：`python3 experiments/voice-tse-round1/check_round1.py --out "$HOME/.local/share/claudecodeui/voice-tse-round1" --check-no-audio-in-repo` 退出 0；新增脚本/测试只位于 Touches 声明的 `experiments/voice-tse-round1/` 文件，且仓库的 git status/索引不包含真实/合成语音、原始用户语音、模型权重或生成音频。

## DoD

真实落地的验收须在最终提交代码上执行成功臂完整实验：保留私有持久输出、可重算的 manifest 与指标报告，检查器复核通过，私有权限正确，无语音/权重进入仓库或被上传；报告披露所有输入选择、SNR 档位、模型/runtime/ASR 实际身份、失败与排除样本、逐样本及汇总客观/ASR 指标。若任一候选 TSE/runtime 或离线 ASR 不可用/不兼容，则保留已生成样本和精确 blocker report，任务不得标 done；不以 blocker report 代替成功实验，不因缺资源放宽本 DoD，也不要求用户交互。

## Touches

- experiments/voice-tse-round1/run_round1.py (new)
- experiments/voice-tse-round1/check_round1.py (new)
- experiments/voice-tse-round1/tests/test_round1.py (new)
- tasks/gap-target-speaker-separation-round1.md
- ~/.local/share/claudecodeui/voice-tse-round1/ (new)
