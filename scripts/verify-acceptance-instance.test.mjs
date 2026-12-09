/**
 * Criterion for `scripts/verify-acceptance-instance.mjs`'s evidence checker.
 *
 * WHAT THIS FILE IS THE READING OF. The checker is the part of the acceptance environment that
 * must not be able to lie: it must reject a damaged or rewritten evidence bundle even when the
 * outer digest has been recomputed. Each negative control below starts from a COMPLETE, valid
 * evidence bundle, applies one named mutation, rewrites every artifact the mutation touches and
 * recomputes `contentSha256`, and then runs the REAL CLI
 * `node scripts/verify-acceptance-instance.mjs --check-evidence <file> --json`. A checker that
 * accepted any of them would be a false green.
 *
 * The positive control runs the same CLI on the untouched fixture and requires exit 0.
 *
 * The real OS probe is NOT run here: this file is about the checker's load-bearing arms, and the
 * canonical `docs/evidence/isolated-acceptance-environment.json` is checked by its own AC command
 * after the real probe has produced it.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { MUTABLE_ENV_KEYS } from './acceptance-instance.mjs';
import { EVIDENCE_SCHEMA_VERSION, EVIDENCE_TASK } from './verify-acceptance-instance.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'verify-acceptance-instance.mjs');
const ARTIFACT_DIRECTORY = 'docs/evidence/isolated-acceptance-environment';
const CANDIDATE = 'a'.repeat(40);
const TREE = 'b'.repeat(40);
const REBUILT = 'e'.repeat(40);

/** @param {Buffer|string} value */
function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** @param {any} evidence @returns {any} */
function withContentSha(evidence) {
  const copy = { ...evidence };
  delete copy.contentSha256;
  return { ...copy, contentSha256: sha256(JSON.stringify(copy)) };
}

