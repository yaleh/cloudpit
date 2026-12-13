#!/usr/bin/env node
/**
 * An independent ArchGuard scope for the Electron runtime.
 *
 * WHY A SEPARATE SCOPE. The existing ArchGuard analysis covers `shared/`, `src/` and `server/`
 * only, so the main process, the preload bridge and the launcher were absent from the entity
 * graph: their dependency direction, fan-in/fan-out, cycles and oversized files were invisible.
 * This runner analyses `electron/` on its own — it does NOT fold Electron into `src`/`server`,
 * and it does NOT change any ArchGuard threshold.
 *
 * WHAT IS MEASURED.
 *   · ArchGuard itself parses the production `.js` files under `electron/`, excluding
 *     `electron/tests/**`, with `--lang typescript` (the TypeScript parser is what ArchGuard
 *     uses for JavaScript). Its JSON output supplies sourceFiles / entities / relations /
 *     cycles / maxScc at package and class granularity.
 *   · ArchGuard's class-level `fileStats` only lists files that declare an entity. Top-level
 *     entry scripts such as `main.js` and `launcher/launcher.js` declare none, so this runner
 *     also reads the file-level internal import graph (relative import/export/require only)
 *     from the same shipping tree. That table covers every production runtime file, including
 *     the entity-less entrypoints, and is reported next to — never instead of — the ArchGuard
 *     readings.
 *
 * EXTENSION SUPPORT. ArchGuard 0.1.45 parses `.js` but skips `.mjs`/`.cjs`. `preload.cjs` is a
 * real production runtime file that therefore cannot enter the entity graph; it is listed as
 * `unsupported` in the report instead of being silently dropped. The 5 `.mjs` test files are
 * excluded by the scope rule (`electron/tests/**`) before extension support matters.
 *
 * Usage:
 *   node scripts/archguard-electron-scope.mjs [--root <tree>] [--out <dir>] [--json]
 *
 * Exit:
 *   0 = analyzed and every invariant holds (tests excluded, entrypoints present, cycles=[]).
 *   1 = analyzed, but an invariant failed (cycles found / tests leaked / entrypoint missing).
 *   2 = not evaluated (ArchGuard CLI unavailable, it failed, or its artifacts are missing).
 *
 * Artifacts (git-ignored, never committed as source):
 *   <root>/.archguard/electron/report.json   deterministic reading document
 *   <root>/.archguard/electron/report.md     same readings as a readable table
 *   <root>/.archguard/electron/output/       raw ArchGuard JSON
 */

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..');

export const SCOPE_DIR = 'electron';
export const SCOPE_EXCLUDE = 'electron/tests/**';
export const LANG = 'typescript';

/** ArchGuard 0.1.45's TypeScript plugin parses these; `.mjs`/`.cjs` are skipped by extension. */
export const ARCHGUARD_PARSEABLE_EXTENSIONS = new Set(['.js']);
/** The inventory still counts every JS-family file in the production tree. */
export const JS_FAMILY_EXTENSIONS = new Set(['.js', '.cjs', '.mjs']);

/** Entry points whose presence and LOC the acceptance criteria name explicitly. */
export const REQUIRED_ENTRYPOINTS = [
  'main.js',
  'launcher/launcher.js',
  'desktopWindow.js',
  'localServer.js',
  'viewHost.js',
];

/**
 * @typedef {{ file: string, loc: number, parseable: boolean }} ProductionFile
 * @typedef {{ from: string, to: string, specifier: string }} ImportEdge
 */

/** @param {string} value */
function toPosix(value) {
  return value.split(path.sep).join('/');
}

/** @param {string} source */
function countLoc(source) {
  if (source === '') {
    return 0;
  }
  const newlines = source.split('\n').length - 1;
  return source.endsWith('\n') ? newlines : newlines + 1;
}

/**
 * Walks the production Electron tree. `tests/` is skipped at any depth, and only JS-family
 * files are inventoried (assets, HTML and CSS are not runtime JavaScript).
 *
 * @param {string} root
 * @returns {ProductionFile[]}
 */
