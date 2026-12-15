/**
 * The in-process task-history generation run (THSR-006).
 *
 * WHAT CHANGED FROM THSR-005. The job used to spawn `scripts/task-history-refresh.mjs`,
 * which spawned `codex exec`. Production now runs the SAME stages in this process —
 * snapshot → freeze → generate through the shared `InferenceClient` → validate →
 * atomic install — so report generation creates no coding-agent session, transcript or
 * child model process.
 *
 * ATOMIC AND FAIL-CLOSED. Artifacts are written under `<runsRoot>/.staging-<runId>/`
 * and one rename publishes the run. Any failure installs a failed run directory with
 * `errorCode`/`errorMessage` and the nested `error` shape the store reader consumes,
 * and never a partial success. The task store is read-only throughout.
 */
import fs from 'node:fs';
import path from 'node:path';

import { isInferenceError } from '@/modules/llm-gateway/index.js';
import type { InferenceClient } from '@/modules/llm-gateway/index.js';
import {
  buildBaseline,
  buildFrozenInput,
  buildSnapshot,
  mergeJudgmentStores,
  validateClaims,
  validateReport,
  writeJudgmentStore,
} from '@shared/task-history/pipeline.js';

import { TaskHistoryModelPass } from './task-history-generation.model.js';
import {
  TASK_HISTORY_PROFILE_ID,
  taskHistoryFeatureSettings,
} from './task-history-generation.settings.js';

export const RUN_STORE_SCHEMA = 'task-history-report-run-store/v1';

export type TaskHistoryGenerationInput = {
  projectId: string;
  projectPath: string;
  runId: string;
  startedAt: string;
  since: string;
  until: string;
  runsRoot: string;
};

export type TaskHistoryGenerationResult = {
  ok: boolean;
  runId: string;
  status: 'succeeded' | 'failed';
  code: string | null;
  message: string | null;
  finishedAt: string;
  directory?: string;
};

/** A failure with a stable code; `message` is safe for the run manifest and the panel. */
class GenerationRunError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'GenerationRunError';
    this.code = code;
  }
}

