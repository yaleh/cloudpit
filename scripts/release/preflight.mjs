#!/usr/bin/env node
/**
 * Release preflight for the fork release pipeline (`yaleh/cloudpit`).
 *
 * WHY THIS EXISTS. The v3.3.0/v3.3.2 releases exposed a set of checks that were done by hand and
 * went wrong in exactly the ways a mechanical gate catches:
 *
 *   - `.github/workflows/release.yml`'s `increment` default still named the LAST released version,
 *     so a workflow-dispatch run without editing the field would re-release an old tag;
 *   - `docs/operations/cloudpit-v<target>-release-notes.md` was missing or claimed "no data
 *     migration" while the release carried a new migration;
 *   - `git push yaleh develop` silently pushed nothing because the checkout was on another branch.
 *
 * This tool is a READER, not a release step: it never pushes, tags, publishes or rewrites a file.
 * It evaluates each assertion independently, names the failing reading, and — only when every
 * assertion passes — prints the two exact commands the release needs.
 *
 * USAGE
 *   node scripts/release/preflight.mjs --target <x.y.z> [options]
 *
 *   --target <x.y.z>      release version being prepared (required)
 *   --branch <name>       expected current branch (default: develop; the override is for a
 *                         release-branch flow — it only relaxes the branch NAME, not the
 *                         HEAD == local develop == <remote>/develop identity)
 *   --remote <name>       release remote (default: yaleh)
 *   --repo <owner/name>   GitHub repository for the dispatch command (default: yaleh/cloudpit)
 *   --tag-prefix <p>      release tag prefix (default: v)
 *   --root <dir>          repository root to inspect (default: this script's repository)
 *   --json                machine-readable result
 *   --help
 *
 * EXIT CODES
 *   0  every assertion passes; the push/dispatch commands were printed
 *   1  one or more assertions failed (each is named on its own line)
 *   2  usage error
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse as parseYaml } from 'yaml';

const SCRIPT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The branch a release is cut from. */
export const DEFAULT_BRANCH = 'develop';
/** The fork remote release-it pushes to. */
export const DEFAULT_REMOTE = 'yaleh';
/** The GitHub repository the release workflow lives in. */
export const DEFAULT_REPO = 'yaleh/cloudpit';
/** Release tags are `v<version>`. */
export const DEFAULT_TAG_PREFIX = 'v';

/** Paths whose changes since the previous tag require a migration statement in the notes. */
export const MIGRATION_PATHS = ['migrations', 'server/modules/database'];
/** A release note must state a migration when one of {@link MIGRATION_PATHS} changed. */
export const MIGRATION_WORD_RE = /\b(?:migrat(?:e|es|ed|ing|ion|ions)|schema)\b/i;
/** The phrase v3.3.0 shipped while carrying a migration; it is forbidden when one exists. */
export const FORBIDDEN_NO_MIGRATION_RE = /no\s+data\s+migration/i;

/** @typedef {{ id: string, ok: boolean, detail: string, fix?: string }} Check */
/** @typedef {{ push: string, dispatch: string }} PreflightCommands */
/** @typedef {{ root: string, target: string, branch: string | null, remote: string, repo: string, tagPrefix: string, env: NodeJS.ProcessEnv, gates?: boolean }} PreflightOptions */
/** @typedef {{ ok: boolean, target: string, root: string, checks: Check[], commands: PreflightCommands | null }} PreflightResult */
/** @typedef {{ status: number | null, stdout: string, stderr: string }} CommandResult */

/**
 * Runs a git command in `root` without a shell.
 *
 * @param {string} root
 * @param {string[]} args
 * @returns {CommandResult}
 */
function git(root, args) {
  return run('git', ['-C', root, ...args], root, process.env, 60_000);
}

/**
 * Runs a child process and captures both streams. No shell: every argument stays one argv entry.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @param {number} timeout
 * @returns {CommandResult}
 */
function run(command, args, cwd, env, timeout) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout });
  return {
    status: result.status,
    stdout: String(result.stdout ?? '').trim(),
    stderr: String(result.stderr ?? '').trim(),
  };
}

/**
 * Reads a file, returning null when it does not exist (a reading, not an exception).
 *
 * @param {string} file
 * @returns {string | null}
 */
function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * @param {string} id
 * @param {string} detail
 * @returns {Check}
 */
function ok(id, detail) {
  return { id, ok: true, detail };
}

/**
 * @param {string} id
 * @param {string} detail
 * @param {string} [fix]
 * @returns {Check}
 */
function fail(id, detail, fix) {
  return { id, ok: false, detail, ...(fix ? { fix } : {}) };
}

/** @param {string} root @param {string} ref @returns {string | null} */
function revParse(root, ref) {
  const result = git(root, ['rev-parse', '--verify', '--quiet', ref]);
  return result.status === 0 && result.stdout ? result.stdout : null;
}

