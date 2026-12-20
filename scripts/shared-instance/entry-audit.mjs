#!/usr/bin/env node
// Shared-instance entry audit: the machine face of
// docs/security/shared-instance-entry-audit.md.
//
// The audit's premise is that "unclassified operations default to deny" can only
// be believed once every entry is ENUMERATED. This checker is what keeps that
// enumeration honest: it discovers the entries the source actually declares and
// compares them with the committed inventory, so a new mount or a new socket
// message type cannot be added without an audit row.
//
// Usage:
//   node scripts/shared-instance/entry-audit.mjs --check
//   node scripts/shared-instance/entry-audit.mjs --json
//   node scripts/shared-instance/entry-audit.mjs --check --root <dir>
//   node scripts/shared-instance/entry-audit.mjs --check --scan-extra <file.ts>
//
// Exit codes: 0 = inventory and source agree; 1 = audit failure (empty or
// duplicate inventory, missing anchor, unregistered entry, stale registry row);
// 2 = usage error.
//
// `--scan-extra` is the negative-control seam: the tests feed a fixture file
// that declares one mount the inventory does not list, and assert this checker
// names it. It never changes the shipped surface, which is walked from `root`.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(HERE, '..', '..');
const INVENTORY_REL = 'docs/security/shared-instance-entry-inventory.json';
const SURFACE_REL = 'docs/security/shared-instance-entry-audit.md';

/**
 * @typedef {{
 *   id: string, kind: string, transport: string, categories: string[], file: string,
 *   line: number, anchor: string, surface: string, authToday: string,
 *   operationClass: string, readerDecision: string, writerOwner: string,
 *   sideEffects: string, discovery?: string, notes?: string,
 * }} Entry
 * @typedef {{
 *   root: string, inventory: string | null, surface: string | null, json: boolean,
 *   check: boolean, strictLines: boolean, scanExtra: string[],
 * }} Options
 * @typedef {{ file: string, absolute: string, line: number, method: string, surface: string }} Mount
 * @typedef {{
 *   restMounts: number, wsPaths: number, wsTypes: number, mcpTools: number,
 *   processEntries: number, total: number, byCategory: Record<string, number>,
 * }} Counts
 */

const REQUIRED_FIELDS = [
  'id', 'kind', 'transport', 'categories', 'file', 'line', 'anchor', 'surface',
  'authToday', 'operationClass', 'readerDecision', 'writerOwner', 'sideEffects',
];

/** @param {string[]} argv @returns {Options} */
function parseArgs(argv) {
  /** @type {Options} */
  const options = {
    root: DEFAULT_ROOT,
    inventory: null,
    surface: null,
    json: false,
    check: false,
    strictLines: false,
    scanExtra: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--check') options.check = true;
    else if (arg === '--strict-lines') options.strictLines = true;
    else if (arg === '--root') options.root = resolve(argv[++i] ?? '');
    else if (arg === '--inventory') options.inventory = resolve(argv[++i] ?? '');
    else if (arg === '--surface') options.surface = resolve(argv[++i] ?? '');
    else if (arg === '--scan-extra') options.scanExtra.push(resolve(argv[++i] ?? ''));
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(readFileSync(fileURLToPath(import.meta.url), 'utf8'));
      process.exit(0);
    } else {
      process.stderr.write(`entry-audit: unknown argument ${arg}\n`);
      process.exit(2);
    }
  }
  options.inventory ??= join(options.root, INVENTORY_REL);
  options.surface ??= join(options.root, SURFACE_REL);
  return options;
}

/** @param {string} root @param {(file: string) => boolean} predicate @returns {string[]} */
function walkFiles(root, predicate) {
  /** @type {string[]} */
  const out = [];
  /** @type {Set<string>} */
  const visiting = new Set();
  /** @param {string} dir */
  const walk = (dir) => {
    if (!existsSync(dir) || visiting.has(dir)) return;
    visiting.add(dir);
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const info = statSync(full);
      if (info.isDirectory()) {
        if (name === 'tests' || name === 'node_modules' || name === '.git') continue;
        walk(full);
      } else if (predicate(full)) {
        out.push(full);
      }
    }
  };
  walk(root);
  return out;
}

/** @param {string} source @param {number} index @returns {number} */
function lineAt(source, index) {
  return source.slice(0, index).split('\n').length;
}

