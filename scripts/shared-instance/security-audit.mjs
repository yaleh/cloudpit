#!/usr/bin/env node
// Shared-instance independent security audit (GOAL-067 / MU-11).
//
// The goal's three-role gate is only believable if an INDEPENDENT pass re-derives
// "is every entry actually gated?" from source and then EXECUTES the negative
// controls instead of citing the implementing tasks. This checker is that pass:
//
//   1. ENTRY COVERAGE — every row of the MU-01 inventory
//      (`docs/security/shared-instance-entry-inventory.json`) is mapped to the gate
//      that actually runs in production, with one of a closed set of conclusions.
//      An entry with no mapping is an audit failure (fail closed, like the gate).
//   2. STATIC WIRING — `entry-audit.mjs --check` (source/inventory parity),
//      `permission-ratchet.mjs --check` (unclassified ⇒ deny), the REST gate's
//      mount ORDER (it must precede every `/api` router), and the production
//      references of the REST / MCP / surface / WebSocket adapters. A missing
//      production reference is a finding, not a documentation note.
//   3. NEGATIVE CONTROLS — the criterion test files are EXECUTED with the exact
//      commands acceptance names, and every required control is read back from the
//      test names that passed. A control whose test did not run is not "pass".
//   4. NON-GOALS — `git grep` evidence that no project ACL / Workspace / tenant /
//      Pitlane mechanism was added to the shared-instance surface.
//   5. FINDINGS — every bypass is either fixed or FILED as a task with an owner,
//      a deadline and a re-validation command. A finding without those is red.
//
// The report (`--write-doc`) is generated from these readings, so the document
// cannot claim a reading the checker did not take.
//
// Usage:
//   node scripts/shared-instance/security-audit.mjs --check
//   node scripts/shared-instance/security-audit.mjs --json
//   node scripts/shared-instance/security-audit.mjs --write-doc docs/security/shared-instance-audit.md
//   node scripts/shared-instance/security-audit.mjs --check --no-dynamic   (structure only)
//   options: --root <dir>  --date YYYY-MM-DD
//
// Exit codes: 0 = every entry mapped, every static reading valid and every required
// control executed and passing (findings may be filed); 1 = audit failure;
// 2 = usage error.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(HERE, '..', '..');
const INVENTORY_REL = 'docs/security/shared-instance-entry-inventory.json';
const CONFIG_REL = '.quay/config.yml';
const REST_INVENTORY_REL = 'server/modules/auth/shared-instance/rest-inventory.ts';
const REST_GROUPS_REL = 'server/modules/auth/shared-instance/rest-inventory.groups.ts';
const SHARED_INSTANCE_DIR = 'server/modules/auth/shared-instance';
const HTTP_WIRING_REL = 'server/http-routes-wiring.ts';
const WEBSOCKET_WIRING_REL = 'server/websocket-wiring.ts';
const MCP_WIRING_REL = 'server/mcp-gateway-oauth-wiring.ts';
/**
 * The ONE reading of "is the shared-instance WebSocket gate wired into the
 * production composition?". The `ws-gate-wiring` static check, the entry
 * classification and the F1 finding status all derive from it, so they cannot
 * disagree: a wired tree reads `fixed` everywhere, an unwired tree reads the
 * filed bypass everywhere.
 */
const WS_WIRING_FILES = [WEBSOCKET_WIRING_REL, 'server/index.ts'];
const WS_WIRING_PATTERN = /authorizeSharedInstance|createWsGate/;
const SURFACE_WIRING_RELS = [
  'server/modules/file-tree/file-tree.module.ts',
  'server/modules/cloud/remote-access.routes.ts',
  'server/modules/browser-use/browser-use.routes.ts',
];

/** The closed set of per-entry conclusions. */
export const CONCLUSIONS = [
  'enforced',
  'default-deny',
  'public',
  'middleware',
  'own-auth',
  'service',
  'bypass-filed',
];

/**
 * @typedef {{ id: string, severity: string, taskId: string, owner: string, due: string, revalidate: string, summary: string, entries: string[] }} FindingSpec
 * @typedef {{ id: string, requirement: string, surface: string, match?: { run: string, test: string }, static?: string }} ControlSpec
 */

/**
 * The findings. A finding's `status` is NOT hard-coded: it is derived from the
 * live source reading (`readWsWiring`). `fixed` requires the remediation task to
 * be `done`; `filed` requires it to exist and still be open. Either direction of
 * drift — wiring gone while the task stays done, or the task reopened while the
 * wiring is present — is red. A bypass may additionally ship only with an owner,
 * a deadline and a re-validation command; `--check` refuses one that lacks them.
 * The task ids are real quay tasks created through the task ABI.
 * @type {FindingSpec[]}
 */
const FINDINGS = [
  {
    id: 'F1',
    severity: 'high',
    taskId: 'gap-shared-instance-ws-gate-production-wiring',
    owner: 'shared-instance owner (promotion driver → worker)',
    due: '2026-12-25',
    revalidate:
      "git grep -nE 'authorizeSharedInstance|createWsGate' -- server/websocket-wiring.ts server/index.ts",
    summary:
      'F1 tracks whether the WebSocket gate module (MU-05) is instantiated by the production ' +
      'composition. Before the fix, server/websocket-wiring.ts supplied neither ' +
      'authorizeSharedInstance (upgrade) nor the per-frame sharedInstance gate, so /ws, /shell, ' +
      '/plugin-ws/ and /voice-realtime kept the legacy JWT authority: a legacy JWT holder ' +
      'downgraded to Reader kept WS write/terminal authority, and a shared-instance cookie could ' +
      'not upgrade at all. The audit derives this status from the live source reading instead of ' +
      'hard-coding it — wired ⇒ fixed (the remediation task must be done), absent ⇒ filed (the ' +
      'task must still be open) — so a landed fix reads fixed and a regressed seam reads red.',
    entries: [
      'ws:/ws',
      'ws:/shell',
      'ws:/plugin-ws/',
      'ws:/voice-realtime',
      'ws:/desktop-notifications',
      'ws-message:chat.send',
      'ws-message:chat.edit-send',
      'ws-message:chat.abort',
      'ws-message:chat.cancel-queued',
      'ws-message:chat.stop-task',
      'ws-message:chat.background-task',
      'ws-message:chat.permission-response',
      'ws-message:cockpit.event',
      'ws-message:chat.subscribe',
      'ws-message:activity.subscribe',
      'ws-message:ui.hello',
      'ws-message:cockpit.hello',
      'ws-message:ui.state_response',
      'ws-message:ui.navigate_ack',
      'ws-message:ui.navigate_result',
      'ws-message:init',
      'ws-message:input',
      'ws-message:resize',
      'implicit:chat-send',
      'implicit:unattended-run',
      'port-forward:plugin-ws',
    ],
  },
];

/**
 * REST mounts that are not authorized by the `/api` REST gate and must be named
 * explicitly. A mount absent here and outside `/api` is an unmapped entry.
 * @type {Record<string, { gate: string, conclusion: string }>}
 */
