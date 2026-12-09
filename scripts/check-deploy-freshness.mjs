#!/usr/bin/env node
// One-shot, MANUAL freshness check: asks a running server's /health which commit it was built from
// and compares that against a local git ref. It is a DETECTOR ONLY — it never rebuilds, restarts,
// schedules, or mutates anything, and it is not part of any scheduler. Run it by hand after a
// deployment to learn whether the running build is current.
//
// The gap this closes: nothing re-builds or restarts the service when new commits land on develop,
// so a hand-run `npm run build && restart` silently goes stale. /health now carries buildSha/builtAt
// (server/index.ts), and this tool turns that reading into a verdict.
//
// "Behind" is measured on DEPLOY INPUTS, not on commit count: when buildSha is an ancestor of
// <ref>, the tool asks which of the files that actually feed `npm run build` (see DEPLOY_INPUTS)
// changed between them. A commit that only records a Quay task (tasks/<id>.md) or touches docs
// adds no deployable change, so the running build is still FRESH — previously any such commit
// tripped the raw `rev-list --count` and reported STALE while `git diff` over the deploy paths
// was empty.
//
// Exit codes:
//   0  FRESH     — the running build is exactly <ref>, or the only commits since buildSha left the
//                  deploy inputs untouched.
//   1  STALE     — an answer was read and deploy-input files changed behind <ref>.
//      DIVERGED  — an answer was read and it is not an ancestor of <ref> (e.g. built from main).
//   2  UNKNOWN   — the instance reports no buildSha (tsx dev mode, or built before this existed).
//      UNREACHABLE / ERROR — no comparable reading could be produced.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_URL = 'http://127.0.0.1:3001';
const DEFAULT_REF = 'HEAD';
const USAGE = 'usage: node scripts/check-deploy-freshness.mjs [--url <health-base-url>] [--ref <git-ref>] [--repo <git-work-tree>] [--json]';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Every path that feeds the deployable build (package.json's `npm run build`). Between two commits
 * only these decide whether a rebuilt artifact could differ; anything else is a record change and
 * must not make a running build stale.
 *
 * The set is auditable: `server/` + `shared/` + `server/tsconfig.json` are the tsc server build,
 * `index.html` + `src/` + `public/` + the vite config files + `tsconfig.json` are the client build,
 * `scripts/` holds the build-info/promote steps, and package.json/package-lock.json feed both.
 * Add a path here only when `npm run build` actually reads it.
 */
const DEPLOY_INPUTS = [
  'server/',
  'src/',
  'shared/',
  'public/',
  'scripts/',
  'index.html',
  'vite.config.js',
  'postcss.config.js',
  'tailwind.config.js',
  'tsconfig.json',
  'server/tsconfig.json',
  'scripts/tsconfig.json',
  'package.json',
  'package-lock.json',
];

/**
 * Parses `--url`/`--ref`/`--repo` (space- or `=`-separated) and the `--json` switch. `--help` prints
 * usage and exits 0.
 *
 * `--repo` names the git work tree to read the build history from; it defaults to this checkout so
 * the producer keeps calling the script unchanged. The override exists so tests can drive the real
 * verdict path against a controlled fixture repository.
 *
 * `--json` is the machine face the observation layer's project-truth producer reads: the same
 * verdicts and the same exit codes, with one JSON document on stdout instead of the human line.
 * Consumers that do not pass the flag keep the byte-identical text output.
 *
 * @param {string[]} argv
 * @returns {{ url: string, ref: string, repo: string, json: boolean }}
 */
function parseArgs(argv) {
  const options = { url: DEFAULT_URL, ref: DEFAULT_REF, repo: APP_ROOT, json: false };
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
    let key;
    let value;
    if (arg === '--url' || arg === '--ref' || arg === '--repo') {
      key = arg.slice(2);
      const next = argv.at(i + 1);
      if (next === undefined) {
        throw new Error(`missing value for ${arg}\n${USAGE}`);
      }
      value = next;
      i += 1;
    } else if (arg.startsWith('--url=') || arg.startsWith('--ref=') || arg.startsWith('--repo=')) {
      const equals = arg.indexOf('=');
      key = arg.slice(2, equals);
      value = arg.slice(equals + 1);
    } else {
      throw new Error(`unknown argument: ${arg}\n${USAGE}`);
    }
    if (key === 'url') {
      options.url = value;
    } else if (key === 'ref') {
      options.ref = value;
    } else {
      options.repo = value;
    }
  }
  return options;
}

