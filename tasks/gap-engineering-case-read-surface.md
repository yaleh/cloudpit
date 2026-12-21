---
id: gap-engineering-case-read-surface
title: 为 engineering case index 提供只读 MCP 查询入口与授权分类
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-engineering-case-production-composition
---
## Proposal

GOAL-073 的 case index 目前只有库与 benchmark，没有任何公开读面：MCP 工具表与 REST 挂载里都没有工程 case 查询，`knowledge_facts` 也不是它的替代品。本任务新增只读 MCP 工具 `engineering_case_search`，复用 `queryEngineeringCases` 的 exact/prefix/substring 与 kind/status/task/goal/commit/sourceRevision 过滤，返回每条 case 的 sourceRefs、evidenceRefs 与当前 source availability；source 读取失败或 unknown 时不得返回 verified。同步 MCP 工具注释、错误码、outputSchema 与 shared-instance 的 `mcp.tool.read` 分类，未分类入口必须 default-deny，且本工具不得产生任何写副作用。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/mcp-gateway/tests/mcp-engineering-case-search.test.ts` exits 0 and proves every declared filter, provenance/evidence readback, fail-closed verification on read-error sources, stable ordering, and INVALID_ARGUMENT on bad mode/kind/status/limit.
- [x] `node scripts/verify-engineering-case-mcp-inventory.mjs --check` exits 0 and proves the tool is classified as `mcp.tool.read` (Reader and Writer allowed), an unclassified synthetic tool is refused before any handler runs, and the tool's output validates against its declared outputSchema.

## DoD

A real MCP gateway request over an ingested fixture returns cases with source and evidence references and current availability, and the same request under a Reader and a Writer principal is allowed while an unclassified entry is refused; the tool is read-only and stores no transcript content.

该轴仍暗,理由:本任务只在既有 mcp-gateway 读工具包内新增一个叶子模块与其注册/分类行，未改包边界、依赖方向或公开 L_D/L_G 子包读数，无数字读数可记。

## Touches

- server/modules/mcp-gateway/tools/read/mcp-engineering-case-search.ts (new)
- server/modules/mcp-gateway/mcp-read-tools-registry.ts
- server/modules/mcp-gateway/mcp-tool-annotations.ts
- server/modules/mcp-gateway/mcp-tool-error-codes.ts
- server/modules/mcp-gateway/index.ts
- server/modules/observation/index.ts
- server/modules/auth/shared-instance/contract.ts
- server/modules/mcp-gateway/tests/mcp-engineering-case-search.test.ts (new)
- server/modules/mcp-gateway/tests/mcp-tool-annotations.test.ts
- server/modules/mcp-gateway/tests/mcp-error-vocabulary.test.ts
- scripts/verify-engineering-case-mcp-inventory.mjs (new)
- tasks/gap-engineering-case-read-surface.md

## Blocker

**2026-12-21T05:20:21.882Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet-pin-freshness.test.ts:   AssertionError [ERR_ASSERTION]: ratchet-freshness: lineBudget <total> pin=312780 measured=312790 — 实测高于 pin（回归已发生） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,static/typecheck changed=-]
- run_id：wk-prod-anchor
- session_id：6e26d43e-de0e-4342-81e4-e78acc085921