function writeJson(file: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/** The failure code/message a thrown stage error becomes. No path and no secret. */
function failureOf(error: unknown): { code: string; message: string } {
  if (error instanceof GenerationRunError) return { code: error.code, message: error.message };
  if (isInferenceError(error)) return { code: error.code, message: error.message };
  return { code: 'generation-failed', message: 'the generation run failed' };
}

export type TaskHistoryGenerationServiceOptions = {
  client: InferenceClient;
  now?: () => number;
};

export class TaskHistoryGenerationService {
  readonly #client: InferenceClient;
  readonly #now: () => number;

  constructor(options: TaskHistoryGenerationServiceOptions) {
    this.#client = options.client;
    this.#now = options.now ?? (() => Date.now());
  }

  async run(input: TaskHistoryGenerationInput): Promise<TaskHistoryGenerationResult> {
    const staging = path.join(input.runsRoot, `.staging-${input.runId}`);
    const work = path.join(staging, 'work');
    const finishedAt = (): string => new Date(this.#now()).toISOString();
    let code: string | null = null;
    let message: string | null = null;
    try {
      const tasksDir = path.join(input.projectPath, 'tasks');
      const eventsFile = path.join(input.projectPath, '.quay', 'task-status-events.jsonl');
      if (!fs.existsSync(input.projectPath) || !fs.existsSync(tasksDir)) {
        throw new GenerationRunError('project-tasks-missing', 'the project has no task store to report on');
      }
      // Resolve BEFORE any expensive stage: an unconfigured/invalid profile is a cheap,
      // typed refusal, not a half-run that installs a snapshot-only directory. The v2
      // profile carries the report's model, decoding knobs, budget and batch plan.
      const profile = this.#client.resolve(TASK_HISTORY_PROFILE_ID);
      const settings = taskHistoryFeatureSettings(profile);

      fs.mkdirSync(work, { recursive: true });
      const snapshotDir = path.join(work, 'snapshot');
      const snapshotPath = path.join(snapshotDir, 'manifest.json');
      const baselinePath = path.join(snapshotDir, 'baseline.json');
      const snapshot = buildSnapshot({
        tasksDir,
        eventsFile,
        window: { from: input.since, to: input.until },
        maxTasks: 500,
        includeTasksWithoutHistoryByMtime: false,
        generatedAt: input.startedAt,
      });
      writeJson(snapshotPath, snapshot);
      writeJson(baselinePath, buildBaseline(snapshot));
      const frozenInput = buildFrozenInput({ snapshotPath, baselinePath, tasksDir });

      const modelPass = new TaskHistoryModelPass(this.#client, settings.profileId);
      const { report, runRecord } = await modelPass.generate({
        input: frozenInput,
        batchSize: settings.batchSize,
        maxSectionChars: settings.maxSectionChars,
        generatedAt: input.startedAt,
        runId: input.runId,
        overrides: {},
      });
      const schemaResult = validateReport(report) as { ok: boolean; errors: string[] };
      if (!schemaResult.ok) {
        throw new GenerationRunError('validation-failed', 'the generated report failed schema validation');
      }

      const claims = validateClaims(frozenInput, report, { now: input.startedAt }) as {
        judgments: Parameters<typeof mergeJudgmentStores>[1];
      };
      const reportDir = path.join(work, 'report');
      const reportPath = path.join(reportDir, 'report.json');
      const judgmentsPath = path.join(reportDir, 'judgments.json');
      const runRecordPath = path.join(reportDir, 'run-record.json');
      writeJson(reportPath, report);
      writeJson(runRecordPath, runRecord);
      const store = mergeJudgmentStores(null, claims.judgments, input.startedAt);
      writeJudgmentStore(judgmentsPath, store);

      const install = path.join(staging, 'install');
      fs.mkdirSync(install, { recursive: true });
      fs.copyFileSync(reportPath, path.join(install, 'report.json'));
      fs.copyFileSync(judgmentsPath, path.join(install, 'judgments.json'));
      fs.copyFileSync(runRecordPath, path.join(install, 'run-record.json'));
      const provider = report.provider;
      const batches = runRecord.batches;
      writeJson(path.join(install, 'run.json'), {
        schema: RUN_STORE_SCHEMA,
        runId: input.runId,
        projectId: input.projectId,
        projectPath: input.projectPath,
        status: 'succeeded',
        startedAt: input.startedAt,
        finishedAt: finishedAt(),
        generatedAt: report.generatedAt,
        reportFile: 'report.json',
        judgmentsFile: 'judgments.json',
        runRecordFile: 'run-record.json',
        provider,
        snapshotHash: report.snapshotHash ?? null,
        inputHash: report.inputHash ?? null,
        reportHash: report.reportHash ?? null,
        rawResponseCount: Array.isArray(batches) ? batches.length : 0,
      });
      const target = path.join(input.runsRoot, input.runId);
      if (fs.existsSync(target)) throw new GenerationRunError('run-id-collision', 'the run directory already exists');
      fs.mkdirSync(input.runsRoot, { recursive: true });
      fs.renameSync(install, target);
      fs.rmSync(staging, { recursive: true, force: true });
      return { ok: true, runId: input.runId, status: 'succeeded', code: null, message: null, finishedAt: finishedAt(), directory: target };
    } catch (error) {
      ({ code, message } = failureOf(error));
      // The log line carries the stable code only: never a path, a key or a raw payload.
      console.error(`[task-history-generation] run failed: ${code}`);
      const failedAt = finishedAt();
      try {
        fs.rmSync(staging, { recursive: true, force: true });
        const failedStage = path.join(input.runsRoot, `.staging-${input.runId}-failed`);
        writeJson(path.join(failedStage, 'run.json'), {
          schema: RUN_STORE_SCHEMA,
          runId: input.runId,
          projectId: input.projectId,
          projectPath: input.projectPath,
          status: 'failed',
          startedAt: input.startedAt,
          finishedAt: failedAt,
          errorCode: code,
          errorMessage: message,
          error: { code, message },
        });
        fs.mkdirSync(input.runsRoot, { recursive: true });
        fs.renameSync(failedStage, path.join(input.runsRoot, input.runId));
      } catch {
        /* the run.json is the evidence; the caller still receives the typed outcome */
      }
      return { ok: false, runId: input.runId, status: 'failed', code, message, finishedAt: failedAt };
    }
  }
}

/** The production runner: one client and one budget guard per composed refresh service. */
export function createTaskHistoryInProcessRunner(
  options: TaskHistoryGenerationServiceOptions,
): (input: TaskHistoryGenerationInput) => Promise<TaskHistoryGenerationResult> {
  const service = new TaskHistoryGenerationService(options);
  return (input) => service.run(input);
}