/**
 * Runs git in the given work tree and normalizes stdout/stderr to strings.
 * @param {string[]} args
 * @param {string} [cwd]
 * @returns {{ error: Error | undefined, status: number | null, stdout: string, stderr: string }}
 */
function git(args, cwd = APP_ROOT) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return {
    error: result.error,
    status: result.status,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
  };
}

/**
 * Emits one verdict in the requested shape and exits with the detector's documented code.
 *
 * In JSON mode the machine document always lands on stdout and any human error text stays on
 * stderr, so the two channels never mix. In text mode the previous output is unchanged.
 *
 * @param {{ json: boolean, url: string, ref: string }} options
 * @param {{ verdict: string, human: string, stream?: 'stdout' | 'stderr', details?: Record<string, unknown>, exitCode: number }} result
 * @returns {never} It always exits the process, so a caller's narrowing continues after the call.
 */
function finish(options, result) {
  const { verdict, human, stream = 'stdout', details = {}, exitCode } = result;
  if (options.json) {
    console.log(JSON.stringify({ verdict, url: options.url, ref: options.ref, ...details }));
    if (stream === 'stderr') console.error(human);
  } else if (stream === 'stderr') {
    console.error(human);
  } else {
    console.log(human);
  }
  process.exit(exitCode);
}

/**
 * Reads `buildSha` off a /health payload, returning null when absent or not a string.
 * @param {unknown} payload
 * @returns {string | null}
 */
function readBuildSha(payload) {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const value = /** @type {{ buildSha?: unknown }} */ (payload).buildSha;
  return typeof value === 'string' ? value : null;
}

/**
 * @typedef {{ ok: true, commitsSinceBuild: number, deployCommits: number, changedDeployInputs: string[] }
 *   | { ok: false, reason: string }} DeployDelta
 */

/**
 * Reads the deploy-relevant delta between an ancestor build and the target ref.
 *
 * The verdict is decided by the FILE diff, not the commit count: if one commit changed a deploy
 * input and a later one changed it back, the rebuilt tree is identical and the delta is empty.
 * `deployCommits` still counts the commits that touched those paths — that is the "behind by N
 * deploy commits" number the human line and the JSON `behindBy` report.
 *
 * @param {string} repoRoot
 * @param {string} buildSha
 * @param {string} refSha
 * @returns {DeployDelta}
 */
function readDeployDelta(repoRoot, buildSha, refSha) {
  const range = `${buildSha}..${refSha}`;
  const total = git(['rev-list', '--count', range], repoRoot);
  if (total.error || total.status !== 0) {
    return { ok: false, reason: `git rev-list --count ${range} 失败：${total.stderr.trim() || total.status}` };
  }
  const deployCommits = git(['rev-list', '--count', range, '--', ...DEPLOY_INPUTS], repoRoot);
  if (deployCommits.error || deployCommits.status !== 0) {
    return {
      ok: false,
      reason: `git rev-list --count ${range} -- <部署输入> 失败：${deployCommits.stderr.trim() || deployCommits.status}`,
    };
  }
  const changed = git(['diff', '--name-only', range, '--', ...DEPLOY_INPUTS], repoRoot);
  if (changed.error || changed.status !== 0) {
    return {
      ok: false,
      reason: `git diff --name-only ${range} -- <部署输入> 失败：${changed.stderr.trim() || changed.status}`,
    };
  }
  return {
    ok: true,
    commitsSinceBuild: countOf(total.stdout),
    deployCommits: countOf(deployCommits.stdout),
    changedDeployInputs: changed.stdout.split('\n').map((line) => line.trim()).filter(Boolean),
  };
}

/**
 * @param {string} text
 * @returns {number}
 */
function countOf(text) {
  const value = Number.parseInt(text.trim(), 10);
  return Number.isInteger(value) ? value : 0;
}

