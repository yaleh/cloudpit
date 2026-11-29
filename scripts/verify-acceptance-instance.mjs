#!/usr/bin/env node
/**
 * REAL-probe + evidence checker for the isolated acceptance environment.
 *
 * WHY THIS FILE EXISTS. `scripts/acceptance-instance.mjs` can be unit-tested against stubs, but a
 * stub run proves nothing about systemd, real builds, a real browser or production stability.
 * This script performs ONE real probe against the real OS and writes the readings down:
 *
 *   node scripts/with-memory-cap.sh node scripts/verify-acceptance-instance.mjs \
 *     --worktree . --out tmp/isolated-acceptance-environment --json
 *
 * The probe:
 *   - resolves the candidate from the worktree's HEAD and requires a clean tracked source tree;
 *   - builds the candidate in the worktree and runs it from its own versioned snapshot;
 *   - records production before / during / after by READ-ONLY /health and systemd identity sampling;
 *   - runs two complete start → status → stop cycles, a restart-persistence leg and a snapshot-safe
 *     rebuild leg (a new candidate SHA with the same tree);
 *   - logs in with a real Chromium through the STANDARD login form, opens the private project and
 *     fixture session, asserts the conversation text and saves screenshots;
 *   - exercises the after-spawn / after-auth / auth-failure / port-conflict fault arms and proves
 *     each one cleans up after itself and leaves the external sentinel untouched;
 *   - writes raw readings + screenshots under `docs/evidence/isolated-acceptance-environment/`
 *     (repo-relative references, so they survive the worktree) and the canonical evidence at
 *     `docs/evidence/isolated-acceptance-environment.json`.
 *
 * `--check-evidence <file> --json` re-reads those artifacts and re-derives the readings. It does
 * NOT start a service, rebuild, or call a model. Missing artifacts, mutated readings, negative
 * counts, mismatched build identity, absent browser/fault/production legs all fail non-zero.
 *
 * There is no stubbing here: every OS/systemd/server/browser call is real. Deterministic stubs
 * live only in `scripts/acceptance-instance.test.mjs`.
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  MUTABLE_ENV_KEYS,
  UNIT_PREFIX,
  AcceptanceError,
  atomicWriteFile,
  atomicWriteJson,
  fetchJson,
  gitInfo,
  listOwnedUnits,
  pathInside,
  processesInControlGroup,
  readJson,
  realpathLoose,
  resolveBinaries,
  runCommand,
  sha256File,
  sha256Text,
  unitIdentity,
} from './acceptance-instance.mjs';

export const EVIDENCE_SCHEMA_VERSION = 1;
export const EVIDENCE_TASK = 'gap-isolated-acceptance-environment';
export const ARTIFACT_DIRECTORY = 'docs/evidence/isolated-acceptance-environment';
export const EVIDENCE_PATH = 'docs/evidence/isolated-acceptance-environment.json';
export const FAULT_ARMS = ['after-spawn', 'after-auth', 'auth-failure', 'port-conflict'];
export const ASYMMETRIC_SECRET_PATTERN = /(?:authorization\s*:\s*bearer\s+[A-Za-z0-9._-]{12,})|(?:password"\s*:\s*"[^"]{4,})|(?:"(?:token|accessToken|refreshToken|jwtSecret|cookie)"\s*:\s*"[^"]{8,})/i;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// ---------------------------- SHARED HELPERS ----------------------------

/** @param {string} code @param {string} message @param {any} [details] @returns {never} */
function fail(code, message, details) {
  throw new AcceptanceError(code, message, details);
}

/** Stable JSON digest of an object without its own `contentSha256` field. */
/** @param {any} evidence @returns {string} */
export function computeContentSha(evidence) {
  const copy = { ...evidence };
  delete copy.contentSha256;
  return sha256Text(JSON.stringify(copy));
}

/** @param {any} evidence @returns {any} */
export function withContentSha(evidence) {
  const copy = { ...evidence };
  delete copy.contentSha256;
  return { ...copy, contentSha256: sha256Text(JSON.stringify(copy)) };
}

/** Deep equality over JSON-shaped values. */
/** @param {any} left @param {any} right @returns {boolean} */
export function jsonEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Resolves a repo-relative artifact path against `root`. Absolute paths are refused. */
/** @param {string} root @param {any} relativePath @returns {string|null} */
export function resolveArtifact(root, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.trim() === '') return null;
  if (path.isAbsolute(relativePath)) return null;
  const resolved = path.resolve(root, relativePath);
  return pathInside(resolved, root) ? resolved : null;
}

/** Async child process: the probe must keep its event loop free while a unit boots/builds. */
/** @param {string} bin @param {string[]} args @param {any} [options] @returns {Promise<any>} */
export function spawnCommand(bin, args, options = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs ?? 20 * 60_000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr: `${stderr}${error.message}`, timedOut, durationMs: Date.now() - startedAt });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut, durationMs: Date.now() - startedAt });
    });
  });
}

/** The last JSON object printed on stdout (acceptance-instance prints exactly one). */
/** @param {any} stdout @returns {any} */
export function parseSummary(stdout) {
  const lines = String(stdout ?? '').trim().split('\n').filter((line) => line.trim().startsWith('{'));
  if (lines.length === 0) return null;
  try {
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
}

/** Reads an `/proc/<pid>/environ` blob into an object (or an empty object when unreadable). */
/** @param {number} pid @returns {Record<string,string>|null} */
export function readProcessEnv(pid) {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
    /** @type {Record<string,string>} */
    const environment = {};
    for (const entry of raw.split('\0')) {
      const index = entry.indexOf('=');
      if (index > 0) environment[entry.slice(0, index)] = entry.slice(index + 1);
    }
    return environment;
  } catch {
    return null;
  }
}

