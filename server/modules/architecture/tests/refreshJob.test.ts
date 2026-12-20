/**
 * The manual ArchGuard re-analysis job's criterion (refreshJob).
 *
 * Every leg drives the real job code over a throwaway project directory and an
 * injected spawn: no ArchGuard CLI runs, so the readings are about THIS module's
 * orchestration — single-flight, the staged swap, failure/timeout preservation,
 * the shutdown kill, and the argv shape — rather than about the CLI's own work.
 *
 * The live fixture is a minimal but real `.archguard/query` tree (a manifest plus
 * one scope's `arch.json`/`arch-index.json`), so the swap leg compares real bytes.
 * The fake child writes its staged artifacts exactly where the real CLI would
 * (`--work-dir/query/…`) and then reports the exit code the leg needs.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

import { createArchguardRefreshJob, type RefreshDuplicates, type RefreshSpawn } from '../refreshJob.js';
import { createRefreshPublisher } from '../refresh-publish.js';
import { createRefreshSpawner } from '../refresh-spawn.js';
import { createArchitectureService } from '../service.js';

const SCOPE_KEY = 'aaaaaaaa';
const LEGACY_SCOPE_KEY = 'bbbbbbbb';
const OLD_GENERATED_AT = '2026-10-01T00:00:00.000Z';
const NEW_GENERATED_AT = '2026-10-24T12:00:00.000Z';

/** The post-publish duplicate step has its own criterion; the job legs stub it. */
const STUB_DUPLICATES: RefreshDuplicates = {
  refresh: async () => ({ ok: true, index: { version: '1.0', generatedAt: '', entries: [] } }),
};

type SpawnCall = {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: Record<string, unknown>;
};

/** A child stand-in: real EventEmitter surface, no OS process. */
class FakeChild extends EventEmitter {
  readonly pid = 999_999_999;
  readonly stderr = new EventEmitter();
  readonly killSignals: NodeJS.Signals[] = [];

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.killSignals.push(signal);
    setImmediate(() => this.emit('close', null));
    return true;
  }
}

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/**
 * Creates a project whose live analysis is known byte-for-byte.
 *
 * `src/` and `server/` exist so the manifest's scopes resolve; the live query
 * carries one current scope, one retired scope directory and one auxiliary
 * carrier (`git-history`), which is what the swap leg reads back.
 */
function createProject(t: { after: (fn: () => void) => void }): {
  projectPath: string;
  settingsPath: string;
  liveManifestPath: string;
  liveQuery: string;
} {
  const projectPath = mkdtempSync(path.join(tmpdir(), 'archguard-refresh-job-'));
  t.after(() => rmSync(projectPath, { recursive: true, force: true }));
  const srcDir = path.join(projectPath, 'src');
  const serverDir = path.join(projectPath, 'server');
  mkdirSync(srcDir, { recursive: true });
  mkdirSync(serverDir, { recursive: true });

  const liveQuery = path.join(projectPath, '.archguard', 'query');
  const liveManifestPath = path.join(liveQuery, 'manifest.json');
  writeJson(liveManifestPath, {
    version: '1.0',
    generatedAt: OLD_GENERATED_AT,
    globalScopeKey: SCOPE_KEY,
    scopes: [
      { key: SCOPE_KEY, label: 'src (typescript)', language: 'typescript', sources: [srcDir] },
      { key: LEGACY_SCOPE_KEY, label: 'chat (typescript)', language: 'typescript', sources: [path.join(srcDir, 'modules', 'chat')] },
    ],
  });
  writeJson(path.join(liveQuery, SCOPE_KEY, 'arch-index.json'), { archJsonHash: 'old-hash' });
  writeJson(path.join(liveQuery, SCOPE_KEY, 'arch.json'), { version: '1.0' });
  writeJson(path.join(liveQuery, LEGACY_SCOPE_KEY, 'arch-index.json'), { archJsonHash: 'legacy' });
  mkdirSync(path.join(liveQuery, 'git-history'), { recursive: true });
  writeFileSync(path.join(liveQuery, 'git-history', 'commits.json'), '{"kept":true}\n', 'utf8');

  // The settings' explicit CLI entry must exist; the injected spawn never runs it.
  const fakeCli = path.join(projectPath, 'fake-cli.mjs');
  writeFileSync(fakeCli, '// fake ArchGuard CLI used by the injected spawn\n', 'utf8');

  const settingsPath = path.join(projectPath, 'server.settings.json');
  writeJson(settingsPath, {
    architecture: { refresh: { cliPath: fakeCli, timeoutMs: 5_000, memoryLimitMb: 0 } },
  });
  return { projectPath, settingsPath, liveManifestPath, liveQuery };
}

