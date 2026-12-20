# Voxt portable mechanism validation — REPORT

**Native Voxt is not runnable on Linux CPU.** This report evaluates a portable Voxt-style analogue: Qwen3-ASR/MOSS recognition + local Qwen3-4B revision. It is not MLX, not the Voxt app, and not DFlash/streaming.

Corpus `voice-corpus-0c2e455b90e9b149`, N=48, 36 configurations. Generated from `/data/home/yale/voice-validation-data/out/scores.json`.

## 1. What this can and cannot decide

- The reference layer is the recorded relay ASR output (`verbatim`), not an independent human verbatim gold. CER/WER/identifier readings are paired against relay-as-reference.

- `oracle-hotwords` is selected from references and is **not deployable**. `project-index-hotwords` uses git/tasks/goals/branches and is the deployable approximation.

- The revision model is Qwen3-4B-Instruct-2507 Q4_K_M on llama.cpp CPU. It is not Voxt’s local LLM stack and no semantic judge is independent.

- There are no true streaming timestamps. “post-stop” below is **batch latency after the full audio is available**; this report does not claim post-stop optimisation.

- CPU latency is not production-representative; it is reported separately and is not a go threshold.

## 2. Aggregate readings

| configuration | status | CER pooled | WER pooled | identifier | harmful | echo | intent F1 | content recall | halluc. | p50/p90 ms | RTF p50/p90 | gate |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| qwen3-asr-1.7b/no-context/raw | ✅ evaluated | 0.1266 | 0.1104 | 45.0% (9/20) | 1 | 0.0% | 0.2692 | 0.8999 | 0.0% | 11877/28821 | 0.66/1.16 | baseline |
| qwen3-asr-1.7b/no-context/no-dict | ✅ evaluated | 0.1429 | 0.1255 | 55.0% (11/20) | 3 | 0.0% | 0.2659 | 0.8817 | 0.8% | 12595/30758 | 0.70/1.23 | no-go |
| qwen3-asr-1.7b/no-context/project-index | ✅ evaluated | 0.1333 | 0.1153 | 50.0% (10/20) | 2 | 0.0% | 0.2679 | 0.8868 | 0.2% | 12836/30940 | 0.71/1.24 | no-go |
| qwen3-asr-1.7b/no-context/oracle | ✅ evaluated | 0.1345 | 0.1169 | 50.0% (10/20) | 2 | 0.1% | 0.2681 | 0.8868 | 0.2% | 12610/30729 | 0.70/1.24 | no-go |
| qwen3-asr-1.7b/project-index-hotwords/raw | ✅ evaluated | 0.1289 | 0.1078 | 55.0% (11/20) | 1 | 0.0% | 0.2685 | 0.9095 | 0.0% | 10807/26909 | 0.61/1.34 | baseline |
| qwen3-asr-1.7b/project-index-hotwords/no-dict | ✅ evaluated | 0.1426 | 0.1241 | 65.0% (13/20) | 2 | 0.0% | 0.2658 | 0.8912 | 0.7% | 11826/29358 | 0.67/1.45 | no-go |
| qwen3-asr-1.7b/project-index-hotwords/project-index | ✅ evaluated | 0.1353 | 0.1143 | 60.0% (12/20) | 2 | 0.1% | 0.2669 | 0.8969 | 0.1% | 11913/29981 | 0.68/1.46 | no-go |
| qwen3-asr-1.7b/project-index-hotwords/oracle | ✅ evaluated | 0.1382 | 0.1176 | 60.0% (12/20) | 2 | 0.2% | 0.2652 | 0.8935 | 0.2% | 12104/29929 | 0.69/1.46 | no-go |
| qwen3-asr-1.7b/oracle-hotwords/raw | ✅ evaluated | 0.1219 | 0.1065 | 60.0% (12/20) | 1 | 0.0% | 0.2697 | 0.9087 | 0.0% | 17882/65496 | 0.85/4.02 | baseline |
| qwen3-asr-1.7b/oracle-hotwords/no-dict | ✅ evaluated | 0.1371 | 0.1199 | 65.0% (13/20) | 2 | 0.0% | 0.2670 | 0.8915 | 0.9% | 21141/71118 | 0.98/4.12 | no-go |
| qwen3-asr-1.7b/oracle-hotwords/project-index | ✅ evaluated | 0.1269 | 0.1107 | 65.0% (13/20) | 2 | 0.1% | 0.2685 | 0.8973 | 0.2% | 19344/67830 | 0.91/4.08 | no-go |
| qwen3-asr-1.7b/oracle-hotwords/oracle | ✅ evaluated | 0.1301 | 0.1143 | 65.0% (13/20) | 1 | 0.2% | 0.2687 | 0.8956 | 0.2% | 19285/67516 | 0.91/4.08 | no-go |
| qwen3-asr-0.6b/no-context/raw | ✅ evaluated | 0.1595 | 0.1297 | 35.0% (7/20) | 1 | 0.0% | 0.2652 | 0.9086 | 0.0% | 7037/22949 | 0.36/2.54 | baseline |
| qwen3-asr-0.6b/no-context/no-dict | ✅ evaluated | 0.1816 | 0.1507 | 35.0% (7/20) | 1 | 0.0% | 0.2627 | 0.8875 | 0.6% | 7469/25843 | 0.42/2.62 | no-go |
| qwen3-asr-0.6b/no-context/project-index | ✅ evaluated | 0.1671 | 0.1359 | 35.0% (7/20) | 1 | 0.0% | 0.2630 | 0.8955 | 0.4% | 7452/25963 | 0.42/2.63 | no-go |
| qwen3-asr-0.6b/no-context/oracle | ✅ evaluated | 0.1609 | 0.1291 | 35.0% (7/20) | 1 | 0.1% | 0.2641 | 0.8989 | 0.4% | 7443/25764 | 0.42/2.62 | no-go |
| qwen3-asr-0.6b/project-index-hotwords/raw | ✅ evaluated | 0.1548 | 0.1264 | 35.0% (7/20) | 1 | 0.0% | 0.2673 | 0.9133 | 0.0% | 4576/11896 | 0.27/0.55 | baseline |
| qwen3-asr-0.6b/project-index-hotwords/no-dict | ✅ evaluated | 0.1761 | 0.1461 | 45.0% (9/20) | 1 | 0.0% | 0.2639 | 0.8942 | 0.7% | 5495/14155 | 0.32/0.62 | no-go |
| qwen3-asr-0.6b/project-index-hotwords/project-index | ✅ evaluated | 0.1641 | 0.1323 | 35.0% (7/20) | 1 | 0.1% | 0.2657 | 0.8987 | 0.4% | 5485/14243 | 0.33/0.63 | no-go |
| qwen3-asr-0.6b/project-index-hotwords/oracle | ✅ evaluated | 0.1621 | 0.1291 | 35.0% (7/20) | 1 | 0.4% | 0.2662 | 0.8992 | 0.3% | 5497/14273 | 0.33/0.63 | no-go |
| qwen3-asr-0.6b/oracle-hotwords/raw | ✅ evaluated | 0.1548 | 0.1235 | 35.0% (7/20) | 1 | 0.0% | 0.2659 | 0.9150 | 0.0% | 4734/13767 | 0.28/0.72 | baseline |
| qwen3-asr-0.6b/oracle-hotwords/no-dict | ✅ evaluated | 0.1743 | 0.1444 | 45.0% (9/20) | 1 | 0.0% | 0.2637 | 0.8942 | 0.7% | 5609/16100 | 0.35/0.85 | no-go |
| qwen3-asr-0.6b/oracle-hotwords/project-index | ✅ evaluated | 0.1639 | 0.1320 | 35.0% (7/20) | 1 | 0.2% | 0.2649 | 0.9004 | 0.3% | 5639/16288 | 0.33/0.90 | no-go |
| qwen3-asr-0.6b/oracle-hotwords/oracle | ✅ evaluated | 0.1598 | 0.1268 | 35.0% (7/20) | 1 | 0.4% | 0.2645 | 0.9013 | 0.3% | 5657/16035 | 0.34/0.80 | no-go |
| moss-transcribe-diarize-0.9b/no-context/raw | ✅ evaluated | 0.1487 | 0.1140 | 40.0% (8/20) | 3 | 0.0% | 0.2655 | 0.8992 | 0.0% | 10553/28761 | 0.63/1.55 | baseline |
| moss-transcribe-diarize-0.9b/no-context/no-dict | ✅ evaluated | 0.1545 | 0.1189 | 40.0% (8/20) | 2 | 0.0% | 0.2656 | 0.8847 | 0.5% | 11242/31327 | 0.70/1.63 | no-go |
| moss-transcribe-diarize-0.9b/no-context/project-index | ✅ evaluated | 0.1470 | 0.1091 | 40.0% (8/20) | 2 | 0.1% | 0.2668 | 0.8924 | 0.3% | 11861/31767 | 0.70/1.64 | no-go |
| moss-transcribe-diarize-0.9b/no-context/oracle | ✅ evaluated | 0.1426 | 0.1051 | 40.0% (8/20) | 1 | 0.1% | 0.2670 | 0.8934 | 0.4% | 11374/31665 | 0.74/1.65 | no-go |
| moss-transcribe-diarize-0.9b/project-index-hotwords/raw | ✅ evaluated | 0.1281 | 0.1051 | 45.0% (9/20) | 1 | 0.0% | 0.2665 | 0.9253 | 0.0% | 9929/24168 | 0.53/1.57 | baseline |
| moss-transcribe-diarize-0.9b/project-index-hotwords/no-dict | ✅ evaluated | 0.1362 | 0.1101 | 55.0% (11/20) | 2 | 0.0% | 0.2664 | 0.9112 | 0.9% | 11128/29244 | 0.62/1.73 | no-go |
| moss-transcribe-diarize-0.9b/project-index-hotwords/project-index | ✅ evaluated | 0.1263 | 0.1019 | 55.0% (11/20) | 1 | 0.2% | 0.2668 | 0.9190 | 0.2% | 11100/26672 | 0.61/1.72 | no-go |
| moss-transcribe-diarize-0.9b/project-index-hotwords/oracle | ✅ evaluated | 0.1243 | 0.0996 | 55.0% (11/20) | 1 | 0.5% | 0.2669 | 0.9208 | 0.1% | 11459/27548 | 0.59/1.74 | no-go |
| moss-transcribe-diarize-0.9b/oracle-hotwords/raw | ✅ evaluated | 0.1333 | 0.1084 | 45.0% (9/20) | 1 | 0.0% | 0.2658 | 0.9198 | 0.0% | 10474/31684 | 0.59/2.07 | baseline |
| moss-transcribe-diarize-0.9b/oracle-hotwords/no-dict | ✅ evaluated | 0.1406 | 0.1150 | 50.0% (10/20) | 1 | 0.0% | 0.2637 | 0.9076 | 0.4% | 11480/33163 | 0.63/2.12 | no-go |
| moss-transcribe-diarize-0.9b/oracle-hotwords/project-index | ✅ evaluated | 0.1330 | 0.1071 | 45.0% (9/20) | 1 | 0.3% | 0.2641 | 0.9117 | 0.2% | 11584/33170 | 0.66/2.13 | no-go |
| moss-transcribe-diarize-0.9b/oracle-hotwords/oracle | ✅ evaluated | 0.1298 | 0.1038 | 45.0% (9/20) | 1 | 0.8% | 0.2651 | 0.9141 | 0.1% | 11902/33840 | 0.66/2.15 | no-go |

## 3. Go/no-go by configuration

| configuration | deployable | gate | failed checks |
| --- | --- | --- | --- |
| qwen3-asr-1.7b/no-context/raw | yes | baseline | — |
| qwen3-asr-1.7b/no-context/no-dict | yes | no-go | G3-harmful, G6-intent-f1 |
| qwen3-asr-1.7b/no-context/project-index | yes | no-go | G3-harmful, G6-intent-f1 |
| qwen3-asr-1.7b/no-context/oracle | no (oracle diagnostic) | no-go | G3-harmful, G6-intent-f1 |
| qwen3-asr-1.7b/project-index-hotwords/raw | yes | baseline | — |
| qwen3-asr-1.7b/project-index-hotwords/no-dict | yes | no-go | G3-harmful, G6-intent-f1 |
| qwen3-asr-1.7b/project-index-hotwords/project-index | yes | no-go | G3-harmful, G6-intent-f1, G7-context-gain |
| qwen3-asr-1.7b/project-index-hotwords/oracle | no (oracle diagnostic) | no-go | G3-harmful, G6-intent-f1 |
| qwen3-asr-1.7b/oracle-hotwords/raw | yes | baseline | — |
| qwen3-asr-1.7b/oracle-hotwords/no-dict | no (oracle diagnostic) | no-go | G3-harmful, G6-intent-f1 |
| qwen3-asr-1.7b/oracle-hotwords/project-index | no (oracle diagnostic) | no-go | G3-harmful, G6-intent-f1 |
| qwen3-asr-1.7b/oracle-hotwords/oracle | no (oracle diagnostic) | no-go | G6-intent-f1 |
| qwen3-asr-0.6b/no-context/raw | yes | baseline | — |
| qwen3-asr-0.6b/no-context/no-dict | yes | no-go | G1-cer-non-inferiority, G6-intent-f1 |
| qwen3-asr-0.6b/no-context/project-index | yes | no-go | G6-intent-f1 |
| qwen3-asr-0.6b/no-context/oracle | no (oracle diagnostic) | no-go | G6-intent-f1 |
| qwen3-asr-0.6b/project-index-hotwords/raw | yes | baseline | — |
| qwen3-asr-0.6b/project-index-hotwords/no-dict | yes | no-go | G1-cer-non-inferiority, G6-intent-f1 |
| qwen3-asr-0.6b/project-index-hotwords/project-index | yes | no-go | G6-intent-f1, G7-context-gain |
| qwen3-asr-0.6b/project-index-hotwords/oracle | no (oracle diagnostic) | no-go | G6-intent-f1 |
| qwen3-asr-0.6b/oracle-hotwords/raw | yes | baseline | — |
| qwen3-asr-0.6b/oracle-hotwords/no-dict | no (oracle diagnostic) | no-go | G6-intent-f1 |
| qwen3-asr-0.6b/oracle-hotwords/project-index | no (oracle diagnostic) | no-go | G6-intent-f1 |
| qwen3-asr-0.6b/oracle-hotwords/oracle | no (oracle diagnostic) | no-go | G6-intent-f1 |
| moss-transcribe-diarize-0.9b/no-context/raw | yes | baseline | — |
| moss-transcribe-diarize-0.9b/no-context/no-dict | yes | no-go | G6-intent-f1 |
| moss-transcribe-diarize-0.9b/no-context/project-index | yes | no-go | G6-intent-f1 |
| moss-transcribe-diarize-0.9b/no-context/oracle | no (oracle diagnostic) | no-go | G6-intent-f1 |
| moss-transcribe-diarize-0.9b/project-index-hotwords/raw | yes | baseline | — |
| moss-transcribe-diarize-0.9b/project-index-hotwords/no-dict | yes | no-go | G3-harmful, G6-intent-f1 |
| moss-transcribe-diarize-0.9b/project-index-hotwords/project-index | yes | no-go | G6-intent-f1, G7-context-gain |
| moss-transcribe-diarize-0.9b/project-index-hotwords/oracle | no (oracle diagnostic) | no-go | G6-intent-f1 |
| moss-transcribe-diarize-0.9b/oracle-hotwords/raw | yes | baseline | — |
| moss-transcribe-diarize-0.9b/oracle-hotwords/no-dict | no (oracle diagnostic) | no-go | G6-intent-f1 |
| moss-transcribe-diarize-0.9b/oracle-hotwords/project-index | no (oracle diagnostic) | no-go | G6-intent-f1 |
| moss-transcribe-diarize-0.9b/oracle-hotwords/oracle | no (oracle diagnostic) | no-go | G6-intent-f1 |

## 4. Per-sample readings

### qwen3-asr-1.7b/no-context/raw

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3399 | 0.3310 | 1/1 | 0 | 0.6940 | 0.7310 | 0.0% | 30232 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1833 | 0.1696 | 0/0 | 0 | 0.2182 | 0.9107 | 0.0% | 22998 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.2018 | 0.1515 | 0/0 | 0 | 0.4483 | 0.9192 | 0.0% | 21445 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0517 | 0.0517 | 0/0 | 0 | 0.6832 | 0.9828 | 0.0% | 23757 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2868 | 0.2288 | 1/2 | 0 | 0.0000 | 0.8220 | 0.0% | 26524 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0976 | 0.1842 | 0/2 | 0 | 0.0263 | 0.9474 | 0.0% | 10820 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2462 | 0.9500 | 0.0% | 4692 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 4517 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 3961 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.1667 | 0.0833 | 1/2 | 0 | 0.0000 | 0.9167 | 0.0% | 3608 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0684 | 0.0594 | 1/2 | 0 | 0.0367 | 0.9802 | 0.0% | 21770 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5385 | 0.5200 | 0/0 | 0 | 0.4615 | 0.6000 | 0.0% | 5877 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 4539 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 6330 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.1569 | 0.0526 | 1/2 | 0 | 0.0822 | 0.9474 | 0.0% | 7921 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1479 | 0.1489 | 0/0 | 0 | 0.1340 | 0.9078 | 0.0% | 24004 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 2449 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 4003 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.7500 | 0.7500 | 0/0 | 0 | 0.0000 | 0.2500 | 0.0% | 2105 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 2510 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.1905 | 0/1 | 0 | 0.2787 | 0.9048 | 0.0% | 6349 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0517 | 0.0638 | 1/1 | 0 | 0.1111 | 0.9574 | 0.0% | 11588 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0563 | 0.0492 | 0/0 | 0 | 0.9180 | 0.9508 | 0.0% | 13146 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2856 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0511 | 0.0523 | 0/0 | 0 | 0.5596 | 0.9477 | 0.0% | 31117 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0769 | 0.0769 | 0/0 | 0 | 0.4070 | 0.9487 | 0.0% | 16671 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1389 | 0.0988 | 0/0 | 0 | 0.6316 | 0.9244 | 0.0% | 34567 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3010 | 0.8816 | 0.0% | 13555 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9412 | 0.0% | 27225 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2129 | 0.1481 | 0/0 | 0 | 0.0000 | 0.8889 | 0.0% | 28821 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1042 | 0.1042 | 0/0 | 0 | 0.0385 | 0.9167 | 0.0% | 11877 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1270 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 9986 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2128 | 0.1000 | 0/0 | 0 | 0.0847 | 0.9250 | 0.0% | 9417 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0667 | 0.0417 | 0/0 | 0 | 0.4821 | 0.9583 | 0.0% | 21731 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0455 | 0.0211 | 0/0 | 0 | 0.6033 | 0.9789 | 0.0% | 19631 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 12089 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0182 | 0.0192 | 0/0 | 0 | 0.0542 | 0.9808 | 0.0% | 9451 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 11092 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1385 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 13110 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1193 | 0.1111 | 0/0 | 0 | 0.2646 | 0.9000 | 0.0% | 17464 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0233 | 0.0233 | 0/0 | 0 | 0.3226 | 1.0000 | 0.0% | 15971 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1515 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 5342 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.0841 | 0.0921 | 0/0 | 0 | 0.9333 | 0.9211 | 0.0% | 31023 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 14673 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 8308 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1176 | 0.1613 | 0/2 | 0 | 0.1053 | 0.8710 | 0.0% | 28629 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.0882 | 0.0676 | 2/2 | 0 | 0.8873 | 0.9459 | 0.0% | 25056 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.5000 | 0.8947 | 0.0% | 5126 |

