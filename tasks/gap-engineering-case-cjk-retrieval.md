---
id: gap-engineering-case-cjk-retrieval
title: engineering case 检索的 CJK 规范化与中文基准
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

engineering case 的检索是 `toLowerCase()` + `===` / `startsWith` / `includes`，没有任何 Unicode 规范化；而本项目的 Quay task/goal 标题、`（待外部）` 之类标记、以及全角标点在实际使用中很常见。现有 retrieval fixture 的 CJK 字符数为 0（8139 字符里 0 个汉字），所以 `recall@k=1.000` 只证明英文 sanitized 数据，不覆盖本项目的真实中文标题与中文提问。本任务只改查询规范化与中文基准，不改 case 存储、白名单投影、不复制 transcript：在一处对查询与比较两侧做 NFKC、全角 ASCII 折叠、空白折叠与控制字符剔除，并用真实中文标题的 sanitized fixture 分别度量“原话 / 同义改写 / 中英混写”三类 recall，据读数决定是否值得引入别名或 embedding。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/engineering-case-cjk-query.test.ts` exits 0 and proves full-width punctuation/hyphen, full-width Latin, doubled spaces and mixed-case ASCII all normalize to the same reading, Chinese title substring still matches, two distinct sources are never merged by normalization, and a normalizer change cannot alter stored caseKeys or fingerprints.
- [x] `node scripts/benchmark-engineering-case-retrieval.mjs --fixture server/modules/observation/tests/fixtures/engineering-cases.zh.json --json` exits 0 and emits per-class recall (verbatim / paraphrase / mixed-language), source correctness, stale-result rate and incremental ingest cost; the fixture reports a non-zero CJK character count and the report names which class loses recall rather than a single aggregate.

## DoD

A sanitized Chinese fixture built from real task/goal title shapes is ingested through the production case index and queried through `queryEngineeringCases`; verbatim and mixed-language queries recover their cases, and the report states the measured paraphrase recall so a follow-up（别名或 embedding）能被读数驱动而不是猜测；stored cases/fingerprints remain unchanged by normalization.

## Evidence

- AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/engineering-case-cjk-query.test.ts` → exit 0，4/4 pass。用例覆盖：全角 Latin、全角标点、CJK/ASCII 连字符变体、全角/表意空格、双空格与大小写混合折叠为同一读数；中文标题/摘要子串仍命中；两个地址不同的 source 规范化标题相同也不合并（两个 caseKey）；caseKey 用独立 sha256 从原始 `kind\naddress` 重算相等，fingerprint 等于原始 snapshot 的 `fingerprintEngineeringCaseSource`，且折叠标题后的 fingerprint 不同 ⇒ 规范化不进入存储。
- AC2 `node scripts/benchmark-engineering-case-retrieval.mjs --fixture server/modules/observation/tests/fixtures/engineering-cases.zh.json --json` → exit 0；`fixture.cjkCharacters=410`（`requiresCjk=true`）；`metrics.recallByClass={"verbatim":1,"mixed_language":1,"paraphrase":0}`，`weakestRecallClass={class:"paraphrase",recall:0,gating:false}`（paraphrase 为诊断类，不并入 gated 均值）；`sourceCorrectness=1`、`staleResultRate=0.111`（不可读源命中计入 unknown）、`duplicateRate=0`、`incrementalReingested=6`/`incrementalSkipped=24`。
- 证据：`docs/evidence/gap-engineering-case-cjk-retrieval.json` 由同一命令加 `--task gap-engineering-case-cjk-retrieval --out` 生成，`fixture.sha256=sha256:9a8330a024739ca68c586a2c261326f0644d6ff5ce248cb8e482172ef0075c25`；两次运行 stdout 字节相同（无时间戳/临时路径），evidence 的 metrics 与 fixture sha 和 stdout 逐项一致。
- 输出稳定性：基准报告只含 fixture 相对路径、SHA 与 source fingerprints，不含 worktree 绝对路径；`queryEngineeringCases` 纯函数路径在测试中另以 `availableSources=cursors` 直接断言中文查询命中。
- 架构读数：`architecture-ratchet` lineBudget total=312785 与 pinned 312785 相等（新叶子 31 行，query 文件 259 行，均 ≤260）；`server-import-cycle-budget` 全树 SCC 仍为 [6,3]，未新增模块目录或依赖环；新增 `scripts/suite-duration-baseline.tsv` 行（3342ms，新测试文件的派发顺序提示）使 AC7 覆盖 ≥90%。

该轴仍暗,理由:本任务只新增 observation 内的查询规范化叶与中文 fixture/基准，未新增模块目录或依赖环（server-import-cycle-budget SCC 仍为 [6,3]，architecture-ratchet lineBudget total=312785 不变），无新的 L_D/L_G 读数。

## Touches

- server/modules/observation/engineering-case-query.ts
- server/modules/observation/engineering-case-query-normalize.ts (new)
- server/modules/observation/tests/engineering-case-cjk-query.test.ts (new)
- server/modules/observation/tests/fixtures/engineering-cases.zh.json (new)
- scripts/benchmark-engineering-case-retrieval.mjs
- scripts/suite-duration-baseline.tsv
- docs/evidence/gap-engineering-case-cjk-retrieval.json (new)
- tasks/gap-engineering-case-cjk-retrieval.md