#!/usr/bin/env node
/**
 * Tests for `scripts/archguard-test-architecture.mjs`.
 *
 * Run with: node --test scripts/archguard-test-architecture.test.mjs
 *
 * The ArchGuard package is INJECTED (`deps.loadArchguard`) so this file runs in any checkout,
 * including one where the plugin's npm cache is absent. The real parser is exercised by the
 * runner's recorded readings, not by this file; what is pinned here is the part this task owns:
 * scope discovery, the isolation guard's two arms, the import graph/SCC reading, and the
 * deterministic report + fail-closed CLI.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  ArchguardUnavailableError,
  UsageError,
  analyzeImports,
  checkIsolation,
  classifyPath,
  collectProductionFiles,
  computeFileCycles,
  discoverScopes,
  main,
  parseArgs,
  readProductionManifest,
  resolveArchguardRoot,
} from './archguard-test-architecture.mjs';

/**
 * @param {import('node:test').TestContext} t
 * @returns {string}
 */
function makeFixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'archguard-test-architecture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  /**
   * @param {string} rel
   * @param {string} content
   */
  const write = (rel, content) => {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  write('package.json', '{"name":"fixture"}\n');
  write(
    'src/a.test.ts',
    "import test from 'node:test';\nimport { b } from './b.test';\ntest('a', () => b());\n",
  );
  write(
    'src/b.test.ts',
    "import test from 'node:test';\nimport { a } from './a.test';\nexport function b(): number { return a() ? 1 : 0; }\ntest('b', () => b());\n",
  );
  write('src/c.test.ts', "import test from 'node:test';\nimport { a } from './a.test';\ntest('c', () => a());\n");
  write('src/self.test.ts', "import test from 'node:test';\nimport { marker } from './self.test';\nexport const marker = 1;\ntest('self', () => marker);\n");
  write('src/a.spec.ts', "import test from 'node:test';\ntest('spec', () => {});\n");
  write('src/prod.ts', 'export const production = 1;\n');
  write('server/d.test.ts', "import test from 'node:test';\ntest('d', () => {});\n");
  write('server/e.spec.ts', "import test from 'node:test';\ntest('e', () => {});\n");
  write('e2e/f.spec.ts', "import { test } from '@playwright/test';\ntest('f', async () => {});\n");
  write('e2e/helpers/g.ts', 'export const helper = 1;\n');
  write('scripts/h.mjs', "import path from 'node:path';\nexport const h = path.sep;\n");
  write('shared/i.ts', 'export const sharedValue = 1;\n');
  write('src/node_modules/ignored.test.ts', "import test from 'node:test';\ntest('ignored', () => {});\n");
  return root;
}

/**
 * Deterministic stand-in for ArchGuard. It reproduces the shapes the runner reads (entities with
 * `sourceLocation.file`, relations with `id`, duplicate manifest) without needing the package.
 *
 * @param {string} root
 * @returns {any}
 */
function fakeArchguard(root) {
  return {
    version: 'fake-0.0.0',
    ParallelParser: class {
      /** @param {string[]} files */
      async parseFiles(files) {
        return {
          entities: files.map((/** @type {string} */ file, index) => ({
            id: `entity-${index}`,
            sourceLocation: {
              file: path.relative(root, file).split(path.sep).join('/'),
            },
          })),
          relations: files.map((/** @type {string} */ file, index) => ({
            id: `relation-${index}`,
          })),
        };
      }
    },
    /** @param {string} _root @param {string[]} files */
    detectDuplicates: async (_root, files) => ({
      manifest: {
        scannedFiles: files.length,
        scannedFunctions: files.length * 2,
        totalGroups: 1,
      },
      groups: [
        {
          hash: 'hash-1',
          tokenCount: 60,
          statementCount: 8,
          lineCount: 10,
          savableLines: 10,
          members: files.map((/** @type {string} */ file) => ({
            file: path.relative(root, file).split(path.sep).join('/'),
            startLine: 1,
            endLine: 10,
            name: 'helper',
            kind: 'function',
          })),
        },
      ],
    }),
  };
}