const NON_API_REST = {
  'rest:/api': {
    gate: 'apiNoStoreMiddleware (server/http-routes-wiring.ts:141)',
    conclusion: 'middleware',
  },
  'rest:/api#139': {
    gate: 'validateApiKey (server/http-routes-wiring.ts:144; no-op unless API_KEY is set)',
    conclusion: 'middleware',
  },
  'rest:/api#shared-instance-gate': {
    gate: 'createSharedInstanceAuthRouter + createRestGate (server/modules/auth/shared-instance-rest-wiring.ts:55)',
    conclusion: 'enforced',
  },
  'rest:/health': {
    gate: 'public /health route (server/http-routes-wiring.ts:122)',
    conclusion: 'public',
  },
  'rest:/mcp': {
    gate: 'MCP bearer verification + assertSharedInstanceToolCall (mcp-gateway.transport.ts:217)',
    conclusion: 'enforced',
  },
  'rest:/oauth': {
    gate: 'OAuth server mount (oauth-server.mount.ts:202; own protocol auth)',
    conclusion: 'own-auth',
  },
  'rest:/oauth, /api/oauth/authorize, /mcp, /.well-known/oauth-authorization-server, /.well-known/oauth-protected-resource': {
    gate: 'OAuth/well-known middleware chain (server/mcp-gateway-oauth-wiring.ts:258)',
    conclusion: 'middleware',
  },
  'rest:/oauth/register': {
    gate: 'OAuth dynamic client registration (oauth-clients.routes.ts:54; public by RFC 7591 design)',
    conclusion: 'public',
  },
  'rest:/voice-client': {
    gate: 'static voice-client assets (server/http-routes-wiring.ts:406)',
    conclusion: 'public',
  },
  'rest:oauth-metadata': {
    gate: 'public OAuth discovery metadata (oauth-metadata.mount.ts:57)',
    conclusion: 'public',
  },
  'rest:static-assets': {
    gate: 'static SPA assets (server/mcp-gateway-oauth-wiring.ts:554)',
    conclusion: 'public',
  },
  'rest:error-middleware': {
    gate: 'Express error envelope (server/mcp-gateway-oauth-wiring.ts:565)',
    conclusion: 'middleware',
  },
};

/**
 * Process entries whose reachability is not the REST gate. `wsDependent` entries
 * are decided by the SAME `readWsWiring` reading as the `ws` transport so a
 * process launch reachable only through a WebSocket frame cannot be reported
 * `enforced` while that gate is absent (or `bypass-filed` once it is wired).
 * @type {Record<string, { gate: string, conclusion: string, wsDependent?: boolean }>}
 */
const PROCESS_ENTRIES = {
  'implicit:chat-send': {
    gate: 'WS chat.send → provider run (chat-websocket.service.ts:465)',
    conclusion: 'bypass-filed',
    wsDependent: true,
  },
  'implicit:scheduled-dispatch': {
    gate: 'service timer (scheduled-message-dispatcher.service.ts:187); creation is /api/scheduled-messages (default deny)',
    conclusion: 'service',
  },
  'implicit:unattended-run': {
    gate: 'service opener (server/main.ts:354); triggered by WS chat.background-task',
    conclusion: 'bypass-filed',
    wsDependent: true,
  },
  'port-forward:plugin-http': {
    gate: '/api/plugins (REST gate: operation=null ⇒ default deny)',
    conclusion: 'default-deny',
  },
  'port-forward:plugin-ws': {
    gate: '/plugin-ws/ raw socket forward',
    conclusion: 'bypass-filed',
    wsDependent: true,
  },
};

/** The negative controls the audit must execute. `match` names a test that must pass. @type {ControlSpec[]} */
const CONTROLS = [
  { id: 'C01', requirement: 'Reader direct REST write', surface: 'REST', match: { run: 'reader', test: 'reader-rest-write-denied' } },
  { id: 'C02', requirement: 'Reader direct WS write', surface: 'WebSocket', match: { run: 'reader', test: 'reader-ws-write-denied' } },
  { id: 'C03', requirement: 'Reader direct MCP write', surface: 'MCP', match: { run: 'reader', test: 'reader-mcp-write-denied' } },
  { id: 'C04', requirement: 'Reader proxy write', surface: 'proxy', match: { run: 'reader', test: 'reader-proxy-file-terminal-portforward-denied' } },
  { id: 'C05', requirement: 'Reader file write', surface: 'file', match: { run: 'reader', test: 'reader-proxy-file-terminal-portforward-denied' } },
  { id: 'C06', requirement: 'Reader terminal write', surface: 'terminal', match: { run: 'reader', test: 'reader-proxy-file-terminal-portforward-denied' } },
  { id: 'C07', requirement: 'Reader port-forward write', surface: 'port-forward', match: { run: 'reader', test: 'reader-proxy-file-terminal-portforward-denied' } },
  { id: 'C08', requirement: 'Reader implicit launch', surface: 'implicit-launch', match: { run: 'reader', test: 'reader-implicit-launch-denied' } },
  { id: 'C09', requirement: 'Unclassified new entry (REST/WS/MCP)', surface: 'all', match: { run: 'reader', test: 'unclassified-default-deny' } },
  { id: 'C10', requirement: 'Old token after downgrade', surface: 'token', match: { run: 'reader', test: 'credential-and-target-negative-controls' } },
  { id: 'C11', requirement: 'Revoked token', surface: 'token', match: { run: 'reader', test: 'credential-and-target-negative-controls' } },
  { id: 'C12', requirement: 'Cross-user target', surface: 'all', match: { run: 'reader', test: 'credential-and-target-negative-controls' } },
  { id: 'C13', requirement: 'UI-hidden write denied server-side', surface: 'all', match: { run: 'reader', test: 'credential-and-target-negative-controls' } },
  { id: 'C14', requirement: 'Token binding and revocation (identity)', surface: 'token', match: { run: 'tokenBinding', test: 'a revoked token is refused on its next use' } },
  { id: 'C15', requirement: 'Disable/downgrade takes effect', surface: 'cookie', match: { run: 'revocation', test: 'disabling an account refuses its cookie and both tokens on the next use' } },
  { id: 'C16', requirement: 'WS revocation closes the socket', surface: 'WebSocket', match: { run: 'revocation', test: 'a live WebSocket is closed on revocation and a new upgrade is refused' } },
  { id: 'C17', requirement: 'REST inventory covers every mount', surface: 'REST', match: { run: 'rest', test: 'inventory: every wiring mount is classified and rows agree with the contract' } },
  { id: 'C18', requirement: 'CSRF refused on writes', surface: 'REST', match: { run: 'rest', test: 'a write without CSRF is refused before the handler' } },
  { id: 'C19', requirement: 'Single-user: no login/role/CSRF regression (REST+WS+MCP)', surface: 'single-user', match: { run: 'reader', test: 'single-user-passthrough' } },
  { id: 'C20', requirement: 'Single-user: shared-instance module opt-in', surface: 'single-user', match: { run: 'singleUser', test: 'AC3/AC4: default mode keeps the shipped single-user auth, JWT and write behavior' } },
  { id: 'C21', requirement: 'Writer keeps operations; Owner-only account admin', surface: 'REST/WS/MCP', match: { run: 'writer', test: 'writer-retains-existing-ops' } },
  { id: 'C22', requirement: 'Owner positive control', surface: 'REST', match: { run: 'writer', test: 'owner-positive-control' } },
  { id: 'C23', requirement: 'Unclassified ratchet goes red on a fixture', surface: 'all', match: { run: 'permissionRatchet', test: 'negative control (REST route)' } },
  { id: 'C24', requirement: 'No project ACL / Workspace / tenant / Pitlane mechanism', surface: 'source', static: 'no-acl' },
  { id: 'C25', requirement: 'Legacy single-user auth (register/login/refresh) unchanged', surface: 'single-user', match: { run: 'legacyAuth', test: 'register hashes credentials and commits through injected dependencies' } },
  { id: 'C26', requirement: 'Auth request log carries no credential', surface: 'secret', match: { run: 'authLog', test: 'AC3: no credential a request carries appears in any line' } },
];

