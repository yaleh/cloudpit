// Tests for scripts/check-deploy-freshness.mjs — "behind" is decided by the deploy-input delta
// between the build commit and the target ref, not by raw commit count.
//
// Every case builds its own throwaway git repository and drives the real detector as a child
// process through its real /health fetch path (a loopback stub) and its --repo override, so
// nothing here depends on this checkout's HEAD, on a running service, or on a fixed commit count.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'check-deploy-freshness.mjs');

/** @type {string[]} */
const tempDirs = [];

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Runs git in the fixture repository and fails the test when git itself fails.
 * @param {string} cwd
 * @param {string[]} args
 * @returns {string}
 */
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

/**
 * Creates a throwaway git repository with a local identity, so commits never consult host config.
 * @returns {string}
 */
function createRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'deploy-freshness-'));
  tempDirs.push(dir);
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.name', 'Deploy Freshness Fixture']);
  git(dir, ['config', 'user.email', 'fixture@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  return dir;
}

/**
 * @param {string} dir
 * @param {string} relPath
 * @param {string} content
 * @returns {void}
 */
function write(dir, relPath, content) {
  const full = path.join(dir, relPath);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/**
 * Stages everything, commits, and returns the new commit sha.
 * @param {string} dir
 * @param {string} message
 * @returns {string}
 */
function commitAll(dir, message) {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', message]);
  return git(dir, ['rev-parse', 'HEAD']);
}

/**
 * Seeds the build commit with representative deploy inputs plus a non-deploy doc file.
 * @param {string} dir
 * @returns {string} the build commit sha
 */
function seedBuildCommit(dir) {
  write(dir, 'server/index.ts', 'export const version = 1;\n');
  write(dir, 'src/main.ts', 'export const version = 1;\n');
  write(dir, 'scripts/build.mjs', '// build step\n');
  write(dir, 'package.json', '{ "name": "fixture" }\n');
  write(dir, 'README.md', '# fixture\n');
  return commitAll(dir, 'build');
}

/**
 * @param {string[]} args
 * @returns {Promise<{ status: number | null, stdout: string, stderr: string }>}
 */
function runNode(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { encoding: 'utf8', timeout: 30_000 }, (error, stdout, stderr) => {
      const status = error === null ? 0 : typeof error.code === 'number' ? error.code : null;
      resolve({ status, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/**
 * Runs the detector against a loopback /health stub reporting `buildSha` (`null` = no buildSha).
 * @param {{ repo: string, buildSha: string | null, ref?: string, json?: boolean }} options
 * @returns {Promise<{ status: number | null, stdout: string, stderr: string, document: Record<string, unknown> | null }>}
 */
async function runChecker({ repo, buildSha, ref = 'HEAD', json = true }) {
  const server = createServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(buildSha === null ? {} : { buildSha }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve(undefined);
    });
  });
  try {
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const args = [SCRIPT, '--url', `http://127.0.0.1:${port}`, '--ref', ref, '--repo', repo];
    if (json) {
      args.push('--json');
    }
    const { status, stdout, stderr } = await runNode(args);
    /** @type {Record<string, unknown> | null} */
    let document = null;
    if (json && stdout.trim() !== '') {
      document = JSON.parse(stdout);
    }
    return { status, stdout, stderr, document };
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
    });
  }
}

test('task-only and doc-only commits between build and ref keep the build FRESH', async () => {
  const repo = createRepo();
  const buildSha = seedBuildCommit(repo);
  write(repo, 'tasks/gap-example.md', '# task record\n');
  commitAll(repo, 'tasks: record only');
  write(repo, 'tasks/gap-example.md', '# task record\n\nmore prose\n');
  write(repo, 'README.md', '# fixture updated\n');
  const refSha = commitAll(repo, 'docs + task only');

  const { status, document } = await runChecker({ repo, buildSha });

  assert.equal(status, 0);
  assert.ok(document);
  assert.equal(document.verdict, 'fresh');
  assert.equal(document.buildSha, buildSha);
  assert.equal(document.refSha, refSha);
  assert.equal(document.behindBy, 0);
  assert.deepEqual(document.changedDeployInputs, []);
  assert.equal(document.commitsSinceBuild, 2);
});

const DEPLOY_CHANGES = [
  { label: 'server runtime', file: 'server/index.ts', content: 'export const version = 2;\n' },
  { label: 'client runtime', file: 'src/main.ts', content: 'export const version = 2;\n' },
];

for (const change of DEPLOY_CHANGES) {
  test(`a ${change.label} change between build and ref is STALE`, async () => {
    const repo = createRepo();
    const buildSha = seedBuildCommit(repo);
    write(repo, change.file, change.content);
    commitAll(repo, `change ${change.file}`);
    write(repo, 'tasks/gap-example.md', '# task record\n');
    const refSha = commitAll(repo, 'task record after the code change');

    const { status, document } = await runChecker({ repo, buildSha });

    assert.equal(status, 1);
    assert.ok(document);
    assert.equal(document.verdict, 'stale');
    assert.equal(document.behindBy, 1);
    assert.equal(document.refSha, refSha);
    assert.deepEqual(document.changedDeployInputs, [change.file]);
  });
}

test('a task-only commit before a deploy change still reports STALE', async () => {
  const repo = createRepo();
  const buildSha = seedBuildCommit(repo);
  write(repo, 'tasks/gap-example.md', '# task record\n');
  commitAll(repo, 'task record first');
  write(repo, 'server/index.ts', 'export const version = 3;\n');
  const refSha = commitAll(repo, 'later deploy change');

  const { status, document } = await runChecker({ repo, buildSha });

  assert.equal(status, 1);
  assert.ok(document);
  assert.equal(document.verdict, 'stale');
  assert.equal(document.behindBy, 1);
  assert.equal(document.refSha, refSha);
  assert.deepEqual(document.changedDeployInputs, ['server/index.ts']);
});

test('a history with only a deploy change is STALE with a readable delta', async () => {
  const repo = createRepo();
  const buildSha = seedBuildCommit(repo);
  write(repo, 'scripts/build.mjs', '// build step v2\n');
  const refSha = commitAll(repo, 'only deploy change');

  const machine = await runChecker({ repo, buildSha });
  assert.equal(machine.status, 1);
  assert.ok(machine.document);
  assert.equal(machine.document.verdict, 'stale');
  assert.equal(machine.document.behindBy, 1);
  assert.equal(machine.document.refSha, refSha);
  assert.deepEqual(machine.document.changedDeployInputs, ['scripts/build.mjs']);

  const human = await runChecker({ repo, buildSha, json: false });
  assert.equal(human.status, 1);
  assert.match(human.stdout, /STALE，落后 1 个部署相关提交/);
  assert.match(human.stdout, /scripts\/build\.mjs/);
});

test('an exact buildSha match keeps the original FRESH text output', async () => {
  const repo = createRepo();
  const buildSha = seedBuildCommit(repo);

  const { status, stdout } = await runChecker({ repo, buildSha, json: false });

  assert.equal(status, 0);
  assert.equal(stdout.trim(), `FRESH（buildSha ${buildSha} == HEAD）`);
});

test('a health payload without buildSha still reports UNKNOWN', async () => {
  const repo = createRepo();
  seedBuildCommit(repo);

  const { status, document } = await runChecker({ repo, buildSha: null });

  assert.equal(status, 2);
  assert.ok(document);
  assert.equal(document.verdict, 'unknown');
});

test('a build commit that is not an ancestor stays DIVERGED', async () => {
  const repo = createRepo();
  seedBuildCommit(repo);
  const baseBranch = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);

  git(repo, ['checkout', '-q', '-b', 'side']);
  write(repo, 'server/index.ts', 'export const version = 9;\n');
  const sideBuildSha = commitAll(repo, 'side build');

  git(repo, ['checkout', '-q', baseBranch]);
  write(repo, 'src/main.ts', 'export const version = 9;\n');
  commitAll(repo, 'trunk change');

  const { status, document } = await runChecker({ repo, buildSha: sideBuildSha });

  assert.equal(status, 1);
  assert.ok(document);
  assert.equal(document.verdict, 'diverged');
  assert.equal(document.buildSha, sideBuildSha);
});
