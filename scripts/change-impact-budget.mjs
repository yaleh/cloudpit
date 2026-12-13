#!/usr/bin/env node
// Change-impact budget: recompute, from git and a task's own `## Touches`, where a
// change actually landed. The ledger this tool produces is the one the provider /
// lifecycle / architecture change-impact tasks quote:
//
//   Touches ── the files the task declared it may write
//   Actual∩Touches ── files changed in range that the task declared
//   Work ── Actual∩Touches minus bookkeeping files (tasks/, docs/, goals/, .quay/)
//   owner-in / owner-out ── split Work by one or more owner prefixes
//   test-pins / i18n / descriptors / closed-set ── path-rule categories
//
// Every number comes from `git` and the task file. The tool never runs a suite,
// never reads the network, and never guesses: an empty Touches or an empty commit
// range is a readable error, not a zero.
//
// RANGE. By default the tip is HEAD and the base is the parent of the first commit
// that touched `tasks/<id>.md` (the task-creation parent). Commits are non-merge
// commits reachable from the tip and not from the base; merge commits are excluded
// so a change merged into the mainline is counted once. Pass `--base` / `--tip`
// explicitly to pin a historical reading (e.g. a task's implementation commit).
//
// CATEGORY RULES (path based, deliberately boring):
//   test-pin     path contains a `tests/` or `test/` segment, or a `.test.`/`.spec.` basename
//   i18n         path contains an `i18n/` or `locales/` segment
//   descriptor   path contains `descriptor` or `registry` (case-insensitive)
//   closed-set   path contains a `constants` / `closed-set` / `closedset` segment
//
// OWNER MATCHING. `--owner` is repeatable. A plain value is a repo-relative path
// prefix (`server/modules/<family>/`). A value containing `*` is a glob
// (`<surface>/**`) and, because owners name a surface rather than a root, also
// matches at any depth. With no `--owner`, every Work file is owner-out.
//
// USAGE
//   node scripts/change-impact-budget.mjs --task <id> [--root <repo>]
//        [--base <rev>] [--tip <rev>] [--owner <prefix-or-glob>]...
//        [--max-owner-out <n>] [--max-work <n>] [--json]
//
// EXIT CODES
//   0  computed, and every declared budget threshold holds
//   1  computed, but a declared threshold was exceeded (or --max-* failed)
//   2  usage / input error (missing task file, empty Touches, unknown rev,
//      base not an ancestor of tip, empty commit range)
//
// The output is deterministic: sorted lists, fixed key order, no timestamps.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const USAGE =
  'usage: node scripts/change-impact-budget.mjs --task <id> [--root <repo>] [--base <rev>] [--tip <rev>] ' +
  '[--owner <prefix-or-glob>]... [--max-owner-out <n>] [--max-work <n>] [--json]';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BOOKKEEPING_PREFIXES = ['tasks/', 'docs/', 'goals/', '.quay/'];
const EMPTY_TOUCH_ENTRIES = new Set(['', '-', '—', 'none', 'n/a', '无', '（无）', '(none)']);

const TEST_SEGMENT_RE = /(^|\/)(tests?)\//;
const TEST_BASENAME_RE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const I18N_SEGMENT_RE = /(^|\/)(i18n|locales)\//;
const DESCRIPTOR_RE = /(descriptor|registry)/i;
const CLOSED_SET_RE = /(^|\/)(constants|closed[-_]?set|closedset)(\/|\.|$)/i;

/** An input problem: always exit 2 with a one-line message on stderr. */
export class InputError extends Error {}

/**
 * @typedef {Object} BudgetOptions
 * @property {string} [task]
 * @property {string} [taskFile]
 * @property {string} [root]
 * @property {string} [base]
 * @property {string} [tip]
 * @property {string[]} [owners]
 * @property {number|null} [maxOwnerOut]
 * @property {number|null} [maxWork]
 */