/**
 * Renders the changed deploy inputs for the one-line human verdict, capping the list so a large
 * delta stays readable; the JSON document always carries the complete array.
 * @param {string[]} files
 * @returns {string}
 */
function describeChangedInputs(files) {
  const max = 8;
  const shown = files.slice(0, max).join('、');
  return files.length > max ? `${shown} 等 ${files.length} 个文件` : shown;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }

  const healthUrl = `${options.url.replace(/\/+$/, '')}/health`;

  let payload;
  try {
    const response = await fetch(healthUrl);
    if (!response.ok) {
      finish(options, {
        verdict: 'unreachable',
        human: `UNREACHABLE：${healthUrl} 返回 HTTP ${response.status}`,
        stream: 'stderr',
        details: { reason: `HTTP ${response.status}` },
        exitCode: 2,
      });
    }
    payload = await response.json();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    finish(options, {
      verdict: 'unreachable',
      human: `UNREACHABLE：无法读取 ${healthUrl}（${message}）`,
      stream: 'stderr',
      details: { reason: message },
      exitCode: 2,
    });
  }

  const buildSha = readBuildSha(payload);
  if (buildSha === null) {
    finish(options, {
      verdict: 'unknown',
      human: 'UNKNOWN（该实例可能是 tsx 开发模式，或构建早于本检测工具存在）',
      details: { reason: '该实例没有 buildSha（tsx 开发模式，或构建早于本检测工具存在）' },
      exitCode: 2,
    });
  }

  const refResult = git(['rev-parse', options.ref], options.repo);
  if (refResult.error || refResult.status !== 0) {
    finish(options, {
      verdict: 'error',
      human: `ERROR：git rev-parse ${options.ref} 失败：${refResult.stderr.trim() || refResult.status}`,
      stream: 'stderr',
      details: { reason: `git rev-parse ${options.ref} 失败：${refResult.stderr.trim() || refResult.status}` },
      exitCode: 2,
    });
  }
  const refSha = refResult.stdout.trim();

  if (buildSha === refSha) {
    finish(options, {
      verdict: 'fresh',
      human: `FRESH（buildSha ${buildSha} == ${options.ref}）`,
      details: { buildSha, refSha },
      exitCode: 0,
    });
  }

  const ancestor = git(['merge-base', '--is-ancestor', buildSha, options.ref], options.repo);
  if (ancestor.error || (ancestor.status !== 0 && ancestor.status !== 1)) {
    const reason = `git merge-base --is-ancestor ${buildSha} ${options.ref} 失败：${ancestor.stderr.trim() || ancestor.status}`;
    finish(options, { verdict: 'error', human: `ERROR：${reason}`, stream: 'stderr', details: { reason }, exitCode: 2 });
  }

  if (ancestor.status === 0) {
    const delta = readDeployDelta(options.repo, buildSha, refSha);
    if (!delta.ok) {
      const reason = delta.reason;
      finish(options, { verdict: 'error', human: `ERROR：${reason}`, stream: 'stderr', details: { reason }, exitCode: 2 });
    }
    if (delta.changedDeployInputs.length === 0) {
      finish(options, {
        verdict: 'fresh',
        human: `FRESH（buildSha ${buildSha} 是 ${options.ref} 的祖先；自 build 以来 ${delta.commitsSinceBuild} 个提交均未改动部署输入，无需重建）`,
        details: { buildSha, refSha, behindBy: 0, commitsSinceBuild: delta.commitsSinceBuild, changedDeployInputs: [] },
        exitCode: 0,
      });
    }
    finish(options, {
      verdict: 'stale',
      human: `STALE，落后 ${delta.deployCommits} 个部署相关提交（${buildSha} → ${options.ref}）；部署输入改动：${describeChangedInputs(delta.changedDeployInputs)}`,
      details: { buildSha, refSha, behindBy: delta.deployCommits, changedDeployInputs: delta.changedDeployInputs },
      exitCode: 1,
    });
  }

  finish(options, {
    verdict: 'diverged',
    human: `DIVERGED（构建自 ${buildSha}，不是 ${options.ref} 的祖先）`,
    details: { buildSha, refSha },
    exitCode: 1,
  });
}

await main();
