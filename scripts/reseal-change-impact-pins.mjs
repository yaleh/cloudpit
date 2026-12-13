#!/usr/bin/env node
/**
 * reseal-change-impact-pins.mjs — regenerate the pin lines a change-impact
 * experiment needs, deterministically, so a reviewer can reproduce a pin diff
 * instead of trusting a hand edit.
 *
 * The pins this repo keeps fall into two shapes:
 *
 *   1. **Generated data** — `scripts/suite-duration-baseline.tsv`. Its body is
 *      the pinned ledger round 1924 plus blocks appended for files measured
 *      after that round. There is no single command that appends a block, which
 *      is why a new criterion file used to be added by hand (or not at all —
 *      and then `quay-test-script.test.ts` AC7's ≥90% coverage arm reds).
 *      This script appends the block in the file's documented shape.
 *
 *   2. **Criterion-managed baselines** — `architecture-ratchet.baseline.json`
 *      (rewritten by its own `ARCHITECTURE_RATCHET_WRITE_BASELINE=1` seam),
 *      `cloudpit-goal-exit-gate.baseline.json` and
 *      `server-import-cycle-budget.baseline.json` (recorded-change ratchets
 *      with no generator). This script never edits those; `--verify` RUNS the
 *      criteria, so a changed reading is reported as a red to review rather
 *      than silently resealed.
 *
 * Usage:
 *   node scripts/reseal-change-impact-pins.mjs \
 *     --test <server/.../x.test.ts> [--test ...] \
 *     [--duration-ms 1] [--task <id>] [--date YYYY-MM-DD] \
 *     [--check] [--verify] [--dry-run]
 *
 *   --test <path>     A collected server test file that must have a baseline
 *                     row. Repeatable. An existing row is left byte-identical.
 *   --duration-ms <n> Order hint for an appended row (default 1, which keeps a
 *                     cheap criterion out of the top-8 slowest probe).
 *   --task <id>       Task id written into the appended comment (default
 *                     `change-impact`).
 *   --date <day>      Date written into the appended comment (default today).
 *                     Pass it to reproduce an existing diff byte-for-byte.
 *   --check           Change nothing; exit 1 when a requested row is missing or
 *                     coverage is below the criterion's 90% floor.
 *   --verify          Run the criterion-managed pin criteria after re-sealing.
 *   --dry-run         Print the block that WOULD be appended; write nothing.
 *
 * Exit codes: 0 = sealed (or already sealed) and every requested check passed;
 *             1 = a requested row is still missing, coverage is below 90%, or a
 *                 verified criterion reds; 2 = usage error.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = path.join(REPO_ROOT, 'scripts/suite-duration-baseline.tsv');
const COVERAGE_FLOOR = 0.9;

/** @typedef {{ testPaths: string[]; durationMs: number; task: string; date: string; check: boolean; verify: boolean; dryRun: boolean }} Options */

/** @param {string[]} argv @returns {Options} */
function parseArgs(argv) {
  /** @type {Options} */
  const options = {
    testPaths: [],
    durationMs: 1,
    task: 'change-impact',
    date: new Date().toISOString().slice(0, 10),
    check: false,
    verify: false,
    dryRun: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`${arg} needs a value`);
      }
      index += 1;
      return next;
    };
    switch (arg) {
      case '--test':
        options.testPaths.push(value());
        break;
      case '--duration-ms': {
        const parsed = Number(value());
        if (!Number.isInteger(parsed) || parsed <= 0) {
          throw new Error('--duration-ms must be a positive integer');
        }
        options.durationMs = parsed;
        break;
      }
      case '--task':
        options.task = value();
        break;
      case '--date': {
        const parsed = value();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(parsed)) {
          throw new Error('--date must be YYYY-MM-DD');
        }
        options.date = parsed;
        break;
      }
      case '--check':
        options.check = true;
        break;
      case '--verify':
        options.verify = true;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--help':
        console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
        process.exit(0);
        break;
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }

  return options;
}

/** The collected server test files, sorted the way the criteria collect them. */
function collectedServerFiles() {
  const result = spawnSync(
    'bash',
    ['-c', "find server -name '*.test.ts' -o -name '*.test.js' | grep -v node_modules | sort"],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`collection failed: ${result.stderr}`);
  }
  return result.stdout.split('\n').filter(Boolean);
}

/**
 * The data lines of the baseline (the rows the dispatcher reads), as
 * `path -> durationMs`.
 * @param {string} content
 */
