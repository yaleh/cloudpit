# Voice 小模型验证：冻结语料与预注册（GOAL-066）

本目录是 GOAL-066 的**冻结层**：它不含模型、不含原始音频、不含转写文本，只包含可复跑的选样器、
hash-only manifest、模型 manifest、预注册和校验器。三个模型任务（`gap-voice-validation-lfm3` /
`-qwen3-asr` / `-moss`）与打分、裁决任务都只读这里的 manifest 与外部 references。

状态：**FROZEN**。判据第一次模型运行前已写进 `PREREG.md`；冻结时间 = 该文件的 git 首次提交时间。

## 仓库内

```
experiments/voice-model-validation/
├── PREREG.md                 # 样本 id / 臂 / 指标 / 门槛 / 排除与 not-evaluated 规则 / 完整性
├── README.md
├── select-corpus.mjs         # 只读 voice-data；确定性选样 + 复制 + references + context packs + manifest
├── check-prereg.mjs          # fail-closed：PREREG 完整性、hash 复算、冻结时间早于任何模型输出
├── manifest/
│   ├── voice-corpus.json     # hash-only；48 条样本，无任何转写文本
│   └── models.json           # HF repo/revision/文件 sha256/bytes/license/runtime/外部路径
└── tests/manifest.test.mjs   # 合成 fixture 单测（不读真实音频）
```

## 仓库外（0700/0600）

```
/data/home/yale/voice-validation-data/
├── audio/<recordId>.wav       # 48 条冻结原始音频（0600）
├── references.json            # 逐字层（基线 ASR）+ 意图层（relay 改写 finalText）+ 标识符
├── contexts/                  # no-context / oracle-hotwords / project-index-hotwords（冻结 hash 在 PREREG）
└── out/                       # 模型输出；当前没有（check-prereg 打印 "no model output yet"）
                               # AC-531 专属 scores：out/goal-066/scores.json（目录 0700 / 文件 0600，本实验独占）
                               # `out/` 根下的 scores.json 归 AC-541（Voxt 验证），本实验不读不写

/data/home/yale/models/voice-validation/   # 权重下载目标；本仓库不下载、不提交
```

## 来源与参考的边界（必须读）

- 语料来自本机 `~/.cloudpit/voice-data` 的 `dashscope-omni-relay` 真实记录，48 条，2026-10-23..12-15。
- 本窗口**没有人工逐字金标**。`references.json` 的 `verbatim` 是该音频的记录内基线 ASR
  （`qwen3.8-omni-flash`），是**配对相对参考**，不是独立标准答案；`intent` 是 relay 改写后的
  `finalText`（语义意图，可能含此前编辑框内容），不是逐字参考。
- 20.8% 样本（10 条）做了 cross-layer diff 机械复核，9 条差异大、标 `flaggedForHuman`；这是
  机械交叉检查，不是人工重听。报告与裁决必须披露这一边界，不得把 relay 输出当逐字金标。
- 最近 `voice-data` 未保存当时的 context；`oracle-hotwords` / `project-index-hotwords` 是重建，
  PREREG 明确 no-context / oracle / project-index 三个档位，不声称重放当时上下文。
- 8 条 TTS 仍在 `experiments/voice-trim/fixtures/`（合成语音，未纳入本 manifest）；466 段金标语料
  原在 `tc-verify/corpus/voice-index-loop/`，本机已不存在，不冒充、不近似替代。

## 复跑

```bash
# 1) 从原始 voice-data 重建 manifest / references / contexts（确定性；不下载任何东西）
node experiments/voice-model-validation/select-corpus.mjs \
  --voice-data ~/.cloudpit/voice-data \
  --manifest experiments/voice-model-validation/manifest/voice-corpus.json \
  --data-root /data/home/yale/voice-validation-data

# 2) 自检（PREREG 完整性 + 48 条 id 对齐 + 外部 hash/权限 + 冻结时间）
node experiments/voice-model-validation/check-prereg.mjs \
  --prereg experiments/voice-model-validation/PREREG.md \
  --out-root /data/home/yale/voice-validation-data/out

# 3) 单测（合成 fixture，不读真实音频）
node --test experiments/voice-model-validation/tests/manifest.test.mjs
```

`select-corpus.mjs` 的选样与序列化是确定性的：同一份 `voice-data` 重跑得到相同 manifest 字节。
manifest 不写时间戳、路径或转写文本，只写 id / 相对 audio 路径 / sha256 / bytes / durationSec /
providerId / ts / stratum / tags。

## 模型 manifest

`manifest/models.json` 只记录 HF 元数据（`revision` = 仓库 commit，文件 `sha256` = LFS pointer 的
sha256，`bytes`、license、runtime、仓库外目标路径）；`status` 一律是 `not-downloaded`。运行时先下载到
`/data/home/yale/models/voice-validation/<model-id>/` 并校验 sha256/bytes；不匹配即 fail-closed。

## 生产面

本目录不 import `server/`、`src/`、`shared/`，不改 `package.json`；`server/ src/ shared/ package.json`
的 diff 必须为空。模型输入只用仓库外音频，不向云端重发音频（除非用户另行授权并计费）。

### 生产/媒体边界读数（`production-boundary.mjs`）

边界读数分两面，判定不同：

- **已提交面（真闸）**：`git diff --name-only develop HEAD -- server src shared package.json`
  与媒体路径集（`*.wav` / `*.mp3` / `*.gguf` / `*.safetensors` / `*.bin`）必须为空。非空即
  `check-goal` 以具名原因失败——这是本 goal 的**提交**真的改了生产路径或媒体权重。
- **未提交面（披露）**：`git diff --name-only HEAD -- …` 与未跟踪文件逐条列出，只作为 ok 行的
  具名披露（`; uncommitted changes outside this goal: <paths>`），**不失败**。共享检出可能被并发
  会话的未提交工作树弄脏，那不属于本 goal，也不应把 AC-531 判据打红。

两个方向都由 `tests/production-boundary.test.mjs` 的合成 git 仓库覆盖（不读真实音频或外部产物）。

