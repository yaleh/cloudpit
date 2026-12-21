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

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/engineering-case-cjk-query.test.ts` exits 0 and proves full-width punctuation/hyphen, full-width Latin, doubled spaces and mixed-case ASCII all normalize to the same reading, Chinese title substring still matches, two distinct sources are never merged by normalization, and a normalizer change cannot alter stored caseKeys or fingerprints.
- [ ] `node scripts/benchmark-engineering-case-retrieval.mjs --fixture server/modules/observation/tests/fixtures/engineering-cases.zh.json --json` exits 0 and emits per-class recall (verbatim / paraphrase / mixed-language), source correctness, stale-result rate and incremental ingest cost; the fixture reports a non-zero CJK character count and the report names which class loses recall rather than a single aggregate.

## DoD

A sanitized Chinese fixture built from real task/goal title shapes is ingested through the production case index and queried through `queryEngineeringCases`; verbatim and mixed-language queries recover their cases, and the report states the measured paraphrase recall so a follow-up（别名或 embedding）能被读数驱动而不是猜测；stored cases/fingerprints remain unchanged by normalization.

## Touches

- server/modules/observation/engineering-case-query.ts
- server/modules/observation/engineering-case-query-normalize.ts (new)
- server/modules/observation/tests/engineering-case-cjk-query.test.ts (new)
- server/modules/observation/tests/fixtures/engineering-cases.zh.json (new)
- scripts/benchmark-engineering-case-retrieval.mjs
- scripts/suite-duration-baseline.tsv
- docs/evidence/engineering-case-retrieval-zh.json (new)
- tasks/gap-engineering-case-cjk-retrieval.md