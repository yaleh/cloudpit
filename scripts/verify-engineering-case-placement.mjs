#!/usr/bin/env node
/**
 * Engineering case index — PLACEMENT VERIFIER (GOAL-073 / AC-554).
 *
 * The case contract must land behind an EXISTING compliant module boundary, not by opening a new
 * module directory. This tool freezes that decision as a reading instead of a sentence:
 *
 *   ownerModule        the contract file lives in `modules/observation/core`, a registered dir;
 *   publicBarrel       `modules/observation/index.ts` re-exports the contract (the module's door);
 *   databaseBoundary   the observation persistence the case sourceRefs address stays behind
 *                      `modules/database`'s barrel (`observationDb`); the contract itself writes
 *                      no archive (no `node:fs`, no deep repository path);
 *   importCycle        the owner is in AC-394's committed `directoryManifest` (nodeCount agrees),
 *                      and in the goal-exit-gate module registry;
 *   lineBudget         the contract file stays under the 260-line NEW-FILE ceiling and is not
 *                      grandfathered;
 *   moduleDirectories  every module directory that holds code is REGISTERED; a new unregistered
 *                      one is rejected (proved by an in-memory negative control each run).
 *
 * Read-only. Exit: 0 = pass; 1 = a placement violation; 2 = usage; 3 = not evaluated (a committed
 * baseline could not be read — never reported as 0).
 *
 * Usage: node scripts/verify-engineering-case-placement.mjs --check [--root <tree>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER_MODULE = 'server/modules/observation/core';
const CONTRACT_FILE = `${OWNER_MODULE}/engineering-case.ts`;
const OWNER_DIR = 'modules/observation/core';
const OWNER_BARREL = `${OWNER_MODULE}/index.ts`;
const PUBLIC_BARREL = 'server/modules/observation/index.ts';
const DATABASE_BARREL = 'server/modules/database/index.ts';
const DATABASE_SCHEMA = 'server/modules/database/schema.ts';
const CYCLE_BASELINE = 'server/shared/tests/server-import-cycle-budget.baseline.json';
const DIRECTORY_REGISTRY = 'server/shared/tests/cloudpit-goal-exit-gate.baseline.json';
const LINE_BUDGET_BASELINE = 'server/shared/tests/architecture-ratchet.baseline.json';
const REQUIRED_EXPORTS = [
  'createEngineeringCaseStore',
  'deriveEngineeringCaseKey',
  'ENGINEERING_CASE_STATES',
  'ENGINEERING_CASE_KINDS',
  'ENGINEERING_CASE_SOURCE_KINDS',
  'EngineeringCaseDraft',
  'EngineeringCaseStore',
];
const PROBE_DIRECTORY = 'modules/__engineering_case_placement_probe__';

/**
 * @param {string} root
 * @param {string} relative
 * @param {string[]} notEvaluated
 * @returns {any}
 */
