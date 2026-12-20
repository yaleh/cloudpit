#!/usr/bin/env node
// Shared-instance permission ratchet: "unclassified means deny" as an executable check.
//
// MU-01 enumerated every entry (`docs/security/shared-instance-entry-inventory.json`).
// MU-02 freezes the classification vocabulary in
// `server/modules/auth/shared-instance/contract.ts` and makes the enumeration load-bearing:
//
//   1. every inventory row must carry an `operationClass` that the contract DECLARES —
//      a row with a missing or unknown class is an unclassified entry and fails;
//   2. the two sides must not drift: every class the contract declares must be in use by
//      the inventory, and no class may appear in the inventory without a declaration;
//   3. the Reader decision must stay inside the explicit whitelist: a row may be
//      Reader-readable only when its class is one of `READER_READABLE_CLASSES`, or when
//      its id is named in `READER_ENTRY_ALLOWLIST` (the two tab-registration frames);
//   4. the source must still agree with the inventory — `entry-audit.mjs --check` is the
//      single discovery implementation and is invoked here, so a new REST mount, WS type
//      or MCP tool without a row is refused instead of silently unclassified.
//
// `--scan-extra <file>` scans a fixture file for the three discoverable declaration
// shapes (mount / WS case-or-type / MCP tool name). It exists so the negative controls can
// add ONE unclassified entry, assert this checker names it, remove it, and assert green —
// without editing a shipped source file. The file is never part of the shipped surface.
//
// Usage:
//   node scripts/shared-instance/permission-ratchet.mjs --check
//   node scripts/shared-instance/permission-ratchet.mjs --check --root <dir>
//   node scripts/shared-instance/permission-ratchet.mjs --check --inventory <file>
//   node scripts/shared-instance/permission-ratchet.mjs --check --scan-extra <fixture.ts>
//   node scripts/shared-instance/permission-ratchet.mjs --check --json
//
// Exit codes: 0 = contract, inventory and source agree; 1 = ratchet failure (unclassified
// entry, contract/inventory drift, Reader whitelist violation, entry-audit red);
// 2 = usage error (unknown argument, missing --check).

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(HERE, '..', '..');
const CONTRACT_REL = 'server/modules/auth/shared-instance/contract.ts';
const INVENTORY_REL = 'docs/security/shared-instance-entry-inventory.json';
const ENTRY_AUDIT_REL = 'scripts/shared-instance/entry-audit.mjs';
const READER_DECISIONS = ['allow', 'allow-read-only', 'deny', 'n/a'];
const REQUIRED_CONTRACT_ARRAYS = [
  'ROLES',
  'AUTH_METHODS',
  'CAPABILITIES',
  'OPERATION_CLASSES',
  'READER_READABLE_CLASSES',
  'SURFACES',
  'READER_ENTRY_ALLOWLIST',
];

/**
 * @typedef {{
 *   id?: string, operationClass?: string, readerDecision?: string, categories?: string[],
 *   kind?: string, file?: string, anchor?: string,
 * }} Entry
 * @typedef {{
 *   root: string, inventory: string, entryAudit: string, contract: string, check: boolean,
 *   json: boolean, scanExtra: string[],
 * }} Options
 * @typedef {{ usedClasses: string[], readerAllow: number, overrides: number }} Reading
 */

/** @param {string[]} argv @returns {Options} */
function parseArgs(argv) {
  /** @type {Options} */
  const options = {
    root: DEFAULT_ROOT,
    inventory: '',
    entryAudit: '',
    contract: '',
    check: false,
    json: false,
    scanExtra: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') options.check = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--root') options.root = resolve(argv[++i] ?? '');
    else if (arg === '--inventory') options.inventory = resolve(argv[++i] ?? '');
    else if (arg === '--entry-audit') options.entryAudit = resolve(argv[++i] ?? '');
    else if (arg === '--contract') options.contract = resolve(argv[++i] ?? '');
    else if (arg === '--scan-extra') options.scanExtra.push(resolve(argv[++i] ?? ''));
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(readFileSync(fileURLToPath(import.meta.url), 'utf8'));
      process.exit(0);
    } else {
      process.stderr.write(`permission-ratchet: unknown argument ${arg}\n`);
      process.exit(2);
    }
  }
  options.inventory ||= join(options.root, INVENTORY_REL);
  options.entryAudit ||= join(options.root, ENTRY_AUDIT_REL);
  options.contract ||= join(options.root, CONTRACT_REL);
  return options;
}