test('classifyPath separates every scope and production source', () => {
  assert.equal(classifyPath('src/a.test.ts'), 'unit');
  assert.equal(classifyPath('src/a.test.tsx'), 'unit');
  assert.equal(classifyPath('server/a.test.ts'), 'unit');
  assert.equal(classifyPath('e2e/a.spec.ts'), 'e2e');
  assert.equal(classifyPath('e2e/helpers/a.ts'), 'e2e');
  assert.equal(classifyPath('scripts/a.mjs'), 'tooling');
  assert.equal(classifyPath('src/a.spec.ts'), 'test-other');
  assert.equal(classifyPath('src/App.tsx'), 'production');
  assert.equal(classifyPath('shared/a.ts'), 'production');
  assert.equal(classifyPath('server/a.js'), 'production');
  assert.equal(classifyPath('src/types.d.ts'), 'other');
  assert.equal(classifyPath('docs/readme.md'), 'other');
});

test('discoverScopes applies the fixed globs and skips node_modules', (t) => {
  const root = makeFixture(t);
  const scopes = discoverScopes(root);
  assert.deepEqual(scopes.unit.files, [
    'server/d.test.ts',
    'src/a.test.ts',
    'src/b.test.ts',
    'src/c.test.ts',
    'src/self.test.ts',
  ]);
  assert.deepEqual(scopes.e2e.files, ['e2e/f.spec.ts', 'e2e/helpers/g.ts']);
  assert.equal(scopes.tooling, undefined);

  const withTooling = discoverScopes(root, { includeTooling: true });
  assert.deepEqual(withTooling.tooling.files, ['scripts/h.mjs']);
  assert.deepEqual(withTooling.unit.globs, [
    'src/**/*.test.ts',
    'src/**/*.test.tsx',
    'server/**/*.test.ts',
  ]);
});

test('collectProductionFiles excludes every test/spec/e2e name', (t) => {
  const root = makeFixture(t);
  assert.deepEqual(collectProductionFiles(root), ['shared/i.ts', 'src/prod.ts']);
});

test('checkIsolation passes the positive arm and catches both negative arms', (t) => {
  const root = makeFixture(t);
  const scopes = discoverScopes(root);
  const production = collectProductionFiles(root);
  const positive = checkIsolation(scopes, production);
  assert.equal(positive.ok, true);
  assert.deepEqual(positive.checkedScopes, { unit: 5, e2e: 2 });
  assert.equal(positive.checkedProduction, 2);

  const mixedScope = discoverScopes(root);
  mixedScope.unit.files.push('src/prod.ts');
  const scopeViolation = checkIsolation(mixedScope, production);
  assert.equal(scopeViolation.ok, false);
  assert.ok(
    scopeViolation.violations.some(
      (violation) => violation.file === 'src/prod.ts' && violation.scope === 'unit',
    ),
  );

  const contaminatedProduction = checkIsolation(scopes, [...production, 'src/a.test.ts']);
  assert.equal(contaminatedProduction.ok, false);
  assert.ok(
    contaminatedProduction.violations.some(
      (violation) => violation.file === 'src/a.test.ts' && violation.scope === 'production',
    ),
  );
});

test('analyzeImports reads file-level edges, fan-out, test blocks and syntax errors', (t) => {
  const root = makeFixture(t);
  const files = ['src/a.test.ts', 'src/b.test.ts', 'src/c.test.ts', 'src/self.test.ts'];
  const analysis = analyzeImports(root, files);
  assert.equal(analysis.diagnostics.length, 0);
  assert.equal(analysis.files.get('src/a.test.ts')?.internalFanOut, 1);
  assert.equal(analysis.files.get('src/a.test.ts')?.externalImports, 1);
  assert.equal(analysis.files.get('src/a.test.ts')?.testBlocks, 1);
  assert.deepEqual([...(analysis.edges.get('src/a.test.ts') ?? [])], ['src/b.test.ts']);
  assert.deepEqual([...(analysis.edges.get('src/self.test.ts') ?? [])], ['src/self.test.ts']);

  const cycles = computeFileCycles(analysis.edges);
  assert.deepEqual(cycles.cycles, [
    ['src/a.test.ts', 'src/b.test.ts'],
    ['src/self.test.ts'],
  ]);
  assert.equal(cycles.edgeCount, 4);

  const badRoot = mkdtempSync(path.join(os.tmpdir(), 'archguard-test-architecture-bad-'));
  t.after(() => rmSync(badRoot, { recursive: true, force: true }));
  mkdirSync(path.join(badRoot, 'src'), { recursive: true });
  writeFileSync(path.join(badRoot, 'src', 'bad.test.ts'), 'const broken = (\n');
  const bad = analyzeImports(badRoot, ['src/bad.test.ts']);
  assert.equal(bad.diagnostics.length > 0, true);
  assert.equal(bad.diagnostics[0]?.file, 'src/bad.test.ts');
  assert.ok((bad.diagnostics[0]?.line ?? 0) >= 1);
});

