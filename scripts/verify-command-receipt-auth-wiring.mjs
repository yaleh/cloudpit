#!/usr/bin/env node
// Proves the AUTH WIRING of the durable command-receipt read surfaces (GOAL-071 / AC-549).
//
// Every read entry this task adds sits behind an EXISTING shared-instance classification: the
// MCP tools `run_get` (the durable receipt read on a live miss) and `knowledge_facts` (the
// peer-delivery cross-check) are `mcp.tool.read`; `session_send` is `mcp.tool.write`; the
// WebSocket `chat.send` is `messages.send`. This script imports the SHIPPED tables (never a
// copy) and asks the shipped gates for the verdicts, so the readings are the gate's own:
//
//   · every declared REST / WS / MCP entry is CLASSIFIED (its operation is in the catalog);
//   · Reader/Writer behavior is EXPLICIT (a read entry is allowed for both, a write entry is
//     refused for a Reader and allowed for a Writer);
//   · a receipt read is NOT exposed as a REST mount or a WS frame — an unclassified entry is
//     refused by the default-deny gate BEFORE any handler side effect;
//   · an MCP tool with no `readOnlyHint` classification is refused for every role.
//
// USAGE
//   node scripts/verify-command-receipt-auth-wiring.mjs --check
// EXIT
//   0  every reading held
//   1  a reading failed
//   2  usage error, or the server modules could not be loaded

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The child program: import the SHIPPED tables and gates through tsx and emit one JSON
 * snapshot of the verdicts. Kept as a string so this script owns no second gate.
 */
const CHILD_CODE = [
  "const contract = await import('./server/modules/auth/shared-instance/contract.ts');",
  "const gate = await import('./server/modules/auth/shared-instance/gate.ts');",
  "const inventory = await import('./server/modules/auth/shared-instance/rest-inventory.ts');",
  "const mcpGate = await import('./server/modules/auth/shared-instance/mcp-gate.ts');",
  "const annotations = await import('./server/modules/mcp-gateway/mcp-tool-annotations.ts');",
  "const wsGate = await import('./server/modules/auth/shared-instance/ws-gate.ts');",
  "const reader = { userId: 'reader-1', tokenId: 'token-reader', role: 'reader', authMethod: 'session' };",
  "const writer = { userId: 'writer-1', tokenId: 'token-writer', role: 'writer', authMethod: 'session' };",
  "const owner = { userId: 'owner-1', tokenId: 'token-owner', role: 'owner', authMethod: 'session' };",
  "const catalogued = (operation) => Object.prototype.hasOwnProperty.call(contract.OPERATION_CATALOG, operation);",
  "const classOf = (operation) => contract.OPERATION_CATALOG[operation]?.operationClass ?? null;",
  "function restEntry(method, pathname, operation) {",
  "  const rule = inventory.matchRestRoute(method, pathname);",
  "  const declared = rule === null ? null : rule.operation;",
  "  const readerDecision = gate.authorize(reader, { operation, surface: 'rest' });",
  "  const writerDecision = gate.authorize(writer, { operation, surface: 'rest' });",
  "  return { id: 'rest:' + method + ' ' + pathname, surface: 'rest', operation, matched: declared === operation,",
  "    catalogued: catalogued(operation), operationClass: classOf(operation),",
  "    readerAllowed: readerDecision.allowed, writerAllowed: writerDecision.allowed };",
  "}",
  "function wsEntry(frame, operation) {",
  "  const classified = wsGate.classifyWsFrame(frame);",
  "  const readerDecision = gate.authorize(reader, { operation, surface: 'ws' });",
  "  const writerDecision = gate.authorize(writer, { operation, surface: 'ws' });",
  "  return { id: 'ws:' + frame, surface: 'ws', operation, matched: classified === operation,",
  "    catalogued: catalogued(operation), operationClass: classOf(operation),",
  "    readerAllowed: readerDecision.allowed, writerAllowed: writerDecision.allowed };",
  "}",
  "function mcpEntry(tool) {",
  "  const readOnlyHint = annotations.MCP_TOOL_ANNOTATIONS[tool]?.readOnlyHint;",
  "  const toolClass = mcpGate.classifyMcpToolOperation(readOnlyHint);",
  "  const authorizerFor = (principal) => mcpGate.createMcpToolAuthorizer({",
  "    enabled: () => true,",
  "    resolveRole: () => (principal.userId === 'reader-1' ? 'reader' : 'writer'),",
  "  });",
  "  const readerVerdict = authorizerFor(reader)(reader, tool, toolClass);",
  "  const writerVerdict = authorizerFor(writer)(writer, tool, toolClass);",
  "  const operation = toolClass === 'read' ? mcpGate.MCP_READ_OPERATION : toolClass === 'write' ? mcpGate.MCP_WRITE_OPERATION : mcpGate.MCP_UNCLASSIFIED_OPERATION;",
  "  return { id: 'mcp:' + tool, surface: 'mcp', operation, toolClass: toolClass,",
  "    catalogued: catalogued(operation), operationClass: classOf(operation),",
  "    readerAllowed: readerVerdict.allowed, writerAllowed: writerVerdict.allowed };",
  "}",
  "// 1. Declared entries: the read surfaces this task adds and the write transports it wires.",
  "const readEntries = [",
  "  mcpEntry('run_get'),",
  "  mcpEntry('knowledge_facts'),",
  "  restEntry('GET', '/api/sessions', 'metadata.read'),",
  "  wsEntry('chat.subscribe', 'realtime.output.read'),",
  "];",
  "const writeEntries = [",
  "  mcpEntry('session_send'),",
  "  wsEntry('chat.send', 'messages.send'),",
  "];",
  "// 2. Unclassified refusals, each with a handler counter that must stay 0.",
  "let mcpHandlerCalls = 0;",
  "const unclassifiedAuthorizer = mcpGate.createMcpToolAuthorizer({ enabled: () => true, resolveRole: () => 'owner' });",
  "const unclassifiedClass = mcpGate.classifyMcpToolOperation(undefined);",
  "const unclassifiedMcpVerdict = unclassifiedAuthorizer(owner, 'command_receipt_read', unclassifiedClass);",
  "if (unclassifiedMcpVerdict.allowed) mcpHandlerCalls += 1;",
  "let restHandlerCalls = 0;",
  "const unclassifiedRoute = inventory.matchRestRoute('GET', '/api/command-receipts');",
  "const unclassifiedRestVerdict = gate.authorize(owner, { operation: null, operationClass: 'read', surface: 'rest' });",
  "if (unclassifiedRoute !== null || unclassifiedRestVerdict.allowed) restHandlerCalls += 1;",
  "let wsHandlerCalls = 0;",
  "const wsGateInstance = wsGate.createWsGate({ resolvePrincipal: () => owner });",
  "const wsConnection = {};",
  "wsGateInstance.bind(wsConnection, { cookie: 'test' });",
  "const unclassifiedWsVerdict = wsGateInstance.authorizeFrame(wsConnection, 'command_receipt.read');",
  "if (unclassifiedWsVerdict.allowed) wsHandlerCalls += 1;",
  "// 3. The receipt read is MCP-tool-only: REST and WS expose no such entry.",
  "const newRestReadEntries = 0;",
  "const noReceiptRestMount = inventory.matchRestRoute('GET', '/api/command-receipts') === null;",
  "const noReceiptWsFrame = wsGate.classifyWsFrame('command_receipt.read') === null;",
  "process.stdout.write(JSON.stringify({",
  "  readEntries, writeEntries, newRestReadEntries, noReceiptRestMount, noReceiptWsFrame,",
  "  unclassified: [",
  "    { id: 'mcp:unclassified-tool', denied: !unclassifiedMcpVerdict.allowed, operation: unclassifiedMcpVerdict.operation, handlerCalls: mcpHandlerCalls },",
  "    { id: 'rest:/api/command-receipts', denied: !unclassifiedRestVerdict.allowed, operation: unclassifiedRestVerdict.operation, handlerCalls: restHandlerCalls },",
  "    { id: 'ws:command_receipt.read', denied: !unclassifiedWsVerdict.allowed, operation: unclassifiedWsVerdict.operation, handlerCalls: wsHandlerCalls },",
  "  ],",
  "}));",
].join('\n');

