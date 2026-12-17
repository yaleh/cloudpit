import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ApiCredential, InferenceError, InferenceProfile } from '@/modules/llm-gateway/index.js';
import type { InferenceClient, InferenceCompletion, InferenceProfileOverrides, InferenceRequest } from '@/modules/llm-gateway/index.js';

import { TaskHistoryGenerationService } from '../task-history-generation.service.js';
import { outputSafeBatchSize, planContextBatches, type PipelineFrozenInput } from '../task-history-generation.model.js';
import { buildExtractionPrompt } from '@shared/task-history/pipeline.js';

/**
 * The in-process task-history generation run (THSR-006).
 *
 * A real frozen task store and a fake InferenceClient: the snapshot/freeze/report/validation
 * stages are the production functions, and only the HTTP completion is replaced. The case
 * asserts the report's profile provenance, the installed artifacts, the unchanged task store,
 * and a typed refusal when the profile is unconfigured.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const FIXTURE = path.join(REPO_ROOT, 'scripts', '__fixtures__', 'task-history', 'frozen-10');
const SINCE = '2026-12-12T04:00:00Z';
const UNTIL = '2026-12-12T14:00:00Z';
const NOW = Date.parse('2026-12-14T12:00:00Z');

function hashTree(root: string): string {
  const hash = createHash('sha256');
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) {
        hash.update(`d:${path.relative(root, full)}\n`);
        walk(full);
      } else {
        hash.update(`f:${path.relative(root, full)}:${fs.readFileSync(full, 'utf8')}\n`);
      }
    }
  };
  walk(root);
  return hash.digest('hex');
}

function tempProject(t: { after: (fn: () => void) => void }): { project: string; runsRoot: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'thsr-generation-'));
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, '.quay'), { recursive: true });
  fs.cpSync(path.join(FIXTURE, 'tasks'), path.join(project, 'tasks'), { recursive: true });
  fs.copyFileSync(path.join(FIXTURE, 'events.jsonl'), path.join(project, '.quay', 'task-status-events.jsonl'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { project, runsRoot: path.join(project, '.quay', 'task-history-reports') };
}

function profile(maxOutputTokens = 2000): InferenceProfile {
  return new InferenceProfile(
    {
      id: 'task-history',
      protocol: 'openai',
      baseUrl: 'http://gateway.invalid',
      model: 'fixture:task-history',
      authScheme: '',
      timeoutMs: 5000,
      maxOutputTokens,
      temperature: 0.3,
      budget: { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 200000 },
      batchSize: 4,
      maxSectionChars: 4000,
    },
    new ApiCredential('sk-fixture'),
  );
}

type FakePrompt = { pass: string; batchId?: string; tasks?: Array<{ taskId: string }>; extractions?: Array<{ tasks: Array<{ taskId: string }> }> };

/** Answers the two recorded passes with schema-valid JSON derived from the request. */
class FakeInferenceClient implements InferenceClient {
  readonly requests: InferenceRequest[] = [];

  constructor(
    readonly wrapResponse = false,
    readonly truncateBatchesLargerThan = 0,
    readonly profileMaxOutputTokens = 2000,
  ) {}

  resolve(_profileId: string, _overrides?: InferenceProfileOverrides): InferenceProfile {
    return profile(this.profileMaxOutputTokens);
  }

  async complete(_profileId: string, request: InferenceRequest): Promise<InferenceCompletion> {
    this.requests.push(request);
    const prompt = JSON.parse(request.user) as FakePrompt;
    let answer: Record<string, unknown>;
    if (prompt.pass === 'task-extraction') {
      if (this.truncateBatchesLargerThan > 0 && (prompt.tasks?.length ?? 0) > this.truncateBatchesLargerThan) {
        return {
          text: '{"schema":"task-history-semantic-extraction/v1","tasks":[',
          inputTokens: 100,
          outputTokens: this.profileMaxOutputTokens,
          stopReason: 'length',
          truncated: true,
          provenance: { profileId: 'task-history', protocol: 'openai', model: 'fixture:task-history', promptVersion: null, schemaVersion: null },
        };
      }
      answer = {
        schema: 'task-history-semantic-extraction/v1',
        batchId: prompt.batchId,
        tasks: (prompt.tasks ?? []).map((task) => ({
          taskId: task.taskId,
          themeKeys: ['theme-a'],
          claimedStatus: null,
          development: { expectation: 'e', interpretation: 'i', currentBoundary: 'b', evidenceRefs: [] },
          claims: [],
          openItems: [],
        })),
      };
    } else {
      const taskIds = (prompt.extractions ?? []).flatMap((extraction) => extraction.tasks.map((task) => task.taskId)).sort();
      answer = {
        schema: 'task-history-theme-synthesis/v1',
        themes: [{
          key: 'theme-a',
          title: 'Theme A',
          summary: 'summary',
          taskIds,
          relationship: 'capability',
          domainCompletion: 'complete',
          domainCompletionReason: 'all tasks are done',
          mechanicalBasis: { kind: 'none', value: null },
          evidenceRefs: [],
        }],
        timeline: taskIds.map((taskId) => ({ taskId, themeKey: 'theme-a', expectation: 'e', interpretation: 'i', currentBoundary: 'b', evidenceRefs: [] })),
      };
    }
    return {
      text: this.wrapResponse ? `Result:\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\`` : JSON.stringify(answer),
      inputTokens: 10,
      outputTokens: 10,
      stopReason: 'stop',
      truncated: false,
      provenance: { profileId: 'task-history', protocol: 'openai', model: 'fixture:task-history', promptVersion: null, schemaVersion: null },
    };
  }
}