### qwen3-asr-1.7b/no-context/no-dict

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3333 | 0.3241 | 1/1 | 0 | 0.6881 | 0.7172 | 0.0% | 32066 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1250 | 0.1339 | 0/0 | 1 | 0.2157 | 0.8750 | 0.0% | 24362 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1743 | 0.1111 | 0/0 | 0 | 0.4461 | 0.9192 | 0.0% | 22713 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1724 | 0.1724 | 0/0 | 0 | 0.6139 | 0.8276 | 0.0% | 25150 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2721 | 0.2288 | 1/2 | 0 | 0.0000 | 0.7881 | 1.8% | 28003 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 11436 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2462 | 0.9500 | 0.0% | 4957 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 4779 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0526 | 0.0526 | 0/0 | 0 | 0.0937 | 1.0000 | 5.0% | 4199 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.1667 | 0.0833 | 1/2 | 0 | 0.0000 | 0.9167 | 0.0% | 3817 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0855 | 0.0792 | 1/2 | 0 | 0.0400 | 0.9208 | 0.0% | 23027 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.4375 | 0.5600 | 0.0% | 6231 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 4807 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 6731 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.1961 | 0.1053 | 1/2 | 0 | 0.0563 | 0.8947 | 0.0% | 8414 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1690 | 0.1702 | 0/0 | 0 | 0.1421 | 0.8723 | 0.8% | 25459 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 2584 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 4226 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.7500 | 0.7500 | 0/0 | 0 | 0.0000 | 0.2500 | 0.0% | 2187 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 2631 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0938 | 0.1429 | 1/1 | 0 | 0.3306 | 0.9524 | 0.0% | 6739 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1127 | 0.9574 | 0.0% | 12270 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0563 | 0.0492 | 0/0 | 0 | 0.9180 | 0.9508 | 0.0% | 13890 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 3008 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0909 | 0.0930 | 0/0 | 0 | 0.5602 | 0.9186 | 0.0% | 33054 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0769 | 0.0769 | 0/0 | 0 | 0.4094 | 0.9359 | 0.0% | 17649 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1500 | 0.1105 | 0/0 | 0 | 0.6378 | 0.9012 | 0.0% | 36476 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1447 | 0.1447 | 0/0 | 0 | 0.2963 | 0.8553 | 0.0% | 14352 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9412 | 0.0% | 29024 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2129 | 0.1481 | 0/0 | 0 | 0.0000 | 0.8963 | 0.0% | 30758 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1667 | 0.1667 | 0/0 | 0 | 0.0377 | 0.8750 | 6.1% | 12595 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.2381 | 0.1837 | 0/0 | 0 | 0.7407 | 0.8571 | 0.0% | 10600 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2340 | 0.1250 | 0/0 | 0 | 0.0855 | 0.9000 | 0.0% | 9942 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9479 | 0.0% | 23050 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.1000 | 0.0737 | 0/0 | 0 | 0.5796 | 0.9579 | 3.1% | 20942 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1452 | 0.1132 | 0/0 | 0 | 0.0511 | 0.9057 | 0.0% | 12866 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0727 | 0.0769 | 0/0 | 0 | 0.0483 | 0.9231 | 0.0% | 9990 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 11734 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1385 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 13947 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1193 | 0.1111 | 0/0 | 0 | 0.2567 | 0.8889 | 0.0% | 18634 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3152 | 0.9884 | 1.2% | 17004 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.4848 | 0.3182 | 0/0 | 1 | 0.0952 | 0.7727 | 20.8% | 5657 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.0748 | 0.0789 | 0/0 | 0 | 0.9396 | 0.9211 | 0.0% | 32105 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 15200 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 8627 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1176 | 0.1613 | 0/2 | 0 | 0.1053 | 0.8710 | 0.0% | 29646 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1275 | 0.1216 | 2/2 | 0 | 0.8759 | 0.8784 | 0.0% | 26208 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.5091 | 0.8947 | 0.0% | 5394 |

### qwen3-asr-1.7b/no-context/project-index

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3203 | 0.3103 | 1/1 | 0 | 0.6965 | 0.7310 | 0.0% | 32464 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1250 | 0.1339 | 0/0 | 1 | 0.2157 | 0.8750 | 0.0% | 24384 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1743 | 0.1111 | 0/0 | 0 | 0.4500 | 0.9293 | 0.0% | 22809 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1724 | 0.1724 | 0/0 | 0 | 0.6139 | 0.8276 | 0.0% | 25217 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2721 | 0.2119 | 1/2 | 0 | 0.0000 | 0.8051 | 0.0% | 28157 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 11511 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0800 | 0.1000 | 0/0 | 0 | 0.2500 | 0.9000 | 0.0% | 4980 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 4811 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 4205 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.1667 | 0.0833 | 1/2 | 0 | 0.0000 | 0.9167 | 0.0% | 3840 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0855 | 0.0792 | 1/2 | 0 | 0.0400 | 0.9208 | 0.0% | 23128 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.4375 | 0.5600 | 0.0% | 6241 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 4825 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 6945 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.1569 | 0.0526 | 1/2 | 0 | 0.0822 | 0.9474 | 0.0% | 8862 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1408 | 0.1418 | 0/0 | 0 | 0.1368 | 0.8936 | 0.0% | 25891 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 2594 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 4269 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.7500 | 0.7500 | 0/0 | 0 | 0.0000 | 0.2500 | 0.0% | 2205 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 2660 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.1250 | 0.0952 | 0/1 | 0 | 0.2833 | 0.9048 | 0.0% | 6802 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1127 | 0.9574 | 0.0% | 12406 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0563 | 0.0492 | 0/0 | 0 | 0.9180 | 0.9508 | 0.0% | 13971 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 3012 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0795 | 0.0814 | 0/0 | 0 | 0.5576 | 0.9244 | 0.0% | 33335 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.4082 | 0.9487 | 0.0% | 17757 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1500 | 0.1105 | 0/0 | 0 | 0.6378 | 0.9012 | 0.0% | 36545 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1447 | 0.1447 | 0/0 | 0 | 0.2963 | 0.8553 | 0.0% | 14395 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9412 | 0.0% | 29491 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2129 | 0.1481 | 0/0 | 0 | 0.0000 | 0.8963 | 0.0% | 30940 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1667 | 0.1667 | 0/0 | 0 | 0.0377 | 0.8750 | 6.1% | 12836 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1270 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 10673 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2340 | 0.1250 | 0/0 | 0 | 0.0855 | 0.9000 | 0.0% | 9989 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9479 | 0.0% | 23112 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0909 | 0.0737 | 0/0 | 0 | 0.6058 | 0.9474 | 0.0% | 20981 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 12888 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0727 | 0.0769 | 0/0 | 0 | 0.0483 | 0.9231 | 0.0% | 10017 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 11756 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1385 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 13984 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1193 | 0.1111 | 0/0 | 0 | 0.2646 | 0.9000 | 0.0% | 18665 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0233 | 0.0233 | 0/0 | 0 | 0.3060 | 0.9767 | 1.2% | 17020 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1515 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 5664 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.0748 | 0.0789 | 0/0 | 0 | 0.9396 | 0.9211 | 0.0% | 32179 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 15222 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 8653 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1176 | 0.1290 | 0/2 | 0 | 0.1081 | 0.8710 | 1.6% | 29710 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1078 | 0.0946 | 2/2 | 0 | 0.8986 | 0.9054 | 0.0% | 26272 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.5091 | 0.8947 | 0.0% | 5411 |

### qwen3-asr-1.7b/no-context/oracle

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3203 | 0.3103 | 1/1 | 0 | 0.6965 | 0.7310 | 0.0% | 32251 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1250 | 0.1339 | 0/0 | 1 | 0.2157 | 0.8750 | 0.0% | 24438 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1651 | 0.1111 | 0/0 | 0 | 0.4539 | 0.9293 | 0.0% | 22829 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1379 | 0.1379 | 0/0 | 0 | 0.6295 | 0.8621 | 0.0% | 25288 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2721 | 0.2119 | 1/2 | 0 | 0.0000 | 0.8051 | 0.0% | 28148 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 11500 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0800 | 0.1000 | 0/0 | 0 | 0.2500 | 0.9000 | 0.0% | 4982 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 4806 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 4200 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.1667 | 0.0833 | 1/2 | 0 | 0.0000 | 0.9167 | 0.0% | 3838 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0855 | 0.0792 | 1/2 | 0 | 0.0396 | 0.9307 | 1.0% | 23132 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.4375 | 0.5600 | 0.0% | 6273 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 4849 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 6767 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.1569 | 0.0526 | 1/2 | 0 | 0.0822 | 0.9474 | 0.0% | 8459 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1408 | 0.1418 | 0/0 | 0 | 0.1368 | 0.8936 | 0.0% | 25689 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 2607 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 4251 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.7500 | 0.7500 | 0/0 | 0 | 0.0000 | 0.2500 | 0.0% | 2198 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 2648 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.1250 | 0.0952 | 0/1 | 0 | 0.2833 | 0.9048 | 0.0% | 6763 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1127 | 0.9574 | 0.0% | 12335 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0563 | 0.0492 | 0/0 | 0 | 0.9180 | 0.9508 | 0.0% | 13969 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 3014 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0795 | 0.0814 | 0/0 | 0 | 0.5576 | 0.9244 | 0.0% | 33259 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.4082 | 0.9487 | 0.0% | 17719 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1389 | 0.0988 | 0/0 | 0 | 0.6345 | 0.9128 | 0.0% | 36536 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1447 | 0.1447 | 0/0 | 0 | 0.2963 | 0.8553 | 0.0% | 14395 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9412 | 0.0% | 29114 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2065 | 0.1407 | 0/0 | 0 | 0.0000 | 0.8963 | 0.0% | 30729 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1667 | 0.1667 | 0/0 | 0 | 0.0377 | 0.8750 | 6.1% | 12610 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1270 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 10827 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2340 | 0.1250 | 0/0 | 0 | 0.0855 | 0.9000 | 0.0% | 10200 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9479 | 0.0% | 23584 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.2000 | 0.2000 | 0/0 | 0 | 0.5983 | 0.8947 | 0.0% | 21335 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1452 | 0.1132 | 0/0 | 0 | 0.0511 | 0.9057 | 0.0% | 13194 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0727 | 0.0769 | 0/0 | 0 | 0.0483 | 0.9231 | 0.0% | 10247 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 12044 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1385 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 14326 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1101 | 0.1000 | 0/0 | 0 | 0.2660 | 0.9000 | 0.0% | 19179 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0233 | 0.0233 | 0/0 | 0 | 0.3060 | 0.9767 | 1.2% | 17462 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1515 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 5759 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.0748 | 0.0789 | 0/0 | 0 | 0.9396 | 0.9211 | 0.0% | 32690 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 15443 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 8805 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1176 | 0.1290 | 0/2 | 0 | 0.1081 | 0.8710 | 1.6% | 30204 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1078 | 0.0946 | 2/2 | 0 | 0.8986 | 0.9054 | 0.0% | 26865 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.5091 | 0.8947 | 0.0% | 5527 |

### qwen3-asr-1.7b/project-index-hotwords/raw

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3399 | 0.3310 | 1/1 | 0 | 0.6940 | 0.7310 | 0.0% | 27904 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1750 | 0.1607 | 0/0 | 0 | 0.2192 | 0.9196 | 0.0% | 23260 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1835 | 0.1313 | 0/0 | 0 | 0.4543 | 0.9293 | 0.0% | 20490 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0517 | 0.0517 | 0/0 | 0 | 0.6832 | 0.9828 | 0.0% | 23951 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3162 | 0.2458 | 0/2 | 0 | 0.0000 | 0.8051 | 0.0% | 23293 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0976 | 0.1842 | 0/2 | 0 | 0.0263 | 0.9474 | 0.0% | 10720 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 4890 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 5202 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 5387 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 5765 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0684 | 0.0594 | 1/2 | 0 | 0.0367 | 0.9802 | 0.0% | 21938 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5385 | 0.5200 | 0/0 | 0 | 0.4615 | 0.6000 | 0.0% | 6807 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 5211 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 6831 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0822 | 1.0000 | 0.0% | 8376 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1479 | 0.1489 | 0/0 | 0 | 0.1340 | 0.9078 | 0.0% | 24345 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 2973 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 4441 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.5000 | 0.5000 | 0/0 | 0 | 0.0000 | 0.5000 | 0.0% | 2315 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 2910 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.0476 | 1/1 | 0 | 0.3000 | 0.9524 | 0.0% | 6273 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0517 | 0.0638 | 1/1 | 0 | 0.1111 | 0.9574 | 0.0% | 11521 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.1268 | 0.0492 | 0/0 | 0 | 0.9091 | 0.9508 | 0.0% | 13215 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 3067 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0511 | 0.0523 | 0/0 | 0 | 0.5596 | 0.9477 | 0.0% | 30569 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0769 | 0.0769 | 0/0 | 0 | 0.4070 | 0.9487 | 0.0% | 15539 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1444 | 0.1047 | 0/0 | 0 | 0.6297 | 0.9186 | 0.0% | 32659 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1184 | 0.1184 | 0/0 | 0 | 0.3087 | 0.8947 | 0.0% | 12449 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9412 | 0.0% | 27057 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1871 | 0.1333 | 0/0 | 0 | 0.0000 | 0.8963 | 0.0% | 26909 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1042 | 0.1042 | 0/0 | 0 | 0.0385 | 0.9167 | 0.0% | 10807 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 9796 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.1702 | 0.1250 | 0/0 | 0 | 0.1008 | 0.9500 | 0.0% | 10041 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0667 | 0.0417 | 0/0 | 0 | 0.4821 | 0.9583 | 0.0% | 20235 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0455 | 0.0211 | 0/0 | 0 | 0.6033 | 0.9789 | 0.0% | 18420 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 12006 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0542 | 0.9615 | 0.0% | 10143 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1250 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 10492 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1846 | 0.0600 | 0/1 | 0 | 0.0862 | 0.9400 | 0.0% | 13022 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1193 | 0.1111 | 0/0 | 0 | 0.2646 | 0.9000 | 0.0% | 18049 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3243 | 0.9884 | 0.0% | 17082 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1212 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 5507 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1589 | 0.1447 | 0/0 | 0 | 0.8609 | 0.8816 | 0.0% | 17253 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 8727 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 6034 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1176 | 0.0645 | 0/2 | 0 | 0.1351 | 0.9355 | 0.0% | 15681 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.0882 | 0.0946 | 2/2 | 0 | 0.8857 | 0.9189 | 0.0% | 19254 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.2500 | 0.1579 | 0/0 | 0 | 0.4643 | 0.8421 | 0.0% | 4838 |

### qwen3-asr-1.7b/project-index-hotwords/no-dict

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3203 | 0.3103 | 1/1 | 0 | 0.6923 | 0.7310 | 0.0% | 30496 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1417 | 0.1518 | 0/0 | 1 | 0.2189 | 0.8661 | 1.0% | 25148 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1743 | 0.1414 | 0/0 | 0 | 0.4416 | 0.8889 | 1.1% | 22266 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1897 | 0.1897 | 0/0 | 0 | 0.6067 | 0.8103 | 0.0% | 25880 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2721 | 0.2288 | 1/2 | 0 | 0.0000 | 0.7881 | 1.8% | 25655 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 11622 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 5315 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 5629 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0526 | 0.0526 | 0/0 | 0 | 0.0937 | 1.0000 | 5.0% | 5766 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 6075 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0855 | 0.0792 | 1/2 | 0 | 0.0400 | 0.9208 | 0.0% | 24087 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.4375 | 0.5600 | 0.0% | 7367 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 5636 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 7413 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0822 | 1.0000 | 0.0% | 9110 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1901 | 0.1915 | 0/0 | 0 | 0.1436 | 0.8582 | 1.5% | 26581 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 3186 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 4817 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.5000 | 0.5000 | 0/0 | 0 | 0.0000 | 0.5000 | 0.0% | 2449 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 3101 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.1250 | 0.1905 | 1/1 | 0 | 0.3306 | 0.9048 | 0.0% | 6791 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1127 | 0.9574 | 0.0% | 12582 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0704 | 0.0328 | 0/0 | 0 | 0.9091 | 0.9672 | 1.7% | 14327 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 3285 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0909 | 0.0930 | 0/0 | 0 | 0.5602 | 0.9186 | 0.0% | 33458 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0769 | 0.0769 | 0/0 | 0 | 0.4094 | 0.9359 | 0.0% | 16850 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1611 | 0.1221 | 0/0 | 0 | 0.6463 | 0.9012 | 0.0% | 35412 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1447 | 0.1447 | 0/0 | 0 | 0.3098 | 0.8816 | 0.0% | 13769 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9412 | 0.0% | 29665 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1871 | 0.1185 | 0/0 | 0 | 0.0000 | 0.8963 | 0.7% | 29358 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1667 | 0.1667 | 0/0 | 0 | 0.0377 | 0.8750 | 6.1% | 11826 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.2698 | 0.1837 | 0/0 | 0 | 0.7407 | 0.8571 | 0.0% | 10841 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.1915 | 0.1500 | 0/0 | 0 | 0.1017 | 0.9250 | 0.0% | 10953 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9479 | 0.0% | 22072 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.1000 | 0.0737 | 0/0 | 0 | 0.5796 | 0.9579 | 3.1% | 20128 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1452 | 0.1132 | 0/0 | 0 | 0.0511 | 0.9057 | 0.0% | 13105 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.1091 | 0.0962 | 0/0 | 0 | 0.0483 | 0.9038 | 0.0% | 10901 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1250 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 11346 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1846 | 0.0600 | 0/1 | 0 | 0.0862 | 0.9400 | 0.0% | 14224 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1101 | 0.1000 | 0/0 | 0 | 0.2660 | 0.9000 | 0.0% | 19714 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3077 | 0.9651 | 1.2% | 18575 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.2727 | 0.2273 | 0/0 | 0 | 0.0976 | 0.8182 | 8.7% | 5930 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1495 | 0.1316 | 0/0 | 0 | 0.8667 | 0.8816 | 0.0% | 18902 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 9474 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 6482 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1176 | 0.0645 | 0/2 | 0 | 0.1351 | 0.9355 | 0.0% | 17104 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1078 | 0.1216 | 2/2 | 0 | 0.8971 | 0.8784 | 0.0% | 21015 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.2500 | 0.1579 | 0/0 | 0 | 0.4727 | 0.8421 | 0.0% | 5186 |

### qwen3-asr-1.7b/project-index-hotwords/project-index

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3203 | 0.3103 | 1/1 | 0 | 0.6923 | 0.7310 | 0.0% | 31062 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0917 | 0.0982 | 0/0 | 1 | 0.2146 | 0.9018 | 0.0% | 25386 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.2018 | 0.1414 | 0/0 | 0 | 0.4405 | 0.8990 | 0.0% | 22558 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1466 | 0.1466 | 0/0 | 0 | 0.6250 | 0.8534 | 0.0% | 26235 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3015 | 0.2288 | 0/2 | 0 | 0.0000 | 0.7881 | 0.0% | 25852 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 11815 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 5363 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 5663 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 5788 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 6127 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0855 | 0.0792 | 1/2 | 0 | 0.0400 | 0.9208 | 0.0% | 24541 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.4375 | 0.5600 | 0.0% | 7523 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 5706 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 7576 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0822 | 1.0000 | 0.0% | 9225 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1408 | 0.1418 | 0/0 | 0 | 0.1368 | 0.9007 | 0.0% | 27033 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 3191 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 4791 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.5000 | 0.5000 | 0/0 | 0 | 0.0000 | 0.5000 | 0.0% | 2467 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 3130 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.0476 | 1/1 | 0 | 0.3000 | 0.9524 | 0.0% | 6915 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1127 | 0.9574 | 0.0% | 12719 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.1268 | 0.0492 | 0/0 | 0 | 0.9091 | 0.9508 | 0.0% | 14469 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 3311 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0909 | 0.0930 | 0/0 | 0 | 0.5589 | 0.9186 | 0.0% | 33821 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.4082 | 0.9487 | 0.0% | 17264 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1556 | 0.1163 | 0/0 | 0 | 0.6359 | 0.8895 | 0.0% | 35763 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3087 | 0.8947 | 0.0% | 13750 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9412 | 0.0% | 30035 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1871 | 0.1259 | 0/0 | 0 | 0.0000 | 0.9037 | 0.7% | 29981 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1667 | 0.1667 | 0/0 | 0 | 0.0377 | 0.8750 | 6.1% | 11913 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 10835 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.1915 | 0.1500 | 0/0 | 0 | 0.1017 | 0.9250 | 0.0% | 10995 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9479 | 0.0% | 22328 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0909 | 0.0737 | 0/0 | 0 | 0.6058 | 0.9474 | 0.0% | 20418 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1452 | 0.1132 | 0/0 | 0 | 0.0511 | 0.9057 | 0.0% | 13194 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.1091 | 0.0962 | 0/0 | 0 | 0.0483 | 0.9038 | 0.0% | 11068 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1250 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 11699 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1846 | 0.0600 | 0/1 | 0 | 0.0862 | 0.9400 | 0.0% | 14351 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1193 | 0.1111 | 0/0 | 0 | 0.2646 | 0.9000 | 0.0% | 19851 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3094 | 0.9651 | 0.0% | 18639 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1212 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 6006 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1495 | 0.1316 | 0/0 | 0 | 0.8667 | 0.8816 | 0.0% | 19063 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 9572 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 6533 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1176 | 0.0645 | 0/2 | 0 | 0.1351 | 0.9355 | 0.0% | 17193 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1078 | 0.1216 | 2/2 | 0 | 0.8971 | 0.8784 | 0.0% | 21002 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.2500 | 0.1579 | 0/0 | 0 | 0.4727 | 0.8421 | 0.0% | 5178 |