/** The complete fixture bundle: generated readings, raw artifacts, screenshots and evidence. @returns {any} */
function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-evidence-checker-'));
  const artifactDir = path.join(root, ARTIFACT_DIRECTORY);
  const rawDir = path.join(artifactDir, 'raw');
  fs.mkdirSync(rawDir, { recursive: true });
  const stateRoot = path.join(root, 'state');
  const instanceUrl = 'http://127.0.0.1:45678';
  const instancePort = 45678;
  const username = 'acceptance_fixture';

  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
  fs.writeFileSync(path.join(artifactDir, 'cycle1-after-login.png'), png);
  fs.writeFileSync(path.join(artifactDir, 'cycle1-session.png'), png);

  const identity = {
    unit: 'claudecodeui-server.service',
    mainPid: 3533418,
    procStart: '123456',
    invocationId: 'c'.repeat(32),
    startIdentity: `${'c'.repeat(32)}@374176167118`,
    activeState: 'active',
    controlGroup: '/user.slice/user-1004.slice/user@1004.service/app.slice/claudecodeui-server.service',
  };
  const production = {
    url: 'http://127.0.0.1:3001',
    unit: 'claudecodeui-server.service',
    port: 3001,
    before: { sampledAt: '2026-01-01T00:00:00.000Z', httpStatus: 200, status: 'ok', buildSha: 'd'.repeat(40), identity },
    during: { sampledAt: '2026-01-01T00:01:00.000Z', httpStatus: 200, status: 'ok', buildSha: 'd'.repeat(40), identity },
    after: { sampledAt: '2026-01-01T00:02:00.000Z', httpStatus: 200, status: 'ok', buildSha: 'd'.repeat(40), identity },
    productionStopCalls: 0,
    productionRestartCalls: 0,
    productionWriteRequests: 0,
  };

  /** @type {Record<string, any>} */
  const rawRecords = {
    [`${ARTIFACT_DIRECTORY}/raw/production-before.json`]: production.before,
    [`${ARTIFACT_DIRECTORY}/raw/production-during.json`]: production.during,
    [`${ARTIFACT_DIRECTORY}/raw/production-after.json`]: production.after,
    [`${ARTIFACT_DIRECTORY}/raw/build-server.json`]: { gitSha: CANDIDATE, builtAt: '2026-01-01T00:00:00.000Z' },
    [`${ARTIFACT_DIRECTORY}/raw/build-client.json`]: { gitSha: CANDIDATE, builtAt: '2026-01-01T00:00:00.000Z' },
    [`${ARTIFACT_DIRECTORY}/raw/client-index.html`]: '<!doctype html><title>fixture</title>',
    [`${ARTIFACT_DIRECTORY}/raw/faults.json`]: [
      { arm: 'after-spawn', exitCode: 1, cleanup: { ownedResidualProcesses: 0, ownedResidualScopes: 0, ownedResidualListeners: 0 }, sentinelUnchanged: true },
      { arm: 'after-auth', exitCode: 1, cleanup: { ownedResidualProcesses: 0, ownedResidualScopes: 0, ownedResidualListeners: 0 }, sentinelUnchanged: true },
      { arm: 'auth-failure', exitCode: 1, cleanup: { ownedResidualProcesses: 0, ownedResidualScopes: 0, ownedResidualListeners: 0 }, sentinelUnchanged: true },
      { arm: 'port-conflict', exitCode: 1, cleanup: { ownedResidualProcesses: 0, ownedResidualScopes: 0, ownedResidualListeners: 0 }, sentinelUnchanged: true, port: 45679, portOccupantAlive: true },
    ],
    [`${ARTIFACT_DIRECTORY}/raw/sentinel.json`]: { before: identity, after: identity, alive: true, unchanged: true },
  };
  // The remaining raw readings are filled once the evidence body exists; see `sync` below.
  /** @type {any} */
  const evidence = {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    task: EVIDENCE_TASK,
    generatedAt: '2026-01-01T00:00:00.000Z',
    ok: true,
    real: true,
    candidate: { sha: CANDIDATE, tree: TREE, worktree: root, clean: true },
    build: {
      server: {
        command: ['npm', 'run', 'build:server'],
        exitCode: 0,
        durationMs: 1000,
        buildInfo: { gitSha: CANDIDATE, builtAt: '2026-01-01T00:00:00.000Z' },
        artifacts: { entry: { path: '/snapshot/dist-server/server/index.js', sha256: '1'.repeat(64) }, buildInfo: { path: '/snapshot/dist-server/build-info.json', sha256: '2'.repeat(64) } },
        rawArtifact: { path: `${ARTIFACT_DIRECTORY}/raw/build-server.json` },
      },
      client: {
        command: ['npm', 'run', 'build:client'],
        exitCode: 0,
        durationMs: 1000,
        buildInfo: { gitSha: CANDIDATE, builtAt: '2026-01-01T00:00:00.000Z' },
        artifacts: { entry: { path: '/snapshot/dist/index.html', sha256: '3'.repeat(64) }, buildInfo: { path: '/snapshot/dist/build-info.json', sha256: '4'.repeat(64) } },
        rawArtifact: { path: `${ARTIFACT_DIRECTORY}/raw/build-client.json` },
      },
    },
    instance: {
      unit: 'cloudpit-acceptance-0123456789abcdef',
      url: instanceUrl,
      port: instancePort,
      candidateSha: CANDIDATE,
      treeSha: TREE,
      invocationId: '9'.repeat(32),
      mainPid: 4242,
      procStart: '987654',
      startIdentity: `${'9'.repeat(32)}@123`,
      cgroup: '/user.slice/user-1004.slice/user@1004.service/app.slice/cloudpit-acceptance-0123456789abcdef.service',
      callerCgroup: '/user.slice/user-1004.slice/user@1004.service/app.slice/run-r123.scope',
      resources: { memoryMaxBytes: 2147483648, memorySwapMaxBytes: 0, cpuQuotaPerSecUSec: 200000, tasksMax: 512 },
      buildSha: CANDIDATE,
      health: { status: 'ok', buildSha: CANDIDATE, checkedAt: '2026-01-01T00:00:00.000Z' },
      stateRoot,
      snapshotId: 'snapshot-1',
      snapshotDir: '/state/snapshots/snapshot-1',
    },
    isolation: {
      stateRoot,
      stateReal: stateRoot,
      env: Object.fromEntries(MUTABLE_ENV_KEYS.map((key) => [key, { value: path.join(stateRoot, key), realpath: path.join(stateRoot, key), insideStateRoot: true }])),
      productionStateCopies: 0,
      productionStateWrites: 0,
      realHomeSymlinks: 0,
      mutablePathEscapes: 0,
      implicitCredentialFallbacks: 0,
      database: { path: path.join(stateRoot, 'cloudpit', 'auth.db'), provenance: 'generated-fresh', importedFromRealHome: false, users: 1, usernames: [username], sessions: 1 },
      permissions: { stateRootMode: '700', credentialsMode: '600', secretsMode: '600' },
    },
    production,
    restore: {
      settingsResidentRestoreEnabled: false,
      scopeSweep: 'off',
      existingSessionsResumed: 0,
      residentRestoreStarted: 0,
      generatedCliProcesses: 0,
      realModelCalls: 0,
      observations: { processTreeReadable: true, logReadable: true, unitPids: [4242] },
    },
    browser: {
      real: true,
      loginPassed: true,
      projectOpened: true,
      sessionOpened: true,
      conversationVisible: true,
      routeMocksUsed: false,
      injectedToken: false,
      origin: instanceUrl,
      projectId: 'fixture-project',
      sessionId: 'fixture-session',
      networkOrigins: [instanceUrl],
      productionOriginRequests: 0,
      screenshots: [
        { label: 'cycle1-after-login.png', path: `${ARTIFACT_DIRECTORY}/cycle1-after-login.png`, sha256: sha256(png), bytes: png.length },
        { label: 'cycle1-session.png', path: `${ARTIFACT_DIRECTORY}/cycle1-session.png`, sha256: sha256(png), bytes: png.length },
      ],
    },
    cycles: [1, 2].map((index) => ({
      index,
      start: { exitCode: 0, launcherExited: true },
      statusAfterStart: { exitCode: 0, running: true, healthy: true, launcherExited: true },
      stop: { exitCode: 0, stopped: true, residuals: { ownedResidualProcesses: 0, ownedResidualScopes: 0, ownedResidualListeners: 0 } },
      statusAfterStop: { exitCode: 0, running: false, healthy: false },
    })),
    cyclesCompleted: 2,
    reuse: { sameUserId: true, sameProjectId: true, sameSessionId: true, restartPersistence: true, browserAfterRestart: true },
    rebuild: { performed: true, fromSha: CANDIDATE, toSha: REBUILT, healthBuildSha: REBUILT, statePreserved: true },
    idempotentStop: { exitCode: 0, idempotent: true, residuals: { ownedResidualProcesses: 0, ownedResidualScopes: 0, ownedResidualListeners: 0 } },
    residuals: { ownedResidualProcesses: 0, ownedResidualScopes: 0, ownedResidualListeners: 0, foreignStopCalls: 0, identityMismatchStopCalls: 0 },
    faults: rawRecords[`${ARTIFACT_DIRECTORY}/raw/faults.json`],
    sentinel: rawRecords[`${ARTIFACT_DIRECTORY}/raw/sentinel.json`],
    evidenceSecretLeaks: 0,
    artifacts: [],
  };

  const artifactPaths = new Set([
    ...Object.keys(rawRecords),
    `${ARTIFACT_DIRECTORY}/cycle1-after-login.png`,
    `${ARTIFACT_DIRECTORY}/cycle1-session.png`,
  ]);

  /** @type {any} */
  const fixture = {
    root,
    artifactDir,
    evidence,
    rawRecords,
    artifactPaths,
    /** Writes every artifact and the evidence, recomputing hashes and the outer digest. */
    sync() {
      for (const [relativePath, value] of Object.entries(rawRecords)) {
        const absolute = path.join(root, relativePath);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
      }
      if (!fs.existsSync(path.join(artifactDir, 'cycle1-after-login.png'))) {
        fs.writeFileSync(path.join(artifactDir, 'cycle1-after-login.png'), png);
      }
      if (!fs.existsSync(path.join(artifactDir, 'cycle1-session.png'))) {
        fs.writeFileSync(path.join(artifactDir, 'cycle1-session.png'), png);
      }
      evidence.artifacts = [...artifactPaths].map((relativePath) => {
        const absolute = path.join(root, relativePath);
        return { label: path.basename(relativePath), path: relativePath, sha256: sha256(fs.readFileSync(absolute)), bytes: fs.statSync(absolute).size };
      });
      const finalEvidence = withContentSha(evidence);
      const evidencePath = path.join(root, 'docs/evidence/isolated-acceptance-environment.json');
      fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
      fs.writeFileSync(evidencePath, `${JSON.stringify(finalEvidence, null, 2)}\n`);
      return { evidencePath, evidence: finalEvidence };
    },
  };
  // The raw readings for the structured halves are the evidence halves themselves.
  rawRecords[`${ARTIFACT_DIRECTORY}/raw/instance.json`] = evidence.instance;
  rawRecords[`${ARTIFACT_DIRECTORY}/raw/restore.json`] = evidence.restore;
  rawRecords[`${ARTIFACT_DIRECTORY}/raw/cycles.json`] = evidence.cycles;
  rawRecords[`${ARTIFACT_DIRECTORY}/raw/rebuild.json`] = evidence.rebuild;
  rawRecords[`${ARTIFACT_DIRECTORY}/raw/browser.json`] = evidence.browser;
  rawRecords[`${ARTIFACT_DIRECTORY}/raw/residuals.json`] = evidence.residuals;
  rawRecords[`${ARTIFACT_DIRECTORY}/raw/idempotent-stop.json`] = evidence.idempotentStop;
  return fixture;
}