/**
 * @typedef {Object} Categories
 * @property {boolean} testPin
 * @property {boolean} i18n
 * @property {boolean} descriptor
 * @property {boolean} closedSet
 */

/**
 * @typedef {Object} BudgetResult
 * @property {string|null} task
 * @property {string|null} taskFile
 * @property {string} base
 * @property {string} baseSubject
 * @property {string} tip
 * @property {string} tipSubject
 * @property {{ sha: string, subject: string }[]} commits
 * @property {string[]} touches
 * @property {string[]} actualTouches
 * @property {string[]} work
 * @property {string[]} owners
 * @property {string[]} ownerIn
 * @property {string[]} ownerOut
 * @property {string[]} testPins
 * @property {string[]} i18n
 * @property {string[]} descriptors
 * @property {string[]} closedSet
 * @property {{ touches: number, actualTouches: number, work: number, ownerIn: number, ownerOut: number, testPins: number, i18n: number, descriptors: number, closedSet: number }} counts
 * @property {{ maxOwnerOut: number|null, maxWork: number|null, ok: boolean }} budget
 */

/** True when a repo-relative path is task bookkeeping rather than work. @param {string} file */
export function isBookkeeping(file) {
  return BOOKKEEPING_PREFIXES.some((prefix) => file === prefix.slice(0, -1) || file.startsWith(prefix));
}

/** Extract the body under the task's `## Touches` heading (null when absent). @param {string} text */
export function extractTouchesSection(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^##\s+Touches\s*$/i.test(lines[i].trim())) {
      start = i + 1;
      break;
    }
  }
  if (start === -1) return null;
  const body = [];
  for (let i = start; i < lines.length; i += 1) {
    if (/^#{1,6}\s/.test(lines[i].trim())) break;
    body.push(lines[i]);
  }
  return body.join('\n');
}

/**
 * Normalize one Touches bullet to its path/glob: strip the bullet, trailing
 * annotations such as `(new)` / `(only if ...)`, and wrapping backticks.
 * @param {string} rawLine
 */
export function normalizeTouchEntry(rawLine) {
  let entry = String(rawLine).trim();
  entry = entry.replace(/^[-*]\s+/, '').trim();
  let previous;
  do {
    previous = entry;
    entry = entry.replace(/\s*\([^()]*\)\s*$/, '').trim();
  } while (entry !== previous);
  entry = entry.replace(/^`+|`+$/g, '').trim();
  return entry;
}

/** Parse a Touches section into path/glob entries (order preserved, blanks dropped). @param {string|null} section */
export function parseTouchEntries(section) {
  if (section == null) return [];
  const entries = [];
  for (const line of String(section).split(/\r?\n/)) {
    if (!/^\s*[-*]\s+/.test(line)) continue;
    const entry = normalizeTouchEntry(line);
    if (EMPTY_TOUCH_ENTRIES.has(entry.toLowerCase())) continue;
    entries.push(entry);
  }
  return entries;
}

/** @param {string} value */
function escapeRegex(value) {
  return value.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

/** Compile a `*` / `**` glob to an anchored RegExp over forward-slash paths. @param {string} pattern */
export function compileGlob(pattern) {
  let source = '';
  const value = String(pattern).replace(/\\/g, '/');
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char === '*') {
      if (value[i + 1] === '*') {
        source += '.*';
        i += 1;
      } else {
        source += '[^/]*';
      }
    } else {
      source += escapeRegex(char);
    }
  }
  return new RegExp(`^${source}$`);
}

/** True when `file` is inside a Touches entry (exact path, directory, or glob).
 * @param {string} file @param {string} entry */
export function matchesTouch(file, entry) {
  const value = String(entry).replace(/\\/g, '/').replace(/\/+$/, '');
  if (value === '') return false;
  if (value.includes('*')) return compileGlob(value).test(file);
  return file === value || file.startsWith(`${value}/`);
}

/** True when `file` is inside any declared owner surface.
 * @param {string} file @param {string[]} owners */