/** The artifacts a successful fake CLI writes into its `--work-dir`. */
function writeStagedArtifacts(projectPath: string, args: readonly string[]): void {
  const index = args.indexOf('--work-dir');
  assert.ok(index >= 0, `the child must be told a --work-dir (args: ${JSON.stringify(args)})`);
  const workDir = args[index + 1];
  assert.ok(workDir !== undefined && path.isAbsolute(workDir), '--work-dir must be absolute');
  const srcDir = path.join(projectPath, 'src');
  writeJson(path.join(workDir, 'query', 'manifest.json'), {
    version: '1.0',
    generatedAt: NEW_GENERATED_AT,
    globalScopeKey: SCOPE_KEY,
    scopes: [{ key: SCOPE_KEY, label: 'src (typescript)', language: 'typescript', sources: [srcDir] }],
  });
  writeJson(path.join(workDir, 'query', SCOPE_KEY, 'arch-index.json'), { archJsonHash: 'new-hash' });
  writeJson(path.join(workDir, 'query', SCOPE_KEY, 'arch.json'), { version: '1.0', refreshed: true });
}

function makeSpawn(handler: (call: SpawnCall, child: FakeChild) => void): {
  spawn: RefreshSpawn;
  calls: SpawnCall[];
  children: FakeChild[];
} {
  const calls: SpawnCall[] = [];
  const children: FakeChild[] = [];
  const spawn = ((command: string, args: readonly string[], options: Record<string, unknown>) => {
    const child = new FakeChild();
    const call = { command, args: [...args], options };
    calls.push(call);
    children.push(child);
    handler(call, child);
    return child as unknown as ChildProcess;
  }) as unknown as RefreshSpawn;
  return { spawn, calls, children };
}

/** The absolute `--work-dir` one spawn call carries. */
function workDirOf(call: SpawnCall): string {
  const index = call.args.indexOf('--work-dir');
  assert.ok(index >= 0, `the child must be told a --work-dir (args: ${JSON.stringify(call.args)})`);
  const workDir = call.args[index + 1];
  assert.ok(workDir !== undefined && path.isAbsolute(workDir), '--work-dir must be absolute');
  return workDir;
}

/**
 * The structural invariant the whole fix turns on: the CLI's work-dir's parent IS the
 * project root, so ArchGuard (which derives its project root from that parent) never
 * marks a real source `outsideProjectRoot`. Independent of the CLI's own behaviour.
 */
function assertStagingParents(calls: readonly SpawnCall[], projectPath: string): void {
  assert.ok(calls.length > 0, 'the job must have spawned at least once');
  for (const call of calls) {
    assert.equal(
      path.dirname(workDirOf(call)),
      projectPath,
      `every --work-dir must have the project root as its parent (args: ${JSON.stringify(call.args)})`,
    );
  }
}
function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error('condition did not hold before the deadline'));
        return;
      }
      setTimeout(tick, 5);
    };
    tick();
  });
}

test('two concurrent starts spawn once and answer the same job; a finished job can be restarted', async (t) => {
  const { projectPath, settingsPath } = createProject(t);
  const fake = makeSpawn((call, child) => {
    // A real CLI takes seconds; the job must still be "running" when the second
    // start arrives. The staged artifacts are written now so the success path is
    // waiting only for the exit event.
    writeStagedArtifacts(projectPath, call.args);
    // Closed by the test after the coalescing reading.
    void child;
  });
  const job = createArchguardRefreshJob({
    resolveProjectPath: (projectId) => (projectId === 'project-1' ? projectPath : null),
    settingsPath,
    spawnImpl: fake.spawn,
    hasSystemdRun: () => false,
    duplicatesRefresh: STUB_DUPLICATES,
  });

  const first = job.start('project-1');
  // `runJob` resolves the sources before spawning, so the child is one tick away.
  await waitFor(() => fake.calls.length === 1);
  const second = job.start('project-1');
  assert.equal(fake.calls.length, 1, 'the second start must NOT spawn a second analysis');
  assert.equal(second.jobId, first.jobId, 'the coalesced start must answer the running job id');
  assert.equal(first.coalesced, false);
  assert.equal(second.coalesced, true);
  assert.equal(job.status('project-1').state, 'running');

  fake.children[0]?.emit('close', 0);
  await waitFor(() => job.status('project-1').state === 'succeeded');

  const third = job.start('project-1');
  await waitFor(() => fake.calls.length === 2);
  assert.equal(third.coalesced, false);
  assert.notEqual(third.jobId, first.jobId);
});

