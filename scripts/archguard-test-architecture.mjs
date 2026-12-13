#!/usr/bin/env node
/**
 * Test-architecture measurement — a SEPARATE ArchGuard scope for the tests.
 *
 * WHY. `archguard analyze` runs over `shared/`, `src/` and `server/` and deliberately drops
 * `.test.ts`/`.spec.ts` from the production graph (the parser's `builtinExcludes`). That is the
 * right call for production architecture, but it leaves the tests themselves unmeasured: fixture
 * copies, duplicated setup helpers and e2e harness growth never show up in any reading. This
 * runner measures them in their own scopes (unit, e2e, optional script tooling) and never mixes a
 * test file into the production graph or a production file into a test scope.
 *
 * WHAT IT DOES. It discovers the scope files from fixed, printed globs, then feeds exactly those
 * files to ArchGuard's own TypeScript parser (`ParallelParser`) and duplicate engine
 * (`detectDuplicates`), so entities/relations/duplicates carry the same definitions the production
 * report uses. File-level import edges (used for cycles and fan-out) are read with the `typescript`
 * compiler that is already a repository dependency; the SCCs are computed here.
 *
 * ISOLATION GUARD. Every discovered file is classified (unit / e2e / tooling / test-other /
 * production / other). A scope file must classify into its own scope, and the production scope
 * (`shared/`, `src/`, `server/` TS/TSX/JS/JSX excluding declarations and test/spec names) must
 * contain zero unit/e2e/tooling files. When an ArchGuard work directory is available
 * (`<archguard-dir>/query/manifest.json`), each production scope's `arch.json` sourceFiles are
 * cross-checked as well, and any `.test.`/`.spec.`/`e2e/` entry fails the run. A mixed scope is a
 * hard failure (exit 1), never a silently skipped section.
 *
 * NO PRODUCTION-GRAPH WRITES. The runner never writes into `.archguard/`; it only reads an
 * existing work directory for the cross-check. Reports go to `--out` (default
 * `<root>/tmp/archguard-test-architecture/report.json`, and `tmp/` is gitignored) and are
 * deterministic: no timestamps, no absolute paths, sorted lists — two runs over the same tree are
 * byte-identical.
 *
 * ARCHGUARD LOOKUP. The package is resolved from `--archguard-root`, then
 * `ARCHGUARD_PACKAGE_DIR`, then `<root>/node_modules/@yalehwang/archguard`. It is deliberately not
 * a dependency of this repository (the plugin ships it); when none of the candidates exists the
 * run fails closed with exit 2 and a message naming the candidates.
 *
 * USAGE
 *   node scripts/archguard-test-architecture.mjs [--root <dir>] [--out <file>]
 *        [--archguard-root <package-dir>] [--archguard-dir <work-dir>]
 *        [--include-tooling] [--concurrency <n>] [--json] [--no-write]
 *
 * EXIT CODES
 *   0 — measurement complete, isolation guard clean
 *   1 — measurement failed: syntax error in a scope file, ArchGuard parse failure, scope mixing,
 *       or a contaminated production manifest (the failure is also written to `--out`)
 *   2 — usage error, or the ArchGuard package could not be located
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

const TOOL = 'archguard-test-architecture';
const SCHEMA_VERSION = 1;

const USAGE = `usage: node scripts/${TOOL}.mjs [--root <dir>] [--out <file>]
       [--archguard-root <package-dir>] [--archguard-dir <work-dir>]
       [--include-tooling] [--concurrency <n>] [--json] [--no-write]`;

/** Directories that never belong to a measured scope. */
const SKIP_DIRS = new Set([
  '.git',
  '.archguard',
  '.worktrees',
  'build',
  'coverage',
  'dist',
  'dist-server',
  'node_modules',
  'tmp',
]);

const PRODUCTION_ROOTS = ['shared', 'src', 'server'];
const PRODUCTION_DIR_RE = /^(?:shared|src|server)\//;
const PRODUCTION_EXT_RE = /\.(?:[cm]?[jt]sx?)$/;
const DECLARATION_RE = /\.d\.[cm]?ts$/;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const UNIT_RE = /^(?:src|server)\/.*\.test\.(?:ts|tsx)$/;
const E2E_RE = /^e2e\/.*\.ts$/;
const TOOLING_RE = /^scripts\/.*\.mjs$/;
const E2E_DIR_RE = /(?:^|\/)e2e\//;

/** Duplicate thresholds mirror the production duplicate readings already recorded in this repo. */
const DUPLICATE_OPTIONS = { minStatements: 6, minTokens: 50 };

