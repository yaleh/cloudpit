#!/usr/bin/env node
/**
 * task-history-refresh.mjs — OFFLINE one-command orchestration of the task-history stages.
 *
 * THSR-006 moved production generation into the server process (`TaskHistoryGenerationService`
 * over the shared inference layer). This script remains the reproducible offline entrypoint for
 * evidence runs and the `--settings` command-provider replay; the server no longer spawns it.
 *
 *
 * WHY. Generating a report used to mean running four scripts by hand (snapshot → freeze →
 * generate → validate) and copying artifacts into the project's store. The Cockpit's manual
 * trigger needs one process it can spawn, so this module owns that sequence and the atomic
 * install. The HTTP request never waits for it.
 *
 * STEPS, in the order the stages were designed:
 *   snapshot  scripts/task-history-snapshot.mjs run --since … --until …
 *   freeze    scripts/task-history-report.mjs freeze
 *   generate  scripts/task-history-report.mjs generate  (the configured provider command)
 *   validate  scripts/task-history-validation.mjs validate
 *   install   stage under `<runsRoot>/.staging-<runId>/`, then rename into `<runsRoot>/<runId>/`
 *
 * ATOMIC. A run directory appears complete or not at all: artifacts are written into a hidden
 * staging directory and one `rename` publishes them. On ANY failure a failed run directory is
 * installed with `run.json` (`status:"failed"`, `errorCode`, `errorMessage`, nested `error` for
 * the store reader); a partial success is never published.
 *
 * READ-ONLY TOWARD QUAY. The snapshot/validate stages only read the task store. This module
 * writes only under `<runsRoot>` (the project's `.quay/task-history-reports/`) and its staging
 * directory there; nothing writes a task, goal or session row.
 *
 * Usage:
 *   node scripts/task-history-refresh.mjs --project <path> --settings <file> \
 *     [--since <iso>] [--until <iso>] [--run-id <id>] [--runs-root <dir>] [--now <iso>]
 */

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.dirname(MODULE_DIR);
const DEFAULT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const STAGE_TIMEOUT_MS = 10 * 60 * 1000;

/** One failed/aborted step, carrying the stable code the run manifest and the UI publish. */
class GenerationError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'GenerationError';
    this.code = code;
  }
}

/**
 * @param {string[]} argv
 * @returns {Map<string, string>}
 */
function parseArgs(argv) {
  /** @type {Map<string, string>} */
  const flags = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) throw new Error(`unexpected positional argument ${token}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${token.slice(2)} needs a value`);
    flags.set(token.slice(2), value);
    index += 1;
  }
  return flags;
}

/**
 * @param {string} file
 * @param {unknown} payload
 * @returns {void}
 */
function writeJson(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/**
 * @param {string} file
 * @returns {Record<string, unknown> | null}
 */
function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? /** @type {Record<string, unknown>} */ (parsed)
      : null;
  } catch {
    return null;
  }
}

/**
 * Runs one stage script. Non-zero exit is a GenerationError whose code names the stage.
 * @param {string} scriptName
 * @param {string} code
 * @param {string[]} args
 * @returns {void}
 */