test('a successful run swaps the staged query in, drops the retired scope and keeps auxiliary carriers', async (t) => {
  const { projectPath, settingsPath, liveManifestPath, liveQuery } = createProject(t);
  const fake = makeSpawn((call, child) => {
    writeStagedArtifacts(projectPath, call.args);
    setImmediate(() => child.emit('close', 0));
  });
  const job = createArchguardRefreshJob({
    resolveProjectPath: () => projectPath,
    settingsPath,
    spawnImpl: fake.spawn,
    hasSystemdRun: () => false,
    duplicatesRefresh: STUB_DUPLICATES,
  });

  job.start('project-1');
  await waitFor(() => job.status('project-1').state === 'succeeded');

  const installed = JSON.parse(readFileSync(liveManifestPath, 'utf8')) as { generatedAt: string };
  assert.equal(installed.generatedAt, NEW_GENERATED_AT, 'the new manifest must be the live one');
  assert.equal(job.status('project-1').exitCode, 0);
  assert.equal(job.status('project-1').error, null);
  assert.ok(
    !existsSync(path.join(liveQuery, LEGACY_SCOPE_KEY)),
    'a scope the refresh did not write must not survive the swap',
  );
  assert.equal(
    readFileSync(path.join(liveQuery, 'git-history', 'commits.json'), 'utf8'),
    '{"kept":true}\n',
    'auxiliary query products must be carried into the new directory',
  );
  const call = fake.calls[0];
  assert.ok(call !== undefined);
  const workDir = workDirOf(call);
  const jobId = job.status('project-1').jobId;
  assert.ok(jobId !== null);
  assert.equal(
    path.dirname(workDir),
    projectPath,
    'the staging directory must be a first-level directory under the project root',
  );
  assert.equal(workDir, path.join(projectPath, `.archguard-staging-${jobId}`));
  assertStagingParents(fake.calls, projectPath);
  // `finish` resolves the status before the close handler's `await discardStaging()`
  // completes, so poll briefly instead of racing the rm.
  await waitFor(() => !existsSync(workDir), 2_000).catch(() => undefined);
  assert.ok(
    !existsSync(workDir),
    'the staging directory must be cleaned up after the swap',
  );
});

test('the staging parent is structurally the project root for every job id', (t) => {
  const { projectPath } = createProject(t);
  const publisher = createRefreshPublisher();
  for (const jobId of ['archguard-1', 'archguard-2', 'job-abc123']) {
    const stagingDir = publisher.stagingDir(projectPath, jobId, '');
    assert.equal(
      path.dirname(stagingDir),
      projectPath,
      `defect='' must stage directly under the project root (got ${stagingDir})`,
    );
    assert.equal(
      stagingDir,
      path.join(projectPath, `.archguard-staging-${jobId}`),
      'the staging path must be exactly <project>/.archguard-staging-<jobId>',
    );
  }
  assert.equal(
    publisher.stagingDir(projectPath, 'probe', 'no-preserve'),
    path.join(projectPath, '.archguard'),
    'no-preserve still writes the live .archguard directory',
  );
});

test('a non-zero exit leaves the live analysis byte-for-byte untouched and reports the stderr tail', async (t) => {
  const { projectPath, settingsPath, liveManifestPath } = createProject(t);
  const before = readFileSync(liveManifestPath);
  const fake = makeSpawn((call, child) => {
    // A partial write in staging is exactly what a failing analysis can leave.
    writeStagedArtifacts(projectPath, call.args);
    // The job attaches its stderr listener after `spawn` returns, so a real
    // child's first chunk always arrives after this handler.
    setImmediate(() => {
      child.stderr.emit('data', Buffer.from('first failure line\nsecond failure line\n'));
      setImmediate(() => child.emit('close', 7));
    });
  });
  const job = createArchguardRefreshJob({
    resolveProjectPath: () => projectPath,
    settingsPath,
    spawnImpl: fake.spawn,
    hasSystemdRun: () => false,
    duplicatesRefresh: STUB_DUPLICATES,
  });

  job.start('project-1');
  await waitFor(() => job.status('project-1').state === 'failed');

  const status = job.status('project-1');
  assert.equal(status.exitCode, 7);
  assert.match(status.error ?? '', /exited with code 7/);
  assert.deepEqual(status.stderrTail, ['first failure line', 'second failure line']);
  assert.deepEqual(
    readFileSync(liveManifestPath),
    before,
    'the live manifest must not change when the analysis fails',
  );
});

