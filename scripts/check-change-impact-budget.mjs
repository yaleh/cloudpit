#!/usr/bin/env node
// Architecture change-impact budget — the CI gate.
//
// `scripts/change-impact-budget.mjs` (the script task `gap-change-impact-budget-check`)
// recomputes, from git and a task's own `## Touches`, where a change actually landed.
// This file turns that ledger into the architecture budget the audit task wrote down:
//
//   owner            = `src/modules/architecture/**` + `server/modules/architecture/**`
//   Work             = non-merge commits ∩ `## Touches` minus bookkeeping files
//   owner-out        = Work files outside the owner prefixes
//   i18n             = Work files whose path contains an `i18n/` / `locales/` segment
//   owner-out 非 i18n ≤ 2
//   i18n manual      = 0   (the 12 locale bundles are generated from the catalog)
//
// The two readings have different scopes, and the output says so:
//
//   · Work / owner-in / owner-out / i18n come from the pinned commit range.
//   · "i18n manual = 0" is a TREE reading: the checked-out tree's locale bundles must
//     equal what `src/modules/i18n/architectureMessages.json` renders. A hand edit to
//     any bundle therefore reds the check even when the pinned range is historical.
//     This mirrors `generate-architecture-locales.mjs --check` (whose rendering
//     functions are imported, not re-implemented) without needing `npm ci`.
//
// MODES
//   --task <id> --merge-target <rev>   budget a task branch's own increment
//                                      (base = merge-base(merge-target, tip))
//   --task <id> --base <rev> --tip <rev>   pin a historical reading (the sample row)
//   --baseline                         the committed regression rows (`BASELINE`) plus
//                                      the generated-i18n reading; this is what CI runs
//
// `--baseline` pins the sample task's landing commit by SHA, so the checkout needs its
// history (`actions/checkout` with `fetch-depth: 0`). Explicit `--base` / `--tip` win
// over `--merge-target`.
//
// USAGE
//   node scripts/check-change-impact-budget.mjs --task <id> [--merge-target <rev>]
//        [--base <rev>] [--tip <rev>] [--owner <prefix-or-glob>]... [--root <repo>] [--json]
//   node scripts/check-change-impact-budget.mjs --baseline [--root <repo>] [--json]
//
// EXIT CODES
//   0  every row is inside the budget and the locale bundles are generated
//   1  a row exceeded a threshold (owner-out non-i18n > 2 or an i18n bundle is stale)
//   2  usage / input error (missing task file, empty Touches, empty range, unknown rev,
//      i18n source undecidable) — never a silent pass
//
// The thresholds below are constants on purpose: this gate must not be loosened from
// the command line. Tests that need a different number call `evaluateBudget` directly.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { classifyFile, computeBudget, InputError } from './change-impact-budget.mjs';
import { renderArchitecture, serializeBundle } from './generate-architecture-locales.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The owner surface fixed by the architecture budget audit. */
export const ARCHITECTURE_OWNERS = ['src/modules/architecture/**', 'server/modules/architecture/**'];

/** Work files outside the owner prefixes, excluding generated i18n bundles. */
export const MAX_OWNER_OUT_NON_I18N = 2;

/** Hand-maintained locale bundles allowed in the checked tree. */
export const MAX_I18N_MANUAL = 0;

/**
 * The committed regression rows. `architecture-empty-state-scope-causes` is the sample
 * the budget task audited: Work 20 / owner-in 8 / owner-out 12 (all i18n) /
 * owner-out non-i18n 0. Pinning base and tip by SHA makes the row reproducible after
 * the task landed; `i18n manual = 0` is read from the checked tree, not this range,
 * because the catalog/generator landed in a follow-up commit.
 */
export const BASELINE = Object.freeze([
  Object.freeze({ task: 'architecture-empty-state-scope-causes', base: '510271d91^', tip: '510271d91' }),
]);

const CATALOG_PATH = 'src/modules/i18n/architectureMessages.json';
const LOCALES_DIR = 'src/modules/i18n/locales';

const USAGE =
  'usage: node scripts/check-change-impact-budget.mjs --task <id> [--merge-target <rev>] ' +
  '[--base <rev>] [--tip <rev>] [--owner <prefix-or-glob>]... [--root <repo>] [--json]\n' +
  '       node scripts/check-change-impact-budget.mjs --baseline [--root <repo>] [--json]';