test('readProductionManifest reports contamination and tolerates a missing work dir', (t) => {
  const root = makeFixture(t);
  assert.deepEqual(readProductionManifest(path.join(root, '.archguard')), {
    available: false,
    scopes: [],
    totalSourceFiles: 0,
    testOrSpecFiles: 0,
  });

  const archguardDir = path.join(root, '.archguard');
  mkdirSync(path.join(archguardDir, 'query', 'abc'), { recursive: true });
  writeFileSync(
    path.join(archguardDir, 'query', 'manifest.json'),
    JSON.stringify({ scopes: [{ key: 'abc', label: 'src (typescript)' }] }),
  );
  writeFileSync(
    path.join(archguardDir, 'query', 'abc', 'arch.json'),
    JSON.stringify({
      sourceFiles: ['/repo/src/App.tsx', '/repo/src/App.test.ts', '/repo/e2e/spec.ts'],
    }),
  );
  const manifest = readProductionManifest(archguardDir);
  assert.equal(manifest.available, true);
  assert.deepEqual(manifest.scopes, [
    { key: 'abc', label: 'src (typescript)', sourceFiles: 3, testOrSpecFiles: 2 },
  ]);
  assert.equal(manifest.totalSourceFiles, 3);
  assert.equal(manifest.testOrSpecFiles, 2);
});

test('resolveArchguardRoot fails closed when no candidate exists', (t) => {
  const root = makeFixture(t);
  assert.throws(
    () => resolveArchguardRoot(root, path.join(root, 'missing-package'), {}),
    ArchguardUnavailableError,
  );
});

test('parseArgs rejects unknown arguments and resolves defaults', (t) => {
  const root = makeFixture(t);
  assert.throws(() => parseArgs(['--nope']), UsageError);
  const parsed = parseArgs(['--root', root]);
  assert.equal(parsed.out, path.join(root, 'tmp', 'archguard-test-architecture', 'report.json'));
  assert.equal(parsed.archguardDir, path.join(root, '.archguard'));
  assert.equal(parsed.concurrency >= 1, true);
});

test('main writes a deterministic report and summary with an injected ArchGuard', async (t) => {
  const root = makeFixture(t);
  const out1 = path.join(root, 'out', 'report-1.json');
  const out2 = path.join(root, 'out', 'report-2.json');
  /** @type {string[]} */
  const stdout = [];
  /** @type {string[]} */
  const stderr = [];
  const deps = {
    loadArchguard: async () => fakeArchguard(root),
    stdout: (/** @type {string} */ value) => stdout.push(value),
    stderr: (/** @type {string} */ value) => stderr.push(value),
  };

  const code = await main(['--root', root, '--out', out1, '--json'], deps);
  assert.equal(code, 0, stderr.join('\n'));
  const first = readFileSync(out1, 'utf8');
  const report = JSON.parse(first);
  assert.equal(report.status, 'ok');
  assert.equal(report.tool, 'archguard-test-architecture');
  assert.equal(report.archguard.version, 'fake-0.0.0');
  assert.equal(report.scopes.unit.sourceFiles, 5);
  assert.equal(report.scopes.unit.entities, 5);
  assert.equal(report.scopes.unit.relations, 5);
  assert.equal(report.scopes.unit.duplicates.totalGroups, 1);
  assert.equal(report.scopes.unit.imports.cycles.length, 2);
  assert.equal(report.scopes.e2e.sourceFiles, 2);
  assert.equal(report.scopes.e2e.topByLoc.length, 2);
  assert.equal(report.production.sourceFiles, 2);
  assert.equal(report.production.testOrSpecFiles, 0);
  assert.equal(report.guard.ok, true);
  assert.equal(report.guard.checkedScopes.unit, 5);
  assert.equal(report.guard.checkedScopes.e2e, 2);
  assert.equal(JSON.stringify(report).includes(root), false, 'report must not embed absolute roots');
  assert.equal(stdout.length, 1);
  assert.equal(JSON.parse(stdout[0] ?? '{}').scopes.unit.sourceFiles, 5);

  const code2 = await main(['--root', root, '--out', out2, '--json'], { ...deps, stdout: () => {} });
  assert.equal(code2, 0);
  assert.equal(readFileSync(out2, 'utf8'), first, 'two runs must be byte-identical');
});