test('a timeout kills the child and reports failed', async (t) => {
  const { projectPath, settingsPath } = createProject(t);
  writeJson(settingsPath, {
    architecture: { refresh: { cliPath: path.join(projectPath, 'fake-cli.mjs'), timeoutMs: 30, memoryLimitMb: 0 } },
  });
  const fake = makeSpawn((_call, child) => {
    // Never closes: the job's own ceiling has to end it.
    void child;
  });
  const job = createArchguardRefreshJob({
    resolveProjectPath: () => projectPath,
    settingsPath,
    spawnImpl: fake.spawn,
    hasSystemdRun: () => false,
    duplicatesRefresh: STUB_DUPLICATES,
  });

  job.start('project-1');
  await waitFor(() => job.status('project-1').state === 'failed');

  const status = job.status('project-1');
  assert.match(status.error ?? '', /did not finish within 30 ms/);
  assert.deepEqual(fake.children[0]?.killSignals, ['SIGTERM']);
});

test('shutdown kills a running child and marks the job failed', async (t) => {
  const { projectPath, settingsPath } = createProject(t);
  const fake = makeSpawn((_call, child) => {
    void child;
  });
  const job = createArchguardRefreshJob({
    resolveProjectPath: () => projectPath,
    settingsPath,
    spawnImpl: fake.spawn,
    hasSystemdRun: () => false,
    duplicatesRefresh: STUB_DUPLICATES,
  });

  job.start('project-1');
  await waitFor(() => fake.calls.length === 1);
  assert.equal(job.status('project-1').state, 'running');
  await job.shutdown();

  const status = job.status('project-1');
  assert.equal(status.state, 'failed');
  assert.match(status.error ?? '', /shut down/);
  assert.deepEqual(fake.children[0]?.killSignals, ['SIGTERM']);
});

test('an unresolvable CLI fails with a readable reason and never spawns', (t) => {
  const { projectPath, settingsPath } = createProject(t);
  writeJson(settingsPath, {
    architecture: { refresh: { cliPath: path.join(projectPath, 'no-such-archguard.js'), memoryLimitMb: 0 } },
  });
  const fake = makeSpawn(() => {});
  const job = createArchguardRefreshJob({
    resolveProjectPath: () => projectPath,
    settingsPath,
    spawnImpl: fake.spawn,
    hasSystemdRun: () => false,
    duplicatesRefresh: STUB_DUPLICATES,
  });

  const start = job.start('project-1');
  assert.equal(fake.calls.length, 0, 'an unresolvable CLI must not spawn anything');
  assert.equal(start.status.state, 'failed');
  assert.match(start.status.error ?? '', /cliPath names .*no-such-archguard\.js, which does not exist/);
});

/**
 * The artifacts a first-run fake CLI writes: a real index (so the published tree
 * is readable as a graph, not merely present) with one source-relative file.
 */
function writeFirstRunArtifacts(srcDir: string, args: readonly string[]): void {
  const workDir = workDirOf({ command: '', args, options: {} });
  writeJson(path.join(workDir, 'query', 'manifest.json'), {
    version: '1.0',
    generatedAt: NEW_GENERATED_AT,
    globalScopeKey: SCOPE_KEY,
    scopes: [{ key: SCOPE_KEY, label: 'src (typescript)', language: 'typescript', sources: [srcDir] }],
  });
  writeJson(path.join(workDir, 'query', SCOPE_KEY, 'arch-index.json'), {
    version: '1.0',
    generatedAt: NEW_GENERATED_AT,
    archJsonHash: 'first-run-hash',
    language: 'typescript',
    fileToIds: { 'alpha.ts': ['alpha.ts.Alpha'] },
    nameToIds: { Alpha: ['alpha.ts.Alpha'] },
    idToFile: { 'alpha.ts.Alpha': 'alpha.ts' },
    idToName: { 'alpha.ts.Alpha': 'Alpha' },
    dependencies: { 'alpha.ts.Alpha': [] },
    dependents: { 'alpha.ts.Alpha': [] },
  });
  writeJson(path.join(workDir, 'query', SCOPE_KEY, 'arch.json'), {
    version: '1.0',
    language: 'typescript',
    entities: [{ id: 'alpha.ts.Alpha', name: 'Alpha', type: 'class', isAbstract: false, members: [] }],
  });
}