/**
 * The current branch must be the release branch (or the explicit override).
 *
 * @param {PreflightOptions} options
 * @returns {Check}
 */
export function checkBranch(options) {
  const id = 'branch';
  const current = git(options.root, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout || '(detached HEAD)';
  const expected = options.branch ?? DEFAULT_BRANCH;
  if (current === expected) {
    return ok(id, `current=${current} expected=${expected}`);
  }
  const how = options.branch
    ? `--branch override names ${expected}`
    : `default is ${DEFAULT_BRANCH}; pass --branch ${current} only for an explicit release-branch flow`;
  return fail(
    id,
    `current branch ${current} != ${expected} (${how})`,
    `git switch ${expected}`,
  );
}

/**
 * HEAD, local develop and <remote>/develop must be the same commit: a push of HEAD:develop is a
 * no-op whenever the checkout is on any other ref or the local branch is behind the remote.
 *
 * @param {PreflightOptions} options
 * @returns {Check}
 */
export function checkHeadIdentity(options) {
  const id = 'head-identity';
  const head = revParse(options.root, 'HEAD');
  const local = revParse(options.root, `refs/heads/${DEFAULT_BRANCH}`);
  const remote = revParse(options.root, `refs/remotes/${options.remote}/${DEFAULT_BRANCH}`);
  const readings = [
    `HEAD=${head ?? 'missing'}`,
    `develop=${local ?? 'missing'}`,
    `${options.remote}/develop=${remote ?? 'missing'}`,
  ].join(' ');
  if (head && local && remote && head === local && local === remote) {
    return ok(id, readings);
  }
  const missing = !local
    ? `local ${DEFAULT_BRANCH} is missing`
    : !remote
      ? `${options.remote}/${DEFAULT_BRANCH} is missing (fetch ${options.remote})`
      : 'the three refs are not the same commit';
  return fail(id, `${readings} — ${missing}`, `git fetch ${options.remote} && git switch ${DEFAULT_BRANCH} && git merge --ff-only ${options.remote}/${DEFAULT_BRANCH}`);
}

/**
 * `NEW_VERSION` in the distribution checker is the release the post-release verification reads;
 * it must name the release being prepared.
 *
 * @param {PreflightOptions} options
 * @returns {Check}
 */
export function checkDistributionVersion(options) {
  const id = 'distribution-version';
  const file = 'scripts/cloudpit-distribution-check.mjs';
  const text = readText(path.join(options.root, file));
  if (text === null) {
    return fail(id, `${file} is missing`, `restore ${file}`);
  }
  const match = /export\s+const\s+NEW_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(text);
  if (!match) {
    return fail(id, `${file} has no NEW_VERSION literal`, `add: export const NEW_VERSION = '${options.target}';`);
  }
  if (match[1] !== options.target) {
    return fail(
      id,
      `NEW_VERSION=${match[1]} target=${options.target}`,
      `set NEW_VERSION in ${file} to '${options.target}'`,
    );
  }
  return ok(id, `NEW_VERSION=${match[1]} target=${options.target}`);
}

/**
 * The workflow-dispatch default is what an operator gets without editing the field; a stale
 * default re-releases an old version.
 *
 * @param {PreflightOptions} options
 * @returns {Check}
 */
export function checkWorkflowIncrement(options) {
  const id = 'workflow-increment';
  const file = '.github/workflows/release.yml';
  const text = readText(path.join(options.root, file));
  if (text === null) {
    return fail(id, `${file} is missing`, `restore ${file}`);
  }
  /** @type {any} */
  let doc;
  try {
    doc = parseYaml(text);
  } catch (error) {
    return fail(id, `${file} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  const raw = doc?.on?.workflow_dispatch?.inputs?.increment?.default;
  const value = raw === undefined || raw === null ? null : String(raw);
  if (value === null) {
    return fail(id, `${file} has no on.workflow_dispatch.inputs.increment.default`, `add the input default '${options.target}'`);
  }
  if (value !== options.target) {
    return fail(
      id,
      `increment.default=${value} target=${options.target}`,
      `set on.workflow_dispatch.inputs.increment.default to '${options.target}'`,
    );
  }
  return ok(id, `increment.default=${value} target=${options.target}`);
}

/** @param {PreflightOptions} options @returns {string} */
export function releaseNotesPath(options) {
  return `docs/operations/cloudpit-v${options.target}-release-notes.md`;
}

/**
 * Every release carries a hand-written notes document; the notes are the release's own record.
 *
 * @param {PreflightOptions} options
 * @returns {Check}
 */
export function checkReleaseNotes(options) {
  const id = 'release-notes';
  const file = releaseNotesPath(options);
  if (!existsSync(path.join(options.root, file))) {
    return fail(id, `${file} is missing`, `write ${file}`);
  }
  const text = readText(path.join(options.root, file)) ?? '';
  return ok(id, `${file} exists bytes=${Buffer.byteLength(text)}`);
}

/**
 * When a migration or schema path changed since the previous tag, the notes must say so and must
 * not repeat the v3.3.0 false statement.
 *
 * @param {PreflightOptions} options
 * @returns {Check}
 */
export function checkMigrationStatement(options) {
  const id = 'migration-statement';
  const previous = git(options.root, ['describe', '--tags', '--abbrev=0', 'HEAD']);
  if (previous.status !== 0 || !previous.stdout) {
    return fail(id, 'no previous tag reachable from HEAD (cannot bound the migration diff)', 'create the previous release tag or fetch tags');
  }
  const diff = git(options.root, [
    'diff',
    '--name-only',
    `${previous.stdout}..HEAD`,
    '--',
    ...MIGRATION_PATHS,
  ]);
  if (diff.status !== 0) {
    return fail(id, `git diff ${previous.stdout}..HEAD failed: ${diff.stderr}`);
  }
  const changed = diff.stdout.split('\n').filter(Boolean);
  if (changed.length === 0) {
    return ok(id, `no migration-path changes since ${previous.stdout}`);
  }
  const file = releaseNotesPath(options);
  const notes = readText(path.join(options.root, file)) ?? '';
  const problems = [];
  if (FORBIDDEN_NO_MIGRATION_RE.test(notes)) {
    problems.push('notes contain "no data migration"');
  }
  if (!MIGRATION_WORD_RE.test(notes)) {
    problems.push('notes do not mention migration/schema');
  }
  const summary = `changed=${changed.length} files since ${previous.stdout} (${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', …' : ''})`;
  if (problems.length > 0) {
    return fail(id, `${summary}; ${problems.join('; ')}`, `state the migration in ${file}`);
  }
  return ok(id, `${summary}; notes state a migration`);
}

/**
 * The release tag must not already exist; a re-run would fail after the tag is cut.
 *
 * @param {PreflightOptions} options
 * @returns {Check}
 */
export function checkTagAbsent(options) {
  const id = 'tag-absent';
  const tag = `${options.tagPrefix}${options.target}`;
  const result = git(options.root, ['tag', '--list', tag]);
  if (result.status !== 0) {
    return fail(id, `git tag --list ${tag} failed: ${result.stderr}`);
  }
  if (result.stdout === tag) {
    return fail(id, `tag ${tag} already exists`, `choose a new target version (existing tag ${tag})`);
  }
  return ok(id, `tag ${tag} does not exist`);
}

/**
 * Runs one of the repository's own gates and folds its exit code into the verdict.
 *
 * @param {string} id
 * @param {string} label
 * @param {string} command
 * @param {string[]} args
 * @param {PreflightOptions} options
 * @returns {Check}
 */
export function runGateCheck(id, label, command, args, options) {
  if (options.gates === false) {
    return ok(id, `${label}: skipped by --no-gates`);
  }
  const result = run(command, args, options.root, options.env, 300_000);
  const tail = result.stderr.split('\n').filter(Boolean).slice(-1)[0] ?? result.stdout.split('\n').filter(Boolean).slice(-1)[0] ?? '';
  if (result.status === 0) {
    return ok(id, `${label}: exit=0`);
  }
  const reason = result.status === null ? 'did not run' : `exit=${result.status}`;
  return fail(id, `${label}: ${reason}${tail ? ` — ${tail}` : ''}`, `make \`${label}\` pass`);
}

/**
 * Evaluates every assertion. Each check reads independently; gates run last but never short-circuit.
 *
 * @param {PreflightOptions} options
 * @returns {PreflightResult}
 */
export function evaluatePreflight(options) {
  /** @type {Check[]} */
  const checks = [
    checkBranch(options),
    checkHeadIdentity(options),
    checkDistributionVersion(options),
    checkWorkflowIncrement(options),
    checkReleaseNotes(options),
    checkMigrationStatement(options),
    checkTagAbsent(options),
    runGateCheck('docs-check', 'npm run docs:check', 'npm', ['run', 'docs:check'], options),
    runGateCheck(
      'sync-version',
      'node scripts/docs/sync-version.mjs --check',
      process.execPath,
      ['scripts/docs/sync-version.mjs', '--check'],
      options,
    ),
  ];
  const okAll = checks.every((check) => check.ok);
  const commands = okAll
    ? {
        push: `git push ${options.remote} HEAD:${DEFAULT_BRANCH}`,
        dispatch: `gh workflow run release.yml --repo ${options.repo} --ref ${DEFAULT_BRANCH} -f increment=${options.target}`,
      }
    : null;
  return { ok: okAll, target: options.target, root: options.root, checks, commands };
}

/**
 * @param {string[]} [argv]
 * @returns {{ help: boolean, json: boolean, error: string | null, options: PreflightOptions | null }}
 */
export function parseArgs(argv = process.argv.slice(2)) {
  /** @type {{ help: boolean, json: boolean, error: string | null, root: string, target: string | null, branch: string | null, remote: string, repo: string, tagPrefix: string, gates: boolean }} state */
  const state = {
    help: false,
    json: false,
    error: null,
    root: SCRIPT_REPO_ROOT,
    target: null,
    branch: null,
    remote: DEFAULT_REMOTE,
    repo: DEFAULT_REPO,
    tagPrefix: DEFAULT_TAG_PREFIX,
    gates: true,
  };
  /** @type {Record<string, (value: string) => void>} */
  const valueFlags = {
    '--root': (value) => { state.root = path.resolve(value); },
    '--target': (value) => { state.target = value; },
    '--branch': (value) => { state.branch = value; },
    '--remote': (value) => { state.remote = value; },
    '--repo': (value) => { state.repo = value; },
    '--tag-prefix': (value) => { state.tagPrefix = value; },
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      state.help = true;
    } else if (arg === '--json') {
      state.json = true;
    } else if (arg === '--no-gates') {
      state.gates = false;
    } else if (Object.hasOwn(valueFlags, arg)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        state.error = `${arg} needs a value`;
        break;
      }
      valueFlags[arg](value);
      index += 1;
    } else {
      state.error = `unknown argument: ${arg}`;
      break;
    }
  }
  if (state.error === null && !state.help) {
    if (state.target === null) {
      state.error = '--target <x.y.z> is required';
    } else if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(state.target)) {
      state.error = `--target must look like x.y.z, got ${state.target}`;
    }
  }
  return {
    help: state.help,
    json: state.json,
    error: state.error,
    options: state.error === null && !state.help
      ? {
          root: state.root,
          target: /** @type {string} */ (state.target),
          branch: state.branch,
          remote: state.remote,
          repo: state.repo,
          tagPrefix: state.tagPrefix,
          env: process.env,
          gates: state.gates,
        }
      : null,
  };
}