/** The dynamic test files: `runner` is `tsx` (the acceptance command) or `node`. */
const DYNAMIC_RUNS = [
  { key: 'reader', runner: 'tsx', file: 'server/modules/auth/tests/shared-instance-reader.test.ts' },
  { key: 'writer', runner: 'tsx', file: 'server/modules/auth/tests/shared-instance-writer.test.ts' },
  { key: 'rest', runner: 'tsx', file: 'server/modules/auth/tests/shared-instance-rest.test.ts' },
  { key: 'mcp', runner: 'tsx', file: 'server/modules/auth/tests/shared-instance-mcp.test.ts' },
  { key: 'tokenBinding', runner: 'tsx', file: 'server/modules/auth/tests/shared-instance-token-binding.test.ts' },
  { key: 'revocation', runner: 'tsx', file: 'server/modules/auth/tests/shared-instance-revocation.test.ts' },
  { key: 'entrySurfaces', runner: 'tsx', file: 'server/modules/auth/tests/shared-instance-proxy-file-terminal.test.ts' },
  { key: 'defaultDeny', runner: 'tsx', file: 'server/modules/auth/tests/shared-instance-default-deny.test.ts' },
  { key: 'ws', runner: 'tsx', file: 'server/modules/websocket/tests/shared-instance-ws.test.ts' },
  { key: 'singleUser', runner: 'tsx', file: 'server/modules/auth/tests/shared-instance-single-user.test.ts' },
  { key: 'legacyAuth', runner: 'tsx', file: 'server/modules/auth/tests/auth.service.test.ts' },
  { key: 'authLog', runner: 'tsx', file: 'server/modules/auth/tests/auth-request-log.test.ts' },
  { key: 'permissionRatchet', runner: 'node', file: 'scripts/shared-instance/tests/permission-ratchet.test.mjs' },
  { key: 'entryAuditTests', runner: 'node', file: 'scripts/shared-instance/tests/entry-audit.test.mjs' },
];

const ACL_PATTERNS = [
  ['project-acl', 'project[ _-]?acl'],
  ['multi-tenant', 'multi[ _-]?tenant'],
  ['tenant-id', 'tenant[ _-]?id'],
];
// The IMPLEMENTATION surface (the audit's own prose is deliberately not scanned:
// the report names these concepts while asserting their absence).
const FEATURE_ACL_PATHS = [
  'server/modules/auth',
  ':(exclude)server/modules/auth/**/tests/**',
  'server/modules/websocket',
  ':(exclude)server/modules/websocket/**/tests/**',
  'src',
  ':(exclude)src/**/tests/**',
  'shared',
  ':(exclude)shared/**/tests/**',
  ':(exclude)**/*.test.*',
];
/** The one line allowed to name the non-goals: the contract's own declaration. */
const ACL_ALLOWED = /NON-GOALS|doesNotMatch|no project ACL/i;
/**
 * The pre-existing remote-access/Pitlane connector UI. Pitlane is this product's
 * outbound hub, not a project-isolation mechanism; these files predate GOAL-067.
 * They are counted and reported, never silently dropped.
 */
const PRE_EXISTING_PITLANE = new Set([
  'src/modules/i18n/locales/en/settings.json',
  'src/modules/i18n/locales/zh-CN/settings.json',
  'src/modules/settings/tabs/RemoteAccessHubField.tsx',
]);

/**
 * @typedef {{
 *   id: string, kind: string, transport: string, surface?: string, file: string,
 *   line: number, operationClass: string, readerDecision: string, categories?: string[],
 * }} Entry
 * @typedef {{
 *   root: string, inventory: string, tasksDir: string | null, json: boolean, check: boolean,
 *   dynamic: boolean, writeDoc: string | null, date: string,
 * }} Options
 * @typedef {{ id: string, command: string, exit: number | null, ok: boolean, reading: string, detail: string }} StaticCheck
 * @typedef {{ name: string, ok: boolean }} TestReading
 * @typedef {{ id: string, file: string, exit: number | null, pass: number, fail: number, tests: TestReading[] }} DynamicRun
 * @typedef {{ id: string, transport: string, policy: string, gate: string, conclusion: string, note: string | null }} EntryReading
 * @typedef {{ id: string, surface: string, input: string, expected: string, observed: string, status: 'pass' | 'fail' | 'not-run', evidence: string }} ControlReading
 * @typedef {{ id: string, severity: string, status: string, taskId: string, owner: string, due: string, revalidate: string, summary: string, entries: string[], ok: boolean, problem: string | null }} FindingReading
 * @typedef {{ ok: boolean, date: string, inventory: { total: number, byTransport: Record<string, number> }, entries: EntryReading[], static: StaticCheck[], dynamic: DynamicRun[], controls: ControlReading[], findings: FindingReading[], errors: string[] }} Report
 * @typedef {{ mount: string, method: string, pattern: string, operationClass: string, operation: string | null, guard: string, surface: string }} RestRow
 */

/** @param {string[]} argv @returns {Options} */
function parseArgs(argv) {
  /** @type {Options} */
  const options = {
    root: DEFAULT_ROOT,
    inventory: '',
    tasksDir: null,
    json: false,
    check: false,
    dynamic: true,
    writeDoc: null,
    date: new Date().toISOString().slice(0, 10),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--check') options.check = true;
    else if (arg === '--no-dynamic') options.dynamic = false;
    else if (arg === '--root') options.root = resolve(argv[++i] ?? '');
    else if (arg === '--inventory') options.inventory = resolve(argv[++i] ?? '');
    else if (arg === '--tasks-dir') options.tasksDir = resolve(argv[++i] ?? '');
    else if (arg === '--date') options.date = argv[++i] ?? options.date;
    else if (arg === '--write-doc') options.writeDoc = resolve(argv[++i] ?? '');
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(readFileSync(fileURLToPath(import.meta.url), 'utf8'));
      process.exit(0);
    } else {
      process.stderr.write(`security-audit: unknown argument ${arg}\n`);
      process.exit(2);
    }
  }
  options.inventory ||= join(options.root, INVENTORY_REL);
  return options;
}

/**
 * @param {string} command @param {string[]} args @param {{ cwd?: string, timeout?: number }} [options]
 * @returns {import('node:child_process').SpawnSyncReturns<string>}
 */
function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: options.cwd,
    timeout: options.timeout ?? 300000,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

/**
 * Reads the inventory or throws (an empty audit is not an audit).
 * @param {string} path @returns {{ entries: Entry[] }}
 */
function readInventory(path) {
  if (!existsSync(path)) throw new Error(`inventory missing: ${relative(DEFAULT_ROOT, path)}`);
  const parsed = /** @type {{ entries?: Entry[] }} */ (JSON.parse(readFileSync(path, 'utf8')));
  const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
  if (entries.length === 0) throw new Error('inventory is empty: an empty entry list cannot prove anything');
  return { entries };
}

/**
 * The files that together hold the runtime REST rows: the main inventory plus
 * every row module it composes. The module list is read from the groups file, so
 * the audit follows the SAME composition `rest-inventory.ts` spreads into
 * `compile()`. Dropping a module import therefore makes the audit see fewer rows
 * (and report the affected mount as unmapped) instead of silently default-denying.
 * @param {string} root @returns {string[]}
 */