// `app.use('/x')`, `app.use(['/a', '/b'], ...)`, and the verb forms. Only a
// literal first argument is discoverable; constant-path mounts (`/mcp`,
// `/api/debug-agent`) are declared with kind "mount" and discovery "manual".
/** @param {string} root @param {string[]} scanExtra @returns {Mount[]} */
function discoverMounts(root, scanExtra) {
  const files = walkFiles(join(root, 'server'), (f) => f.endsWith('.ts'));
  for (const extra of scanExtra) if (existsSync(extra)) files.push(extra);
  const found = [];
  const pattern = /app\.(use|get|post|put|patch|delete|all)\(\s*(\[[\s\S]*?\]|'[^']+'|"[^"]+")/g;
  for (const file of files.sort()) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(pattern)) {
      const literals = [...match[2].matchAll(/'([^']+)'|"([^"]+)"/g)].map((m) => m[1] ?? m[2]);
      if (literals.length === 0) continue;
      found.push({
        file: relative(root, file).split('\\').join('/'),
        absolute: file,
        line: lineAt(source, match.index),
        method: match[1],
        surface: literals.join(', '),
      });
    }
  }
  return found;
}

/** @param {string} root @returns {{ surface: string, line: number }[]} */
function discoverWsPaths(root) {
  const file = join(root, 'server/modules/websocket/services/transport/websocket-server.service.ts');
  const source = readFileSync(file, 'utf8');
  const found = [];
  for (const match of source.matchAll(/pathname(?:\.|\s*)(?:===\s*'([^']+)'|startsWith\('([^']+)'\))/g)) {
    found.push({ surface: match[1] ?? match[2], line: lineAt(source, match.index) });
  }
  return found;
}

/** @param {string} root @returns {Set<string>} */
function discoverWsMessageTypes(root) {
  const files = [
    join(root, 'server/modules/websocket/services/dispatch/chat-websocket.service.ts'),
    join(root, 'server/modules/websocket/services/ui/shell-websocket.service.ts'),
  ];
  const found = new Set();
  const notTypes = new Set(['string', 'number', 'boolean', 'object', 'undefined']);
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/case '([^']+)':/g)) found.add(match[1]);
    for (const match of source.matchAll(/data\.type === '([^']+)'/g)) {
      if (!notTypes.has(match[1])) found.add(match[1]);
    }
  }
  return found;
}

/** @param {string} root @returns {Map<string, { file: string, line: number }>} */
function discoverMcpTools(root) {
  const files = walkFiles(join(root, 'server/modules/mcp-gateway'), (f) => f.endsWith('.ts'));
  const found = new Map();
  for (const file of files.sort()) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/(name:\s*|_TOOL_NAME\s*=\s*)'([a-z][a-z0-9_]+)'/g)) {
      if (!found.has(match[2])) {
        found.set(match[2], {
          file: relative(root, file).split('\\').join('/'),
          line: lineAt(source, match.index),
        });
      }
    }
  }
  return found;
}

/** @param {string[]} errors @param {string} message */
function addError(errors, message) {
  errors.push(message);
}

/** @param {Entry[]} entries @param {string[]} errors @returns {boolean} */
function validateEntries(entries, errors) {
  if (!Array.isArray(entries) || entries.length === 0) {
    addError(errors, 'inventory is empty: an empty entry list cannot prove anything');
    return false;
  }
  const ids = new Set();
  for (const [index, entry] of entries.entries()) {
    const where = entry && typeof entry.id === 'string' ? entry.id : `entries[${index}]`;
    if (!entry || typeof entry !== 'object') {
      addError(errors, `${where}: not an object`);
      continue;
    }
    for (const field of REQUIRED_FIELDS) {
      if (!(field in entry)) addError(errors, `${where}: missing field ${field}`);
    }
    if (typeof entry.id === 'string') {
      if (ids.has(entry.id)) addError(errors, `duplicate id: ${entry.id}`);
      ids.add(entry.id);
    }
    if (!Array.isArray(entry.categories) || entry.categories.length === 0) {
      addError(errors, `${where}: categories must be a non-empty array`);
    }
    if (!Number.isInteger(entry.line) || entry.line < 1) {
      addError(errors, `${where}: line must be a positive integer`);
    }
  }
  return ids.size === entries.length;
}

/** @param {string} root @param {Entry[]} entries @param {boolean} strictLines @param {string[]} errors @returns {number} */
function checkAnchors(root, entries, strictLines, errors) {
  let checked = 0;
  for (const entry of entries) {
    const file = join(root, entry.file);
    if (!existsSync(file)) {
      addError(errors, `${entry.id}: source file missing: ${entry.file}`);
      continue;
    }
    const source = readFileSync(file, 'utf8');
    if (!source.includes(entry.anchor)) {
      addError(errors, `${entry.id}: anchor not found in ${entry.file}: ${JSON.stringify(entry.anchor)}`);
      continue;
    }
    if (strictLines) {
      const actual = source.split('\n')[entry.line - 1] ?? '';
      if (!actual.includes(entry.anchor)) {
        addError(errors, `${entry.id}: recorded line ${entry.line} no longer holds the anchor`);
        continue;
      }
    }
    checked += 1;
  }
  return checked;
}