export function readProductionInventory(root) {
  const scopeRoot = path.join(root, SCOPE_DIR);
  /** @type {ProductionFile[]} */
  const files = [];

  /** @param {string} dir */
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === 'tests' || entry.name === 'node_modules') {
          continue;
        }
        walk(path.join(dir, entry.name));
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const extension = path.extname(entry.name);
      if (!JS_FAMILY_EXTENSIONS.has(extension)) {
        continue;
      }
      const absolute = path.join(dir, entry.name);
      files.push({
        file: toPosix(path.relative(scopeRoot, absolute)),
        loc: countLoc(readFileSync(absolute, 'utf8')),
        parseable: ARCHGUARD_PARSEABLE_EXTENSIONS.has(extension),
      });
    }
  }

  walk(scopeRoot);
  return files.sort((a, b) => a.file.localeCompare(b.file));
}

const STATIC_IMPORT_PATTERNS = [
  /\bfrom\s+['"]([^'"]+)['"]/g,
  /\bimport\s+['"]([^'"]+)['"]/g,
  /\bexport\s+(?:\*|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

/**
 * @param {string} source
 * @returns {string[]} relative specifiers, de-duplicated, in source order
 */
export function extractRelativeSpecifiers(source) {
  const seen = new Set();
  for (const pattern of STATIC_IMPORT_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(source)) !== null) {
      const specifier = match[1];
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        seen.add(specifier);
      }
    }
  }
  return [...seen];
}

/**
 * Resolves a relative specifier to one of the inventoried JS-family files.
 *
 * @param {string} fromFile scope-relative importer, e.g. `main.js`
 * @param {string} specifier
 * @param {Set<string>} known
 * @returns {string | null}
 */
export function resolveImport(fromFile, specifier, known) {
  const base = path.posix.normalize(
    path.posix.join(path.posix.dirname(fromFile), specifier),
  );
  const candidates = [base];
  if (path.posix.extname(base) === '') {
    for (const extension of JS_FAMILY_EXTENSIONS) {
      candidates.push(`${base}${extension}`);
    }
    candidates.push(`${base}/index.js`);
  }
  return candidates.find((candidate) => known.has(candidate)) ?? null;
}

/**
 * File-level internal dependency graph. Only relative edges between files inside `electron/`
 * are counted; `electron`/`node:*` imports are external and therefore not architecture edges.
 *
 * @param {string} root
 * @param {ProductionFile[]} inventory
 * @returns {{ files: Array<{ file: string, loc: number, parseable: boolean, fanIn: number, fanOut: number }>,
 *   edges: ImportEdge[] }}
 */
export function buildFileGraph(root, inventory) {
  const scopeRoot = path.join(root, SCOPE_DIR);
  const known = new Set(inventory.map((entry) => entry.file));
  /** @type {ImportEdge[]} */
  const edges = [];
  /** @type {Map<string, number>} */
  const fanIn = new Map(inventory.map((entry) => [entry.file, 0]));
  /** @type {Map<string, number>} */
  const fanOut = new Map(inventory.map((entry) => [entry.file, 0]));

  for (const entry of inventory) {
    const source = readFileSync(path.join(scopeRoot, entry.file), 'utf8');
    const targets = new Set();
    for (const specifier of extractRelativeSpecifiers(source)) {
      const target = resolveImport(entry.file, specifier, known);
      if (target === null || target === entry.file) {
        continue;
      }
      targets.add(target);
      edges.push({ from: entry.file, to: target, specifier });
    }
    fanOut.set(entry.file, targets.size);
    for (const target of targets) {
      fanIn.set(target, (fanIn.get(target) ?? 0) + 1);
    }
  }

  return {
    files: inventory.map((entry) => ({
      ...entry,
      fanIn: fanIn.get(entry.file) ?? 0,
      fanOut: fanOut.get(entry.file) ?? 0,
    })),
    edges: edges.sort((a, b) =>
      `${a.from}\u0000${a.to}`.localeCompare(`${b.from}\u0000${b.to}`),
    ),
  };
}

