#!/usr/bin/env node
// Verifies that a task carrying a top-level `goal_ac` is routed to its goal branch
// (`goal/<goal>`) by the worker driver — not silently back to `develop`.
//
// WHY. GOAL-057's rollout depends on the task -> AC -> GOAL chain actually reaching the
// dispatcher's merge-target computation. A probe task is only useful if a *different* process
// (the driver) records where it meant to land the task; the task's own narrative cannot prove
// that. So this tool reads the two independent observations and refuses to launder a `develop`
// routing into a pass:
//
//   1. `<main-root>/.quay/worker-round.jsonl` — the driver's own round records. The most recent
//      record whose `merge_targets` names the task must say `goal/<goal>`.
//   2. `<evidence>` — the probe's evidence file must carry a `mergeTarget=goal/<goal>` line.
//
// With `--require-landed` it additionally walks git: the commit that introduced the evidence file
// must be an ancestor of `goal/<goal>` and NOT an ancestor of `develop`. That is the difference
// between "the file exists" and "the task was actually routed to and landed on the goal branch".
//
// It is READ-ONLY: it never writes, merges, or rewrites any observation.
//
// Exit codes:
//   0  pass    — both observations agree with the expected target (and landing holds, if asked)
//   1  fail    — a mismatch, a missing observation, or a landing violation; reasons on stderr
//   2  usage   — bad arguments
//
// USAGE
//   node scripts/verify-goal-branch-routing.mjs --goal <GOAL-ID> --task <task-id>
//        [--evidence <path>] [--main-root <path>] [--require-landed] [--json]
//   --goal           goal id without the `goal/` prefix (e.g. GOAL-057); required
//   --task           task id to look up in the driver's merge_targets; required
//   --evidence       evidence markdown (default: docs/evidence/goal-branch-routing-probe.md)
//   --main-root      main checkout holding .quay/worker-round.jsonl
//                    (default: the first entry of `git worktree list --porcelain`)
//   --require-landed assert the evidence commit is on goal/<goal> and not on develop
//   --json           one JSON document on stdout
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = [
  'usage: node scripts/verify-goal-branch-routing.mjs --goal <GOAL-ID> --task <task-id>',
  '         [--evidence <path>] [--main-root <path>] [--require-landed] [--json]',
].join('\n');

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_EVIDENCE = path.join('docs', 'evidence', 'goal-branch-routing-probe.md');
const DEVELOP_BRANCH = 'develop';
// worker-round.jsonl is large (hundreds of MB in practice); only the tail can contain this
// round's record, and reading the whole file would make a per-task probe needlessly expensive.
const TAIL_BYTES = 4 * 1024 * 1024;

/**
 * @typedef {{
 *   goal: string,
 *   task: string,
 *   evidence: string,
 *   mainRoot: string | null,
 *   requireLanded: boolean,
 *   json: boolean,
 * }} Options
 */

/**
 * Parses the argv this tool accepts.
 *
 * @param {string[]} argv
 * @returns {Options}
 */
function parseArgs(argv) {
  /** @type {Options} */
  const options = {
    goal: '',
    task: '',
    evidence: path.resolve(SCRIPT_ROOT, DEFAULT_EVIDENCE),
    mainRoot: null,
    requireLanded: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--require-landed') {
      options.requireLanded = true;
      continue;
    }
    if (arg === '--goal' || arg === '--task' || arg === '--evidence' || arg === '--main-root') {
      const next = argv.at(i + 1);
      if (next === undefined || next === '') {
        throw new Error(`missing value for ${arg}\n${USAGE}`);
      }
      i += 1;
      if (arg === '--goal') options.goal = next;
      else if (arg === '--task') options.task = next;
      else if (arg === '--evidence') options.evidence = path.resolve(next);
      else options.mainRoot = path.resolve(next);
      continue;
    }
    throw new Error(`unknown argument: ${arg}\n${USAGE}`);
  }
  if (options.goal === '') throw new Error(`missing required --goal\n${USAGE}`);
  if (options.task === '') throw new Error(`missing required --task\n${USAGE}`);
  if (options.goal.startsWith('goal/')) options.goal = options.goal.slice('goal/'.length);
  return options;
}

