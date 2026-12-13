#!/usr/bin/env node
/**
 * The Electron ArchGuard scope runner, pinned in both directions: the shipping tree yields the
 * expected inventory/fan readings, and a synthetic tree proves the reader actually counts edges
 * and excludes `tests/` (so a green shipping reading cannot come from a reader that finds
 * nothing). The invariant checks are exercised with a synthetic leak and a synthetic cycle, so
 * "0 cycles" is a measured pass rather than an unconditional constant.
 *
 * Run: node --test scripts/archguard-electron-scope.test.mjs
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  REQUIRED_ENTRYPOINTS,
  buildFileGraph,
  buildReport,
  countTestJsFamilyFiles,
  extractRelativeSpecifiers,
  readCycleMetrics,
  readProductionInventory,
  resolveImport,
} from './archguard-electron-scope.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string>} files electron-relative path -> source
 * @returns {string}
 */
function fixture(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), 'archguard-electron-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [relative, source] of Object.entries(files)) {
    const absolute = path.join(root, 'electron', relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, source, 'utf8');
  }
  return root;
}

/**
 * @param {Map<string, { fanIn: number, fanOut: number }>} byFile
 * @param {string} file
 * @returns {{ fanIn: number, fanOut: number }}
 */
function fanOf(byFile, file) {
  const entry = byFile.get(file);
  assert.ok(entry, `${file} missing from the fan graph`);
  return entry;
}

describe('readProductionInventory', () => {
  it('inventories the shipping production runtime files and excludes tests', () => {
    const inventory = readProductionInventory(REPO_ROOT);
    const files = inventory.map((entry) => entry.file);

    for (const entrypoint of REQUIRED_ENTRYPOINTS) {
      assert.ok(files.includes(entrypoint), `${entrypoint} missing from inventory`);
    }
    assert.ok(files.includes('preload.cjs'), 'preload.cjs is a production runtime file');
    const preload = inventory.find((entry) => entry.file === 'preload.cjs');
    assert.ok(preload, 'preload.cjs must be inventoried');
    assert.equal(
      preload.parseable,
      false,
      'ArchGuard 0.1.45 skips .cjs, so preload.cjs must be recorded as unsupported',
    );
    assert.equal(files.some((file) => file.startsWith('tests/')), false);
    assert.equal(files.length, 15, 'production JS-family files under electron/');
    assert.equal(countTestJsFamilyFiles(REPO_ROOT), 5);
  });

  it('records a non-zero LOC for the entry scripts that declare no entities', () => {
    const inventory = readProductionInventory(REPO_ROOT);
    for (const entrypoint of ['main.js', 'launcher/launcher.js', 'desktopWindow.js']) {
      const entry = inventory.find((candidate) => candidate.file === entrypoint);
      assert.ok(entry, `${entrypoint} is missing from the inventory`);
      assert.ok(entry.loc > 0, `${entrypoint} has no LOC reading`);
    }
  });

  it('skips tests/ at any depth in a synthetic tree', (t) => {
    const root = fixture(t, {
      'main.js': "import './a.js';\n",
      'a.js': 'export const a = 1;\n',
      'tests/deep/main.test.mjs': "import '../main.js';\n",
    });
    assert.deepEqual(
      readProductionInventory(root).map((entry) => entry.file),
      ['a.js', 'main.js'],
    );
  });
});

describe('file-level internal import graph', () => {
  it('extracts only relative specifiers and de-duplicates them', () => {
    assert.deepEqual(
      extractRelativeSpecifiers(
        [
          "import a from './a.js';",
          "export * from './b.js';",
          "import 'electron';",
          "import 'node:fs';",
          "const c = require('../c.js');",
          "const d = require('./a.js');",
        ].join('\n'),
      ),
      ['./a.js', './b.js', '../c.js'],
    );
  });

  it('resolves extensionless and index specifiers', () => {
    const known = new Set(['a.js', 'pkg/index.js', 'c.cjs']);
    assert.equal(resolveImport('main.js', './a', known), 'a.js');
    assert.equal(resolveImport('main.js', './pkg', known), 'pkg/index.js');
    assert.equal(resolveImport('main.js', './c', known), 'c.cjs');
    assert.equal(resolveImport('main.js', './missing', known), null);
  });

  it('counts fan-in/fan-out over a synthetic tree and ignores external imports', (t) => {
    const root = fixture(t, {
      'main.js': "import './a.js';\nimport 'electron';\n",
      'a.js': "import './b.js';\nimport 'node:fs';\n",
      'b.js': 'export const b = 1;\n',
      'preload.cjs': "require('./a.js');\n",
    });
    const graph = buildFileGraph(root, readProductionInventory(root));
    const byFile = new Map(graph.files.map((entry) => [entry.file, entry]));
    assert.equal(fanOf(byFile, 'main.js').fanOut, 1);
    assert.equal(fanOf(byFile, 'main.js').fanIn, 0);
    assert.equal(fanOf(byFile, 'a.js').fanIn, 2);
    assert.equal(fanOf(byFile, 'a.js').fanOut, 1);
    assert.equal(fanOf(byFile, 'b.js').fanIn, 1);
    assert.equal(fanOf(byFile, 'preload.cjs').fanOut, 1);
    assert.deepEqual(graph.edges, [
      { from: 'a.js', to: 'b.js', specifier: './b.js' },
      { from: 'main.js', to: 'a.js', specifier: './a.js' },
      { from: 'preload.cjs', to: 'a.js', specifier: './a.js' },
    ]);
  });
});