/**
 * Reports the max SCC size. ArchGuard emits `cycles` as a list of SCCs; an empty list means
 * every SCC is a singleton, i.e. maxScc=1.
 *
 * @param {{ cycles?: Array<{ size?: number, modules?: string[], entities?: string[] }>,
 *   stronglyConnectedComponents?: number, entityCount?: number }} metrics
 * @returns {{ cycles: number, maxScc: number, sccList: Array<{ size: number, members: string[] }> }}
 */
export function readCycleMetrics(metrics) {
  const rawCycles = Array.isArray(metrics.cycles) ? metrics.cycles : [];
  const sccList = rawCycles.map((cycle) => {
    const members = cycle.modules ?? cycle.entities ?? [];
    return { size: typeof cycle.size === 'number' ? cycle.size : members.length, members };
  });
  if (sccList.length === 0) {
    return { cycles: 0, maxScc: 1, sccList: [] };
  }
  return {
    cycles: sccList.length,
    maxScc: Math.max(...sccList.map((scc) => scc.size)),
    sccList,
  };
}

/**
 * Locates the ArchGuard CLI. Candidates, in order: the `ARCHGUARD_CLI` override, a locally
 * installed copy, a sibling `archguard` checkout, and the Claude plugin npm cache.
 *
 * @param {string} [root]
 * @returns {string | null}
 */
export function resolveArchguardCli(root = DEFAULT_ROOT) {
  /** @type {string[]} */
  const candidates = [];
  const addCandidate = (/** @type {string | undefined} */ candidate) => {
    if (candidate !== undefined && candidate !== '') {
      candidates.push(candidate);
    }
  };
  addCandidate(process.env.ARCHGUARD_CLI);
  addCandidate(path.join(root, 'node_modules', '@yalehwang', 'archguard', 'dist', 'cli', 'index.js'));
  addCandidate(path.resolve(root, '..', 'archguard', 'dist', 'cli', 'index.js'));
  addCandidate(
    path.join(
      os.homedir(),
      '.claude',
      'plugins',
      'npm-cache',
      'node_modules',
      '@yalehwang',
      'archguard',
      'dist',
      'cli',
      'index.js',
    ),
  );

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  try {
    const require = createRequire(path.join(root, 'package.json'));
    return require.resolve('@yalehwang/archguard/dist/cli/index.js');
  } catch {
    return null;
  }
}

/**
 * @param {string} cli
 * @returns {string}
 */
export function readArchguardVersion(cli) {
  const packageJson = path.resolve(path.dirname(cli), '..', '..', 'package.json');
  try {
    return JSON.parse(readFileSync(packageJson, 'utf8')).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * @param {string} cli
 * @param {string} root
 * @param {string} workDir
 * @returns {{ ok: boolean, stdout: string, stderr: string, error?: string }}
 */
export function runArchguard(cli, root, workDir) {
  const result = spawnSync(
    process.execPath,
    [
      cli,
      'analyze',
      '--sources',
      SCOPE_DIR,
      '--lang',
      LANG,
      '--format',
      'json',
      '--work-dir',
      workDir,
      '--output-dir',
      path.join(workDir, 'output'),
      '--exclude',
      SCOPE_EXCLUDE,
      '--no-cache',
      '--verbose',
    ],
    { cwd: root, encoding: 'utf8', timeout: 240_000, maxBuffer: 32 * 1024 * 1024 },
  );
  return {
    ok: result.status === 0,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error?.message,
  };
}

/**
 * @param {string} workDir
 * @param {'package' | 'class'} level
 * @returns {Record<string, unknown> | null}
 */
export function readArchguardJson(workDir, level) {
  const relative =
    level === 'package'
      ? path.join('output', 'electron', 'overview', 'package.json')
      : path.join('output', 'electron', 'class', 'all-classes.json');
  const file = path.join(workDir, relative);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Counts JS-family files under `electron/tests/`. They are excluded from the scope, but the
 * count is recorded so the task's "20 runtime JS files" figure can be reconciled with the
 * scope reading instead of being silently repeated or silently dropped.
 *
 * @param {string} root
 * @returns {number}
 */
export function countTestJsFamilyFiles(root) {
  const testsRoot = path.join(root, SCOPE_DIR, 'tests');
  if (!existsSync(testsRoot)) {
    return 0;
  }
  let count = 0;
  /** @param {string} dir */
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name));
      } else if (JS_FAMILY_EXTENSIONS.has(path.extname(entry.name))) {
        count += 1;
      }
    }
  }
  walk(testsRoot);
  return count;
}