/**
 * The main checkout is the first worktree `git worktree list --porcelain` reports; linked
 * worktrees (this probe's own tree) come after it. Detection runs from the invocation directory
 * (`process.cwd()`), so the default works whether the probe is run from the main checkout or from
 * a linked task worktree — both share one repository and therefore report the same first entry.
 *
 * @returns {string | null}
 */
function detectMainRoot() {
  const result = spawnSync('git', ['worktree', 'list', '--porcelain'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  if (result.status !== 0 || typeof result.stdout !== 'string') return null;
  for (const line of result.stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      const candidate = line.slice('worktree '.length).trim();
      if (candidate !== '') return candidate;
    }
  }
  return null;
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {string} file
 * @returns {fs.Stats | null}
 */
function statOrNull(file) {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

/**
 * Reads at most the last {@link TAIL_BYTES} bytes of a file, without loading the whole file.
 *
 * @param {string} file
 * @param {number} size
 * @returns {string}
 */
function readTail(file, size) {
  const start = Math.max(0, size - TAIL_BYTES);
  const length = size - start;
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buffer, 0, length, start);
  } finally {
    fs.closeSync(fd);
  }
  return buffer.toString('utf8');
}

/**
 * @typedef {{
 *   mergeTarget: string | null,
 *   round: number | string | null,
 *   ts: string | null,
 *   scannedLines: number,
 *   error: string | null,
 * }} WorkerRoundReading
 */

/**
 * Finds the most recent driver round that recorded a merge target for this task. A later record
 * overrides an earlier one, so a routing that changed to `develop` cannot pass on the strength of
 * an older `goal/...` round.
 *
 * @param {string} file
 * @param {string} task
 * @returns {WorkerRoundReading}
 */
function readWorkerRound(file, task) {
  const stats = statOrNull(file);
  if (stats === null) {
    return {
      mergeTarget: null,
      round: null,
      ts: null,
      scannedLines: 0,
      error: `worker-round: file not found: ${file}`,
    };
  }
  let text;
  try {
    text = readTail(file, stats.size);
  } catch (error) {
    return {
      mergeTarget: null,
      round: null,
      ts: null,
      scannedLines: 0,
      error: `worker-round: unreadable: ${messageOf(error)}`,
    };
  }
  const lines = text.split('\n');
  // The first line is a partial record whenever the tail window did not start on a boundary.
  if (stats.size > TAIL_BYTES) lines.shift();
  let scannedLines = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line === '') continue;
    scannedLines += 1;
    /** @type {unknown} */
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const record = /** @type {Record<string, unknown>} */ (parsed);
    const targets = record.merge_targets;
    if (targets === null || typeof targets !== 'object' || Array.isArray(targets)) continue;
    if (!Object.prototype.hasOwnProperty.call(targets, task)) continue;
    const target = (/** @type {Record<string, unknown>} */ (targets))[task];
    if (typeof target !== 'string' || target === '') {
      return {
        mergeTarget: null,
        round: scalarOrNull(record.round),
        ts: stringOrNull(record.ts),
        scannedLines,
        error: `worker-round: merge_targets["${task}"] is not a string in the most recent record`,
      };
    }
    return {
      mergeTarget: target,
      round: scalarOrNull(record.round),
      ts: stringOrNull(record.ts),
      scannedLines,
      error: null,
    };
  }
  return {
    mergeTarget: null,
    round: null,
    ts: null,
    scannedLines,
    error: `worker-round: no dispatch record with merge_targets["${task}"] in the last ${TAIL_BYTES} bytes of ${file}`,
  };
}

/**
 * @param {unknown} value
 * @returns {number | string | null}
 */