test('output ceiling narrows extraction batches without changing the saved feature setting', () => {
  assert.equal(outputSafeBatchSize(4, 8000), 2);
  assert.equal(outputSafeBatchSize(4, 4000), 1);
  assert.equal(outputSafeBatchSize(1, 32000), 1);
  assert.equal(outputSafeBatchSize(8, 32000), 8);
});

test('context planner splits nominal batches by a conservative input and output budget', () => {
  const taskIds = ['a', 'b', 'c', 'd'];
  const input = {
    snapshot: { tasks: taskIds.map((id) => ({
      id, title: `Task ${id}`, status: 'done', labels: [], dependsOn: [], selection: 'root', timeSource: 'event', lastEventAt: NOW,
    })) },
    materials: Object.fromEntries(taskIds.map((id) => [id, { sections: [{
      name: 'proposal', heading: 'Proposal', startLine: 1, endLine: 1,
      excerptHash: 'sha256:test', text: 'x'.repeat(35_000), truncated: false,
    }] }])),
  } as unknown as PipelineFrozenInput;
  const batches = planContextBatches(input, taskIds, 4, 40_000, 100_000, 8_000);
  assert.ok(batches.length > 1, 'oversized nominal batch is split');
  for (const batch of batches) {
    const prompt = JSON.stringify(buildExtractionPrompt(input, batch, 40_000));
    assert.ok(prompt.length <= 100_000 - 8_000 - 8_192, `prompt chars ${prompt.length} stay under reserved budget`);
  }
});