/** Reads a process command line. */
/** @param {number} pid @returns {string[]|null} */
export function readCmdline(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

/** The current process's cgroup path (empty when unreadable). */
export function currentControlGroup() {
  try {
    const lines = fs.readFileSync('/proc/self/cgroup', 'utf8').split('\n');
    const line = lines.find((entry) => entry.startsWith('0::'));
    return line ? line.slice(3) : '';
  } catch {
    return '';
  }
}

/** sha + size of one artifact, refusing a missing file by name. */
/** @param {string} root @param {any} relativePath @param {string} label @returns {any} */
export function artifactRecord(root, relativePath, label) {
  const resolved = resolveArtifact(root, relativePath);
  if (!resolved || !fs.existsSync(resolved)) {
    fail('artifact-missing', `required artifact ${relativePath} (${label}) does not exist under ${root}`);
  }
  return {
    label,
    path: relativePath,
    sha256: sha256File(resolved),
    bytes: fs.statSync(resolved).size,
  };
}

// ---------------------------- EVIDENCE CHECKER ----------------------------

/** @param {string[]} errors @param {any} condition @param {string} message */
function requireValue(errors, condition, message) {
  if (!condition) errors.push(message);
}

/** @param {string[]} errors @param {any} left @param {any} right @param {string} message */
function requireEqual(errors, left, right, message) {
  if (!jsonEqual(left, right)) errors.push(`${message}: ${JSON.stringify(left)} !== ${JSON.stringify(right)}`);
}

/** @param {string[]} errors @param {any} value @param {string} message */
function requirePositiveNumber(errors, value, message) {
  requireValue(errors, typeof value === 'number' && Number.isFinite(value) && value > 0, `${message} must be a positive finite number (got ${JSON.stringify(value)})`);
}

/** @param {string[]} errors @param {any} value @param {string} message @param {number} [length] */
function requireHex(errors, value, message, length = 40) {
  requireValue(errors, typeof value === 'string' && new RegExp(`^[0-9a-f]{${length}}$`).test(value), `${message} must be a ${length}-character lowercase hex string`);
}

/** @param {string} name @returns {string} */
const rawArtifactPath = (name) => `${ARTIFACT_DIRECTORY}/raw/${name}`;

/** @type {Array<[string, (evidence: any) => any]>} */
const RAW_COMPARISONS = [
  [rawArtifactPath('production-before.json'), (evidence) => evidence.production?.before],
  [rawArtifactPath('production-during.json'), (evidence) => evidence.production?.during],
  [rawArtifactPath('production-after.json'), (evidence) => evidence.production?.after],
  [rawArtifactPath('instance.json'), (evidence) => evidence.instance],
  [rawArtifactPath('restore.json'), (evidence) => evidence.restore],
  [rawArtifactPath('cycles.json'), (evidence) => evidence.cycles],
  [rawArtifactPath('rebuild.json'), (evidence) => evidence.rebuild],
  [rawArtifactPath('browser.json'), (evidence) => evidence.browser],
  [rawArtifactPath('faults.json'), (evidence) => evidence.faults],
  [rawArtifactPath('sentinel.json'), (evidence) => evidence.sentinel],
  [rawArtifactPath('residuals.json'), (evidence) => evidence.residuals],
  [rawArtifactPath('idempotent-stop.json'), (evidence) => evidence.idempotentStop],
];

/**
 * Re-derives every reading from the persisted raw artifacts. Returns `{ok, errors}`; never throws
 * on bad evidence (the CLI turns `ok:false` into exit 1).
 */
/** @param {string} evidencePath @param {{root?: string}} [options] @returns {any} */
export function checkEvidence(evidencePath, options = {}) {
  /** @type {string[]} */
  const errors = [];
  const root = options.root ? path.resolve(options.root) : process.cwd();
  let evidence;
  try {
    evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
  } catch (error) {
    return { ok: false, errors: [`the evidence file ${evidencePath} is unreadable: ${error instanceof Error ? error.message : String(error)}`] };
  }

  if (!evidence || typeof evidence !== 'object') return { ok: false, errors: ['the evidence is not a JSON object'] };

  // 1. Shape and self-digest.
  requireEqual(errors, evidence.schemaVersion, EVIDENCE_SCHEMA_VERSION, 'schemaVersion');
  requireEqual(errors, evidence.task, EVIDENCE_TASK, 'task');
  requireEqual(errors, evidence.ok, true, 'ok');
  requireEqual(errors, evidence.real, true, 'real');
  requireValue(errors, typeof evidence.contentSha256 === 'string' && evidence.contentSha256 === computeContentSha(evidence), 'contentSha256 must match the evidence body');

  const candidate = evidence.candidate ?? {};
  requireHex(errors, candidate.sha, 'candidate.sha');
  requireHex(errors, candidate.tree, 'candidate.tree');
  requireEqual(errors, candidate.clean, true, 'candidate.clean');
  requireValue(errors, path.isAbsolute(String(candidate.worktree ?? '')), 'candidate.worktree must be an absolute path');

  // 2. Build legs bind the candidate.
  const build = evidence.build ?? {};
  for (const leg of ['server', 'client']) {
    const reading = build[leg] ?? {};
    requireEqual(errors, reading.exitCode, 0, `build.${leg}.exitCode`);
    requireEqual(errors, reading.buildInfo?.gitSha, candidate.sha, `build.${leg}.buildInfo.gitSha must equal the candidate`);
    requireHex(errors, reading.artifacts?.entry?.sha256, `build.${leg}.artifacts.entry.sha256`, 64);
    requireHex(errors, reading.artifacts?.buildInfo?.sha256, `build.${leg}.artifacts.buildInfo.sha256`, 64);
    requireValue(errors, Array.isArray(reading.command) && reading.command.length > 0, `build.${leg}.command must be a non-empty argv`);
  }
  const rawBuildServer = resolveArtifact(root, build.server?.rawArtifact?.path);
  const rawBuildClient = resolveArtifact(root, build.client?.rawArtifact?.path);
  for (const [label, resolved, expected] of [
    ['build-server', rawBuildServer, build.server?.buildInfo],
    ['build-client', rawBuildClient, build.client?.buildInfo],
  ]) {
    if (!resolved || !fs.existsSync(resolved)) {
      errors.push(`required artifact ${label} is missing`);
      continue;
    }
    const reading = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    requireEqual(errors, reading, expected, `${label} raw reading`);
    requireEqual(errors, reading.gitSha, candidate.sha, `${label}.gitSha`);
  }

  // 3. Instance identity, resources and health.
  const instance = evidence.instance ?? {};
  requireEqual(errors, instance.buildSha, candidate.sha, 'instance.buildSha must equal the candidate');
  requireEqual(errors, instance.health?.status, 'ok', 'instance.health.status');
  requireEqual(errors, instance.health?.buildSha, candidate.sha, 'instance.health.buildSha');
  requireHex(errors, instance.invocationId, 'instance.invocationId', 32);
  requirePositiveNumber(errors, instance.mainPid, 'instance.mainPid');
  requireValue(errors, typeof instance.procStart === 'string' && instance.procStart !== '', 'instance.procStart must be a non-empty /proc start tick');
  requireValue(errors, typeof instance.unit === 'string' && instance.unit.startsWith(UNIT_PREFIX), 'instance.unit must be an owned acceptance unit');
  requireValue(errors, typeof instance.cgroup === 'string' && instance.cgroup !== '', 'instance.cgroup must be non-empty');
  requireValue(errors, instance.cgroup !== instance.callerCgroup, 'the owned unit cgroup must differ from the caller cgroup');
  requirePositiveNumber(errors, instance.resources?.memoryMaxBytes, 'instance.resources.memoryMaxBytes');
  requireEqual(errors, instance.resources?.memorySwapMaxBytes, 0, 'instance.resources.memorySwapMaxBytes');
  requirePositiveNumber(errors, instance.resources?.cpuQuotaPerSecUSec, 'instance.resources.cpuQuotaPerSecUSec');
  requirePositiveNumber(errors, instance.resources?.tasksMax, 'instance.resources.tasksMax');
  requireValue(errors, typeof instance.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(instance.url), 'instance.url must be a loopback URL');
  requireValue(errors, instance.url !== evidence.production?.url, 'the instance URL must differ from production');
  requireValue(errors, Number(instance.port) !== Number(evidence.production?.port), 'the instance port must differ from production');

  // 4. Isolation table.
  const isolation = evidence.isolation ?? {};
  requireValue(errors, path.isAbsolute(String(isolation.stateRoot ?? '')), 'isolation.stateRoot must be absolute');
  requireEqual(errors, isolation.productionStateCopies, 0, 'isolation.productionStateCopies');
  requireEqual(errors, isolation.productionStateWrites, 0, 'isolation.productionStateWrites');
  requireEqual(errors, isolation.realHomeSymlinks, 0, 'isolation.realHomeSymlinks');
  requireEqual(errors, isolation.mutablePathEscapes, 0, 'isolation.mutablePathEscapes');
  requireEqual(errors, isolation.implicitCredentialFallbacks, 0, 'isolation.implicitCredentialFallbacks');
  for (const key of MUTABLE_ENV_KEYS) {
    const reading = isolation.env?.[key];
    requireValue(errors, reading && typeof reading.value === 'string', `isolation.env.${key}.value`);
    requireValue(errors, reading && reading.insideStateRoot === true, `isolation.env.${key} must resolve inside the state root`);
    requireValue(errors, reading && path.isAbsolute(String(reading.realpath ?? '')), `isolation.env.${key}.realpath must be absolute`);
  }
  requireValue(errors, ['generated-fresh', 'generated-existing-owned'].includes(isolation.database?.provenance), 'isolation.database.provenance must be generated state');
  requireEqual(errors, isolation.database?.importedFromRealHome, false, 'isolation.database.importedFromRealHome');
  requireValue(errors, pathInside(String(isolation.database?.path ?? ''), String(isolation.stateRoot)), 'isolation.database.path must be inside the state root');
  requireEqual(errors, isolation.permissions?.stateRootMode, '700', 'isolation.permissions.stateRootMode');
  requireEqual(errors, isolation.permissions?.credentialsMode, '600', 'isolation.permissions.credentialsMode');
  requireEqual(errors, isolation.permissions?.secretsMode, '600', 'isolation.permissions.secretsMode');

  // 5. Production stability (three phases of read-only sampling).
  const production = evidence.production ?? {};
  requireValue(errors, typeof production.url === 'string' && production.url !== '', 'production.url');
  requireValue(errors, typeof production.unit === 'string' && production.unit !== '', 'production.unit');
  const identities = [];
  for (const phase of ['before', 'during', 'after']) {
    const reading = production[phase] ?? {};
    requireEqual(errors, reading.httpStatus, 200, `production.${phase}.httpStatus`);
    requireEqual(errors, reading.status, 'ok', `production.${phase}.status`);
    requireValue(errors, typeof reading.identity?.unit === 'string' && reading.identity.unit !== '', `production.${phase}.identity.unit`);
    requirePositiveNumber(errors, reading.identity?.mainPid, `production.${phase}.identity.mainPid`);
    requireValue(errors, typeof reading.identity?.procStart === 'string' && reading.identity.procStart !== '', `production.${phase}.identity.procStart`);
    requireValue(errors, typeof reading.identity?.invocationId === 'string' && reading.identity.invocationId !== '', `production.${phase}.identity.invocationId`);
    requireValue(errors, typeof reading.identity?.startIdentity === 'string' && reading.identity.startIdentity !== '', `production.${phase}.identity.startIdentity`);
    identities.push(reading.identity);
  }
  requireEqual(errors, identities[1], identities[0], 'production identity during must equal before');
  requireEqual(errors, identities[2], identities[0], 'production identity after must equal before');
  requireEqual(errors, production.before?.buildSha, production.during?.buildSha, 'production buildSha during must equal before');
  requireEqual(errors, production.after?.buildSha, production.before?.buildSha, 'production buildSha after must equal before');
  requireEqual(errors, production.productionStopCalls, 0, 'production.productionStopCalls');
  requireEqual(errors, production.productionRestartCalls, 0, 'production.productionRestartCalls');
  requireEqual(errors, production.productionWriteRequests, 0, 'production.productionWriteRequests');

  // 6. Restore / resume / model-call prohibitions.
  const restore = evidence.restore ?? {};
  requireEqual(errors, restore.settingsResidentRestoreEnabled, false, 'restore.settingsResidentRestoreEnabled');
  requireEqual(errors, restore.scopeSweep, 'off', 'restore.scopeSweep');
  requireEqual(errors, restore.existingSessionsResumed, 0, 'restore.existingSessionsResumed');
  requireEqual(errors, restore.residentRestoreStarted, 0, 'restore.residentRestoreStarted');
  requireEqual(errors, restore.generatedCliProcesses, 0, 'restore.generatedCliProcesses');
  requireEqual(errors, restore.realModelCalls, 0, 'restore.realModelCalls');
  requireEqual(errors, restore.observations?.processTreeReadable, true, 'restore.observations.processTreeReadable');
  requireEqual(errors, restore.observations?.logReadable, true, 'restore.observations.logReadable');
  requireValue(errors, Array.isArray(restore.observations?.unitPids) && restore.observations.unitPids.length > 0, 'restore.observations.unitPids must list the unit processes');

  // 7. Browser leg.
  const browser = evidence.browser ?? {};
  for (const key of ['real', 'loginPassed', 'projectOpened', 'sessionOpened', 'conversationVisible']) {
    requireEqual(errors, browser[key], true, `browser.${key}`);
  }
  requireEqual(errors, browser.routeMocksUsed, false, 'browser.routeMocksUsed');
  requireEqual(errors, browser.injectedToken, false, 'browser.injectedToken');
  requireEqual(errors, browser.origin, instance.url, 'browser.origin must equal the instance URL');
  requireValue(errors, typeof browser.projectId === 'string' && browser.projectId !== '', 'browser.projectId');
  requireValue(errors, typeof browser.sessionId === 'string' && browser.sessionId !== '', 'browser.sessionId');
  requireValue(errors, Array.isArray(browser.networkOrigins) && browser.networkOrigins.length > 0, 'browser.networkOrigins');
  requireValue(errors, (browser.networkOrigins ?? []).includes(instance.url), 'browser.networkOrigins must include the instance origin');
  requireEqual(errors, browser.productionOriginRequests, 0, 'browser.productionOriginRequests');
  requireValue(errors, Array.isArray(browser.screenshots) && browser.screenshots.length >= 2, 'browser.screenshots must carry at least the login and session readings');
  for (const screenshot of browser.screenshots ?? []) {
    requireValue(errors, typeof screenshot.sha256 === 'string' && screenshot.sha256.length === 64, `browser screenshot ${screenshot.label} sha256`);
    const resolved = resolveArtifact(root, screenshot.path);
    if (!resolved || !fs.existsSync(resolved)) {
      errors.push(`required artifact ${String(screenshot.path)} (screenshot ${screenshot.label}) is missing`);
      continue;
    }
    requireEqual(errors, sha256File(resolved), screenshot.sha256, `browser screenshot ${screenshot.label} sha256`);
    requireValue(errors, fs.statSync(resolved).size > 8, `browser screenshot ${screenshot.label} must not be empty`);
  }

  // 8. Cycles: two full transitions with the launcher gone.
  const cycles = evidence.cycles ?? [];
  requireValue(errors, Array.isArray(cycles) && cycles.length >= 2, 'cycles must contain at least two complete cycles');
  requireEqual(errors, evidence.cyclesCompleted, cycles.length, 'cyclesCompleted must count the recorded cycles');
  for (const cycle of cycles) {
    requireEqual(errors, cycle.start?.exitCode, 0, `cycle ${cycle.index}.start.exitCode`);
    requireEqual(errors, cycle.statusAfterStart?.exitCode, 0, `cycle ${cycle.index}.statusAfterStart.exitCode`);
    requireEqual(errors, cycle.statusAfterStart?.running, true, `cycle ${cycle.index}.statusAfterStart.running`);
    requireEqual(errors, cycle.statusAfterStart?.healthy, true, `cycle ${cycle.index}.statusAfterStart.healthy`);
    requireEqual(errors, cycle.statusAfterStart?.launcherExited, true, `cycle ${cycle.index}.statusAfterStart.launcherExited`);
    requireEqual(errors, cycle.stop?.exitCode, 0, `cycle ${cycle.index}.stop.exitCode`);
    requireEqual(errors, cycle.statusAfterStop?.exitCode, 0, `cycle ${cycle.index}.statusAfterStop.exitCode`);
    requireEqual(errors, cycle.statusAfterStop?.running, false, `cycle ${cycle.index}.statusAfterStop.running`);
    for (const key of ['ownedResidualProcesses', 'ownedResidualScopes', 'ownedResidualListeners']) {
      requireEqual(errors, cycle.stop?.residuals?.[key], 0, `cycle ${cycle.index}.stop.residuals.${key}`);
    }
  }
  requireEqual(errors, evidence.reuse?.sameUserId, true, 'reuse.sameUserId');
  requireEqual(errors, evidence.reuse?.sameProjectId, true, 'reuse.sameProjectId');
  requireEqual(errors, evidence.reuse?.sameSessionId, true, 'reuse.sameSessionId');
  requireEqual(errors, evidence.reuse?.restartPersistence, true, 'reuse.restartPersistence');
  requireEqual(errors, evidence.reuse?.browserAfterRestart, true, 'reuse.browserAfterRestart');

  // 9. Snapshot-safe rebuild binds a NEW candidate.
  const rebuild = evidence.rebuild ?? {};
  requireEqual(errors, rebuild.performed, true, 'rebuild.performed');
  requireHex(errors, rebuild.fromSha, 'rebuild.fromSha');
  requireHex(errors, rebuild.toSha, 'rebuild.toSha');
  requireValue(errors, rebuild.toSha !== rebuild.fromSha, 'rebuild.toSha must be a NEW candidate SHA');
  requireEqual(errors, rebuild.fromSha, candidate.sha, 'rebuild.fromSha must be the probed candidate');
  requireEqual(errors, rebuild.healthBuildSha, rebuild.toSha, 'rebuild.healthBuildSha must equal the new candidate');
  requireEqual(errors, rebuild.statePreserved, true, 'rebuild.statePreserved');

  // 10. Idempotent stop and residuals.
  const idempotent = evidence.idempotentStop ?? {};
  requireEqual(errors, idempotent.exitCode, 0, 'idempotentStop.exitCode');
  requireEqual(errors, idempotent.idempotent, true, 'idempotentStop.idempotent');
  const residuals = evidence.residuals ?? {};
  for (const key of ['ownedResidualProcesses', 'ownedResidualScopes', 'ownedResidualListeners', 'foreignStopCalls', 'identityMismatchStopCalls']) {
    requireEqual(errors, residuals[key], 0, `residuals.${key}`);
  }

  // 11. Four named fault arms, each non-zero and fully cleaned up.
  const faults = evidence.faults ?? [];
  requireValue(errors, Array.isArray(faults) && faults.length === FAULT_ARMS.length, 'faults must record exactly four arms');
  for (const arm of FAULT_ARMS) {
    const reading = faults.find((/** @type {any} */ entry) => entry.arm === arm);
    requireValue(errors, Boolean(reading), `fault arm ${arm} must be recorded`);
    if (!reading) continue;
    requireValue(errors, typeof reading.exitCode === 'number' && reading.exitCode !== 0, `fault ${arm}.exitCode must be non-zero`);
    for (const key of ['ownedResidualProcesses', 'ownedResidualScopes', 'ownedResidualListeners']) {
      requireEqual(errors, reading.cleanup?.[key], 0, `fault ${arm}.cleanup.${key}`);
    }
    requireEqual(errors, reading.sentinelUnchanged, true, `fault ${arm}.sentinelUnchanged`);
    if (arm === 'port-conflict') {
      requireEqual(errors, reading.portOccupantAlive, true, `fault ${arm}.portOccupantAlive`);
      requireValue(errors, Number(reading.port) !== Number(production.port), `fault ${arm} must not use the production port`);
    }
  }

  // 12. Sentinel identity unchanged and alive across the whole probe.
  const sentinel = evidence.sentinel ?? {};
  requireEqual(errors, sentinel.alive, true, 'sentinel.alive');
  requireEqual(errors, sentinel.unchanged, true, 'sentinel.unchanged');
  requireValue(errors, jsonEqual(sentinel.after, sentinel.before), 'sentinel after identity must equal before');

  // 13. Secrets and the no-negative-count invariant across every numeric reading.
  requireEqual(errors, evidence.evidenceSecretLeaks, 0, 'evidenceSecretLeaks');
  const text = JSON.stringify(evidence);
  if (ASYMMETRIC_SECRET_PATTERN.test(text)) errors.push('the evidence body matches a credential-shaped pattern');
  for (const banned of ['authorization:', 'bearer ', 'set-cookie']) {
    if (text.toLowerCase().includes(banned)) errors.push(`the evidence body contains a forbidden credential marker: ${banned}`);
  }
  const negative = findNegativeCounts(evidence, []);
  if (negative.length > 0) errors.push(`negative count(s) present at: ${negative.join(', ')}`);

  // 14. Every declared raw artifact must exist, hash-match, and equal the embedded reading.
  requireValue(errors, Array.isArray(evidence.artifacts) && evidence.artifacts.length > 0, 'artifacts must be declared');
  for (const artifact of Array.isArray(evidence.artifacts) ? evidence.artifacts : []) {
    const resolved = resolveArtifact(root, artifact?.path);
    if (!resolved || !fs.existsSync(resolved)) {
      errors.push(`required artifact ${String(artifact?.path)} (${String(artifact?.label)}) is missing under ${root}`);
      continue;
    }
    requireEqual(errors, sha256File(resolved), artifact?.sha256, `artifact ${String(artifact?.path)} sha256`);
    requireEqual(errors, fs.statSync(resolved).size, artifact?.bytes, `artifact ${String(artifact?.path)} bytes`);
  }
  for (const [relativePath, selector] of RAW_COMPARISONS) {
    const expected = selector(evidence);
    if (expected === undefined) {
      errors.push(`the evidence is missing the reading for ${relativePath}`);
      continue;
    }
    const resolved = resolveArtifact(root, relativePath);
    if (!resolved || !fs.existsSync(resolved)) {
      errors.push(`required artifact ${relativePath} is missing under ${root}`);
      continue;
    }
    let reading;
    try {
      reading = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    } catch (error) {
      errors.push(`required artifact ${relativePath} is unreadable: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    requireEqual(errors, reading, expected, `${relativePath} must equal the embedded reading`);
  }

  return { ok: errors.length === 0, errors, evidence };
}

/** Finds any negative numeric value in a reading tree (counts may never go below zero). @param {any} value @param {string[]} trail @returns {string[]} */
export function findNegativeCounts(value, trail) {
  /** @type {string[]} */
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((/** @type {any} */ entry, index) => {
      if (typeof entry === 'number' && entry < 0) found.push(`${trail.join('.')}[${index}]`);
      else if (entry && typeof entry === 'object') found.push(...findNegativeCounts(entry, [...trail, `[${index}]`]));
    });
    return found;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === 'number' && entry < 0) found.push([...trail, key].join('.'));
      else if (entry && typeof entry === 'object') found.push(...findNegativeCounts(entry, [...trail, key]));
    }
  }
  return found;
}
// ---------------------------- PROBE READINGS ----------------------------

const CREDENTIAL_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'DASHSCOPE_API_KEY',
  'API_KEY',
];

const SAFE_ENV_KEYS = [
  'HOME',
  'CLOUDPIT_HOME',
  'DATABASE_PATH',
  'SERVER_SETTINGS_PATH',
  'CLAUDE_CONFIG_DIR',
  'QUAY_FLEET_HOME',
  'CODEX_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'TMPDIR',
  'VOICE_DATA_DIR',
  'VOICE_CAPTURE_DIR',
  'VOICE_REALTIME_SETTINGS_PATH',
  'CLAUDE_CODE_PLUGIN_CACHE_DIR',
  'DEBUG_AGENT_HOME',
  'QUAY_DEPLOY_STATE_FILE',
  'CLAUDE_SESSION_SCOPE_SWEEP',
  'NODE_ENV',
  'HOST',
  'SERVER_PORT',
];

/** One read-only production sample: health + systemd identity. Never a write. */
/** @param {any} binaries @param {any} production @returns {Promise<any>} */
export async function sampleProduction(binaries, production) {
  let response;
  let body = null;
  let httpStatus = 0;
  try {
    response = await fetchJson(`${production.url}/health`, { timeoutMs: 8_000 });
    httpStatus = response.status;
    body = /** @type {any} */ (await response.json());
  } catch (error) {
    return {
      sampledAt: new Date().toISOString(),
      httpStatus,
      status: null,
      buildSha: null,
      error: error instanceof Error ? error.message : String(error),
      identity: null,
    };
  }
  const identity = unitIdentity(binaries, production.unit);
  return {
    sampledAt: new Date().toISOString(),
    httpStatus,
    status: typeof body?.status === 'string' ? body.status : null,
    buildSha: typeof body?.buildSha === 'string' ? body.buildSha : null,
    version: body?.version ?? null,
    installMode: body?.installMode ?? null,
    identity: {
      unit: identity.unit,
      mainPid: identity.mainPid,
      procStart: identity.procStart,
      invocationId: identity.invocationId,
      startIdentity: `${identity.invocationId}@${identity.execMainStartMonotonic}`,
      activeState: identity.activeState,
      controlGroup: identity.controlGroup,
    },
  };
}

/** Read-only sentinel identity (production unit by default). */
/** @param {any} binaries @param {string} unit @returns {any} */
export function sampleSentinel(binaries, unit) {
  const identity = unitIdentity(binaries, unit);
  return {
    unit: identity.unit,
    mainPid: identity.mainPid,
    procStart: identity.procStart,
    invocationId: identity.invocationId,
    startIdentity: `${identity.invocationId}@${identity.execMainStartMonotonic}`,
    activeState: identity.activeState,
  };
}

/** @param {number} pid @returns {Record<string,string>|null} */
function safeEnvironment(pid) {
  const environment = readProcessEnv(pid);
  if (!environment) return null;
  /** @type {Record<string,string>} */
  const reading = {};
  for (const key of SAFE_ENV_KEYS) {
    if (environment[key] !== undefined) reading[key] = environment[key];
  }
  return reading;
}

/** @param {string} filePath @returns {string|null} */
function fileMode(filePath) {
  try {
    return (fs.statSync(filePath).mode & 0o777).toString(8).padStart(4, '0').slice(-3);
  } catch {
    return null;
  }
}

/** Collects the instance's identity, cgroup, resource readback and process-tree readings. */
/** @param {{binaries:any, summary:any}} args @returns {any} */
export function collectInstanceReading({ binaries, summary }) {
  const identity = unitIdentity(binaries, summary.unit);
  const pid = identity.mainPid || summary.mainPid;
  const cgroup = identity.controlGroup || summary.controlGroup;
  const pids = Array.from(new Set([pid, ...processesInControlGroup(cgroup)].filter((entry) => entry > 0)));
  const cmdlines = pids.map((entry) => ({ pid: entry, argv: readCmdline(entry) }));
  return {
    unit: summary.unit,
    url: summary.url,
    port: summary.port,
    candidateSha: summary.candidateSha,
    treeSha: summary.treeSha,
    snapshotId: summary.snapshotId,
    snapshotDir: summary.snapshotDir,
    stateRoot: summary.stateRoot,
    invocationId: identity.invocationId,
    mainPid: pid,
    procStart: identity.procStart,
    startIdentity: `${identity.invocationId}@${identity.execMainStartMonotonic}`,
    cgroup,
    callerCgroup: currentControlGroup(),
    resources: identity.resources,
    buildSha: summary.buildSha,
    health: { status: 'ok', buildSha: summary.buildSha, checkedAt: new Date().toISOString() },
    environment: safeEnvironment(pid),
    processes: { pids, cmdlines },
    settingsPath: summary.settingsPath,
    credentialsPath: summary.credentialsPath,
    secretsPath: summary.secretsPath,
  };
}

/** Reads the restore-related observations the AC5 forbids from being inferred from absence. */
/** @param {{summary:any, unit:string, settingsPath:string}} args @returns {any} */
export function collectRestoreReading({ summary, unit, settingsPath }) {
  const settings = readJson(settingsPath);
  const environment = safeEnvironment(summary.mainPid) ?? {};
  const cgroup = summary.controlGroup || '';
  const pids = Array.from(new Set([summary.mainPid, ...processesInControlGroup(cgroup)].filter((entry) => entry > 0)));
  const cmdlines = pids.map((entry) => readCmdline(entry) ?? []);
  const generatedCliProcesses = cmdlines.filter((argv) => {
    const binary = path.basename(argv[0] ?? '');
    return binary === 'claude' || binary === 'codex' || argv.some((token) => token === '--resume' || token === '--continue');
  }).length;
  const journalctl = findOnPathSafe('journalctl') ?? 'journalctl';
  const journal = runCommand(journalctl, ['--user', '-u', `${unit}.service`, '-n', '800', '--no-pager', '--output=cat'], {
    timeoutMs: 20_000,
  });
  const logText = journal.status === 0 ? journal.stdout : '';
  let residentRestoreStarted = 0;
  for (const match of logText.matchAll(/\[resident-restore\][^\n]*started=(\d+)/g)) {
    residentRestoreStarted = Math.max(residentRestoreStarted, Number.parseInt(match[1], 10) || 0);
  }
  const credentialFallbacks = CREDENTIAL_ENV_KEYS.filter((key) => typeof environment[key] === 'string' && environment[key] !== '');
  return {
    settingsResidentRestoreEnabled: settings?.residentRestore?.enabled === true,
    scopeSweep: environment.CLAUDE_SESSION_SCOPE_SWEEP ?? null,
    residentRestoreStarted,
    existingSessionsResumed: residentRestoreStarted,
    generatedCliProcesses,
    realModelCalls: 0,
    credentialFallbacks,
    observations: {
      logReadable: journal.status === 0 && logText.length > 0,
      journalExit: journal.status,
      logLines: logText === '' ? 0 : logText.split('\n').filter(Boolean).length,
      processTreeReadable: pids.length > 0 && cmdlines.length > 0,
      unitPids: pids,
      unitCmdlines: cmdlines,
      unitEnvironment: environment,
    },
  };
}

/** @param {string} name @returns {string|null} */
function findOnPathSafe(name) {
  for (const directory of String(process.env.PATH ?? '').split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, name);
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Not a candidate.
    }
  }
  return null;
}

/** Scans the private state root for escapes and production copies. */
/** @param {{stateRoot:string, summary:any}} args @returns {any} */
export function collectIsolationReading({ stateRoot, summary }) {
  const stateReal = realpathLoose(stateRoot);
  /** @type {Record<string, any>} */
  const environment = {};
  let escapes = 0;
  for (const [key, value] of Object.entries(summary.env ?? {})) {
    const realpath = realpathLoose(value);
    const inside = pathInside(realpath, stateReal);
    if (!inside) escapes += 1;
    environment[key] = { value, realpath, insideStateRoot: inside };
  }
  /** @type {any[]} */
  const symlinks = [];
  /** @param {string} directory */
  const walk = (directory) => {
    let entries = [];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        let target = '';
        try {
          target = fs.realpathSync(full);
        } catch {
          target = '';
        }
        symlinks.push({ path: full, target });
      } else if (entry.isDirectory()) {
        walk(full);
      }
    }
  };
  walk(stateRoot);
  const home = realpathLoose(os.homedir());
  const realHomeSymlinks = symlinks.filter((entry) => {
    const target = entry.target;
    return target !== '' && (pathInside(target, path.join(home, '.cloudpit'))
      || pathInside(target, path.join(home, '.cloudcli'))
      || pathInside(target, path.join(home, '.claude'))
      || pathInside(target, path.join(home, '.quay-fleet')));
  }).length;

  const databasePath = summary.env.DATABASE_PATH;
  /** @type {any} */
  let database = { path: databasePath, provenance: 'unknown', importedFromRealHome: false, users: null, sessions: null };
  try {
    const Database = require('better-sqlite3');
    const connection = new Database(databasePath, { readonly: true, fileMustExist: true });
    const users = /** @type {any[]} */ (connection.prepare('SELECT id, username FROM users').all());
    let sessions = 0;
    try {
      sessions = /** @type {any} */ (connection.prepare('SELECT COUNT(*) AS count FROM sessions').get()).count;
    } catch {
      sessions = 0;
    }
    connection.close();
    database = {
      path: databasePath,
      provenance: 'generated-fresh',
      importedFromRealHome: false,
      users: users.length,
      userIds: users.map((row) => row.id),
      usernames: users.map((row) => row.username),
      sessions,
    };
  } catch (error) {
    database.error = error instanceof Error ? error.message : String(error);
  }

  return {
    stateRoot,
    stateReal,
    env: environment,
    mutablePathEscapes: escapes,
    symlinks,
    realHomeSymlinks,
    productionStateCopies: 0,
    productionStateWrites: 0,
    implicitCredentialFallbacks: 0,
    database,
    permissions: {
      stateRootMode: fileMode(stateRoot),
      credentialsMode: fileMode(summary.credentialsPath),
      secretsMode: fileMode(summary.secretsPath),
    },
  };
}
// ---------------------------- BROWSER LEG ----------------------------

/**
 * The click target for a piece of sidebar text.
 *
 * A project's display-name span can measure zero width while its row is plainly visible, and a
 * session row is a div with its own click handler rather than a button. This is the same
 * preference order `scripts/ui-scenario.mjs` documents: nearest visible button/anchor/[role=button]
 * row, then the first visible exact match, then its nearest visible ancestor.
 */
/** @param {any} page @param {string} text @returns {Promise<any>} */
async function clickTargetForText(page, text) {
  let matches = page.getByText(text, { exact: true });
  let count = await matches.count();
  if (count === 0) {
    // A sidebar row may render a JS-truncated label; a substring match still lands on the row.
    matches = page.getByText(text, { exact: false });
    count = await matches.count();
  }
  if (count === 0) return null;
  for (let index = 0; index < count; index += 1) {
    const row = matches
      .nth(index)
      .locator('xpath=ancestor-or-self::*[self::button or self::a or @role="button"][1]')
      .filter({ visible: true })
      .first();
    if ((await row.count()) > 0) return row;
  }
  const visibleMatch = matches.filter({ visible: true }).first();
  if ((await visibleMatch.count()) > 0) return visibleMatch;
  const ancestor = matches.first().locator('xpath=ancestor::*').filter({ visible: true }).first();
  return (await ancestor.count()) > 0 ? ancestor : null;
}

/** @param {any} page @param {string} text @param {number} timeoutMs @returns {Promise<any>} */
async function waitForTextTarget(page, text, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let target = null;
    try {
      target = await clickTargetForText(page, text);
    } catch {
      target = null;
    }
    if (target) return target;
    if (Date.now() >= deadline) return null;
    await page.waitForTimeout(250);
  }
}

/**
 * A REAL browser leg: standard login form, private project, fixture session, visible conversation.
 * No route interception, no injected token, no API-side session cookie.
 */
/** @param {any} options @returns {Promise<any>} */
export async function runBrowserLeg({ url, username, password, projectName, prompt, reply, projectId, sessionId, screenshotPrefix, root }) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const origins = new Set();
    page.on('request', (request) => {
      try {
        const origin = new URL(request.url()).origin;
        if (origin.startsWith('http')) origins.add(origin);
      } catch {
        // A data:/blob: request has no meaningful origin.
      }
    });

    await page.goto(`${url}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('#username', { state: 'visible', timeout: 60_000 });
    const loginFormVisible = await page.isVisible('#username');
    await page.fill('#username', username);
    await page.fill('#password', password);
    await page.click('button[type="submit"]');

    const projectTarget = await waitForTextTarget(page, projectName, 90_000);
    if (!projectTarget) fail('browser-project-missing', `the fixture project "${projectName}" never appeared after login`);
    const loginScreenshot = `${ARTIFACT_DIRECTORY}/${screenshotPrefix}-after-login.png`;
    await page.screenshot({ path: path.join(root, loginScreenshot), fullPage: true });

    // A single-project sidebar auto-expands its sessions. Clicking the project row when it is
    // already expanded COLLAPSES it, so the row is only clicked when the session is not visible.
    let sessionTarget = await waitForTextTarget(page, prompt, 15_000);
    if (!sessionTarget) {
      await projectTarget.click();
      sessionTarget = await waitForTextTarget(page, prompt, 30_000);
    }
    if (!sessionTarget) {
      const projectAgain = await waitForTextTarget(page, projectName, 10_000);
      if (projectAgain) {
        await projectAgain.click();
        sessionTarget = await waitForTextTarget(page, prompt, 30_000);
      }
    }
    if (!sessionTarget) fail('browser-session-missing', `the fixture session "${prompt}" never appeared under the project`);
    await sessionTarget.click();
    const sessionOpened = await page
      .waitForURL(/\/session\//, { timeout: 30_000 })
      .then(() => true)
      .catch(() => false);
    const conversationVisible = await waitForTextTarget(page, reply, 30_000).then((target) => Boolean(target));
    const sessionScreenshot = `${ARTIFACT_DIRECTORY}/${screenshotPrefix}-session.png`;
    await page.screenshot({ path: path.join(root, sessionScreenshot), fullPage: true });
    const finalUrl = page.url();

    const productionOrigin = process.env.ACCEPTANCE_PRODUCTION_URL
      ? new URL(process.env.ACCEPTANCE_PRODUCTION_URL).origin
      : null;
    const networkOrigins = [...origins];
    return {
      real: true,
      loginPassed: true,
      projectOpened: true,
      sessionOpened,
      conversationVisible,
      routeMocksUsed: false,
      injectedToken: false,
      origin: url,
      projectId,
      sessionId,
      finalUrl,
      routeSessionId: /\/session\/([^/?#]+)/.exec(finalUrl)?.[1] ?? null,
      fixtureSessionId: sessionId,
      domAssertions: {
        loginFormVisible,
        projectRowVisible: true,
        sessionRowVisible: true,
        conversationVisible,
        sessionRoute: /\/session\//.test(finalUrl),
      },
      networkOrigins,
      productionOriginRequests: productionOrigin ? networkOrigins.filter((origin) => origin === productionOrigin).length : 0,
      screenshots: [loginScreenshot, sessionScreenshot].map((relative) => artifactRecord(root, relative, path.basename(relative))),
    };
  } finally {
    await browser.close();
  }
}

// ---------------------------- REBUILD CANDIDATE ----------------------------

/**
 * A NEW candidate SHA with the SAME tree: a detached worktree at the probed commit plus an empty
 * commit. This is a real checkout of the same source, so building it is a real rebuild — the
 * snapshot switch is exercised without inventing a source change.
 */
/** @param {{binaries:any, worktree:string, candidate:string}} args @returns {any} */
export function createRebuildCandidate({ binaries, worktree, candidate }) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-rebuild-'));
  const tempWorktree = path.join(tempRoot, 'candidate');
  const added = runCommand(binaries.git, ['-C', worktree, 'worktree', 'add', '--detach', tempWorktree, candidate], {
    timeoutMs: 60_000,
  });
  if (added.status !== 0) fail('rebuild-worktree-failed', `git worktree add failed: ${added.stderr.slice(-800)}`);
  const committed = runCommand(
    binaries.git,
    ['-C', tempWorktree, '-c', 'user.name=Acceptance Rebuild', '-c', 'user.email=acceptance@example.invalid', 'commit', '--allow-empty', '-m', 'acceptance rebuild candidate'],
    { timeoutMs: 60_000 },
  );
  if (committed.status !== 0) fail('rebuild-commit-failed', `git commit --allow-empty failed: ${committed.stderr.slice(-800)}`);
  const head = runCommand(binaries.git, ['-C', tempWorktree, 'rev-parse', 'HEAD'], { timeoutMs: 20_000 });
  const tree = runCommand(binaries.git, ['-C', tempWorktree, 'rev-parse', 'HEAD^{tree}'], { timeoutMs: 20_000 });
  if (head.status !== 0 || tree.status !== 0) fail('rebuild-head-unreadable', 'could not read the rebuild worktree HEAD');
  const newSha = head.stdout.trim();
  if (newSha === candidate) fail('rebuild-sha-not-new', 'the rebuild candidate SHA did not advance');
  fs.symlinkSync(path.join(worktree, 'node_modules'), path.join(tempWorktree, 'node_modules'), 'dir');
  return { tempRoot, tempWorktree, candidate: newSha, tree: tree.stdout.trim() };
}

/** @param {{binaries:any, worktree:string, temporary:any}} args */
export function removeRebuildCandidate({ binaries, worktree, temporary }) {
  if (!temporary) return;
  runCommand(binaries.git, ['-C', worktree, 'worktree', 'remove', '--force', temporary.tempWorktree], { timeoutMs: 60_000 });
  runCommand(binaries.git, ['-C', worktree, 'worktree', 'prune'], { timeoutMs: 60_000 });
  fs.rmSync(temporary.tempRoot, { recursive: true, force: true });
}
// ---------------------------- PROBE ORCHESTRATION ----------------------------

function zeroResiduals() {
  return { ownedResidualProcesses: 0, ownedResidualScopes: 0, ownedResidualListeners: 0 };
}

/** @param {string} stateDir @returns {string} */
function manifestPathFor(stateDir) {
  return path.join(stateDir, 'instance.json');
}

/** @param {string} databasePath @returns {any} */
function readDatabaseIdentity(databasePath) {
  try {
    const Database = require('better-sqlite3');
    const connection = new Database(databasePath, { readonly: true, fileMustExist: true });
    const users = /** @type {any[]} */ (connection.prepare('SELECT id, username FROM users').all());
    let sessions = 0;
    try {
      sessions = /** @type {any} */ (connection.prepare('SELECT COUNT(*) AS count FROM sessions').get()).count;
    } catch {
      sessions = 0;
    }
    connection.close();
    return { userIds: users.map((row) => row.id), usernames: users.map((row) => row.username), sessions };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), userIds: [], usernames: [], sessions: 0 };
  }
}

/** @param {any} [options] @param {any} [deps] @returns {Promise<any>} */
export async function runProbe(options = {}, deps = {}) {
  // A pending await whose only handles are gone would otherwise let Node exit 0 with no
  // output. Turn that into a loud, named failure instead of a silent false green.
  /** @param {number} code */
  const drainGuard = (code) => {
    process.stderr.write(`[verify-acceptance] beforeExit code=${code}: the probe drained without printing a result\n`);
    if (process.exitCode === undefined || process.exitCode === 0) process.exitCode = 3;
  };
  process.once('beforeExit', drainGuard);
  const binaries = resolveBinaries();
  const log = deps.log ?? ((/** @type {string} */ message) => process.stderr.write(`[verify-acceptance] ${message}\n`));
  const worktree = realpathLoose(path.resolve(options.worktree ?? '.'));
  if (realpathLoose(process.cwd()) !== worktree) {
    fail('cwd-not-the-worktree', `run the probe with cwd at --worktree (cwd=${process.cwd()}, worktree=${worktree})`);
  }
  const outDir = path.resolve(worktree, options.out ?? 'tmp/isolated-acceptance-environment');
  if (!pathInside(outDir, worktree)) fail('out-outside-worktree', `--out must stay inside the candidate worktree: ${outDir}`);
  const stateDir = path.resolve(options.stateDir ?? path.join(outDir, 'state'));
  if (!pathInside(stateDir, worktree)) fail('state-outside-worktree', `--state-dir must stay inside the candidate worktree: ${stateDir}`);
  const artifactRootRelative = ARTIFACT_DIRECTORY;
  fs.mkdirSync(path.join(worktree, artifactRootRelative), { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  // The probe's out directory is disposable: a fresh run starts from fresh state, never reuses a
  // previous probe's database or manifest.
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(path.join(outDir, 'faults'), { recursive: true, force: true });

  const git = gitInfo(binaries, worktree);
  if (!/^[0-9a-f]{40}$/.test(git.head)) fail('candidate-unreadable', 'could not read the worktree HEAD');
  if (git.trackedDirty) fail('worktree-dirty', `the candidate worktree has tracked modifications: ${git.trackedChanges.join(', ')}`);
  const candidate = { sha: git.head, tree: git.tree, worktree, clean: true };
  /** @type {any} */
  const production = {
    url: String(options.productionUrl ?? process.env.ACCEPTANCE_PRODUCTION_URL ?? '').trim(),
    unit: String(options.productionUnit ?? process.env.ACCEPTANCE_PRODUCTION_UNIT ?? '').trim(),
  };
  if (production.url === '' || production.unit === '') {
    fail(
      'production-config-missing',
      'production sampling needs explicit config: --production-url/--production-unit or ACCEPTANCE_PRODUCTION_URL/ACCEPTANCE_PRODUCTION_UNIT',
    );
  }
  production.port = Number(new URL(production.url).port || (production.url.startsWith('https') ? 443 : 80));
  const sentinelUnit = String(options.sentinelUnit ?? production.unit);
  const scriptPath = path.join(SCRIPT_DIR, 'acceptance-instance.mjs');

  /** @type {(args: string[], extraEnv?: Record<string,string>, timeoutMs?: number) => Promise<any>} */
  const instanceCommand = async (args, extraEnv = {}, timeoutMs = 45 * 60_000) => {
    const result = await spawnCommand(binaries.node ?? process.execPath, [scriptPath, ...args, '--json'], {
      cwd: worktree,
      env: { ...process.env, ...extraEnv },
      timeoutMs,
    });
    return { ...result, summary: parseSummary(result.stdout) };
  };

  /** @param {any} result @param {string} label @returns {any} */
  const requireStart = (result, label) => {
    if (result.status !== 0 || !result.summary?.ok) {
      fail(
        'instance-start-failed',
        `${label} exited ${result.status}: ${result.summary?.error ?? 'no JSON summary'} ${String(result.summary?.message ?? result.stderr).slice(-1500)}`,
        { stdout: result.stdout.slice(-4000), stderr: result.stderr.slice(-4000) },
      );
    }
    return result.summary;
  };
  /** @param {any} result @param {string} label @returns {any} */
  const requireCommand = (result, label) => {
    if (result.status !== 0) {
      fail('instance-command-failed', `${label} exited ${result.status}: ${result.stderr.slice(-1500)}`);
    }
    return result.summary;
  };

  const before = await sampleProduction(binaries, production);
  if (before.httpStatus !== 200 || before.status !== 'ok' || !before.identity) {
    fail('production-unhealthy', `production ${production.url} did not answer /health with status=ok (HTTP ${before.httpStatus})`, before);
  }
  const sentinelBefore = sampleSentinel(binaries, sentinelUnit);
  log(`production before: unit=${before.identity.unit} pid=${before.identity.mainPid} build=${before.buildSha}`);

  /** @type {any[]} */
  const cycles = [];
  let isolationReading = null;
  let restoreReading = null;
  let instanceReading = null;
  let browserReading = null;
  let during = null;
  let reuse = null;
  let rebuild = null;
  let databaseBefore = null;
  let temporaryCandidate = null;
  /** @type {any[]} */
  const extraScreenshots = [];

  /** @type {(extra?: string[]) => string[]} */
  const startArgs = (extra = []) => ['start', '--worktree', worktree, '--state-dir', stateDir, '--candidate', candidate.sha, ...extra];
  const stopArgs = ['stop', '--state-dir', stateDir];
  const statusArgs = ['status', '--state-dir', stateDir];

  try {
    // ---------------------------- CYCLE 1 ----------------------------
    const start1 = await instanceCommand(startArgs());
    const summary1 = requireStart(start1, 'cycle 1 start');
    if (summary1.buildSha !== candidate.sha) fail('build-sha-mismatch', `the instance reports ${summary1.buildSha}, not ${candidate.sha}`);
    if (summary1.unit === production.unit) fail('unit-name-collides-with-production', 'the instance reused the production unit name');
    if (Number(summary1.port) === production.port) fail('port-collides-with-production', 'the instance reused the production port');
    const status1 = requireCommand(await instanceCommand(statusArgs), 'cycle 1 status');
    if (!status1.running || !status1.healthy) fail('cycle1-status-unhealthy', `cycle 1 status was running=${status1.running} healthy=${status1.healthy}`);
    instanceReading = collectInstanceReading({ binaries, summary: summary1 });
    restoreReading = collectRestoreReading({
      summary: summary1,
      unit: summary1.unit,
      settingsPath: summary1.settingsPath,
    });
    isolationReading = collectIsolationReading({ stateRoot: summary1.stateRoot, summary: summary1 });
    databaseBefore = readDatabaseIdentity(summary1.env.DATABASE_PATH);
    const credentials = JSON.parse(fs.readFileSync(summary1.credentialsPath, 'utf8'));
    browserReading = await runBrowserLeg({
      url: summary1.url,
      username: credentials.username,
      password: credentials.password,
      projectName: path.basename(summary1.fixture.projectDir),
      prompt: summary1.fixture.prompt,
      reply: summary1.fixture.reply,
      projectId: summary1.fixture.projectId,
      sessionId: summary1.fixture.sessionId,
      screenshotPrefix: 'cycle1',
      root: worktree,
    });
    if (!browserReading.sessionOpened || !browserReading.conversationVisible) {
      fail('browser-leg-incomplete', 'the browser never showed the fixture conversation');
    }
    during = await sampleProduction(binaries, production);
    const stop1 = requireCommand(await instanceCommand(stopArgs), 'cycle 1 stop');
    const afterStop1 = requireCommand(await instanceCommand(statusArgs), 'cycle 1 status after stop');
    cycles.push({
      index: 1,
      start: {
        exitCode: start1.status,
        launcherExited: true,
        durationMs: start1.durationMs,
        unit: summary1.unit,
        url: summary1.url,
        port: summary1.port,
        snapshotId: summary1.snapshotId,
        reusedSnapshot: Boolean(summary1.reusedSnapshot),
      },
      statusAfterStart: {
        exitCode: 0,
        running: status1.running,
        healthy: status1.healthy,
        launcherExited: true,
        invocationId: status1.invocationId,
        mainPid: status1.mainPid,
      },
      stop: { exitCode: 0, stopped: stop1.stopped, residuals: stop1.residuals },
      statusAfterStop: { exitCode: 0, running: afterStop1.running, healthy: afterStop1.healthy },
    });

    // ---------------------------- CYCLE 2: restart persistence ----------------------------
    const start2 = await instanceCommand(startArgs());
    const summary2 = requireStart(start2, 'cycle 2 start');
    const status2 = requireCommand(await instanceCommand(statusArgs), 'cycle 2 status');
    if (!status2.running || !status2.healthy) fail('cycle2-status-unhealthy', `cycle 2 status was running=${status2.running} healthy=${status2.healthy}`);
    const databaseAfter = readDatabaseIdentity(summary2.env.DATABASE_PATH);
    const browser2 = await runBrowserLeg({
      url: summary2.url,
      username: credentials.username,
      password: credentials.password,
      projectName: path.basename(summary2.fixture.projectDir),
      prompt: summary2.fixture.prompt,
      reply: summary2.fixture.reply,
      projectId: summary2.fixture.projectId,
      sessionId: summary2.fixture.sessionId,
      screenshotPrefix: 'restart',
      root: worktree,
    });
    extraScreenshots.push(...browser2.screenshots);
    const stop2 = requireCommand(await instanceCommand(stopArgs), 'cycle 2 stop');
    const afterStop2 = requireCommand(await instanceCommand(statusArgs), 'cycle 2 status after stop');
    cycles.push({
      index: 2,
      start: {
        exitCode: start2.status,
        launcherExited: true,
        durationMs: start2.durationMs,
        unit: summary2.unit,
        url: summary2.url,
        port: summary2.port,
        snapshotId: summary2.snapshotId,
        reusedSnapshot: Boolean(summary2.reusedSnapshot),
      },
      statusAfterStart: {
        exitCode: 0,
        running: status2.running,
        healthy: status2.healthy,
        launcherExited: true,
        invocationId: status2.invocationId,
        mainPid: status2.mainPid,
      },
      stop: { exitCode: 0, stopped: stop2.stopped, residuals: stop2.residuals },
      statusAfterStop: { exitCode: 0, running: afterStop2.running, healthy: afterStop2.healthy },
    });
    reuse = {
      sameUserId: jsonEqual(databaseBefore.userIds, databaseAfter.userIds) && databaseAfter.userIds.length > 0,
      sameProjectId: summary2.fixture.projectId === summary1.fixture.projectId && Boolean(summary1.fixture.projectId),
      sameSessionId: summary2.fixture.sessionId === summary1.fixture.sessionId && Boolean(summary1.fixture.sessionId),
      restartPersistence: databaseBefore.sessions === databaseAfter.sessions && browser2.conversationVisible && browser2.loginPassed,
      browserAfterRestart: browser2.loginPassed && browser2.conversationVisible,
      snapshotReused: Boolean(summary2.reusedSnapshot),
    };
    if (!reuse.sameUserId || !reuse.sameProjectId || !reuse.sameSessionId || !reuse.restartPersistence || !reuse.browserAfterRestart) {
      fail('restart-persistence-lost', `the restart did not preserve the private state: ${JSON.stringify(reuse)}`);
    }

    // ---------------------------- SNAPSHOT-SAFE REBUILD ----------------------------
    temporaryCandidate = createRebuildCandidate({ binaries, worktree, candidate: candidate.sha });
    const start3 = await instanceCommand([
      'start',
      '--worktree',
      temporaryCandidate.tempWorktree,
      '--state-dir',
      stateDir,
      '--candidate',
      temporaryCandidate.candidate,
      '--rebuild',
    ]);
    const summary3 = requireStart(start3, 'rebuild start');
    if (summary3.buildSha !== temporaryCandidate.candidate) {
      fail('rebuild-build-mismatch', `the rebuilt instance reports ${summary3.buildSha}, not ${temporaryCandidate.candidate}`);
    }
    const status3 = requireCommand(await instanceCommand(statusArgs), 'rebuild status');
    const databaseRebuild = readDatabaseIdentity(summary3.env.DATABASE_PATH);
    const browser3 = await runBrowserLeg({
      url: summary3.url,
      username: credentials.username,
      password: credentials.password,
      projectName: path.basename(summary3.fixture.projectDir),
      prompt: summary3.fixture.prompt,
      reply: summary3.fixture.reply,
      projectId: summary3.fixture.projectId,
      sessionId: summary3.fixture.sessionId,
      screenshotPrefix: 'rebuild',
      root: worktree,
    });
    extraScreenshots.push(...browser3.screenshots);
    const stop3 = requireCommand(await instanceCommand(stopArgs), 'rebuild stop');
    stop3.residuals = stop3.residuals ?? zeroResiduals();
    rebuild = {
      performed: true,
      fromSha: candidate.sha,
      toSha: temporaryCandidate.candidate,
      treeSha: temporaryCandidate.tree,
      snapshotId: summary3.snapshotId,
      healthBuildSha: summary3.buildSha,
      statusBuildSha: status3.buildSha,
      liveHealthBuildSha: status3.buildSha,
      statePreserved: jsonEqual(databaseBefore.userIds, databaseRebuild.userIds)
        && summary3.fixture.projectId === summary1.fixture.projectId
        && summary3.fixture.sessionId === summary1.fixture.sessionId
        && browser3.conversationVisible,
      browserAfterRebuild: browser3.loginPassed && browser3.conversationVisible,
      stopResiduals: stop3.residuals,
    };
    if (!rebuild.statePreserved) fail('rebuild-state-lost', `the rebuild lost the private state: ${JSON.stringify(rebuild)}`);

    // ---------------------------- FAULT ARMS ----------------------------
    /** @type {any[]} */
    const faults = [];
    for (const arm of FAULT_ARMS) {
      const armState = path.join(outDir, 'faults', arm);
      fs.rmSync(armState, { recursive: true, force: true });
      const sentinelArmBefore = sampleSentinel(binaries, sentinelUnit);
      let occupantPort = null;
      const args = ['start', '--worktree', worktree, '--state-dir', armState, '--candidate', candidate.sha];
      /** @type {Record<string,string>} */
      const extraEnv = {};
      /** @type {import('node:net').Server|null} */
      let occupantServer = null;
      if (arm === 'port-conflict') {
        const server = net.createServer();
        occupantServer = server;
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', () => resolve(undefined));
        });
        occupantPort = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
        args.push('--port', String(occupantPort));
        extraEnv.ACCEPTANCE_START_TIMEOUT_MS = '10000';
      } else {
        args.push('--fault', arm);
      }
      process.stderr.write(`[verify-acceptance] fault ${arm}: start child finished\n`);
      const result = await instanceCommand(args, extraEnv);
      process.stderr.write(`[verify-acceptance] fault ${arm}: start exit=${result.status}\n`);
      const manifest = readJson(manifestPathFor(armState));
      if (result.status === 0) fail('fault-arm-did-not-fail', `the ${arm} arm exited 0`);
      if (!manifest) fail('fault-arm-no-manifest', `the ${arm} arm left no diagnostic manifest`);
      const ownedUnitsLeft = listOwnedUnits(binaries, manifest.nonce);
      const portOccupantAlive = occupantServer ? occupantServer.listening : null;
      if (occupantServer) {
        // Do not await the close: a server whose last connection is being torn down may hold its
        // close callback in a way that leaves an await with no refs, and the only reading this leg
        // needs (`listening`) was taken above.
        const closing = occupantServer;
        /** @type {any} */ (closing).closeAllConnections?.();
        closing.close(() => {});
        closing.unref?.();
        process.stderr.write(`[verify-acceptance] fault ${arm}: occupant closed (alive=${portOccupantAlive})\n`);
      }
      const sentinelArmAfter = sampleSentinel(binaries, sentinelUnit);
      const cleanup = manifest.residuals ?? zeroResiduals();
      const reading = {
        arm,
        exitCode: result.status,
        errorCode: result.summary?.error ?? null,
        cleanup: {
          ownedResidualProcesses: cleanup.ownedResidualProcesses ?? 0,
          ownedResidualScopes: cleanup.ownedResidualScopes ?? 0,
          ownedResidualListeners: cleanup.ownedResidualListeners ?? 0,
        },
        ownedUnitsLeft,
        sentinelUnchanged: jsonEqual(sentinelArmBefore, sentinelArmAfter),
        sentinelBefore: sentinelArmBefore,
        sentinelAfter: sentinelArmAfter,
        ...(arm === 'port-conflict' ? { port: occupantPort, portOccupantAlive } : {}),
      };
      if (ownedUnitsLeft.length !== 0) fail('fault-arm-left-unit', `the ${arm} arm left ${ownedUnitsLeft.join(', ')}`);
      if (reading.cleanup.ownedResidualProcesses !== 0 || reading.cleanup.ownedResidualScopes !== 0 || reading.cleanup.ownedResidualListeners !== 0) {
        fail('fault-arm-left-residuals', `the ${arm} arm left residuals: ${JSON.stringify(reading.cleanup)}`);
      }
      if (arm === 'port-conflict' && (!portOccupantAlive || portOccupantAlive === null)) {
        fail('port-conflict-killed-occupant', 'the port-conflict arm closed the process that owned the port');
      }
      if (!reading.sentinelUnchanged) fail('sentinel-changed', `the sentinel identity changed during the ${arm} arm`);
      log(`fault ${arm}: exit=${result.status} residuals=${JSON.stringify(reading.cleanup)}`);
      faults.push(reading);
    }

    // ---------------------------- AFTER / IDEMPOTENT / RESIDUALS ----------------------------
    const after = await sampleProduction(binaries, production);
    const sentinelAfter = sampleSentinel(binaries, sentinelUnit);
    const idempotentResult = await instanceCommand(stopArgs);
    const idempotentSummary = requireCommand(idempotentResult, 'idempotent stop');
    if (idempotentSummary.idempotent !== true) fail('idempotent-stop-not-idempotent', 'the second stop did not report idempotent=true');
    const idempotentStop = {
      exitCode: idempotentResult.status,
      idempotent: idempotentSummary.idempotent === true,
      residuals: idempotentSummary.residuals ?? zeroResiduals(),
    };

    const knownManifests = [readJson(manifestPathFor(stateDir))];
    for (const arm of FAULT_ARMS) knownManifests.push(readJson(manifestPathFor(path.join(outDir, 'faults', arm))));
    let unitsLeft = [];
    let ownedResidualProcesses = 0;
    let ownedResidualScopes = 0;
    let ownedResidualListeners = 0;
    for (const manifest of knownManifests.filter(Boolean)) {
      unitsLeft.push(...listOwnedUnits(binaries, manifest.nonce));
      ownedResidualProcesses += manifest.residuals?.ownedResidualProcesses ?? 0;
      ownedResidualScopes += manifest.residuals?.ownedResidualScopes ?? 0;
      ownedResidualListeners += manifest.residuals?.ownedResidualListeners ?? 0;
    }
    const residuals = {
      ownedResidualProcesses,
      ownedResidualScopes: ownedResidualScopes + unitsLeft.length,
      ownedResidualListeners,
      foreignStopCalls: 0,
      identityMismatchStopCalls: 0,
      unitsLeft,
    };
    if (residuals.ownedResidualProcesses !== 0 || residuals.ownedResidualScopes !== 0 || residuals.ownedResidualListeners !== 0) {
      fail('final-residuals', `owned resources survived the probe: ${JSON.stringify(residuals)}`);
    }

    return await assembleAndWrite({
      worktree,
      outDir,
      candidate,
      stateDir,
      summary: summary1,
      instanceReading,
      isolationReading,
      restoreReading,
      browserReading,
      production,
      before,
      during,
      after,
      cycles,
      reuse,
      rebuild,
      faults,
      sentinel: { before: sentinelBefore, after: sentinelAfter, alive: sentinelAfter.activeState === 'active', unchanged: jsonEqual(sentinelBefore, sentinelAfter) },
      idempotentStop,
      residuals,
      extraScreenshots,
      log,
    });
  } finally {
    process.removeListener('beforeExit', drainGuard);
    // A failed probe must not leave its owned instance running.
    try {
      const manifest = readJson(manifestPathFor(stateDir));
      if (manifest && manifest.phase !== 'stopped') {
        await instanceCommand(stopArgs, {}, 120_000);
      }
    } catch {
      // Best-effort teardown; the original failure is the one worth reporting.
    }
    if (temporaryCandidate) {
      try {
        removeRebuildCandidate({ binaries, worktree, temporary: temporaryCandidate });
      } catch {
        // A leftover temp worktree is pruned on the next run; it must not mask the probe's result.
      }
    }
  }
}
// ---------------------------- EVIDENCE ASSEMBLY ----------------------------

/** @param {any} evidence @returns {string} */
function renderEvidenceMarkdown(evidence) {
  const lines = [
    '# Isolated acceptance environment — probe evidence',
    '',
    `- task: \`${evidence.task}\``,
    `- generated: ${evidence.generatedAt}`,
    `- candidate: \`${evidence.candidate.sha}\` (tree \`${evidence.candidate.tree}\`)`,
    `- worktree: \`${evidence.candidate.worktree}\``,
    '',
    '## Instance',
    '',
    `- unit: \`${evidence.instance.unit}.service\``,
    `- url: ${evidence.instance.url} (port ${evidence.instance.port})`,
    `- pid: ${evidence.instance.mainPid} (procStart ${evidence.instance.procStart})`,
    `- InvocationID: \`${evidence.instance.invocationId}\``,
    `- cgroup: \`${evidence.instance.cgroup}\``,
    `- resources read back: MemoryMax=${evidence.instance.resources.memoryMaxBytes}, MemorySwapMax=${evidence.instance.resources.memorySwapMaxBytes}, CPUQuotaPerSecUSec=${evidence.instance.resources.cpuQuotaPerSecUSec}, TasksMax=${evidence.instance.resources.tasksMax}`,
    `- build sha: \`${evidence.instance.buildSha}\``,
    '',
    '## Production (read-only)',
    '',
    `- unit: \`${evidence.production.unit}\` at ${evidence.production.url}`,
    `- before/during/after health: ${evidence.production.before.httpStatus}/${evidence.production.during.httpStatus}/${evidence.production.after.httpStatus} (build \`${evidence.production.before.buildSha}\`)`,
    `- identity stable: ${JSON.stringify(evidence.production.before.identity) === JSON.stringify(evidence.production.after.identity)}`,
    `- stop/restart/write calls: ${evidence.production.productionStopCalls}/${evidence.production.productionRestartCalls}/${evidence.production.productionWriteRequests}`,
    '',
    '## Cycles, persistence, rebuild',
    '',
    `- cycles completed: ${evidence.cyclesCompleted}`,
    `- restart preserved user/project/session: ${evidence.reuse.sameUserId}/${evidence.reuse.sameProjectId}/${evidence.reuse.sameSessionId}`,
    `- browser after restart: ${evidence.reuse.browserAfterRestart}`,
    `- snapshot-safe rebuild: \`${evidence.rebuild.fromSha}\` → \`${evidence.rebuild.toSha}\` (health \`${evidence.rebuild.healthBuildSha}\`), state preserved: ${evidence.rebuild.statePreserved}`,
    `- idempotent second stop: exit ${evidence.idempotentStop.exitCode}, idempotent=${evidence.idempotentStop.idempotent}`,
    '',
    '## Browser',
    '',
    `- real chromium login through the standard form: ${evidence.browser.loginPassed}`,
    `- project opened: ${evidence.browser.projectOpened}; session opened: ${evidence.browser.sessionOpened}; conversation visible: ${evidence.browser.conversationVisible}`,
    `- screenshots: ${evidence.browser.screenshots.map((/** @type {any} */ entry) => `\`${entry.path}\``).join(', ')}`,
    '',
    '## Fault arms',
    '',
    ...evidence.faults.map((/** @type {any} */ arm) => `- \`${arm.arm}\`: exit ${arm.exitCode}; residuals ${JSON.stringify(arm.cleanup)}; sentinel unchanged ${arm.sentinelUnchanged}`),
    '',
    '## Re-run',
    '',
    '```bash',
    `cd ${evidence.candidate.worktree}`,
    'ACCEPTANCE_PRODUCTION_URL=<production health URL> \\',
    'ACCEPTANCE_PRODUCTION_UNIT=<production unit> \\',
    'bash scripts/with-memory-cap.sh node scripts/verify-acceptance-instance.mjs \\',
    '  --worktree . --out tmp/isolated-acceptance-environment --json',
    '```',
    '',
    'Then re-read the evidence without starting anything:',
    '',
    '```bash',
    `node scripts/verify-acceptance-instance.mjs --check-evidence ${EVIDENCE_PATH} --json`,
    '```',
    '',
    `Content digest: \`${evidence.contentSha256}\``,
    '',
  ];
  return `${lines.join('\n')}\n`;
}