function scalarOrNull(value) {
  if (typeof value === 'number' || typeof value === 'string') return value;
  return null;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function stringOrNull(value) {
  return typeof value === 'string' ? value : null;
}

/**
 * @typedef {{
 *   mergeTarget: string | null,
 *   line: string | null,
 *   error: string | null,
 * }} EvidenceReading
 */

/**
 * @param {string} file
 * @returns {EvidenceReading}
 */
function readEvidence(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return {
      mergeTarget: null,
      line: null,
      error: `evidence: file missing or unreadable: ${file} (${messageOf(error)})`,
    };
  }
  for (const raw of text.split('\n')) {
    const match = /^\s*[-*]?\s*mergeTarget\s*[=:]\s*(\S+)\s*$/.exec(raw);
    if (match !== null) {
      return { mergeTarget: match[1], line: raw.trim(), error: null };
    }
  }
  return {
    mergeTarget: null,
    line: null,
    error: `evidence: no "mergeTarget=..." line in ${file}`,
  };
}

/**
 * @param {string} repoRoot
 * @param {string} sha
 * @param {string} ref
 * @returns {boolean | null} true/false, or null when git could not answer
 */
function isAncestor(repoRoot, sha, ref) {
  const result = spawnSync('git', ['-C', repoRoot, 'merge-base', '--is-ancestor', sha, ref], {
    encoding: 'utf8',
  });
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  return null;
}

/**
 * @typedef {{
 *   evidencePath: string,
 *   commit: string | null,
 *   onGoal: boolean | null,
 *   onDevelop: boolean | null,
 *   error: string | null,
 * }} LandingReading
 */

/**
 * Resolves the git worktree root that carries the evidence file. The evidence lives in a linked
 * task worktree (`git worktree add`), not in the main checkout, so the repository root must be
 * derived from the file itself rather than assumed to be `--main-root`. Linked worktrees share
 * the object database and refs with the main checkout, so `goal/<goal>` and `develop` both resolve
 * from here.
 *
 * @param {string} evidenceFile absolute path to the evidence file
 * @returns {string | null} the worktree root containing the file, or null when git cannot answer
 */
function resolveEvidenceRoot(evidenceFile) {
  const result = spawnSync('git', ['-C', path.dirname(evidenceFile), 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  });
  if (result.status !== 0 || typeof result.stdout !== 'string') return null;
  const root = result.stdout.trim();
  return root === '' ? null : root;
}

/**
 * The landing observation: the commit that carries the evidence file on the goal branch must not
 * also be reachable from develop. The commit is read from the goal branch's history for the file
 * (not from the task branch's HEAD): the evidence file already landed on `goal/<goal>` in an
 * earlier round, while the task branch merely appends the landing readings on top, so HEAD's log
 * would point at a commit that has not landed yet. Reading `goal/<goal>` reports the actual landing
 * commit and makes the check reproducible before and after the ff-merge.
 *
 * @param {string} evidenceFile absolute path to the evidence file
 * @param {string} goalBranch e.g. goal/GOAL-057
 * @returns {LandingReading}
 */
function readLanding(evidenceFile, goalBranch) {
  const repoRoot = resolveEvidenceRoot(evidenceFile);
  /** @type {LandingReading} */
  const reading = {
    evidencePath: evidenceFile,
    commit: null,
    onGoal: null,
    onDevelop: null,
    error: null,
  };
  if (repoRoot === null) {
    reading.error = `landing: evidence ${evidenceFile} is not inside a git repository`;
    return reading;
  }
  const evidencePath = path.relative(repoRoot, path.resolve(evidenceFile));
  reading.evidencePath = evidencePath;
  if (evidencePath === '' || evidencePath.startsWith('..') || path.isAbsolute(evidencePath)) {
    reading.error = `landing: evidence ${evidenceFile} is outside the repository ${repoRoot}`;
    return reading;
  }
  const log = spawnSync(
    'git',
    ['-C', repoRoot, 'log', '-1', '--format=%H', goalBranch, '--', evidencePath],
    { encoding: 'utf8' },
  );
  if (log.status !== 0) {
    reading.error = `landing: git log failed in ${repoRoot}: ${log.stderr.trim()}`;
    return reading;
  }
  const commit = log.stdout.trim();
  if (commit === '') {
    reading.error = `landing: no commit on ${goalBranch} carries ${evidencePath}`;
    return reading;
  }
  reading.commit = commit;
  reading.onGoal = isAncestor(repoRoot, commit, goalBranch);
  reading.onDevelop = isAncestor(repoRoot, commit, DEVELOP_BRANCH);
  if (reading.onGoal === null || reading.onDevelop === null) {
    reading.error = `landing: git merge-base could not resolve ${goalBranch} / ${DEVELOP_BRANCH} in ${repoRoot}`;
  }
  return reading;
}