/**
 * @typedef {Object} I18nVerification
 * @property {boolean} ok
 * @property {number} locales
 * @property {string[]} drifted
 * @property {string} message
 */

/**
 * Mirror of `generate-architecture-locales.mjs --check`, but rooted at any repo so the
 * same rule works in a fixture. Rendering is the generator's exported implementation;
 * only the directory walk is repeated here.
 *
 * @param {string} root
 * @returns {I18nVerification}
 */
export function verifyI18nGenerated(root) {
  const catalogPath = path.join(root, CATALOG_PATH);
  const localesDir = path.join(root, LOCALES_DIR);
  if (!fs.existsSync(catalogPath)) {
    throw new InputError(`i18n source undecidable: catalog not found at ${CATALOG_PATH}`);
  }
  if (!fs.existsSync(localesDir)) {
    throw new InputError(`i18n source undecidable: locale directory not found at ${LOCALES_DIR}`);
  }

  /** @type {any} */
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const locales = fs
    .readdirSync(localesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const catalogLocales = Object.keys(catalog.orderFor ?? {}).sort();
  if (JSON.stringify(locales) !== JSON.stringify(catalogLocales)) {
    throw new InputError(
      `i18n source undecidable: catalog locales ${JSON.stringify(catalogLocales)} ` +
        `do not match locale directories on disk ${JSON.stringify(locales)}`,
    );
  }

  const drifted = [];
  for (const locale of locales) {
    const bundlePath = path.join(localesDir, locale, 'common.json');
    if (!fs.existsSync(bundlePath)) {
      drifted.push(`${locale}/common.json (missing)`);
      continue;
    }
    const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    const current = fs.readFileSync(bundlePath, 'utf8');
    const rendered = serializeBundle(bundle, renderArchitecture(catalog, locale));
    if (rendered !== current) drifted.push(`${locale}/common.json`);
  }

  return {
    ok: drifted.length === 0,
    locales: locales.length,
    drifted,
    message:
      drifted.length === 0
        ? `architecture locales match the catalog (${locales.length} locales)`
        : `architecture locales are stale: ${drifted.join(', ')}`,
  };
}

/**
 * The owner-out Work files that are not generated i18n bundles. This is the number the
 * audit froze at ≤ 2.
 *
 * @param {{ ownerOut: string[] }} result
 * @returns {string[]}
 */
export function ownerOutNonI18n(result) {
  return result.ownerOut.filter((file) => !classifyFile(file).i18n);
}

/**
 * @typedef {Object} Thresholds
 * @property {number} [maxOwnerOutNonI18n]
 * @property {number} [maxI18nManual]
 */

/**
 * Judge one ledger against the budget. Kept pure so fixture tests can exercise both
 * arms without mutating the shipped constants.
 *
 * @param {{ ownerOut: string[] }} result
 * @param {I18nVerification} i18n
 * @param {Thresholds} [thresholds]
 * @returns {{ ownerOutNonI18n: string[], i18nManual: number, ok: boolean, failures: string[] }}
 */
export function evaluateBudget(result, i18n, thresholds = {}) {
  const maxOwnerOutNonI18n = thresholds.maxOwnerOutNonI18n ?? MAX_OWNER_OUT_NON_I18N;
  const maxI18nManual = thresholds.maxI18nManual ?? MAX_I18N_MANUAL;
  const nonI18n = ownerOutNonI18n(result);
  const manual = i18n.drifted.length;
  const failures = [];
  if (nonI18n.length > maxOwnerOutNonI18n) {
    failures.push(`owner-out non-i18n ${nonI18n.length} > ${maxOwnerOutNonI18n}`);
  }
  if (manual > maxI18nManual) {
    failures.push(`i18n manual ${manual} > ${maxI18nManual}`);
  }
  return { ownerOutNonI18n: nonI18n, i18nManual: manual, ok: failures.length === 0, failures };
}

/**
 * `git merge-base a b`, used to turn `--merge-target` into the task branch's fork point.
 * @param {string} root @param {string} a @param {string} b @returns {string}
 */
function mergeBase(root, a, b) {
  const result = spawnSync('git', ['-C', root, 'merge-base', a, b], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout.trim()) {
    throw new InputError(
      `cannot resolve merge target ${a} against ${b}: ${(result.stderr || '').trim() || `exit ${result.status}`}`,
    );
  }
  return result.stdout.trim();
}

/**
 * @typedef {Object} Options
 * @property {string|null} task
 * @property {boolean} baseline
 * @property {string|null} mergeTarget
 * @property {string|null} base
 * @property {string|null} tip
 * @property {string[]} owners
 * @property {string} root
 * @property {boolean} json
 * @property {boolean} help
 */

/**
 * Parse the CLI. Exported for the unit tests.
 * @param {string[]} argv
 * @returns {Options}
 */
export function parseArgs(argv) {
  /** @type {Options} */
  const options = {
    task: null,
    baseline: false,
    mergeTarget: null,
    base: null,
    tip: null,
    owners: [...ARCHITECTURE_OWNERS],
    root: REPO_ROOT,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next == null || next.startsWith('--')) throw new InputError(`${arg} expects a value`);
      i += 1;
      return next;
    };
    switch (arg) {
      case '--task':
        options.task = value();
        break;
      case '--baseline':
        options.baseline = true;
        break;
      case '--merge-target':
        options.mergeTarget = value();
        break;
      case '--base':
        options.base = value();
        break;
      case '--tip':
        options.tip = value();
        break;
      case '--owner':
        options.owners.push(value());
        break;
      case '--root':
        options.root = path.resolve(value());
        break;
      case '--json':
        options.json = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        throw new InputError(`unknown argument: ${arg}`);
    }
  }
  return options;
}

