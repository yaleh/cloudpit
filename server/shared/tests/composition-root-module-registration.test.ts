/**
 * AC4 — the composition root's MARGINAL COST of a module.
 *
 * The defect this criterion pins (2026-12-13): adding one module used to mean
 * editing a block inside `server/index.ts`, the file every other module also
 * edits. The composition-root task's claim is that a module now costs its OWN
 * file (a `compose()` and nothing else) plus ONE registration line in the
 * root's ordered table.
 *
 * The claim has three readings:
 *
 *   (a) green  — a fixture module registered with one array line runs, and the
 *                table reports it by name;
 *   (b) red    — the same module WITHOUT its registration line never composes,
 *                so the registration line is what makes it boot;
 *   (c) real   — the composition root (`server/main.ts`, moved out of the entry stub
 *                by `gap-server-bootstrap-phase-explicit`) is ≤ 800 lines, its table is
 *                built through the shared contract, and each simple module is one line of it.
 *
 * The fixture is in-process and imports only the contract leaf, so it neither
 * binds a port nor starts the server. The real-tree leg reads the composition
 * root as TEXT (the composition-root-wiring criterion's rule: a name inside a
 * comment is not a reading of code, so the table is located by its constructor).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createCompositionTable,
  defineCompositionModule,
  type CompositionModule,
} from '@/shared/composition.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../..');
const INDEX_PATH = path.join(REPO_ROOT, 'server/main.ts');
const INDEX_SOURCE = readFileSync(INDEX_PATH, 'utf8');

/** The simple modules whose registration the root spells on ONE line. */
const ONE_LINE_REGISTRATIONS = [
  'createSettingsModule({ app, authenticateToken, serverSettings })',
  'createQuayModule({ app, authenticateToken })',
  'createProvidersModule({ app, authenticateToken })',
] as const;

/** Every module the ordered table must name. */
const TABLE_MODULES = [
  'createWebsocketComposition',
  'createSettingsModule',
  'createQuayModule',
  'createProvidersModule',
  'createObservationComposition',
  'createSessionHostsComposition',
] as const;

test('AC4(a): a module file plus one registration line is composed', () => {
  const composed: string[] = [];
  // The fixture module's whole boot contribution: a `compose()` and a name.
  const fixtureModule = defineCompositionModule('fixture-module', () => {
    composed.push('fixture-module');
  });
  const table = createCompositionTable([
    defineCompositionModule('existing-module', () => composed.push('existing-module')),
    fixtureModule, // ← the ONE registration line a new module costs
  ] as CompositionModule[]);
  const names = table.run();

  console.log(`[module-registration] green composed=${composed.join(',')} table=${names.join(',')}`);
  assert.deepEqual(names, ['existing-module', 'fixture-module']);
  assert.ok(composed.includes('fixture-module'), 'the registered fixture module must compose');
});

test('AC4(b): without the registration line the module never composes (red reading)', () => {
  const composed: string[] = [];
  defineCompositionModule('fixture-module', () => {
    composed.push('fixture-module');
  });
  const names = createCompositionTable([
    defineCompositionModule('existing-module', () => composed.push('existing-module')),
  ]).run();

  console.log(`[module-registration] red composed=${composed.join(',')} table=${names.join(',')}`);
  assert.ok(!names.includes('fixture-module'), 'an unregistered module cannot appear in the table');
  assert.ok(!composed.includes('fixture-module'), 'an unregistered module must never compose');
  assert.deepEqual(composed, ['existing-module']);
});

test('AC4(c): the real root is ≤800 lines, uses the contract, and one-lines a simple module', () => {
  const lines = INDEX_SOURCE.split('\n').length - (INDEX_SOURCE.endsWith('\n') ? 1 : 0);
  const tableStart = INDEX_SOURCE.indexOf('createCompositionTable([');
  assert.ok(tableStart >= 0, 'server/main.ts must build its ordered table through the shared contract');
  const tableEnd = INDEX_SOURCE.indexOf(']);', tableStart);
  assert.ok(tableEnd > tableStart, 'the composition table literal must be closed');
  const tableSource = INDEX_SOURCE.slice(tableStart, tableEnd);

  console.log(`[module-registration] indexLines=${lines} tableChars=${tableSource.length}`);
  assert.ok(lines <= 800, `server/main.ts is ${lines} lines; the composition root must stay ≤800`);

  for (const moduleName of TABLE_MODULES) {
    assert.ok(tableSource.includes(moduleName), `${moduleName} must be a table entry`);
  }
  const sourceLines = INDEX_SOURCE.split('\n').map((line) => line.trim());
  for (const call of ONE_LINE_REGISTRATIONS) {
    const present = sourceLines.some((line) => line === `${call},`);
    console.log(`[module-registration] oneLine ${call} present=${present}`);
    assert.ok(present, `${call} must be its own one-line table entry`);
  }

  // The contract leaf may import nothing from the module tree (AC-394 (d)).
  const compositionSource = readFileSync(path.join(REPO_ROOT, 'server/shared/composition.ts'), 'utf8');
  assert.doesNotMatch(compositionSource, /from\s+['"](?:@\/modules|\.\.\/modules)/, 'the composition contract must stay a leaf');
});