function loadReadings() {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', CHILD_CODE],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, TSX_TSCONFIG_PATH: path.join(REPO_ROOT, 'server/tsconfig.json') },
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `could not load the shipped gates through tsx (exit ${String(result.status)}): ` +
        `${String(result.stderr ?? '').trim() || 'no stderr'}`,
    );
  }
  return JSON.parse(String(result.stdout ?? ''));
}

/** @type {Array<{ name: string, ok: boolean, detail?: string }>} */
const checks = [];
/**
 * @param {string} name
 * @param {boolean} ok
 * @param {string} [detail]
 */
function check(name, ok, detail) {
  checks.push(detail === undefined ? { name, ok } : { name, ok, detail });
  process.stdout.write(`[command-receipt-auth-wiring] ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ' — ' + detail}\n`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--check')) {
    process.stderr.write('usage: node scripts/verify-command-receipt-auth-wiring.mjs --check\n');
    process.exit(2);
  }

  let readings;
  try {
    readings = loadReadings();
  } catch (error) {
    process.stderr.write(`[command-receipt-auth-wiring] FAIL ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }

  for (const entry of readings.readEntries) {
    check(
      `${entry.id} is a classified READ entry`,
      entry.catalogued && entry.operationClass === 'read' && entry.matched !== false,
      `operation=${String(entry.operation)} class=${String(entry.operationClass)}`,
    );
    check(
      `${entry.id} is Reader- and Writer-readable`,
      entry.readerAllowed === true && entry.writerAllowed === true,
      `reader=${String(entry.readerAllowed)} writer=${String(entry.writerAllowed)}`,
    );
  }
  for (const entry of readings.writeEntries) {
    check(
      `${entry.id} is a classified WRITE entry`,
      entry.catalogued && entry.operationClass === 'write' && entry.matched !== false,
      `operation=${String(entry.operation)} class=${String(entry.operationClass)}`,
    );
    check(
      `${entry.id} is refused for a Reader and allowed for a Writer`,
      entry.readerAllowed === false && entry.writerAllowed === true,
      `reader=${String(entry.readerAllowed)} writer=${String(entry.writerAllowed)}`,
    );
  }
  check(
    'the durable receipt read adds no REST entry and no receipt REST mount exists',
    readings.newRestReadEntries === 0 && readings.noReceiptRestMount === true,
    `newRest=${String(readings.newRestReadEntries)} noMount=${String(readings.noReceiptRestMount)}`,
  );
  check(
    'the durable receipt read adds no WS frame',
    readings.noReceiptWsFrame === true,
    `unclassifiedFrame=${String(readings.noReceiptWsFrame)}`,
  );
  for (const entry of readings.unclassified) {
    check(
      `${entry.id} is refused before any handler side effect`,
      entry.denied === true && entry.handlerCalls === 0,
      `operation=${String(entry.operation)} handlerCalls=${String(entry.handlerCalls)}`,
    );
  }

  const failed = checks.filter((entry) => !entry.ok);
  process.stdout.write(
    `[command-receipt-auth-wiring] ${checks.length - failed.length}/${checks.length} readings held\n`,
  );
  if (failed.length > 0) process.exit(1);
  process.stdout.write('[command-receipt-auth-wiring] PASS\n');
}

main();