### qwen3-asr-1.7b/project-index-hotwords/oracle

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3203 | 0.3103 | 1/1 | 0 | 0.6923 | 0.7310 | 0.0% | 30659 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0917 | 0.0982 | 0/0 | 1 | 0.2146 | 0.9018 | 0.0% | 25462 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.2018 | 0.1414 | 0/0 | 0 | 0.4444 | 0.9091 | 0.0% | 22413 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1379 | 0.1379 | 0/0 | 0 | 0.6295 | 0.8621 | 0.0% | 26179 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2868 | 0.2119 | 0/2 | 0 | 0.0000 | 0.8051 | 0.0% | 25843 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 12037 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 5302 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 5666 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 5857 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 6140 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0855 | 0.0792 | 1/2 | 0 | 0.0396 | 0.9307 | 1.0% | 24097 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.4375 | 0.5600 | 0.0% | 7376 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 5671 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 7452 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0822 | 1.0000 | 0.0% | 9147 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1408 | 0.1418 | 0/0 | 0 | 0.1368 | 0.9007 | 0.0% | 26878 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 3204 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 4816 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.5000 | 0.5000 | 0/0 | 0 | 0.0000 | 0.5000 | 0.0% | 2453 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 3086 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.0476 | 1/1 | 0 | 0.3000 | 0.9524 | 0.0% | 6883 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1127 | 0.9574 | 0.0% | 12655 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.1268 | 0.0492 | 0/0 | 0 | 0.9091 | 0.9508 | 0.0% | 14411 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 3288 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0909 | 0.0930 | 0/0 | 0 | 0.5589 | 0.9186 | 0.0% | 34396 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.4082 | 0.9487 | 0.0% | 17411 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1500 | 0.1105 | 0/0 | 0 | 0.6394 | 0.8953 | 0.0% | 35989 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3087 | 0.8947 | 0.0% | 13945 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9412 | 0.0% | 30049 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1871 | 0.1259 | 0/0 | 0 | 0.0000 | 0.9037 | 0.7% | 29929 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1667 | 0.1667 | 0/0 | 0 | 0.0377 | 0.8750 | 6.1% | 12005 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 10784 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.1915 | 0.1500 | 0/0 | 0 | 0.1017 | 0.9250 | 0.0% | 11023 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9479 | 0.0% | 22375 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.2000 | 0.2000 | 0/0 | 0 | 0.5983 | 0.8947 | 0.0% | 20418 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1452 | 0.1132 | 0/0 | 0 | 0.0511 | 0.9057 | 0.0% | 13226 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.1091 | 0.0962 | 0/0 | 0 | 0.0483 | 0.9038 | 0.0% | 10991 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1250 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 12104 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1846 | 0.0600 | 0/1 | 0 | 0.0862 | 0.9400 | 0.0% | 15214 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1101 | 0.1000 | 0/0 | 0 | 0.2660 | 0.9000 | 0.0% | 20980 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3077 | 0.9651 | 1.2% | 19245 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1212 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 6165 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1495 | 0.1316 | 0/0 | 0 | 0.8667 | 0.8816 | 0.0% | 19440 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 9550 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 6619 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1176 | 0.0645 | 0/2 | 0 | 0.1351 | 0.9355 | 0.0% | 17690 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1078 | 0.1216 | 2/2 | 0 | 0.8971 | 0.8784 | 0.0% | 21292 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.3571 | 0.3158 | 0/0 | 0 | 0.3846 | 0.6842 | 0.0% | 5237 |

### qwen3-asr-1.7b/oracle-hotwords/raw

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3399 | 0.3310 | 1/1 | 0 | 0.6962 | 0.7310 | 0.0% | 71233 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1417 | 0.1786 | 0/0 | 0 | 0.2172 | 0.9196 | 0.0% | 68123 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1468 | 0.1313 | 0/0 | 0 | 0.4642 | 0.9293 | 0.0% | 115125 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0517 | 0.0517 | 0/0 | 0 | 0.6832 | 0.9828 | 0.0% | 122472 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2647 | 0.2034 | 1/2 | 0 | 0.0000 | 0.8475 | 0.0% | 65188 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0976 | 0.1842 | 0/2 | 0 | 0.0263 | 0.9474 | 0.0% | 30463 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2462 | 0.9500 | 0.0% | 11899 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 17056 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 12835 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.1667 | 0.0833 | 1/2 | 0 | 0.0000 | 0.9167 | 0.0% | 15515 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0684 | 0.0594 | 1/2 | 0 | 0.0367 | 0.9802 | 0.0% | 65496 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5385 | 0.5200 | 0/0 | 0 | 0.4615 | 0.6000 | 0.0% | 35661 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 30132 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 36703 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0822 | 1.0000 | 0.0% | 35481 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1479 | 0.1489 | 0/0 | 0 | 0.1340 | 0.9078 | 0.0% | 28764 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 3137 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 5980 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.5000 | 0.5000 | 0/0 | 0 | 0.0000 | 0.5000 | 0.0% | 3331 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 4965 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.0476 | 1/1 | 0 | 0.3000 | 0.9524 | 0.0% | 8800 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0517 | 0.0638 | 1/1 | 0 | 0.1111 | 0.9574 | 0.0% | 14016 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0563 | 0.0492 | 0/0 | 0 | 0.9180 | 0.9508 | 0.0% | 13426 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 3103 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0511 | 0.0523 | 0/0 | 0 | 0.5596 | 0.9477 | 0.0% | 39136 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0769 | 0.0769 | 0/0 | 0 | 0.4070 | 0.9487 | 0.0% | 19841 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1444 | 0.1047 | 0/0 | 0 | 0.6247 | 0.9186 | 0.0% | 34588 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1053 | 0.1053 | 0/0 | 0 | 0.3144 | 0.9079 | 0.0% | 13067 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1024 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9412 | 0.0% | 27725 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2000 | 0.1481 | 0/0 | 0 | 0.0000 | 0.8889 | 0.0% | 33590 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1042 | 0.1042 | 0/0 | 0 | 0.0385 | 0.9167 | 0.0% | 11024 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 10619 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2128 | 0.1250 | 0/0 | 0 | 0.1008 | 0.9250 | 0.0% | 9110 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0667 | 0.0417 | 0/0 | 0 | 0.4821 | 0.9583 | 0.0% | 22643 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0455 | 0.0211 | 0/0 | 0 | 0.6033 | 0.9789 | 0.0% | 20805 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1452 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 13214 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0542 | 0.9615 | 0.0% | 10129 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 23147 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1231 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 19019 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0459 | 0.0222 | 0/0 | 0 | 0.3280 | 0.9889 | 0.0% | 19101 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3243 | 0.9884 | 0.0% | 17882 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1515 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 5492 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1682 | 0.1579 | 0/0 | 0 | 0.8477 | 0.8684 | 0.0% | 19427 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 8897 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 5662 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.0588 | 0.0806 | 1/2 | 0 | 0.1316 | 0.9516 | 0.0% | 17404 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.0882 | 0.0946 | 2/2 | 0 | 0.8857 | 0.9189 | 0.0% | 19329 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.2500 | 0.2105 | 0/0 | 0 | 0.4561 | 0.8421 | 0.0% | 5598 |

### qwen3-asr-1.7b/oracle-hotwords/no-dict

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3203 | 0.3103 | 1/1 | 0 | 0.6945 | 0.7310 | 0.0% | 75103 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1167 | 0.1250 | 0/0 | 0 | 0.2244 | 0.8839 | 1.0% | 71118 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.0826 | 0.0808 | 0/0 | 0 | 0.4700 | 0.9495 | 1.0% | 117889 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1724 | 0.1724 | 0/0 | 0 | 0.6164 | 0.8276 | 1.0% | 125154 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2353 | 0.1695 | 1/2 | 0 | 0.0000 | 0.8475 | 0.0% | 68567 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 31880 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2462 | 0.9500 | 0.0% | 12570 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 17663 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0526 | 0.0526 | 0/0 | 0 | 0.0937 | 1.0000 | 5.0% | 13301 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.1667 | 0.0833 | 1/2 | 0 | 0.0000 | 0.9167 | 0.0% | 15971 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0855 | 0.0792 | 1/2 | 0 | 0.0400 | 0.9208 | 0.0% | 71823 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.4375 | 0.5600 | 0.0% | 36437 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 30843 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 37574 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0822 | 1.0000 | 0.0% | 36499 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1901 | 0.1915 | 0/0 | 0 | 0.1436 | 0.8582 | 1.5% | 31903 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 3395 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 6431 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.5000 | 0.5000 | 0/0 | 0 | 0.0000 | 0.5000 | 0.0% | 3526 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 5236 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.1250 | 0.1905 | 1/1 | 0 | 0.3306 | 0.9048 | 0.0% | 9671 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1127 | 0.9574 | 0.0% | 15520 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0563 | 0.0492 | 0/0 | 0 | 0.9180 | 0.9508 | 0.0% | 29399 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 4085 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0909 | 0.0930 | 0/0 | 0 | 0.5602 | 0.9186 | 0.0% | 55243 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0769 | 0.0769 | 0/0 | 0 | 0.4094 | 0.9359 | 0.0% | 22304 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1611 | 0.1221 | 0/0 | 0 | 0.6412 | 0.9070 | 0.0% | 38631 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1184 | 0.1184 | 0/0 | 0 | 0.3098 | 0.8816 | 0.0% | 14735 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0843 | 0.0654 | 0/0 | 0 | 0.0706 | 0.9412 | 0.0% | 31614 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2065 | 0.1407 | 0/0 | 0 | 0.0000 | 0.8815 | 0.7% | 37635 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1667 | 0.1667 | 0/0 | 0 | 0.0377 | 0.8750 | 6.1% | 12822 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.2698 | 0.1837 | 0/0 | 0 | 0.7407 | 0.8571 | 0.0% | 12131 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2340 | 0.1500 | 0/0 | 0 | 0.1017 | 0.9000 | 0.0% | 10275 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9479 | 0.0% | 25489 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.1000 | 0.0737 | 0/0 | 0 | 0.5796 | 0.9579 | 3.1% | 23469 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1452 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 14785 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.1091 | 0.0962 | 0/0 | 0 | 0.0483 | 0.9038 | 0.0% | 11188 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 24868 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1231 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 21141 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0642 | 0.0444 | 0/0 | 0 | 0.3316 | 0.9778 | 0.0% | 22589 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3077 | 0.9651 | 1.2% | 20221 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.4848 | 0.3182 | 0/0 | 1 | 0.0952 | 0.7727 | 20.8% | 6536 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1589 | 0.1447 | 0/0 | 0 | 0.8533 | 0.8684 | 0.0% | 22226 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 10208 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 6452 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.0588 | 0.0806 | 1/2 | 0 | 0.1316 | 0.9516 | 0.0% | 19761 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1275 | 0.1486 | 2/2 | 0 | 0.8741 | 0.8514 | 0.0% | 21325 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.2143 | 0.1579 | 0/0 | 0 | 0.4561 | 0.8947 | 0.0% | 6113 |

### qwen3-asr-1.7b/oracle-hotwords/project-index

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3203 | 0.3103 | 1/1 | 0 | 0.6945 | 0.7310 | 0.0% | 74788 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1167 | 0.1250 | 0/0 | 1 | 0.2244 | 0.8839 | 1.0% | 71210 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.0917 | 0.0909 | 0/0 | 0 | 0.4700 | 0.9394 | 1.0% | 117540 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1466 | 0.1466 | 0/0 | 0 | 0.6250 | 0.8534 | 0.0% | 124961 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2500 | 0.1864 | 1/2 | 0 | 0.0000 | 0.8305 | 0.0% | 67816 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 31489 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0800 | 0.1000 | 0/0 | 0 | 0.2500 | 0.9000 | 0.0% | 12356 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 17541 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 13255 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.1667 | 0.0833 | 1/2 | 0 | 0.0000 | 0.9167 | 0.0% | 15894 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0855 | 0.0792 | 1/2 | 0 | 0.0400 | 0.9208 | 0.0% | 67830 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.4375 | 0.5600 | 0.0% | 36308 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 30593 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 37436 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0822 | 1.0000 | 0.0% | 36310 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1408 | 0.1418 | 0/0 | 0 | 0.1368 | 0.9007 | 0.0% | 31362 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 3341 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 6366 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.5000 | 0.5000 | 0/0 | 0 | 0.0000 | 0.5000 | 0.0% | 3449 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 5178 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.0476 | 1/1 | 0 | 0.3000 | 0.9524 | 0.0% | 9441 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1127 | 0.9574 | 0.0% | 15201 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0563 | 0.0492 | 0/0 | 0 | 0.9180 | 0.9508 | 0.0% | 14642 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 3377 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0795 | 0.0814 | 0/0 | 0 | 0.5576 | 0.9244 | 0.0% | 42209 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.4082 | 0.9487 | 0.0% | 21347 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1444 | 0.1047 | 0/0 | 0 | 0.6276 | 0.9070 | 0.0% | 37414 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1184 | 0.1184 | 0/0 | 0 | 0.3098 | 0.8816 | 0.0% | 14255 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1024 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9412 | 0.0% | 30447 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2000 | 0.1481 | 0/0 | 0 | 0.0000 | 0.8963 | 0.7% | 36407 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1667 | 0.1667 | 0/0 | 0 | 0.0377 | 0.8750 | 6.1% | 12088 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 11527 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2340 | 0.1500 | 0/0 | 0 | 0.1017 | 0.9000 | 0.0% | 9898 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9479 | 0.0% | 24555 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0909 | 0.0737 | 0/0 | 0 | 0.6058 | 0.9474 | 0.0% | 22707 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1452 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 14344 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.1091 | 0.0962 | 0/0 | 0 | 0.0483 | 0.9038 | 0.0% | 10902 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 24082 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1231 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 20237 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0642 | 0.0444 | 0/0 | 0 | 0.3316 | 0.9778 | 0.0% | 20813 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3094 | 0.9651 | 0.0% | 19344 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1515 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 5940 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1589 | 0.1447 | 0/0 | 0 | 0.8533 | 0.8684 | 0.0% | 20983 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 9578 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 6130 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.0588 | 0.0806 | 1/2 | 0 | 0.1316 | 0.9516 | 0.0% | 18940 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1078 | 0.1216 | 2/2 | 0 | 0.8971 | 0.8784 | 0.0% | 20980 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.2143 | 0.1579 | 0/0 | 0 | 0.4561 | 0.8947 | 0.0% | 6018 |

### qwen3-asr-1.7b/oracle-hotwords/oracle

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3268 | 0.3172 | 1/1 | 0 | 0.6945 | 0.7241 | 0.0% | 73991 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1167 | 0.1250 | 0/0 | 0 | 0.2157 | 0.8839 | 1.0% | 70191 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.0917 | 0.0909 | 0/0 | 0 | 0.4700 | 0.9394 | 1.0% | 117207 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1379 | 0.1379 | 0/0 | 0 | 0.6295 | 0.8621 | 0.0% | 124587 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2353 | 0.1695 | 1/2 | 0 | 0.0000 | 0.8475 | 0.0% | 67494 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 31391 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0800 | 0.1000 | 0/0 | 0 | 0.2500 | 0.9000 | 0.0% | 12319 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 17452 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 13190 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.1667 | 0.0833 | 1/2 | 0 | 0.0000 | 0.9167 | 0.0% | 15858 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0855 | 0.0792 | 1/2 | 0 | 0.0396 | 0.9307 | 1.0% | 67516 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.4375 | 0.5600 | 0.0% | 36191 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 30567 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 37340 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0822 | 1.0000 | 0.0% | 36218 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1408 | 0.1418 | 0/0 | 0 | 0.1368 | 0.9007 | 0.0% | 31174 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 3338 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 6339 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.5000 | 0.5000 | 0/0 | 0 | 0.0000 | 0.5000 | 0.0% | 3467 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 5151 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.0476 | 1/1 | 0 | 0.3000 | 0.9524 | 0.0% | 9405 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1127 | 0.9574 | 0.0% | 15112 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0563 | 0.0492 | 0/0 | 0 | 0.9180 | 0.9508 | 0.0% | 14612 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 3347 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0795 | 0.0814 | 0/0 | 0 | 0.5576 | 0.9244 | 0.0% | 42146 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.4082 | 0.9487 | 0.0% | 21342 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1500 | 0.1105 | 0/0 | 0 | 0.6343 | 0.9012 | 0.0% | 37351 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1184 | 0.1184 | 0/0 | 0 | 0.3098 | 0.8816 | 0.0% | 14341 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1024 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9412 | 0.0% | 30310 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2000 | 0.1481 | 0/0 | 0 | 0.0000 | 0.8963 | 0.7% | 36243 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1667 | 0.1667 | 0/0 | 0 | 0.0377 | 0.8750 | 6.1% | 11968 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 11523 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2340 | 0.1500 | 0/0 | 0 | 0.1017 | 0.9000 | 0.0% | 9859 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9479 | 0.0% | 24446 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.2000 | 0.2000 | 0/0 | 0 | 0.5983 | 0.8947 | 0.0% | 22422 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1452 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 14273 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.1091 | 0.0962 | 0/0 | 0 | 0.0483 | 0.9038 | 0.0% | 10844 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 24034 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1231 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 20194 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0550 | 0.0333 | 0/0 | 0 | 0.3404 | 0.9778 | 0.0% | 20721 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3077 | 0.9651 | 1.2% | 19285 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1515 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 5923 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1589 | 0.1447 | 0/0 | 0 | 0.8533 | 0.8684 | 0.0% | 20930 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1026 | 0.1026 | 0/0 | 0 | 0.0592 | 0.8974 | 0.0% | 9620 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3404 | 0.9200 | 0.0% | 6110 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.0588 | 0.0806 | 1/2 | 0 | 0.1316 | 0.9516 | 0.0% | 18792 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1078 | 0.1216 | 2/2 | 0 | 0.8971 | 0.8784 | 0.0% | 20796 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.2500 | 0.2105 | 0/0 | 0 | 0.4643 | 0.8421 | 0.0% | 5981 |

### qwen3-asr-0.6b/no-context/raw

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3922 | 0.3862 | 1/1 | 0 | 0.6711 | 0.7034 | 0.0% | 12150 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1750 | 0.1518 | 0/0 | 0 | 0.2182 | 0.9464 | 0.0% | 11189 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.2202 | 0.1919 | 0/0 | 0 | 0.4401 | 0.9091 | 0.0% | 16466 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1121 | 0.1121 | 0/0 | 0 | 0.6708 | 0.9483 | 0.0% | 12210 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3235 | 0.2373 | 1/2 | 0 | 0.0000 | 0.8051 | 0.0% | 14354 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.1220 | 0.1842 | 0/2 | 0 | 0.0263 | 0.9474 | 0.0% | 19329 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 5581 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 3254 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 2309 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.2222 | 0.1667 | 0/2 | 0 | 0.0000 | 0.8333 | 0.0% | 2860 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1538 | 0.0891 | 0/2 | 0 | 0.0364 | 0.9604 | 0.0% | 11567 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5000 | 0.5200 | 0/0 | 0 | 0.4179 | 0.6400 | 0.0% | 4012 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 2691 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 4257 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1579 | 0/2 | 0 | 0.0800 | 0.8947 | 0.0% | 5286 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1479 | 0.1489 | 0/0 | 0 | 0.1327 | 0.9078 | 0.0% | 25463 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.5625 | 0.5625 | 0/0 | 1 | 0.1818 | 0.5000 | 0.0% | 15705 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 11982 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 6980 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 5583 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.3000 | 1.0000 | 0.0% | 9691 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1111 | 0.9787 | 0.0% | 37701 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.1127 | 0.0820 | 0/0 | 0 | 0.8871 | 0.9508 | 0.0% | 32555 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 7037 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0852 | 0.0698 | 0/0 | 0 | 0.5734 | 0.9302 | 0.0% | 22949 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0769 | 0.0769 | 0/0 | 0 | 0.3942 | 0.9487 | 0.0% | 9047 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1278 | 0.0872 | 0/0 | 0 | 0.6345 | 0.9360 | 0.0% | 19613 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1579 | 0.1579 | 0/0 | 0 | 0.3144 | 0.8684 | 0.0% | 5836 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1988 | 0.1242 | 0/0 | 0 | 0.0479 | 0.8824 | 0.0% | 26581 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.3032 | 0.2519 | 0/0 | 0 | 0.0000 | 0.8222 | 0.0% | 13678 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1042 | 0.1042 | 0/0 | 0 | 0.0392 | 0.8958 | 0.0% | 4398 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.0317 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 5327 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2340 | 0.1250 | 0/0 | 0 | 0.0840 | 0.9250 | 0.0% | 3943 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4898 | 0.9583 | 0.0% | 9498 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0182 | 0.0105 | 0/0 | 0 | 0.6116 | 0.9895 | 0.0% | 8840 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 5302 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0364 | 0.0192 | 0/0 | 0 | 0.0542 | 0.9808 | 0.0% | 4263 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1250 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 4511 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2462 | 0.1000 | 0/1 | 0 | 0.1026 | 0.9200 | 0.0% | 5079 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1376 | 0.1111 | 0/0 | 0 | 0.2660 | 0.8889 | 0.0% | 8032 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3118 | 0.9884 | 0.0% | 8937 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 2619 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.2056 | 0.1842 | 0/0 | 0 | 0.8026 | 0.8553 | 0.0% | 7097 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 3676 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.1563 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 2597 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.2000 | 0.1129 | 0/2 | 0 | 0.1081 | 0.8871 | 0.0% | 6259 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1078 | 0.1216 | 2/2 | 0 | 0.8571 | 0.8919 | 0.0% | 7220 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.4912 | 0.9474 | 0.0% | 2506 |

