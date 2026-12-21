#!/usr/bin/env node
/**
 * GOAL-073 — the `engineering_case_search` MCP inventory criterion.
 *
 * Proves, against the SHIPPED sources and with a dynamic probe over a temporary
 * data root:
 *   1. the tool is REGISTERED when the case index is wired, and its deps bag is ONE
 *      read-only `query` verb — the module carries no writer and no filesystem access;
 *   2. its annotation row is `readOnlyHint: true`, so the shared-instance gate
 *      classifies it as `mcp.tool.read` and BOTH a Reader and a Writer are allowed;
 *   3. an UNCLASSIFIED synthetic tool is refused before any handler runs
 *      (default-deny), for a Reader, a Writer and an Owner alike;
 *   4. a real query over an ingested fixture validates against the tool's declared
 *      output schema and keeps the fail-closed verification reading.
 *
 * Read-only. Exit: 0 = pass; 1 = a violation; 2 = usage; 3 = not evaluated (the
 * dynamic probe could not run — never reported as 0).
 *
 * Usage: node scripts/verify-engineering-case-mcp-inventory.mjs --check [--root <tree>]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'server/modules/mcp-gateway/tools/read/mcp-engineering-case-search.ts';
const REGISTRAR = 'server/modules/mcp-gateway/mcp-read-tools-registry.ts';
const CONTRACT = 'server/modules/auth/shared-instance/contract.ts';

/** @param {string} root @param {string} relative @returns {string | null} */
function readText(root, relative) {
  try { return fs.readFileSync(path.join(root, relative), 'utf8'); } catch { return null; }
}