test('generation extracts fenced JSON, records profile provenance and installs the run atomically', async (t) => {
  const { project, runsRoot } = tempProject(t);
  const tasksBefore = hashTree(path.join(project, 'tasks'));
  const client = new FakeInferenceClient(true);
  const service = new TaskHistoryGenerationService({ client, now: () => NOW });
  const result = await service.run({
    projectId: 'project-1',
    projectPath: project,
    runId: 'run-in-process',
    startedAt: new Date(NOW).toISOString(),
    since: SINCE,
    until: UNTIL,
    runsRoot,
  });
  assert.equal(result.ok, true, result.message ?? '');
  const runDir = path.join(runsRoot, 'run-in-process');
  const manifest = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(manifest.status, 'succeeded');
  const provider = manifest.provider as Record<string, unknown>;
  assert.equal(provider.profile, 'task-history');
  assert.equal(provider.protocol, 'openai');
  assert.equal(provider.model, 'fixture:task-history');
  for (const file of ['report.json', 'judgments.json', 'run-record.json']) {
    assert.ok(fs.statSync(path.join(runDir, file)).size > 0, `${file} must be installed`);
  }
  const report = JSON.parse(fs.readFileSync(path.join(runDir, 'report.json'), 'utf8')) as Record<string, unknown>;
  assert.equal((report.provider as Record<string, unknown>).profile, 'task-history');
  assert.equal(report.promptVersion, 'task-history-semantic-prompt/v1');
  assert.equal(report.schemaVersion, '1.0.0');
  assert.equal(hashTree(path.join(project, 'tasks')), tasksBefore, 'the task store is byte-identical');
  assert.deepEqual(fs.readdirSync(runsRoot).filter((name) => name.startsWith('.')), [], 'no staging directory remains');
  assert.ok(client.requests.length > 0, 'the model-calling stage ran through the injected client');
  assert.match(client.requests[0]?.system ?? '', /task-history-semantic-extraction\/v1/);
  assert.match(client.requests.at(-1)?.system ?? '', /task-history-theme-synthesis\/v1/);
  // Production must not spawn a coding-agent CLI for this path.
  const sources = ['task-history-generation.service.ts', 'task-history-generation.model.ts', 'task-history-report.refresh.service.ts']
    .map((file) => fs.readFileSync(path.join(import.meta.dirname, '..', file), 'utf8'))
    .join('\n')
    // Read the CODE, not prose: a header that says "no spawn" is not an invocation.
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  assert.equal(/from ['"]node:child_process['"]/.test(sources), false, 'no child-process import in the generation path');
  assert.equal(/child_process|spawnSync\(|\bspawn\(/.test(sources), false, 'no process spawn in the generation path');
});

test('truncated multi-task extraction batches split and retry as smaller batches', async (t) => {
  const { project, runsRoot } = tempProject(t);
  const client = new FakeInferenceClient(false, 1, 8000);
  const service = new TaskHistoryGenerationService({ client, now: () => NOW });
  const result = await service.run({
    projectId: 'project-1', projectPath: project, runId: 'run-split-truncation',
    startedAt: new Date(NOW).toISOString(), since: SINCE, until: UNTIL, runsRoot,
  });
  assert.equal(result.ok, true, result.message ?? '');
  const extractionTaskCounts = client.requests
    .map((request) => JSON.parse(request.user) as FakePrompt)
    .filter((prompt) => prompt.pass === 'task-extraction')
    .map((prompt) => prompt.tasks?.length ?? 0);
  assert.ok(extractionTaskCounts.some((count) => count > 1), 'the initial configured-size batch was attempted');
  assert.ok(extractionTaskCounts.some((count) => count === 1), 'truncated batches were retried as one-task batches');
  const runRecord = JSON.parse(fs.readFileSync(path.join(runsRoot, 'run-split-truncation', 'run-record.json'), 'utf8')) as { batches: Array<{ taskIds: string[] }> };
  assert.equal(runRecord.batches.filter((batch) => batch.taskIds.length > 0).length, 11, 'every task receives one successful extraction record');
});

test('an invalid extraction shape is reported as upstream-shape with a safe pass-specific reason', async (t) => {
  const { project, runsRoot } = tempProject(t);
  const client: InferenceClient = {
    resolve: () => profile(),
    complete: async () => ({
      text: '{}', inputTokens: 20, outputTokens: 2, stopReason: 'stop', truncated: false,
      provenance: { profileId: 'task-history', protocol: 'openai', model: 'fixture:task-history', promptVersion: null, schemaVersion: null },
    }),
  };
  const service = new TaskHistoryGenerationService({ client, now: () => NOW });
  const result = await service.run({
    projectId: 'project-1', projectPath: project, runId: 'run-invalid-extraction',
    startedAt: new Date(NOW).toISOString(), since: SINCE, until: UNTIL, runsRoot,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'upstream-shape');
  assert.match(result.message ?? '', /^the model returned an invalid task-history extraction response:/);
  const manifest = JSON.parse(fs.readFileSync(path.join(runsRoot, 'run-invalid-extraction', 'run.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(manifest.errorCode, 'upstream-shape');
  assert.equal(manifest.errorMessage, result.message);
});

test('a non-JSON model response reports safe shape diagnostics without echoing response text', async (t) => {
  const { project, runsRoot } = tempProject(t);
  const client: InferenceClient = {
    resolve: () => profile(),
    complete: async () => ({
      text: 'private model response text', inputTokens: 20, outputTokens: 5, stopReason: 'stop', truncated: false,
      provenance: { profileId: 'task-history', protocol: 'openai', model: 'fixture:task-history', promptVersion: null, schemaVersion: null },
    }),
  };
  const service = new TaskHistoryGenerationService({ client, now: () => NOW });
  const result = await service.run({
    projectId: 'project-1', projectPath: project, runId: 'run-non-json',
    startedAt: new Date(NOW).toISOString(), since: SINCE, until: UNTIL, runsRoot,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'upstream-parse');
  assert.match(result.message ?? '', /task-history extraction/);
  assert.match(result.message ?? '', /chars=\d+, startsWithArray=false, fenced=false/);
  assert.equal((result.message ?? '').includes('private model response text'), false);
});

test('an unconfigured profile fails closed with a typed code and a failed run manifest', async (t) => {
  const { project, runsRoot } = tempProject(t);
  const tasksBefore = hashTree(path.join(project, 'tasks'));
  const client: InferenceClient = {
    resolve: () => { throw new InferenceError('profile-unconfigured', 'no shared inference profile is configured for this feature'); },
    complete: async () => { throw new Error('the unconfigured path must not call upstream'); },
  };
  const service = new TaskHistoryGenerationService({ client, now: () => NOW });
  const result = await service.run({
    projectId: 'project-1',
    projectPath: project,
    runId: 'run-unconfigured',
    startedAt: new Date(NOW).toISOString(),
    since: SINCE,
    until: UNTIL,
    runsRoot,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'profile-unconfigured');
  const reason = result.message ?? '';
  assert.equal(reason.includes('/'), false, 'the panel reason carries no filesystem path');
  assert.equal(reason.includes('.json'), false, 'the panel reason names no settings file');
  const manifest = JSON.parse(fs.readFileSync(path.join(runsRoot, 'run-unconfigured', 'run.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(manifest.status, 'failed');
  assert.equal(manifest.errorCode, 'profile-unconfigured');
  assert.equal(fs.existsSync(path.join(runsRoot, 'run-unconfigured', 'report.json')), false, 'no partial success');
  assert.equal(hashTree(path.join(project, 'tasks')), tasksBefore);
});