### qwen3-asr-0.6b/no-context/no-dict

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3856 | 0.3793 | 1/1 | 0 | 0.6599 | 0.6897 | 0.0% | 14076 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1500 | 0.1071 | 0/0 | 0 | 0.2212 | 0.9107 | 2.8% | 13249 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1927 | 0.1212 | 0/0 | 0 | 0.4472 | 0.9192 | 1.0% | 18471 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1897 | 0.1897 | 0/0 | 0 | 0.6275 | 0.8276 | 0.0% | 14459 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3088 | 0.2203 | 1/2 | 0 | 0.0000 | 0.8051 | 0.0% | 16703 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0732 | 0.0789 | 0/2 | 0 | 0.0278 | 0.9474 | 2.6% | 20218 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 5965 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 3649 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0526 | 0.0526 | 0/0 | 0 | 0.0937 | 1.0000 | 5.0% | 2666 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.2222 | 0.1667 | 0/2 | 0 | 0.0000 | 0.8333 | 0.0% | 3166 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1624 | 0.0990 | 0/2 | 0 | 0.0392 | 0.9109 | 0.0% | 13549 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.6000 | 0/0 | 0 | 0.3881 | 0.6000 | 3.4% | 4624 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 3116 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 4889 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3529 | 0.1842 | 0/2 | 0 | 0.0548 | 0.8421 | 0.0% | 6051 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1338 | 0.1348 | 0/0 | 0 | 0.1354 | 0.9078 | 0.0% | 27915 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.5625 | 0.5625 | 0/0 | 1 | 0.1818 | 0.5000 | 0.0% | 16077 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 12348 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 7140 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 5779 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0938 | 0.1429 | 1/1 | 0 | 0.3306 | 0.9524 | 0.0% | 10179 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0517 | 0.0638 | 1/1 | 0 | 0.0857 | 0.9362 | 2.2% | 38688 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.1127 | 0.0820 | 0/0 | 0 | 0.8871 | 0.9508 | 0.0% | 33719 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 7251 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.2102 | 0.2093 | 0/0 | 0 | 0.5794 | 0.8605 | 1.9% | 25843 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.3965 | 0.9359 | 0.0% | 10569 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1556 | 0.1163 | 0/0 | 0 | 0.6340 | 0.9070 | 0.0% | 22485 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1711 | 0.1711 | 0/0 | 0 | 0.3254 | 0.8553 | 0.0% | 7042 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1988 | 0.1176 | 0/0 | 0 | 0.0485 | 0.8824 | 0.7% | 29469 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.3484 | 0.2741 | 0/0 | 0 | 0.0000 | 0.7778 | 4.7% | 16199 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.3333 | 0.3333 | 0/0 | 0 | 0.0426 | 0.7500 | 4.7% | 5307 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1429 | 0.1837 | 0/0 | 0 | 0.7407 | 0.8571 | 0.0% | 6196 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2553 | 0.1500 | 0/0 | 0 | 0.1017 | 0.9250 | 0.0% | 4705 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0857 | 0.0625 | 0/0 | 0 | 0.4898 | 0.9479 | 0.0% | 11450 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.1545 | 0.1684 | 0/0 | 0 | 0.6026 | 0.8526 | 0.0% | 10575 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 6247 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0527 | 0.9615 | 0.0% | 5144 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1250 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 5504 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2462 | 0.1000 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 6164 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1376 | 0.1111 | 0/0 | 0 | 0.2660 | 0.8889 | 0.0% | 9652 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0233 | 0.0233 | 0/0 | 0 | 0.3060 | 0.9767 | 1.2% | 10323 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 3054 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.2056 | 0.1842 | 0/0 | 0 | 0.8133 | 0.8553 | 0.0% | 8557 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 4425 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.1563 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 3082 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.2000 | 0.1129 | 0/2 | 0 | 0.1081 | 0.8871 | 0.0% | 7469 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1176 | 0.1351 | 2/2 | 0 | 0.8593 | 0.8649 | 0.0% | 8684 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.4912 | 0.9474 | 0.0% | 2893 |

### qwen3-asr-0.6b/no-context/project-index

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3856 | 0.3793 | 1/1 | 0 | 0.6599 | 0.6897 | 0.0% | 14924 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1417 | 0.0982 | 0/0 | 0 | 0.2201 | 0.9196 | 0.9% | 13327 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1743 | 0.1414 | 0/0 | 0 | 0.4417 | 0.9192 | 0.0% | 18983 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1207 | 0.1207 | 0/0 | 0 | 0.6561 | 0.8966 | 0.0% | 14769 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3088 | 0.2203 | 1/2 | 0 | 0.0000 | 0.8051 | 0.0% | 16909 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0732 | 0.0789 | 0/2 | 0 | 0.0278 | 0.9474 | 2.6% | 20308 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 6054 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 3688 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 2694 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.2222 | 0.1667 | 0/2 | 0 | 0.0000 | 0.8333 | 0.0% | 3235 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1880 | 0.1188 | 0/2 | 0 | 0.0396 | 0.9010 | 1.0% | 13573 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.6000 | 0/0 | 0 | 0.3881 | 0.6000 | 3.4% | 4615 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 3125 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 4841 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1579 | 0/2 | 0 | 0.0800 | 0.8947 | 0.0% | 6076 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1268 | 0.1277 | 0/0 | 0 | 0.1347 | 0.9078 | 0.0% | 27947 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.5625 | 0.5625 | 0/0 | 1 | 0.1818 | 0.5000 | 0.0% | 16031 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 12399 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 7121 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 5786 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.3000 | 1.0000 | 0.0% | 10282 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0172 | 0.0213 | 1/1 | 0 | 0.1127 | 0.9787 | 0.0% | 38686 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.1127 | 0.0820 | 0/0 | 0 | 0.8871 | 0.9508 | 0.0% | 33692 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 7267 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.1193 | 0.1163 | 0/0 | 0 | 0.5648 | 0.8953 | 0.6% | 25963 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.3965 | 0.9359 | 0.0% | 10561 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1278 | 0.0872 | 0/0 | 0 | 0.6310 | 0.9360 | 0.0% | 22466 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1579 | 0.1579 | 0/0 | 0 | 0.3243 | 0.8684 | 0.0% | 7024 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1988 | 0.1176 | 0/0 | 0 | 0.0485 | 0.8824 | 0.7% | 29315 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2903 | 0.2148 | 0/0 | 0 | 0.0000 | 0.8222 | 1.5% | 16130 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.2917 | 0.2917 | 0/0 | 0 | 0.0400 | 0.8125 | 6.5% | 5360 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.0317 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 6320 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2553 | 0.1500 | 0/0 | 0 | 0.1017 | 0.9250 | 0.0% | 4808 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0857 | 0.0625 | 0/0 | 0 | 0.4796 | 0.9479 | 1.0% | 11484 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.1909 | 0.2105 | 0/0 | 0 | 0.5471 | 0.7895 | 0.0% | 10560 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 6299 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0527 | 0.9615 | 0.0% | 5178 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1250 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 5511 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2462 | 0.1000 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 6203 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1376 | 0.1111 | 0/0 | 0 | 0.2660 | 0.8889 | 0.0% | 9773 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0465 | 0.0465 | 0/0 | 0 | 0.3027 | 0.9767 | 2.3% | 10430 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 3077 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.2056 | 0.1842 | 0/0 | 0 | 0.8133 | 0.8553 | 0.0% | 8611 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 4414 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.1563 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 3094 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.2000 | 0.1129 | 0/2 | 0 | 0.1081 | 0.8871 | 0.0% | 7452 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1176 | 0.1351 | 2/2 | 0 | 0.8593 | 0.8649 | 0.0% | 8696 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.4912 | 0.9474 | 0.0% | 2884 |

### qwen3-asr-0.6b/no-context/oracle

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3856 | 0.3793 | 1/1 | 0 | 0.6599 | 0.6897 | 0.0% | 14221 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1417 | 0.0982 | 0/0 | 0 | 0.2201 | 0.9196 | 0.9% | 13195 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1743 | 0.1414 | 0/0 | 0 | 0.4455 | 0.9091 | 0.0% | 18539 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1207 | 0.1207 | 0/0 | 0 | 0.6561 | 0.8966 | 0.0% | 14520 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3088 | 0.2203 | 1/2 | 0 | 0.0000 | 0.8051 | 0.0% | 16725 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0732 | 0.0789 | 0/2 | 0 | 0.0278 | 0.9474 | 2.6% | 20229 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 5973 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 3681 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 2657 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.2222 | 0.1667 | 0/2 | 0 | 0.0000 | 0.8333 | 0.0% | 3196 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1880 | 0.1188 | 0/2 | 0 | 0.0396 | 0.9010 | 1.0% | 13510 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5385 | 0.5600 | 0/0 | 0 | 0.3939 | 0.6000 | 0.0% | 4572 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0870 | 0.1053 | 0/0 | 0 | 0.3333 | 0.8947 | 0.0% | 3101 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 4861 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1579 | 0/2 | 0 | 0.0800 | 0.8947 | 0.0% | 6030 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1268 | 0.1277 | 0/0 | 0 | 0.1347 | 0.9078 | 0.0% | 27758 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.5625 | 0.5625 | 0/0 | 1 | 0.1818 | 0.5000 | 0.0% | 16037 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 12361 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 7106 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 5768 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.3000 | 1.0000 | 0.0% | 10231 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0172 | 0.0213 | 1/1 | 0 | 0.1127 | 0.9787 | 0.0% | 38594 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.1127 | 0.0820 | 0/0 | 0 | 0.8871 | 0.9508 | 0.0% | 33642 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 7261 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.1080 | 0.1047 | 0/0 | 0 | 0.5661 | 0.9012 | 0.6% | 25764 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0513 | 0.0513 | 0/0 | 0 | 0.3953 | 0.9487 | 0.0% | 10552 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1278 | 0.0872 | 0/0 | 0 | 0.6345 | 0.9360 | 0.0% | 22413 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1447 | 0.1447 | 0/0 | 0 | 0.3154 | 0.8684 | 0.0% | 7044 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1988 | 0.1176 | 0/0 | 0 | 0.0485 | 0.8824 | 0.7% | 29095 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2903 | 0.2148 | 0/0 | 0 | 0.0000 | 0.8222 | 1.5% | 15905 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1458 | 0.1458 | 0/0 | 0 | 0.0377 | 0.8750 | 6.1% | 5261 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.0317 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 6243 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2553 | 0.1500 | 0/0 | 0 | 0.1017 | 0.9250 | 0.0% | 4757 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0857 | 0.0625 | 0/0 | 0 | 0.4898 | 0.9479 | 0.0% | 11384 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.1091 | 0.1158 | 0/0 | 0 | 0.5897 | 0.8842 | 1.1% | 10585 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 6305 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0527 | 0.9615 | 0.0% | 5094 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1250 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 1.8% | 5423 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2462 | 0.1000 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 6081 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.1376 | 0.1111 | 0/0 | 0 | 0.2660 | 0.8889 | 0.0% | 9663 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0465 | 0.0465 | 0/0 | 0 | 0.3027 | 0.9767 | 2.3% | 10327 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 3022 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.2056 | 0.1842 | 0/0 | 0 | 0.8133 | 0.8553 | 0.0% | 8530 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 4419 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.1563 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 3094 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.2000 | 0.1129 | 0/2 | 0 | 0.1081 | 0.8871 | 0.0% | 7443 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1176 | 0.1351 | 2/2 | 0 | 0.8593 | 0.8649 | 0.0% | 8635 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.4912 | 0.9474 | 0.0% | 2862 |

### qwen3-asr-0.6b/project-index-hotwords/raw

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3137 | 0.3034 | 1/1 | 0 | 0.7222 | 0.8069 | 0.0% | 12952 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1750 | 0.1518 | 0/0 | 0 | 0.2182 | 0.9464 | 0.0% | 10736 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1835 | 0.1414 | 0/0 | 0 | 0.4532 | 0.9293 | 0.0% | 9603 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1034 | 0.1034 | 0/0 | 0 | 0.6728 | 0.9483 | 0.0% | 11896 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3529 | 0.2712 | 0/2 | 0 | 0.0000 | 0.7881 | 0.0% | 11101 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.1463 | 0.1579 | 1/2 | 0 | 0.0267 | 0.9474 | 0.0% | 4576 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 2337 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 2208 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 2028 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 1941 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1197 | 0.0792 | 0/2 | 0 | 0.0367 | 0.9604 | 0.0% | 9705 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.6000 | 0/0 | 0 | 0.4179 | 0.6000 | 0.0% | 2772 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.3333 | 1.0000 | 0.0% | 2377 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 2907 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1579 | 0/2 | 0 | 0.0800 | 0.8947 | 0.0% | 3607 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1479 | 0.1489 | 0/0 | 0 | 0.1327 | 0.9078 | 0.0% | 11188 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.5625 | 0.5625 | 0/0 | 1 | 0.1918 | 0.5000 | 0.0% | 1495 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1053 | 0.1176 | 1/1 | 0 | 0.1818 | 0.9412 | 0.0% | 2187 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 1119 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 1280 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.3000 | 1.0000 | 0.0% | 2609 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0172 | 0.1489 | 1/1 | 0 | 0.1053 | 0.9574 | 0.0% | 5111 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0704 | 0.0164 | 0/0 | 0 | 0.9344 | 0.9836 | 0.0% | 5143 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 1421 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0739 | 0.0581 | 0/0 | 0 | 0.5734 | 0.9419 | 0.0% | 13715 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0769 | 0.0769 | 0/0 | 0 | 0.3942 | 0.9487 | 0.0% | 6933 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1444 | 0.1163 | 0/0 | 0 | 0.6196 | 0.9128 | 0.0% | 13137 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1579 | 0.1579 | 0/0 | 0 | 0.3144 | 0.8684 | 0.0% | 5488 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1747 | 0.1111 | 0/0 | 0 | 0.0714 | 0.9020 | 0.0% | 11689 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.3226 | 0.2741 | 0/0 | 0 | 0.0000 | 0.8074 | 0.0% | 13057 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1042 | 0.1042 | 0/0 | 0 | 0.0392 | 0.8958 | 0.0% | 4477 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 4515 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2340 | 0.1000 | 0/0 | 0 | 0.0847 | 0.9250 | 0.0% | 3750 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4898 | 0.9583 | 0.0% | 8586 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0182 | 0.0105 | 0/0 | 0 | 0.6116 | 0.9895 | 0.0% | 8099 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 4381 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0364 | 0.0192 | 0/0 | 0 | 0.0542 | 0.9808 | 0.0% | 4199 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0313 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 4652 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1538 | 0.0600 | 0/1 | 0 | 0.0870 | 0.9400 | 0.0% | 5083 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0275 | 0.0111 | 0/0 | 0 | 0.3298 | 0.9889 | 0.0% | 9272 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0233 | 0.0233 | 0/0 | 0 | 0.3226 | 1.0000 | 0.0% | 7530 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1818 | 0/0 | 0 | 0.0976 | 0.8636 | 0.0% | 2552 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.2710 | 0.2500 | 0/0 | 0 | 0.8000 | 0.7895 | 0.0% | 7852 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 3704 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 2557 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1294 | 0.0968 | 0/2 | 0 | 0.1333 | 0.9194 | 0.0% | 6628 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.3529 | 0.2432 | 0/2 | 0 | 0.7482 | 0.7703 | 0.0% | 7623 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.5000 | 0.8947 | 0.0% | 2536 |

### qwen3-asr-0.6b/project-index-hotwords/no-dict

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3137 | 0.3034 | 1/1 | 0 | 0.7134 | 0.7862 | 0.8% | 15165 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1500 | 0.1071 | 0/0 | 0 | 0.2212 | 0.9107 | 2.8% | 12680 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.2018 | 0.1414 | 0/0 | 0 | 0.4411 | 0.9192 | 2.1% | 11437 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1983 | 0.1983 | 0/0 | 0 | 0.6209 | 0.8190 | 0.0% | 13957 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3382 | 0.2542 | 0/2 | 0 | 0.0000 | 0.7881 | 0.0% | 13459 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0732 | 0.0789 | 1/2 | 0 | 0.0278 | 0.9474 | 0.0% | 5526 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 2761 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 2595 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0526 | 0.0526 | 0/0 | 0 | 0.0937 | 1.0000 | 5.0% | 2389 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 2217 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1453 | 0.1089 | 0/2 | 0 | 0.0396 | 0.9010 | 1.0% | 11597 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.6538 | 0.6800 | 0/0 | 0 | 0.3881 | 0.5600 | 3.4% | 3317 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.3333 | 1.0000 | 0.0% | 2753 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 3472 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3529 | 0.1842 | 0/2 | 0 | 0.0548 | 0.8421 | 0.0% | 4349 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1338 | 0.1348 | 0/0 | 0 | 0.1354 | 0.9078 | 0.0% | 13490 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.5625 | 0.5625 | 0/0 | 1 | 0.1918 | 0.5000 | 0.0% | 1733 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1053 | 0.1176 | 1/1 | 0 | 0.1818 | 0.9412 | 0.0% | 2560 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 1271 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 1472 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.3000 | 1.0000 | 0.0% | 3214 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.0857 | 0.9574 | 2.2% | 6092 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0704 | 0.0164 | 0/0 | 0 | 0.9344 | 0.9836 | 0.0% | 6229 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 1638 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.1591 | 0.1512 | 0/0 | 0 | 0.5654 | 0.8953 | 0.6% | 16540 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.3965 | 0.9359 | 0.0% | 8184 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1722 | 0.1453 | 0/0 | 0 | 0.6189 | 0.8837 | 0.0% | 15840 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1711 | 0.1711 | 0/0 | 0 | 0.3254 | 0.8553 | 0.0% | 6376 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1867 | 0.1242 | 0/0 | 0 | 0.0702 | 0.9020 | 0.0% | 14155 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.3613 | 0.2741 | 0/0 | 0 | 0.0000 | 0.7630 | 2.3% | 15206 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.3333 | 0.3333 | 0/0 | 0 | 0.0435 | 0.7500 | 7.1% | 5261 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.2698 | 0.1837 | 0/0 | 0 | 0.7407 | 0.8571 | 0.0% | 5401 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2553 | 0.1250 | 0/0 | 0 | 0.1026 | 0.9250 | 0.0% | 4431 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0857 | 0.0625 | 0/0 | 0 | 0.4898 | 0.9479 | 0.0% | 10348 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.1455 | 0.1579 | 0/0 | 0 | 0.6000 | 0.8632 | 0.0% | 9609 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1613 | 0.1321 | 0/0 | 0 | 0.0526 | 0.9057 | 0.0% | 5312 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0527 | 0.9615 | 0.0% | 5004 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0313 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 5495 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1538 | 0.0600 | 0/1 | 0 | 0.0870 | 0.9400 | 0.0% | 6147 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0367 | 0.0222 | 0/0 | 0 | 0.3209 | 0.9778 | 0.0% | 11027 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0233 | 0.0233 | 0/0 | 0 | 0.3060 | 0.9767 | 1.2% | 8872 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1818 | 0/0 | 0 | 0.0976 | 0.8636 | 0.0% | 3005 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.2710 | 0.2500 | 0/0 | 0 | 0.8108 | 0.7895 | 0.0% | 9400 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 4490 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 3058 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1294 | 0.0968 | 0/2 | 0 | 0.1333 | 0.9194 | 0.0% | 8036 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.3039 | 0.2162 | 2/2 | 0 | 0.7794 | 0.7838 | 2.9% | 9210 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.5000 | 0.8947 | 0.0% | 2970 |

