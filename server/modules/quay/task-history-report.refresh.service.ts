import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { findApplicationRoot, getModuleDirectory } from '@/shared/utils.js';

import { REPORT_RUNS_DIRNAME } from './task-history-report.service.js';
import {
  acquireLock,
  isLockLive,
  lockFileOf,
  processAlive,
  readLock,
  releaseLock,
  writeLock,
  type LockRecord,
} from './task-history-report.refresh.lock.js';

/**
 * The manual task-history report generation job (THSR-005).
 *
 * ONE RUN PER PROJECT. `start()` is single-flight: an in-memory claim answers the second caller
 * immediately, and a `<runsRoot>/.refresh.lock` record (see the lock module) makes the claim hold
 * across processes. A dead or too-old owner is superseded, so a crashed server does not wedge the
 * button forever.
 *
 * THE REQUEST DOES NOT WAIT. The orchestrator (`scripts/task-history-refresh.mjs`) is spawned as a
 * child; `start()` returns once the child exists, and the state map is updated on exit. The route
 * answers 202 with the run id and the panel polls `status()`.
 *
 * WRITES. This service writes only the lock file under the project's
 * `.quay/task-history-reports/`; the orchestrator owns the run directory. Neither touches a task,
 * goal or session row.
 */

export type TaskHistoryGenerationStatus = 'idle' | 'running' | 'succeeded' | 'failed';

export type TaskHistoryGeneration = {
  status: TaskHistoryGenerationStatus;
  runId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  code: string | null;
  message: string | null;
};

export type RefreshStartInput = { projectId: string; projectPath: string };
export type RefreshStatusInput = RefreshStartInput;

export type RefreshStartResult =
  | { ok: true; runId: string; status: 'running'; startedAt: string }
  | { ok: false; reason: 'generation-in-flight' };

export type GenerationChild = Pick<ChildProcess, 'pid' | 'on' | 'stderr'>;

export type GenerationPlan = {
  scriptPath: string;
  args: string[];
  appRoot: string;
  projectId: string;
  projectPath: string;
  runId: string;
  startedAt: string;
  runsRoot: string;
};

export type TaskHistoryRefreshDeps = {
  now?: () => number;
  runsRoot?: (projectPath: string) => string;
  settingsPath?: (projectPath: string) => string | null;
  spawnGeneration?: (plan: GenerationPlan) => GenerationChild;
  lockStaleMs?: number;
  isProcessAlive?: (pid: number) => boolean;
  makeRunId?: (nowMs: number) => string;
  windowMs?: () => number;
  appRoot?: string;
};

export type TaskHistoryRefreshService = {
  start(input: RefreshStartInput): Promise<RefreshStartResult>;
  status(input: RefreshStatusInput): Promise<TaskHistoryGeneration>;
};

export const IDLE_GENERATION: TaskHistoryGeneration = {
  status: 'idle',
  runId: null,
  startedAt: null,
  finishedAt: null,
  code: null,
  message: null,
};

function defaultRunsRoot(projectPath: string): string {
  return process.env.CLOUDPIT_TASK_HISTORY_REPORT_DIR?.trim() || path.join(projectPath, REPORT_RUNS_DIRNAME);
}

function defaultSettingsPath(projectPath: string): string | null {
  const configured = process.env.CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS?.trim();
  if (configured !== undefined && configured !== '') return path.resolve(configured);
  const local = path.join(projectPath, '.quay', 'task-history-report.settings.json');
  return fs.existsSync(local) ? local : null;
}

function defaultWindowMs(): number {
  const raw = process.env.CLOUDPIT_TASK_HISTORY_REPORT_WINDOW_HOURS;
  const hours = raw === undefined ? Number.NaN : Number(raw);
  return Number.isFinite(hours) && hours > 0 ? hours * 3_600_000 : 7 * 24 * 3_600_000;
}

function defaultRunId(nowMs: number): string {
  const stamp = new Date(nowMs).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `run-${stamp}-${Math.random().toString(16).slice(2, 8)}`;
}

/** Reads the newest run manifest; `null` when the child produced none. */
function readRunManifest(runsRoot: string, runId: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(runsRoot, runId, 'run.json'), 'utf8')) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