test('first run: no manifest bootstraps src+server, and the publish is readable as a graph', async (t) => {
  // A project the tab now offers (the tab is no longer gated on the cache) but
  // that has never been analysed: no `.archguard` at all.
  const projectPath = mkdtempSync(path.join(tmpdir(), 'archguard-refresh-first-run-'));
  t.after(() => rmSync(projectPath, { recursive: true, force: true }));
  const srcDir = path.join(projectPath, 'src');
  mkdirSync(srcDir, { recursive: true });
  mkdirSync(path.join(projectPath, 'server'), { recursive: true });
  writeFileSync(path.join(srcDir, 'alpha.ts'), 'export class Alpha {}\n', 'utf8');
  const fakeCli = path.join(projectPath, 'fake-cli.mjs');
  writeFileSync(fakeCli, '// injected spawn only\n', 'utf8');
  const settingsPath = path.join(projectPath, 'server.settings.json');
  writeJson(settingsPath, { architecture: { refresh: { cliPath: fakeCli, memoryLimitMb: 0 } } });

  const fake = makeSpawn((call, child) => {
    writeFirstRunArtifacts(srcDir, call.args);
    setImmediate(() => child.emit('close', 0));
  });
  const job = createArchguardRefreshJob({
    resolveProjectPath: () => projectPath,
    settingsPath,
    spawnImpl: fake.spawn,
    hasSystemdRun: () => false,
    duplicatesRefresh: STUB_DUPLICATES,
  });

  job.start('project-1');
  await waitFor(() => job.status('project-1').state === 'succeeded');

  assert.equal(fake.calls.length, 1, 'the first-run analysis spawns exactly once');
  const call = fake.calls[0];
  assert.ok(call !== undefined);
  const sourceIndex = call.args.indexOf('-s');
  const languageIndex = call.args.indexOf('--lang');
  assert.ok(sourceIndex >= 0 && languageIndex > sourceIndex);
  assert.deepEqual(
    call.args.slice(sourceIndex + 1, languageIndex),
    [srcDir, path.join(projectPath, 'server')],
    'without a manifest the bootstrap analyses both source trees',
  );
  assert.equal(call.args[languageIndex + 1], 'typescript', 'the default language is retained');
  assert.deepEqual(call.args.slice(call.args.indexOf('-f'), call.args.indexOf('-f') + 2), ['-f', 'json']);

  // The staged swap published a real tree: the graph service reads it.
  assert.equal(
    existsSync(path.join(projectPath, '.archguard', 'query', 'manifest.json')),
    true,
    'a successful run publishes the analysis the tab then reads',
  );
  const service = createArchitectureService({
    resolveProjectPath: () => projectPath,
    readSessionHistory: async () => [],
  });
  const graph = await service.readGraph({ projectId: 'project-1' });
  assert.ok(graph.graph.file.nodes.length > 0, 'the published analysis is drawable');
  assert.ok(graph.graph.entity.nodes.length > 0);
  assert.equal(graph.stats.seedFiles, 1, 'the project-level reading seeds every indexed file');
});