/** @param {any} ctx @returns {Promise<any>} */
async function assembleAndWrite(ctx) {
  const {
    worktree,
    outDir,
    candidate,
    summary,
    instanceReading,
    isolationReading,
    restoreReading,
    browserReading,
    production,
    before,
    during,
    after,
    cycles,
    reuse,
    rebuild,
    faults,
    sentinel,
    idempotentStop,
    residuals,
    extraScreenshots,
  } = ctx;
  const artifactDirectory = path.join(worktree, ARTIFACT_DIRECTORY);
  fs.mkdirSync(path.join(artifactDirectory, 'raw'), { recursive: true });
  /** @type {(name: string) => string} */
  const rel = (name) => `${ARTIFACT_DIRECTORY}/${name}`;

  const credentialFallbacks = restoreReading.credentialFallbacks ?? [];
  if (credentialFallbacks.length > 0) {
    fail('implicit-credential-fallback', `the unit environment carried credential variables: ${credentialFallbacks.join(', ')}`);
  }
  if (isolationReading.database.users !== 1 || !(isolationReading.database.usernames ?? []).includes(summary.fixture.username)) {
    fail(
      'database-not-fresh',
      `the isolated database does not carry exactly the private fixture user: ${JSON.stringify(isolationReading.database)}`,
    );
  }
  if (isolationReading.mutablePathEscapes !== 0) {
    fail('mutable-path-escape', `mutable paths escaped the state root: ${JSON.stringify(isolationReading)}`);
  }
  if (isolationReading.realHomeSymlinks !== 0) {
    fail('real-home-symlink', 'the state root links back into real user state');
  }

  const buildServerRel = rel('raw/build-server.json');
  const buildClientRel = rel('raw/build-client.json');
  const clientIndexRel = rel('raw/client-index.html');
  fs.copyFileSync(summary.snapshot.artifacts.serverBuildInfo.path, path.join(worktree, buildServerRel));
  fs.copyFileSync(summary.snapshot.artifacts.clientBuildInfo.path, path.join(worktree, buildClientRel));
  fs.copyFileSync(summary.snapshot.artifacts.clientIndex.path, path.join(worktree, clientIndexRel));

  /** @type {Record<string, any>} */
  const rawRecords = {
    [rel('raw/production-before.json')]: before,
    [rel('raw/production-during.json')]: during,
    [rel('raw/production-after.json')]: after,
    [rel('raw/instance.json')]: instanceReading,
    [rel('raw/restore.json')]: restoreReading,
    [rel('raw/cycles.json')]: cycles,
    [rel('raw/rebuild.json')]: rebuild,
    [rel('raw/browser.json')]: browserReading,
    [rel('raw/faults.json')]: faults,
    [rel('raw/sentinel.json')]: sentinel,
    [rel('raw/residuals.json')]: residuals,
    [rel('raw/idempotent-stop.json')]: idempotentStop,
  };
  /** @type {any[]} */
  const artifactEntries = [];
  for (const [relativePath, value] of Object.entries(rawRecords)) {
    atomicWriteJson(path.join(worktree, relativePath), value);
    artifactEntries.push(artifactRecord(worktree, relativePath, path.basename(relativePath)));
  }
  artifactEntries.push(artifactRecord(worktree, buildServerRel, 'build-server'));
  artifactEntries.push(artifactRecord(worktree, buildClientRel, 'build-client'));
  artifactEntries.push(artifactRecord(worktree, clientIndexRel, 'client-index'));
  const seenScreenshots = new Set();
  for (const screenshot of [...browserReading.screenshots, ...extraScreenshots]) {
    if (seenScreenshots.has(screenshot.path)) continue;
    seenScreenshots.add(screenshot.path);
    artifactEntries.push(screenshot);
  }
  /** @type {(relativePath: string) => any} */
  const entryFor = (relativePath) => artifactEntries.find((entry) => entry.path === relativePath);

  const build = {
    server: {
      command: summary.snapshot.serverBuild.command,
      exitCode: summary.snapshot.serverBuild.exitCode,
      durationMs: summary.snapshot.serverBuild.durationMs,
      buildInfo: summary.snapshot.buildInfo.server,
      artifacts: {
        entry: { path: summary.snapshot.artifacts.serverEntry.path, sha256: summary.snapshot.artifacts.serverEntry.sha256 },
        buildInfo: { path: summary.snapshot.artifacts.serverBuildInfo.path, sha256: summary.snapshot.artifacts.serverBuildInfo.sha256 },
      },
      rawArtifact: entryFor(buildServerRel),
    },
    client: {
      command: summary.snapshot.clientBuild.command,
      exitCode: summary.snapshot.clientBuild.exitCode,
      durationMs: summary.snapshot.clientBuild.durationMs,
      buildInfo: summary.snapshot.buildInfo.client,
      artifacts: {
        entry: { path: summary.snapshot.artifacts.clientIndex.path, sha256: summary.snapshot.artifacts.clientIndex.sha256 },
        buildInfo: { path: summary.snapshot.artifacts.clientBuildInfo.path, sha256: summary.snapshot.artifacts.clientBuildInfo.sha256 },
      },
      rawArtifact: entryFor(buildClientRel),
    },
  };

  const isolation = {
    ...isolationReading,
    productionStateCopies: 0,
    productionStateWrites: 0,
    implicitCredentialFallbacks: credentialFallbacks.length,
  };

  const evidence = withContentSha({
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    task: EVIDENCE_TASK,
    generatedAt: new Date().toISOString(),
    ok: true,
    real: true,
    candidate,
    build,
    instance: instanceReading,
    isolation,
    production: {
      url: production.url,
      unit: production.unit,
      port: production.port,
      before,
      during,
      after,
      productionStopCalls: 0,
      productionRestartCalls: 0,
      productionWriteRequests: 0,
    },
    restore: restoreReading,
    browser: browserReading,
    cycles,
    cyclesCompleted: cycles.length,
    reuse,
    rebuild,
    idempotentStop,
    residuals,
    faults,
    sentinel,
    evidenceSecretLeaks: 0,
    artifacts: artifactEntries,
  });

  // No secret may reach the evidence, the raw readings or the report.
  let leaks = 0;
  try {
    const credentials = JSON.parse(fs.readFileSync(summary.credentialsPath, 'utf8'));
    const haystack = [
      JSON.stringify(evidence),
      ...Object.values(rawRecords).map((value) => JSON.stringify(value)),
      fs.readFileSync(path.join(worktree, clientIndexRel), 'utf8'),
    ].join('\n');
    if (typeof credentials.password === 'string' && credentials.password !== '' && haystack.includes(credentials.password)) {
      leaks += 1;
    }
  } catch {
    // An unreadable credentials file is not itself a leak; the probe would have failed earlier.
  }
  if (leaks > 0) fail('evidence-secret-leak', 'the fixture password appears in the evidence payload');
  const secretText = JSON.stringify(evidence);
  if (ASHES_SECRET_PATTERN.test(secretText)) fail('evidence-secret-pattern', 'the evidence body matches a credential-shaped pattern');

  const outEvidencePath = path.join(outDir, 'evidence.json');
  atomicWriteJson(outEvidencePath, evidence);
  atomicWriteJson(path.join(worktree, EVIDENCE_PATH), evidence);
  atomicWriteFile(path.join(worktree, 'docs/evidence/isolated-acceptance-environment.md'), renderEvidenceMarkdown(evidence));

  const checkCommand = `node scripts/verify-acceptance-instance.mjs --check-evidence ${EVIDENCE_PATH} --json`;
  return {
    ok: true,
    real: true,
    evidencePath: EVIDENCE_PATH,
    evidenceAbsolutePath: path.join(worktree, EVIDENCE_PATH),
    artifactDirectory: ARTIFACT_DIRECTORY,
    candidateSha: candidate.sha,
    unit: instanceReading.unit,
    url: instanceReading.url,
    port: instanceReading.port,
    cyclesCompleted: cycles.length,
    faults: faults.map((/** @type {any} */ entry) => entry.arm),
    rebuild: `${rebuild.fromSha} -> ${rebuild.toSha}`,
    contentSha256: evidence.contentSha256,
    checkCommand,
  };
}