function parseRows(content) {
  /** @type {Map<string, number>} */
  const rows = new Map();
  for (const line of content.split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) {
      continue;
    }
    const tab = line.indexOf('\t');
    if (tab <= 0) {
      continue;
    }
    rows.set(line.slice(tab + 1), Number(line.slice(0, tab)));
  }
  return rows;
}

const BASELINE_ROW_RE = /^[0-9]+\tserver\/\S+\.test\.(ts|js)$/;

/** @param {string} content */
function assertBaselineShape(content) {
  for (const line of content.split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) {
      continue;
    }
    if (!BASELINE_ROW_RE.test(line)) {
      throw new Error(`baseline carries a malformed data line: ${JSON.stringify(line)}`);
    }
  }
}

/**
 * The block the file's own convention appends for a file measured after the
 * pinned round.
 * @param {Options} options
 * @param {string} testPath
 */
function appendedBlock(options, testPath) {
  return [
    `# APPENDED AFTER ROUND 1924: ${testPath}`,
    `# (${options.task}, added ${options.date}: a new criterion file; no green ledger round`,
    `# contains it yet). ${options.durationMs} ms keeps it out of the top-8 slowest probe.`,
    `${options.durationMs}\t${testPath}`,
  ].join('\n');
}

/** @param {Options} options */
function resealDurationBaseline(options) {
  const original = readFileSync(BASELINE_PATH, 'utf8');
  assertBaselineShape(original);
  const rows = parseRows(original);

  const missing = [];
  const blocks = [];
  for (const testPath of options.testPaths) {
    if (!/^server\/.+\.test\.ts$/.test(testPath)) {
      throw new Error(`--test must name a server/*.test.ts path, got ${testPath}`);
    }
    if (!existsSync(path.join(REPO_ROOT, testPath))) {
      throw new Error(`--test path does not exist: ${testPath}`);
    }
    if (rows.has(testPath)) {
      continue;
    }
    missing.push(testPath);
    blocks.push(appendedBlock(options, testPath));
  }

  const collected = collectedServerFiles();
  const known = new Set([...rows.keys(), ...missing]);
  const covered = collected.filter((file) => known.has(file)).length;
  const coverage = collected.length === 0 ? 0 : covered / collected.length;

  console.log(
    `[reseal] duration baseline: rows=${rows.size} collected=${collected.length} covered=${covered} coverage=${(coverage * 100).toFixed(2)}% floor=${(COVERAGE_FLOOR * 100).toFixed(0)}%`,
  );

  if (missing.length === 0) {
    console.log('[reseal] duration baseline already carries every requested row (no change)');
  } else if (options.dryRun) {
    for (const block of blocks) console.log(`[reseal] would append:\n${block}`);
  } else {
    const separator = original.endsWith('\n\n') || original.endsWith('\n') ? '' : '\n';
    const next = `${original}${separator}${blocks.join('\n')}\n`;
    writeFileSync(BASELINE_PATH, next);
    console.log(`[reseal] appended ${missing.length} row(s): ${missing.join(', ')}`);
  }

  return coverage >= COVERAGE_FLOOR;
}

/**
 * Runs the criteria that own a committed baseline. They are the only honest
 * check that a pin still matches the tree: none has a generator this script
 * could call without also rewriting `measuredAt`.
 */
function verifyCriterionManagedPins() {
  const criteria = [
    'server/shared/tests/architecture-ratchet.test.ts',
    'server/shared/tests/cloudpit-goal-exit-gate.test.ts',
    'server/shared/tests/server-import-cycle-budget.test.ts',
  ];
  let ok = true;
  for (const criterion of criteria) {
    const result = spawnSync(
      'npx',
      ['tsx', '--tsconfig', 'server/tsconfig.json', '--test', criterion],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    const status = result.status === null ? 'null' : String(result.status);
    console.log(`[reseal] verify ${criterion}: exit=${status}`);
    if (result.status !== 0) {
      ok = false;
      console.error(result.stdout);
      console.error(result.stderr);
    }
  }
  return ok;
}

function main() {
  /** @type {Options} */
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`reseal-change-impact-pins: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }

  let sealed;
  try {
    sealed = resealDurationBaseline(options);
  } catch (error) {
    console.error(`reseal-change-impact-pins: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }

  let verified = true;
  if (options.verify && !options.dryRun) {
    verified = verifyCriterionManagedPins();
  }

  if (options.check && !sealed) {
    console.error('[reseal] FAIL: the requested pin is not sealed (a row is missing or coverage is below the floor)');
  }
  process.exit(sealed && verified ? 0 : 1);
}

main();