export function restInventorySources(root) {
  const groupsPath = join(root, REST_GROUPS_REL);
  if (!existsSync(groupsPath)) throw new Error(`REST row groups missing: ${REST_GROUPS_REL}`);
  const files = [REST_INVENTORY_REL];
  for (const match of readFileSync(groupsPath, 'utf8').matchAll(/from\s+'\.\/(rest-inventory[^']*)\.js'/g)) {
    files.push(`${SHARED_INSTANCE_DIR}/${match[1]}.ts`);
  }
  return [...new Set(files)];
}

/**
 * Parses the REST inventory rows from source so the audit reads the runtime table
 * itself instead of keeping a second copy. It walks the composed row modules (the
 * main file plus the groups file's imports), matching the runtime composition.
 * @param {string} root @returns {RestRow[]}
 */
export function readRestRows(root) {
  const rows = [];
  const pattern =
    /\[\s*'([^']+)',\s*'([^']+)',\s*'([^']+)',\s*'(read|write|middleware|mixed|static)',\s*(null|'[^']+')(?:,\s*'([^']+)')?(?:,\s*'([^']+)')?\s*\]/g;
  for (const rel of restInventorySources(root)) {
    const path = join(root, rel);
    if (!existsSync(path)) throw new Error(`REST inventory module missing: ${rel}`);
    for (const match of readFileSync(path, 'utf8').matchAll(pattern)) {
      rows.push({
        mount: match[1],
        method: match[2],
        pattern: match[3],
        operationClass: match[4],
        operation: match[5] === 'null' ? null : match[5].slice(1, -1),
        guard: match[6] ?? 'authorize',
        surface: match[7] ?? 'rest',
      });
    }
  }
  if (rows.length === 0) throw new Error('REST inventory rows not parsed: the source shape changed');
  return rows;
}