function runStage(scriptName, code, args) {
  const result = spawnSync(process.execPath, [path.join(MODULE_DIR, scriptName), ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: STAGE_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error !== undefined) {
    throw new GenerationError(code, `${scriptName} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = typeof result.stderr === 'string' ? result.stderr.trim() : '';
    throw new GenerationError(code, `${scriptName} exited ${String(result.status)}: ${stderr.slice(0, 2000)}`);
  }
}

/**
 * @param {number} nowMs
 * @returns {string}
 */
function defaultRunId(nowMs) {
  const stamp = new Date(nowMs).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `run-${stamp}-${randomBytes(3).toString('hex')}`;
}

/**
 * @param {Record<string, unknown>} options
 * @returns {Record<string, unknown>}
 */
function failedManifest(options) {  const { runId, projectId, projectPath, startedAt, finishedAt, code, message } = options;
  return {
    schema: 'task-history-report-run-store/v1',
    runId,
    projectId,
    projectPath,
    status: 'failed',
    startedAt,
    finishedAt,
    errorCode: code,
    errorMessage: message,
    // The store reader (`readManifest`) reads the nested shape; the flat fields above are the
    // contract this task names. Both spell the same failure.
    error: { code, message },
  };
}

/**
 * @param {string} staging
 * @param {string} runsRoot
 * @param {string} runId
 * @param {Record<string, unknown>} manifest
 * @returns {string}
 */
function publishDirectory(staging, runsRoot, runId, manifest) {
  const target = path.join(runsRoot, runId);
  if (fs.existsSync(target)) throw new GenerationError('run-id-collision', `run directory already exists: ${target}`);
  writeJson(path.join(staging, 'run.json'), manifest);
  fs.mkdirSync(runsRoot, { recursive: true });
  fs.renameSync(staging, target);
  return target;
}

/**
 * Runs the whole pipeline. Exported so the test drives the real sequence in a temp project.
 * @param {{ project: string, settings: string | null, since: string, until: string, runsRoot: string,
 *   runId: string, projectId: string | null, nowMs: number, maxTasks: number | null }} options
 * @returns {{ ok: boolean, runId: string, status: 'succeeded' | 'failed', code: string | null,
 *   message: string | null, directory?: string }}
 */
export function generateTaskHistoryReport(options) {
  const { project, settings, since, until, runsRoot, runId, projectId, nowMs, maxTasks } = options;
  const startedAt = new Date(nowMs).toISOString();
  const tasksDir = path.join(project, 'tasks');
  const eventsFile = path.join(project, '.quay', 'task-status-events.jsonl');
  const staging = path.join(runsRoot, `.staging-${runId}`);
  const work = path.join(staging, 'work');

  /** @type {string | null} */
  let errorCode = null;
  /** @type {string | null} */
  let errorMessage = null;
  try {
    if (!fs.existsSync(project)) throw new GenerationError('project-not-found', `project does not exist: ${project}`);
    if (!fs.existsSync(tasksDir)) throw new GenerationError('project-tasks-missing', `project has no tasks directory: ${tasksDir}`);
    if (settings === null) {
      throw new GenerationError('generation-not-configured', 'no task-history report settings file is configured');
    }
    if (!fs.existsSync(settings)) {
      throw new GenerationError('generation-not-configured', `task-history report settings file is missing: ${settings}`);
    }
    fs.mkdirSync(work, { recursive: true });
    const snapshotDir = path.join(work, 'snapshot');
    const frozenPath = path.join(work, 'frozen-input.json');
    const reportDir = path.join(work, 'report');
    const reportPath = path.join(reportDir, 'report.json');
    const judgmentsPath = path.join(reportDir, 'judgments.json');

    const snapshotArgs = ['run', '--since', since, '--until', until, '--tasks-dir', tasksDir, '--events', eventsFile, '--out-dir', snapshotDir];
    if (maxTasks !== null) snapshotArgs.push('--max-tasks', String(maxTasks));
    runStage('task-history-snapshot.mjs', 'snapshot-failed', snapshotArgs);
    runStage('task-history-report.mjs', 'freeze-failed', [
      'freeze',
      '--snapshot', path.join(snapshotDir, 'manifest.json'),
      '--baseline', path.join(snapshotDir, 'baseline.json'),
      '--tasks-dir', tasksDir,
      '--out', frozenPath,
    ]);
    try {
      runStage('task-history-report.mjs', 'generation-failed', [
        'generate', '--input', frozenPath, '--settings', settings, '--out-dir', reportDir, '--now', startedAt,
      ]);
    } catch (error) {
      // A provider failure is a distinct cause the UI names; everything else stays generic.
      const message = error instanceof Error ? error.message : String(error);
      throw new GenerationError(/provider/i.test(message) ? 'provider-failed' : 'generation-failed', message);
    }
    runStage('task-history-validation.mjs', 'validation-failed', [
      'validate', '--input', frozenPath, '--report', reportPath, '--store', judgmentsPath,
      '--out', path.join(reportDir, 'validation-result.json'), '--now', startedAt,
    ]);

    if (!fs.existsSync(reportPath)) throw new GenerationError('generation-failed', 'generate produced no report.json');
    const report = readJson(reportPath);
    const runRecord = readJson(path.join(reportDir, 'run-record.json'));
    if (report === null) throw new GenerationError('validation-failed', 'report.json is not a JSON object');

    const install = path.join(staging, 'install');
    fs.mkdirSync(install, { recursive: true });
    fs.copyFileSync(reportPath, path.join(install, 'report.json'));
    if (fs.existsSync(judgmentsPath)) fs.copyFileSync(judgmentsPath, path.join(install, 'judgments.json'));
    if (fs.existsSync(path.join(reportDir, 'run-record.json'))) {
      fs.copyFileSync(path.join(reportDir, 'run-record.json'), path.join(install, 'run-record.json'));
    }
    const provider = report.provider;
    const manifest = {
      schema: 'task-history-report-run-store/v1',
      runId,
      projectId,
      projectPath: project,
      status: 'succeeded',
      startedAt,
      finishedAt: new Date(nowMs).toISOString(),
      generatedAt: typeof report.generatedAt === 'string' ? report.generatedAt : startedAt,
      reportFile: 'report.json',
      judgmentsFile: fs.existsSync(judgmentsPath) ? 'judgments.json' : null,
      runRecordFile: fs.existsSync(path.join(reportDir, 'run-record.json')) ? 'run-record.json' : null,
      provider,
      snapshotHash: typeof report.snapshotHash === 'string' ? report.snapshotHash : null,
      inputHash: typeof report.inputHash === 'string' ? report.inputHash : null,
      reportHash: typeof report.reportHash === 'string' ? report.reportHash : null,
      rawResponseCount: runRecord !== null && Array.isArray(runRecord.batches) ? runRecord.batches.length : 0,
    };
    const installed = publishDirectory(install, runsRoot, runId, manifest);
    fs.rmSync(staging, { recursive: true, force: true });
    return { ok: true, runId, status: 'succeeded', code: null, message: null, directory: installed };
  } catch (error) {
    errorCode = error instanceof GenerationError ? error.code : 'generation-failed';
    errorMessage = error instanceof Error ? error.message : String(error);
    try {
      if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
      const failedStage = path.join(runsRoot, `.staging-${runId}-failed`);
      fs.mkdirSync(failedStage, { recursive: true });
      publishDirectory(failedStage, runsRoot, runId, failedManifest({
        runId, projectId, projectPath: project, startedAt, finishedAt: new Date(nowMs).toISOString(),
        code: errorCode, message: errorMessage,
      }));
    } catch {
      /* the run.json is the evidence; if even that cannot be written, the exit code says so */
    }
    return { ok: false, runId, status: 'failed', code: errorCode, message: errorMessage };
  }
}

/**
 * CLI entry point (exported so the test drives the real argv path).
 * @param {string[]} argv
 * @returns {number}
 */
export function main(argv) {
  let flags;
  try {
    flags = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`task-history-refresh: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const projectFlag = flags.get('project');
  if (projectFlag === undefined) {
    process.stderr.write('task-history-refresh: --project <path> is required\n');
    return 2;
  }
  const nowMs = typeof flags.get('now') === 'string' ? Date.parse(String(flags.get('now'))) : Date.now();
  const windowMs = currentWindowHours() * 60 * 60 * 1000;
  const since = flags.get('since') ?? new Date(nowMs - windowMs).toISOString();
  const until = flags.get('until') ?? new Date(nowMs).toISOString();
  const project = path.resolve(projectFlag);
  const runsRootFlag = flags.get('runs-root');
  const runsRoot = runsRootFlag !== undefined
    ? path.resolve(runsRootFlag)
    : (process.env.CLOUDPIT_TASK_HISTORY_REPORT_DIR?.trim() || path.join(project, '.quay', 'task-history-reports'));
  const result = generateTaskHistoryReport({
    project,
    settings: flags.get('settings') === undefined ? null : path.resolve(String(flags.get('settings'))),
    since,
    until,
    runsRoot,
    runId: flags.get('run-id') ?? defaultRunId(nowMs),
    projectId: flags.get('project-id') ?? null,
    nowMs,
    maxTasks: flags.get('max-tasks') === undefined ? null : Number(flags.get('max-tasks')),
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return result.ok ? 0 : 1;
}

/** @returns {number} */
function currentWindowHours() {
  const raw = process.env.CLOUDPIT_TASK_HISTORY_REPORT_WINDOW_HOURS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_WINDOW_MS / 3_600_000;
  const hours = Number(raw);
  return Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_WINDOW_MS / 3_600_000;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