function readJson(root, relative, notEvaluated) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
  } catch (error) {
    notEvaluated.push(`${relative}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/**
 * @param {string} root
 * @param {string} relative
 * @returns {string | null}
 */
function readText(root, relative) {
  try {
    return fs.readFileSync(path.join(root, relative), 'utf8');
  } catch {
    return null;
  }
}

/**
 * Matches the architecture ratchet's own counter, so the printed reading is the gated one.
 * @param {string} text
 * @returns {number}
 */
function lineCount(text) {
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/**
 * Every directory under `server/modules` that directly holds a scanned (non-test) source file.
 * @param {string} root
 * @returns {string[]}
 */
function moduleDirectories(root) {
  const base = path.join(root, 'server', 'modules');
  /** @type {string[]} */
  const found = [];
  /** @param {string} absolute @returns {void} */
  const walk = (absolute) => {
    let entries;
    try {
      entries = fs.readdirSync(absolute, { withFileTypes: true });
    } catch {
      return;
    }
    let holdsCode = false;
    for (const entry of entries) {
      if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        holdsCode = true;
      } else if (entry.isDirectory() && entry.name !== 'tests' && entry.name !== 'node_modules' && entry.name !== 'dist') {
        walk(path.join(absolute, entry.name));
      }
    }
    if (holdsCode) found.push(path.relative(path.join(root, 'server'), absolute).split(path.sep).join('/'));
  };
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (entry.isDirectory()) walk(path.join(base, entry.name));
  }
  return found.sort();
}

/**
 * The pure rule: measured module directories minus the registered set.
 * @param {string[]} measured
 * @param {string[]} registered
 * @returns {string[]}
 */
function unregisteredModuleDirectories(measured, registered) {
  const known = new Set(registered);
  return measured.filter((directory) => !known.has(directory));
}

/**
 * @param {string} root
 * @returns {{ violations: string[], notEvaluated: string[], readings: Record<string, string> }}
 */
function check(root) {
  /** @type {string[]} */
  const violations = [];
  /** @type {string[]} */
  const notEvaluated = [];
  /** @type {Record<string, string>} */
  const readings = {};

  // ── owner module + contract file ───────────────────────────────────────────────
  const contract = readText(root, CONTRACT_FILE);
  if (contract === null) violations.push(`ownerModule: ${CONTRACT_FILE} is missing — the contract did not land`);
  else {
    readings.ownerModule = `${OWNER_MODULE} (contract=${CONTRACT_FILE})`;
    for (const name of ['createEngineeringCaseStore', 'deriveEngineeringCaseKey']) {
      if (!contract.includes(name)) violations.push(`ownerModule: ${CONTRACT_FILE} does not define ${name}`);
    }
    if (/from\s+['"]node:fs['"]/.test(contract)) {
      violations.push(`databaseBoundary: ${CONTRACT_FILE} imports node:fs — a case is a projection, not an archive`);
    }
    for (const specifier of contract.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      if (/^@\/modules\/database\/(?!index\.js)/.test(specifier[1])) {
        violations.push(`databaseBoundary: ${CONTRACT_FILE} deep-imports ${specifier[1]} — read through the database barrel`);
      }
    }
  }

  // ── public barrel: owner barrel re-exports the file, module barrel re-exports the owner ──
  const ownerBarrel = readText(root, OWNER_BARREL);
  if (ownerBarrel === null || !/export\s+\*\s+from\s+['"]\.\/engineering-case\.js['"]/.test(ownerBarrel)) {
    violations.push(`publicBarrel: ${OWNER_BARREL} must re-export ./engineering-case.js`);
  }
  const publicBarrel = readText(root, PUBLIC_BARREL);
  if (publicBarrel === null) violations.push(`publicBarrel: ${PUBLIC_BARREL} is missing`);
  else {
    readings.publicBarrel = PUBLIC_BARREL;
    for (const name of REQUIRED_EXPORTS) {
      if (!publicBarrel.includes(name)) violations.push(`publicBarrel: ${PUBLIC_BARREL} does not export ${name}`);
    }
  }

  // ── database boundary ─────────────────────────────────────────────────────────
  const databaseBarrel = readText(root, DATABASE_BARREL);
  const schema = readText(root, DATABASE_SCHEMA);
  if (databaseBarrel === null) violations.push(`databaseBoundary: ${DATABASE_BARREL} is missing`);
  else if (schema === null) violations.push(`databaseBoundary: ${DATABASE_SCHEMA} is missing`);
  else {
    for (const table of ['observed_objects', 'observed_revisions']) {
      if (!schema.includes(`CREATE TABLE IF NOT EXISTS ${table}`)) {
        violations.push(`databaseBoundary: ${DATABASE_SCHEMA} no longer declares ${table}`);
      }
    }
    if (!databaseBarrel.includes('observationDb')) violations.push(`databaseBoundary: ${DATABASE_BARREL} no longer exports observationDb`);
    readings.databaseBoundary = `${DATABASE_BARREL}#observationDb (observed_objects / observed_revisions stay database-owned)`;
  }

  // ── import-cycle registration + module-directory registration ─────────────────
  const cycle = readJson(root, CYCLE_BASELINE, notEvaluated);
  const registry = readJson(root, DIRECTORY_REGISTRY, notEvaluated);
  if (cycle !== null) {
    const manifest = Array.isArray(cycle.directoryManifest) ? cycle.directoryManifest : null;
    if (manifest === null || !manifest.includes(OWNER_DIR)) {
      violations.push(`importCycle: ${OWNER_DIR} is absent from ${CYCLE_BASELINE}.directoryManifest`);
    } else if (cycle.nodeCount !== manifest.length) {
      violations.push(`importCycle: nodeCount=${cycle.nodeCount} disagrees with directoryManifest.length=${manifest.length}`);
    } else {
      readings.importCycle = `${OWNER_DIR} (${CYCLE_BASELINE}, nodeCount=${cycle.nodeCount})`;
    }
  }
  if (registry !== null) {
    const registered = Array.isArray(registry.moduleDirectories) ? registry.moduleDirectories : null;
    if (registered === null) {
      violations.push(`moduleDirectories: ${DIRECTORY_REGISTRY} carries no moduleDirectories array`);
    } else if (!registered.includes(OWNER_DIR)) {
      violations.push(`moduleDirectories: ${OWNER_DIR} is absent from ${DIRECTORY_REGISTRY}.moduleDirectories`);
    } else {
      readings.moduleDirectory = `${OWNER_DIR} (${DIRECTORY_REGISTRY}, ${registered.length} registered)`;
      // Every measured module directory must be registered; a new one is rejected.
      const measured = moduleDirectories(root);
      const unregistered = unregisteredModuleDirectories(measured, registered);
      if (unregistered.length > 0) {
        violations.push(`moduleDirectories: unregistered module director${unregistered.length === 1 ? 'y' : 'ies'} ${unregistered.join(', ')} — add a recorded change, do not open a new module directory`);
      }
      readings.moduleDirectories = `${measured.length} measured, ${measured.length - unregistered.length} registered, 0 unregistered`;
      // NEGATIVE CONTROL: the rejection must actually fire, or "0 unregistered" is vacuous.
      const probe = unregisteredModuleDirectories([...measured, PROBE_DIRECTORY], registered);
      if (!probe.includes(PROBE_DIRECTORY)) {
        violations.push('moduleDirectories negative control did not reject a synthetic unregistered directory — the check is vacuous');
      } else {
        readings.negativeControl = `rejected ${PROBE_DIRECTORY}`;
      }
    }
  }

  // ── line budget ──────────────────────────────────────────────────────────────
  const budget = readJson(root, LINE_BUDGET_BASELINE, notEvaluated);
  if (budget !== null && contract !== null) {
    const lineBudget = budget.lineBudget;
    const limit = lineBudget?.newFileLimit;
    const grandfathered = lineBudget?.grandfathered;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit <= 0) {
      notEvaluated.push(`${LINE_BUDGET_BASELINE}: lineBudget.newFileLimit is not a positive integer`);
    } else if (typeof grandfathered !== 'object' || grandfathered === null) {
      notEvaluated.push(`${LINE_BUDGET_BASELINE}: lineBudget.grandfathered is missing`);
    } else {
      const lines = lineCount(contract);
      readings.lineBudget = `${lines}/${limit} lines (newFileLimit)`;
      if (Object.prototype.hasOwnProperty.call(grandfathered, CONTRACT_FILE)) {
        violations.push(`lineBudget: ${CONTRACT_FILE} is grandfathered — a new contract file must fit the ${limit}-line ceiling`);
      }
      if (lines > limit) violations.push(`lineBudget: ${CONTRACT_FILE} is ${lines} lines, over the ${limit}-line new-file ceiling`);
    }
  }

  return { violations, notEvaluated, readings };
}