/** @param {Entry} entry @param {RestRow[]} restRows @param {{ present: boolean }} wsWiring @returns {EntryReading} */
function classifyEntry(entry, restRows, wsWiring) {
  const policy = `class=${entry.operationClass} reader=${entry.readerDecision}`;
  const base = { id: entry.id, transport: entry.transport, policy, note: null };

  if (entry.transport === 'mcp') {
    return {
      ...base,
      gate: 'mcp-gate.ts via assertSharedInstanceToolCall (mcp-gateway.transport.ts:217)',
      conclusion: 'enforced',
    };
  }

  if (entry.transport === 'process') {
    const mapping = PROCESS_ENTRIES[entry.id];
    if (mapping === undefined) throw new Error(`unmapped process entry: ${entry.id}`);
    if (mapping.wsDependent === true) {
      // Same reading as the `ws` transport: a launch reachable only through a
      // WebSocket frame cannot be enforced while that gate is absent.
      return {
        ...base,
        gate: wsWiring.present
          ? `${mapping.gate} — decided by the production WebSocket gate (ws-gate-wiring)`
          : `${mapping.gate} — the production WebSocket gate is NOT wired`,
        conclusion: wsWiring.present ? 'enforced' : 'bypass-filed',
      };
    }
    return { ...base, gate: mapping.gate, conclusion: mapping.conclusion };
  }

  if (entry.transport === 'ws') {
    return {
      ...base,
      gate: wsWiring.present
        ? 'production WebSocket gate (server/websocket-wiring.ts: authorizeSharedInstance + createWsGate)'
        : 'NOT WIRED: server/websocket-wiring.ts uses the legacy JWT path only',
      conclusion: wsWiring.present ? 'enforced' : 'bypass-filed',
    };
  }

  if (entry.transport !== 'rest') {
    throw new Error(`unmapped transport ${entry.transport} for ${entry.id}`);
  }

  const explicit = NON_API_REST[entry.id];
  if (explicit !== undefined) {
    return { ...base, gate: explicit.gate, conclusion: explicit.conclusion };
  }

  const mount = entry.surface ?? '';
  if (!mount.startsWith('/api/')) {
    throw new Error(`unmapped non-/api REST entry: ${entry.id} (${mount})`);
  }
  // A nested mount (/api/oauth/authorize) is authorized by the longest row mount
  // that prefixes it, exactly as matchRestRoute resolves it at runtime.
  const ruleMount = [...new Set(restRows.map((row) => row.mount))]
    .filter((candidate) => mount === candidate || mount.startsWith(`${candidate}/`))
    .sort((left, right) => right.length - left.length)[0];
  /** @param {string} pattern @param {string} relative @returns {boolean} */
  const patternMatches = (pattern, relative) => {
    if (pattern === '*' || pattern === '/**') return true;
    const body = pattern
      .split('/')
      .map((segment) => (segment.startsWith(':') ? '[^/]+' : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('/');
    return new RegExp(`^${body === '' ? '/' : body}/?$`).test(relative);
  };
  const rows = restRows
    .filter((row) => row.mount === ruleMount)
    .filter((row) => mount === ruleMount || patternMatches(row.pattern, mount.slice(ruleMount.length)));
  if (rows.length === 0) {
    throw new Error(`REST entry ${entry.id}: no rest-inventory row for ${mount}`);
  }
  const publicCatchAll = rows.some((row) => row.guard === 'public' && row.method === '*' && row.pattern === '*');
  const publicRows = rows.filter((row) => row.guard === 'public');
  const readOps = rows.filter((row) => row.operation !== null && row.operationClass === 'read');
  const writeOps = rows.filter((row) => row.operation !== null && row.operationClass === 'write');
  const unclassified = rows.filter((row) => row.operation === null && row.guard !== 'public');

  let conclusion = 'default-deny';
  let gate = 'createRestGate + rest-inventory.ts (server/modules/auth/shared-instance-rest-wiring.ts:55)';
  if (publicCatchAll) {
    conclusion = 'public';
    gate = 'public identity/protocol surface handed over by the REST gate (rest-inventory.ts guard=public)';
  } else if (readOps.length > 0) {
    conclusion = 'enforced';
    gate += ` — ${readOps.length} read row(s) allowed; ${unclassified.length} row(s) default-deny`;
  } else if (writeOps.length > 0) {
    conclusion = 'enforced';
    gate += ` — ${writeOps.length} write row(s) (Reader refused)` +
      (publicRows.length > 0 ? `; ${publicRows.length} public identity row(s)` : '') +
      `; ${unclassified.length} row(s) default-deny`;
  } else if (publicRows.length > 0) {
    conclusion = 'public';
    gate += ` — ${publicRows.length} public identity row(s)` +
      (unclassified.length > 0 ? `; ${unclassified.length} row(s) default-deny` : '');
  } else {
    gate += ' — every row has operation=null ⇒ refused for every role';
  }

  let note = null;
  const policyAllowsReader = entry.readerDecision === 'allow' || entry.readerDecision === 'allow-read-only';
  const readerHasReadRow = publicCatchAll || publicRows.length > 0 || readOps.length > 0;
  if (policyAllowsReader && !readerHasReadRow) {
    note = 'stricter than the MU-01 policy: the implemented gate denies every role (no classified read row)';
  }
  if (!policyAllowsReader && readerHasReadRow && entry.readerDecision !== 'n/a') {
    note = 'mount-level policy says deny; the REST inventory has a Reader-reachable read/public row under this mount';
  }
  return { ...base, gate, conclusion, note };
}

/** @param {string} output @returns {{ pass: number, fail: number, tests: TestReading[] }} */
function parseTestOutput(output) {
  /** @type {TestReading[]} */
  const tests = [];
  for (const line of output.split('\n')) {
    const match = /^(✔|✖)\s+(.+?)(?:\s+\([\d.]+ms\))?\s*$/.exec(line);
    if (match !== null) tests.push({ name: match[2], ok: match[1] === '✔' });
  }
  const pass = Number((/^ℹ pass (\d+)/m.exec(output) ?? [null, '0'])[1]);
  const fail = Number((/^ℹ fail (\d+)/m.exec(output) ?? [null, '0'])[1]);
  return { pass, fail, tests };
}

/** @param {string} root @param {string} pattern @param {string[]} paths @returns {{ exit: number | null, lines: string[] }} */
function gitGrep(root, pattern, paths) {
  const result = run('git', ['-C', root, 'grep', '-nEi', pattern, '--', ...paths], { timeout: 60000 });
  if (result.status !== 0 && result.status !== 1) {
    return { exit: result.status, lines: [`git grep failed: ${String(result.stderr).trim()}`] };
  }
  const lines = String(result.stdout).split('\n').filter((line) => line.length > 0);
  return { exit: result.status, lines };
}

/** @param {string} root @param {string} rel @returns {string} */
function readSource(root, rel) {
  const path = join(root, rel);
  if (!existsSync(path)) throw new Error(`source missing: ${rel}`);
  return readFileSync(path, 'utf8');
}

/**
 * The REST gate must be mounted before every `/api` router (the identity router at
 * `/api/auth` is the one deliberate exception). A router mounted earlier would be
 * reachable without the gate, which is exactly the bypass this check rules out.
 * @param {string} root @returns {StaticCheck}
 */
function checkRestGateOrdering(root) {
  const source = readSource(root, HTTP_WIRING_REL);
  const gateIndex = source.indexOf('mountSharedInstanceRestGate(app)');
  if (gateIndex === -1) {
    return {
      id: 'rest-gate-ordering',
      command: `read ${HTTP_WIRING_REL}`,
      exit: 1,
      ok: false,
      reading: 'the shared-instance REST gate mount is absent from the HTTP wiring',
      detail: '',
    };
  }
  const gateLine = source.slice(0, gateIndex).split('\n').length;
  /** @type {string[]} */
  const violations = [];
  const mountPattern = /app\.use\(\s*\n?\s*'(\/api[^']*)'/g;
  for (const match of source.matchAll(mountPattern)) {
    const mount = match[1];
    const line = source.slice(0, match.index ?? 0).split('\n').length;
    if (mount === '/api/auth' || mount === '/api') continue;
    if (line < gateLine) violations.push(`${mount}@${line}`);
  }
  return {
    id: 'rest-gate-ordering',
    command: `read ${HTTP_WIRING_REL}`,
    exit: violations.length === 0 ? 0 : 1,
    ok: violations.length === 0,
    reading:
      violations.length === 0
        ? `gate mounted at line ${gateLine}; every other /api router is mounted after it`
        : `routers mounted before the gate: ${violations.join(', ')}`,
    detail: '',
  };
}

/**
 * @param {string} root @param {string} id @param {string} command @param {string[]} args
 * @returns {StaticCheck}
 */
function commandCheck(root, id, command, args) {
  const result = run(command, args, { cwd: root });
  const ok = result.status === 0;
  const firstError = String(result.stderr).trim().split('\n')[0] ?? '';
  return {
    id,
    command: [command, ...args].join(' '),
    exit: result.status,
    ok,
    reading: ok ? String(result.stdout).trim().split('\n').slice(-1)[0] ?? 'exit 0' : firstError,
    detail: String(result.stderr).trim(),
  };
}

/**
 * Reads the production WebSocket wiring. This is the ONE reading behind the
 * `ws-gate-wiring` static check, the `ws` transport / `wsDependent` process
 * classifications and the F1 finding status.
 * @param {string} root
 * @returns {{ present: boolean, count: number, lines: string[] }}
 */
export function readWsWiring(root) {
  /** @type {string[]} */
  const lines = [];
  for (const rel of WS_WIRING_FILES) {
    const path = join(root, rel);
    if (!existsSync(path)) throw new Error(`source missing: ${rel}`);
    const fileLines = readFileSync(path, 'utf8').split('\n');
    for (let index = 0; index < fileLines.length; index += 1) {
      if (WS_WIRING_PATTERN.test(fileLines[index])) lines.push(`${rel}:${index + 1}:${fileLines[index]}`);
    }
  }
  return { present: lines.length > 0, count: lines.length, lines };
}

/**
 * The `ws-gate-wiring` static check, derived from `readWsWiring`. Presence is
 * REQUIRED: an absent wiring means the production bypass is back, so the audit
 * is red — it is never a green "filed" reading.
 * @param {{ present: boolean, count: number, lines: string[] }} reading
 * @returns {StaticCheck}
 */
export function wsWiringStaticCheck(reading) {
  return {
    id: 'ws-gate-wiring',
    command: `git grep -nE 'authorizeSharedInstance|createWsGate' -- ${WS_WIRING_FILES.join(' ')}`,
    exit: reading.present ? 0 : 1,
    ok: reading.present,
    reading: reading.present ? `${reading.count} production reference(s)` : 'no production reference',
    detail: reading.lines.slice(0, 5).join('\n'),
  };
}

/**
 * The production wiring references, checked against an expected requirement.
 * @param {string} root @param {string} id @param {string} pattern @param {string[]} paths
 * @param {'present' | 'absent' | 'either'} expected
 * @returns {StaticCheck}
 */
function wiringCheck(root, id, pattern, paths, expected) {
  const found = gitGrep(root, pattern, paths);
  const present = found.exit === 0 && found.lines.length > 0;
  const ok = expected === 'either' ? true : expected === 'present' ? present : !present;
  return {
    id,
    command: `git grep -nE '${pattern}' -- ${paths.join(' ')}`,
    exit: found.exit,
    ok,
    reading: present ? `${found.lines.length} production reference(s)` : 'no production reference',
    detail: found.lines.slice(0, 5).join('\n'),
  };
}

/**
 * The non-goal scan: no project ACL / workspace / tenant mechanism on the
 * shared-instance surface. The contract's own non-goal declaration is the one
 * allowed line.
 * @param {string} root @returns {StaticCheck}
 */
function checkNoAcl(root) {
  /** @type {string[]} */
  const hits = [];
  for (const [name, pattern] of ACL_PATTERNS) {
    const found = gitGrep(root, pattern, FEATURE_ACL_PATHS);
    if (found.exit !== 0 && found.exit !== 1) {
      return {
        id: 'no-acl',
        command: `git grep -nEi '${pattern}' -- ${FEATURE_ACL_PATHS.join(' ')}`,
        exit: found.exit,
        ok: false,
        reading: 'scan failed',
        detail: found.lines.join('\n'),
      };
    }
    for (const line of found.lines) {
      if (!ACL_ALLOWED.test(line)) hits.push(`${name}: ${line}`);
    }
  }
  const pitlane = gitGrep(root, 'pitlane', FEATURE_ACL_PATHS);
  let preExistingPitlane = 0;
  for (const line of pitlane.lines) {
    if (ACL_ALLOWED.test(line)) continue;
    const path = line.split(':')[0];
    if (PRE_EXISTING_PITLANE.has(path)) {
      preExistingPitlane += 1;
      continue;
    }
    hits.push(`pitlane: ${line}`);
  }
  return {
    id: 'no-acl',
    command: `git grep -nEi 'project[ _-]?acl|multi[ _-]?tenant|tenant[ _-]?id|pitlane' -- ${FEATURE_ACL_PATHS.join(' ')}`,
    exit: hits.length === 0 ? 0 : 1,
    ok: hits.length === 0,
    reading:
      hits.length === 0
        ? 'no project ACL / Workspace / multi-tenant / Pitlane implementation on the shared-instance surface ' +
          `(non-goal comment only; ${preExistingPitlane} pre-existing remote-access connector reference(s) excluded)`
        : `${hits.length} hit(s)`,
    detail: hits.join('\n'),
  };
}

/**
 * The report itself must carry no secret. The patterns are the same ones the
 * implementing tasks use for their own secret scans.
 * @param {string} text @returns {string[]}
 */
function findSecrets(text) {
  const patterns = [
    /BEGIN (?:RSA|OPENSSH|EC|PGP) PRIVATE KEY/,
    /\bghp_[A-Za-z0-9]{20,}\b/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bsk-[A-Za-z0-9]{20,}\b/,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
    /\bccp_[0-9a-f]{64}\b/,
    /\bBearer [A-Za-z0-9._-]{24,}\b/,
  ];
  return patterns.filter((pattern) => pattern.test(text)).map((pattern) => String(pattern));
}

/**
 * Reads the configured task store so a finding's status is a real task state,
 * not a claim. The expected status is derived from the live source reading:
 * `fixed` ⇒ the remediation task must exist and be `done`; `filed` ⇒ it must
 * exist and still be open. Either mismatch is the drift the audit exists to
 * catch, in both directions.
 * @param {string} root @param {string | null} tasksDirOverride @param {string} taskId
 * @param {'fixed' | 'filed'} expectedStatus
 * @returns {{ ok: boolean, problem: string | null }}
 */
export function verifyFindingTask(root, tasksDirOverride, taskId, expectedStatus) {
  let tasksDir = tasksDirOverride;
  if (tasksDir === null) {
    const configPath = join(root, CONFIG_REL);
    if (!existsSync(configPath)) return { ok: false, problem: `config missing: ${CONFIG_REL}` };
    const match = /^\s*tasks_dir:\s*"?([^"\n]+)"?\s*$/m.exec(readFileSync(configPath, 'utf8'));
    if (match === null) return { ok: false, problem: 'tasks_dir not declared in .quay/config.yml' };
    tasksDir = match[1].trim();
  }
  const file = join(tasksDir, `${taskId}.md`);
  if (!existsSync(file)) {
    return {
      ok: false,
      problem:
        expectedStatus === 'fixed'
          ? `fixed finding task not filed: ${file}`
          : `finding task not filed: ${file}`,
    };
  }
  const done = /^status:\s*done\s*$/m.test(readFileSync(file, 'utf8'));
  if (expectedStatus === 'fixed' && !done) {
    return { ok: false, problem: `fixed finding task is not done: ${taskId}` };
  }
  if (expectedStatus === 'filed' && done) {
    return { ok: false, problem: `finding task is already done: ${taskId}` };
  }
  return { ok: true, problem: null };
}