/** @param {any} fixture @param {string} [evidencePath] */
function check(fixture, evidencePath = path.join(fixture.root, 'docs/evidence/isolated-acceptance-environment.json')) {
  return spawnSync(process.execPath, [SCRIPT, '--check-evidence', evidencePath, '--json'], {
    cwd: fixture.root,
    encoding: 'utf8',
    timeout: 60_000,
  });
}

/** @param {string} output @returns {{ok?: boolean, errors: string[]}} */
function parse(output) {
  return JSON.parse(String(output).trim().split('\n').pop() ?? '');
}
// ---------------------------- TESTS ----------------------------

test('the complete fixture is accepted by the real checker CLI', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const { evidencePath } = fixture.sync();
  const result = check(fixture, evidencePath);
  assert.equal(result.status, 0, `a valid bundle must pass: ${result.stdout}\n${result.stderr}`);
  const reading = parse(result.stdout);
  assert.equal(reading.ok, true);
  assert.deepEqual(reading.errors, []);
});

test('a deleted browser screenshot fails the checker', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const { evidencePath } = fixture.sync();
  fs.rmSync(path.join(fixture.root, fixture.evidence.browser.screenshots[0].path));
  const result = check(fixture, evidencePath);
  assert.notEqual(result.status, 0, 'a missing screenshot must not pass');
  assert.ok(parse(result.stdout).errors.some((entry) => /screenshot|missing/i.test(entry)), result.stdout);
});