export function matchesOwner(file, owners) {
  return owners.some((owner) => {
    const value = String(owner).replace(/\\/g, '/');
    if (value.includes('*')) {
      // Owners name a surface, not a root: `architecture/**` matches at any depth.
      const body = value.replace(/^\/+/, '');
      const inner = compileGlob(body).source.slice(1, -1);
      return new RegExp(`^(?:.*/)?${inner}$`).test(file);
    }
    const prefix = value.replace(/\/+$/, '');
    return prefix !== '' && (file === prefix || file.startsWith(`${prefix}/`));
  });
}

/** Path-rule categories for one file. A file may land in several categories.
 * @param {string} file @returns {Categories} */
export function classifyFile(file) {
  const basename = file.slice(file.lastIndexOf('/') + 1);
  return {
    testPin: TEST_SEGMENT_RE.test(file) || TEST_BASENAME_RE.test(basename),
    i18n: I18N_SEGMENT_RE.test(file),
    descriptor: DESCRIPTOR_RE.test(file),
    closedSet: CLOSED_SET_RE.test(file),
  };
}

/** Sorted, de-duplicated list. Determinism is part of the contract (AC5). @param {string[]} values */
export function sortedUnique(values) {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** @param {string} root @param {string[]} args @returns {string} */
function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  if (result.error) throw new InputError(`cannot run git: ${result.error.message}`);
  if (result.status !== 0) {
    throw new InputError(`git ${args.join(' ')} failed: ${(result.stderr || '').trim() || `exit ${result.status}`}`);
  }
  return result.stdout;
}

/** @param {string} root @param {string} rev @returns {string} */
function resolveCommit(root, rev) {
  const result = spawnSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `${rev}^{commit}`], {
    encoding: 'utf8',
  });
  if (result.status !== 0 || !result.stdout.trim()) throw new InputError(`unknown revision: ${rev}`);
  return result.stdout.trim();
}

/** @param {string} root @param {string} sha @returns {string} */
function subject(root, sha) {
  return git(root, ['log', '-1', '--format=%s', sha]).trim();
}

/** The commit that first introduced `tasks/<id>.md` on the tip's ancestry.
 * @param {string} root @param {string} tip @param {string} task @returns {string} */
function findTaskCreation(root, tip, task) {
  const out = git(root, ['rev-list', '--reverse', tip, '--', `tasks/${task}.md`]).trim();
  const first = out.split('\n').filter(Boolean)[0];
  if (!first) throw new InputError(`task file tasks/${task}.md not found in the history of ${tip}`);
  return first;
}

/** Read and parse the task's declared Touches.
 * @param {string} root @param {string|undefined} task @param {string|undefined} taskFile @returns {string[]} */
function readTouches(root, task, taskFile) {
  const filePath = taskFile
    ? path.resolve(taskFile)
    : path.join(root, 'tasks', `${task}.md`);
  if (!fs.existsSync(filePath)) throw new InputError(`task file not found: ${filePath}`);
  const section = extractTouchesSection(fs.readFileSync(filePath, 'utf8'));
  if (section == null) throw new InputError(`task ${task ?? filePath} has no '## Touches' section`);
  const entries = parseTouchEntries(section);
  if (entries.length === 0) throw new InputError(`task ${task ?? filePath} declares an empty '## Touches' section`);
  return entries;
}

/**
 * Compute the budget ledger.
 *
 * @param {{
 *   task?: string, taskFile?: string, root?: string,
 *   base?: string, tip?: string, owners?: string[],
 *   maxOwnerOut?: number|null, maxWork?: number|null,
 * }} options
 * @returns {BudgetResult}
 */
