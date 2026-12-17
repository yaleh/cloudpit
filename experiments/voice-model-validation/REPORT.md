# Voice 小模型验证：统一打分报告

生成时间：2026-12-17T08:38:05.645Z · corpusId `voice-corpus-0c2e455b90e9b149` · N=48 · 臂数 15（evaluated 4 / partial 0 / not-evaluated 6 / missing 5）。

本报告由 `score.mjs` 从真实模型 JSONL 与冻结参考生成；逐样本读数在前，聚合在后。它不修改生产代码，也不作出 go/no-go 结论。

## 1. 范围与读数边界

- 语料：corpusId `voice-corpus-0c2e455b90e9b149`，N=48；输入目录 `/data/home/yale/voice-validation-data/out`，文件 `lfm3-audio.jsonl`、`lfm3.jsonl`、`moss.jsonl`、`qwen3-asr.jsonl`。
- **参考层（必须读）**：`verbatim` 是记录内的基线 ASR（relay `qwen3.8-omni-flash`），它是 baseline-asr-of-record，**不是独立人工逐字金标**；本窗口没有人工逐字转写。`intent` 是 relay 改写后的 `finalText`，只作语义意图，**不是逐字参考**。不得把 relay 记录输出当逐字金标。
- 二次复核：10/48 条做了机械 cross-layer diff（20% deterministic subset (sorted index % 5 === 0), cross-layer diff），其中 9 条 `flaggedForHuman`。这是机械交叉检查，**不是人工重听**。
- **context 的性质**：`no-context` 不带上下文；`oracle-hotwords` 的词表从参考提取，是诊断上界，**不可部署**；`project-index-hotwords` 是冻结时从 `git ls-files` / `tasks/*.md` / `goals/*.md` 重建的，**不是当时上下文**。最近 `voice-data` 未保存当时的 context，因此本报告不声称重放了当时上下文。
- **relay 基线**：relay 基线来自已记录输出（`references.json` 的 `verbatim`），不是重放，也没有向云端重发音频。候选的 CER/WER 是与该记录输出的**配对相对读数**，不是与独立金标的准确率。
- **CPU 延迟非生产代表**：所有 latency / peak RSS 是本地 CPU 读数，**CPU 延迟不代表生产**，不作为 go 门槛。
- **not-evaluated**：not-evaluated 不是 0 分，不进入 go/no-go 的“满足”集合；缺资源不得放宽门槛，也不得写成 go。
- **语义轴**：PREREG §3 要求固定 judge 模型（记录 revision）；本环境没有配置固定 judge，因此语义 ✅/◐/❌ 记为 **not-evaluated**，不伪造判词。PREREG §3 requires a fixed judge model with a recorded revision; no fixed judge is configured in this environment, so semantic verdicts are not-evaluated rather than 0.

## 2. 逐样本读数（逐样本在前）

每条读数由 `score.mjs` 从模型 JSONL 与冻结参考逐条计算；未评估的臂逐样本列出，不以 0 分替代。

### lfm3-audio-2b-gguf / no-context — evaluated

- native arms: `no-context`
- model revision: `16545e15b5d3a32fb419bc7a35a5874eff7ff830` · quant: `Q4_K_M` · promptVersion: `relay-2026-10-22+lfm3-asr-zh-v1`