test('a deleted production during sample fails the checker', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const { evidencePath } = fixture.sync();
  fs.rmSync(path.join(fixture.root, `${ARTIFACT_DIRECTORY}/raw/production-during.json`));
  const result = check(fixture, evidencePath);
  assert.notEqual(result.status, 0, 'a missing during-phase sample must not pass');
  assert.match(result.stdout, /production-during|missing/i);
});

test('a missing fault arm fails the checker even when the outer digest is recomputed', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const faultsPath = `${ARTIFACT_DIRECTORY}/raw/faults.json`;
  fixture.evidence.faults = fixture.evidence.faults.filter((/** @type {any} */ arm) => arm.arm !== 'after-auth');
  fixture.rawRecords[faultsPath] = fixture.evidence.faults;
  const { evidencePath } = fixture.sync();
  const result = check(fixture, evidencePath);
  assert.notEqual(result.status, 0, 'three arms must not satisfy the four-arm requirement');
  assert.ok(parse(result.stdout).errors.some((entry) => /after-auth/.test(entry)), result.stdout);
});

test('a mutated buildSha fails the checker', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  fixture.evidence.instance.buildSha = 'f'.repeat(40);
  fixture.evidence.instance.health.buildSha = 'f'.repeat(40);
  const { evidencePath } = fixture.sync();
  const result = check(fixture, evidencePath);
  assert.notEqual(result.status, 0);
  assert.ok(parse(result.stdout).errors.some((entry) => /buildSha/.test(entry)), result.stdout);
});

test('a negative residual count fails the checker', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  fixture.evidence.residuals.ownedResidualProcesses = -1;
  const { evidencePath } = fixture.sync();
  const result = check(fixture, evidencePath);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /negative count|ownedResidualProcesses/);
});

test('a rewritten reading fails against the persisted raw artifact even with a fresh outer digest', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  const { evidencePath } = fixture.sync();
  // Mutate only the evidence file (the raw production reading keeps the true value) and recompute
  // the outer digest — the exact "rewrite the reading and re-hash" attack.
  const evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
  evidence.production.before.buildSha = 'f'.repeat(40);
  const rewritten = withContentSha(evidence);
  fs.writeFileSync(evidencePath, `${JSON.stringify(rewritten, null, 2)}\n`);
  const result = check(fixture, evidencePath);
  assert.notEqual(result.status, 0, 'a rewritten reading must fail against its raw artifact');
  assert.ok(parse(result.stdout).errors.some((entry) => /production-before/.test(entry)), result.stdout);
});

test('a false ok flag and a missing evidence file both fail', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  fixture.evidence.ok = false;
  const { evidencePath } = fixture.sync();
  const result = check(fixture, evidencePath);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /ok/);

  const missing = check(fixture, path.join(fixture.root, 'docs/evidence/absent.json'));
  assert.notEqual(missing.status, 0);
  assert.match(missing.stdout, /unreadable/);
});