/** @param {Entry[]} entries @param {Mount[]} discovered @param {string[]} errors */
function checkMountParity(entries, discovered, errors) {
  /** @param {string} file @param {string} surface @returns {string} */
  const key = (file, surface) => `${file}\u0000${surface}`;
  /** @type {Map<string, string[]>} */
  const pending = new Map();
  for (const entry of entries) {
    if (entry.kind !== 'mount' || entry.discovery === 'manual') continue;
    const k = key(entry.file, entry.surface);
    const bucket = pending.get(k);
    if (bucket) bucket.push(entry.id);
    else pending.set(k, [entry.id]);
  }
  for (const mount of discovered) {
    const k = key(mount.file, mount.surface);
    const ids = pending.get(k);
    if (!ids || ids.length === 0) {
      addError(
        errors,
        `unregistered rest mount ${mount.file}:${mount.line} ${mount.method}(${JSON.stringify(mount.surface)})`,
      );
      continue;
    }
    ids.pop();
  }
  for (const [k, ids] of pending) {
    for (const id of ids) {
      const [file, surface] = k.split('\u0000');
      addError(errors, `${id}: inventory row has no matching source mount (${file} ${surface})`);
    }
  }
}

/** @param {Entry[]} entries @param {string} kind @param {Iterable<string>} discovered @param {string} label @param {string[]} errors */
function checkSetParity(entries, kind, discovered, label, errors) {
  const expected = new Map(
    entries.filter((entry) => entry.kind === kind).map((entry) => [entry.surface, entry.id]),
  );
  for (const name of discovered) {
    if (!expected.has(name)) addError(errors, `unregistered ${label}: ${name}`);
    else expected.delete(name);
  }
  for (const [name, id] of expected) {
    addError(errors, `${id}: inventory row has no matching ${label} (${name})`);
  }
}

/** @param {Entry[]} entries @returns {Counts} */
function summarize(entries) {
  /** @param {(entry: Entry) => boolean} predicate @returns {number} */
  const count = (predicate) => entries.filter(predicate).length;
  /** @type {Record<string, number>} */
  const byCategory = {};
  for (const entry of entries) {
    for (const category of entry.categories ?? []) {
      byCategory[category] = (byCategory[category] ?? 0) + 1;
    }
  }
  return {
    restMounts: count((entry) => entry.transport === 'rest'),
    wsPaths: count((entry) => entry.kind === 'ws-path'),
    wsTypes: count((entry) => entry.kind === 'ws-message'),
    mcpTools: count((entry) => entry.transport === 'mcp'),
    processEntries: count((entry) => entry.transport === 'process'),
    total: entries.length,
    byCategory: Object.fromEntries(Object.entries(byCategory).sort(([a], [b]) => a.localeCompare(b))),
  };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  /** @type {string[]} */
  const errors = [];
  const inventoryPath = String(options.inventory);
  const surfacePath = String(options.surface);
  /** @type {{ schemaVersion?: number, entries?: Entry[] }} */
  let inventory;
  try {
    inventory = JSON.parse(readFileSync(inventoryPath, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`entry-audit: cannot read inventory ${inventoryPath}: ${message}\n`);
    process.exit(1);
  }
  const entries = [...(inventory.entries ?? [])].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  validateEntries(entries, errors);

  if (!existsSync(surfacePath) && !errors.length) {
    addError(errors, `audit document missing: ${relative(options.root, surfacePath)}`);
  }

  if (errors.length === 0) {
    checkAnchors(options.root, entries, options.strictLines, errors);
    checkMountParity(entries, discoverMounts(options.root, options.scanExtra), errors);
    checkSetParity(
      entries,
      'ws-path',
      discoverWsPaths(options.root).map((path) => path.surface),
      'websocket path',
      errors,
    );
    checkSetParity(entries, 'ws-message', discoverWsMessageTypes(options.root), 'websocket message type', errors);
    checkSetParity(entries, 'mcp-tool', [...discoverMcpTools(options.root).keys()], 'MCP tool', errors);
  }

  const stable = {
    schemaVersion: inventory.schemaVersion ?? 1,
    counts: summarize(entries),
    entries,
  };

  if (options.json) process.stdout.write(`${JSON.stringify(stable, null, 2)}\n`);

  if (!options.json && errors.length === 0) {
    const counts = stable.counts;
    process.stdout.write(
      `entry-audit: ${counts.total} entries — rest=${counts.restMounts} ws={paths:${counts.wsPaths},types:${counts.wsTypes}} mcp=${counts.mcpTools} process=${counts.processEntries}\n`,
    );
  }
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`entry-audit: ${error}\n`);
    process.exit(1);
  }
  process.exit(0);
}

main();