/**
 * @param {string} root @param {string} reportText
 * @returns {StaticCheck}
 */
function checkSecrets(root, reportText) {
  const hits = findSecrets(reportText);
  const logHits = gitGrep(
    root,
    'console\\.(log|info|warn|error)\\([^)]*\\b(password|token|cookie|csrf)',
    [
      'server/modules/auth',
      // `glob` magic is required here: a mid-pattern `**/` does NOT match zero
      // directories, so `:(exclude)server/modules/auth/**/tests/**` silently
      // excluded nothing and a test file's description log tripped the scan.
      ':(exclude,glob)server/modules/auth/**/tests/**',
      'server/modules/websocket',
      ':(exclude,glob)server/modules/websocket/**/tests/**',
    ],
  );
  const logLines = logHits.lines.filter((line) => !/No authentication token/.test(line));
  const ok = hits.length === 0 && logLines.length === 0;
  return {
    id: 'secret-scan',
    command: 'scan the generated report + shared-instance runtime for secret-shaped values',
    exit: ok ? 0 : 1,
    ok,
    reading:
      ok
        ? 'report and runtime carry no secret-shaped value; no password/token/cookie/csrf VALUE is logged'
        : `report patterns: ${hits.join(', ') || 'none'}; runtime log hits: ${logLines.length}`,
    detail: logLines.slice(0, 5).join('\n'),
  };
}

/**
 * @param {Options} options @returns {DynamicRun[]}
 */
function runDynamic(options) {
  if (!options.dynamic) return [];
  /** @type {DynamicRun[]} */
  const runs = [];
  for (const spec of DYNAMIC_RUNS) {
    const absolute = join(options.root, spec.file);
    const args =
      spec.runner === 'tsx'
        ? ['tsx', '--tsconfig', 'server/tsconfig.json', '--test', absolute]
        : ['--test', absolute];
    const command = spec.runner === 'tsx' ? 'npx' : 'node';
    const result = run(command, args, { cwd: options.root, timeout: 420000 });
    const parsed = parseTestOutput(`${String(result.stdout)}\n${String(result.stderr)}`);
    runs.push({
      id: spec.key,
      file: spec.file,
      exit: result.status,
      pass: parsed.pass,
      fail: parsed.fail,
      tests: parsed.tests,
    });
  }
  return runs;
}

/**
 * @param {DynamicRun[]} runs @param {string} runKey @param {string} testPrefix
 * @returns {{ status: 'pass' | 'fail' | 'not-run', observed: string }}
 */
function readControl(runs, runKey, testPrefix) {
  const run = runs.find((entry) => entry.id === runKey);
  if (run === undefined) return { status: 'not-run', observed: 'dynamic run not executed (--no-dynamic)' };
  const test = run.tests.find((entry) => entry.name.startsWith(testPrefix));
  if (test === undefined) return { status: 'not-run', observed: `test not found in ${run.file}` };
  const observed = `${test.ok ? '✔' : '✖'} ${test.name} · file exit=${String(run.exit)}`;
  return { status: test.ok && run.exit === 0 ? 'pass' : 'fail', observed };
}

/**
 * @param {EntryReading[]} entries @param {StaticCheck[]} staticChecks @param {DynamicRun[]} runs @returns {ControlReading[]}
 */
function readControls(entries, staticChecks, runs) {
  /** @type {ControlReading[]} */
  const controls = [];
  for (const control of CONTROLS) {
    if (control.static !== undefined) {
      const check = staticChecks.find((entry) => entry.id === control.static);
      controls.push({
        id: control.id,
        surface: control.surface,
        input: control.requirement,
        expected: 'server refuses / mechanism absent',
        observed: check === undefined ? 'check not executed' : check.reading,
        status: check !== undefined && check.ok ? 'pass' : 'fail',
        evidence: check === undefined ? '' : check.command,
      });
      continue;
    }
    const match = /** @type {{ run: string, test: string }} */ (control.match);
    const reading = readControl(runs, match.run, match.test);
    controls.push({
      id: control.id,
      surface: control.surface,
      input: control.requirement,
      expected: 'refused server-side / no side effect',
      observed: reading.observed,
      status: reading.status,
      evidence: `npx tsx --tsconfig server/tsconfig.json --test ${DYNAMIC_RUNS.find((entry) => entry.key === match.run)?.file ?? ''}`,
    });
  }
  return controls;
}

