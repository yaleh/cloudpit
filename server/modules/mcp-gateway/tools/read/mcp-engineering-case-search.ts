/**
 * `engineering_case_search` — the READ-ONLY MCP face of the engineering case index
 * (GOAL-073). It exposes `queryEngineeringCases`' deterministic exact/prefix/substring
 * reading and its kind/status/task/goal/commit/source-revision/source filters without
 * adding a second query implementation: the injected source IS the case index, whose
 * `query` already runs that one function over the durable store.
 *
 * WHAT A CALLER GETS: every hit carries the stored `sourceRefs` and `evidenceRefs`, the
 * CURRENT availability of each source (`available` / `missing` / `unknown`), and the
 * query's own `verification` reading. FAIL-CLOSED is inherited, not re-decided here: a
 * verified case whose source has no successful read on record comes back `unverified`
 * with the reason, so a caller can never read a conclusion the index could not read.
 *
 * READ-ONLY BY CONSTRUCTION: the deps bag is one `query` verb over already-read rows.
 * The tool has no writer, no filesystem access and no store handle, so it cannot
 * mutate the index or copy a transcript into anything. It is registered ALONGSIDE the
 * stage-3 table (like `knowledge_facts`) through the same audited seam and the same
 * `cloudcli:read` scope, so it inherits the audit row, the scope refusal and the
 * shared-instance role gate (classification: `mcp.tool.read`).
 *
 * Consumers: `mcp-read-tools-registry.ts` (registration), the gateway barrel
 * (`index.ts`, which re-exports the names/schemas for the inventory criterion), and
 * `tests/mcp-engineering-case-search.test.ts`.
 */
import { z } from 'zod';

import {
  ENGINEERING_CASE_KINDS,
  ENGINEERING_CASE_QUERY_MODES,
  ENGINEERING_CASE_SOURCE_KINDS,
  ENGINEERING_CASE_STATES,
  type EngineeringCaseQuery,
  type EngineeringCaseQueryHit,
  type EngineeringCaseQueryMode,
} from '@/modules/observation/index.js';
import type { McpToolInputSchema } from '@/shared/mcp-contract/index.js';

import { MCP_ERROR_CODES, McpToolError } from '../shared/mcp-error-envelope.js';
import type { McpReadToolSeam } from '../shared/mcp-read-contract.js';

/** The tool name on the wire. */
export const ENGINEERING_CASE_SEARCH_TOOL_NAME = 'engineering_case_search';

/** The scope the tool requires; it mutates nothing. */
export const ENGINEERING_CASE_SEARCH_REQUIRED_SCOPE = 'cloudcli:read';

/** Default page size (the query's own ordering decides which hits a page keeps). */
export const ENGINEERING_CASE_SEARCH_DEFAULT_LIMIT = 50;
/** Upper bound the declared schema enforces, mirrored by the handler. */
export const ENGINEERING_CASE_SEARCH_MAX_LIMIT = 200;

export const ENGINEERING_CASE_SEARCH_DESCRIPTION =
  'Search the engineering case index (verified solutions, failed experiments and engineering decisions) and read back each case\'s source and evidence references plus the CURRENT availability of every source. Matching is DETERMINISTIC, never semantic: `mode` is "exact" / "prefix" / "substring" (default "substring") against the case title and its bounded structured summary. Filters are a conjunction: `kind`, `status` (verified/candidate/superseded/stale/unknown), `task`, `goal`, `commit` (prefix), `sourceRevision`, `sourceKind` and an exact `source` address ("kind:ref"). Each hit says whether it is `verified` RIGHT NOW — a case whose source cannot currently be read is `unverified` with a `verificationReason`, so an unreadable source never yields a verified conclusion. `total` counts every match and `truncated` says whether `limit` cut the page.';

/** The read-only source the tool queries — structurally the engineering case index. */
export type McpEngineeringCaseSearchDeps = {
  cases: { query(query?: EngineeringCaseQuery): EngineeringCaseQueryHit[] };
};

/** The presentation pieces the registrar reads from its one table. */
export type McpEngineeringCaseSearchRegistration = {
  name: string;
  description: string;
  requiredScope: string;
  inputSchema: McpToolInputSchema;
  outputSchema: z.ZodRawShape;
};

/** The advertised argument shape; enums make a bad mode/kind/status a wire-level refusal. */
export const MCP_ENGINEERING_CASE_SEARCH_INPUT_SCHEMA: McpToolInputSchema = {
  text: z.string().min(1).optional(),
  mode: z.enum(ENGINEERING_CASE_QUERY_MODES).optional(),
  kind: z.enum(ENGINEERING_CASE_KINDS).optional(),
  status: z.enum(ENGINEERING_CASE_STATES).optional(),
  task: z.string().min(1).optional(),
  goal: z.string().min(1).optional(),
  commit: z.string().min(1).optional(),
  sourceRevision: z.string().min(1).optional(),
  sourceKind: z.enum(ENGINEERING_CASE_SOURCE_KINDS).optional(),
  source: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(ENGINEERING_CASE_SEARCH_MAX_LIMIT).optional(),
};