/** Static readings: the registration path and the read-only shape of the module. */
/** @param {string} root */
function checkStatic(root) {
  const violations = [];
  const readings = {};
  const tool = readText(root, TOOL);
  const registrar = readText(root, REGISTRAR);
  const contract = readText(root, CONTRACT);
  if (tool === null) violations.push(`${TOOL} is missing — the read surface did not land`);
  if (registrar === null) violations.push(`${REGISTRAR} is missing`);
  if (contract === null) violations.push(`${CONTRACT} is missing`);
  if (tool === null || registrar === null || contract === null) return { violations, readings };

  readings.registersWhenWired = registrar.includes('registerMcpEngineeringCaseSearchTool(') && registrar.includes('isEngineeringCaseSearchWired');
  if (!readings.registersWhenWired) violations.push(`${REGISTRAR} does not register engineering_case_search behind its deps guard`);
  readings.queryOnlyDeps = /\bcases:\s*\{\s*query\(/.test(tool);
  if (!readings.queryOnlyDeps) violations.push(`${TOOL} does not take a single \`query\` verb as its case source`);
  const banned = ['node:fs', 'writeFileSync', 'appendFileSync', 'ingest(', '.store', 'remove(', 'delete('];
  readings.writeSideEffects = banned.filter((token) => tool.includes(token));
  if (readings.writeSideEffects.length > 0) violations.push(`${TOOL} carries a write side effect: ${readings.writeSideEffects.join(', ')}`);
  readings.contractReadClass = contract.includes("'mcp.tool.read': { capability: 'metadata.read', surface: 'mcp' }");
  if (!readings.contractReadClass) violations.push(`${CONTRACT} no longer classifies mcp.tool.read as a Reader-readable metadata read`);
  return { violations, readings };
}

/** Builds the tsx probe that drives the real modules over a temp data root. */
/** @param {string} root @returns {string} */
function probeSource(root) {
  /** @param {string} relative @returns {string} */
  const at = (relative) => JSON.stringify(path.join(root, relative));
  return [
    "import fs from 'node:fs';",
    `const { z } = await import(${JSON.stringify(path.join(root, 'node_modules/zod/index.js'))});`,
    `const { createEngineeringCaseIndex } = await import(${at('server/modules/observation/engineering-cases.ts')});`,
    `const toolModule = await import(${at(TOOL)});`,
    `const { MCP_TOOL_ANNOTATIONS } = await import(${at('server/modules/mcp-gateway/mcp-tool-annotations.ts')});`,
    `const { MCP_TOOL_ERROR_CODES } = await import(${at('server/modules/mcp-gateway/mcp-tool-error-codes.ts')});`,
    `const { assertSharedInstanceToolCall } = await import(${at('server/modules/mcp-gateway/mcp-gateway.gate.ts')});`,
    `const { classifyMcpToolOperation, createMcpToolAuthorizer } = await import(${at('server/modules/auth/shared-instance/mcp-gate.ts')});`,
    'const readings = {};',
    "const name = toolModule.ENGINEERING_CASE_SEARCH_TOOL_NAME;",
    'readings.toolName = name;',
    'const annotations = MCP_TOOL_ANNOTATIONS[name];',
    'readings.readOnlyHint = annotations?.readOnlyHint ?? null;',
    'readings.operationClass = classifyMcpToolOperation(annotations?.readOnlyHint);',
    'readings.errorCodes = [...(MCP_TOOL_ERROR_CODES[name] ?? [])].sort();',
    // (2) Reader and Writer may both call it, and the operation is mcp.tool.read.
    "const roles = { reader: 'reader', writer: 'writer' };",
    'const gate = createMcpToolAuthorizer({ enabled: () => true, resolveRole: (userId) => roles[userId] ?? null });',
    'for (const role of ["reader", "writer"]) {',
    '  const verdict = gate({ userId: role, tokenId: `token-${role}` }, name, classifyMcpToolOperation(annotations?.readOnlyHint));',
    '  readings[`${role}Allowed`] = verdict.allowed;',
    '  readings[`${role}Operation`] = verdict.operation;',
    '  readings[`${role}Capability`] = verdict.capability;',
    '}',
    // (3) An unclassified tool is refused before the handler runs, for every role.
    'let handlerRuns = 0;',
    'const call = (userId, tool, readOnlyHint) => {',
    '  assertSharedInstanceToolCall(gate, { userId, tokenId: `token-${userId}` }, tool, readOnlyHint);',
    '  handlerRuns += 1;',
    '};',
    'readings.unclassifiedDenied = 0;',
    'for (const role of ["reader", "writer", "owner"]) {',
    '  try { call(role, "synthetic_unclassified_tool", null); } catch (error) {',
    '    if (error?.code === "SHARED_INSTANCE_FORBIDDEN") readings.unclassifiedDenied += 1;',
    '  }',
    '}',
    'readings.handlerRuns = handlerRuns;',
    // (4) A real query over an ingested fixture validates against the declared schema.
    'const BASE = 1797000000000;',
    'const index = createEngineeringCaseIndex({ directory: process.env.ENGCASE_INVENTORY_DIR, now: () => BASE });',
    'const readable = { kind: "verified_solution", title: "Probe solution", state: "verified",',
    '  summary: { taskId: "task-probe", goalId: "GOAL-073" }, sourceRefs: [{ kind: "quay-task", ref: "task-probe", revision: "rev-1" }],',
    '  evidenceRefs: [{ kind: "commit", ref: "abc1234" }], sourceRevision: "rev-1", sourceFingerprint: "fp-1", observedAt: BASE };',
    'const unreadable = { kind: "engineering_decision", title: "Probe decision", state: "verified",',
    '  summary: { goalId: "GOAL-073" }, sourceRefs: [{ kind: "knowledge-fact", ref: "inventory:probe", revision: "rev-2" }],',
    '  evidenceRefs: [{ kind: "test", ref: "probe-test" }], sourceRevision: "rev-2", sourceFingerprint: "fp-2", observedAt: BASE };',
    'index.ingestDraft(readable, { readable: true });',
    'index.ingestDraft(unreadable, { readable: false });',
    'const payload = await toolModule.buildEngineeringCaseSearch({ text: "Probe" }, { cases: index });',
    'const parsed = z.object(toolModule.MCP_ENGINEERING_CASE_SEARCH_OUTPUT_SCHEMA).safeParse(payload);',
    'readings.outputValid = parsed.success;',
    'readings.outputIssue = parsed.success ? null : JSON.stringify(parsed.error.issues);',
    'readings.total = payload.total;',
    'readings.verifications = payload.cases.map((hit) => hit.verification).sort();',
    'readings.unreadableVerified = payload.cases.some((hit) => hit.caseKey.includes("engcase:") && hit.verification === "verified" && hit.sourceAvailability.some((source) => source.availability !== "available"));',
    'let invalidRejected = false;',
    'try { toolModule.readEngineeringCaseSearchInput({ mode: "fuzzy" }); } catch (error) { invalidRejected = error?.code === "INVALID_ARGUMENT"; }',
    'readings.invalidModeRejected = invalidRejected;',
    "console.log('READINGS ' + JSON.stringify(readings));",
  ].join('\n');
}

/** @param {string} root */
function runProbe(root) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'engcase-mcp-inventory-'));
  const probe = path.join(directory, 'probe.mts');
  fs.writeFileSync(probe, probeSource(root));
  const env = { ...process.env, ENGCASE_INVENTORY_DIR: path.join(directory, 'cases'), JWT_SECRET: process.env.JWT_SECRET ?? 'mcp-inventory-probe' };
  const result = spawnSync('npx', ['tsx', '--tsconfig', path.join(root, 'server/tsconfig.json'), probe], {
    cwd: root, encoding: 'utf8', timeout: 180_000, env,
  });
  fs.rmSync(directory, { recursive: true, force: true });
  if (result.error || result.status === null) {
    return { status: 'not-evaluated', detail: result.error ? String(result.error) : 'probe did not exit' };
  }
  if (result.status !== 0) return { status: 'failed', detail: String(result.stderr ?? result.stdout ?? '').slice(-1600) };
  const line = String(result.stdout).split('\n').find((entry) => entry.startsWith('READINGS '));
  if (line === undefined) return { status: 'not-evaluated', detail: 'probe printed no READINGS line' };
  try { return { status: 'ran', readings: JSON.parse(line.slice('READINGS '.length)) }; }
  catch (error) { return { status: 'not-evaluated', detail: `probe readings were not JSON: ${error instanceof Error ? error.message : String(error)}` }; }
}