describe('readCycleMetrics', () => {
  it('treats an empty cycle list as maxScc=1', () => {
    assert.deepEqual(readCycleMetrics({ cycles: [] }), { cycles: 0, maxScc: 1, sccList: [] });
  });

  it('reads the largest SCC from a reported cycle', () => {
    const reading = readCycleMetrics({
      cycles: [{ size: 3, modules: ['a.js', 'b.js', 'c.js'] }],
    });
    assert.equal(reading.cycles, 1);
    assert.equal(reading.maxScc, 3);
    assert.deepEqual(reading.sccList[0].members, ['a.js', 'b.js', 'c.js']);
  });

  it('uses the member count when a cycle carries no size', () => {
    assert.equal(readCycleMetrics({ cycles: [{ modules: ['a.js', 'b.js'] }] }).maxScc, 2);
  });
});

describe('buildReport invariants', () => {
  /**
   * @param {string} root
   * @param {any} packageJson
   * @param {any} classJson
   * @returns {ReturnType<typeof buildReport>}
   */
  function reportFor(root, packageJson, classJson) {
    const inventory = readProductionInventory(root);
    return buildReport({
      root,
      workDir: path.join(root, '.archguard', 'electron'),
      cli: path.join(root, 'missing-archguard', 'dist', 'cli', 'index.js'),
      archguardOutput: 'Exclude rules — config exclude: 1 rule(s) [electron/tests/**]',
      packageJson,
      classJson,
      inventory,
    });
  }

  /**
   * @param {string} root
   * @returns {{ packageJson: { sourceFiles: string[], metrics: { entityCount: number, relationCount: number, cycles: any[] } },
   *   classJson: { metrics: { entityCount: number, relationCount: number, cycles: any[], fileStats: any[] } } }}
   */
  function passingInputs(root) {
    const inventory = readProductionInventory(root);
    const sourceFiles = inventory
      .filter((entry) => entry.parseable)
      .map((entry) => path.join(root, 'electron', entry.file));
    return {
      packageJson: {
        sourceFiles,
        metrics: { entityCount: 3, relationCount: 0, cycles: [] },
      },
      classJson: {
        metrics: { entityCount: 23, relationCount: 208, cycles: [], fileStats: [] },
      },
    };
  }

  it('passes on a clean synthetic scope', (t) => {
    const root = fixture(t, {
      'main.js': "import './launcher/launcher.js';\n",
      'launcher/launcher.js': '',
      'desktopWindow.js': '',
      'localServer.js': '',
      'viewHost.js': '',
      'tests/x.test.mjs': '',
    });
    const { packageJson, classJson } = passingInputs(root);
    const report = reportFor(root, packageJson, classJson);
    assert.equal(report.ok, true);
    assert.equal(report.excludeRuleObserved, true);
    assert.equal(report.inventory.jsFamilyIncludingTests, 6);
  });

  it('fails when a test source leaks into the scope', (t) => {
    const root = fixture(t, { 'main.js': '', 'launcher/launcher.js': '', 'tests/x.test.mjs': '' });
    const { packageJson, classJson } = passingInputs(root);
    packageJson.sourceFiles.push(path.join(root, 'electron', 'tests', 'x.test.mjs'));
    const report = reportFor(root, packageJson, classJson);
    assert.equal(report.checks.testsExcluded, false);
    assert.equal(report.ok, false);
  });

  it('fails when ArchGuard reports a cycle', (t) => {
    const root = fixture(t, { 'main.js': '' });
    const { packageJson, classJson } = passingInputs(root);
    classJson.metrics.cycles = [{ size: 2, modules: ['a.js', 'b.js'] }];
    const report = reportFor(root, packageJson, classJson);
    assert.equal(report.checks.classCyclesEmpty, false);
    assert.equal(report.graph.class.maxScc, 2);
    assert.equal(report.ok, false);
  });
});