export function computeBudget(options) {
  const root = path.resolve(options.root ?? DEFAULT_ROOT);
  if (!options.task && !options.taskFile) throw new InputError('either --task or --task-file is required');
  const touches = readTouches(root, options.task, options.taskFile);

  const tipRev = options.tip ?? 'HEAD';
  const tip = resolveCommit(root, tipRev);
  let baseRev = options.base;
  if (!baseRev) {
    if (!options.task) throw new InputError('--base is required when --task-file is used');
    const created = findTaskCreation(root, tip, options.task);
    const parent = spawnSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `${created}^`], {
      encoding: 'utf8',
    });
    if (parent.status !== 0 || !parent.stdout.trim()) {
      throw new InputError(`task creation commit ${created} has no parent; pass --base explicitly`);
    }
    baseRev = parent.stdout.trim();
  }
  const base = resolveCommit(root, baseRev);

  if (base !== tip) {
    const ancestor = spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', base, tip]);
    if (ancestor.status !== 0) throw new InputError(`base ${baseRev} is not an ancestor of tip ${tipRev}`);
  }

  const commitShas = git(root, ['rev-list', '--no-merges', `${base}..${tip}`])
    .split('\n')
    .filter(Boolean);
  if (commitShas.length === 0) {
    throw new InputError(`no non-merge commits in range ${baseRev}..${tipRev}`);
  }

  const changed = [];
  for (const sha of commitShas) {
    const files = git(root, ['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', sha])
      .split('\n')
      .filter(Boolean);
    changed.push(...files);
  }

  const actualTouches = sortedUnique(changed.filter((file) => touches.some((entry) => matchesTouch(file, entry))));
  const work = actualTouches.filter((file) => !isBookkeeping(file));
  const owners = options.owners ?? [];
  const ownerIn = work.filter((file) => matchesOwner(file, owners));
  const ownerOut = work.filter((file) => !matchesOwner(file, owners));

  const testPins = work.filter((file) => classifyFile(file).testPin);
  const i18n = work.filter((file) => classifyFile(file).i18n);
  const descriptors = work.filter((file) => classifyFile(file).descriptor);
  const closedSet = work.filter((file) => classifyFile(file).closedSet);

  const budget = {
    maxOwnerOut: options.maxOwnerOut ?? null,
    maxWork: options.maxWork ?? null,
    ok: true,
  };
  if (budget.maxOwnerOut != null && ownerOut.length > budget.maxOwnerOut) budget.ok = false;
  if (budget.maxWork != null && work.length > budget.maxWork) budget.ok = false;

  return {
    task: options.task ?? null,
    taskFile: options.taskFile ?? null,
    base,
    baseSubject: subject(root, base),
    tip,
    tipSubject: subject(root, tip),
    commits: commitShas.map((sha) => ({ sha, subject: subject(root, sha) })),
    touches,
    actualTouches,
    work,
    owners,
    ownerIn,
    ownerOut,
    testPins,
    i18n,
    descriptors,
    closedSet,
    counts: {
      touches: touches.length,
      actualTouches: actualTouches.length,
      work: work.length,
      ownerIn: ownerIn.length,
      ownerOut: ownerOut.length,
      testPins: testPins.length,
      i18n: i18n.length,
      descriptors: descriptors.length,
      closedSet: closedSet.length,
    },
    budget,
  };
}

/** @param {string} file @param {BudgetResult} result @returns {string} */
function annotation(file, result) {
  const tags = [];
  tags.push(result.ownerIn.includes(file) ? 'owner-in' : 'owner-out');
  const category = classifyFile(file);
  if (category.testPin) tags.push('test-pin');
  if (category.i18n) tags.push('i18n');
  if (category.descriptor) tags.push('descriptor');
  if (category.closedSet) tags.push('closed-set');
  return tags.join(', ');
}