### qwen3-asr-0.6b/project-index-hotwords/project-index

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3007 | 0.2897 | 1/1 | 0 | 0.7089 | 0.7862 | 0.8% | 16087 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1417 | 0.0982 | 0/0 | 0 | 0.2201 | 0.9196 | 2.8% | 12847 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1376 | 0.0909 | 0/0 | 0 | 0.4550 | 0.9394 | 0.0% | 11505 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1983 | 0.1983 | 0/0 | 0 | 0.6209 | 0.8190 | 0.0% | 14037 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3382 | 0.2542 | 0/2 | 0 | 0.0000 | 0.7881 | 0.0% | 13378 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0732 | 0.0789 | 1/2 | 0 | 0.0278 | 0.9474 | 0.0% | 5449 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 2740 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 2636 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 2390 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 2251 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1453 | 0.1089 | 0/2 | 0 | 0.0396 | 0.9010 | 1.0% | 11668 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.6154 | 0.6400 | 0/0 | 0 | 0.3939 | 0.5600 | 0.0% | 3357 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.3333 | 1.0000 | 0.0% | 2882 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 3537 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1579 | 0/2 | 0 | 0.0800 | 0.8947 | 0.0% | 4416 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1268 | 0.1277 | 0/0 | 0 | 0.1347 | 0.9078 | 0.0% | 13594 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.5625 | 0.5625 | 0/0 | 1 | 0.1918 | 0.5000 | 0.0% | 1732 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1053 | 0.1176 | 1/1 | 0 | 0.1818 | 0.9412 | 0.0% | 2601 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 1254 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 1475 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.3000 | 1.0000 | 0.0% | 3227 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1127 | 1.0000 | 0.0% | 6162 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0704 | 0.0164 | 0/0 | 0 | 0.9344 | 0.9836 | 0.0% | 6332 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 1650 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.1136 | 0.0988 | 0/0 | 0 | 0.5681 | 0.9128 | 0.0% | 16943 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.3965 | 0.9359 | 0.0% | 8425 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1444 | 0.1105 | 0/0 | 0 | 0.6228 | 0.9128 | 0.0% | 16068 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1579 | 0.1579 | 0/0 | 0 | 0.3243 | 0.8684 | 0.0% | 6654 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1747 | 0.1111 | 0/0 | 0 | 0.0710 | 0.9020 | 0.0% | 14243 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.3161 | 0.2296 | 0/0 | 0 | 0.0000 | 0.7926 | 1.5% | 15338 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.3333 | 0.3333 | 0/0 | 0 | 0.0435 | 0.7500 | 7.1% | 5282 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 5485 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2553 | 0.1250 | 0/0 | 0 | 0.1026 | 0.9250 | 0.0% | 4562 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0857 | 0.0625 | 0/0 | 0 | 0.4796 | 0.9479 | 1.0% | 10421 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.1545 | 0.1684 | 0/0 | 0 | 0.6026 | 0.8526 | 0.0% | 9669 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 5387 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0527 | 0.9615 | 0.0% | 5088 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0313 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 5599 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1538 | 0.0600 | 0/1 | 0 | 0.0870 | 0.9400 | 0.0% | 6173 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0367 | 0.0222 | 0/0 | 0 | 0.3209 | 0.9778 | 0.0% | 11139 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0233 | 0.0233 | 0/0 | 0 | 0.3060 | 0.9767 | 1.2% | 8981 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1818 | 0/0 | 0 | 0.0976 | 0.8636 | 0.0% | 3053 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.2710 | 0.2500 | 0/0 | 0 | 0.8108 | 0.7895 | 0.0% | 9672 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 4489 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 3073 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1294 | 0.0968 | 0/2 | 0 | 0.1333 | 0.9194 | 0.0% | 8098 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.3627 | 0.2568 | 0/2 | 0 | 0.7445 | 0.7432 | 1.4% | 9263 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.5000 | 0.8947 | 0.0% | 2947 |

### qwen3-asr-0.6b/project-index-hotwords/oracle

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.2941 | 0.2828 | 1/1 | 0 | 0.7129 | 0.7931 | 0.7% | 15585 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1417 | 0.0982 | 0/0 | 0 | 0.2201 | 0.9196 | 0.9% | 12782 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1376 | 0.0909 | 0/0 | 0 | 0.4589 | 0.9293 | 0.0% | 11586 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1466 | 0.1466 | 0/0 | 0 | 0.6495 | 0.8707 | 0.0% | 13963 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3382 | 0.2542 | 0/2 | 0 | 0.0000 | 0.7881 | 0.0% | 13187 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0732 | 0.0789 | 1/2 | 0 | 0.0278 | 0.9474 | 0.0% | 5420 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 2720 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 2587 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 2316 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 2228 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1111 | 0.0693 | 0/2 | 0 | 0.0388 | 0.9307 | 1.0% | 11534 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.6154 | 0.6400 | 0/0 | 0 | 0.3939 | 0.5600 | 0.0% | 3247 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.3333 | 1.0000 | 0.0% | 2786 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 3496 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1579 | 0/2 | 0 | 0.0800 | 0.8947 | 0.0% | 4396 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1268 | 0.1277 | 0/0 | 0 | 0.1347 | 0.9078 | 0.0% | 13837 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.5625 | 0.5625 | 0/0 | 1 | 0.1918 | 0.5000 | 0.0% | 1741 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1053 | 0.1176 | 1/1 | 0 | 0.1818 | 0.9412 | 0.0% | 2602 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 1255 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 1477 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.3000 | 1.0000 | 0.0% | 3228 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1127 | 1.0000 | 0.0% | 6090 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0704 | 0.0164 | 0/0 | 0 | 0.9344 | 0.9836 | 0.0% | 6260 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 1643 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0966 | 0.0872 | 0/0 | 0 | 0.5694 | 0.9186 | 0.6% | 16674 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0513 | 0.0513 | 0/0 | 0 | 0.3953 | 0.9487 | 0.0% | 8457 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1444 | 0.1105 | 0/0 | 0 | 0.6228 | 0.9128 | 0.0% | 15948 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1447 | 0.1447 | 0/0 | 0 | 0.3154 | 0.8684 | 0.0% | 6575 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1747 | 0.1111 | 0/0 | 0 | 0.0710 | 0.9020 | 0.0% | 14273 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.3161 | 0.2296 | 0/0 | 0 | 0.0000 | 0.7926 | 1.5% | 15411 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.3333 | 0.3333 | 0/0 | 0 | 0.0435 | 0.7500 | 7.1% | 5326 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 5497 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2553 | 0.1250 | 0/0 | 0 | 0.1026 | 0.9250 | 0.0% | 4558 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0857 | 0.0625 | 0/0 | 0 | 0.4898 | 0.9479 | 0.0% | 10457 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.2091 | 0.2316 | 0/0 | 0 | 0.5520 | 0.7684 | 0.0% | 9540 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 5305 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0527 | 0.9615 | 0.0% | 5035 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0313 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 5627 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1538 | 0.0600 | 0/1 | 0 | 0.0870 | 0.9400 | 0.0% | 6275 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0367 | 0.0222 | 0/0 | 0 | 0.3209 | 0.9778 | 0.0% | 11129 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0233 | 0.0233 | 0/0 | 0 | 0.3060 | 0.9767 | 1.2% | 9017 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1818 | 0/0 | 0 | 0.0976 | 0.8636 | 0.0% | 3009 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.3084 | 0.2500 | 0/0 | 0 | 0.8378 | 0.7895 | 0.0% | 9618 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 4437 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 3066 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1294 | 0.0968 | 0/2 | 0 | 0.1333 | 0.9194 | 0.0% | 8000 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.3529 | 0.2432 | 0/2 | 0 | 0.7445 | 0.7568 | 0.0% | 9262 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.5091 | 0.8947 | 0.0% | 2909 |

### qwen3-asr-0.6b/oracle-hotwords/raw

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3137 | 0.3034 | 1/1 | 0 | 0.7222 | 0.8069 | 0.0% | 13807 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1750 | 0.1518 | 0/0 | 0 | 0.2182 | 0.9464 | 0.0% | 11722 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.2018 | 0.1616 | 0/0 | 0 | 0.4433 | 0.9091 | 0.0% | 12148 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1034 | 0.1034 | 0/0 | 0 | 0.6728 | 0.9483 | 0.0% | 12106 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3382 | 0.2542 | 0/2 | 0 | 0.0000 | 0.7797 | 0.0% | 11469 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0976 | 0.1053 | 1/2 | 0 | 0.0270 | 0.9737 | 0.0% | 4734 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 2037 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 2291 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 2162 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 2045 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1197 | 0.0792 | 0/2 | 0 | 0.0367 | 0.9604 | 0.0% | 10555 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.6000 | 0/0 | 0 | 0.4179 | 0.6000 | 0.0% | 3698 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.3333 | 1.0000 | 0.0% | 2768 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 3026 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1579 | 0/2 | 0 | 0.0800 | 0.8947 | 0.0% | 4054 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1479 | 0.1489 | 0/0 | 0 | 0.1327 | 0.9078 | 0.0% | 13289 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.6250 | 0.6250 | 0/0 | 1 | 0.1772 | 0.5000 | 0.0% | 2172 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1053 | 0.1176 | 1/1 | 0 | 0.1818 | 0.9412 | 0.0% | 15868 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 961 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 1405 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.3000 | 1.0000 | 0.0% | 2520 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0172 | 0.0213 | 1/1 | 0 | 0.1111 | 1.0000 | 0.0% | 4641 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.1127 | 0.0820 | 0/0 | 0 | 0.8871 | 0.9508 | 0.0% | 5744 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2054 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0852 | 0.0698 | 0/0 | 0 | 0.5780 | 0.9302 | 0.0% | 14596 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0769 | 0.0769 | 0/0 | 0 | 0.3942 | 0.9487 | 0.0% | 7577 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1389 | 0.1105 | 0/0 | 0 | 0.6263 | 0.9244 | 0.0% | 13767 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1579 | 0.1579 | 0/0 | 0 | 0.3144 | 0.8684 | 0.0% | 5960 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1747 | 0.1176 | 0/0 | 0 | 0.0702 | 0.8954 | 0.0% | 12955 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2968 | 0.2370 | 0/0 | 0 | 0.0000 | 0.8296 | 0.0% | 15300 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1042 | 0.1042 | 0/0 | 0 | 0.0392 | 0.8958 | 0.0% | 4575 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 4452 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2340 | 0.1000 | 0/0 | 0 | 0.0847 | 0.9250 | 0.0% | 3885 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0667 | 0.0417 | 0/0 | 0 | 0.5000 | 0.9688 | 0.0% | 9305 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0182 | 0.0105 | 0/0 | 0 | 0.6116 | 0.9895 | 0.0% | 8401 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 4492 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0364 | 0.0192 | 0/0 | 0 | 0.0542 | 0.9808 | 0.0% | 4781 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0313 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 4704 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1538 | 0.1000 | 0/1 | 0 | 0.0862 | 0.9200 | 0.0% | 6241 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0367 | 0.0222 | 0/0 | 0 | 0.3280 | 0.9889 | 0.0% | 8835 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3118 | 0.9884 | 0.0% | 7070 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 2257 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.3178 | 0.2105 | 0/0 | 0 | 0.8243 | 0.8026 | 0.0% | 6787 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 4035 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 2549 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.0941 | 0.0968 | 0/2 | 0 | 0.1067 | 0.9194 | 0.0% | 7041 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.3431 | 0.2297 | 0/2 | 0 | 0.7482 | 0.7838 | 0.0% | 7533 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.4912 | 0.9474 | 0.0% | 2095 |

### qwen3-asr-0.6b/oracle-hotwords/no-dict

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3137 | 0.3034 | 1/1 | 0 | 0.7134 | 0.7862 | 0.8% | 16048 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1500 | 0.1071 | 0/0 | 0 | 0.2212 | 0.9107 | 0.9% | 13608 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1835 | 0.1313 | 0/0 | 0 | 0.4389 | 0.9192 | 2.0% | 13981 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1983 | 0.1983 | 0/0 | 0 | 0.6209 | 0.8190 | 0.0% | 14146 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3309 | 0.2458 | 0/2 | 0 | 0.0000 | 0.7797 | 0.0% | 13799 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 5609 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 2441 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 2705 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0526 | 0.0526 | 0/0 | 0 | 0.0937 | 1.0000 | 5.0% | 2515 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 2358 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1453 | 0.1089 | 0/2 | 0 | 0.0396 | 0.9010 | 1.0% | 12452 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.6538 | 0.6800 | 0/0 | 0 | 0.3881 | 0.5600 | 3.4% | 4245 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.3333 | 1.0000 | 0.0% | 3205 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 3602 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3529 | 0.1842 | 0/2 | 0 | 0.0548 | 0.8421 | 0.0% | 4786 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1479 | 0.1489 | 0/0 | 0 | 0.1368 | 0.8865 | 1.4% | 15606 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.6250 | 0.6250 | 0/0 | 1 | 0.1772 | 0.5000 | 0.0% | 2599 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1053 | 0.1176 | 1/1 | 0 | 0.1818 | 0.9412 | 0.0% | 16366 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 1146 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 1659 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0938 | 0.1429 | 1/1 | 0 | 0.3306 | 0.9524 | 0.0% | 3006 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.0857 | 0.9574 | 2.2% | 5622 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.1127 | 0.0820 | 0/0 | 0 | 0.8871 | 0.9508 | 0.0% | 6901 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2254 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.1648 | 0.1628 | 0/0 | 0 | 0.5688 | 0.8837 | 0.6% | 17666 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.3965 | 0.9359 | 0.0% | 8843 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1611 | 0.1337 | 0/0 | 0 | 0.6292 | 0.8953 | 0.0% | 16100 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1711 | 0.1711 | 0/0 | 0 | 0.3254 | 0.8553 | 0.0% | 6845 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1747 | 0.1111 | 0/0 | 0 | 0.0710 | 0.8954 | 0.7% | 15274 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2903 | 0.2074 | 0/0 | 0 | 0.0000 | 0.8222 | 1.5% | 17367 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.3333 | 0.3333 | 0/0 | 0 | 0.0435 | 0.7500 | 7.1% | 5392 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.2698 | 0.1837 | 0/0 | 0 | 0.7407 | 0.8571 | 0.0% | 5261 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2553 | 0.1250 | 0/0 | 0 | 0.1026 | 0.9250 | 0.0% | 4661 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.5026 | 0.9583 | 0.0% | 11157 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.1455 | 0.1579 | 0/0 | 0 | 0.6000 | 0.8632 | 0.0% | 9985 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1613 | 0.1321 | 0/0 | 0 | 0.0526 | 0.9057 | 0.0% | 5481 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0527 | 0.9615 | 0.0% | 5590 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0313 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 5549 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1538 | 0.1000 | 0/1 | 0 | 0.0862 | 0.9200 | 0.0% | 7264 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0459 | 0.0333 | 0/0 | 0 | 0.3191 | 0.9778 | 0.0% | 10636 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0233 | 0.0233 | 0/0 | 0 | 0.3060 | 0.9767 | 1.2% | 8384 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 2661 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.3178 | 0.2105 | 0/0 | 0 | 0.8356 | 0.8026 | 6.9% | 8291 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 4848 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 3043 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.0941 | 0.0968 | 0/2 | 0 | 0.1067 | 0.9194 | 0.0% | 8852 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.3235 | 0.2432 | 2/2 | 0 | 0.7879 | 0.7568 | 0.0% | 18797 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.4912 | 0.9474 | 0.0% | 2465 |

### qwen3-asr-0.6b/oracle-hotwords/project-index

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.2941 | 0.2828 | 1/1 | 0 | 0.7129 | 0.7931 | 0.7% | 16851 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1417 | 0.0982 | 0/0 | 0 | 0.2201 | 0.9196 | 0.9% | 13716 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1560 | 0.1111 | 0/0 | 0 | 0.4450 | 0.9192 | 0.0% | 14080 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1983 | 0.1983 | 0/0 | 0 | 0.6209 | 0.8190 | 0.0% | 14152 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3235 | 0.2373 | 0/2 | 0 | 0.0000 | 0.7966 | 0.0% | 13708 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 5603 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 2408 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 2707 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 2510 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 2397 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1453 | 0.1089 | 0/2 | 0 | 0.0396 | 0.9010 | 1.0% | 12550 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.6154 | 0.6400 | 0/0 | 0 | 0.3939 | 0.5600 | 0.0% | 4381 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.3333 | 1.0000 | 0.0% | 3243 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 3709 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1579 | 0/2 | 0 | 0.0800 | 0.8947 | 0.0% | 14044 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1268 | 0.1277 | 0/0 | 0 | 0.1347 | 0.9078 | 0.0% | 16288 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.6250 | 0.6250 | 0/0 | 1 | 0.1772 | 0.5000 | 0.0% | 2544 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1053 | 0.1176 | 1/1 | 0 | 0.1818 | 0.9412 | 0.0% | 16260 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 1085 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 1593 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.3000 | 1.0000 | 0.0% | 3090 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1127 | 1.0000 | 0.0% | 5544 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.1127 | 0.0820 | 0/0 | 0 | 0.8871 | 0.9508 | 0.0% | 6865 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2257 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.1193 | 0.1163 | 0/0 | 0 | 0.5694 | 0.8953 | 0.6% | 17509 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.3965 | 0.9359 | 0.0% | 9066 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1389 | 0.1047 | 0/0 | 0 | 0.6294 | 0.9244 | 0.0% | 16581 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1579 | 0.1579 | 0/0 | 0 | 0.3243 | 0.8684 | 0.0% | 7183 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1747 | 0.1111 | 0/0 | 0 | 0.0710 | 0.8954 | 0.7% | 15571 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2903 | 0.2074 | 0/0 | 0 | 0.0000 | 0.8222 | 1.5% | 17520 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.3333 | 0.3333 | 0/0 | 0 | 0.0435 | 0.7500 | 7.1% | 5361 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 5421 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2553 | 0.1250 | 0/0 | 0 | 0.1026 | 0.9250 | 0.0% | 4656 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.5026 | 0.9583 | 0.0% | 11114 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.1545 | 0.1684 | 0/0 | 0 | 0.6026 | 0.8526 | 0.0% | 9995 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 5417 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0527 | 0.9615 | 0.0% | 5633 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0313 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 5639 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1385 | 0.0800 | 0/1 | 0 | 0.0862 | 0.9400 | 0.0% | 7365 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0459 | 0.0333 | 0/0 | 0 | 0.3191 | 0.9778 | 0.0% | 10713 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0465 | 0.0465 | 0/0 | 0 | 0.3027 | 0.9767 | 2.3% | 8635 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 2736 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.3084 | 0.1974 | 0/0 | 0 | 0.8356 | 0.8026 | 0.0% | 8252 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 4771 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 3084 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.0941 | 0.0968 | 0/2 | 0 | 0.1067 | 0.9194 | 0.0% | 8542 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.3627 | 0.2568 | 0/2 | 0 | 0.7556 | 0.7432 | 0.0% | 9032 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.4912 | 0.9474 | 0.0% | 2489 |

### qwen3-asr-0.6b/oracle-hotwords/oracle

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.2941 | 0.2828 | 1/1 | 0 | 0.7129 | 0.7931 | 0.7% | 16035 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.1417 | 0.0982 | 0/0 | 0 | 0.2201 | 0.9196 | 0.9% | 13822 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1560 | 0.1111 | 0/0 | 0 | 0.4489 | 0.9091 | 0.0% | 14107 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1466 | 0.1466 | 0/0 | 0 | 0.6495 | 0.8707 | 0.0% | 14337 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.3235 | 0.2373 | 0/2 | 0 | 0.0000 | 0.7966 | 0.0% | 13807 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 5657 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 2471 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0952 | 0.0952 | 0/0 | 0 | 0.0000 | 0.9048 | 0.0% | 2692 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 2521 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 2377 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1111 | 0.0693 | 0/2 | 0 | 0.0388 | 0.9307 | 1.0% | 12540 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.6154 | 0.6400 | 0/0 | 0 | 0.3939 | 0.5600 | 0.0% | 4179 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.3333 | 1.0000 | 0.0% | 3214 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 3626 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1579 | 0/2 | 0 | 0.0800 | 0.8947 | 0.0% | 4759 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1268 | 0.1277 | 0/0 | 0 | 0.1347 | 0.9078 | 0.0% | 15817 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.6250 | 0.6250 | 0/0 | 1 | 0.1772 | 0.5000 | 0.0% | 2586 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1053 | 0.1176 | 1/1 | 0 | 0.1818 | 0.9412 | 0.0% | 16283 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 1091 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 1573 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.3000 | 1.0000 | 0.0% | 3094 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1127 | 1.0000 | 0.0% | 5543 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.1127 | 0.0820 | 0/0 | 0 | 0.8871 | 0.9508 | 0.0% | 6886 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2257 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0852 | 0.0698 | 0/0 | 0 | 0.5780 | 0.9302 | 0.0% | 17725 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0513 | 0.0513 | 0/0 | 0 | 0.3953 | 0.9487 | 0.0% | 9119 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1389 | 0.1047 | 0/0 | 0 | 0.6294 | 0.9244 | 0.0% | 16580 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1447 | 0.1447 | 0/0 | 0 | 0.3154 | 0.8684 | 0.0% | 7150 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.1747 | 0.1111 | 0/0 | 0 | 0.0710 | 0.8954 | 0.7% | 15512 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2903 | 0.2074 | 0/0 | 0 | 0.0000 | 0.8222 | 1.5% | 17667 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.3333 | 0.3333 | 0/0 | 0 | 0.0435 | 0.7500 | 7.1% | 5371 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1587 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 5448 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2553 | 0.1250 | 0/0 | 0 | 0.1026 | 0.9250 | 0.0% | 4705 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0667 | 0.0417 | 0/0 | 0 | 0.5000 | 0.9688 | 0.0% | 11226 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.2091 | 0.2316 | 0/0 | 0 | 0.5520 | 0.7684 | 0.0% | 9853 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1290 | 0.0943 | 0/0 | 0 | 0.0496 | 0.9057 | 0.0% | 5421 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0527 | 0.9615 | 0.0% | 5678 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0313 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 5621 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1385 | 0.0800 | 0/1 | 0 | 0.0862 | 0.9400 | 0.0% | 7319 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.0459 | 0.0333 | 0/0 | 0 | 0.3191 | 0.9778 | 0.0% | 10650 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0233 | 0.0233 | 0/0 | 0 | 0.3060 | 0.9767 | 0.0% | 8558 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1818 | 0.1364 | 0/0 | 0 | 0.1000 | 0.8636 | 0.0% | 2737 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.3178 | 0.2105 | 0/0 | 0 | 0.8356 | 0.8026 | 0.0% | 8316 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 4787 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 3086 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.0941 | 0.0968 | 0/2 | 0 | 0.1067 | 0.9194 | 0.0% | 8627 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.3627 | 0.2568 | 0/2 | 0 | 0.7556 | 0.7432 | 0.0% | 9035 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.4912 | 0.9474 | 0.0% | 2442 |