/**
 * Runs every observation and returns the collected reasons; an empty list means pass.
 *
 * @param {Options} options
 * @returns {{ ok: boolean, reasons: string[], expected: string, workerRound: WorkerRoundReading, evidence: EvidenceReading, landing: LandingReading | null }}
 */
function evaluate(options) {
  const reasons = [];
  const expected = `goal/${options.goal}`;
  const mainRoot = options.mainRoot ?? detectMainRoot();
  if (mainRoot === null) {
    reasons.push('main-root: could not derive the main checkout from `git worktree list --porcelain`');
  }
  const workerRound =
    mainRoot === null
      ? {
          mergeTarget: null,
          round: null,
          ts: null,
          scannedLines: 0,
          error: 'worker-round: no main root to read from',
        }
      : readWorkerRound(path.join(mainRoot, '.quay', 'worker-round.jsonl'), options.task);
  if (workerRound.error !== null) reasons.push(workerRound.error);
  else if (workerRound.mergeTarget !== expected) {
    reasons.push(
      `worker-round: merge_targets["${options.task}"]=${String(workerRound.mergeTarget)} but expected ${expected}`,
    );
  }

  const evidence = readEvidence(options.evidence);
  if (evidence.error !== null) reasons.push(evidence.error);
  else if (evidence.mergeTarget !== expected) {
    reasons.push(
      `evidence: mergeTarget=${String(evidence.mergeTarget)} but expected ${expected} from ${options.evidence}`,
    );
  }

  let landing = null;
  if (options.requireLanded) {
    landing = readLanding(options.evidence, expected);
    if (landing.error !== null) reasons.push(landing.error);
    else {
      if (landing.onGoal !== true) {
        reasons.push(`landing: evidence commit ${String(landing.commit)} is not an ancestor of ${expected}`);
      }
      if (landing.onDevelop !== false) {
        reasons.push(
          `landing: evidence commit ${String(landing.commit)} is an ancestor of ${DEVELOP_BRANCH}; the task was routed to ${DEVELOP_BRANCH}, not ${expected}`,
        );
      }
    }
  }

  return { ok: reasons.length === 0, reasons, expected, workerRound, evidence, landing };
}

/**
 * @returns {void}
 */
function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(messageOf(error));
    process.exit(2);
  }
  const result = evaluate(options);
  const payload = {
    ok: result.ok,
    task: options.task,
    goal: options.goal,
    expectedMergeTarget: result.expected,
    mergeTarget: result.workerRound.mergeTarget,
    workerRound: {
      round: result.workerRound.round,
      ts: result.workerRound.ts,
      scannedLines: result.workerRound.scannedLines,
    },
    evidence: {
      file: options.evidence,
      mergeTarget: result.evidence.mergeTarget,
      line: result.evidence.line,
    },
    landing: result.landing,
    reasons: result.reasons,
  };
  if (options.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`task=${options.task}`);
    console.log(`goal=${options.goal}`);
    console.log(`expectedMergeTarget=${result.expected}`);
    console.log(`mergeTarget=${String(result.workerRound.mergeTarget)}`);
    console.log(`workerRound=${String(result.workerRound.round)} observedAt=${String(result.workerRound.ts)}`);
    console.log(`evidence=${options.evidence}`);
    if (result.landing !== null) {
      console.log(
        `landingCommit=${String(result.landing.commit)} onGoal=${String(result.landing.onGoal)} onDevelop=${String(result.landing.onDevelop)}`,
      );
    }
    console.log(`verdict=${result.ok ? 'PASS' : 'FAIL'}`);
  }
  if (!result.ok) {
    for (const reason of result.reasons) console.error(`FAIL: ${reason}`);
  }
  process.exit(result.ok ? 0 : 1);
}

main();