/**
 * @typedef {'unit' | 'e2e' | 'tooling'} ScopeName
 *
 * @typedef {{
 *   label: string,
 *   globs: readonly string[],
 *   roots: readonly string[],
 *   include: (relPath: string) => boolean,
 * }} ScopeDefinition
 *
 * @typedef {{ label: string, globs: readonly string[], files: string[] }} DiscoveredScope
 *
 * @typedef {{
 *   file: string,
 *   scope: string,
 *   classifier: string,
 *   reason: string,
 * }} IsolationViolation
 *
 * @typedef {{
 *   ok: boolean,
 *   checkedScopes: Record<string, number>,
 *   checkedProduction: number,
 *   violations: IsolationViolation[],
 * }} IsolationResult
 *
 * @typedef {{
 *   lines: number,
 *   imports: number,
 *   internalFanOut: number,
 *   externalImports: number,
 *   testBlocks: number,
 * }} FileGraph
 *
 * @typedef {{
 *   files: Map<string, FileGraph>,
 *   edges: Map<string, Set<string>>,
 *   diagnostics: Array<{ file: string, line: number, message: string }>,
 * }} ImportAnalysis
 *
 * @typedef {{
 *   version: string,
 *   ParallelParser: new (options: Record<string, unknown>) => {
 *     parseFiles: (files: string[]) => Promise<any>,
 *     on?: (event: string, listener: (payload: any) => void) => void,
 *   },
 *   detectDuplicates: (root: string, sources: string[], options: Record<string, unknown>) => Promise<any>,
 * }} ArchguardApi
 */

/** @type {Record<ScopeName, ScopeDefinition>} */
export const SCOPE_DEFINITIONS = {
  unit: {
    label: 'unit tests',
    globs: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'server/**/*.test.ts'],
    roots: ['src', 'server'],
    include: (relPath) => UNIT_RE.test(relPath),
  },
  e2e: {
    label: 'e2e specs',
    globs: ['e2e/**/*.ts'],
    roots: ['e2e'],
    include: (relPath) => E2E_RE.test(relPath),
  },
  tooling: {
    label: 'script tooling (optional)',
    globs: ['scripts/**/*.mjs'],
    roots: ['scripts'],
    include: (relPath) => TOOLING_RE.test(relPath),
  },
};

export class UsageError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

export class ArchguardUnavailableError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ArchguardUnavailableError';
  }
}

export class MeasurementError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {unknown} [details]
   */
  constructor(code, message, details) {
    super(message);
    this.name = 'MeasurementError';
    this.code = code;
    this.details = details;
  }
}

/** @param {string} a @param {string} b */
function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** @param {string} value */
function normalizeSlashes(value) {
  return value.split(path.sep).join('/');
}

/** @param {string} root @param {string} absPath */
function toRel(root, absPath) {
  return normalizeSlashes(path.relative(root, absPath));
}

/**
 * Discover scope files by walking fixed roots. Symlinked directories are not followed (the same
 * rule ArchGuard's globby call uses) and the returned paths are repo-relative POSIX, sorted.
 *
 * @param {string} root absolute repository root
 * @param {readonly string[]} roots scope roots, repo-relative
 * @param {(relPath: string) => boolean} include
 * @returns {string[]}
 */
export function walkFiles(root, roots, include) {
  /** @type {Set<string>} */
  const found = new Set();
  /** @param {string} absDir */
  const walk = (absDir) => {
    /** @type {import('node:fs').Dirent[]} */
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const abs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = toRel(root, abs);
      if (include(rel)) found.add(rel);
    }
  };
  for (const dir of roots) {
    const abs = path.join(root, dir);
    if (!existsSync(abs)) continue;
    walk(abs);
  }
  return [...found].sort(compareStrings);
}

/**
 * Classify one repo-relative path. Test names win over production directories so a `.test.ts`
 * colocated under `src/` can never be counted as production source.
 *
 * @param {string} relPath
 * @returns {'unit' | 'e2e' | 'tooling' | 'test-other' | 'production' | 'other'}
 */
export function classifyPath(relPath) {
  const rel = normalizeSlashes(relPath);
  if (E2E_RE.test(rel)) return 'e2e';
  if (UNIT_RE.test(rel)) return 'unit';
  if (TOOLING_RE.test(rel)) return 'tooling';
  if (TEST_FILE_RE.test(rel)) return 'test-other';
  if (PRODUCTION_DIR_RE.test(rel) && PRODUCTION_EXT_RE.test(rel) && !DECLARATION_RE.test(rel)) {
    return 'production';
  }
  return 'other';
}

/**
 * Resolve the configured scopes against the filesystem. Tooling is opt-in because the task's
 * primary readings are the 1050 unit files and 108 e2e specs; the script tree is a separate,
 * optional measurement.
 *
 * @param {string} root
 * @param {{ includeTooling?: boolean }} [options]
 * @returns {Record<string, DiscoveredScope>}
 */
export function discoverScopes(root, options = {}) {
  const names = /** @type {ScopeName[]} */ (['unit', 'e2e']);
  if (options.includeTooling) names.push('tooling');
  /** @type {Record<string, DiscoveredScope>} */
  const scopes = {};
  for (const name of names) {
    const definition = SCOPE_DEFINITIONS[name];
    scopes[name] = {
      label: definition.label,
      globs: [...definition.globs],
      files: walkFiles(root, definition.roots, definition.include),
    };
  }
  return scopes;
}

/**
 * The production scope as this task defines it: TS/TSX/JS/JSX under `shared/`, `src/`, `server/`,
 * excluding declarations and every test/spec/e2e name.
 *
 * @param {string} root
 * @returns {string[]}
 */