### moss-transcribe-diarize-0.9b/no-context/raw

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3007 | 0.2897 | 1/1 | 0 | 0.7327 | 0.8138 | 0.0% | 22182 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0667 | 0.0982 | 0/0 | 0 | 0.2202 | 0.9732 | 0.0% | 16089 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.2018 | 0.1212 | 0/0 | 0 | 0.4455 | 0.9293 | 0.0% | 15008 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0690 | 0.0690 | 0/0 | 0 | 0.6770 | 0.9655 | 0.0% | 19865 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2353 | 0.1864 | 1/2 | 0 | 0.0000 | 0.8729 | 0.0% | 23810 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0976 | 0.1053 | 1/2 | 0 | 0.0270 | 0.9737 | 0.0% | 12575 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 3582 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 5413 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 3403 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.2222 | 0.1667 | 0/2 | 0 | 0.0000 | 0.8333 | 0.0% | 3500 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.2051 | 0.0792 | 0/2 | 0 | 0.0367 | 0.9604 | 0.0% | 24428 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5000 | 0.4800 | 0/0 | 0 | 0.3582 | 0.6800 | 0.0% | 10553 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 5038 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 6996 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1053 | 0/2 | 0 | 0.0822 | 0.8947 | 0.0% | 10424 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1620 | 0.1560 | 0/0 | 0 | 0.1320 | 0.9078 | 0.0% | 40368 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.6250 | 0.6250 | 0/0 | 1 | 0.1690 | 0.4375 | 0.0% | 4375 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1579 | 0.1176 | 0/1 | 0 | 0.1818 | 0.9412 | 0.0% | 7320 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 2.2500 | 1.7500 | 0/0 | 1 | 0.0000 | 0.2500 | 0.0% | 6875 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 4656 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.0476 | 1/1 | 0 | 0.2833 | 0.9524 | 0.0% | 14186 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0517 | 0.0638 | 1/1 | 0 | 0.1096 | 0.9787 | 0.0% | 20863 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0423 | 0.0820 | 0/0 | 0 | 0.9280 | 0.9672 | 0.0% | 15421 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2572 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0682 | 0.0523 | 0/0 | 0 | 0.5479 | 0.9535 | 0.0% | 37812 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0769 | 0.0769 | 0/0 | 0 | 0.3953 | 0.9487 | 0.0% | 23826 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1056 | 0.0640 | 0/0 | 0 | 0.6402 | 0.9651 | 0.0% | 42512 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3333 | 0.8816 | 0.0% | 17360 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0702 | 0.9346 | 0.0% | 55775 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1742 | 0.1630 | 0/0 | 0 | 0.0000 | 0.8815 | 0.0% | 28761 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1458 | 0.1458 | 0/0 | 0 | 0.0385 | 0.8750 | 0.0% | 10842 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.2857 | 0.0816 | 0/0 | 0 | 0.7611 | 0.9184 | 0.0% | 7532 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.1915 | 0.1500 | 0/0 | 0 | 0.1000 | 0.9500 | 0.0% | 6430 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0667 | 0.0417 | 0/0 | 0 | 0.4821 | 0.9583 | 0.0% | 15954 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0455 | 0.0526 | 0/0 | 0 | 0.5785 | 0.9474 | 0.0% | 18081 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1774 | 0.1509 | 0/0 | 0 | 0.0481 | 0.8679 | 0.0% | 8665 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0542 | 0.9615 | 0.0% | 10381 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 8034 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2000 | 0.0600 | 0/1 | 0 | 0.1034 | 0.9400 | 0.0% | 9635 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.2936 | 0.1667 | 0/0 | 0 | 0.2660 | 0.8444 | 0.0% | 16781 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3243 | 0.9884 | 0.0% | 12121 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.0909 | 0.0909 | 0/0 | 0 | 0.1000 | 0.9091 | 0.0% | 3231 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.2150 | 0.1447 | 0/0 | 0 | 0.8784 | 0.8553 | 0.0% | 11692 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 6281 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.1875 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 4575 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1647 | 0.1452 | 1/2 | 0 | 0.1039 | 0.9032 | 0.0% | 9301 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1275 | 0.1081 | 2/2 | 0 | 0.8652 | 0.9054 | 0.0% | 24897 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.3929 | 0.2632 | 0/0 | 1 | 0.4333 | 0.8947 | 0.0% | 2907 |

### moss-transcribe-diarize-0.9b/no-context/no-dict

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.2810 | 0.2690 | 1/1 | 0 | 0.7301 | 0.8069 | 0.0% | 24836 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0667 | 0.0714 | 0/0 | 0 | 0.2201 | 0.9464 | 0.0% | 18166 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1651 | 0.0909 | 0/0 | 0 | 0.4433 | 0.9192 | 0.0% | 16995 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0690 | 0.0690 | 0/0 | 0 | 0.6688 | 0.9310 | 0.0% | 22120 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2059 | 0.1525 | 1/2 | 0 | 0.0000 | 0.8814 | 0.0% | 26536 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 13462 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 4022 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 5869 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0526 | 0.0526 | 0/0 | 0 | 0.0937 | 1.0000 | 5.0% | 3791 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.2222 | 0.1667 | 0/2 | 0 | 0.0000 | 0.8333 | 0.0% | 3776 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.2393 | 0.1188 | 0/2 | 0 | 0.0408 | 0.8812 | 0.0% | 26444 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5000 | 0.4800 | 0/0 | 0 | 0.3529 | 0.7200 | 0.0% | 11197 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 5496 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 7606 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3529 | 0.1579 | 0/2 | 0 | 0.0563 | 0.8421 | 0.0% | 11242 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1761 | 0.1702 | 0/0 | 0 | 0.1376 | 0.8652 | 2.2% | 42896 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.6250 | 0.6250 | 0/0 | 1 | 0.1690 | 0.4375 | 0.0% | 4598 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1579 | 0.1176 | 0/1 | 0 | 0.1818 | 0.9412 | 0.0% | 7667 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.7500 | 0.7500 | 0/0 | 0 | 0.0000 | 0.2500 | 0.0% | 7128 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 4892 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.1250 | 0.1905 | 1/1 | 0 | 0.3167 | 0.9048 | 0.0% | 14881 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1111 | 0.9787 | 2.1% | 21818 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0704 | 0.0656 | 0/0 | 0 | 0.9180 | 0.9344 | 4.9% | 16625 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2766 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0852 | 0.0698 | 0/0 | 0 | 0.5438 | 0.9360 | 0.0% | 40703 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.3918 | 0.9359 | 0.0% | 25301 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1111 | 0.0698 | 0/0 | 0 | 0.6480 | 0.9302 | 0.0% | 45639 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3278 | 0.8684 | 0.0% | 18694 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0710 | 0.9346 | 0.0% | 58635 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2000 | 0.1852 | 0/0 | 0 | 0.0000 | 0.8593 | 1.5% | 31327 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.2083 | 0.2083 | 0/0 | 0 | 0.0385 | 0.8333 | 6.3% | 11845 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.2857 | 0.0816 | 0/0 | 0 | 0.7611 | 0.9184 | 0.0% | 8503 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2128 | 0.1750 | 0/0 | 0 | 0.1176 | 0.9500 | 0.0% | 7240 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9583 | 1.0% | 17769 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.1000 | 0.1158 | 0/0 | 0 | 0.5714 | 0.9053 | 0.0% | 19850 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1774 | 0.1509 | 0/0 | 0 | 0.0481 | 0.8679 | 0.0% | 9642 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0909 | 0.0769 | 0/0 | 0 | 0.0512 | 0.9231 | 0.0% | 11188 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 8981 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2000 | 0.0600 | 0/1 | 0 | 0.1034 | 0.9400 | 0.0% | 10786 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.3211 | 0.1889 | 0/0 | 0 | 0.2595 | 0.8111 | 0.0% | 18485 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3077 | 0.9651 | 1.2% | 13673 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.0909 | 0.0909 | 0/0 | 0 | 0.1000 | 0.9091 | 0.0% | 3717 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.2243 | 0.1579 | 0/0 | 0 | 0.8966 | 0.8553 | 0.0% | 13238 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 7069 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.1875 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 5055 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1529 | 0.1290 | 1/2 | 0 | 0.1053 | 0.9032 | 0.0% | 10713 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1373 | 0.1216 | 2/2 | 0 | 0.8633 | 0.8784 | 1.4% | 26521 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.4643 | 0.3684 | 0/0 | 1 | 0.4483 | 0.7895 | 0.0% | 3379 |

### moss-transcribe-diarize-0.9b/no-context/project-index

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.2745 | 0.2621 | 1/1 | 0 | 0.7339 | 0.8138 | 0.0% | 25671 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0583 | 0.0625 | 0/0 | 0 | 0.2190 | 0.9554 | 0.0% | 18282 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1835 | 0.1111 | 0/0 | 0 | 0.4394 | 0.9091 | 0.0% | 17024 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0690 | 0.0690 | 0/0 | 0 | 0.6688 | 0.9310 | 0.0% | 22253 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2059 | 0.1525 | 1/2 | 0 | 0.0000 | 0.8729 | 0.0% | 26436 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 13469 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 4018 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 5896 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 3751 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.2222 | 0.1667 | 0/2 | 0 | 0.0000 | 0.8333 | 0.0% | 3859 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1795 | 0.0495 | 0/2 | 0 | 0.0385 | 0.9505 | 0.0% | 26650 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5000 | 0.4800 | 0/0 | 0 | 0.3582 | 0.6800 | 0.0% | 11112 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 5548 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 7664 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1053 | 0/2 | 0 | 0.0822 | 0.8947 | 0.0% | 11319 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1408 | 0.1348 | 0/0 | 0 | 0.1327 | 0.9078 | 0.0% | 43342 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.6250 | 0.6250 | 0/0 | 1 | 0.1690 | 0.4375 | 0.0% | 4630 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1579 | 0.1176 | 0/1 | 0 | 0.1818 | 0.9412 | 0.0% | 7760 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 2.2500 | 1.7500 | 0/0 | 1 | 0.0000 | 0.2500 | 0.0% | 7501 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 4887 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.0476 | 1/1 | 0 | 0.2857 | 0.9524 | 0.0% | 14934 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1111 | 0.9787 | 0.0% | 21972 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0423 | 0.0328 | 0/0 | 0 | 0.9508 | 0.9672 | 1.6% | 16774 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2816 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0852 | 0.0698 | 0/0 | 0 | 0.5425 | 0.9360 | 0.0% | 41082 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.3965 | 0.9487 | 0.0% | 25723 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1111 | 0.0698 | 0/0 | 0 | 0.6480 | 0.9302 | 0.0% | 46172 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3278 | 0.8684 | 0.0% | 18849 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0710 | 0.9346 | 0.0% | 58838 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1871 | 0.1704 | 0/0 | 0 | 0.0000 | 0.8741 | 1.5% | 31767 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.2083 | 0.2083 | 0/0 | 0 | 0.0385 | 0.8333 | 6.3% | 11995 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.2857 | 0.0816 | 0/0 | 0 | 0.7611 | 0.9184 | 0.0% | 8580 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2128 | 0.1750 | 0/0 | 0 | 0.1176 | 0.9500 | 0.0% | 7394 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9583 | 1.0% | 18180 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0455 | 0.0526 | 0/0 | 0 | 0.5785 | 0.9474 | 0.0% | 20510 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1774 | 0.1509 | 0/0 | 0 | 0.0482 | 0.8679 | 0.0% | 9815 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0909 | 0.0769 | 0/0 | 0 | 0.0512 | 0.9231 | 0.0% | 11331 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 1.8% | 9226 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2000 | 0.0600 | 0/1 | 0 | 0.1034 | 0.9400 | 0.0% | 11861 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.2936 | 0.1556 | 0/0 | 0 | 0.2674 | 0.8444 | 0.0% | 19880 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0465 | 0.0465 | 0/0 | 0 | 0.3169 | 0.9767 | 1.2% | 13989 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.0909 | 0.0909 | 0/0 | 0 | 0.1000 | 0.9091 | 0.0% | 3751 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.2243 | 0.1579 | 0/0 | 0 | 0.8904 | 0.8553 | 0.0% | 13387 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 7099 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.1875 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 5166 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1529 | 0.1290 | 1/2 | 0 | 0.1053 | 0.9032 | 0.0% | 10837 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1373 | 0.1216 | 2/2 | 0 | 0.8633 | 0.8784 | 1.4% | 26803 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.3571 | 0.1053 | 0/0 | 0 | 0.4561 | 0.8947 | 0.0% | 3449 |

### moss-transcribe-diarize-0.9b/no-context/oracle

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.2680 | 0.2552 | 1/1 | 0 | 0.7378 | 0.8207 | 0.0% | 25645 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0417 | 0.0446 | 0/0 | 0 | 0.2358 | 0.9732 | 0.0% | 18646 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1835 | 0.1111 | 0/0 | 0 | 0.4394 | 0.9091 | 0.0% | 17212 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0690 | 0.0690 | 0/0 | 0 | 0.6688 | 0.9310 | 0.0% | 22473 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.2059 | 0.1525 | 1/2 | 0 | 0.0000 | 0.8729 | 0.0% | 26527 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 13717 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 4145 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 6021 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 3857 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.2222 | 0.1667 | 0/2 | 0 | 0.0000 | 0.8333 | 0.0% | 3870 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.1795 | 0.0495 | 0/2 | 0 | 0.0385 | 0.9505 | 0.0% | 26968 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5000 | 0.4800 | 0/0 | 0 | 0.3582 | 0.6800 | 0.0% | 11234 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 5634 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 7730 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1053 | 0/2 | 0 | 0.0822 | 0.8947 | 0.0% | 11374 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1408 | 0.1348 | 0/0 | 0 | 0.1327 | 0.9078 | 0.0% | 43448 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.6250 | 0.6250 | 0/0 | 1 | 0.1690 | 0.4375 | 0.0% | 4667 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1579 | 0.1176 | 0/1 | 0 | 0.1818 | 0.9412 | 0.0% | 7705 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.7500 | 0.7500 | 0/0 | 0 | 0.0000 | 0.2500 | 0.0% | 7075 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 4832 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.0476 | 1/1 | 0 | 0.2857 | 0.9524 | 0.0% | 14706 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1111 | 0.9787 | 0.0% | 22052 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0423 | 0.0328 | 0/0 | 0 | 0.9508 | 0.9672 | 1.6% | 16750 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2832 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0909 | 0.0756 | 0/0 | 0 | 0.5425 | 0.9360 | 0.0% | 41410 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.0641 | 0.0641 | 0/0 | 0 | 0.3965 | 0.9487 | 0.0% | 25723 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1000 | 0.0581 | 0/0 | 0 | 0.6497 | 0.9419 | 0.0% | 46107 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1184 | 0.1184 | 0/0 | 0 | 0.3267 | 0.8816 | 0.0% | 18914 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0783 | 0.0654 | 0/0 | 0 | 0.0710 | 0.9346 | 0.0% | 58723 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1806 | 0.1630 | 0/0 | 0 | 0.0000 | 0.8815 | 1.4% | 31665 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1875 | 0.1875 | 0/0 | 0 | 0.0370 | 0.8542 | 6.0% | 12041 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.3016 | 0.1020 | 0/0 | 0 | 0.7500 | 0.8980 | 0.0% | 8577 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.1915 | 0.1500 | 0/0 | 0 | 0.1000 | 0.9500 | 0.0% | 7316 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9583 | 1.0% | 17948 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0455 | 0.0526 | 0/0 | 0 | 0.5785 | 0.9474 | 0.0% | 20224 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1774 | 0.1509 | 0/0 | 0 | 0.0482 | 0.8679 | 0.0% | 9637 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0909 | 0.0769 | 0/0 | 0 | 0.0512 | 0.9231 | 0.0% | 11248 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 1.8% | 9073 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2000 | 0.0600 | 0/1 | 0 | 0.1034 | 0.9400 | 0.0% | 10953 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.2936 | 0.1556 | 0/0 | 0 | 0.2674 | 0.8444 | 0.0% | 18770 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3077 | 0.9651 | 1.2% | 14330 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.0909 | 0.0909 | 0/0 | 0 | 0.1000 | 0.9091 | 0.0% | 3760 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.2243 | 0.1579 | 0/0 | 0 | 0.8904 | 0.8553 | 0.0% | 13635 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 7456 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.1875 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 7500 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1412 | 0.1290 | 1/2 | 0 | 0.1316 | 0.9032 | 0.0% | 11123 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1373 | 0.1216 | 2/2 | 0 | 0.8633 | 0.8784 | 1.4% | 26916 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.3571 | 0.1053 | 0/0 | 0 | 0.4561 | 0.8947 | 5.3% | 3467 |

### moss-transcribe-diarize-0.9b/project-index-hotwords/raw

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3268 | 0.3172 | 1/1 | 0 | 0.7147 | 0.7931 | 0.0% | 25976 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0583 | 0.0893 | 0/0 | 0 | 0.2202 | 0.9732 | 0.0% | 19953 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1743 | 0.1212 | 0/0 | 0 | 0.4543 | 0.9394 | 0.0% | 15933 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0517 | 0.0517 | 0/0 | 0 | 0.6730 | 0.9483 | 0.0% | 17304 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.1985 | 0.1271 | 1/2 | 0 | 0.0000 | 0.9237 | 0.0% | 24069 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.2195 | 0.1842 | 0/2 | 0 | 0.0263 | 0.9474 | 0.0% | 12738 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 4430 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 12618 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 9380 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 10448 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0342 | 0.0396 | 2/2 | 0 | 0.0367 | 1.0000 | 0.0% | 42977 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.6154 | 0.6000 | 0/0 | 0 | 0.3824 | 0.6400 | 0.0% | 6188 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 4810 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 6284 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3333 | 0.1316 | 0/2 | 0 | 0.0811 | 0.8947 | 0.0% | 7078 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1761 | 0.1702 | 0/0 | 0 | 0.1307 | 0.9078 | 0.0% | 22204 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.3125 | 0.3125 | 0/0 | 1 | 0.1111 | 0.6875 | 0.0% | 2784 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0526 | 0.1176 | 0/1 | 0 | 0.1818 | 0.9412 | 0.0% | 3439 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 2228 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 2358 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.1250 | 0.0952 | 0/1 | 0 | 0.2667 | 0.9048 | 0.0% | 4553 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0517 | 0.0638 | 1/1 | 0 | 0.1096 | 0.9787 | 0.0% | 8296 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0423 | 0.0328 | 0/0 | 0 | 0.9508 | 0.9672 | 0.0% | 9674 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2640 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0682 | 0.0523 | 0/0 | 0 | 0.5479 | 0.9535 | 0.0% | 25647 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.1282 | 0.1282 | 0/0 | 0 | 0.3953 | 0.8974 | 0.0% | 12109 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1056 | 0.0640 | 0/0 | 0 | 0.6402 | 0.9651 | 0.0% | 25919 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3333 | 0.8816 | 0.0% | 15465 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0723 | 0.0654 | 0/0 | 0 | 0.0706 | 0.9346 | 0.0% | 21658 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1871 | 0.1259 | 0/0 | 0 | 0.0000 | 0.8889 | 0.0% | 24168 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1458 | 0.1458 | 0/0 | 0 | 0.0385 | 0.8750 | 0.0% | 8336 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.0952 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 7877 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.1702 | 0.1250 | 0/0 | 0 | 0.1157 | 0.9750 | 0.0% | 6735 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0667 | 0.0417 | 0/0 | 0 | 0.4821 | 0.9583 | 0.0% | 15139 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0182 | 0.0211 | 0/0 | 0 | 0.6033 | 0.9789 | 0.0% | 14972 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.0806 | 0.0943 | 0/0 | 0 | 0.0481 | 0.9245 | 0.0% | 9563 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0542 | 0.9615 | 0.0% | 9092 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0781 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 12449 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2000 | 0.0600 | 0/1 | 0 | 0.1034 | 0.9400 | 0.0% | 9929 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.2936 | 0.1556 | 0/0 | 0 | 0.2674 | 0.8444 | 0.0% | 18161 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3243 | 0.9884 | 0.0% | 12750 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.0303 | 0.0455 | 0/0 | 0 | 0.1000 | 0.9545 | 0.0% | 4919 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1682 | 0.1842 | 0/0 | 0 | 0.8800 | 0.8684 | 0.0% | 11574 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 6386 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0625 | 0.0800 | 0/1 | 0 | 0.3265 | 0.9600 | 0.0% | 5530 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1176 | 0.1613 | 0/2 | 0 | 0.1067 | 0.8710 | 0.0% | 11362 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1765 | 0.1216 | 2/2 | 0 | 0.8511 | 0.8919 | 0.0% | 16355 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.4643 | 0.8947 | 0.0% | 3941 |