test('the spawn is an argv array with no shell, and the project root is the cwd', async (t) => {
  const { projectPath, settingsPath } = createProject(t);
  const fake = makeSpawn((call, child) => {
    writeStagedArtifacts(projectPath, call.args);
    setImmediate(() => child.emit('close', 0));
  });
  const job = createArchguardRefreshJob({
    resolveProjectPath: () => projectPath,
    settingsPath,
    spawnImpl: fake.spawn,
    hasSystemdRun: () => false,
    duplicatesRefresh: STUB_DUPLICATES,
  });

  job.start('project-1');
  await waitFor(() => job.status('project-1').state === 'succeeded');

  const call = fake.calls[0];
  assert.ok(call !== undefined);
  assert.equal(call.command, process.execPath);
  assert.ok(Array.isArray(call.args));
  assert.ok(call.args.includes('analyze'));
  assert.ok(call.args.includes('-f') && call.args.includes('json'));
  assert.equal(call.options.shell, undefined, 'the child must not be started through a shell');
  assert.equal(call.options.cwd, projectPath);
  assert.equal(call.options.detached, true, 'the child needs its own group so a kill reaches its workers');
  assertStagingParents(fake.calls, projectPath);
  const sourceIndex = call.args.indexOf('-s');
  const sources = call.args.slice(sourceIndex + 1, call.args.indexOf('--lang'));
  assert.deepEqual(
    sources,
    [path.join(projectPath, 'src')],
    'the legacy chat scope is nested inside src and must not be analysed as its own scope',
  );
});

test('the analysis argv appends the repository-root shared/ tree without reordering the manifest scopes', async (t) => {
  const { projectPath, settingsPath } = createProject(t);
  const sharedDir = path.join(projectPath, 'shared');
  mkdirSync(sharedDir, { recursive: true });
  const fake = makeSpawn((call, child) => {
    writeStagedArtifacts(projectPath, call.args);
    setImmediate(() => child.emit('close', 0));
  });
  const job = createArchguardRefreshJob({
    resolveProjectPath: () => projectPath,
    settingsPath,
    spawnImpl: fake.spawn,
    hasSystemdRun: () => false,
    duplicatesRefresh: STUB_DUPLICATES,
  });

  job.start('project-1');
  await waitFor(() => job.status('project-1').state === 'succeeded');

  const call = fake.calls[0];
  assert.ok(call !== undefined);
  const sourceIndex = call.args.indexOf('-s');
  const sources = call.args.slice(sourceIndex + 1, call.args.indexOf('--lang'));
  assert.deepEqual(
    sources,
    [path.join(projectPath, 'src'), realpathSync(sharedDir)],
    'the existing scope keeps its source set and order, and the uncovered root shared/ is appended',
  );
});

test('an unknown project id is a PROJECT_NOT_FOUND error, not an idle reading', (t) => {
  const { projectPath, settingsPath } = createProject(t);
  const job = createArchguardRefreshJob({
    resolveProjectPath: (projectId) => (projectId === 'project-1' ? projectPath : null),
    settingsPath,
    spawnImpl: makeSpawn(() => {}).spawn,
    hasSystemdRun: () => false,
    duplicatesRefresh: STUB_DUPLICATES,
  });

  for (const call of [() => job.start('nope'), () => job.status('nope')]) {
    assert.throws(call, (failure: unknown) => {
      assert.ok(failure instanceof Error);
      assert.equal((failure as Error & { code?: string }).code, 'PROJECT_NOT_FOUND');
      return true;
    });
  }
});

/**
 * The real-CLI arm (AC2/AC3). The defect this task fixes lives in ArchGuard's own
 * project-root derivation (`path.dirname(path.resolve(workDir))`), which an injected
 * spawn can never exercise. So this leg runs the resolved ArchGuard CLI twice: once
 * into the OLD nested work-dir as a negative control, then once through the
 * production job (real spawn, duplicates stub), and reads the manifest the swap
 * published.
 */