function main() {
  const argv = process.argv.slice(2);
  if (!argv.includes('--check')) {
    console.error('usage: node scripts/verify-engineering-case-mcp-inventory.mjs --check [--root <tree>]');
    process.exit(2);
  }
  let root = SCRIPT_ROOT;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--root') {
      const value = argv[index + 1];
      if (value === undefined) { console.error('--root needs a directory'); process.exit(2); }
      root = path.resolve(value);
      index += 1;
    } else if (argv[index] !== '--check') { console.error(`unknown argument: ${argv[index]}`); process.exit(2); }
  }

  const { violations, readings } = checkStatic(root);
  for (const [key, value] of Object.entries(readings)) console.log(`static.${key}=${JSON.stringify(value)}`);

  const probe = runProbe(root);
  if (probe.status === 'not-evaluated') {
    console.error(`NOT-EVALUATED: ${probe.detail}`);
    console.log('verdict=NOT-EVALUATED');
    process.exit(3);
  }
  if (probe.status === 'failed') violations.push(`dynamic probe failed: ${probe.detail}`);
  if (probe.readings !== undefined) {
    for (const [key, value] of Object.entries(probe.readings)) console.log(`dynamic.${key}=${JSON.stringify(value)}`);
    const read = probe.readings;
    if (read.toolName !== 'engineering_case_search') violations.push(`unexpected tool name ${String(read.toolName)}`);
    if (read.readOnlyHint !== true || read.operationClass !== 'read') violations.push('the tool is not declared read-only stress: readOnlyHint must be true');
    for (const role of ['reader', 'writer']) {
      if (read[`${role}Allowed`] !== true) violations.push(`a ${role} principal is NOT allowed to call the tool`);
      if (read[`${role}Operation`] !== 'mcp.tool.read') violations.push(`a ${role} decision is ${String(read[`${role}Operation`])}, not mcp.tool.read`);
      if (read[`${role}Capability`] !== 'metadata.read') violations.push(`a ${role} decision carries ${String(read[`${role}Capability`])}, not metadata.read`);
    }
    if (read.unclassifiedDenied !== 3) violations.push(`an unclassified tool was refused for ${String(read.unclassifiedDenied)}/3 roles, not 3`);
    if (read.handlerRuns !== 0) violations.push('a handler ran for a refused call — the gate must refuse BEFORE the body');
    if (read.outputValid !== true) violations.push(`the tool output does not validate against its declared outputSchema: ${String(read.outputIssue)}`);
    if (read.total !== 2) violations.push(`expected 2 fixture cases, saw ${String(read.total)}`);
    if (read.unreadableVerified !== false) violations.push('a case whose source is unavailable was reported verified — fail-closed broke');
    if (!Array.isArray(read.verifications) || read.verifications[0] !== 'unverified') violations.push(`expected an unverified reading for the unreadable source, saw ${JSON.stringify(read.verifications)}`);
    if (read.invalidModeRejected !== true) violations.push('a bad `mode` was not refused with INVALID_ARGUMENT by the handler');
  }

  if (violations.length > 0) {
    for (const violation of violations) console.error(`FAIL: ${violation}`);
    console.log(`verdict=FAIL violations=${violations.length}`);
    process.exit(1);
  }
  console.log('verdict=PASS');
}

main();