/**
 * Builds the deterministic reading document. It contains no timestamps: two runs over the same
 * tree must serialize to the same bytes, which is what the reproducibility criterion checks.
 *
 * @param {{
 *   root: string,
 *   workDir: string,
 *   cli: string,
 *   archguardOutput: string,
 *   packageJson: Record<string, any>,
 *   classJson: Record<string, any>,
 *   inventory: ProductionFile[],
 * }} input
 */
export function buildReport(input) {
  const { root, workDir, cli, archguardOutput, packageJson, classJson, inventory } = input;

  const packageMetrics = packageJson.metrics ?? {};
  const classMetrics = classJson.metrics ?? {};
  const packageCycles = readCycleMetrics(packageMetrics);
  const classCycles = readCycleMetrics(classMetrics);

  const sourceFiles = /** @type {string[]} */ (packageJson.sourceFiles ?? []).map((file) =>
    toPosix(path.relative(root, file)),
  );
  const leakedTestSources = sourceFiles.filter((file) =>
    file.startsWith(`${SCOPE_DIR}/tests/`),
  );

  const fileGraph = buildFileGraph(root, inventory);
  const fanEntries = fileGraph.files
    .map((entry) => ({ ...entry }))
    .sort((a, b) => a.file.localeCompare(b.file));

  /** @type {Array<any>} */
  const rawFileStats = classMetrics.fileStats ?? [];
  const archguardFileStats = rawFileStats
    .map((stat) => ({
      file: `${SCOPE_DIR}/${stat.file}`,
      loc: stat.loc,
      entityCount: stat.entityCount,
      inDegree: stat.inDegree,
      outDegree: stat.outDegree,
      cycleCount: stat.cycleCount,
    }))
    .sort((a, b) => a.file.localeCompare(b.file));

  const requiredEntrypoints = REQUIRED_ENTRYPOINTS.map((entry) => {
    const file = `${SCOPE_DIR}/${entry}`;
    const inventoryEntry = inventory.find((candidate) => candidate.file === entry);
    const archguardStat = archguardFileStats.find((stat) => stat.file === file);
    const graphEntry = fanEntries.find((candidate) => candidate.file === entry);
    return {
      file,
      presentInInventory: inventoryEntry !== undefined,
      presentInArchguardSources: sourceFiles.includes(file),
      loc: inventoryEntry?.loc ?? null,
      fanIn: graphEntry?.fanIn ?? null,
      fanOut: graphEntry?.fanOut ?? null,
      archguardInDegree: archguardStat?.inDegree ?? null,
      archguardOutDegree: archguardStat?.outDegree ?? null,
    };
  });

  const productionFiles = inventory.length;
  const parseableFiles = inventory.filter((entry) => entry.parseable).length;
  const unsupported = inventory
    .filter((entry) => !entry.parseable)
    .map((entry) => entry.file)
    .sort();

  const checks = {
    testsExcluded: leakedTestSources.length === 0,
    sourceFilesParseable: sourceFiles.length === parseableFiles,
    entrypointsPresent: requiredEntrypoints.every(
      (entry) => entry.presentInInventory && entry.presentInArchguardSources,
    ),
    packageCyclesEmpty: packageCycles.cycles === 0,
    classCyclesEmpty: classCycles.cycles === 0,
  };

  const report = {
    scope: {
      sources: [SCOPE_DIR],
      lang: LANG,
      exclude: [SCOPE_EXCLUDE],
      workDir: toPosix(path.relative(root, workDir)),
      archguardCliVersion: readArchguardVersion(cli),
    },
    inventory: {
      productionRuntimeFiles: productionFiles,
      parseableByArchguard: parseableFiles,
      unsupported,
      testJsFamilyFilesExcluded: countTestJsFamilyFiles(root),
      jsFamilyIncludingTests: productionFiles + countTestJsFamilyFiles(root),
    },
    graph: {
      package: {
        sourceFiles: sourceFiles.length,
        entities: packageMetrics.entityCount,
        relations: packageMetrics.relationCount,
        cycles: packageCycles.cycles,
        maxScc: packageCycles.maxScc,
        sccList: packageCycles.sccList,
        sourceFileList: sourceFiles,
      },
      class: {
        entities: classMetrics.entityCount,
        relations: classMetrics.relationCount,
        cycles: classCycles.cycles,
        maxScc: classCycles.maxScc,
        sccList: classCycles.sccList,
      },
    },
    fileFanTable: fanEntries,
    archguardFileStats,
    requiredEntrypoints,
    top: {
      byFanIn: [...fanEntries].sort((a, b) => b.fanIn - a.fanIn || a.file.localeCompare(b.file)).slice(0, 10).map(({ file, fanIn, fanOut, loc }) => ({ file, fanIn, fanOut, loc })),
      byFanOut: [...fanEntries].sort((a, b) => b.fanOut - a.fanOut || a.file.localeCompare(b.file)).slice(0, 10).map(({ file, fanIn, fanOut, loc }) => ({ file, fanIn, fanOut, loc })),
      byLoc: [...fanEntries].sort((a, b) => b.loc - a.loc || a.file.localeCompare(b.file)).slice(0, 10).map(({ file, loc, fanIn, fanOut }) => ({ file, loc, fanIn, fanOut })),
    },
    internalImportEdges: fileGraph.edges,
    excludeRuleObserved: /Exclude rules[^\n]*electron\/tests/.test(archguardOutput),
    checks,
    ok: Object.values(checks).every(Boolean),
  };

  // Assert the intended reading shape instead of trusting an unchecked table.
  if (fanEntries.length === 0) {
    throw new Error('fan table is empty');
  }
  return report;
}