export function collectProductionFiles(root) {
  return walkFiles(root, PRODUCTION_ROOTS, (relPath) => classifyPath(relPath) === 'production');
}

/**
 * Positive/negative isolation check. It does not throw so a caller can report the violations; the
 * CLI turns a non-ok result into a failing measurement.
 *
 * @param {Record<string, DiscoveredScope>} scopes
 * @param {string[]} productionFiles
 * @returns {IsolationResult}
 */
export function checkIsolation(scopes, productionFiles) {
  /** @type {IsolationViolation[]} */
  const violations = [];
  /** @type {Record<string, number>} */
  const checkedScopes = {};
  /** @type {Map<string, string>} */
  const owner = new Map();

  for (const [scopeName, scope] of Object.entries(scopes)) {
    checkedScopes[scopeName] = scope.files.length;
    for (const file of scope.files) {
      const classifier = classifyPath(file);
      if (classifier !== scopeName) {
        violations.push({
          file,
          scope: scopeName,
          classifier,
          reason: `scope file is classified ${classifier}, not ${scopeName}`,
        });
      }
      const previous = owner.get(file);
      if (previous !== undefined && previous !== scopeName) {
        violations.push({
          file,
          scope: scopeName,
          classifier,
          reason: `file appears in both ${previous} and ${scopeName}`,
        });
      }
      owner.set(file, scopeName);
    }
  }

  for (const file of productionFiles) {
    const classifier = classifyPath(file);
    if (classifier !== 'production') {
      violations.push({
        file,
        scope: 'production',
        classifier,
        reason: `production file is classified ${classifier}`,
      });
    }
    const testScope = owner.get(file);
    if (testScope !== undefined) {
      violations.push({
        file,
        scope: 'production',
        classifier,
        reason: `production scope also contains a ${testScope} file`,
      });
    }
  }

  return {
    ok: violations.length === 0,
    checkedScopes,
    checkedProduction: productionFiles.length,
    violations,
  };
}