### moss-transcribe-diarize-0.9b/project-index-hotwords/no-dict

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3007 | 0.2897 | 1/1 | 0 | 0.7156 | 0.7931 | 0.0% | 29413 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0750 | 0.0804 | 0/0 | 0 | 0.2222 | 0.9286 | 0.0% | 22586 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.2110 | 0.1515 | 0/0 | 0 | 0.4343 | 0.8889 | 3.2% | 18371 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0862 | 0.0862 | 0/0 | 0 | 0.6561 | 0.9138 | 0.0% | 33882 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.1691 | 0.0932 | 1/2 | 0 | 0.0000 | 0.9237 | 0.0% | 26905 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 13782 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 4941 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 13182 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 9810 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 10832 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0513 | 0.0594 | 2/2 | 0 | 0.0400 | 0.9406 | 0.0% | 45731 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.3881 | 0.6400 | 0.0% | 6840 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 5351 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 7028 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1053 | 0/2 | 0 | 0.0822 | 0.8947 | 0.0% | 7985 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1831 | 0.1773 | 0/0 | 0 | 0.1333 | 0.8865 | 1.4% | 25489 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.3125 | 0.3125 | 0/0 | 1 | 0.1111 | 0.6875 | 0.0% | 3071 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0526 | 0.1176 | 0/1 | 0 | 0.1818 | 0.9412 | 0.0% | 3865 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 2431 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 2591 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.1250 | 0.1905 | 1/1 | 0 | 0.3167 | 0.9048 | 0.0% | 5144 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1111 | 0.9787 | 2.1% | 9475 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0704 | 0.0656 | 0/0 | 0 | 0.9180 | 0.9344 | 3.3% | 11128 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2911 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0852 | 0.0698 | 0/0 | 0 | 0.5425 | 0.9360 | 0.0% | 29390 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.1282 | 0.1282 | 0/0 | 0 | 0.3930 | 0.8718 | 0.0% | 13612 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1000 | 0.0581 | 0/0 | 0 | 0.6515 | 0.9477 | 0.0% | 29244 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3278 | 0.8684 | 0.0% | 16753 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0723 | 0.0654 | 0/0 | 0 | 0.0706 | 0.9346 | 0.0% | 24537 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.2000 | 0.1333 | 0/0 | 0 | 0.0000 | 0.8741 | 2.3% | 26799 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1875 | 0.1875 | 0/0 | 0 | 0.0392 | 0.8333 | 4.3% | 9408 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1270 | 0.0816 | 0/0 | 0 | 0.7748 | 0.9184 | 0.0% | 8871 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.1702 | 0.1250 | 0/0 | 0 | 0.1176 | 0.9500 | 0.0% | 7668 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4718 | 0.9479 | 1.0% | 16895 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0182 | 0.0211 | 0/0 | 0 | 0.6033 | 0.9789 | 0.0% | 16844 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.0806 | 0.0943 | 0/0 | 0 | 0.0482 | 0.9245 | 0.0% | 10646 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0909 | 0.0769 | 0/0 | 0 | 0.0512 | 0.9231 | 0.0% | 9931 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0781 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 13510 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2000 | 0.0600 | 0/1 | 0 | 0.1034 | 0.9400 | 0.0% | 11157 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.3303 | 0.2000 | 0/0 | 0 | 0.2609 | 0.8000 | 0.0% | 19975 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3077 | 0.9651 | 1.2% | 14205 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.4545 | 0.3182 | 0/0 | 1 | 0.0930 | 0.8182 | 20.0% | 5448 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1776 | 0.1447 | 0/0 | 0 | 0.9189 | 0.8947 | 4.1% | 13163 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 7229 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 6105 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1059 | 0.1452 | 0/2 | 0 | 0.1081 | 0.8710 | 0.0% | 12692 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.2059 | 0.1622 | 2/2 | 0 | 0.8633 | 0.8514 | 2.8% | 17963 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.4643 | 0.8947 | 0.0% | 4422 |

### moss-transcribe-diarize-0.9b/project-index-hotwords/project-index

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3007 | 0.2897 | 1/1 | 0 | 0.7156 | 0.7931 | 0.0% | 29575 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0500 | 0.0536 | 0/0 | 0 | 0.2190 | 0.9554 | 0.0% | 22140 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1835 | 0.1313 | 0/0 | 0 | 0.4444 | 0.9091 | 0.0% | 17968 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0862 | 0.0862 | 0/0 | 0 | 0.6561 | 0.9138 | 0.0% | 19655 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.1691 | 0.0932 | 1/2 | 0 | 0.0000 | 0.9237 | 0.0% | 26516 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.1220 | 0.0789 | 0/2 | 0 | 0.0278 | 0.9474 | 0.0% | 13672 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 4874 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 13113 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 9785 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 10842 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0171 | 0.0198 | 2/2 | 0 | 0.0388 | 0.9802 | 0.0% | 45282 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.3881 | 0.6400 | 0.0% | 6873 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 5335 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 6963 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1053 | 0/2 | 0 | 0.0822 | 0.8947 | 0.0% | 7987 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1549 | 0.1489 | 0/0 | 0 | 0.1313 | 0.9078 | 0.0% | 25095 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.3125 | 0.3125 | 0/0 | 1 | 0.1111 | 0.6875 | 0.0% | 3028 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 3798 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 2344 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 2567 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.0476 | 1/1 | 0 | 0.2857 | 0.9524 | 0.0% | 5198 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1111 | 0.9787 | 0.0% | 9335 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0423 | 0.0328 | 0/0 | 0 | 0.9508 | 0.9672 | 0.0% | 11152 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2892 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0852 | 0.0698 | 0/0 | 0 | 0.5425 | 0.9360 | 0.0% | 28945 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.1154 | 0.1154 | 0/0 | 0 | 0.3977 | 0.8846 | 0.0% | 13732 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1000 | 0.0581 | 0/0 | 0 | 0.6515 | 0.9477 | 0.0% | 29327 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3278 | 0.8684 | 0.0% | 16888 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0723 | 0.0654 | 0/0 | 0 | 0.0706 | 0.9346 | 0.0% | 24587 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1935 | 0.1333 | 0/0 | 0 | 0.0000 | 0.8741 | 0.0% | 26672 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1875 | 0.1875 | 0/0 | 0 | 0.0377 | 0.8542 | 4.1% | 9443 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.0952 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 8758 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.1702 | 0.1250 | 0/0 | 0 | 0.1157 | 0.9750 | 0.0% | 7670 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4718 | 0.9479 | 1.0% | 17071 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0182 | 0.0211 | 0/0 | 0 | 0.6033 | 0.9789 | 0.0% | 16878 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.0806 | 0.0943 | 0/0 | 0 | 0.0481 | 0.9245 | 0.0% | 10715 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0909 | 0.0769 | 0/0 | 0 | 0.0512 | 0.9231 | 0.0% | 9989 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0781 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 13490 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2000 | 0.0600 | 0/1 | 0 | 0.1034 | 0.9400 | 0.0% | 11100 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.3211 | 0.1889 | 0/0 | 0 | 0.2595 | 0.8111 | 0.0% | 19956 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3077 | 0.9651 | 1.2% | 14234 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.0303 | 0.0455 | 0/0 | 0 | 0.1000 | 0.9545 | 0.0% | 5447 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1776 | 0.1974 | 0/0 | 0 | 0.8919 | 0.8684 | 0.0% | 13356 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 7199 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 6123 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1176 | 0.1290 | 0/2 | 0 | 0.1096 | 0.8710 | 0.0% | 12730 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.2059 | 0.1622 | 2/2 | 0 | 0.8613 | 0.8378 | 1.4% | 17920 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.4643 | 0.8947 | 0.0% | 4383 |

### moss-transcribe-diarize-0.9b/project-index-hotwords/oracle

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.2941 | 0.2828 | 1/1 | 0 | 0.7195 | 0.8000 | 0.0% | 28753 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0500 | 0.0536 | 0/0 | 0 | 0.2190 | 0.9554 | 0.0% | 22117 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1835 | 0.1313 | 0/0 | 0 | 0.4444 | 0.9091 | 0.0% | 17935 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0862 | 0.0862 | 0/0 | 0 | 0.6561 | 0.9138 | 0.0% | 19704 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.1691 | 0.0932 | 1/2 | 0 | 0.0000 | 0.9237 | 0.0% | 26506 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.1220 | 0.0789 | 0/2 | 0 | 0.0278 | 0.9474 | 0.0% | 13658 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 5209 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 13932 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 10168 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 11459 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0171 | 0.0198 | 2/2 | 0 | 0.0388 | 0.9802 | 0.0% | 45991 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5769 | 0.5600 | 0/0 | 0 | 0.3881 | 0.6400 | 0.0% | 6660 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 5173 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 6723 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1053 | 0/2 | 0 | 0.0822 | 0.8947 | 0.0% | 7678 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1549 | 0.1489 | 0/0 | 0 | 0.1313 | 0.9078 | 0.0% | 27548 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.3125 | 0.3125 | 0/0 | 1 | 0.1111 | 0.6875 | 0.0% | 2979 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.0000 | 0.0000 | 1/1 | 0 | 0.1905 | 1.0000 | 0.0% | 3710 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 2330 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 2538 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0313 | 0.0476 | 1/1 | 0 | 0.2857 | 0.9524 | 0.0% | 4997 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1111 | 0.9787 | 0.0% | 9221 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0423 | 0.0328 | 0/0 | 0 | 0.9508 | 0.9672 | 0.0% | 11437 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 2924 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0852 | 0.0698 | 0/0 | 0 | 0.5425 | 0.9360 | 0.0% | 28812 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.1154 | 0.1154 | 0/0 | 0 | 0.3977 | 0.8846 | 0.0% | 13342 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.0944 | 0.0523 | 0/0 | 0 | 0.6448 | 0.9593 | 0.0% | 28607 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1184 | 0.1184 | 0/0 | 0 | 0.3267 | 0.8816 | 0.0% | 16398 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0723 | 0.0654 | 0/0 | 0 | 0.0706 | 0.9346 | 0.0% | 23636 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1935 | 0.1333 | 0/0 | 0 | 0.0000 | 0.8741 | 0.0% | 27160 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1458 | 0.1458 | 0/0 | 0 | 0.0385 | 0.8750 | 0.0% | 9278 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.0952 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 8693 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.1702 | 0.1250 | 0/0 | 0 | 0.1157 | 0.9750 | 0.0% | 7404 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9583 | 1.0% | 16575 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0182 | 0.0211 | 0/0 | 0 | 0.6033 | 0.9789 | 0.0% | 16418 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.0806 | 0.0943 | 0/0 | 0 | 0.0482 | 0.9245 | 0.0% | 10351 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0909 | 0.0769 | 0/0 | 0 | 0.0512 | 0.9231 | 0.0% | 9674 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.0781 | 0.0182 | 0/0 | 0 | 0.0526 | 0.9818 | 0.0% | 13196 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.2000 | 0.0600 | 0/1 | 0 | 0.1034 | 0.9400 | 0.0% | 12506 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.3028 | 0.1667 | 0/0 | 0 | 0.2581 | 0.8333 | 0.0% | 19438 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3077 | 0.9651 | 1.2% | 13862 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.0303 | 0.0455 | 0/0 | 0 | 0.1000 | 0.9545 | 0.0% | 5266 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1776 | 0.1974 | 0/0 | 0 | 0.8919 | 0.8684 | 0.0% | 12796 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1795 | 0.1795 | 0/0 | 0 | 0.0568 | 0.8205 | 0.0% | 6940 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 5908 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1176 | 0.1290 | 0/2 | 0 | 0.1096 | 0.8710 | 0.0% | 13763 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.2059 | 0.1622 | 2/2 | 0 | 0.8613 | 0.8378 | 1.4% | 18220 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0714 | 0.1053 | 0/0 | 0 | 0.4643 | 0.8947 | 0.0% | 4505 |

### moss-transcribe-diarize-0.9b/oracle-hotwords/raw

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3268 | 0.3172 | 1/1 | 0 | 0.7169 | 0.7931 | 0.0% | 23070 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0583 | 0.0893 | 0/0 | 0 | 0.2202 | 0.9732 | 0.0% | 20221 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1743 | 0.1212 | 0/0 | 0 | 0.4543 | 0.9394 | 0.0% | 16223 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0690 | 0.0690 | 0/0 | 0 | 0.6770 | 0.9655 | 0.0% | 21185 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.1985 | 0.1271 | 1/2 | 0 | 0.0000 | 0.9237 | 0.0% | 24268 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.1707 | 0.1316 | 0/2 | 0 | 0.0270 | 0.9474 | 0.0% | 11895 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 5599 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 5110 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 4481 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 3715 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0684 | 0.0594 | 1/2 | 0 | 0.0367 | 0.9802 | 0.0% | 31684 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5000 | 0.4800 | 0/0 | 0 | 0.3284 | 0.6800 | 0.0% | 14318 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 4288 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 9453 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1053 | 0/2 | 0 | 0.0822 | 0.8947 | 0.0% | 9545 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1761 | 0.1702 | 0/0 | 0 | 0.1307 | 0.9078 | 0.0% | 46155 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 5007 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1579 | 0.1176 | 0/1 | 0 | 0.1818 | 0.9412 | 0.0% | 9779 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 5080 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 7071 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0625 | 0.0952 | 1/1 | 0 | 0.2667 | 0.9048 | 0.0% | 15809 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0517 | 0.0638 | 1/1 | 0 | 0.1096 | 0.9787 | 0.0% | 29209 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0563 | 0.0328 | 0/0 | 0 | 0.9508 | 0.9672 | 0.0% | 14137 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 4083 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0682 | 0.0523 | 0/0 | 0 | 0.5479 | 0.9535 | 0.0% | 39489 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.1282 | 0.1282 | 0/0 | 0 | 0.3953 | 0.8974 | 0.0% | 18922 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1111 | 0.0698 | 0/0 | 0 | 0.6452 | 0.9593 | 0.0% | 38153 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3333 | 0.8816 | 0.0% | 25589 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0964 | 0.0784 | 0/0 | 0 | 0.0710 | 0.9216 | 0.0% | 47837 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1677 | 0.1407 | 0/0 | 0 | 0.0000 | 0.8741 | 0.0% | 23913 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1458 | 0.1458 | 0/0 | 0 | 0.0385 | 0.8750 | 0.0% | 9913 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.0952 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 7586 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.1915 | 0.1500 | 0/0 | 0 | 0.0672 | 0.9250 | 0.0% | 5850 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0667 | 0.0417 | 0/0 | 0 | 0.4821 | 0.9583 | 0.0% | 20705 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0182 | 0.0211 | 0/0 | 0 | 0.6033 | 0.9789 | 0.0% | 14309 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1774 | 0.1509 | 0/0 | 0 | 0.0481 | 0.8679 | 0.0% | 9193 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0545 | 0.0385 | 0/0 | 0 | 0.0542 | 0.9615 | 0.0% | 8905 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1406 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 9194 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1385 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 9808 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.2936 | 0.1556 | 0/0 | 0 | 0.2674 | 0.8444 | 0.0% | 17606 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3243 | 0.9884 | 0.0% | 12602 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1515 | 0.0909 | 0/0 | 0 | 0.1500 | 0.9091 | 0.0% | 5169 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1682 | 0.1842 | 0/0 | 0 | 0.8800 | 0.8684 | 0.0% | 11567 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1538 | 0.1538 | 0/0 | 0 | 0.0567 | 0.8462 | 0.0% | 4917 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 4999 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1765 | 0.1774 | 0/2 | 0 | 0.0822 | 0.8387 | 0.0% | 10474 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1765 | 0.1216 | 2/2 | 0 | 0.8511 | 0.8919 | 0.0% | 13082 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.5000 | 0.9474 | 0.0% | 3751 |

### moss-transcribe-diarize-0.9b/oracle-hotwords/no-dict

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.3137 | 0.3034 | 1/1 | 0 | 0.7222 | 0.7793 | 0.0% | 25845 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0750 | 0.0804 | 0/0 | 0 | 0.2222 | 0.9286 | 0.0% | 21717 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1927 | 0.1414 | 0/0 | 0 | 0.4394 | 0.8990 | 2.1% | 17622 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1293 | 0.1293 | 0/0 | 0 | 0.6384 | 0.8707 | 0.0% | 22819 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.1691 | 0.0932 | 1/2 | 0 | 0.0000 | 0.9237 | 0.0% | 25782 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.0488 | 0.0526 | 1/2 | 0 | 0.0278 | 0.9737 | 0.0% | 12590 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.2462 | 1.0000 | 0.0% | 5906 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 5446 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 4754 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 3960 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0855 | 0.0792 | 1/2 | 0 | 0.0400 | 0.9208 | 0.0% | 33163 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5000 | 0.4800 | 0/0 | 0 | 0.3284 | 0.6800 | 0.0% | 14737 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 4603 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 9875 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1053 | 0/2 | 0 | 0.0822 | 0.8947 | 0.0% | 10122 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1831 | 0.1773 | 0/0 | 0 | 0.1333 | 0.8865 | 1.4% | 47981 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 5140 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1579 | 0.1176 | 0/1 | 0 | 0.1818 | 0.9412 | 0.0% | 10024 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 5187 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 7202 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0625 | 0.0952 | 1/1 | 0 | 0.2667 | 0.9048 | 0.0% | 16269 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1111 | 0.9787 | 2.1% | 29895 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0845 | 0.0656 | 0/0 | 0 | 0.9180 | 0.9344 | 3.3% | 15001 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 4258 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0852 | 0.0698 | 0/0 | 0 | 0.5425 | 0.9360 | 0.0% | 41715 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.1538 | 0.1538 | 0/0 | 0 | 0.3835 | 0.8462 | 0.0% | 19818 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1000 | 0.0581 | 0/0 | 0 | 0.6499 | 0.9535 | 0.0% | 40431 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3278 | 0.8684 | 0.0% | 26434 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0964 | 0.0784 | 0/0 | 0 | 0.0710 | 0.9216 | 0.0% | 49797 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1935 | 0.1704 | 0/0 | 0 | 0.0000 | 0.8444 | 1.5% | 25686 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1875 | 0.1875 | 0/0 | 0 | 0.0392 | 0.8333 | 4.3% | 10683 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.1270 | 0.0816 | 0/0 | 0 | 0.7748 | 0.9184 | 0.0% | 8235 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2128 | 0.1750 | 0/0 | 0 | 0.0847 | 0.9250 | 0.0% | 6445 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4718 | 0.9479 | 1.0% | 22006 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0182 | 0.0211 | 0/0 | 0 | 0.6033 | 0.9789 | 0.0% | 15414 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1774 | 0.1509 | 0/0 | 0 | 0.0481 | 0.8679 | 0.0% | 9870 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0909 | 0.0769 | 0/0 | 0 | 0.0512 | 0.9231 | 0.0% | 9485 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1406 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 0.0% | 9922 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1385 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 10647 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.3303 | 0.2000 | 0/0 | 0 | 0.2609 | 0.8000 | 0.0% | 18663 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0465 | 0.0465 | 0/0 | 0 | 0.3169 | 0.9767 | 1.2% | 13507 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1515 | 0.0909 | 0/0 | 0 | 0.1026 | 0.9091 | 0.0% | 5472 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1776 | 0.1447 | 0/0 | 0 | 0.9189 | 0.8947 | 4.1% | 12655 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1538 | 0.1538 | 0/0 | 0 | 0.0567 | 0.8462 | 0.0% | 5431 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 5344 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1647 | 0.1613 | 0/2 | 0 | 0.0833 | 0.8387 | 0.0% | 11480 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1863 | 0.1351 | 2/2 | 0 | 0.8759 | 0.8649 | 0.0% | 14127 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.5000 | 0.9474 | 0.0% | 4026 |