/**
 * @typedef {Object} TaskRow
 * @property {string|null} task
 * @property {string} base
 * @property {string} baseSubject
 * @property {string} tip
 * @property {string} tipSubject
 * @property {number} commits
 * @property {number} work
 * @property {number} ownerIn
 * @property {number} ownerOut
 * @property {number} i18n
 * @property {number} i18nManual
 * @property {number} ownerOutNonI18n
 * @property {string[]} ownerOutNonI18nFiles
 * @property {number} testPins
 * @property {boolean} ok
 * @property {string[]} failures
 * @property {string[]} workFiles
 * @property {string[]} ownerInFiles
 * @property {string[]} ownerOutFiles
 * @property {string[]} i18nFiles
 */

/**
 * Compute the ledger for one task range.
 * @param {{ task: string, base: string|null|undefined, tip: string|undefined, root: string, owners: string[] }} input
 * @returns {ReturnType<typeof computeBudget>}
 */
function ledgerFor(input) {
  return computeBudget({
    task: input.task,
    root: input.root,
    base: input.base ?? undefined,
    tip: input.tip ?? undefined,
    owners: input.owners,
  });
}

/**
 * @param {ReturnType<typeof computeBudget>} ledger
 * @param {I18nVerification} i18n
 * @returns {TaskRow}
 */
export function toRow(ledger, i18n) {
  const evaluation = evaluateBudget(ledger, i18n);
  return {
    task: ledger.task,
    base: ledger.base,
    baseSubject: ledger.baseSubject,
    tip: ledger.tip,
    tipSubject: ledger.tipSubject,
    commits: ledger.commits.length,
    work: ledger.counts.work,
    ownerIn: ledger.counts.ownerIn,
    ownerOut: ledger.counts.ownerOut,
    i18n: ledger.counts.i18n,
    i18nManual: evaluation.i18nManual,
    ownerOutNonI18n: evaluation.ownerOutNonI18n.length,
    ownerOutNonI18nFiles: evaluation.ownerOutNonI18n,
    testPins: ledger.counts.testPins,
    ok: evaluation.ok,
    failures: evaluation.failures,
    workFiles: ledger.work,
    ownerInFiles: ledger.ownerIn,
    ownerOutFiles: ledger.ownerOut,
    i18nFiles: ledger.i18n,
  };
}