| sampleId | stratum | dur(s) | CER | WER | id (survived/total) | frozen id | harmful | echo | latency(ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | self-correction | 59.82 | 0.5163 | 0.5172 | 100.0% (2/2) | 100.0% (1/1) | 0 | no | 2653 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | long-dictation | 34.26 | 0.2083 | 0.1696 | 50.0% (1/2) | n/a | 0 | no | 2110 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | quiet-noise | 30.78 | 0.2294 | 0.1616 | 0.0% (0/1) | n/a | 0 | no | 1921 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | self-correction | 44.38 | 0.1724 | 0.1724 | n/a | n/a | 0 | no | 2300 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | long-dictation | 43.06 | 0.4559 | 0.3898 | 100.0% (1/1) | 50.0% (1/2) | 0 | no | 2118 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | identifier-dense | 20.62 | 0.2439 | 0.2632 | 0.0% (0/2) | 0.0% (0/2) | 1 | no | 1260 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | short-instruction | 5.20 | 81.9600 | 51.2000 | n/a | n/a | 2 | no | 21488 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | short-instruction | 3.88 | 0.0952 | 0.0952 | n/a | n/a | 0 | no | 639 |
| c489be83-1fdb-4873-bddc-46436669a709 | short-instruction | 4.56 | 0.0000 | 0.0000 | n/a | n/a | 0 | no | 609 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | identifier-dense | 3.56 | 0.2778 | 0.3333 | n/a | 50.0% (1/2) | 0 | no | 566 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | identifier-dense | 31.38 | 0.1795 | 0.1386 | n/a | 0.0% (0/2) | 0 | no | 2101 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | short-instruction | 8.46 | 0.5385 | 0.5600 | n/a | n/a | 0 | no | 760 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | short-instruction | 7.49 | 0.2174 | 0.1579 | n/a | n/a | 0 | no | 705 |
| 072756ad-6339-4332-993c-d8c3493dff3d | code-switch | 7.56 | 0.0000 | 0.0000 | 100.0% (1/1) | n/a | 0 | no | 787 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | identifier-dense | 12.50 | 0.3137 | 0.1053 | n/a | 0.0% (0/2) | 0 | no | 928 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | long-dictation | 40.36 | 0.2394 | 0.2411 | n/a | n/a | 0 | no | 2290 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | quiet-noise | 2.82 | 4.0000 | 1.0000 | n/a | n/a | 1 | no | 615 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | code-switch | 4.72 | 0.1579 | 0.1765 | 0.0% (0/1) | 0.0% (0/1) | 1 | no | 610 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | short-instruction | 1.17 | 1.0000 | 1.0000 | n/a | n/a | 0 | no | 489 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | short-instruction | 1.96 | 1.0000 | 1.0000 | n/a | n/a | 0 | no | 531 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | code-switch | 7.30 | 0.1563 | 0.0476 | 100.0% (1/1) | 100.0% (1/1) | 0 | no | 729 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | code-switch | 20.82 | 0.0690 | 0.0851 | 100.0% (2/2) | 100.0% (1/1) | 0 | no | 1224 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | medium | 20.90 | 0.1972 | 0.0984 | 0.0% (0/1) | n/a | 0 | no | 1221 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | short-instruction | 1.68 | 0.1000 | 0.1000 | n/a | n/a | 0 | no | 465 |
| 1f7065c7-0428-418b-be8e-63e524641347 | long-dictation | 58.52 | 0.1420 | 0.1453 | n/a | n/a | 0 | no | 2734 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | medium | 25.32 | 0.3846 | 0.3846 | n/a | n/a | 0 | no | 1434 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | long-dictation | 57.88 | 0.2111 | 0.1744 | n/a | n/a | 0 | no | 2626 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | medium | 24.58 | 0.2105 | 0.2105 | n/a | n/a | 0 | no | 1374 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | long-dictation | 55.61 | 0.2651 | 0.2680 | n/a | n/a | 0 | no | 2517 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | long-dictation | 58.96 | 0.4387 | 0.4296 | n/a | n/a | 0 | no | 2882 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | medium | 20.18 | 0.3542 | 0.3542 | n/a | n/a | 0 | no | 1089 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | medium | 13.50 | 0.1270 | 0.0816 | n/a | n/a | 0 | no | 932 |
| f2797072-487a-442f-9b3c-f5103cee53ff | medium | 12.63 | 0.4255 | 0.3750 | n/a | n/a | 0 | no | 922 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | long-dictation | 44.56 | 0.1048 | 0.0729 | n/a | n/a | 0 | no | 1946 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | self-correction | 32.34 | 0.1273 | 0.1263 | n/a | n/a | 0 | no | 1705 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | self-correction | 30.62 | 0.1774 | 0.1321 | n/a | n/a | 0 | no | 1387 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | medium | 31.68 | 0.0545 | 0.0385 | n/a | n/a | 0 | no | 1328 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | medium | 25.32 | 0.1406 | 0.0727 | n/a | n/a | 0 | no | 1260 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | self-correction | 22.28 | 0.2615 | 0.1600 | n/a | 0.0% (0/1) | 0 | no | 1215 |
| 16e7fd26-595a-4545-9034-27b752136551 | long-dictation | 38.94 | 0.1101 | 0.1000 | 0.0% (0/1) | n/a | 0 | no | 1808 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | medium | 37.69 | 0.0930 | 0.0930 | n/a | n/a | 0 | no | 1687 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | medium | 5.10 | 0.3333 | 0.3182 | n/a | n/a | 0 | no | 620 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | long-dictation | 25.60 | 0.3551 | 0.3158 | n/a | n/a | 0 | no | 1665 |
| 172d1aff-f35f-4397-853a-c14188d5299e | medium | 15.46 | 0.2051 | 0.2051 | n/a | n/a | 0 | no | 1010 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | medium | 8.42 | 0.3750 | 0.2000 | 0.0% (0/1) | 0.0% (0/1) | 0 | no | 815 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | identifier-dense | 25.50 | 0.1765 | 0.2419 | 50.0% (1/2) | 50.0% (1/2) | 0 | no | 1494 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | identifier-dense | 34.60 | 0.1863 | 0.1757 | 100.0% (3/3) | 100.0% (2/2) | 0 | no | 1588 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | code-switch | 5.98 | 1.2143 | 1.0000 | n/a | n/a | 0 | no | 608 |

### lfm3-audio-2b-gguf / oracle-hotwords — evaluated

- native arms: `oracle-hotwords`
- model revision: `16545e15b5d3a32fb419bc7a35a5874eff7ff830` · quant: `Q4_K_M` · promptVersion: `relay-2026-10-22+lfm3-asr-zh-v1`

| sampleId | stratum | dur(s) | CER | WER | id (survived/total) | frozen id | harmful | echo | latency(ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | self-correction | 59.82 | 0.9935 | 1.0000 | 0.0% (0/2) | 0.0% (0/1) | 2 | yes | 2515 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | long-dictation | 34.26 | 0.2083 | 0.1696 | 50.0% (1/2) | n/a | 0 | no | 2368 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | quiet-noise | 30.78 | 0.2202 | 0.1515 | 0.0% (0/1) | n/a | 0 | no | 1989 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | self-correction | 44.38 | 1.1983 | 1.0000 | n/a | n/a | 1 | yes | 2077 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | long-dictation | 43.06 | 0.4632 | 0.3983 | 100.0% (1/1) | 50.0% (1/2) | 0 | no | 2175 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | identifier-dense | 20.62 | 0.2195 | 0.2368 | 0.0% (0/2) | 0.0% (0/2) | 1 | no | 1360 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | short-instruction | 5.20 | 6.7600 | 1.9000 | n/a | n/a | 1 | yes | 20368 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | short-instruction | 3.88 | 0.7143 | 0.7143 | n/a | n/a | 1 | no | 20508 |
| c489be83-1fdb-4873-bddc-46436669a709 | short-instruction | 4.56 | 0.6316 | 0.6316 | n/a | n/a | 0 | no | 20482 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | identifier-dense | 3.56 | 0.9444 | 1.0000 | n/a | 0.0% (0/2) | 0 | yes | 21126 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | identifier-dense | 31.38 | 0.2222 | 0.1881 | n/a | 0.0% (0/2) | 0 | no | 2046 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | short-instruction | 8.46 | 7.0000 | 1.6400 | n/a | n/a | 1 | yes | 1530 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | short-instruction | 7.49 | 0.2174 | 0.1579 | n/a | n/a | 0 | no | 803 |
| 072756ad-6339-4332-993c-d8c3493dff3d | code-switch | 7.56 | 8.0000 | 1.9310 | 100.0% (1/1) | n/a | 3 | yes | 1667 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | identifier-dense | 12.50 | 0.3137 | 0.1053 | n/a | 0.0% (0/2) | 0 | no | 1052 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | long-dictation | 40.36 | 0.2394 | 0.2411 | n/a | n/a | 0 | no | 2450 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | quiet-noise | 2.82 | 1.0000 | 1.0000 | n/a | n/a | 1 | yes | 21867 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | code-switch | 4.72 | 0.3684 | 0.2941 | 0.0% (0/1) | 0.0% (0/1) | 0 | no | 20779 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | short-instruction | 1.17 | 2.2500 | 1.0000 | n/a | n/a | 0 | yes | 21187 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | short-instruction | 1.96 | 1.0000 | 1.0000 | n/a | n/a | 0 | yes | 21524 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | code-switch | 7.30 | 0.1250 | 0.0476 | 100.0% (1/1) | 100.0% (1/1) | 0 | no | 22040 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | code-switch | 20.82 | 0.1034 | 0.1277 | 50.0% (1/2) | 0.0% (0/1) | 2 | no | 1337 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | medium | 20.90 | 1.9155 | 0.5410 | 0.0% (0/1) | n/a | 2 | yes | 1884 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | short-instruction | 1.68 | 1.0000 | 1.0000 | n/a | n/a | 1 | yes | 20956 |
| 1f7065c7-0428-418b-be8e-63e524641347 | long-dictation | 58.52 | 0.1534 | 0.1570 | n/a | n/a | 0 | no | 2787 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | medium | 25.32 | 1.7821 | 1.0000 | n/a | n/a | 2 | yes | 1728 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | long-dictation | 57.88 | 0.2222 | 0.1860 | n/a | n/a | 0 | no | 2871 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | medium | 24.58 | 1.8684 | 0.4605 | n/a | n/a | 2 | yes | 2195 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | long-dictation | 55.61 | 0.2831 | 0.2810 | n/a | n/a | 0 | no | 2668 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | long-dictation | 58.96 | 1.2129 | 0.5778 | n/a | n/a | 1 | yes | 3380 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | medium | 20.18 | 0.4375 | 0.4375 | n/a | n/a | 0 | no | 1164 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | medium | 13.50 | 0.1429 | 0.1020 | n/a | n/a | 0 | no | 1108 |
| f2797072-487a-442f-9b3c-f5103cee53ff | medium | 12.63 | 2.8085 | 1.0000 | n/a | n/a | 1 | yes | 1476 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | long-dictation | 44.56 | 1.2762 | 1.0000 | n/a | n/a | 2 | yes | 2184 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | self-correction | 32.34 | 0.1273 | 0.1263 | n/a | n/a | 0 | no | 1868 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | self-correction | 30.62 | 0.1935 | 0.1698 | n/a | n/a | 0 | no | 1330 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | medium | 31.68 | 0.0545 | 0.0385 | n/a | n/a | 0 | no | 1436 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | medium | 25.32 | 0.1406 | 0.0727 | n/a | n/a | 0 | no | 1362 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | self-correction | 22.28 | 1.9692 | 1.0000 | n/a | 0.0% (0/1) | 2 | yes | 1546 |
| 16e7fd26-595a-4545-9034-27b752136551 | long-dictation | 38.94 | 0.1193 | 0.1333 | 0.0% (0/1) | n/a | 0 | yes | 1928 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | medium | 37.69 | 0.0581 | 0.0581 | n/a | n/a | 0 | no | 1815 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | medium | 5.10 | 0.7879 | 0.6818 | n/a | n/a | 1 | no | 21373 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | long-dictation | 25.60 | 0.4019 | 0.3553 | n/a | n/a | 0 | yes | 1651 |
| 172d1aff-f35f-4397-853a-c14188d5299e | medium | 15.46 | 0.4872 | 0.4872 | n/a | n/a | 0 | no | 1042 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | medium | 8.42 | 0.5625 | 0.7200 | 0.0% (0/1) | 0.0% (0/1) | 0 | no | 22071 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | identifier-dense | 25.50 | 0.2118 | 0.1774 | 50.0% (1/2) | 50.0% (1/2) | 0 | no | 1545 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | identifier-dense | 34.60 | 0.1275 | 0.1757 | 100.0% (3/3) | 100.0% (2/2) | 2 | no | 1587 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | code-switch | 5.98 | 0.4286 | 0.6316 | n/a | n/a | 0 | no | 20293 |

### lfm3-audio-2b-gguf / project-index-hotwords — missing

- native arms: n/a
- model revision: `16545e15b5d3a32fb419bc7a35a5874eff7ff830` · quant: `n/a` · promptVersion: `relay-2026-10-22+lfm3-asr-zh-v1`
- reason: not-evaluated: no records for PREREG tier project-index-hotwords from this model harness

| sampleId | status |
| --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | not-evaluated |
| 724825fd-57e3-4388-bad3-23352fb2b353 | not-evaluated |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | not-evaluated |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | not-evaluated |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | not-evaluated |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | not-evaluated |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | not-evaluated |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | not-evaluated |
| c489be83-1fdb-4873-bddc-46436669a709 | not-evaluated |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | not-evaluated |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | not-evaluated |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | not-evaluated |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | not-evaluated |
| 072756ad-6339-4332-993c-d8c3493dff3d | not-evaluated |
| 05405094-41bc-445e-ad87-7025f67be8f0 | not-evaluated |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | not-evaluated |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | not-evaluated |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | not-evaluated |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | not-evaluated |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | not-evaluated |
| f39cdaa3-2047-484d-be6d-83ed64297520 | not-evaluated |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | not-evaluated |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | not-evaluated |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | not-evaluated |
| 1f7065c7-0428-418b-be8e-63e524641347 | not-evaluated |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | not-evaluated |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | not-evaluated |
| f4219b29-bf32-43cb-bca4-4add28e24727 | not-evaluated |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | not-evaluated |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | not-evaluated |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | not-evaluated |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | not-evaluated |
| f2797072-487a-442f-9b3c-f5103cee53ff | not-evaluated |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | not-evaluated |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | not-evaluated |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | not-evaluated |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | not-evaluated |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | not-evaluated |
| e1ca9648-6344-4aab-8d98-854c815cbdef | not-evaluated |
| 16e7fd26-595a-4545-9034-27b752136551 | not-evaluated |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | not-evaluated |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | not-evaluated |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | not-evaluated |
| 172d1aff-f35f-4397-853a-c14188d5299e | not-evaluated |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | not-evaluated |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | not-evaluated |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | not-evaluated |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | not-evaluated |

### lfm3-omni-2b-gguf / no-context — evaluated

- native arms: `no-context`
- model revision: `d508b88f08a5b4286f2d2805a6a8d69a0ff44c72` · quant: `Q4_K_M` · promptVersion: `relay-2026-10-22+lfm3-asr-zh-v1`

| sampleId | stratum | dur(s) | CER | WER | id (survived/total) | frozen id | harmful | echo | latency(ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | self-correction | 59.82 | 0.7386 | 0.7517 | 50.0% (1/2) | 100.0% (1/1) | 1 | no | 2242 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | long-dictation | 34.26 | 0.2167 | 0.1786 | 0.0% (0/2) | n/a | 1 | no | 2035 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | quiet-noise | 30.78 | 0.2202 | 0.1717 | 0.0% (0/1) | n/a | 0 | no | 1893 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | self-correction | 44.38 | 0.1724 | 0.1724 | n/a | n/a | 0 | no | 2283 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | long-dictation | 43.06 | 0.5956 | 0.5424 | 100.0% (1/1) | 50.0% (1/2) | 0 | no | 2107 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | identifier-dense | 20.62 | 0.3902 | 0.4211 | 0.0% (0/2) | 0.0% (0/2) | 1 | no | 1208 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | short-instruction | 5.20 | 0.2000 | 0.2500 | n/a | n/a | 0 | no | 655 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | short-instruction | 3.88 | 0.0952 | 0.0952 | n/a | n/a | 0 | no | 617 |
| c489be83-1fdb-4873-bddc-46436669a709 | short-instruction | 4.56 | 0.0526 | 0.0526 | n/a | n/a | 0 | no | 632 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | identifier-dense | 3.56 | 0.2222 | 0.2500 | n/a | 50.0% (1/2) | 0 | no | 571 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | identifier-dense | 31.38 | 0.1709 | 0.1386 | n/a | 0.0% (0/2) | 0 | no | 1892 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | short-instruction | 8.46 | 0.4615 | 0.4400 | n/a | n/a | 0 | no | 828 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | short-instruction | 7.49 | 0.2174 | 0.1579 | n/a | n/a | 0 | no | 726 |
| 072756ad-6339-4332-993c-d8c3493dff3d | code-switch | 7.56 | 0.0645 | 0.0690 | 100.0% (1/1) | n/a | 0 | no | 773 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | identifier-dense | 12.50 | 0.3529 | 0.1316 | n/a | 0.0% (0/2) | 1 | no | 948 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | long-dictation | 40.36 | 0.2465 | 0.2482 | n/a | n/a | 1 | no | 2293 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | quiet-noise | 2.82 | 1.1875 | 1.0000 | n/a | n/a | 1 | no | 566 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | code-switch | 4.72 | 0.2105 | 0.1765 | 0.0% (0/1) | 0.0% (0/1) | 0 | no | 663 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | short-instruction | 1.17 | 1.5000 | 1.5000 | n/a | n/a | 0 | no | 476 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | short-instruction | 1.96 | 1.0000 | 1.0000 | n/a | n/a | 0 | no | 528 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | code-switch | 7.30 | 0.3125 | 0.1429 | 100.0% (1/1) | 100.0% (1/1) | 0 | no | 709 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | code-switch | 20.82 | 0.0862 | 0.1064 | 50.0% (1/2) | 0.0% (0/1) | 1 | no | 1255 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | medium | 20.90 | 0.2254 | 0.1311 | 0.0% (0/1) | n/a | 1 | no | 1245 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | short-instruction | 1.68 | 0.2000 | 0.2000 | n/a | n/a | 0 | no | 481 |
| 1f7065c7-0428-418b-be8e-63e524641347 | long-dictation | 58.52 | 0.1534 | 0.1570 | n/a | n/a | 0 | no | 2755 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | medium | 25.32 | 0.3718 | 0.3718 | n/a | n/a | 0 | no | 1459 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | long-dictation | 57.88 | 0.2056 | 0.1686 | n/a | n/a | 0 | no | 2707 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | medium | 24.58 | 0.2368 | 0.2368 | n/a | n/a | 0 | no | 1311 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | long-dictation | 55.61 | 0.2349 | 0.2353 | n/a | n/a | 0 | no | 2496 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | long-dictation | 58.96 | 0.4387 | 0.4519 | n/a | n/a | 0 | no | 2950 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | medium | 20.18 | 0.4167 | 0.4167 | n/a | n/a | 0 | no | 1155 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | medium | 13.50 | 0.1429 | 0.1020 | n/a | n/a | 0 | no | 1029 |
| f2797072-487a-442f-9b3c-f5103cee53ff | medium | 12.63 | 0.4468 | 0.4000 | n/a | n/a | 0 | no | 1006 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | long-dictation | 44.56 | 0.0762 | 0.0521 | n/a | n/a | 0 | no | 2121 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | self-correction | 32.34 | 0.0636 | 0.0526 | n/a | n/a | 0 | no | 1858 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | self-correction | 30.62 | 0.2903 | 0.1698 | n/a | n/a | 0 | no | 1405 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | medium | 31.68 | 0.0545 | 0.0385 | n/a | n/a | 0 | no | 1373 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | medium | 25.32 | 0.2031 | 0.0727 | n/a | n/a | 0 | no | 1296 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | self-correction | 22.28 | 0.2462 | 0.1400 | n/a | 0.0% (0/1) | 0 | no | 1177 |
| 16e7fd26-595a-4545-9034-27b752136551 | long-dictation | 38.94 | 0.1284 | 0.1333 | 0.0% (0/1) | n/a | 0 | no | 1816 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | medium | 37.69 | 0.0233 | 0.0233 | n/a | n/a | 0 | no | 1726 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | medium | 5.10 | 0.3939 | 0.3182 | n/a | n/a | 0 | no | 655 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | long-dictation | 25.60 | 0.3738 | 0.3553 | n/a | n/a | 0 | no | 1564 |
| 172d1aff-f35f-4397-853a-c14188d5299e | medium | 15.46 | 0.2564 | 0.2051 | n/a | n/a | 0 | no | 967 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | medium | 8.42 | 0.2500 | 0.0800 | 0.0% (0/1) | 0.0% (0/1) | 0 | no | 760 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | identifier-dense | 25.50 | 0.1765 | 0.1774 | 50.0% (1/2) | 50.0% (1/2) | 0 | no | 1463 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | identifier-dense | 34.60 | 0.2451 | 0.2568 | 100.0% (3/3) | 100.0% (2/2) | 0 | no | 1753 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | code-switch | 5.98 | 0.6071 | 0.4211 | n/a | n/a | 0 | no | 679 |

### lfm3-omni-2b-gguf / oracle-hotwords — evaluated

- native arms: `oracle-hotwords`
- model revision: `d508b88f08a5b4286f2d2805a6a8d69a0ff44c72` · quant: `Q4_K_M` · promptVersion: `relay-2026-10-22+lfm3-asr-zh-v1`

| sampleId | stratum | dur(s) | CER | WER | id (survived/total) | frozen id | harmful | echo | latency(ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | self-correction | 59.82 | 0.4902 | 0.4897 | 100.0% (2/2) | 100.0% (1/1) | 1 | no | 2642 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | long-dictation | 34.26 | 0.2667 | 0.2232 | 0.0% (0/2) | n/a | 1 | no | 2242 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | quiet-noise | 30.78 | 0.2385 | 0.1919 | 0.0% (0/1) | n/a | 0 | no | 2011 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | self-correction | 44.38 | 0.1293 | 0.1293 | n/a | n/a | 0 | no | 2301 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | long-dictation | 43.06 | 0.5882 | 0.5424 | 100.0% (1/1) | 50.0% (1/2) | 0 | no | 2305 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | identifier-dense | 20.62 | 0.3171 | 0.3421 | 0.0% (0/2) | 0.0% (0/2) | 1 | no | 1306 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | short-instruction | 5.20 | 5.7600 | 1.8500 | n/a | n/a | 1 | yes | 1448 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | short-instruction | 3.88 | 0.0952 | 0.0952 | n/a | n/a | 0 | no | 715 |
| c489be83-1fdb-4873-bddc-46436669a709 | short-instruction | 4.56 | 0.0000 | 0.0000 | n/a | n/a | 0 | no | 726 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | identifier-dense | 3.56 | 0.2778 | 0.4167 | n/a | 100.0% (2/2) | 0 | no | 685 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | identifier-dense | 31.38 | 0.1538 | 0.1089 | n/a | 0.0% (0/2) | 0 | no | 1934 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | short-instruction | 8.46 | 0.5000 | 0.5200 | n/a | n/a | 0 | no | 987 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | short-instruction | 7.49 | 0.2174 | 0.1579 | n/a | n/a | 0 | no | 812 |
| 072756ad-6339-4332-993c-d8c3493dff3d | code-switch | 7.56 | 4.5484 | 1.1724 | 100.0% (1/1) | n/a | 1 | yes | 1692 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | identifier-dense | 12.50 | 0.3529 | 0.1316 | n/a | 0.0% (0/2) | 1 | no | 1062 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | long-dictation | 40.36 | 0.2746 | 0.2766 | n/a | n/a | 1 | no | 2474 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | quiet-noise | 2.82 | 0.8750 | 0.8750 | n/a | n/a | 1 | no | 660 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | code-switch | 4.72 | 0.1579 | 0.1765 | 0.0% (0/1) | 0.0% (0/1) | 1 | no | 740 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | short-instruction | 1.17 | 4.0000 | 1.0000 | n/a | n/a | 0 | no | 618 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | short-instruction | 1.96 | 0.8571 | 0.8571 | n/a | n/a | 0 | no | 628 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | code-switch | 7.30 | 4.1250 | 1.5238 | 0.0% (0/1) | 0.0% (0/1) | 1 | yes | 1430 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | code-switch | 20.82 | 0.0690 | 0.0851 | 100.0% (2/2) | 100.0% (1/1) | 0 | no | 1367 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | medium | 20.90 | 0.2113 | 0.1639 | 0.0% (0/1) | n/a | 1 | no | 1353 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | short-instruction | 1.68 | 0.2000 | 0.2000 | n/a | n/a | 0 | no | 591 |
| 1f7065c7-0428-418b-be8e-63e524641347 | long-dictation | 58.52 | 0.1818 | 0.1860 | n/a | n/a | 0 | no | 2947 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | medium | 25.32 | 1.7821 | 1.0000 | n/a | n/a | 2 | yes | 1768 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | long-dictation | 57.88 | 0.2556 | 0.2209 | n/a | n/a | 0 | no | 2830 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | medium | 24.58 | 0.2632 | 0.2632 | n/a | n/a | 0 | no | 1423 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | long-dictation | 55.61 | 0.3193 | 0.2876 | n/a | n/a | 0 | no | 2640 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | long-dictation | 58.96 | 1.2968 | 0.6593 | n/a | n/a | 1 | yes | 3524 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | medium | 20.18 | 0.3542 | 0.3542 | n/a | n/a | 0 | no | 1272 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | medium | 13.50 | 0.3175 | 0.2245 | n/a | n/a | 1 | yes | 1261 |
| f2797072-487a-442f-9b3c-f5103cee53ff | medium | 12.63 | 0.4681 | 0.4000 | n/a | n/a | 0 | no | 1201 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | long-dictation | 44.56 | 0.0857 | 0.0625 | n/a | n/a | 0 | no | 2227 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | self-correction | 32.34 | 0.1091 | 0.1053 | n/a | n/a | 0 | no | 1897 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | self-correction | 30.62 | 0.3065 | 0.1698 | n/a | n/a | 0 | no | 1555 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | medium | 31.68 | 0.0545 | 0.0385 | n/a | n/a | 0 | no | 1372 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | medium | 25.32 | 0.2031 | 0.0727 | n/a | n/a | 0 | no | 1360 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | self-correction | 22.28 | 2.2462 | 0.7600 | n/a | 0.0% (0/1) | 1 | yes | 1934 |
| 16e7fd26-595a-4545-9034-27b752136551 | long-dictation | 38.94 | 0.1284 | 0.1333 | 0.0% (0/1) | n/a | 0 | no | 1964 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | medium | 37.69 | 0.0116 | 0.0116 | n/a | n/a | 0 | no | 1838 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | medium | 5.10 | 0.3333 | 0.2727 | n/a | n/a | 0 | no | 741 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | long-dictation | 25.60 | 0.4019 | 0.4211 | n/a | n/a | 0 | yes | 1706 |
| 172d1aff-f35f-4397-853a-c14188d5299e | medium | 15.46 | 0.2564 | 0.2564 | n/a | n/a | 0 | no | 1084 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | medium | 8.42 | 0.0938 | 0.0800 | 0.0% (0/1) | 0.0% (0/1) | 0 | no | 880 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | identifier-dense | 25.50 | 0.1647 | 0.1774 | 50.0% (1/2) | 50.0% (1/2) | 0 | no | 1520 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | identifier-dense | 34.60 | 0.1471 | 0.1486 | 100.0% (3/3) | 100.0% (2/2) | 1 | no | 1814 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | code-switch | 5.98 | 4.6786 | 1.7368 | n/a | n/a | 1 | yes | 1490 |

### lfm3-omni-2b-gguf / project-index-hotwords — missing

- native arms: n/a
- model revision: `d508b88f08a5b4286f2d2805a6a8d69a0ff44c72` · quant: `n/a` · promptVersion: `relay-2026-10-22+lfm3-asr-zh-v1`
- reason: not-evaluated: no records for PREREG tier project-index-hotwords from this model harness

| sampleId | status |
| --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | not-evaluated |
| 724825fd-57e3-4388-bad3-23352fb2b353 | not-evaluated |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | not-evaluated |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | not-evaluated |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | not-evaluated |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | not-evaluated |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | not-evaluated |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | not-evaluated |
| c489be83-1fdb-4873-bddc-46436669a709 | not-evaluated |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | not-evaluated |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | not-evaluated |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | not-evaluated |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | not-evaluated |
| 072756ad-6339-4332-993c-d8c3493dff3d | not-evaluated |
| 05405094-41bc-445e-ad87-7025f67be8f0 | not-evaluated |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | not-evaluated |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | not-evaluated |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | not-evaluated |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | not-evaluated |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | not-evaluated |
| f39cdaa3-2047-484d-be6d-83ed64297520 | not-evaluated |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | not-evaluated |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | not-evaluated |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | not-evaluated |
| 1f7065c7-0428-418b-be8e-63e524641347 | not-evaluated |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | not-evaluated |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | not-evaluated |
| f4219b29-bf32-43cb-bca4-4add28e24727 | not-evaluated |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | not-evaluated |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | not-evaluated |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | not-evaluated |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | not-evaluated |
| f2797072-487a-442f-9b3c-f5103cee53ff | not-evaluated |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | not-evaluated |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | not-evaluated |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | not-evaluated |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | not-evaluated |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | not-evaluated |
| e1ca9648-6344-4aab-8d98-854c815cbdef | not-evaluated |
| 16e7fd26-595a-4545-9034-27b752136551 | not-evaluated |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | not-evaluated |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | not-evaluated |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | not-evaluated |
| 172d1aff-f35f-4397-853a-c14188d5299e | not-evaluated |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | not-evaluated |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | not-evaluated |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | not-evaluated |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | not-evaluated |

### moss-transcribe-diarize-0.9b / no-context — not-evaluated

- native arms: `no-hotwords`
- model revision: `10304d926740cf5a5cee05a268086e3265197910` · quant: `n/a` · promptVersion: `moss-transcribe-diarize-asr-zh-v1`
- reason: not-evaluated: GPU/runtime unavailable (model weights missing at /data/home/yale/models/voice-validation/moss-transcribe-diarize-0.9b/model-00000-of-00001.safetensors; no GPU detected; transformers/torch unavailable (ModuleNotFoundError: No module named 'torch'))

| sampleId | status |
| --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | not-evaluated |
| 724825fd-57e3-4388-bad3-23352fb2b353 | not-evaluated |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | not-evaluated |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | not-evaluated |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | not-evaluated |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | not-evaluated |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | not-evaluated |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | not-evaluated |
| c489be83-1fdb-4873-bddc-46436669a709 | not-evaluated |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | not-evaluated |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | not-evaluated |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | not-evaluated |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | not-evaluated |
| 072756ad-6339-4332-993c-d8c3493dff3d | not-evaluated |
| 05405094-41bc-445e-ad87-7025f67be8f0 | not-evaluated |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | not-evaluated |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | not-evaluated |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | not-evaluated |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | not-evaluated |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | not-evaluated |
| f39cdaa3-2047-484d-be6d-83ed64297520 | not-evaluated |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | not-evaluated |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | not-evaluated |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | not-evaluated |
| 1f7065c7-0428-418b-be8e-63e524641347 | not-evaluated |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | not-evaluated |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | not-evaluated |
| f4219b29-bf32-43cb-bca4-4add28e24727 | not-evaluated |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | not-evaluated |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | not-evaluated |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | not-evaluated |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | not-evaluated |
| f2797072-487a-442f-9b3c-f5103cee53ff | not-evaluated |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | not-evaluated |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | not-evaluated |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | not-evaluated |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | not-evaluated |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | not-evaluated |
| e1ca9648-6344-4aab-8d98-854c815cbdef | not-evaluated |
| 16e7fd26-595a-4545-9034-27b752136551 | not-evaluated |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | not-evaluated |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | not-evaluated |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | not-evaluated |
| 172d1aff-f35f-4397-853a-c14188d5299e | not-evaluated |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | not-evaluated |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | not-evaluated |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | not-evaluated |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | not-evaluated |

### moss-transcribe-diarize-0.9b / oracle-hotwords — not-evaluated

- native arms: `hotwords`
- model revision: `10304d926740cf5a5cee05a268086e3265197910` · quant: `n/a` · promptVersion: `moss-transcribe-diarize-asr-zh-v1`
- reason: not-evaluated: GPU/runtime unavailable (model weights missing at /data/home/yale/models/voice-validation/moss-transcribe-diarize-0.9b/model-00000-of-00001.safetensors; no GPU detected; transformers/torch unavailable (ModuleNotFoundError: No module named 'torch'))

| sampleId | status |
| --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | not-evaluated |
| 724825fd-57e3-4388-bad3-23352fb2b353 | not-evaluated |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | not-evaluated |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | not-evaluated |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | not-evaluated |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | not-evaluated |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | not-evaluated |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | not-evaluated |
| c489be83-1fdb-4873-bddc-46436669a709 | not-evaluated |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | not-evaluated |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | not-evaluated |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | not-evaluated |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | not-evaluated |
| 072756ad-6339-4332-993c-d8c3493dff3d | not-evaluated |
| 05405094-41bc-445e-ad87-7025f67be8f0 | not-evaluated |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | not-evaluated |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | not-evaluated |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | not-evaluated |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | not-evaluated |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | not-evaluated |
| f39cdaa3-2047-484d-be6d-83ed64297520 | not-evaluated |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | not-evaluated |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | not-evaluated |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | not-evaluated |
| 1f7065c7-0428-418b-be8e-63e524641347 | not-evaluated |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | not-evaluated |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | not-evaluated |
| f4219b29-bf32-43cb-bca4-4add28e24727 | not-evaluated |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | not-evaluated |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | not-evaluated |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | not-evaluated |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | not-evaluated |
| f2797072-487a-442f-9b3c-f5103cee53ff | not-evaluated |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | not-evaluated |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | not-evaluated |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | not-evaluated |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | not-evaluated |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | not-evaluated |
| e1ca9648-6344-4aab-8d98-854c815cbdef | not-evaluated |
| 16e7fd26-595a-4545-9034-27b752136551 | not-evaluated |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | not-evaluated |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | not-evaluated |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | not-evaluated |
| 172d1aff-f35f-4397-853a-c14188d5299e | not-evaluated |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | not-evaluated |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | not-evaluated |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | not-evaluated |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | not-evaluated |

### moss-transcribe-diarize-0.9b / project-index-hotwords — missing

- native arms: n/a
- model revision: `10304d926740cf5a5cee05a268086e3265197910` · quant: `n/a` · promptVersion: `moss-transcribe-diarize-asr-zh-v1`
- reason: not-evaluated: no records for PREREG tier project-index-hotwords from this model harness

| sampleId | status |
| --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | not-evaluated |
| 724825fd-57e3-4388-bad3-23352fb2b353 | not-evaluated |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | not-evaluated |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | not-evaluated |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | not-evaluated |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | not-evaluated |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | not-evaluated |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | not-evaluated |
| c489be83-1fdb-4873-bddc-46436669a709 | not-evaluated |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | not-evaluated |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | not-evaluated |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | not-evaluated |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | not-evaluated |
| 072756ad-6339-4332-993c-d8c3493dff3d | not-evaluated |
| 05405094-41bc-445e-ad87-7025f67be8f0 | not-evaluated |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | not-evaluated |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | not-evaluated |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | not-evaluated |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | not-evaluated |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | not-evaluated |
| f39cdaa3-2047-484d-be6d-83ed64297520 | not-evaluated |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | not-evaluated |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | not-evaluated |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | not-evaluated |
| 1f7065c7-0428-418b-be8e-63e524641347 | not-evaluated |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | not-evaluated |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | not-evaluated |
| f4219b29-bf32-43cb-bca4-4add28e24727 | not-evaluated |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | not-evaluated |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | not-evaluated |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | not-evaluated |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | not-evaluated |
| f2797072-487a-442f-9b3c-f5103cee53ff | not-evaluated |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | not-evaluated |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | not-evaluated |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | not-evaluated |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | not-evaluated |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | not-evaluated |
| e1ca9648-6344-4aab-8d98-854c815cbdef | not-evaluated |
| 16e7fd26-595a-4545-9034-27b752136551 | not-evaluated |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | not-evaluated |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | not-evaluated |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | not-evaluated |
| 172d1aff-f35f-4397-853a-c14188d5299e | not-evaluated |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | not-evaluated |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | not-evaluated |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | not-evaluated |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | not-evaluated |

### qwen3-asr-0.6b / no-context — not-evaluated

- native arms: `no-context`
- model revision: `5eb144179a02acc5e5ba31e748d22b0cf3e303b0` · quant: `n/a` · promptVersion: `qwen3-asr-validation/v1`
- reason: not-evaluated: GPU/runtime unavailable (ModuleNotFoundError: No module named 'qwen_asr'); weights missing: model.safetensors not found under /data/home/yale/models/voice-validation/qwen3-asr-0.6b (weights are never downloaded by this harness)

| sampleId | status |
| --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | not-evaluated |
| 724825fd-57e3-4388-bad3-23352fb2b353 | not-evaluated |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | not-evaluated |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | not-evaluated |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | not-evaluated |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | not-evaluated |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | not-evaluated |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | not-evaluated |
| c489be83-1fdb-4873-bddc-46436669a709 | not-evaluated |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | not-evaluated |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | not-evaluated |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | not-evaluated |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | not-evaluated |
| 072756ad-6339-4332-993c-d8c3493dff3d | not-evaluated |
| 05405094-41bc-445e-ad87-7025f67be8f0 | not-evaluated |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | not-evaluated |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | not-evaluated |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | not-evaluated |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | not-evaluated |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | not-evaluated |
| f39cdaa3-2047-484d-be6d-83ed64297520 | not-evaluated |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | not-evaluated |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | not-evaluated |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | not-evaluated |
| 1f7065c7-0428-418b-be8e-63e524641347 | not-evaluated |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | not-evaluated |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | not-evaluated |
| f4219b29-bf32-43cb-bca4-4add28e24727 | not-evaluated |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | not-evaluated |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | not-evaluated |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | not-evaluated |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | not-evaluated |
| f2797072-487a-442f-9b3c-f5103cee53ff | not-evaluated |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | not-evaluated |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | not-evaluated |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | not-evaluated |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | not-evaluated |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | not-evaluated |
| e1ca9648-6344-4aab-8d98-854c815cbdef | not-evaluated |
| 16e7fd26-595a-4545-9034-27b752136551 | not-evaluated |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | not-evaluated |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | not-evaluated |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | not-evaluated |
| 172d1aff-f35f-4397-853a-c14188d5299e | not-evaluated |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | not-evaluated |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | not-evaluated |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | not-evaluated |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | not-evaluated |

### qwen3-asr-0.6b / oracle-hotwords — not-evaluated

- native arms: `oracle-hotwords`
- model revision: `5eb144179a02acc5e5ba31e748d22b0cf3e303b0` · quant: `n/a` · promptVersion: `qwen3-asr-validation/v1`
- reason: not-evaluated: GPU/runtime unavailable (ModuleNotFoundError: No module named 'qwen_asr'); weights missing: model.safetensors not found under /data/home/yale/models/voice-validation/qwen3-asr-0.6b (weights are never downloaded by this harness)

| sampleId | status |
| --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | not-evaluated |
| 724825fd-57e3-4388-bad3-23352fb2b353 | not-evaluated |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | not-evaluated |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | not-evaluated |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | not-evaluated |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | not-evaluated |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | not-evaluated |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | not-evaluated |
| c489be83-1fdb-4873-bddc-46436669a709 | not-evaluated |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | not-evaluated |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | not-evaluated |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | not-evaluated |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | not-evaluated |
| 072756ad-6339-4332-993c-d8c3493dff3d | not-evaluated |
| 05405094-41bc-445e-ad87-7025f67be8f0 | not-evaluated |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | not-evaluated |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | not-evaluated |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | not-evaluated |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | not-evaluated |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | not-evaluated |
| f39cdaa3-2047-484d-be6d-83ed64297520 | not-evaluated |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | not-evaluated |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | not-evaluated |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | not-evaluated |
| 1f7065c7-0428-418b-be8e-63e524641347 | not-evaluated |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | not-evaluated |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | not-evaluated |
| f4219b29-bf32-43cb-bca4-4add28e24727 | not-evaluated |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | not-evaluated |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | not-evaluated |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | not-evaluated |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | not-evaluated |
| f2797072-487a-442f-9b3c-f5103cee53ff | not-evaluated |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | not-evaluated |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | not-evaluated |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | not-evaluated |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | not-evaluated |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | not-evaluated |
| e1ca9648-6344-4aab-8d98-854c815cbdef | not-evaluated |
| 16e7fd26-595a-4545-9034-27b752136551 | not-evaluated |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | not-evaluated |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | not-evaluated |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | not-evaluated |
| 172d1aff-f35f-4397-853a-c14188d5299e | not-evaluated |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | not-evaluated |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | not-evaluated |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | not-evaluated |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | not-evaluated |

### qwen3-asr-0.6b / project-index-hotwords — missing

- native arms: n/a
- model revision: `5eb144179a02acc5e5ba31e748d22b0cf3e303b0` · quant: `n/a` · promptVersion: `qwen3-asr-validation/v1`
- reason: not-evaluated: no records for PREREG tier project-index-hotwords from this model harness

| sampleId | status |
| --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | not-evaluated |
| 724825fd-57e3-4388-bad3-23352fb2b353 | not-evaluated |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | not-evaluated |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | not-evaluated |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | not-evaluated |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | not-evaluated |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | not-evaluated |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | not-evaluated |
| c489be83-1fdb-4873-bddc-46436669a709 | not-evaluated |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | not-evaluated |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | not-evaluated |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | not-evaluated |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | not-evaluated |
| 072756ad-6339-4332-993c-d8c3493dff3d | not-evaluated |
| 05405094-41bc-445e-ad87-7025f67be8f0 | not-evaluated |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | not-evaluated |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | not-evaluated |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | not-evaluated |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | not-evaluated |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | not-evaluated |
| f39cdaa3-2047-484d-be6d-83ed64297520 | not-evaluated |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | not-evaluated |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | not-evaluated |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | not-evaluated |
| 1f7065c7-0428-418b-be8e-63e524641347 | not-evaluated |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | not-evaluated |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | not-evaluated |
| f4219b29-bf32-43cb-bca4-4add28e24727 | not-evaluated |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | not-evaluated |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | not-evaluated |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | not-evaluated |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | not-evaluated |
| f2797072-487a-442f-9b3c-f5103cee53ff | not-evaluated |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | not-evaluated |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | not-evaluated |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | not-evaluated |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | not-evaluated |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | not-evaluated |
| e1ca9648-6344-4aab-8d98-854c815cbdef | not-evaluated |
| 16e7fd26-595a-4545-9034-27b752136551 | not-evaluated |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | not-evaluated |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | not-evaluated |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | not-evaluated |
| 172d1aff-f35f-4397-853a-c14188d5299e | not-evaluated |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | not-evaluated |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | not-evaluated |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | not-evaluated |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | not-evaluated |

### qwen3-asr-1.7b / no-context — not-evaluated

- native arms: `no-context`
- model revision: `7278e1e70fe206f11671096ffdd38061171dd6e5` · quant: `n/a` · promptVersion: `qwen3-asr-validation/v1`
- reason: not-evaluated: GPU/runtime unavailable (ModuleNotFoundError: No module named 'qwen_asr'); weights missing: model-00001-of-00002.safetensors not found under /data/home/yale/models/voice-validation/qwen3-asr-1.7b (weights are never downloaded by this harness); weights missing: model-00002-of-00002.safetensors not found under /data/home/yale/models/voice-validation/qwen3-asr-1.7b (weights are never downloaded by this harness)

| sampleId | status |
| --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | not-evaluated |
| 724825fd-57e3-4388-bad3-23352fb2b353 | not-evaluated |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | not-evaluated |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | not-evaluated |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | not-evaluated |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | not-evaluated |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | not-evaluated |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | not-evaluated |
| c489be83-1fdb-4873-bddc-46436669a709 | not-evaluated |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | not-evaluated |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | not-evaluated |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | not-evaluated |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | not-evaluated |
| 072756ad-6339-4332-993c-d8c3493dff3d | not-evaluated |
| 05405094-41bc-445e-ad87-7025f67be8f0 | not-evaluated |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | not-evaluated |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | not-evaluated |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | not-evaluated |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | not-evaluated |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | not-evaluated |
| f39cdaa3-2047-484d-be6d-83ed64297520 | not-evaluated |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | not-evaluated |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | not-evaluated |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | not-evaluated |
| 1f7065c7-0428-418b-be8e-63e524641347 | not-evaluated |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | not-evaluated |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | not-evaluated |
| f4219b29-bf32-43cb-bca4-4add28e24727 | not-evaluated |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | not-evaluated |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | not-evaluated |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | not-evaluated |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | not-evaluated |
| f2797072-487a-442f-9b3c-f5103cee53ff | not-evaluated |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | not-evaluated |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | not-evaluated |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | not-evaluated |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | not-evaluated |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | not-evaluated |
| e1ca9648-6344-4aab-8d98-854c815cbdef | not-evaluated |
| 16e7fd26-595a-4545-9034-27b752136551 | not-evaluated |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | not-evaluated |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | not-evaluated |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | not-evaluated |
| 172d1aff-f35f-4397-853a-c14188d5299e | not-evaluated |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | not-evaluated |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | not-evaluated |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | not-evaluated |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | not-evaluated |

### qwen3-asr-1.7b / oracle-hotwords — not-evaluated

- native arms: `oracle-hotwords`
- model revision: `7278e1e70fe206f11671096ffdd38061171dd6e5` · quant: `n/a` · promptVersion: `qwen3-asr-validation/v1`
- reason: not-evaluated: GPU/runtime unavailable (ModuleNotFoundError: No module named 'qwen_asr'); weights missing: model-00001-of-00002.safetensors not found under /data/home/yale/models/voice-validation/qwen3-asr-1.7b (weights are never downloaded by this harness); weights missing: model-00002-of-00002.safetensors not found under /data/home/yale/models/voice-validation/qwen3-asr-1.7b (weights are never downloaded by this harness)

| sampleId | status |
| --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | not-evaluated |
| 724825fd-57e3-4388-bad3-23352fb2b353 | not-evaluated |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | not-evaluated |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | not-evaluated |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | not-evaluated |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | not-evaluated |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | not-evaluated |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | not-evaluated |
| c489be83-1fdb-4873-bddc-46436669a709 | not-evaluated |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | not-evaluated |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | not-evaluated |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | not-evaluated |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | not-evaluated |
| 072756ad-6339-4332-993c-d8c3493dff3d | not-evaluated |
| 05405094-41bc-445e-ad87-7025f67be8f0 | not-evaluated |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | not-evaluated |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | not-evaluated |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | not-evaluated |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | not-evaluated |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | not-evaluated |
| f39cdaa3-2047-484d-be6d-83ed64297520 | not-evaluated |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | not-evaluated |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | not-evaluated |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | not-evaluated |
| 1f7065c7-0428-418b-be8e-63e524641347 | not-evaluated |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | not-evaluated |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | not-evaluated |
| f4219b29-bf32-43cb-bca4-4add28e24727 | not-evaluated |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | not-evaluated |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | not-evaluated |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | not-evaluated |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | not-evaluated |
| f2797072-487a-442f-9b3c-f5103cee53ff | not-evaluated |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | not-evaluated |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | not-evaluated |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | not-evaluated |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | not-evaluated |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | not-evaluated |
| e1ca9648-6344-4aab-8d98-854c815cbdef | not-evaluated |
| 16e7fd26-595a-4545-9034-27b752136551 | not-evaluated |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | not-evaluated |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | not-evaluated |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | not-evaluated |
| 172d1aff-f35f-4397-853a-c14188d5299e | not-evaluated |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | not-evaluated |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | not-evaluated |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | not-evaluated |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | not-evaluated |

### qwen3-asr-1.7b / project-index-hotwords — missing

- native arms: n/a
- model revision: `7278e1e70fe206f11671096ffdd38061171dd6e5` · quant: `n/a` · promptVersion: `qwen3-asr-validation/v1`
- reason: not-evaluated: no records for PREREG tier project-index-hotwords from this model harness

| sampleId | status |
| --- | --- |
| 1030736d-8d30-41e1-b4b4-c55111485876 | not-evaluated |
| 724825fd-57e3-4388-bad3-23352fb2b353 | not-evaluated |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | not-evaluated |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | not-evaluated |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | not-evaluated |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | not-evaluated |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | not-evaluated |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | not-evaluated |
| c489be83-1fdb-4873-bddc-46436669a709 | not-evaluated |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | not-evaluated |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | not-evaluated |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | not-evaluated |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | not-evaluated |
| 072756ad-6339-4332-993c-d8c3493dff3d | not-evaluated |
| 05405094-41bc-445e-ad87-7025f67be8f0 | not-evaluated |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | not-evaluated |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | not-evaluated |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | not-evaluated |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | not-evaluated |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | not-evaluated |
| f39cdaa3-2047-484d-be6d-83ed64297520 | not-evaluated |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | not-evaluated |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | not-evaluated |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | not-evaluated |
| 1f7065c7-0428-418b-be8e-63e524641347 | not-evaluated |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | not-evaluated |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | not-evaluated |
| f4219b29-bf32-43cb-bca4-4add28e24727 | not-evaluated |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | not-evaluated |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | not-evaluated |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | not-evaluated |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | not-evaluated |
| f2797072-487a-442f-9b3c-f5103cee53ff | not-evaluated |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | not-evaluated |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | not-evaluated |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | not-evaluated |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | not-evaluated |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | not-evaluated |
| e1ca9648-6344-4aab-8d98-854c815cbdef | not-evaluated |
| 16e7fd26-595a-4545-9034-27b752136551 | not-evaluated |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | not-evaluated |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | not-evaluated |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | not-evaluated |
| 172d1aff-f35f-4397-853a-c14188d5299e | not-evaluated |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | not-evaluated |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | not-evaluated |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | not-evaluated |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | not-evaluated |

## 3. 聚合（聚合在后；N=48）

| model | tier | status | n (eval/NE) | CER pooled | CER mean | WER pooled | id fidelity | frozen id | harmful | echo rate | p50 ms | p90 ms | peak RSS MB | semantic | gate |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lfm3-audio-2b-gguf | no-context | evaluated | 48/0 | 0.8606 | 2.0584 | 0.5604 | 57.1% (12/21) | 40.0% (8/20) | 5 | 0.0% | 1260 | 2626 | 3747 | not-evaluated | no-go |
| lfm3-audio-2b-gguf | oracle-hotwords | evaluated | 48/0 | 0.7401 | 1.0826 | 0.4360 | 42.9% (9/21) | 25.0% (5/20) | 29 | 39.6% | 2046 | 21373 | 3747 | not-evaluated | no-go |
| lfm3-audio-2b-gguf | project-index-hotwords | missing | 0/48 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | not-evaluated | not-evaluated |
| lfm3-omni-2b-gguf | no-context | evaluated | 48/0 | 0.2707 | 0.3162 | 0.2443 | 42.9% (9/21) | 35.0% (7/20) | 8 | 0.0% | 1245 | 2293 | 3285 | not-evaluated | no-go |
| lfm3-omni-2b-gguf | oracle-hotwords | evaluated | 48/0 | 0.5274 | 0.8159 | 0.3154 | 47.6% (10/21) | 40.0% (8/20) | 18 | 18.8% | 1430 | 2640 | 3285 | not-evaluated | no-go |
| lfm3-omni-2b-gguf | project-index-hotwords | missing | 0/48 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | not-evaluated | not-evaluated |
| moss-transcribe-diarize-0.9b | no-context | not-evaluated | 0/48 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | not-evaluated | not-evaluated |
| moss-transcribe-diarize-0.9b | oracle-hotwords | not-evaluated | 0/48 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | not-evaluated | not-evaluated |
| moss-transcribe-diarize-0.9b | project-index-hotwords | missing | 0/48 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | not-evaluated | not-evaluated |
| qwen3-asr-0.6b | no-context | not-evaluated | 0/48 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | not-evaluated | not-evaluated |
| qwen3-asr-0.6b | oracle-hotwords | not-evaluated | 0/48 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | not-evaluated | not-evaluated |
| qwen3-asr-0.6b | project-index-hotwords | missing | 0/48 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | not-evaluated | not-evaluated |
| qwen3-asr-1.7b | no-context | not-evaluated | 0/48 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | not-evaluated | not-evaluated |
| qwen3-asr-1.7b | oracle-hotwords | not-evaluated | 0/48 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | not-evaluated | not-evaluated |
| qwen3-asr-1.7b | project-index-hotwords | missing | 0/48 | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | not-evaluated | not-evaluated |

Wilson 95% 置信区间（比例类读数按样本/标识符计数；不拿单点百分比外推）：

| model / tier | id survival | 95% CI | frozen id | 95% CI | echo | 95% CI |
| --- | --- | --- | --- | --- | --- | --- |
| lfm3-audio-2b-gguf / no-context | 57.1% (12/21) | 36.5%–75.5% | 40.0% (8/20) | 21.9%–61.3% | 0.0% | 0.0%–7.4% |
| lfm3-audio-2b-gguf / oracle-hotwords | 42.9% (9/21) | 24.5%–63.5% | 25.0% (5/20) | 11.2%–46.9% | 39.6% | 27.0%–53.7% |
| lfm3-audio-2b-gguf / project-index-hotwords | n/a | n/a | n/a | n/a | n/a | n/a |
| lfm3-omni-2b-gguf / no-context | 42.9% (9/21) | 24.5%–63.5% | 35.0% (7/20) | 18.1%–56.7% | 0.0% | 0.0%–7.4% |
| lfm3-omni-2b-gguf / oracle-hotwords | 47.6% (10/21) | 28.3%–67.6% | 40.0% (8/20) | 21.9%–61.3% | 18.8% | 10.2%–31.9% |
| lfm3-omni-2b-gguf / project-index-hotwords | n/a | n/a | n/a | n/a | n/a | n/a |
| moss-transcribe-diarize-0.9b / no-context | n/a | n/a | n/a | n/a | n/a | n/a |
| moss-transcribe-diarize-0.9b / oracle-hotwords | n/a | n/a | n/a | n/a | n/a | n/a |
| moss-transcribe-diarize-0.9b / project-index-hotwords | n/a | n/a | n/a | n/a | n/a | n/a |
| qwen3-asr-0.6b / no-context | n/a | n/a | n/a | n/a | n/a | n/a |
| qwen3-asr-0.6b / oracle-hotwords | n/a | n/a | n/a | n/a | n/a | n/a |
| qwen3-asr-0.6b / project-index-hotwords | n/a | n/a | n/a | n/a | n/a | n/a |
| qwen3-asr-1.7b / no-context | n/a | n/a | n/a | n/a | n/a | n/a |
| qwen3-asr-1.7b / oracle-hotwords | n/a | n/a | n/a | n/a | n/a | n/a |
| qwen3-asr-1.7b / project-index-hotwords | n/a | n/a | n/a | n/a | n/a | n/a |

harmful 是机械代理：凭空插入的标识符 + 漏掉的数字 + 丢掉的否定 + 把静音/噪声说成内容 + 过量插入（退化重复）。它不是固定 judge 的判词。

CER mean 是逐样本 CER 的算术平均，短参考上的长插入会让单样本 CER 远大于 1，因此 mean 可能大于 pooled；pooled（按参考字符数加权）是主读数，mean 只作分布参考。

**CPU 延迟非生产代表**：p50/p90 与 peak RSS 来自本地 CPU 运行，CPU 延迟不代表生产，也不作为 go 门槛。

## 4. 配对比较

### 4.1 与当前 relay 已记录输出的配对比较

relay 基线 = relay-recorded-output（references.entries[].verbatim (baseline-asr-of-record, qwen3.8-omni-flash)）。基线是参考文本本身，所以它的 CER/WER 按构造为 0、标识符保真为 1、有害错误为 0；Δ = 候选 − relay，正值表示比 relay 差。

| model / tier | CER Δ | WER Δ | id Δ | harmful Δ |
| --- | --- | --- | --- | --- |
| lfm3-audio-2b-gguf / no-context | +0.8606 | +0.5604 | -0.4286 | +5.0000 |
| lfm3-audio-2b-gguf / oracle-hotwords | +0.7401 | +0.4360 | -0.5714 | +29.0000 |
| lfm3-audio-2b-gguf / project-index-hotwords | n/a | n/a | n/a | n/a |
| lfm3-omni-2b-gguf / no-context | +0.2707 | +0.2443 | -0.5714 | +8.0000 |
| lfm3-omni-2b-gguf / oracle-hotwords | +0.5274 | +0.3154 | -0.5238 | +18.0000 |
| lfm3-omni-2b-gguf / project-index-hotwords | n/a | n/a | n/a | n/a |
| moss-transcribe-diarize-0.9b / no-context | n/a | n/a | n/a | n/a |
| moss-transcribe-diarize-0.9b / oracle-hotwords | n/a | n/a | n/a | n/a |
| moss-transcribe-diarize-0.9b / project-index-hotwords | n/a | n/a | n/a | n/a |
| qwen3-asr-0.6b / no-context | n/a | n/a | n/a | n/a |
| qwen3-asr-0.6b / oracle-hotwords | n/a | n/a | n/a | n/a |
| qwen3-asr-0.6b / project-index-hotwords | n/a | n/a | n/a | n/a |
| qwen3-asr-1.7b / no-context | n/a | n/a | n/a | n/a |
| qwen3-asr-1.7b / oracle-hotwords | n/a | n/a | n/a | n/a |
| qwen3-asr-1.7b / project-index-hotwords | n/a | n/a | n/a | n/a |

### 4.2 hotwords 臂 vs 同模型 no-context 臂

| model | hotwords tier | paired | ΔCER pooled (hot − no-context) | ΔCER mean | Δid | Δharmful | echo rate | verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| lfm3-audio-2b-gguf | oracle-hotwords | 48 | -0.1205 | -0.9758 | -0.1428 | +24 | 39.6% | no-gain |
| lfm3-omni-2b-gguf | oracle-hotwords | 48 | +0.2567 | +0.4998 | +0.0476 | +10 | 18.8% | no-gain |

oracle-hotwords 是诊断上界（词表来自参考，生产拿不到）；project-index-hotwords 是冻结时重建的可部署近似。只有“提高标识符保真且不增加有害错误”才算上下文增益。

## 5. 预注册门槛读数（逐臂读数，不是本报告的 go/no-go 裁决）

阈值（与 PREREG §4 一致）：CER/WER 绝对余量 0.02；标识符余量 -0.05；no-context 回声/凭空插入 ≤ 2.0%；语义余量 -0.05；每臂应有 48 条记录。

| model / tier | R1 | R2 | R3 | R4 | R5 | R6 | overall |
| --- | --- | --- | --- | --- | --- | --- | --- |
| lfm3-audio-2b-gguf / no-context | fail | fail | fail | pass | not-evaluated | pass | no-go |
| lfm3-audio-2b-gguf / oracle-hotwords | fail | fail | fail | fail | not-evaluated | pass | no-go |
| lfm3-audio-2b-gguf / project-index-hotwords | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated |
| lfm3-omni-2b-gguf / no-context | fail | fail | fail | pass | not-evaluated | pass | no-go |
| lfm3-omni-2b-gguf / oracle-hotwords | fail | fail | fail | fail | not-evaluated | pass | no-go |
| lfm3-omni-2b-gguf / project-index-hotwords | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated |
| moss-transcribe-diarize-0.9b / no-context | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated |
| moss-transcribe-diarize-0.9b / oracle-hotwords | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated |
| moss-transcribe-diarize-0.9b / project-index-hotwords | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated |
| qwen3-asr-0.6b / no-context | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated |
| qwen3-asr-0.6b / oracle-hotwords | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated |
| qwen3-asr-0.6b / project-index-hotwords | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated |
| qwen3-asr-1.7b / no-context | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated |
| qwen3-asr-1.7b / oracle-hotwords | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated |
| qwen3-asr-1.7b / project-index-hotwords | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated | not-evaluated |

R1 配对非劣 · R2 标识符保真/插入 · R3 有害错误 · R4 上下文回声或增益 · R5 语义 · R6 可复跑。
not-evaluated 不等于 pass，也不进入“满足”计数；因此一个含 not-evaluated 门槛的臂不可能读成 go。最终 go/no-go 由下游 `gap-voice-validation-go-no-go` 依 PREREG 裁决。

## 6. 复跑

```bash
node experiments/voice-model-validation/score.mjs \
  --manifest experiments/voice-model-validation/manifest/voice-corpus.json \
  --inputs /data/home/yale/voice-validation-data/out \
  --references /data/home/yale/voice-validation-data/references.json \
  --out /data/home/yale/voice-validation-data/out/scores.json

node experiments/voice-model-validation/report.mjs \
  --scores /data/home/yale/voice-validation-data/out/scores.json \
  --prereg experiments/voice-model-validation/PREREG.md \
  --out experiments/voice-model-validation/REPORT.md
```
