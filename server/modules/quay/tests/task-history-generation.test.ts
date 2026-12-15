import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ApiCredential, InferenceError, InferenceProfile } from '@/modules/llm-gateway/index.js';
import type { InferenceClient, InferenceCompletion, InferenceProfileOverrides, InferenceRequest } from '@/modules/llm-gateway/index.js';

import { TaskHistoryGenerationService } from '../task-history-generation.service.js';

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

function profile(): InferenceProfile {
  return new InferenceProfile(
    {
      id: 'task-history',
      protocol: 'openai',
      baseUrl: 'http://gateway.invalid',
      model: 'fixture:task-history',
      apiKeyFile: 'unused',
      apiKeyVar: '',
      authScheme: '',
      timeoutMs: 5000,
      maxOutputTokens: 2000,
      temperature: 0.3,
      budget: { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 200000 },
      capabilities: { structuredOutput: 'json-mode', maxContextTokens: 200000, maxOutputTokens: 8192, longInput: true },
    },
    new ApiCredential('sk-fixture'),
  );
}

type FakePrompt = { pass: string; batchId?: string; tasks?: Array<{ taskId: string }>; extractions?: Array<{ tasks: Array<{ taskId: string }> }> };

/** Answers the two recorded passes with schema-valid JSON derived from the request. */
class FakeInferenceClient implements InferenceClient {
  readonly requests: InferenceRequest[] = [];

  resolve(_profileId: string, _overrides?: InferenceProfileOverrides): InferenceProfile {
    return profile();
  }

  async complete(_profileId: string, request: InferenceRequest): Promise<InferenceCompletion> {
    this.requests.push(request);
    const prompt = JSON.parse(request.user) as FakePrompt;
    let answer: Record<string, unknown>;
    if (prompt.pass === 'task-extraction') {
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
      text: JSON.stringify(answer),
      inputTokens: 10,
      outputTokens: 10,
      stopReason: 'stop',
      truncated: false,
      provenance: { profileId: 'task-history', protocol: 'openai', model: 'fixture:task-history', promptVersion: null, schemaVersion: null },
    };
  }
}

test('generation runs in-process, records profile provenance and installs the run atomically', async (t) => {
  const { project, runsRoot } = tempProject(t);
  const tasksBefore = hashTree(path.join(project, 'tasks'));
  const client = new FakeInferenceClient();
  const service = new TaskHistoryGenerationService({ client, now: () => NOW });
  const result = await service.run({
    projectId: 'project-1',
    projectPath: project,
    runId: 'run-in-process',
    startedAt: new Date(NOW).toISOString(),
    since: SINCE,
    until: UNTIL,
    runsRoot,
    settingsPath: null,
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
    settingsPath: null,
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