/** @param {string} relPath */
function scriptKindFor(relPath) {
  if (relPath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (relPath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.(?:ts|mts|cts)$/.test(relPath)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

/**
 * @param {ts.SourceFile} sourceFile
 * @returns {string[]}
 */
function collectModuleSpecifiers(sourceFile) {
  /** @type {string[]} */
  const specifiers = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const dynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const requireCall = ts.isIdentifier(callee) && callee.text === 'require';
      const first = node.arguments[0];
      if ((dynamicImport || requireCall) && first !== undefined && ts.isStringLiteral(first)) {
        specifiers.push(first.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return specifiers;
}

/**
 * @param {ts.Expression} expression
 * @returns {string}
 */
function calleeBaseName(expression) {
  let current = expression;
  while (ts.isPropertyAccessExpression(current)) current = current.expression;
  return ts.isIdentifier(current) ? current.text : '';
}

/**
 * Count test-definition calls (`test(...)`, `it(...)`, `describe(...)`, including member forms
 * such as `test.describe(...)`). This is a test-structure reading beside ArchGuard's entity count;
 * ArchGuard only emits exported declarations as entities, so colocated test helpers otherwise do
 * not appear.
 *
 * @param {ts.SourceFile} sourceFile
 * @returns {number}
 */
function countTestBlocks(sourceFile) {
  let count = 0;
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const base = calleeBaseName(node.expression);
      if (base === 'test' || base === 'it' || base === 'describe') count++;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return count;
}

/** @type {readonly string[]} */
const RESOLVE_SUFFIXES = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.mjs',
];

/**
 * @param {string} fromRel
 * @param {string} specifier
 * @param {Set<string>} fileSet
 * @returns {string | null}
 */
function resolveSpecifier(fromRel, specifier, fileSet) {
  if (!specifier.startsWith('.')) return null;
  let base;
  try {
    base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), specifier));
  } catch {
    return null;
  }
  if (base === '..' || base.startsWith('../') || path.posix.isAbsolute(base)) return null;
  for (const suffix of RESOLVE_SUFFIXES) {
    const candidate = `${base}${suffix}`;
    if (fileSet.has(candidate)) return candidate;
  }
  // ESM-style specifiers name the emitted extension (`./helper.js`) while the source on disk is
  // `helper.ts`; TypeScript's own resolution maps the former to the latter, so do the same here.
  const rewritten = base
    .replace(/\.js$/, '.ts')
    .replace(/\.jsx$/, '.tsx')
    .replace(/\.mjs$/, '.mts')
    .replace(/\.cjs$/, '.cts');
  if (rewritten !== base && fileSet.has(rewritten)) return rewritten;
  return null;
}

/**
 * Parse the scope files with the `typescript` compiler: syntax diagnostics, file-level import
 * edges (in-scope targets only), per-file line counts and test-definition counts.
 *
 * @param {string} root
 * @param {string[]} files repo-relative, sorted
 * @returns {ImportAnalysis}
 */
export function analyzeImports(root, files) {
  const fileSet = new Set(files);
  /** @type {Map<string, FileGraph>} */
  const graph = new Map();
  /** @type {Map<string, Set<string>>} */
  const edges = new Map();
  /** @type {Array<{ file: string, line: number, message: string }>} */
  const diagnostics = [];

  for (const file of files) {
    let text = '';
    try {
      text = readFileSync(path.join(root, file), 'utf8');
    } catch (error) {
      throw new MeasurementError('file-unreadable', `cannot read ${file}`, {
        file,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKindFor(file));
    const parseDiagnostics =
      /** @type {ReadonlyArray<{ start?: number, messageText: string | { messageText: string } }>} */ (
        /** @type {any} */ (sourceFile).parseDiagnostics ?? []
      );
    for (const diagnostic of parseDiagnostics) {
      const position = typeof diagnostic.start === 'number' ? sourceFile.getLineAndCharacterOfPosition(diagnostic.start) : undefined;
      const message =
        typeof diagnostic.messageText === 'string'
          ? diagnostic.messageText
          : diagnostic.messageText.messageText;
      diagnostics.push({
        file,
        line: position ? position.line + 1 : 0,
        message,
      });
    }

    const specifiers = [...new Set(collectModuleSpecifiers(sourceFile))];
    /** @type {Set<string>} */
    const internal = new Set();
    let externalImports = 0;
    for (const specifier of specifiers) {
      const resolved = resolveSpecifier(file, specifier, fileSet);
      if (resolved === null) externalImports++;
      else internal.add(resolved);
    }
    const lineCount = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    graph.set(file, {
      lines: lineCount,
      imports: specifiers.length,
      internalFanOut: internal.size,
      externalImports,
      testBlocks: countTestBlocks(sourceFile),
    });
    edges.set(file, internal);
  }

  return { files: graph, edges, diagnostics };
}

/**
 * Tarjan SCCs over the file-level import graph. A cycle is an SCC of size > 1 plus any self-loop.
 *
 * @param {Map<string, ReadonlySet<string>>} edges
 * @returns {{ cycles: string[][], edgeCount: number, cycleFileCount: number }}
 */
export function computeFileCycles(edges) {
  const nodes = [...edges.keys()].sort(compareStrings);
  /** @type {Map<string, number>} */
  const index = new Map();
  /** @type {Map<string, number>} */
  const lowLink = new Map();
  const stack = /** @type {string[]} */ ([]);
  const onStack = new Set();
  /** @type {string[][]} */
  const cycles = [];
  let counter = 0;
  let edgeCount = 0;

  /** @param {string} node */
  const connect = (node) => {
    index.set(node, counter);
    lowLink.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    const successors = [...(edges.get(node) ?? [])].sort(compareStrings);
    for (const next of successors) {
      edgeCount += 1;
      if (!index.has(next)) {
        connect(next);
        lowLink.set(node, Math.min(lowLink.get(node) ?? 0, lowLink.get(next) ?? 0));
      } else if (onStack.has(next)) {
        lowLink.set(node, Math.min(lowLink.get(node) ?? 0, index.get(next) ?? 0));
      }
    }
    if (lowLink.get(node) === index.get(node)) {
      /** @type {string[]} */
      const component = [];
      /** @type {string | undefined} */
      let current;
      do {
        current = stack.pop();
        if (current !== undefined) {
          onStack.delete(current);
          component.push(current);
        }
      } while (current !== undefined && current !== node);
      const selfLoop = component.length === 1 && (edges.get(component[0])?.has(component[0]) ?? false);
      if (component.length > 1 || selfLoop) cycles.push(component.sort(compareStrings));
    }
  };

  for (const node of nodes) {
    if (!index.has(node)) connect(node);
  }

  cycles.sort((a, b) => compareStrings(a[0] ?? '', b[0] ?? ''));
  const cycleFileCount = cycles.reduce((sum, cycle) => sum + cycle.length, 0);
  return { cycles, edgeCount, cycleFileCount };
}

/**
 * @param {Iterable<string>} values
 * @returns {string}
 */
function digestLines(values) {
  const hash = createHash('sha256');
  for (const value of [...values].sort(compareStrings)) hash.update(value).update('\n');
  return hash.digest('hex');
}

/**
 * @param {Map<string, FileGraph>} graph
 * @param {Map<string, number>} entityCounts
 * @param {number} limit
 * @returns {Array<{ file: string, lines: number, fanOut: number, externalImports: number, testBlocks: number, entities: number }>}
 */
function topByLoc(graph, entityCounts, limit) {
  return [...graph.entries()]
    .map(([file, reading]) => ({
      file,
      lines: reading.lines,
      fanOut: reading.internalFanOut,
      externalImports: reading.externalImports,
      testBlocks: reading.testBlocks,
      entities: entityCounts.get(file) ?? 0,
    }))
    .sort((a, b) => b.lines - a.lines || compareStrings(a.file, b.file))
    .slice(0, limit);
}

/**
 * @param {Map<string, FileGraph>} graph
 * @param {Map<string, number>} entityCounts
 * @param {number} limit
 * @returns {Array<{ file: string, lines: number, fanOut: number, externalImports: number, testBlocks: number, entities: number }>}
 */
function topByFanOut(graph, entityCounts, limit) {
  return [...graph.entries()]
    .map(([file, reading]) => ({
      file,
      lines: reading.lines,
      fanOut: reading.internalFanOut,
      externalImports: reading.externalImports,
      testBlocks: reading.testBlocks,
      entities: entityCounts.get(file) ?? 0,
    }))
    .sort(
      (a, b) =>
        b.fanOut - a.fanOut ||
        b.externalImports - a.externalImports ||
        b.lines - a.lines ||
        compareStrings(a.file, b.file),
    )
    .slice(0, limit);
}

/**
 * @param {string} archguardDir
 * @returns {{
 *   available: boolean,
 *   scopes: Array<{ key: string, label: string, sourceFiles: number, testOrSpecFiles: number }>,
 *   totalSourceFiles: number,
 *   testOrSpecFiles: number,
 * }}
 */
export function readProductionManifest(archguardDir) {
  const manifestPath = path.join(archguardDir, 'query', 'manifest.json');
  if (!existsSync(manifestPath)) {
    return { available: false, scopes: [], totalSourceFiles: 0, testOrSpecFiles: 0 };
  }
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new MeasurementError('production-manifest-unreadable', `cannot parse ${manifestPath}`, {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  const rawScopes = Array.isArray(manifest.scopes) ? manifest.scopes : [];
  /** @type {Array<{ key: string, label: string, sourceFiles: number, testOrSpecFiles: number }>} */
  const scopes = [];
  let totalSourceFiles = 0;
  let testOrSpecFiles = 0;
  for (const raw of rawScopes) {
    const key = String(raw?.key ?? '');
    const label = String(raw?.label ?? '');
    const archPath = path.join(archguardDir, 'query', key, 'arch.json');
    /** @type {string[]} */
    let sourceFiles = [];
    if (key !== '' && existsSync(archPath)) {
      try {
        /** @type {any} */
        const archJson = JSON.parse(readFileSync(archPath, 'utf8'));
        sourceFiles = Array.isArray(archJson.sourceFiles)
          ? archJson.sourceFiles.map((/** @type {unknown} */ entry) => normalizeSlashes(String(entry)))
          : [];
      } catch (error) {
        throw new MeasurementError('production-manifest-unreadable', `cannot parse ${archPath}`, {
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const testish = sourceFiles.filter(
      (file) => TEST_FILE_RE.test(file) || E2E_DIR_RE.test(file),
    ).length;
    scopes.push({ key, label, sourceFiles: sourceFiles.length, testOrSpecFiles: testish });
    totalSourceFiles += sourceFiles.length;
    testOrSpecFiles += testish;
  }
  return { available: true, scopes, totalSourceFiles, testOrSpecFiles };
}

/**
 * Resolve the ArchGuard package directory. Exported with an injectable env for the tests.
 *
 * @param {string} root
 * @param {string | undefined} explicit
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function resolveArchguardRoot(root, explicit, env = process.env) {
  /** @type {string[]} */
  const candidates = [];
  if (explicit !== undefined) candidates.push(path.resolve(explicit));
  const fromEnv = env.ARCHGUARD_PACKAGE_DIR;
  if (fromEnv !== undefined && fromEnv !== '') candidates.push(path.resolve(fromEnv));
  candidates.push(path.join(root, 'node_modules', '@yalehwang', 'archguard'));
  for (const candidate of candidates) {
    if (
      existsSync(path.join(candidate, 'package.json')) &&
      existsSync(path.join(candidate, 'dist', 'parser', 'parallel-parser.js'))
    ) {
      return candidate;
    }
  }
  throw new ArchguardUnavailableError(
    `ArchGuard package not found. Looked in: ${candidates.join(', ')}. ` +
      'Pass --archguard-root <package-dir> or set ARCHGUARD_PACKAGE_DIR.',
  );
}

/**
 * @param {string} root
 * @param {string | undefined} explicit
 * @returns {Promise<ArchguardApi>}
 */
async function loadArchguard(root, explicit) {
  const packageDir = resolveArchguardRoot(root, explicit);
  /** @type {any} */
  let packageJson;
  try {
    packageJson = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  } catch (error) {
    throw new ArchguardUnavailableError(
      `ArchGuard package at ${packageDir} has an unreadable package.json: ` +
        (error instanceof Error ? error.message : String(error)),
    );
  }
  const parserModule = await import(
    pathToFileURL(path.join(packageDir, 'dist', 'parser', 'parallel-parser.js')).href
  );
  const duplicateModule = await import(
    pathToFileURL(path.join(packageDir, 'dist', 'analysis', 'duplicates', 'group.js')).href
  );
  if (typeof parserModule.ParallelParser !== 'function' || typeof duplicateModule.detectDuplicates !== 'function') {
    throw new ArchguardUnavailableError(
      `ArchGuard package at ${packageDir} does not expose ParallelParser/detectDuplicates.`,
    );
  }
  return {
    version: String(packageJson.version ?? 'unknown'),
    ParallelParser: parserModule.ParallelParser,
    detectDuplicates: duplicateModule.detectDuplicates,
  };
}

/**
 * Re-parse one file at a time with `continueOnError` so a parse failure can name the offending
 * file(s) instead of only the merged parser's first thrown message. Failure-only path.
 *
 * @param {ArchguardApi} api
 * @param {string} root
 * @param {string[]} files
 * @param {number} concurrency
 * @returns {Promise<Array<{ file: string, message: string }>>}
 */
async function diagnoseParseFailure(api, root, files, concurrency) {
  const parser = new api.ParallelParser({
    workspaceRoot: root,
    concurrency,
    continueOnError: true,
    workerThreshold: Number.MAX_SAFE_INTEGER,
  });
  /** @type {Array<{ file: string, message: string }>} */
  const failures = [];
  if (typeof parser.on === 'function') {
    parser.on('file:error', (/** @type {{ file: string, error: string }} */ event) => {
      failures.push({
        file: normalizeSlashes(path.relative(root, event.file)),
        message: event.error,
      });
    });
  }
  try {
    await parser.parseFiles(files.map((file) => path.join(root, file)));
  } catch (error) {
    failures.push({
      file: '<unknown>',
      message: error instanceof Error ? error.message : String(error),
    });
  }
  failures.sort((a, b) => compareStrings(a.file, b.file));
  return failures;
}

/**
 * @param {ArchguardApi} api
 * @param {string} root
 * @param {string[]} files
 * @param {number} concurrency
 * @returns {Promise<{
 *   entities: number,
 *   relations: number,
 *   entityDigest: string,
 *   relationDigest: string,
 *   entityCounts: Map<string, number>,
 *   duplicates: {
 *     minStatements: number,
 *     minTokens: number,
 *     scannedFiles: number,
 *     scannedFunctions: number,
 *     totalGroups: number,
 *     groups: any[],
 *   },
 * }>}
 */
async function measureWithArchguard(api, root, files, concurrency) {
  const absoluteFiles = files.map((file) => path.join(root, file));
  const parser = new api.ParallelParser({
    workspaceRoot: root,
    concurrency,
    continueOnError: false,
    workerThreshold: Number.MAX_SAFE_INTEGER,
  });
  /** @type {any} */
  let archJson;
  try {
    archJson = await parser.parseFiles(absoluteFiles);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failures = await diagnoseParseFailure(api, root, files, concurrency);
    throw new MeasurementError(
      'archguard-parse-failed',
      failures.length > 0
        ? `ArchGuard could not parse ${failures.length} scope file(s); first: ${failures[0]?.file} (${message})`
        : `ArchGuard could not parse a scope file: ${message}`,
      { message, failures },
    );
  }
  const entities = Array.isArray(archJson?.entities) ? archJson.entities : [];
  const relations = Array.isArray(archJson?.relations) ? archJson.relations : [];

  /** @type {Map<string, number>} */
  const entityCounts = new Map();
  for (const entity of entities) {
    const file = normalizeSlashes(String(entity?.sourceLocation?.file ?? ''));
    if (file === '') continue;
    entityCounts.set(file, (entityCounts.get(file) ?? 0) + 1);
  }

  /** @type {any} */
  let duplicateAnalysis;
  try {
    duplicateAnalysis = await api.detectDuplicates(root, absoluteFiles, {
      ...DUPLICATE_OPTIONS,
      includeTests: true,
      trackedOnly: false,
    });
  } catch (error) {
    throw new MeasurementError('duplicate-scan-failed', 'ArchGuard duplicate scan failed', {
      message: error instanceof Error ? error.message : String(error),
    });
  }

  return {
    entities: entities.length,
    relations: relations.length,
    entityDigest: digestLines(entities.map((/** @type {any} */ entity) => String(entity?.id ?? ''))),
    relationDigest: digestLines(relations.map((/** @type {any} */ relation) => String(relation?.id ?? ''))),
    entityCounts,
    duplicates: {
      minStatements: DUPLICATE_OPTIONS.minStatements,
      minTokens: DUPLICATE_OPTIONS.minTokens,
      scannedFiles: Number(duplicateAnalysis?.manifest?.scannedFiles ?? 0),
      scannedFunctions: Number(duplicateAnalysis?.manifest?.scannedFunctions ?? 0),
      totalGroups: Number(duplicateAnalysis?.manifest?.totalGroups ?? 0),
      groups: Array.isArray(duplicateAnalysis?.groups) ? duplicateAnalysis.groups : [],
    },
  };
}

/**
 * @param {string[]} argv
 * @returns {{
 *   help: boolean,
 *   root: string,
 *   out: string,
 *   noWrite: boolean,
 *   json: boolean,
 *   includeTooling: boolean,
 *   concurrency: number,
 *   archguardRoot: string | undefined,
 *   archguardDir: string,
 * }}
 */
export function parseArgs(argv) {
  const cwd = process.cwd();
  /** @type {{ help: boolean, root: string, out: string | undefined, noWrite: boolean, json: boolean, includeTooling: boolean, concurrency: number, archguardRoot: string | undefined, archguardDir: string | undefined }} */
  const options = {
    help: false,
    root: cwd,
    out: undefined,
    noWrite: false,
    json: false,
    includeTooling: false,
    concurrency: Math.max(1, Math.min(8, os.availableParallelism?.() ?? os.cpus().length)),
    archguardRoot: undefined,
    archguardDir: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new UsageError(`${arg} requires a value`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--help':
      case '-h':
        options.help = true;
        break;
      case '--root':
        options.root = path.resolve(next());
        break;
      case '--out':
        options.out = path.resolve(next());
        break;
      case '--no-write':
        options.noWrite = true;
        break;
      case '--json':
        options.json = true;
        break;
      case '--include-tooling':
        options.includeTooling = true;
        break;
      case '--concurrency': {
        const value = Number(next());
        if (!Number.isInteger(value) || value < 1) throw new UsageError('--concurrency must be a positive integer');
        options.concurrency = value;
        break;
      }
      case '--archguard-root':
        options.archguardRoot = path.resolve(next());
        break;
      case '--archguard-dir':
        options.archguardDir = path.resolve(next());
        break;
      default:
        throw new UsageError(`unknown argument: ${arg}`);
    }
  }
  return {
    ...options,
    out: options.out ?? path.join(options.root, 'tmp', 'archguard-test-architecture', 'report.json'),
    archguardDir: options.archguardDir ?? path.join(options.root, '.archguard'),
  };
}

/**
 * @param {string} outPath
 * @param {unknown} report
 */
function writeReport(outPath, report) {
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
}

/**
 * Build the deterministic report. No timestamps, no absolute paths.
 *
 * @param {{
 *   archguardVersion: string,
 *   scopes: Record<string, DiscoveredScope>,
 *   scopeReadings: Record<string, any>,
 *   productionFiles: string[],
 *   productionManifest: ReturnType<typeof readProductionManifest>,
 *   isolation: IsolationResult,
 * }} input
 * @returns {any}
 */
export function buildReport(input) {
  /** @type {Record<string, any>} */
  const scopes = {};
  for (const [name, scope] of Object.entries(input.scopes)) {
    const reading = input.scopeReadings[name];
    scopes[name] = {
      label: scope.label,
      globs: [...scope.globs],
      sourceFiles: scope.files.length,
      entities: reading.entities,
      relations: reading.relations,
      entityDigest: reading.entityDigest,
      relationDigest: reading.relationDigest,
      duplicates: reading.duplicates,
      imports: {
        inScopeEdges: reading.cycles.edgeCount,
        cycles: reading.cycles.cycles,
        cycleFileCount: reading.cycles.cycleFileCount,
      },
      topByLoc: reading.topByLoc,
      topByFanOut: reading.topByFanOut,
      sourceFileList: [...scope.files],
    };
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    tool: TOOL,
    status: 'ok',
    archguard: { version: input.archguardVersion },
    scopes,
    production: {
      roots: [...PRODUCTION_ROOTS],
      sourceFiles: input.productionFiles.length,
      testOrSpecFiles: input.productionFiles.filter(
        (file) => TEST_FILE_RE.test(file) || E2E_DIR_RE.test(file),
      ).length,
      archguardManifest: input.productionManifest,
    },
    guard: {
      ok: input.isolation.ok,
      checkedScopes: input.isolation.checkedScopes,
      checkedProduction: input.isolation.checkedProduction,
      violations: input.isolation.violations,
    },
    definitions: {
      entities: 'ArchGuard TypeScript parser entities (exported/re-exported declarations); see archguard-version above',
      relations: 'ArchGuard TypeScript parser relations for the scope files',
      fanOut: 'distinct in-scope files imported by this file (file-level import edges)',
      externalImports: 'import specifiers that do not resolve to an in-scope file (production source, packages, node builtins)',
      testBlocks: 'test/it/describe definition calls, including member forms',
      duplicates: `${DUPLICATE_OPTIONS.minStatements} statements / ${DUPLICATE_OPTIONS.minTokens} tokens, includeTests=true`,
      cycles: 'strongly connected components (size>1 or self-loop) of the in-scope import graph',
    },
  };
}

/**
 * @param {any} report
 * @returns {any}
 */
function summarize(report) {
  /** @type {Record<string, any>} */
  const scopes = {};
  for (const [name, scope] of Object.entries(report.scopes)) {
    scopes[name] = {
      sourceFiles: scope.sourceFiles,
      entities: scope.entities,
      relations: scope.relations,
      duplicateGroups: scope.duplicates.totalGroups,
      cycles: scope.imports.cycles.length,
    };
  }
  return {
    tool: report.tool,
    status: report.status,
    archguard: report.archguard,
    scopes,
    production: {
      sourceFiles: report.production.sourceFiles,
      testOrSpecFiles: report.production.testOrSpecFiles,
    },
    guard: report.guard.ok,
  };
}

/**
 * @param {ReturnType<typeof parseArgs>} options
 * @param {(value: string) => void} stdout
 * @param {{ loadArchguard?: (root: string, explicit: string | undefined) => Promise<ArchguardApi> }} deps
 * @returns {Promise<number>}
 */
async function run(options, stdout, deps) {
  if (!existsSync(path.join(options.root, 'package.json'))) {
    throw new UsageError(`--root ${options.root} does not contain package.json`);
  }
  const scopes = discoverScopes(options.root, { includeTooling: options.includeTooling });
  const productionFiles = collectProductionFiles(options.root);
  const isolation = checkIsolation(scopes, productionFiles);
  if (!isolation.ok) {
    throw new MeasurementError('scope-isolation-violated', 'test and production scopes are mixed', {
      violations: isolation.violations,
    });
  }
  const productionManifest = readProductionManifest(options.archguardDir);
  if (productionManifest.available && productionManifest.testOrSpecFiles > 0) {
    throw new MeasurementError(
      'production-scope-contaminated',
      `production ArchGuard scopes contain ${productionManifest.testOrSpecFiles} test/spec/e2e file(s)`,
      { scopes: productionManifest.scopes },
    );
  }

  const load = deps.loadArchguard ?? loadArchguard;
  const api = await load(options.root, options.archguardRoot);
  const archguardVersion = String(api.version ?? 'unknown');

  /** @type {Record<string, any>} */
  const scopeReadings = {};
  for (const [name, scope] of Object.entries(scopes)) {
    const analysis = analyzeImports(options.root, scope.files);
    if (analysis.diagnostics.length > 0) {
      throw new MeasurementError(
        'syntax-parse-failed',
        `${analysis.diagnostics.length} scope file(s) have TypeScript syntax errors`,
        { diagnostics: analysis.diagnostics.slice(0, 20) },
      );
    }
    const measured = await measureWithArchguard(api, options.root, scope.files, options.concurrency);
    const cycles = computeFileCycles(analysis.edges);
    const limit = name === 'e2e' ? 15 : 20;
    scopeReadings[name] = {
      ...measured,
      cycles,
      topByLoc: topByLoc(analysis.files, measured.entityCounts, limit),
      topByFanOut: topByFanOut(analysis.files, measured.entityCounts, limit),
    };
  }

  const report = buildReport({
    archguardVersion,
    scopes,
    scopeReadings,
    productionFiles,
    productionManifest,
    isolation,
  });
  if (!options.noWrite) writeReport(options.out, report);

  if (options.json) {
    stdout(JSON.stringify(summarize(report), null, 2));
  } else {
    stdout(`${TOOL}: OK`);
    stdout(`archguard: ${archguardVersion}`);
    for (const [name, reading] of Object.entries(scopeReadings)) {
      stdout(
        `${name}: sourceFiles=${scopes[name].files.length} entities=${reading.entities} ` +
          `relations=${reading.relations} duplicateGroups=${reading.duplicates.totalGroups} ` +
          `cycles=${reading.cycles.cycles.length}`,
      );
    }
    stdout(`production: sourceFiles=${productionFiles.length} testOrSpecFiles=0`);
    stdout(
      productionManifest.available
        ? `production archguard manifest: scopes=${productionManifest.scopes.length} ` +
            `sourceFiles=${productionManifest.totalSourceFiles} testOrSpecFiles=${productionManifest.testOrSpecFiles}`
        : 'production archguard manifest: unavailable (filesystem scan only)',
    );
    stdout('guard: OK');
    if (!options.noWrite) stdout(`report: ${options.out}`);
  }
  return 0;
}

/**
 * @param {string[]} argv
 * @param {{
 *   stdout?: (value: string) => void,
 *   stderr?: (value: string) => void,
 *   loadArchguard?: (root: string, explicit: string | undefined) => Promise<ArchguardApi>,
 * }} [deps]
 * @returns {Promise<number>}
 */
export async function main(argv, deps = {}) {
  const stdout = deps.stdout ?? ((value) => process.stdout.write(`${value}\n`));
  const stderr = deps.stderr ?? ((value) => process.stderr.write(`${value}\n`));
  /** @type {ReturnType<typeof parseArgs> | undefined} */
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr(`${TOOL}: usage error: ${message}`);
    stderr(USAGE);
    return 2;
  }
  if (options.help) {
    stdout(USAGE);
    return 0;
  }
  try {
    return await run(options, stdout, deps);
  } catch (error) {
    const code =
      error instanceof MeasurementError
        ? 1
        : error instanceof UsageError || error instanceof ArchguardUnavailableError
          ? 2
          : 1;
    const errorCode =
      error instanceof MeasurementError
        ? error.code
        : error instanceof ArchguardUnavailableError
          ? 'archguard-unavailable'
          : error instanceof UsageError
            ? 'usage-error'
            : 'internal-error';
    const message = error instanceof Error ? error.message : String(error);
    const details =
      error instanceof MeasurementError
        ? error.details
        : error instanceof ArchguardUnavailableError
          ? undefined
          : error instanceof Error
            ? { stack: error.stack ?? null }
            : undefined;
    if (!options.noWrite) {
      try {
        writeReport(options.out, {
          schemaVersion: SCHEMA_VERSION,
          tool: TOOL,
          status: 'failed',
          error: {
            code: errorCode,
            message,
            ...(details === undefined ? {} : { details }),
          },
        });
      } catch {
        // A failure report is best-effort: the exit code and stderr still carry the verdict.
      }
    }
    stderr(`${TOOL}: FAILED [${errorCode}] ${message}`);
    return code;
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(`${TOOL}: FAILED [internal-error] ${error instanceof Error ? error.stack : String(error)}\n`);
      process.exitCode = 1;
    });
}