### moss-transcribe-diarize-0.9b/oracle-hotwords/project-index

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.2941 | 0.2828 | 1/1 | 0 | 0.7217 | 0.8000 | 0.0% | 25509 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0500 | 0.0536 | 0/0 | 0 | 0.2190 | 0.9554 | 0.0% | 21756 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.2018 | 0.1414 | 0/0 | 0 | 0.4444 | 0.9091 | 0.0% | 17608 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.1293 | 0.1293 | 0/0 | 0 | 0.6384 | 0.8707 | 0.0% | 22825 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.1691 | 0.0932 | 1/2 | 0 | 0.0000 | 0.9237 | 0.0% | 25897 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.1220 | 0.0789 | 0/2 | 0 | 0.0278 | 0.9474 | 0.0% | 12543 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 5905 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 5435 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 4741 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 3975 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0427 | 0.0297 | 1/2 | 0 | 0.0385 | 0.9703 | 0.0% | 33170 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5000 | 0.4800 | 0/0 | 0 | 0.3284 | 0.6800 | 0.0% | 14723 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 4606 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 9891 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1053 | 0/2 | 0 | 0.0822 | 0.8947 | 0.0% | 10134 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1549 | 0.1489 | 0/0 | 0 | 0.1313 | 0.9078 | 0.0% | 48075 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 5157 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1579 | 0.1176 | 0/1 | 0 | 0.1818 | 0.9412 | 0.0% | 10048 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 5179 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 7220 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0625 | 0.0952 | 1/1 | 0 | 0.2667 | 0.9048 | 0.0% | 16317 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1111 | 0.9787 | 0.0% | 29956 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0563 | 0.0328 | 0/0 | 0 | 0.9508 | 0.9672 | 0.0% | 15060 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 4246 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0852 | 0.0698 | 0/0 | 0 | 0.5425 | 0.9360 | 0.0% | 41840 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.1154 | 0.1154 | 0/0 | 0 | 0.3977 | 0.8846 | 0.0% | 20064 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.0889 | 0.0465 | 0/0 | 0 | 0.6466 | 0.9651 | 0.0% | 41120 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1316 | 0.1316 | 0/0 | 0 | 0.3278 | 0.8684 | 0.0% | 27575 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0964 | 0.0784 | 0/0 | 0 | 0.0710 | 0.9216 | 0.0% | 49789 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1806 | 0.1481 | 0/0 | 0 | 0.0000 | 0.8667 | 1.5% | 27242 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1875 | 0.1875 | 0/0 | 0 | 0.0377 | 0.8542 | 4.1% | 11151 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.0952 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 8882 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2128 | 0.1750 | 0/0 | 0 | 0.0847 | 0.9250 | 0.0% | 6771 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4718 | 0.9479 | 1.0% | 22353 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0182 | 0.0211 | 0/0 | 0 | 0.6033 | 0.9789 | 0.0% | 15942 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1774 | 0.1509 | 0/0 | 0 | 0.0482 | 0.8679 | 0.0% | 10006 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0909 | 0.0769 | 0/0 | 0 | 0.0512 | 0.9231 | 0.0% | 9557 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 1.8% | 9989 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1385 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 10745 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.2936 | 0.1556 | 0/0 | 0 | 0.2674 | 0.8444 | 0.0% | 18906 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3077 | 0.9651 | 1.2% | 13704 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1515 | 0.0909 | 0/0 | 0 | 0.1026 | 0.9091 | 0.0% | 5494 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1776 | 0.1974 | 0/0 | 0 | 0.8919 | 0.8684 | 0.0% | 12811 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1538 | 0.1538 | 0/0 | 0 | 0.0567 | 0.8462 | 0.0% | 5488 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 5389 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1647 | 0.1613 | 0/2 | 0 | 0.0833 | 0.8387 | 0.0% | 11584 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.2059 | 0.1622 | 2/2 | 0 | 0.8613 | 0.8378 | 1.4% | 14247 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.5000 | 0.9474 | 0.0% | 4041 |

### moss-transcribe-diarize-0.9b/oracle-hotwords/oracle

| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1030736d-8d30-41e1-b4b4-c55111485876 | evaluated | 0.2941 | 0.2828 | 1/1 | 0 | 0.7217 | 0.8000 | 0.0% | 25015 |
| 724825fd-57e3-4388-bad3-23352fb2b353 | evaluated | 0.0500 | 0.0536 | 0/0 | 0 | 0.2190 | 0.9554 | 0.0% | 21666 |
| 02e8fa2d-c2be-40db-8f02-80240d3fd87a | evaluated | 0.1835 | 0.1313 | 0/0 | 0 | 0.4444 | 0.9091 | 0.0% | 18381 |
| 323b9a44-6585-4ffa-8e0f-bd666ff525a3 | evaluated | 0.0603 | 0.0603 | 0/0 | 0 | 0.6730 | 0.9397 | 0.0% | 25376 |
| 4c610892-c4fe-4875-ac9a-2f60499bd899 | evaluated | 0.1691 | 0.0932 | 1/2 | 0 | 0.0000 | 0.9237 | 0.0% | 26602 |
| a20395a9-0f97-4d0c-ac2a-be534350c67f | evaluated | 0.1220 | 0.0789 | 0/2 | 0 | 0.0278 | 0.9474 | 0.0% | 12826 |
| d95519a1-a956-4dc9-ba72-1708a781c9c4 | evaluated | 0.0400 | 0.0500 | 0/0 | 0 | 0.2500 | 0.9500 | 0.0% | 6021 |
| c944ec1f-9c35-4ce0-91a7-b4ae90ca9838 | evaluated | 0.0476 | 0.0476 | 0/0 | 0 | 0.0000 | 0.9524 | 0.0% | 5575 |
| c489be83-1fdb-4873-bddc-46436669a709 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0952 | 1.0000 | 0.0% | 4859 |
| 82a59c35-7ef7-4631-a916-e4f02fb78773 | evaluated | 0.0000 | 0.0000 | 2/2 | 0 | 0.0000 | 1.0000 | 0.0% | 4079 |
| 967cb292-6ed0-4c0e-82f4-69cc6afe80ec | evaluated | 0.0427 | 0.0297 | 1/2 | 0 | 0.0385 | 0.9703 | 0.0% | 33840 |
| 970202a0-c4c2-4480-a2f4-35abc1cf9189 | evaluated | 0.5000 | 0.4800 | 0/0 | 0 | 0.3284 | 0.6800 | 0.0% | 14958 |
| d3452ff3-8bff-4d70-9a79-3e3c11ad06b2 | evaluated | 0.0435 | 0.0526 | 0/0 | 0 | 0.3333 | 0.9474 | 0.0% | 4754 |
| 072756ad-6339-4332-993c-d8c3493dff3d | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 10087 |
| 05405094-41bc-445e-ad87-7025f67be8f0 | evaluated | 0.3137 | 0.1053 | 0/2 | 0 | 0.0822 | 0.8947 | 0.0% | 10349 |
| 34b4b172-485e-48a9-8f8f-6f664b5afa73 | evaluated | 0.1549 | 0.1489 | 0/0 | 0 | 0.1313 | 0.9078 | 0.0% | 48984 |
| fca38c4a-d129-44b6-889a-b1b6d8c25c91 | evaluated | 0.4375 | 0.4375 | 0/0 | 1 | 0.1143 | 0.5625 | 0.0% | 5221 |
| 26c00c47-d651-43e5-a796-a5b437aa9e79 | evaluated | 0.1579 | 0.1176 | 0/1 | 0 | 0.1818 | 0.9412 | 0.0% | 10162 |
| 08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6 | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0000 | 1.0000 | 0.0% | 5223 |
| 82c2b87a-b5d0-41f7-9d8a-7162f32fc51a | evaluated | 0.0000 | 0.0000 | 0/0 | 0 | 0.0833 | 1.0000 | 0.0% | 7277 |
| f39cdaa3-2047-484d-be6d-83ed64297520 | evaluated | 0.0625 | 0.0952 | 1/1 | 0 | 0.2667 | 0.9048 | 0.0% | 16416 |
| 6ce1c033-ccd4-4713-923c-f801ee34e670 | evaluated | 0.0345 | 0.0426 | 1/1 | 0 | 0.1111 | 0.9787 | 0.0% | 30280 |
| de4c6397-7c3f-4c4e-bf75-568ceed0130c | evaluated | 0.0563 | 0.0328 | 0/0 | 0 | 0.9508 | 0.9672 | 0.0% | 18089 |
| 3606ac2a-b399-49e9-9d52-e6f56988d3c7 | evaluated | 0.1000 | 0.1000 | 0/0 | 0 | 0.0377 | 0.9000 | 0.0% | 4360 |
| 1f7065c7-0428-418b-be8e-63e524641347 | evaluated | 0.0909 | 0.0756 | 0/0 | 0 | 0.5425 | 0.9360 | 0.0% | 43171 |
| ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6 | evaluated | 0.1154 | 0.1154 | 0/0 | 0 | 0.3977 | 0.8846 | 0.0% | 20646 |
| 504e543c-da32-4aa9-9a57-8d40e141ec5a | evaluated | 0.1000 | 0.0581 | 0/0 | 0 | 0.6499 | 0.9535 | 0.0% | 41685 |
| f4219b29-bf32-43cb-bca4-4add28e24727 | evaluated | 0.1184 | 0.1184 | 0/0 | 0 | 0.3267 | 0.8816 | 0.0% | 27021 |
| b8a4e1a3-6423-4595-8936-16acf9a09e1a | evaluated | 0.0964 | 0.0784 | 0/0 | 0 | 0.0710 | 0.9216 | 0.0% | 50904 |
| 6be80bf3-e4b1-438f-a27e-dabd1376575c | evaluated | 0.1806 | 0.1481 | 0/0 | 0 | 0.0000 | 0.8667 | 1.5% | 26584 |
| 474ec22e-78e1-46f0-9e53-069f73cce9ae | evaluated | 0.1458 | 0.1458 | 0/0 | 0 | 0.0385 | 0.8750 | 0.0% | 11199 |
| 8bee6b7d-b633-4f6e-ab99-9f4066681d3d | evaluated | 0.0952 | 0.0408 | 0/0 | 0 | 0.7965 | 0.9592 | 0.0% | 8880 |
| f2797072-487a-442f-9b3c-f5103cee53ff | evaluated | 0.2128 | 0.1750 | 0/0 | 0 | 0.0847 | 0.9250 | 0.0% | 6838 |
| c15769e8-13d3-450c-9d8f-bdb1e8616c63 | evaluated | 0.0762 | 0.0521 | 0/0 | 0 | 0.4821 | 0.9583 | 1.0% | 22940 |
| edca28bd-e9ea-4c06-ba9b-d3972e73091c | evaluated | 0.0182 | 0.0211 | 0/0 | 0 | 0.6033 | 0.9789 | 0.0% | 16406 |
| ae2b5d7f-594b-47c7-bf7a-30185618cdf7 | evaluated | 0.1774 | 0.1509 | 0/0 | 0 | 0.0482 | 0.8679 | 0.0% | 10277 |
| 24681cbc-6406-485a-85b1-2cd2af529c98 | evaluated | 0.0909 | 0.0769 | 0/0 | 0 | 0.0512 | 0.9231 | 0.0% | 9783 |
| 7eff30e2-70f6-43f4-9d0b-31221e9a1b73 | evaluated | 0.1094 | 0.0364 | 0/0 | 0 | 0.0526 | 0.9636 | 1.8% | 10215 |
| e1ca9648-6344-4aab-8d98-854c815cbdef | evaluated | 0.1385 | 0.0800 | 0/1 | 0 | 0.0870 | 0.9200 | 0.0% | 11201 |
| 16e7fd26-595a-4545-9034-27b752136551 | evaluated | 0.2936 | 0.1556 | 0/0 | 0 | 0.2674 | 0.8444 | 0.0% | 19429 |
| 79ed8147-adbe-469c-b82e-f2e32c48d2f4 | evaluated | 0.0349 | 0.0349 | 0/0 | 0 | 0.3077 | 0.9651 | 1.2% | 14230 |
| a6fd6f82-45ee-4c91-9c05-986d2626ca5c | evaluated | 0.1515 | 0.0909 | 0/0 | 0 | 0.1026 | 0.9091 | 0.0% | 5593 |
| 35f82058-eb45-46c9-9923-9f5de88bbf65 | evaluated | 0.1776 | 0.1974 | 0/0 | 0 | 0.8919 | 0.8684 | 0.0% | 13396 |
| 172d1aff-f35f-4397-853a-c14188d5299e | evaluated | 0.1538 | 0.1538 | 0/0 | 0 | 0.0567 | 0.8462 | 0.0% | 5746 |
| 17afaeac-71d6-4ec9-ad88-322cc06bae8a | evaluated | 0.0313 | 0.0400 | 0/1 | 0 | 0.3333 | 0.9600 | 0.0% | 5543 |
| 1895cb7c-9397-4bcd-977d-0604fe58db26 | evaluated | 0.1647 | 0.1613 | 0/2 | 0 | 0.0833 | 0.8387 | 0.0% | 11902 |
| 11c4d569-0084-4021-8b54-1c9644a958e3 | evaluated | 0.1961 | 0.1486 | 2/2 | 0 | 0.8613 | 0.8514 | 0.0% | 14724 |
| ac28f977-8584-4e3e-a2a8-4a3caa3b4c76 | evaluated | 0.0357 | 0.0526 | 0/0 | 0 | 0.5000 | 0.9474 | 0.0% | 4142 |

## 5. Latency and CPU resources

| configuration | ASR p50/p90 ms | revision p50/p90 ms | total p50/p90/p99 ms | RTF p50/p90 | peak RSS MB |
| --- | ---: | ---: | ---: | ---: | ---: |
| qwen3-asr-1.7b/no-context/raw | 11877/28821 | 0/0 | 11877/28821/34567 | 0.66/1.16 | 12909792 |
| qwen3-asr-1.7b/no-context/no-dict | 11877/28821 | 682/1799 | 12595/30758/36476 | 0.70/1.23 | 5402 |
| qwen3-asr-1.7b/no-context/project-index | 11877/28821 | 818/1978 | 12836/30940/36545 | 0.71/1.24 | 5430 |
| qwen3-asr-1.7b/no-context/oracle | 11877/28821 | 823/1889 | 12610/30729/36536 | 0.70/1.24 | 5831 |
| qwen3-asr-1.7b/project-index-hotwords/raw | 10807/26909 | 0/0 | 10807/26909/32659 | 0.61/1.34 | 12912576 |
| qwen3-asr-1.7b/project-index-hotwords/no-dict | 10807/26909 | 1045/2449 | 11826/29358/35412 | 0.67/1.45 | 6173 |
| qwen3-asr-1.7b/project-index-hotwords/project-index | 10807/26909 | 1188/2978 | 11913/29981/35763 | 0.68/1.46 | 6174 |
| qwen3-asr-1.7b/project-index-hotwords/oracle | 10807/26909 | 1198/2931 | 12104/29929/35989 | 0.69/1.46 | 6476 |
| qwen3-asr-1.7b/oracle-hotwords/raw | 17882/65496 | 0/0 | 17882/65496/122472 | 0.85/4.02 | 12909792 |
| qwen3-asr-1.7b/oracle-hotwords/no-dict | 17882/65496 | 1571/4043 | 21141/71118/125154 | 0.98/4.12 | 6731 |
| qwen3-asr-1.7b/oracle-hotwords/project-index | 17882/65496 | 1064/2817 | 19344/67830/124961 | 0.91/4.08 | 6732 |
| qwen3-asr-1.7b/oracle-hotwords/oracle | 17882/65496 | 944/2585 | 19285/67516/124587 | 0.91/4.08 | 6990 |
| qwen3-asr-0.6b/no-context/raw | 7037/22949 | 0/0 | 7037/22949/37701 | 0.36/2.54 | 6010104 |
| qwen3-asr-0.6b/no-context/no-dict | 7037/22949 | 945/2452 | 7469/25843/38688 | 0.42/2.62 | 7355 |
| qwen3-asr-0.6b/no-context/project-index | 7037/22949 | 993/2559 | 7452/25963/38686 | 0.42/2.63 | 7356 |
| qwen3-asr-0.6b/no-context/oracle | 7037/22949 | 912/2310 | 7443/25764/38594 | 0.42/2.62 | 7614 |
| qwen3-asr-0.6b/project-index-hotwords/raw | 4576/11896 | 0/0 | 4576/11896/13715 | 0.27/0.55 | 6038276 |
| qwen3-asr-0.6b/project-index-hotwords/no-dict | 4576/11896 | 888/2302 | 5495/14155/16540 | 0.32/0.62 | 7913 |
| qwen3-asr-0.6b/project-index-hotwords/project-index | 4576/11896 | 970/2406 | 5485/14243/16943 | 0.33/0.63 | 7914 |
| qwen3-asr-0.6b/project-index-hotwords/oracle | 4576/11896 | 975/2584 | 5497/14273/16674 | 0.33/0.63 | 8175 |
| qwen3-asr-0.6b/oracle-hotwords/raw | 4734/13767 | 0/0 | 4734/13767/15868 | 0.28/0.72 | 6010104 |
| qwen3-asr-0.6b/oracle-hotwords/no-dict | 4734/13767 | 875/2319 | 5609/16100/18797 | 0.35/0.85 | 8406 |
| qwen3-asr-0.6b/oracle-hotwords/project-index | 4734/13767 | 935/2814 | 5639/16288/17520 | 0.33/0.90 | 8407 |
| qwen3-asr-0.6b/oracle-hotwords/oracle | 4734/13767 | 923/2367 | 5657/16035/17725 | 0.34/0.80 | 8610 |
| moss-transcribe-diarize-0.9b/no-context/raw | 10553/28761 | 0/0 | 10553/28761/55775 | 0.63/1.55 | n/a |
| moss-transcribe-diarize-0.9b/no-context/no-dict | 10553/28761 | 971/2654 | 11242/31327/58635 | 0.70/1.63 | 9112 |
| moss-transcribe-diarize-0.9b/no-context/project-index | 10553/28761 | 1150/3063 | 11861/31767/58838 | 0.70/1.64 | 9118 |
| moss-transcribe-diarize-0.9b/no-context/oracle | 10553/28761 | 1189/2948 | 11374/31665/58723 | 0.74/1.65 | 9502 |
| moss-transcribe-diarize-0.9b/project-index-hotwords/raw | 9929/24168 | 0/0 | 9929/24168/42977 | 0.53/1.57 | n/a |
| moss-transcribe-diarize-0.9b/project-index-hotwords/no-dict | 9929/24168 | 1072/3285 | 11128/29244/45731 | 0.62/1.73 | 9892 |
| moss-transcribe-diarize-0.9b/project-index-hotwords/project-index | 9929/24168 | 1041/2891 | 11100/26672/45282 | 0.61/1.72 | 9896 |
| moss-transcribe-diarize-0.9b/project-index-hotwords/oracle | 9929/24168 | 933/2777 | 11459/27548/45991 | 0.59/1.74 | 10312 |
| moss-transcribe-diarize-0.9b/oracle-hotwords/raw | 10474/31684 | 0/0 | 10474/31684/47837 | 0.59/2.07 | n/a |
| moss-transcribe-diarize-0.9b/oracle-hotwords/no-dict | 10474/31684 | 695/1826 | 11480/33163/49797 | 0.63/2.12 | 10630 |
| moss-transcribe-diarize-0.9b/oracle-hotwords/project-index | 10474/31684 | 921/1986 | 11584/33170/49789 | 0.66/2.13 | 10631 |
| moss-transcribe-diarize-0.9b/oracle-hotwords/oracle | 10474/31684 | 1084/3067 | 11902/33840/50904 | 0.66/2.15 | 10949 |

CPU latency non-production: all latency/RSS readings are local CPU, not production-representative. No true streaming timestamps exist; “post-stop” is batch only. No post-stop optimisation is claimed.

## 6. not-evaluated

- None. All 36 × 48 readings evaluated.

## 7. Limits

- Native Voxt (macOS/Apple silicon/MLX) cannot run on this Linux CPU host; see `PLATFORM.md` and `/data/home/yale/voxt-validation/evidence/`.

- The portable analogue does not reproduce Voxt’s 8-bit/4-bit MLX quantisation, DFlash, live preview, KV reuse, speculative revision or turn-based revision.

- relay `verbatim` is baseline-asr-of-record, not independent human gold; semantic quality is not an independent judge verdict.

- Oracle is diagnostic only; no oracle arm can make a deployable go.

- No production path (`server/`, `src/`, `shared/`, `package.json`) was modified; audio/weights/references stay outside git.