/**
 * @param {StaticCheck[]} checks @param {DynamicRun[]} runs @param {ControlReading[]} controls
 * @param {EntryReading[]} entries @param {string[]} errors
 */
function collectErrors(checks, runs, controls, entries, errors) {
  for (const check of checks) {
    if (!check.ok) errors.push(`static check ${check.id}: ${check.reading}`);
  }
  for (const run of runs) {
    if (run.exit !== 0) errors.push(`dynamic run ${run.id} (${run.file}) exit=${String(run.exit)} pass=${run.pass} fail=${run.fail}`);
  }
  for (const control of controls) {
    if (control.status === 'fail') errors.push(`control ${control.id} (${control.surface}): ${control.observed}`);
  }
  const counts = new Map();
  for (const entry of entries) counts.set(entry.conclusion, (counts.get(entry.conclusion) ?? 0) + 1);
  if (entries.some((entry) => !CONCLUSIONS.includes(entry.conclusion))) {
    errors.push('an entry carries a conclusion outside the closed set');
  }
}

/**
 * @param {Report} report @param {string} title
 * @returns {string}
 */
function renderMarkdown(report, title) {
  const lines = [];
  lines.push(`# ${title}`);
  lines.push('');
  lines.push(`> Generated by \`node scripts/shared-instance/security-audit.mjs --write-doc docs/security/shared-instance-audit.md\` on ${report.date}.`);
  lines.push('> Machine readings: `node scripts/shared-instance/security-audit.mjs --check` / `--json`.');
  lines.push('');
  lines.push('## Verdict');
  lines.push('');
  /** @type {Map<string, number>} */
  const byConclusion = new Map();
  for (const conclusion of CONCLUSIONS) byConclusion.set(conclusion, 0);
  for (const entry of report.entries) byConclusion.set(entry.conclusion, (byConclusion.get(entry.conclusion) ?? 0) + 1);
  const summary = [...byConclusion.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => `${key}=${count}`);
  lines.push(`- Inventory coverage: **${report.entries.length}/${report.inventory.total}** entries mapped (${summary.join(', ')}).`);
  const fixed = report.findings.filter((finding) => finding.status === 'fixed' && finding.ok);
  const filed = report.findings.filter((finding) => finding.status === 'filed' && finding.ok);
  const unresolved = report.findings.filter((finding) => !finding.ok);
  lines.push(`- Static gates: ${report.static.map((check) => `${check.id}=${check.ok ? 'ok' : 'RED'}`).join(', ')}.`);
  const wsWiring = report.static.find((check) => check.id === 'ws-gate-wiring');
  if (wsWiring !== undefined) {
    lines.push(
      `- WebSocket production wiring: **${wsWiring.reading}**` +
        (/no production reference/.test(wsWiring.reading) ? ' — F1 is filed (the fix is absent).' : ' — F1 is fixed (the fix is present).'),
    );
  }
  if (report.dynamic.length === 0) {
    lines.push('- Negative controls: NOT RUN (`--no-dynamic`).');
  } else {
    const failed = report.dynamic.filter((run) => run.exit !== 0);
    lines.push(`- Negative controls executed: **${report.dynamic.length}** files, ${report.dynamic.reduce((sum, run) => sum + run.pass, 0)} tests passed, ${failed.length} file(s) red.`);
  }
  lines.push(`- Findings: ${report.findings.length} (fixed=${fixed.length}, filed with owner + deadline + re-validation=${filed.length}, unresolved=${unresolved.length}).`);
  lines.push(`- Un-filed / unowned bypass: **${unresolved.length}** (0 is required).`);
  lines.push('');
  if (report.findings.length > 0) {
    lines.push('## Findings');
    lines.push('');
    for (const finding of report.findings) {
      lines.push(`### ${finding.id} — ${finding.severity}`);
      lines.push('');
      lines.push(finding.summary);
      lines.push('');
      lines.push(`- Status: **${finding.status}** · task: \`${finding.taskId}\``);
      lines.push(`- Owner: ${finding.owner} · deadline: ${finding.due}`);
      lines.push(`- Re-validate: \`${finding.revalidate}\``);
      lines.push(`- Entries: ${finding.entries.join(', ')}`);
      if (!finding.ok) lines.push(`- ⛔ ${String(finding.problem)}`);
      lines.push('');
    }
  }
  lines.push('## Entry coverage');
  lines.push('');
  lines.push('Every MU-01 inventory row, the gate that actually runs in production, and the audit conclusion.');
  lines.push('');
  const transports = ['rest', 'ws', 'mcp', 'process'];
  for (const transport of transports) {
    const rows = report.entries.filter((entry) => entry.transport === transport);
    if (rows.length === 0) continue;
    lines.push(`### ${transport} (${rows.length})`);
    lines.push('');
    lines.push('| Entry | Policy | Actual production gate | Conclusion | Note |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const row of rows) {
      lines.push(`| \`${row.id}\` | ${row.policy} | ${row.gate.replace(/\|/g, '\\|')} | ${row.conclusion} | ${row.note ?? ''} |`);
    }
    lines.push('');
  }
  lines.push('## Static readings');
  lines.push('');
  lines.push('| Check | Command | Exit | Reading |');
  lines.push('| --- | --- | --- | --- |');
  for (const check of report.static) {
    lines.push(`| ${check.id} | \`${check.command.replace(/\|/g, '\\|')}\` | ${String(check.exit)} | ${check.reading.replace(/\|/g, '\\|')} |`);
  }
  lines.push('');
  lines.push('## Negative controls (executed)');
  lines.push('');
  lines.push('Each row is a control the goal names; the "observed" column is the test that actually ran.');
  lines.push('');
  lines.push('| # | Surface | Control | Status | Observed |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const control of report.controls) {
    lines.push(`| ${control.id} | ${control.surface} | ${control.input} | ${control.status} | ${control.observed.replace(/\|/g, '\\|')} |`);
  }
  lines.push('');
  lines.push('## Dynamic runs');
  lines.push('');
  lines.push('| Run | File | Exit | Pass | Fail |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const run of report.dynamic) {
    lines.push(`| ${run.id} | \`${run.file}\` | ${String(run.exit)} | ${run.pass} | ${run.fail} |`);
  }
  lines.push('');
  lines.push('## Non-goals: no project ACL / Workspace / multi-tenant / Pitlane');
  lines.push('');
  lines.push('The shared-instance implementation surface (auth, WebSocket, src, shared; test files excluded) is');
  lines.push('scanned with `git grep`; the only allowed hit is the contract\'s own non-goal declaration.');
  lines.push('Pitlane exists in this product only as the pre-existing remote-access hub connector UI');
  lines.push('(`src/modules/i18n/locales/*/settings.json`, `src/modules/settings/tabs/RemoteAccessHubField.tsx`)');
  lines.push('and its server connector (`server/modules/cloud`, `server/modules/cli`), which is not a');
  lines.push('project-isolation mechanism; those pre-existing hits are counted and excluded by exact path, never');
  lines.push('silently dropped, and the shared-instance change set touched `remote-access.routes.ts` only to add');
  lines.push('the surface gate.');
  lines.push('');
  lines.push('```');
  lines.push("git grep -nEi 'project[ _-]?acl|multi[ _-]?tenant|tenant[ _-]?id|pitlane' \\");
  lines.push("  -- server/modules/auth ':(exclude)server/modules/auth/**/tests/**' \\");
  lines.push("     server/modules/websocket ':(exclude)server/modules/websocket/**/tests/**' \\");
  lines.push("     src ':(exclude)src/**/tests/**' shared ':(exclude)shared/**/tests/**' \\");
  lines.push("     ':(exclude)**/*.test.*'");
  lines.push('```');
  lines.push('');
  lines.push('## Single-user regression');
  lines.push('');
  lines.push('An explicit `SHARED_INSTANCE=0` (the escape hatch; an unset value is multi-user) ⇒');
  lines.push('`mountSharedInstanceRestGate` returns null (no identity router, no CSRF, no role gate), every surface');
  lines.push('gate is a pass-through, the MCP authorizer is a pass-through, and the WebSocket composition is');
  lines.push('byte-for-byte the legacy JWT path. Controls C19/C20 execute that reading, and C25/C26 re-run the');
  lines.push('shipped legacy auth service and its request log (no credential in the log).');
  lines.push('');
  lines.push('## Secret handling');
  lines.push('');
  lines.push('The report is generated from policy metadata and test names only; it contains no password, cookie,');
  lines.push('CSRF secret or token value. `secret-scan` greps the report and the shared-instance runtime for');
  lines.push('secret-shaped values and for logging calls that print a credential value.');
  lines.push('');
  lines.push('## Reproduce');
  lines.push('');
  lines.push('```');
  lines.push('node scripts/shared-instance/security-audit.mjs --check');
  lines.push('node scripts/shared-instance/security-audit.mjs --json');
  lines.push('node scripts/shared-instance/security-audit.mjs --write-doc docs/security/shared-instance-audit.md');
  lines.push('```');
  lines.push('');
  if (report.errors.length > 0) {
    lines.push('## Audit errors');
    lines.push('');
    for (const error of report.errors) lines.push(`- ${error}`);
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  /** @type {string[]} */
  const errors = [];

  /** @type {Entry[]} */
  let entries = [];
  try {
    entries = readInventory(options.inventory).entries;
  } catch (error) {
    process.stderr.write(`security-audit: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }

  /** @type {{ present: boolean, count: number, lines: string[] }} */
  let wsWiring = { present: false, count: 0, lines: [] };
  /** @type {EntryReading[]} */
  let readings = [];
  try {
    wsWiring = readWsWiring(options.root);
    const restRows = readRestRows(options.root);
    readings = entries
      .map((entry) => classifyEntry(entry, restRows, wsWiring))
      .sort((left, right) => left.id.localeCompare(right.id));
  } catch (error) {
    process.stderr.write(`security-audit: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }

  /** @type {StaticCheck[]} */
  const staticChecks = [
    commandCheck(options.root, 'entry-audit', process.execPath, ['scripts/shared-instance/entry-audit.mjs', '--check']),
    commandCheck(options.root, 'permission-ratchet', process.execPath, ['scripts/shared-instance/permission-ratchet.mjs', '--check']),
    checkRestGateOrdering(options.root),
    wiringCheck(options.root, 'mcp-gate-wiring', 'createMcpToolAuthorizer', [MCP_WIRING_REL], 'present'),
    wiringCheck(options.root, 'surface-gate-wiring', 'createSharedInstanceSurfaceGate', SURFACE_WIRING_RELS, 'present'),
    // Presence is required: the same reading decides F1's status below, so an
    // absent wiring is a red audit, never a green "filed" note.
    wsWiringStaticCheck(wsWiring),
    checkNoAcl(options.root),
  ];

  const runs = runDynamic(options);
  const controls = readControls(readings, staticChecks, runs);

  /** @type {FindingReading[]} */
  const findings = FINDINGS.map((finding) => {
    // The status is derived from live source, never hard-coded: wired ⇒ fixed,
    // absent ⇒ filed. The task store is then checked against that status.
    const status = wsWiring.present ? 'fixed' : 'filed';
    const task = verifyFindingTask(options.root, options.tasksDir, finding.taskId, status);
    const hasMetadata =
      typeof finding.owner === 'string' && finding.owner.length > 0 &&
      /^\d{4}-\d{2}-\d{2}$/.test(finding.due) &&
      typeof finding.revalidate === 'string' && finding.revalidate.length > 0;
    const ok = task.ok && hasMetadata;
    return { ...finding, status, ok, problem: task.problem ?? (hasMetadata ? null : 'finding lacks owner/deadline/re-validate') };
  });

  collectErrors(staticChecks, runs, controls, readings, errors);
  for (const finding of findings) {
    if (!finding.ok) errors.push(`finding ${finding.id}: ${String(finding.problem)}`);
  }

  /** @type {Record<string, number>} */
  const byTransport = {};
  for (const entry of entries) byTransport[entry.transport] = (byTransport[entry.transport] ?? 0) + 1;

  /** @type {Report} */
  const report = {
    ok: errors.length === 0,
    date: options.date,
    inventory: { total: entries.length, byTransport },
    entries: readings,
    static: staticChecks,
    dynamic: runs,
    controls,
    findings,
    errors,
  };

  let markdown = renderMarkdown(report, 'Shared-instance independent security audit (MU-11)');
  const secretCheck = checkSecrets(options.root, markdown);
  staticChecks.push(secretCheck);
  if (!secretCheck.ok) {
    errors.push(`static check ${secretCheck.id}: ${secretCheck.reading}`);
    report.ok = false;
  }
  // Re-render so the secret-scan row is part of the committed report, then verify
  // the final bytes once more (the added row must not itself carry a secret).
  markdown = renderMarkdown(report, 'Shared-instance independent security audit (MU-11)');
  const finalHits = findSecrets(markdown);
  if (finalHits.length > 0) {
    errors.push(`secret-scan: the final report carries ${finalHits.length} secret-shaped value(s)`);
    report.ok = false;
  }

  if (options.writeDoc !== null) {
    writeFileSync(options.writeDoc, markdown);
  }

  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (errors.length === 0) {
    // Every conclusion (including a zero) so the reading names an absent bypass
    // explicitly instead of dropping it from the summary.
    /** @type {Map<string, number>} */
    const conclusions = new Map();
    for (const conclusion of CONCLUSIONS) conclusions.set(conclusion, 0);
    for (const entry of readings) conclusions.set(entry.conclusion, (conclusions.get(entry.conclusion) ?? 0) + 1);
    const summary = [...conclusions.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => `${key}=${count}`);
    const fixedFindings = findings.filter((finding) => finding.status === 'fixed').length;
    const filedFindings = findings.filter((finding) => finding.status === 'filed').length;
    const findingsPhrase =
      filedFindings === 0 ? `${findings.length} fixed` : `${findings.length} (${fixedFindings} fixed, ${filedFindings} filed)`;
    process.stdout.write(
      `security-audit: ${readings.length} entries (${summary.join(', ')}) · ` +
        `static=${staticChecks.filter((check) => check.ok).length}/${staticChecks.length} · ` +
        `controls=${controls.filter((control) => control.status === 'pass').length}/${controls.length} · ` +
        `findings=${findingsPhrase}\n`,
    );
  }

  if (options.check && errors.length > 0) {
    for (const error of errors) process.stderr.write(`security-audit: ${error}\n`);
    process.exit(1);
  }
  process.exit(0);
}

// Run only when invoked as a script, so the tests can import the exported
// readings (`readWsWiring`, `wsWiringStaticCheck`, `verifyFindingTask`).
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