test('main also measures the optional tooling scope', async (t) => {
  const root = makeFixture(t);
  const out = path.join(root, 'out', 'tooling.json');
  const code = await main(
    ['--root', root, '--out', out, '--include-tooling', '--json'],
    { loadArchguard: async () => fakeArchguard(root), stdout: () => {}, stderr: () => {} },
  );
  assert.equal(code, 0);
  const report = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(report.scopes.tooling.sourceFiles, 1);
  assert.deepEqual(report.scopes.tooling.sourceFileList, ['scripts/h.mjs']);
});

test('main fails closed on a scope file with a syntax error', async (t) => {
  const root = makeFixture(t);
  writeFileSync(path.join(root, 'src', 'bad.test.ts'), 'const broken = (\n');
  const out = path.join(root, 'out', 'syntax-failed.json');
  const code = await main(['--root', root, '--out', out], {
    loadArchguard: async () => fakeArchguard(root),
    stdout: () => {},
    stderr: () => {},
  });
  assert.equal(code, 1);
  const failed = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.code, 'syntax-parse-failed');
  assert.ok(failed.error.details.diagnostics.length >= 1);
});

test('main names the scope file when ArchGuard rejects it', async (t) => {
  const root = makeFixture(t);
  writeFileSync(path.join(root, 'src', 'unparsable.test.ts'), 'export const ok = 1;\n');
  const rejecting = {
    version: 'fake-0.0.0',
    ParallelParser: class {
      /** @type {Array<(payload: { file: string, error: string }) => void>} */
      listeners = [];
      /** @param {Record<string, unknown>} options */
      constructor(options) {
        this.continueOnError = options.continueOnError === true;
      }
      continueOnError = false;
      /** @param {string} _event @param {(payload: { file: string, error: string }) => void} listener */
      on(_event, listener) {
        this.listeners.push(listener);
      }
      /** @param {string[]} files */
      async parseFiles(files) {
        const bad = files.find((file) => file.endsWith('unparsable.test.ts'));
        if (bad !== undefined) {
          for (const listener of this.listeners) listener({ file: bad, error: 'escapedName' });
          if (!this.continueOnError) {
            throw new Error("Cannot read properties of undefined (reading 'escapedName')");
          }
        }
        return { entities: [], relations: [] };
      }
    },
    detectDuplicates: async () => ({ manifest: {}, groups: [] }),
  };
  const out = path.join(root, 'out', 'parse-failed.json');
  const code = await main(['--root', root, '--out', out], {
    loadArchguard: async () => rejecting,
    stdout: () => {},
    stderr: () => {},
  });
  assert.equal(code, 1);
  const failed = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(failed.error.code, 'archguard-parse-failed');
  assert.equal(failed.error.details.failures[0].file, 'src/unparsable.test.ts');
  assert.ok(failed.error.message.includes('src/unparsable.test.ts'));
});

test('main fails closed when a production manifest carries a test file', async (t) => {
  const root = makeFixture(t);
  const archguardDir = path.join(root, '.archguard');
  mkdirSync(path.join(archguardDir, 'query', 'abc'), { recursive: true });
  writeFileSync(
    path.join(archguardDir, 'query', 'manifest.json'),
    JSON.stringify({ scopes: [{ key: 'abc', label: 'src (typescript)' }] }),
  );
  writeFileSync(
    path.join(archguardDir, 'query', 'abc', 'arch.json'),
    JSON.stringify({ sourceFiles: ['/repo/src/App.tsx', '/repo/src/App.test.ts'] }),
  );
  const out = path.join(root, 'out', 'contaminated.json');
  const code = await main(['--root', root, '--out', out], {
    loadArchguard: async () => fakeArchguard(root),
    stdout: () => {},
    stderr: () => {},
  });
  assert.equal(code, 1);
  const failed = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(failed.error.code, 'production-scope-contaminated');
  assert.equal(failed.error.details.scopes[0].testOrSpecFiles, 1);
});

test('main exits 2 when ArchGuard cannot be located', async (t) => {
  const root = makeFixture(t);
  const out = path.join(root, 'out', 'unavailable.json');
  /** @type {string[]} */
  const stderr = [];
  const code = await main(['--root', root, '--out', out], {
    loadArchguard: async () => {
      throw new ArchguardUnavailableError('ArchGuard package not found (test)');
    },
    stdout: () => {},
    stderr: (value) => stderr.push(value),
  });
  assert.equal(code, 2);
  assert.ok(stderr.join('\n').includes('archguard-unavailable'));
  const failed = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(failed.error.code, 'archguard-unavailable');
});