export function createTaskHistoryRefreshService(
  deps: TaskHistoryRefreshDeps = {},
): TaskHistoryRefreshService {
  const now = deps.now ?? (() => Date.now());
  const runsRoot = deps.runsRoot ?? defaultRunsRoot;
  const settingsPath = deps.settingsPath ?? defaultSettingsPath;
  const windowMs = deps.windowMs ?? defaultWindowMs;
  const makeRunId = deps.makeRunId ?? defaultRunId;
  const isProcessAlive = deps.isProcessAlive ?? processAlive;
  const lockStaleMs = deps.lockStaleMs ?? 30 * 60 * 1000;
  const appRoot = deps.appRoot ?? findApplicationRoot(getModuleDirectory(import.meta.url));
  const states = new Map<string, TaskHistoryGeneration>();

  /** Reads the child's manifest and publishes the terminal state; the exit code alone is not enough. */
  function settle(
    projectId: string,
    root: string,
    runId: string,
    startedAt: string,
    exitCode: number | null,
    spawnError?: Error,
  ): void {
    const manifest = readRunManifest(root, runId);
    const nested = manifest !== null && typeof manifest.error === 'object' && manifest.error !== null
      ? manifest.error as Record<string, unknown>
      : {};
    const ok = spawnError === undefined && exitCode === 0 && manifest?.status === 'succeeded';
    const code = ok
      ? null
      : (typeof manifest?.errorCode === 'string' ? manifest.errorCode
        : typeof nested.code === 'string' ? nested.code
          : spawnError !== undefined ? 'generation-spawn-failed' : 'generation-failed');
    const message = ok
      ? null
      : (typeof manifest?.errorMessage === 'string' ? manifest.errorMessage
        : typeof nested.message === 'string' ? nested.message
          : spawnError !== undefined ? spawnError.message : `generation exited ${String(exitCode)}`);
    const finishedAt = typeof manifest?.finishedAt === 'string' ? manifest.finishedAt : new Date(now()).toISOString();
    states.set(projectId, { status: ok ? 'succeeded' : 'failed', runId, startedAt, finishedAt, code, message });
    void releaseLock(lockFileOf(root), runId);
  }

  async function start(input: RefreshStartInput): Promise<RefreshStartResult> {
    if (states.get(input.projectId)?.status === 'running') return { ok: false, reason: 'generation-in-flight' };
    const nowMs = now();
    const runId = makeRunId(nowMs);
    const startedAt = new Date(nowMs).toISOString();
    const root = runsRoot(input.projectPath);
    const file = lockFileOf(root);
    // Claim the project synchronously, before the lock round-trip yields: two calls in one tick
    // must not both reach the spawn.
    states.set(input.projectId, { status: 'running', runId, startedAt, finishedAt: null, code: null, message: null });
    const record: LockRecord = { pid: process.pid, runId, startedAt, childPid: null, projectId: input.projectId };
    if (!(await acquireLock(file, record, nowMs, lockStaleMs, isProcessAlive))) {
      if (states.get(input.projectId)?.runId === runId) states.delete(input.projectId);
      return { ok: false, reason: 'generation-in-flight' };
    }
    const settings = settingsPath(input.projectPath);
    const since = new Date(nowMs - windowMs()).toISOString();
    const args = [
      '--project', input.projectPath, '--since', since, '--until', startedAt,
      '--run-id', runId, '--runs-root', root, '--now', startedAt, '--project-id', input.projectId,
    ];
    if (settings !== null) args.push('--settings', settings);
    const plan: GenerationPlan = {
      scriptPath: path.join(appRoot, 'scripts', 'task-history-refresh.mjs'),
      args, appRoot, projectId: input.projectId, projectPath: input.projectPath, runId, startedAt, runsRoot: root,
    };
    let settled = false;
    const finish = (exitCode: number | null, spawnError?: Error): void => {
      if (settled) return;
      settled = true;
      settle(input.projectId, root, runId, startedAt, exitCode, spawnError);
    };
    try {
      const spawnGeneration = deps.spawnGeneration ?? ((target: GenerationPlan): GenerationChild => spawn(
        process.execPath,
        [target.scriptPath, ...target.args],
        { cwd: target.appRoot, env: process.env, stdio: ['ignore', 'ignore', 'pipe'] },
      ));
      const child = spawnGeneration(plan);
      if (typeof child.pid === 'number') {
        void writeLock(file, { ...record, childPid: child.pid }, false).catch(() => undefined);
      }
      child.on('exit', (code) => finish(code));
      child.on('error', (error) => finish(null, error));
      child.stderr?.on('data', () => undefined);
    } catch (error) {
      finish(null, error instanceof Error ? error : new Error(String(error)));
    }
    return { ok: true, runId, status: 'running', startedAt };
  }

  async function status(input: RefreshStatusInput): Promise<TaskHistoryGeneration> {
    const state = states.get(input.projectId);
    if (state !== undefined) return state;
    const record = readLock(lockFileOf(runsRoot(input.projectPath)));
    if (record !== null && isLockLive(record, now(), lockStaleMs, isProcessAlive)) {
      return { status: 'running', runId: record.runId, startedAt: record.startedAt, finishedAt: null, code: null, message: null };
    }
    return IDLE_GENERATION;
  }

  return { start, status };
}