test('the real CLI marks no scope outsideProjectRoot when staging is one level under the project root', async (t) => {
  const projectPath = mkdtempSync(path.join(tmpdir(), 'archguard-refresh-real-'));
  t.after(() => rmSync(projectPath, { recursive: true, force: true }));
  const srcDir = path.join(projectPath, 'src');
  mkdirSync(srcDir, { recursive: true });
  writeFileSync(
    path.join(srcDir, 'adder.ts'),
    'export function add(a: number, b: number): number {\n  return a + b;\n}\n',
    'utf8',
  );
  writeFileSync(path.join(projectPath, 'package.json'), '{"name":"refresh-probe","private":true}\n', 'utf8');

  const resolved = createRefreshSpawner().resolveCli(projectPath, '');
  if ('error' in resolved) {
    console.error(`[AC2] could not resolve the ArchGuard CLI: ${resolved.error}`);
    t.skip('the ArchGuard CLI is not resolvable in this environment');
    return;
  }
  console.log(`[AC2] resolved ArchGuard CLI: ${resolved.cliPath}`);

  type ManifestScope = { key?: string; sources?: string[]; outsideProjectRoot?: boolean };
  const readScopes = (manifestPath: string): ManifestScope[] => {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { scopes?: ManifestScope[] };
    return parsed.scopes ?? [];
  };

  // Negative control: the OLD nested work-dir reproduces the defect.
  const oldWorkDir = path.join(projectPath, '.archguard', 'refresh', 'probe-job');
  mkdirSync(path.dirname(oldWorkDir), { recursive: true });
  const oldRun = spawnSync(
    process.execPath,
    [resolved.cliPath, 'analyze', '-s', srcDir, '--lang', 'typescript', '-f', 'json', '--work-dir', oldWorkDir],
    { cwd: projectPath, encoding: 'utf8', timeout: 180_000 },
  );
  assert.equal(oldRun.status, 0, `the negative-control CLI run must exit 0 (stderr: ${oldRun.stderr ?? ''})`);
  const oldScopes = readScopes(path.join(oldWorkDir, 'query', 'manifest.json'));
  const oldOutside = oldScopes.filter((scope) => scope.outsideProjectRoot === true);
  console.log(`[AC2] old work-dir scopes (${oldScopes.length}): ${JSON.stringify(oldScopes)}`);
  console.log(`[AC2] old work-dir outsideProjectRoot count: ${oldOutside.length}`);
  assert.ok(
    oldOutside.length >= 1,
    'the old nested work-dir must reproduce the outsideProjectRoot defect (negative control)',
  );

  // Positive arm: the production job with the real spawn (injected only to record argv).
  const settingsPath = path.join(projectPath, 'server.settings.json');
  writeJson(settingsPath, {
    architecture: { refresh: { cliPath: resolved.cliPath, timeoutMs: 180_000, memoryLimitMb: 0 } },
  });
  const spawnCalls: SpawnCall[] = [];
  const recordingSpawn = ((command: string, args: readonly string[], options: Record<string, unknown>) => {
    spawnCalls.push({ command, args: [...args], options });
    return spawn(command, args, options);
  }) as unknown as RefreshSpawn;
  const job = createArchguardRefreshJob({
    resolveProjectPath: () => projectPath,
    settingsPath,
    spawnImpl: recordingSpawn,
    hasSystemdRun: () => false,
    duplicatesRefresh: STUB_DUPLICATES,
  });

  job.start('project-1');
  await waitFor(() => job.status('project-1').state !== 'running', 180_000);

  const status = job.status('project-1');
  console.log(`[AC2/AC3] job state=${status.state} exitCode=${status.exitCode} error=${status.error ?? 'null'}`);
  assert.equal(
    status.state,
    'succeeded',
    `the real refresh must succeed (stderr tail: ${status.stderrTail.join(' | ')})`,
  );

  const call = spawnCalls[0];
  assert.ok(call !== undefined, 'the production job must spawn the real CLI');
  const workDir = workDirOf(call);
  console.log(`[AC3] spawn argv: ${process.execPath} ${call.args.join(' ')}`);
  console.log(`[AC3] --work-dir parent: ${path.dirname(workDir)} (project root: ${projectPath})`);
  assert.equal(path.dirname(workDir), projectPath, 'the real spawn must stage directly under the project root');
  assert.ok(
    workDir.startsWith(path.join(projectPath, '.archguard-staging-')),
    'the real spawn must use <project>/.archguard-staging-<jobId>',
  );

  const liveManifestPath = path.join(projectPath, '.archguard', 'query', 'manifest.json');
  const liveScopes = readScopes(liveManifestPath);
  const liveOutside = liveScopes.filter((scope) => scope.outsideProjectRoot === true);
  console.log(`[AC2] published live scopes (${liveScopes.length}): ${JSON.stringify(liveScopes)}`);
  console.log(`[AC2] published live outsideProjectRoot count: ${liveOutside.length}`);
  assert.ok(liveScopes.length >= 1, 'the published manifest must carry the analysed scope');
  assert.equal(liveOutside.length, 0, 'no published scope may be flagged outsideProjectRoot');
  const root = path.resolve(projectPath);
  for (const scope of liveScopes) {
    for (const source of scope.sources ?? []) {
      const absolute = path.resolve(root, source);
      assert.ok(
        absolute === root || absolute.startsWith(`${root}${path.sep}`),
        `scope source ${source} must be inside the project root`,
      );
    }
  }
});