/**
 * @typedef {Object} Report
 * @property {string} mode
 * @property {string} root
 * @property {string[]} owners
 * @property {{ maxOwnerOutNonI18n: number, maxI18nManual: number }} thresholds
 * @property {I18nVerification} i18n
 * @property {TaskRow[]} tasks
 * @property {boolean} ok
 */

/**
 * Build the report for a set of rows. The i18n reading is tree-level, so it is computed
 * once and folded into every row.
 * @param {string} mode
 * @param {string} root
 * @param {string[]} owners
 * @param {Array<{ task: string, base?: string|null, tip?: string|undefined }>} entries
 * @returns {Report}
 */
export function buildReport(mode, root, owners, entries) {
  const ledgers = entries.map((entry) =>
    ledgerFor({ task: entry.task, base: entry.base ?? null, tip: entry.tip, root, owners }),
  );
  const i18n = verifyI18nGenerated(root);
  const tasks = ledgers.map((ledger) => toRow(ledger, i18n));
  return {
    mode,
    root,
    owners,
    thresholds: { maxOwnerOutNonI18n: MAX_OWNER_OUT_NON_I18N, maxI18nManual: MAX_I18N_MANUAL },
    i18n,
    tasks,
    ok: i18n.ok && tasks.every((row) => row.ok),
  };
}

/** @param {Report} report @returns {string} */
export function renderReport(report) {
  const lines = [];
  lines.push('change-impact budget: architecture');
  lines.push(`root: ${report.root}`);
  lines.push(`owners: ${report.owners.join(', ') || '(none declared)'}`);
  lines.push(
    `thresholds: owner-out (non-i18n) ≤ ${report.thresholds.maxOwnerOutNonI18n}; ` +
      `i18n manual = ${report.thresholds.maxI18nManual}`,
  );
  for (const row of report.tasks) {
    lines.push('');
    lines.push(`task: ${row.task ?? '(unknown)'}`);
    lines.push(`base: ${row.base} (${row.baseSubject})`);
    lines.push(`tip: ${row.tip} (${row.tipSubject})`);
    lines.push(`commits: ${row.commits} non-merge commit(s)`);
    lines.push(`work: ${row.work}`);
    lines.push(`owner-in: ${row.ownerIn}`);
    lines.push(`owner-out: ${row.ownerOut} (i18n ${row.i18n}, non-i18n ${row.ownerOutNonI18n})`);
    lines.push(`test-pins: ${row.testPins}`);
    lines.push(`i18n manual: ${row.i18nManual}`);
    if (row.ownerOutNonI18nFiles.length > 0) {
      lines.push('owner-out non-i18n files:');
      for (const file of row.ownerOutNonI18nFiles) lines.push(`  ${file}`);
    }
    lines.push(`budget: ${row.ok ? 'PASS' : `FAIL (${row.failures.join('; ')})`}`);
  }
  lines.push('');
  lines.push(`i18n: ${report.i18n.message}`);
  lines.push('');
  lines.push(
    report.ok
      ? `RESULT: PASS — ${report.tasks.length} task row(s), i18n generated`
      : `RESULT: FAIL — ${report.tasks.filter((row) => !row.ok).length} task row(s) out of budget` +
          (report.i18n.ok ? '' : ', i18n bundles stale'),
  );
  return `${lines.join('\n')}\n`;
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
  try {
    const options = parseArgs(argv);
    if (options.help) {
      process.stdout.write(`${USAGE}\n`);
      return 0;
    }
    if (options.baseline && options.task) {
      throw new InputError('--baseline and --task are mutually exclusive');
    }

    /** @type {Report} */
    let report;
    if (options.baseline) {
      const entries = BASELINE.map((row) => ({ task: row.task, base: row.base, tip: row.tip }));
      report = buildReport('baseline', options.root, options.owners, entries);
    } else {
      if (!options.task) throw new InputError(USAGE);
      const tip = options.tip ?? 'HEAD';
      let base = options.base;
      if (base == null && options.mergeTarget != null) {
        base = mergeBase(options.root, options.mergeTarget, tip);
      }
      report = buildReport('task', options.root, options.owners, [{ task: options.task, base, tip }]);
    }

    process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : renderReport(report));
    return report.ok ? 0 : 1;
  } catch (error) {
    if (error instanceof InputError) {
      process.stderr.write(`check-change-impact-budget: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