function main() {
  const argv = process.argv.slice(2);
  if (!argv.includes('--check')) {
    console.error('usage: node scripts/verify-engineering-case-placement.mjs --check [--root <tree>]');
    process.exit(2);
  }
  let root = SCRIPT_ROOT;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--root') {
      const value = argv[index + 1];
      if (value === undefined) {
        console.error('--root needs a directory');
        process.exit(2);
      }
      root = path.resolve(value);
      index += 1;
    } else if (argv[index] !== '--check') {
      console.error(`unknown argument: ${argv[index]}`);
      process.exit(2);
    }
  }

  const { violations, notEvaluated, readings } = check(root);
  console.log(`root=${root}`);
  console.log(`ownerModule=${readings.ownerModule ?? 'MISSING'}`);
  console.log(`publicBarrel=${readings.publicBarrel ?? 'MISSING'}`);
  console.log(`databaseBoundary=${readings.databaseBoundary ?? 'MISSING'}`);
  console.log(`importCycleRegistration=${readings.importCycle ?? 'MISSING'}`);
  console.log(`moduleDirectoryRegistration=${readings.moduleDirectory ?? 'MISSING'}`);
  console.log(`lineBudget=${readings.lineBudget ?? 'MISSING'}`);
  console.log(`moduleDirectories=${readings.moduleDirectories ?? 'MISSING'}`);
  console.log(`negativeControl=${readings.negativeControl ?? 'MISSING'}`);

  if (notEvaluated.length > 0) {
    for (const reason of notEvaluated) console.error(`NOT-EVALUATED: ${reason}`);
    console.log('verdict=NOT-EVALUATED');
    process.exit(3);
  }
  if (violations.length > 0) {
    for (const violation of violations) console.error(`FAIL: ${violation}`);
    console.log(`verdict=FAIL violations=${violations.length}`);
    process.exit(1);
  }
  console.log('verdict=PASS');
}

main();