/**
 * @param {ReturnType<typeof buildReport>} report
 * @returns {string}
 */
export function renderMarkdown(report) {
  const lines = [];
  /** @param {Array<string | number>} cells */
  const row = (cells) => `| ${cells.join(' | ')} |`;
  lines.push('# Electron ArchGuard scope', '');
  lines.push(`- sources: \`${report.scope.sources.join(', ')}\``);
  lines.push(`- lang: \`${report.scope.lang}\``);
  lines.push(`- exclude: \`${report.scope.exclude.join(', ')}\``);
  lines.push(`- work dir: \`${report.scope.workDir}\``);
  lines.push(`- ArchGuard: \`${report.scope.archguardCliVersion}\``, '');
  lines.push('## Inventory', '');
  lines.push(`- production runtime JS-family files: ${report.inventory.productionRuntimeFiles}`);
  lines.push(`- parseable by ArchGuard: ${report.inventory.parseableByArchguard}`);
  if (report.inventory.unsupported.length > 0) {
    lines.push(`- unsupported extensions: ${report.inventory.unsupported.map((file) => `\`${file}\``).join(', ')}`);
  }
  lines.push('', '## Graph readings', '');
  lines.push(row(['level', 'sourceFiles', 'entities', 'relations', 'cycles', 'maxScc']));
  lines.push(row(['---', '---', '---', '---', '---', '---']));
  lines.push(row(['package', report.graph.package.sourceFiles, report.graph.package.entities, report.graph.package.relations, report.graph.package.cycles, report.graph.package.maxScc]));
  lines.push(row(['class', '—', report.graph.class.entities, report.graph.class.relations, report.graph.class.cycles, report.graph.class.maxScc]));
  lines.push('', '## Required entrypoints', '');
  lines.push(row(['file', 'LOC', 'fanIn', 'fanOut', 'archguard in/out']));
  lines.push(row(['---', '---', '---', '---', '---']));
  for (const entry of report.requiredEntrypoints) {
    lines.push(row([entry.file, entry.loc ?? '—', entry.fanIn ?? '—', entry.fanOut ?? '—', `${entry.archguardInDegree ?? '—'}/${entry.archguardOutDegree ?? '—'}`]));
  }
  lines.push('', '## Top by LOC (file-level internal import graph)', '');
  lines.push(row(['file', 'LOC', 'fanIn', 'fanOut']));
  lines.push(row(['---', '---', '---', '---']));
  for (const entry of report.top.byLoc) {
    lines.push(row([entry.file, entry.loc, entry.fanIn, entry.fanOut]));
  }
  lines.push('', '## Checks', '');
  for (const [name, passed] of Object.entries(report.checks)) {
    lines.push(`- ${name}: ${passed ? 'PASS' : 'FAIL'}`);
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * @param {string[]} argv
 * @returns {{ root: string, out: string | null, json: boolean }}
 */
function parseArgs(argv) {
  /** @type {{ root: string, out: string | null, json: boolean }} */
  const options = { root: DEFAULT_ROOT, out: null, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--root') {
      options.root = path.resolve(argv[index + 1] ?? '');
      index += 1;
    } else if (arg === '--out') {
      options.out = path.resolve(argv[index + 1] ?? '');
      index += 1;
    } else if (arg === '--json') {
      options.json = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

/**
 * @param {{ root?: string, out?: string | null, json?: boolean }} [options]
 * @returns {{ exitCode: number, report: ReturnType<typeof buildReport> | null, message?: string }}
 */
export function main(options = {}) {
  const root = path.resolve(options.root ?? DEFAULT_ROOT);
  const workDir = path.resolve(options.out ?? path.join(root, '.archguard', 'electron'));
  const cli = resolveArchguardCli(root);
  if (cli === null) {
    return {
      exitCode: 2,
      report: null,
      message: `ArchGuard CLI not found; set ARCHGUARD_CLI to @yalehwang/archguard/dist/cli/index.js (root: ${root})`,
    };
  }

  const inventory = readProductionInventory(root);
  mkdirSync(workDir, { recursive: true });
  const run = runArchguard(cli, root, workDir);
  if (!run.ok) {
    return {
      exitCode: 2,
      report: null,
      message: `ArchGuard failed (status ${run.ok ? 0 : 'non-zero'}): ${run.error ?? ''}\n${run.stderr}`.trim(),
    };
  }

  const packageJson = readArchguardJson(workDir, 'package');
  const classJson = readArchguardJson(workDir, 'class');
  if (packageJson === null || classJson === null) {
    return {
      exitCode: 2,
      report: null,
      message: `ArchGuard produced no JSON artifacts under ${workDir}/output/electron/`,
    };
  }

  const report = buildReport({
    root,
    workDir,
    cli,
    archguardOutput: `${run.stdout}\n${run.stderr}`,
    packageJson,
    classJson,
    inventory,
  });

  writeFileSync(
    path.join(workDir, 'report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(path.join(workDir, 'report.md'), renderMarkdown(report), 'utf8');

  return { exitCode: report.ok ? 0 : 1, report };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const result = main(options);
    if (result.report === null) {
      process.stderr.write(
        `archguard-electron-scope: ${result.message ?? 'not evaluated'}\n`,
      );
      process.exit(result.exitCode);
    }
    const report = result.report;
    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${renderMarkdown(report)}\n`);
      process.stdout.write(`archguard-electron-scope: ${report.ok ? 'OK' : 'CHECKS FAILED'}\n`);
    }
    process.exit(result.exitCode);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`archguard-electron-scope: not evaluated: ${message}\n`);
    process.exit(2);
  }
}
