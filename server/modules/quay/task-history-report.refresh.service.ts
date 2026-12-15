import path from 'node:path';

import { createInferenceClient } from '@/modules/llm-gateway/index.js';

import { createTaskHistoryInProcessRunner, type TaskHistoryGenerationResult } from './task-history-generation.service.js';
import { resolveTaskHistoryFeatureSettingsPath } from './task-history-generation.settings.js';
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
 * The manual task-history report generation job (THSR-005, in-process since THSR-006).
 *
 * ONE RUN PER PROJECT. `start()` is single-flight: an in-memory claim answers the second caller
 * immediately, and a `<runsRoot>/.refresh.lock` record makes the claim hold across processes. A
 * dead or too-old owner is superseded.
 *
 * THE REQUEST DOES NOT WAIT. `start()` claims the project, launches the in-process generation and
 * answers 202; the route polls `status()`. Production no longer spawns the orchestrator script, so
 * no child model process is created. The generation service owns the run directory and the atomic
 * install; this service owns only the per-project claim and the lock file.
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

/** Everything one in-process run needs; the runner is injectable by a criterion. */
export type GenerationPlan = {
  projectId: string;
  projectPath: string;
  runId: string;
  startedAt: string;
  since: string;
  until: string;
  runsRoot: string;
  settingsPath: string | null;
};

export type GenerationOutcome = Pick<TaskHistoryGenerationResult, 'ok' | 'code' | 'message' | 'finishedAt'>;
export type GenerationRunner = (plan: GenerationPlan) => Promise<GenerationOutcome>;

export type TaskHistoryRefreshDeps = {
  now?: () => number;
  runsRoot?: (projectPath: string) => string;
  settingsPath?: (projectPath: string) => string | null;
  /** Absent composes the production in-process runner over the shared inference client. */
  generate?: GenerationRunner;
  lockStaleMs?: number;
  isProcessAlive?: (pid: number) => boolean;
  makeRunId?: (nowMs: number) => string;
  windowMs?: () => number;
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

/**
 * The file a run reads, by the shared precedence: the environment's named path, the
 * project's `.quay` override, the server-level document Settings edits, then shipped
 * defaults. `null` is the shipped-default state, never an error.
 */
export function defaultSettingsPath(projectPath: string): string | null {
  return resolveTaskHistoryFeatureSettingsPath({ projectPath }).path;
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

/** The production runner: one inference client and one budget guard for this service. */
export function createProductionGenerationRunner(): GenerationRunner {
  return createTaskHistoryInProcessRunner({ client: createInferenceClient() });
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
  const generate = deps.generate ?? createProductionGenerationRunner();
  const states = new Map<string, TaskHistoryGeneration>();

  async function run(plan: GenerationPlan): Promise<void> {
    let outcome: GenerationOutcome;
    try {
      outcome = await generate(plan);
    } catch (error) {
      outcome = {
        ok: false,
        code: 'generation-failed',
        message: error instanceof Error && error.message !== '' ? error.message : 'the generation run failed',
        finishedAt: new Date(now()).toISOString(),
      };
    }
    states.set(plan.projectId, {
      status: outcome.ok ? 'succeeded' : 'failed',
      runId: plan.runId,
      startedAt: plan.startedAt,
      finishedAt: outcome.finishedAt,
      code: outcome.ok ? null : outcome.code ?? 'generation-failed',
      message: outcome.ok ? null : outcome.message,
    });
    await releaseLock(lockFileOf(plan.runsRoot), plan.runId);
  }

  async function start(input: RefreshStartInput): Promise<RefreshStartResult> {
    if (states.get(input.projectId)?.status === 'running') return { ok: false, reason: 'generation-in-flight' };
    const nowMs = now();
    const runId = makeRunId(nowMs);
    const startedAt = new Date(nowMs).toISOString();
    const root = runsRoot(input.projectPath);
    const file = lockFileOf(root);
    // Claim the project synchronously, before the lock round-trip yields: two calls in one tick
    // must not both reach the generation launch.
    states.set(input.projectId, { status: 'running', runId, startedAt, finishedAt: null, code: null, message: null });
    const record: LockRecord = { pid: process.pid, runId, startedAt, childPid: null, projectId: input.projectId };
    if (!(await acquireLock(file, record, nowMs, lockStaleMs, isProcessAlive))) {
      if (states.get(input.projectId)?.runId === runId) states.delete(input.projectId);
      return { ok: false, reason: 'generation-in-flight' };
    }
    const plan: GenerationPlan = {
      projectId: input.projectId,
      projectPath: input.projectPath,
      runId,
      startedAt,
      since: new Date(nowMs - windowMs()).toISOString(),
      until: startedAt,
      runsRoot: root,
      settingsPath: settingsPath(input.projectPath),
    };
    void writeLock(file, record, false).catch(() => undefined);
    void run(plan);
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