const sourceRefSchema = z.object({ kind: z.string(), ref: z.string() });
const sourceReadingSchema = z.object({
  kind: z.string(), ref: z.string(), address: z.string(),
  availability: z.enum(['available', 'missing', 'unknown']),
});
const hitSchema = z.object({
  caseKey: z.string(), kind: z.string(), title: z.string(), state: z.string(), score: z.number(),
  matchedFields: z.array(z.string()), summary: z.record(z.string(), z.unknown()),
  sourceRefs: z.array(sourceRefSchema), evidenceRefs: z.array(sourceRefSchema),
  observedAt: z.number(), sourceAvailability: z.array(sourceReadingSchema),
  verification: z.enum(['verified', 'unverified']), verificationReason: z.string().nullable(),
});

/** The advertised success shape: the normalized query plus the page and its total. */
export const MCP_ENGINEERING_CASE_SEARCH_OUTPUT_SCHEMA: z.ZodRawShape = {
  query: z.record(z.string(), z.unknown()),
  total: z.number(),
  returned: z.number(),
  truncated: z.boolean(),
  cases: z.array(hitSchema),
};

export type McpEngineeringCaseSearchPayload = {
  query: EngineeringCaseQuery;
  total: number;
  returned: number;
  truncated: boolean;
  cases: EngineeringCaseQueryHit[];
};

function invalid(path: string, message: string): McpToolError {
  return new McpToolError(MCP_ERROR_CODES.INVALID_ARGUMENT, message, false, { fields: [{ path, problem: 'invalid' }] });
}

function readString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') throw invalid(key, `The \`${key}\` argument must be a non-empty string.`);
  return value;
}

function readEnum<T extends string>(args: Record<string, unknown>, key: string, allowed: readonly T[]): T | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw invalid(key, `The \`${key}\` argument must be one of ${allowed.join(', ')}.`);
  }
  return value as T;
}

function readLimit(args: Record<string, unknown>): number {
  const value = args.limit;
  if (value === undefined) return ENGINEERING_CASE_SEARCH_DEFAULT_LIMIT;
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > ENGINEERING_CASE_SEARCH_MAX_LIMIT) {
    throw invalid('limit', `The \`limit\` argument must be an integer from 1 to ${ENGINEERING_CASE_SEARCH_MAX_LIMIT}.`);
  }
  return value;
}

/**
 * Turns declared arguments into the index's own query. Kept exported so a direct
 * caller (the criterion) validates through the SAME code the wire handler runs.
 */
export function readEngineeringCaseSearchInput(args: Record<string, unknown>): { query: EngineeringCaseQuery; limit: number } {
  const text = readString(args, 'text');
  const mode = readEnum(args, 'mode', ENGINEERING_CASE_QUERY_MODES) as EngineeringCaseQueryMode | undefined;
  const kind = readEnum(args, 'kind', ENGINEERING_CASE_KINDS);
  const status = readEnum(args, 'status', ENGINEERING_CASE_STATES);
  const task = readString(args, 'task');
  const goal = readString(args, 'goal');
  const commit = readString(args, 'commit');
  const sourceRevision = readString(args, 'sourceRevision');
  const sourceKind = readEnum(args, 'sourceKind', ENGINEERING_CASE_SOURCE_KINDS);
  const source = readString(args, 'source');
  return {
    query: {
      ...(text === undefined ? {} : { text }),
      ...(mode === undefined ? {} : { mode }),
      ...(kind === undefined ? {} : { kind }),
      ...(status === undefined ? {} : { status }),
      ...(task === undefined ? {} : { task }),
      ...(goal === undefined ? {} : { goal }),
      ...(commit === undefined ? {} : { commit }),
      ...(sourceRevision === undefined ? {} : { sourceRevision }),
      ...(sourceKind === undefined ? {} : { sourceKind }),
      ...(source === undefined ? {} : { source }),
    },
    limit: readLimit(args),
  };
}

/**
 * Runs one read-only search. The page is cut HERE (not by the index) so `total`
 * counts every match and `truncated` is a reading rather than a guess.
 */
export async function buildEngineeringCaseSearch(
  args: Record<string, unknown>,
  deps: McpEngineeringCaseSearchDeps,
): Promise<McpEngineeringCaseSearchPayload> {
  const { query, limit } = readEngineeringCaseSearchInput(args);
  const hits = deps.cases.query(query);
  const page = hits.slice(0, limit);
  return { query, total: hits.length, returned: page.length, truncated: hits.length > limit, cases: page };
}

/** Narrows a full deps bag to a wired `engineeringCases` bag. */
export function isEngineeringCaseSearchWired<D extends object>(
  deps: D,
): deps is D & { engineeringCases: McpEngineeringCaseSearchDeps } {
  return (deps as { engineeringCases?: unknown }).engineeringCases !== undefined;
}

/** Registers `engineering_case_search` through the audited registration seam. */
export function registerMcpEngineeringCaseSearchTool(
  seam: McpReadToolSeam,
  deps: McpEngineeringCaseSearchDeps,
  registration: McpEngineeringCaseSearchRegistration,
): void {
  seam({
    name: registration.name,
    description: registration.description,
    requiredScope: registration.requiredScope,
    inputSchema: registration.inputSchema,
    outputSchema: registration.outputSchema,
    handler: (args) => buildEngineeringCaseSearch(args, deps),
  });
}