/**
 * Reads one `export const NAME = ['a', 'b'] as const;` declaration from the contract
 * source. The contract keeps these arrays single-purpose and literal so the ratchet reads
 * the same names the Gate imports instead of keeping a second copy.
 *
 * @param {string} source @param {string} name @returns {string[] | null}
 */
function readConstArray(source, name) {
  const match = source.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const;`));
  if (!match) return null;
  return [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1]);
}

/**
 * @param {string} message @param {string[]} errors
 */
function addError(errors, message) {
  errors.push(message);
}

/**
 * @param {Options} options @param {string[]} errors
 * @returns {Record<string, string[]> | null}
 */
function readContract(options, errors) {
  if (!existsSync(options.contract)) {
    addError(errors, `contract missing: ${relative(options.root, options.contract)}`);
    return null;
  }
  const source = readFileSync(options.contract, 'utf8');
  /** @type {Record<string, string[]>} */
  const tables = {};
  for (const name of REQUIRED_CONTRACT_ARRAYS) {
    const values = readConstArray(source, name);
    if (values === null) {
      addError(errors, `contract ${relative(options.root, options.contract)} does not declare ${name} as a literal array`);
      continue;
    }
    tables[name] = values;
  }
  return tables;
}

/**
 * @param {Options} options @param {string[]} errors
 * @returns {{ entries: Entry[] } | null}
 */
function readInventory(options, errors) {
  if (!existsSync(options.inventory)) {
    addError(errors, `inventory missing: ${relative(options.root, options.inventory)}`);
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(options.inventory, 'utf8'));
    const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    if (entries.length === 0) {
      addError(errors, 'inventory is empty: an empty entry list cannot prove anything');
      return null;
    }
    return { entries };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    addError(errors, `inventory is not valid JSON: ${message}`);
    return null;
  }
}

/**
 * @param {Entry[]} entries
 * @param {Record<string, string[]>} tables
 * @param {string[]} errors
 * @returns {Reading}
 */
function checkClassifications(entries, tables, errors) {
  const declaredClasses = tables.OPERATION_CLASSES ?? [];
  const readableClasses = tables.READER_READABLE_CLASSES ?? [];
  const allowlist = tables.READER_ENTRY_ALLOWLIST ?? [];
  const seen = new Set();
  const used = new Set();
  let readerAllow = 0;
  let overrides = 0;

  for (const [index, entry] of entries.entries()) {
    const id = typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : `entries[${index}]`;
    if (seen.has(id)) addError(errors, `duplicate inventory id: ${id}`);
    seen.add(id);

    const operationClass = entry.operationClass;
    if (typeof operationClass !== 'string' || operationClass.length === 0) {
      addError(errors, `unclassified entry ${id}: operationClass is missing`);
    } else if (!declaredClasses.includes(operationClass)) {
      addError(
        errors,
        `unclassified entry ${id}: operationClass=${JSON.stringify(operationClass)} is not declared by ${CONTRACT_REL}`,
      );
    } else {
      used.add(operationClass);
    }

    const decision = entry.readerDecision;
    if (typeof decision !== 'string' || !READER_DECISIONS.includes(decision)) {
      addError(errors, `entry ${id}: readerDecision=${JSON.stringify(decision)} is not one of ${READER_DECISIONS.join('|')}`);
      continue;
    }
    if (decision === 'allow' || decision === 'allow-read-only') {
      readerAllow += 1;
      if (allowlist.includes(id)) {
        overrides += 1;
      } else if (typeof operationClass !== 'string' || !readableClasses.includes(operationClass)) {
        addError(
          errors,
          `entry ${id}: Reader is allowed on operationClass=${JSON.stringify(operationClass)} — only ${readableClasses.join('|')} or an explicit READER_ENTRY_ALLOWLIST id may be Reader-readable`,
        );
      }
    }
  }

  for (const operationClass of declaredClasses) {
    if (!used.has(operationClass)) {
      addError(
        errors,
        `contract declares operationClass ${JSON.stringify(operationClass)} but no inventory entry uses it — the table and the inventory drifted`,
      );
    }
  }
  for (const name of ['ROLES', 'SURFACES', 'CAPABILITIES', 'AUTH_METHODS']) {
    const values = tables[name] ?? [];
    if (values.length === 0) addError(errors, `contract declares an empty ${name} table`);
  }
  return { usedClasses: [...used].sort(), readerAllow, overrides };
}

/**
 * Scans ONE fixture file for the three discoverable declaration shapes. Anything found is
 * unclassified by construction: the inventory cannot list a fixture file.
 *
 * @param {string} file @param {string} root @param {string[]} errors
 */
function scanExtraFile(file, root, errors) {
  if (!existsSync(file)) return;
  const source = readFileSync(file, 'utf8');
  const label = relative(root, file).split('\\').join('/');
  const lineAt = (/** @type {number} */ index) => source.slice(0, index).split('\n').length;

  for (const match of source.matchAll(/app\.(use|get|post|put|patch|delete|all)\(\s*(\[[\s\S]*?\]|'[^']+'|"[^"]+")/g)) {
    const surface = [...match[2].matchAll(/'([^']+)'|"([^"]+)"/g)].map((item) => item[1] ?? item[2]).join(', ');
    addError(errors, `unclassified rest route ${label}:${lineAt(match.index ?? 0)} ${match[1]}(${JSON.stringify(surface)})`);
  }
  for (const match of source.matchAll(/case '([^']+)':/g)) {
    addError(errors, `unclassified ws type ${JSON.stringify(match[1])} (${label}:${lineAt(match.index ?? 0)})`);
  }
  for (const match of source.matchAll(/data\.type === '([^']+)'/g)) {
    addError(errors, `unclassified ws type ${JSON.stringify(match[1])} (${label}:${lineAt(match.index ?? 0)})`);
  }
  for (const match of source.matchAll(/(?:name:\s*|_TOOL_NAME\s*=\s*)'([a-z][a-z0-9_]+)'/g)) {
    addError(errors, `unclassified mcp tool ${JSON.stringify(match[1])} (${label}:${lineAt(match.index ?? 0)})`);
  }
}

/**
 * Runs the single discovery implementation over the real tree. The ratchet does not own a
 * second scanner: entry-audit already proves every source declaration has an inventory row.
 *
 * @param {Options} options @param {string[]} errors
 */
function checkSourceParity(options, errors) {
  if (!existsSync(options.entryAudit)) {
    addError(errors, `entry-audit checker missing: ${relative(options.root, options.entryAudit)} (cannot prove source parity)`);
    return;
  }
  const result = spawnSync(
    process.execPath,
    [options.entryAudit, '--check', '--root', options.root, '--inventory', options.inventory],
    { encoding: 'utf8' },
  );
  if (result.status === 0) return;
  const stderr = String(result.stderr ?? '').trim();
  const detail = stderr === '' ? `exit ${String(result.status)}` : stderr.split('\n').slice(0, 8).join(' | ');
  addError(errors, `entry-audit refused the source/inventory pair: ${detail}`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.check) {
    process.stderr.write('usage: node scripts/shared-instance/permission-ratchet.mjs --check [options]\n');
    process.exit(2);
  }

  /** @type {string[]} */
  const errors = [];
  const tables = readContract(options, errors);
  const inventory = readInventory(options, errors);

  /** @type {Reading} */
  let reading = { usedClasses: [], readerAllow: 0, overrides: 0 };
  if (tables !== null && inventory !== null) {
    reading = checkClassifications(inventory.entries, tables, errors);
    if (errors.length === 0) checkSourceParity(options, errors);
    for (const extra of options.scanExtra) scanExtraFile(extra, options.root, errors);
  }

  const report = {
    ok: errors.length === 0,
    entries: inventory === null ? 0 : inventory.entries.length,
    contract: {
      operationClasses: tables?.OPERATION_CLASSES ?? [],
      readableClasses: tables?.READER_READABLE_CLASSES ?? [],
      readerEntryAllowlist: tables?.READER_ENTRY_ALLOWLIST ?? [],
      roles: tables?.ROLES ?? [],
    },
    inventory: reading,
    errors,
  };

  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (errors.length === 0) {
    process.stdout.write(
      `permission-ratchet: ${report.entries} entries — classes=${reading.usedClasses.join(',')} ` +
        `reader-allow=${reading.readerAllow} overrides=${reading.overrides} unclassified=0\n`,
    );
  }
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`permission-ratchet: ${error}\n`);
    process.exit(1);
  }
  process.exit(0);
}

main();
