---
id: dsh-provider-m3-transcript-history
title: DSH provider M3：compression:none transcript reader、synchronizer 与 usage 读面
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - dsh-provider-m0-measured-contract
  - dsh-provider-m1-read-facets
goal_ac: AC-497
---
## Proposal
Deliver the DSH transcript-history read surface against the measured `compression:none` vN JSONL contract. Parse session history without launching DSH or inferring unsupported compressed content; keep the reader isolated to its selected DSH_HOME root and make unsupported zstd explicit.

## Plan
Implement a deterministic vN JSONL reader and normalizer under the DSH sessions leaf. Cover title and timestamp extraction, tool-call/result pairing, generation transitions, torn final lines, unknown and duplicate events, and absent usage fields. Exercise two independent DSH_HOME roots to prove isolation. Preserve prose-only rendering and return no fabricated token/cost metrics when usage is absent.

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-transcript-history.test.ts` exits 0 and verifies versioned JSONL parsing, event normalization, titles/timestamps, tool pairing, generation boundaries, torn-tail handling, unknown and duplicate event handling, and explicit zstd unsupported behavior.
- [ ] The same test verifies prose-only transcript output, absent usage fields remain absent rather than synthesized, and reading one DSH_HOME root cannot return data from a second root.
- [ ] `npm run typecheck` exits 0.

## DoD
The reader and synchronizer are exercised through the provider read path with sanitized fixtures and isolated roots. Tests establish deterministic handling of malformed/incomplete history and unsupported compression, accurate event pairing and metadata, and no fabricated usage metrics; no real external DSH dependency is required for CI.

## Touches
- `tasks/dsh-provider-m3-transcript-history.md`
- `server/modules/providers/list/dsh/sessions/transcript-reader.ts (new)`
- `server/modules/providers/list/dsh/sessions/transcript-normalizer.ts (new)`
- `server/modules/providers/list/dsh/sessions/session-synchronizer.ts (new)`
- `server/modules/providers/services/session-synchronizer.service.ts`
- `server/modules/providers/tests/dsh-transcript-history.test.ts (new)`
- `server/modules/providers/tests/fixtures/dsh-transcript-history-v1.jsonl (new)`