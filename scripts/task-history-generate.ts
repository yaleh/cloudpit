#!/usr/bin/env npx tsx
/** Direct source-tree task-history runner and mechanical planning wrapper. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createInferenceClient } from '@/modules/llm-gateway/index.js';
import { outputSafeBatchSize, planContextBatches } from '@/modules/quay-history/task-history-generation.model.js';
import { TaskHistoryGenerationService, type TaskHistoryGenerationInput } from '@/modules/quay-history/task-history-generation.service.js';
import { TASK_HISTORY_PROFILE_ID, taskHistoryFeatureSettings } from '@/modules/quay-history/task-history-generation.settings.js';
import { buildBaseline, buildExtractionPrompt, buildFrozenInput, buildSnapshot } from '@shared/task-history/pipeline.js';

const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
type Flags = Map<string, string | boolean>;

function usage(): string {
  return 'usage: npx tsx --tsconfig server/tsconfig.json scripts/task-history-generate.ts <plan|run> --project <path> [--project-id <id>] [--since <iso>] [--until <iso>] [--runs-root <path>] [--run-id <id>] [--batch-size <n>] [--section-chars <n>]';
}
function parse(argv: string[]): { command: string; flags: Flags } {
  const command = argv[0] ?? '';
  const flags: Flags = new Map();
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') { flags.set('json', true); continue; }
    if (typeof arg !== 'string' || !arg.startsWith('--')) throw new Error(`unexpected argument ${String(arg)}`);
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
    flags.set(arg.slice(2), value);
  }
  return { command, flags };
}
function str(flags: Flags, key: string): string | undefined {
  const value = flags.get(key);
  return typeof value === 'string' ? value : undefined;
}
function positive(flags: Flags, key: string, fallback: number): number {
  const raw = str(flags, key);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`--${key} must be a positive integer`);
  return value;
}
function project(flags: Flags): string { return path.resolve(str(flags, 'project') ?? process.cwd()); }
function timestamp(flags: Flags, key: string, fallback: string): string {
  const value = str(flags, key) ?? fallback;
  if (Number.isNaN(Date.parse(value))) throw new Error(`--${key} must be an ISO timestamp`);
  return value;
}
function root(flags: Flags, projectPath: string): string {
  return path.resolve(str(flags, 'runs-root') ?? path.join(projectPath, '.quay', 'task-history-reports'));
}
function output(value: unknown): void { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); }

function plan(flags: Flags): Record<string, unknown> {
  const projectPath = project(flags);
  const until = timestamp(flags, 'until', new Date().toISOString());
  const since = timestamp(flags, 'since', new Date(Date.parse(until) - WINDOW_MS).toISOString());
  const tasksDir = path.join(projectPath, 'tasks');
  const eventsFile = path.join(projectPath, '.quay', 'task-status-events.jsonl');
  if (!fs.existsSync(tasksDir)) throw new Error(`project has no tasks directory: ${projectPath}`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'task-history-plan-'));
  try {
    const snapshot = buildSnapshot({ tasksDir, eventsFile, window: { from: since, to: until }, maxTasks: 500, includeTasksWithoutHistoryByMtime: false, generatedAt: until }) as Record<string, any>;
    const snapshotPath = path.join(temp, 'manifest.json');
    const baselinePath = path.join(temp, 'baseline.json');
    fs.writeFileSync(snapshotPath, JSON.stringify(snapshot));
    fs.writeFileSync(baselinePath, JSON.stringify(buildBaseline(snapshot)));
    const frozen = buildFrozenInput({ snapshotPath, baselinePath, tasksDir });
    const client = createInferenceClient();
    const profile = client.resolve(TASK_HISTORY_PROFILE_ID);
    const feature = taskHistoryFeatureSettings(profile);
    const batchSize = positive(flags, 'batch-size', feature.batchSize);
    const sectionChars = positive(flags, 'section-chars', feature.maxSectionChars);
    const batches = planContextBatches(frozen, snapshot.tasks.map((task: { id: string }) => task.id), outputSafeBatchSize(batchSize, profile.maxOutputTokens), sectionChars, profile.capabilities.maxContextTokens, profile.maxOutputTokens);
    const promptChars = batches.map((batch) => JSON.stringify(buildExtractionPrompt(frozen, batch, sectionChars)).length);
    const statusCounts = Object.fromEntries(snapshot.tasks.reduce((m, task) => { m.set(task.status, (m.get(task.status) ?? 0) + 1); return m; }, new Map<string, number>()));
    const hashes = new Set(snapshot.tasks.map((task) => task.contentHash));
    const sectionCount = Object.values(frozen.materials).reduce((n, material) => n + material.sections.length, 0);
    return { project: projectPath, since, until, taskCount: snapshot.tasks.length, readErrors: snapshot.readErrors?.length ?? 0, snapshotHash: snapshot.snapshotHash, statusCounts, uniqueContentHashes: hashes.size, duplicateContentGroups: snapshot.tasks.length - hashes.size, sectionCount, profile: { id: profile.id, protocol: profile.protocol, model: profile.model }, configuredBatchSize: batchSize, sectionChars, plannedBatchCount: batches.length, estimatedModelCalls: batches.length + 1, batchSizes: batches.map((batch) => batch.taskIds.length), estimatedExtractionPromptChars: promptChars.reduce((a, b) => a + b, 0), maxExtractionPromptChars: Math.max(...promptChars, 0), estimatedInputTokens: Math.ceil(promptChars.reduce((a, b) => a + b, 0) / 4), note: 'Mechanical snapshot and context plan only; no model call and no report write.' };
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

async function run(flags: Flags): Promise<Record<string, unknown>> {
  const projectPath = project(flags);
  const startedAt = new Date().toISOString();
  const until = timestamp(flags, 'until', startedAt);
  const since = timestamp(flags, 'since', new Date(Date.parse(until) - WINDOW_MS).toISOString());
  const input: TaskHistoryGenerationInput = { projectId: str(flags, 'project-id') ?? path.basename(projectPath), projectPath, runId: str(flags, 'run-id') ?? `cli-${startedAt.replace(/[-:.]/g, '')}`, startedAt, since, until, runsRoot: root(flags, projectPath) };
  const result = await new TaskHistoryGenerationService({ client: createInferenceClient() }).run(input);
  return { ...result, project: projectPath, since, until, elapsedMs: Date.now() - Date.parse(startedAt) };
}

const { command, flags } = parse(process.argv.slice(2));
try {
  if (command === 'plan') output(plan(flags));
  else if (command === 'run') output(await run(flags));
  else { process.stderr.write(`${usage()}\n`); process.exitCode = 2; }
} catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; }