/** @returns {string} */
export function usage() {
  return [
    'usage: node scripts/release/preflight.mjs --target <x.y.z> [options]',
    '',
    '  --target <x.y.z>      release version being prepared (required)',
    `  --branch <name>       expected current branch (default: ${DEFAULT_BRANCH})`,
    `  --remote <name>       release remote (default: ${DEFAULT_REMOTE})`,
    `  --repo <owner/name>   repository for the dispatch command (default: ${DEFAULT_REPO})`,
    `  --tag-prefix <p>      release tag prefix (default: ${DEFAULT_TAG_PREFIX})`,
    '  --root <dir>          repository root to inspect (default: this script\'s repository)',
    '  --no-gates            skip npm run docs:check and sync-version --check (diagnostics only)',
    '  --json                machine-readable result',
    '  --help',
    '',
    'exit 0 = all assertions pass; 1 = failures; 2 = usage error',
  ].join('\n');
}

/**
 * @param {string[]} [argv]
 * @returns {PreflightResult | { error: string }}
 */
export function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.help || parsed.error !== null || parsed.options === null) {
    return { error: parsed.error ?? 'help' };
  }
  return evaluatePreflight(parsed.options);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === path.resolve(fileURLToPath(import.meta.url))) {
  const parsed = parseArgs();
  if (parsed.help) {
    console.log(usage());
    process.exitCode = 0;
  } else if (parsed.error !== null || parsed.options === null) {
    console.error(`[preflight] ${parsed.error ?? 'invalid arguments'}`);
    console.error(usage());
    process.exitCode = 2;
  } else {
    const result = evaluatePreflight(parsed.options);
    if (parsed.json) {
      console.log(JSON.stringify({
        ok: result.ok,
        target: result.target,
        checks: result.checks,
        commands: result.commands,
      }, null, 2));
    } else {
      const failures = result.checks.filter((check) => !check.ok).length;
      console.log(`preflight: target=${result.target} checks=${result.checks.length} failures=${failures}`);
      for (const check of result.checks) {
        console.log(`[preflight] ${check.ok ? 'ok  ' : 'FAIL'} ${check.id}: ${check.detail}`);
        if (!check.ok && check.fix) console.log(`[preflight]      fix: ${check.fix}`);
      }
      if (result.commands) {
        console.log(`push:     ${result.commands.push}`);
        console.log(`dispatch: ${result.commands.dispatch}`);
      }
    }
    process.exitCode = result.ok ? 0 : 1;
  }
}