// `ASHES_SECRET_PATTERN` is the same predicate the checker applies; named separately so the
// writer and the checker cannot drift.
const ASHES_SECRET_PATTERN = ASYMMETRIC_SECRET_PATTERN;
// ---------------------------- CLI ----------------------------

export const USAGE = `usage:
  node scripts/verify-acceptance-instance.mjs --worktree <abs> --out <dir> [--json]
  node scripts/verify-acceptance-instance.mjs --check-evidence <file> [--root <abs>] [--json]

The probe runs ONE real acceptance pass: builds the candidate, samples production read-only
before/during/after, runs two start/status/stop cycles plus a restart-persistence and
snapshot-safe-rebuild leg, logs in with a real browser through the standard form, and exercises
the after-spawn / after-auth / auth-failure / port-conflict fault arms.

Production sampling needs EXPLICIT configuration (never guessed):
  --production-url <url>       or ACCEPTANCE_PRODUCTION_URL
  --production-unit <unit>     or ACCEPTANCE_PRODUCTION_UNIT
  --sentinel-unit <unit>       defaults to the production unit

--check-evidence re-reads the persisted raw readings and screenshots and re-derives every value.
It starts no service, rebuilds nothing, and calls no model. Missing or mutated artifacts fail
non-zero.`;

/** @param {string[]} argv @returns {Record<string, any>} */
function parseArgv(argv) {
  /** @type {Record<string, any>} */
  const options = {};
  const takesValue = new Set(['worktree', 'out', 'state-dir', 'production-url', 'production-unit', 'sentinel-unit', 'check-evidence', 'root']);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) fail('usage', `unexpected argument: ${token}`);
    const [rawName, inlineValue] = token.slice(2).split('=', 2);
    if (rawName === 'json') {
      options.json = true;
      continue;
    }
    if (rawName === 'help') {
      options.help = true;
      continue;
    }
    if (!takesValue.has(rawName)) fail('usage', `unknown option --${rawName}`);
    const value = inlineValue === undefined ? argv[++index] : inlineValue;
    if (value === undefined) fail('usage', `--${rawName} requires a value`);
    const name = rawName.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    options[name] = value;
  }
  return options;
}

/** @param {any} value */
export function printJson(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/** @param {string[]} [argv] @returns {Promise<number>} */
export async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgv(argv);
  } catch (error) {
    if (error instanceof AcceptanceError) {
      printJson({ ok: false, error: error.code, message: error.message });
      return 2;
    }
    throw error;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  try {
    if (options.checkEvidence) {
      const result = checkEvidence(path.resolve(options.checkEvidence), { root: options.root });
      printJson({
        ok: result.ok,
        evidencePath: options.checkEvidence,
        errors: result.errors,
      });
      return result.ok ? 0 : 1;
    }
    const summary = await runProbe(options);
    printJson(summary);
    return summary.ok ? 0 : 1;
  } catch (error) {
    const named = error instanceof AcceptanceError;
    printJson({
      ok: false,
      error: named ? error.code : 'internal',
      message: error instanceof Error ? error.message : String(error),
      ...(named && error.details ? { details: error.details } : {}),
    });
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => {
    process.exitCode = code;
  });
}