/** Render the human table. Field order and sorting are stable. @param {BudgetResult} result */
export function renderTable(result) {
  const lines = [];
  lines.push(`task: ${result.task ?? result.taskFile}`);
  lines.push(`base: ${result.base} (${result.baseSubject})`);
  lines.push(`tip: ${result.tip} (${result.tipSubject})`);
  lines.push(`commits: ${result.commits.length} non-merge commit(s)`);
  lines.push(`touches: ${result.counts.touches}`);
  lines.push(`actual∩touches: ${result.counts.actualTouches}`);
  lines.push(`work: ${result.counts.work}`);
  lines.push(`owners: ${result.owners.length ? result.owners.join(', ') : '(none declared; every Work file is owner-out)'}`);
  lines.push(`owner-in: ${result.counts.ownerIn}`);
  lines.push(`owner-out: ${result.counts.ownerOut}`);
  lines.push(`test-pins: ${result.counts.testPins}`);
  lines.push(`i18n: ${result.counts.i18n}`);
  lines.push(`descriptor: ${result.counts.descriptors}`);
  lines.push(`closed-set: ${result.counts.closedSet}`);
  const thresholds = [];
  if (result.budget.maxOwnerOut != null) thresholds.push(`owner-out ≤ ${result.budget.maxOwnerOut}`);
  if (result.budget.maxWork != null) thresholds.push(`work ≤ ${result.budget.maxWork}`);
  lines.push(
    thresholds.length
      ? `budget: ${thresholds.join(', ')} → ${result.budget.ok ? 'OK' : 'EXCEEDED'}`
      : 'budget: no threshold declared',
  );
  lines.push('');
  lines.push('work files (repo-relative, sorted):');
  if (result.work.length === 0) {
    lines.push('  (none)');
  } else {
    for (const file of result.work) lines.push(`  ${file}  [${annotation(file, result)}]`);
  }
  return `${lines.join('\n')}\n`;
}

/** Machine-readable ledger: same numbers as the table, fixed key order. @param {BudgetResult} result */
export function toJsonObject(result) {
  return {
    task: result.task,
    taskFile: result.taskFile,
    base: result.base,
    baseSubject: result.baseSubject,
    tip: result.tip,
    tipSubject: result.tipSubject,
    commits: result.commits,
    touches: result.touches,
    actualTouches: result.actualTouches,
    work: result.work,
    owners: result.owners,
    ownerIn: result.ownerIn,
    ownerOut: result.ownerOut,
    testPins: result.testPins,
    i18n: result.i18n,
    descriptors: result.descriptors,
    closedSet: result.closedSet,
    counts: result.counts,
    budget: result.budget,
  };
}

/** @param {string} value @param {string} flag @returns {number} */
function parseNumber(value, flag) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new InputError(`${flag} expects a non-negative integer, got ${value}`);
  return parsed;
}

/** Parse the CLI into options. Exported for the unit tests.
 * @param {string[]} argv
 * @returns {BudgetOptions & { json: boolean, help?: boolean }} */
export function parseArgs(argv) {
  /** @type {BudgetOptions & { json: boolean, help?: boolean }} */
  const options = { owners: [], maxOwnerOut: null, maxWork: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value == null || value.startsWith('--')) throw new InputError(`${arg} expects a value`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--task':
        options.task = next();
        break;
      case '--task-file':
        options.taskFile = next();
        break;
      case '--root':
        options.root = next();
        break;
      case '--base':
        options.base = next();
        break;
      case '--tip':
        options.tip = next();
        break;
      case '--owner':
        options.owners = [...(options.owners ?? []), next()];
        break;
      case '--max-owner-out':
        options.maxOwnerOut = parseNumber(next(), arg);
        break;
      case '--max-work':
        options.maxWork = parseNumber(next(), arg);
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

/** @param {string[]} argv @returns {number} */
function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
    if (options.help) {
      process.stdout.write(`${USAGE}\n`);
      return 0;
    }
    if (!options.task && !options.taskFile) throw new InputError(USAGE);
    const result = computeBudget(options);
    process.stdout.write(options.json ? `${JSON.stringify(toJsonObject(result), null, 2)}\n` : renderTable(result));
    return result.budget.ok ? 0 : 1;
  } catch (error) {
    if (error instanceof InputError) {
      process.stderr.write(`change-impact-budget: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
