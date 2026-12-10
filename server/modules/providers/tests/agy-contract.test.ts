/**
 * agy provider M0 — measured contract, fixtures and fake ACP harness.
 *
 * Everything asserted here was measured against agy 1.5.25 (2026-12-07 session
 * 684c1742 and 2026-12-04 session 1882522c). The test is deliberately offline:
 * it reads committed fixtures and drives a fake `agy` executable under a
 * throwaway HOME/PATH, so it passes on a host with no agy installed and never
 * touches the real `~/.gemini/antigravity-cli`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-contract.test.ts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  normalizeAgyAcpUpdate,
  readAgyAcpAvailableCommands,
} from '@/modules/providers/list/agy/acp/agy-acp-normalize.js';
import type { AgyAcpUpdate } from '@/modules/providers/list/agy/acp/agy-acp-client.js';
import { readAgySessionTranscript } from '@/modules/providers/list/agy/sessions/agy-transcript-reader.js';

import {
  MEASURED_AGY_VERSION,
  createFakeAgySandbox,
  runFakeAgy,
  spawnFakeAcpTransport,
} from './helpers/fake-agy-executable.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const ACP_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'agy-acp-frames.jsonl');
const HEADLESS_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'agy-headless-events.jsonl');
const TRANSCRIPT_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'agy-transcript-rows.jsonl');
const SUMMARIES_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'agy-summaries-metadata.json');
// The measured three-turn ACP log this task's token_budget table is driven
// from: `docs/evidence/agy-token-usage/08-acp-zeroframe-timing.jsonl`.
const USAGE_TIMING_LOG = path.resolve(
  TEST_DIRECTORY,
  '../../../..',
  'docs/evidence/agy-token-usage/08-acp-zeroframe-timing.jsonl',
);

type Json = Record<string, unknown>;

interface AcpFixtureRecord {
  id: string;
  class: string;
  direction: string;
  agyVersion: string;
  provenance: string;
  sourceCommand: string;
  frame: Json;
}

interface HeadlessFixtureRecord {
  id: string;
  class: string;
  agyVersion: string;
  provenance: string;
  sourceCommand: string;
  event: Json;
  stderr?: string;
}

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const recordAt = (value: unknown, at: string): Json => {
  assert.ok(isRecord(value), `${at} must be a JSON object`);
  return value;
};

const has = (object: Json, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(object, key);

const field = (object: Json, key: string, at: string): unknown => {
  assert.ok(has(object, key), `${at}.${key} is missing`);
  return object[key];
};

const str = (object: Json, key: string, at: string): string => {
  const value = field(object, key, at);
  assert.equal(typeof value, 'string', `${at}.${key} must be a string`);
  assert.notEqual((value as string).trim(), '', `${at}.${key} must not be empty`);
  return value as string;
};

const num = (object: Json, key: string, at: string): number => {
  const value = field(object, key, at);
  assert.equal(typeof value, 'number', `${at}.${key} must be a number`);
  return value as number;
};

const bool = (object: Json, key: string, at: string): void => {
  const value = field(object, key, at);
  assert.equal(typeof value, 'boolean', `${at}.${key} must be a boolean`);
};

const arr = (object: Json, key: string, at: string): unknown[] => {
  const value = field(object, key, at);
  assert.ok(Array.isArray(value), `${at}.${key} must be an array`);
  return value as unknown[];
};

const readJsonl = <T>(file: string): T[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);

const acpRecords = readJsonl<AcpFixtureRecord>(ACP_FIXTURE);
const headlessRecords = readJsonl<HeadlessFixtureRecord>(HEADLESS_FIXTURE);

const acpRecordOfClass = (fixtureClass: string): AcpFixtureRecord => {
  const record = acpRecords.find((candidate) => candidate.class === fixtureClass);
  assert.ok(record, `fixture has no record for class ${fixtureClass}`);
  return record;
};

const acpRecordById = (id: string): AcpFixtureRecord => {
  const record = acpRecords.find((candidate) => candidate.id === id);
  assert.ok(record, `fixture has no record with id ${id}`);
  return record;
};

const validateAcpFixtureHeader = (record: AcpFixtureRecord): void => {
  str(record as unknown as Json, 'id', 'record');
  str(record as unknown as Json, 'class', 'record');
  assert.match(record.direction, /^(client->agent|agent->client)$/);
  assert.equal(record.agyVersion, MEASURED_AGY_VERSION);
  assert.match(record.provenance, /^measured/);
  assert.ok(record.sourceCommand.trim().length > 0);
  assert.equal(record.frame.jsonrpc, '2.0');
};

const validateInitialize = (record: AcpFixtureRecord): void => {
  const frame = record.frame;
  if (record.direction === 'client->agent') {
    assert.equal(str(frame, 'method', 'initialize.request'), 'initialize');
    num(frame, 'id', 'initialize.request');
    const params = recordAt(field(frame, 'params', 'initialize.request'), 'initialize.request.params');
    num(params, 'protocolVersion', 'initialize.request.params');
    recordAt(
      field(params, 'clientCapabilities', 'initialize.request.params'),
      'initialize.request.params.clientCapabilities',
    );
    return;
  }

  num(frame, 'id', 'initialize.result');
  const result = recordAt(field(frame, 'result', 'initialize.result'), 'initialize.result.result');
  num(result, 'protocolVersion', 'initialize.result.result');
  const capabilities = recordAt(
    field(result, 'agentCapabilities', 'initialize.result.result'),
    'initialize.result.result.agentCapabilities',
  );
  bool(capabilities, 'loadSession', 'initialize.result.result.agentCapabilities');
  assert.ok(
    has(capabilities, 'sessionCapabilities') || has(capabilities, 'session_capabilities'),
    'initialize result must expose session capabilities',
  );
  const agentInfo = recordAt(
    field(result, 'agentInfo', 'initialize.result.result'),
    'initialize.result.result.agentInfo',
  );
  assert.equal(
    str(agentInfo, 'name', 'initialize.result.result.agentInfo'),
    'Antigravity ACP Server',
  );
  assert.equal(
    str(agentInfo, 'version', 'initialize.result.result.agentInfo'),
    MEASURED_AGY_VERSION,
  );
  const authMethods = arr(result, 'authMethods', 'initialize.result.result');
  assert.ok(authMethods.length >= 4, 'initialize result must list the four auth methods');
  for (const method of authMethods) {
    const entry = recordAt(method, 'initialize.result.result.authMethods[]');
    str(entry, 'id', 'initialize.result.result.authMethods[]');
    str(entry, 'name', 'initialize.result.result.authMethods[]');
    str(entry, 'description', 'initialize.result.result.authMethods[]');
  }
};

const validateSessionNew = (record: AcpFixtureRecord): void => {
  const frame = record.frame;
  if (record.direction === 'client->agent') {
    assert.equal(str(frame, 'method', 'session/new.request'), 'session/new');
    num(frame, 'id', 'session/new.request');
    const params = recordAt(field(frame, 'params', 'session/new.request'), 'session/new.request.params');
    str(params, 'cwd', 'session/new.request.params');
    arr(params, 'mcpServers', 'session/new.request.params');
    return;
  }

  const result = recordAt(field(frame, 'result', 'session/new.result'), 'session/new.result.result');
  str(result, 'sessionId', 'session/new.result.result');
  const models = recordAt(field(result, 'models', 'session/new.result.result'), 'session/new.result.result.models');
  const availableModels = arr(models, 'availableModels', 'session/new.result.result.models');
  assert.ok(availableModels.length > 0, 'session/new must advertise at least one model');
  for (const model of availableModels) {
    const entry = recordAt(model, 'session/new.result.result.models.availableModels[]');
    str(entry, 'modelId', 'session/new.result.result.models.availableModels[]');
    str(entry, 'name', 'session/new.result.result.models.availableModels[]');
  }
  str(models, 'currentModelId', 'session/new.result.result.models');
  const modes = recordAt(field(result, 'modes', 'session/new.result.result'), 'session/new.result.result.modes');
  str(modes, 'currentModeId', 'session/new.result.result.modes');
  const availableModes = arr(modes, 'availableModes', 'session/new.result.result.modes');
  assert.ok(availableModes.length > 0, 'session/new must advertise at least one mode');
  for (const mode of availableModes) {
    const entry = recordAt(mode, 'session/new.result.result.modes.availableModes[]');
    str(entry, 'id', 'modes[]');
    str(entry, 'name', 'modes[]');
    str(entry, 'description', 'modes[]');
  }
  const configOptions = arr(result, 'configOptions', 'session/new.result.result');
  assert.ok(configOptions.length > 0, 'session/new must advertise configOptions');
  for (const option of configOptions) {
    const entry = recordAt(option, 'session/new.result.result.configOptions[]');
    str(entry, 'id', 'configOptions[]');
    str(entry, 'name', 'configOptions[]');
    str(entry, 'category', 'configOptions[]');
    str(entry, 'type', 'configOptions[]');
    assert.ok(has(entry, 'currentValue'), 'configOptions[].currentValue is missing');
    assert.ok(arr(entry, 'options', 'configOptions[]').length > 0, 'configOptions[].options is empty');
  }
};

const validateSessionPrompt = (record: AcpFixtureRecord): void => {
  const frame = record.frame;
  if (record.direction === 'client->agent') {
    assert.equal(str(frame, 'method', 'session/prompt.request'), 'session/prompt');
    num(frame, 'id', 'session/prompt.request');
    const params = recordAt(
      field(frame, 'params', 'session/prompt.request'),
      'session/prompt.request.params',
    );
    str(params, 'sessionId', 'session/prompt.request.params');
    const prompt = arr(params, 'prompt', 'session/prompt.request.params');
    assert.ok(prompt.length > 0, 'session/prompt must carry at least one prompt part');
    for (const part of prompt) {
      const entry = recordAt(part, 'session/prompt.request.params.prompt[]');
      assert.equal(str(entry, 'type', 'prompt[]'), 'text');
      str(entry, 'text', 'prompt[]');
    }
    return;
  }

  const result = recordAt(field(frame, 'result', 'session/prompt.result'), 'session/prompt.result.result');
  assert.equal(str(result, 'stopReason', 'session/prompt.result.result'), 'end_turn');
  const usage = recordAt(field(result, 'usage', 'session/prompt.result.result'), 'session/prompt.result.result.usage');
  num(usage, 'inputTokens', 'usage');
  num(usage, 'outputTokens', 'usage');
  num(usage, 'totalTokens', 'usage');
  num(usage, 'cachedReadTokens', 'usage');
  num(usage, 'cachedWriteTokens', 'usage');
  num(usage, 'thoughtTokens', 'usage');
};

const validateSessionUpdate = (record: AcpFixtureRecord): void => {
  const frame = record.frame;
  assert.equal(str(frame, 'method', 'session/update'), 'session/update');
  const params = recordAt(field(frame, 'params', 'session/update'), 'session/update.params');
  str(params, 'sessionId', 'session/update.params');
  const update = recordAt(field(params, 'update', 'session/update.params'), 'session/update.params.update');
  const sessionUpdate = str(update, 'sessionUpdate', 'session/update.params.update');
  switch (sessionUpdate) {
    case 'available_commands_update': {
      const commands = arr(update, 'availableCommands', 'session/update.params.update');
      assert.ok(commands.length > 0, 'available_commands_update must carry commands');
      for (const command of commands) {
        const entry = recordAt(command, 'availableCommands[]');
        str(entry, 'name', 'availableCommands[]');
        str(entry, 'description', 'availableCommands[]');
      }
      return;
    }
    case 'usage_update':
      num(update, 'used', 'usage_update');
      num(update, 'size', 'usage_update');
      return;
    case 'session_info_update':
      str(update, 'title', 'session_info_update');
      return;
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const content = recordAt(field(update, 'content', sessionUpdate), `${sessionUpdate}.content`);
      assert.equal(str(content, 'type', `${sessionUpdate}.content`), 'text');
      str(content, 'text', `${sessionUpdate}.content`);
      return;
    }
    case 'current_mode_update':
      str(update, 'currentModeId', 'current_mode_update');
      return;
    case 'tool_call':
    case 'tool_call_update': {
      str(update, 'toolCallId', sessionUpdate);
      str(update, 'name', sessionUpdate);
      str(update, 'status', sessionUpdate);
      str(update, 'kind', sessionUpdate);
      str(update, 'title', sessionUpdate);
      recordAt(field(update, 'args', sessionUpdate), `${sessionUpdate}.args`);
      if (update.status === 'completed') {
        assert.ok(
          has(update, 'rawOutput') || has(update, 'content'),
          `${sessionUpdate} completed must carry rawOutput or content`,
        );
      }
      return;
    }
    default:
      assert.fail(`unmeasured session/update variant: ${sessionUpdate}`);
  }
};

const validatePermissionRequest = (record: AcpFixtureRecord): void => {
  const frame = record.frame;
  assert.equal(str(frame, 'method', 'session/request_permission'), 'session/request_permission');
  assert.equal(typeof frame.id, 'number', 'session/request_permission needs a JSON-RPC id');
  const params = recordAt(
    field(frame, 'params', 'session/request_permission'),
    'session/request_permission.params',
  );
  str(params, 'sessionId', 'session/request_permission.params');
  const toolCall = recordAt(
    field(params, 'toolCall', 'session/request_permission.params'),
    'session/request_permission.params.toolCall',
  );
  assert.equal(str(toolCall, 'sessionUpdate', 'toolCall'), 'tool_call');
  str(toolCall, 'toolCallId', 'toolCall');
  str(toolCall, 'name', 'toolCall');
  str(toolCall, 'status', 'toolCall');
  str(toolCall, 'kind', 'toolCall');
  str(toolCall, 'title', 'toolCall');
  const options = arr(params, 'options', 'session/request_permission.params');
  const optionIds = options.map((option) => {
    const entry = recordAt(option, 'session/request_permission.params.options[]');
    str(entry, 'optionId', 'options[]');
    str(entry, 'name', 'options[]');
    str(entry, 'kind', 'options[]');
    return entry.optionId as string;
  });
  assert.ok(optionIds.includes('allow'), 'permission options must include allow');
  assert.ok(optionIds.includes('deny'), 'permission options must include deny');
};

const validatePermissionReply = (record: AcpFixtureRecord): void => {
  const frame = record.frame;
  assert.equal(typeof frame.id, 'number', 'permission reply needs a JSON-RPC id');
  const result = recordAt(
    field(frame, 'result', 'session/request_permission.reply'),
    'session/request_permission.reply.result',
  );
  const outcome = recordAt(field(result, 'outcome', 'session/request_permission.reply.result'), 'outcome');
  assert.equal(str(outcome, 'outcome', 'outcome'), 'selected');
  str(outcome, 'optionId', 'outcome');
};

const validateAcpFrame = (record: AcpFixtureRecord): void => {
  validateAcpFixtureHeader(record);
  switch (record.class) {
    case 'acp-initialize':
      validateInitialize(record);
      return;
    case 'acp-session-new':
      validateSessionNew(record);
      return;
    case 'acp-session-prompt':
      validateSessionPrompt(record);
      return;
    case 'acp-session-update':
      validateSessionUpdate(record);
      return;
    case 'acp-session-request-permission':
      validatePermissionRequest(record);
      return;
    case 'acp-session-request-permission-reply':
      validatePermissionReply(record);
      return;
    default:
      assert.fail(`unknown ACP fixture class: ${record.class}`);
  }
};

const validateHeadlessEvent = (record: HeadlessFixtureRecord): void => {
  assert.equal(record.agyVersion, MEASURED_AGY_VERSION);
  assert.match(record.provenance, /^measured/);
  assert.ok(record.sourceCommand.trim().length > 0);
  const event = record.event;
  const eventName = str(event, 'event', 'headless event');

  if (record.class === 'headless-init') {
    assert.equal(eventName, 'init');
    str(event, 'conversation_id', 'headless init');
    const init = recordAt(field(event, 'init', 'headless init'), 'headless init.init');
    str(init, 'model', 'headless init.init');
    str(init, 'cwd', 'headless init.init');
    str(init, 'permission_mode', 'headless init.init');
    const tools = arr(init, 'tools', 'headless init.init');
    assert.ok(tools.length > 0, 'headless init must list tools');
    assert.ok(tools.every((tool) => typeof tool === 'string' && tool.length > 0));
    return;
  }

  if (record.class === 'headless-step-update') {
    assert.equal(eventName, 'step_update');
    const update = recordAt(
      field(event, 'step_update', 'headless step_update'),
      'headless step_update.step_update',
    );
    str(update, 'conversation_id', 'step_update');
    num(update, 'step_index', 'step_update');
    const state = str(update, 'state', 'step_update');
    assert.ok(state === 'ACTIVE' || state === 'DONE', `unexpected state ${state}`);
    str(update, 'step_type', 'step_update');
    if (update.step_type === 'agent_response' && state === 'ACTIVE') {
      str(update, 'text_delta', 'step_update');
    }
    if (has(update, 'usage')) {
      const usage = recordAt(update.usage, 'step_update.usage');
      num(usage, 'input_tokens', 'step_update.usage');
      num(usage, 'output_tokens', 'step_update.usage');
      num(usage, 'total_tokens', 'step_update.usage');
    }
    return;
  }

  assert.equal(record.class, 'headless-result');
  assert.equal(eventName, 'result');
  const result = recordAt(field(event, 'result', 'headless result'), 'headless result.result');
  str(result, 'conversation_id', 'headless result.result');
  const status = str(result, 'status', 'headless result.result');
  assert.ok(status === 'SUCCESS' || status === 'ERROR', `unexpected result status ${status}`);
  assert.equal(typeof result.response, 'string', 'headless result.response must be a string');
  num(result, 'num_turns', 'headless result.result');
  const usage = recordAt(field(result, 'usage', 'headless result.result'), 'headless result.result.usage');
  num(usage, 'input_tokens', 'result.usage');
  num(usage, 'output_tokens', 'result.usage');
  num(usage, 'total_tokens', 'result.usage');
  if (status === 'ERROR') {
    str(result, 'error', 'headless result.result');
    assert.equal(str(result, 'finished_reason', 'headless result.result'), 'error');
    assert.ok(record.stderr && record.stderr.trim().length > 0, 'an ERROR result fixture must record stderr');
  }
};

const validateTranscriptRow = (row: Json): void => {
  num(row, 'step_index', 'transcript row');
  str(row, 'source', 'transcript row');
  const type = str(row, 'type', 'transcript row');
  assert.ok(
    type === 'USER_INPUT' || type === 'PLANNER_RESPONSE' || type === 'GENERIC',
    `unmeasured transcript row type ${type}`,
  );
  str(row, 'status', 'transcript row');
  const createdAt = str(row, 'created_at', 'transcript row');
  assert.match(createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

  if (type === 'USER_INPUT') {
    const content = str(row, 'content', 'USER_INPUT');
    assert.match(content, /<USER_REQUEST>[\s\S]*<\/USER_REQUEST>/);
    return;
  }

  if (type === 'PLANNER_RESPONSE') {
    str(row, 'model', 'PLANNER_RESPONSE');
    num(row, 'input_tokens', 'PLANNER_RESPONSE');
    num(row, 'cache_read_tokens', 'PLANNER_RESPONSE');
    num(row, 'output_tokens', 'PLANNER_RESPONSE');
    if (has(row, 'tool_calls')) {
      const toolCalls = arr(row, 'tool_calls', 'PLANNER_RESPONSE');
      assert.ok(toolCalls.length > 0, 'PLANNER_RESPONSE tool_calls must not be empty');
      for (const toolCall of toolCalls) {
        const entry = recordAt(toolCall, 'tool_calls[]');
        str(entry, 'name', 'tool_calls[]');
        recordAt(field(entry, 'args', 'tool_calls[]'), 'tool_calls[].args');
      }
    } else {
      assert.equal(typeof row.content, 'string', 'PLANNER_RESPONSE without tool_calls needs content');
    }
    return;
  }

  str(row, 'content', 'GENERIC');
};

const validateSummariesMetadata = (metadata: Json): void => {
  assert.equal(metadata.agyVersion, MEASURED_AGY_VERSION);
  assert.match(str(metadata, 'provenance', 'summaries metadata'), /^measured/);
  const schema = str(metadata, 'schema', 'summaries metadata');
  assert.match(schema, /CREATE TABLE `conversation_summaries`/);
  const columns = arr(metadata, 'columns', 'summaries metadata').map(String);
  for (const required of [
    'conversation_id',
    'title',
    'preview',
    'step_count',
    'last_modified_time',
    'workspace_uris',
    'status',
    'project_id',
    'raw_summary',
  ]) {
    assert.ok(columns.includes(required), `conversation_summaries.${required} is missing`);
  }
  const rows = arr(metadata, 'sampleRows', 'summaries metadata');
  assert.ok(rows.length > 0, 'summaries metadata must carry a measured sample row');
  for (const row of rows) {
    const entry = recordAt(row, 'summaries sampleRows[]');
    str(entry, 'conversation_id', 'sample row');
    num(entry, 'step_count', 'sample row');
    str(entry, 'last_modified_time', 'sample row');
    str(entry, 'status', 'sample row');
    str(entry, 'app_data_dir', 'sample row');
    const uris = str(entry, 'workspace_uris', 'sample row');
    const parsed = JSON.parse(uris) as unknown;
    assert.ok(Array.isArray(parsed), 'workspace_uris must be a JSON array string');
  }
  const notEvaluated = arr(metadata, 'notEvaluated', 'summaries metadata').map(String);
  assert.ok(
    notEvaluated.some((entry) => /protobuf/i.test(entry)),
    'the undecoded protobuf payload must stay declared as not-evaluated',
  );
};

const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const deleteAt = (root: Json, dotted: string): void => {
  const parts = dotted.split('.');
  let cursor: Json = root;
  for (const part of parts.slice(0, -1)) {
    cursor = recordAt(field(cursor, part, dotted), dotted);
  }
  const last = parts[parts.length - 1];
  assert.ok(has(cursor, last), `mutation target ${dotted} does not exist`);
  delete cursor[last];
};

const measuredVersionFrom = (sandbox: Parameters<typeof runFakeAgy>[0]): string => {
  const run = runFakeAgy(sandbox, ['--version']);
  assert.equal(run.status, 0, `agy --version failed: ${run.stderr}`);
  const version = run.stdout.trim();
  assert.match(version, /^\d+\.\d+\.\d+$/);
  return version;
};

const assertMeasuredVersion = (version: string): void => {
  assert.equal(version, MEASURED_AGY_VERSION);
};

test('fixture files cover exactly the six ACP classes and three headless events', () => {
  const classes = [...new Set(acpRecords.map((record) => record.class))].sort();
  assert.deepEqual(classes, [
    'acp-initialize',
    'acp-session-new',
    'acp-session-prompt',
    'acp-session-request-permission',
    'acp-session-request-permission-reply',
    'acp-session-update',
  ]);
  const headlessClasses = [...new Set(headlessRecords.map((record) => record.class))].sort();
  assert.deepEqual(headlessClasses, ['headless-init', 'headless-result', 'headless-step-update']);
  assert.ok(acpRecords.length >= 19, 'fixture must retain the measured ACP variants');
  assert.ok(headlessRecords.length >= 7, 'fixture must retain the measured headless variants');
});

test('every ACP fixture frame has the measured field shape', () => {
  for (const record of acpRecords) {
    validateAcpFrame(record);
  }
});

test('every headless fixture event has the measured field shape', () => {
  for (const record of headlessRecords) {
    validateHeadlessEvent(record);
  }
});

test('a missing field turns the ACP contract red', () => {
  const mutations: Array<[string, string, string]> = [
    ['initialize result', 'acp-initialize-result', 'frame.result.agentInfo.version'],
    ['session/new result', 'acp-session-new-result', 'frame.result.sessionId'],
    ['session/new models', 'acp-session-new-result', 'frame.result.models'],
    ['session/prompt usage', 'acp-session-prompt-result', 'frame.result.usage.totalTokens'],
    ['session update content', 'acp-session-update-agent-message', 'frame.params.update.content.text'],
    ['tool call id', 'acp-session-update-tool-call-run-command', 'frame.params.update.toolCallId'],
    ['permission options', 'acp-session-request-permission', 'frame.params.options'],
    ['permission reply option', 'acp-session-request-permission-reply', 'frame.result.outcome.optionId'],
  ];
  for (const [label, fixtureId, dotted] of mutations) {
    const record = cloneJson(acpRecordById(fixtureId));
    deleteAt(record.frame, dotted.replace(/^frame\./, ''));
    assert.throws(() => validateAcpFrame(record), Error, label);
  }

  const wrongVersion = cloneJson(acpRecordOfClass('acp-initialize'));
  wrongVersion.agyVersion = '1.5.24';
  assert.throws(() => validateAcpFrame(wrongVersion));

  const unknownUpdate = cloneJson(acpRecordOfClass('acp-session-update'));
  (unknownUpdate.frame.params as Json).update = { sessionUpdate: 'unmeasured_update' };
  assert.throws(() => validateAcpFrame(unknownUpdate), /unmeasured/);
});

test('a missing field turns the headless contract red', () => {
  const recordFor = (fixtureClass: string): HeadlessFixtureRecord => {
    const record = headlessRecords.find((candidate) => candidate.class === fixtureClass);
    assert.ok(record);
    return record;
  };

  const missingTools = cloneJson(recordFor('headless-init'));
  deleteAt(missingTools.event.init as Json, 'tools');
  assert.throws(() => validateHeadlessEvent(missingTools));

  const missingState = cloneJson(recordFor('headless-step-update'));
  deleteAt(missingState.event.step_update as Json, 'state');
  assert.throws(() => validateHeadlessEvent(missingState));

  const missingStatus = cloneJson(recordFor('headless-result'));
  deleteAt(missingStatus.event.result as Json, 'status');
  assert.throws(() => validateHeadlessEvent(missingStatus));

  const badError = cloneJson(headlessRecords.find((record) => record.id === 'headless-error-missing-event')!);
  delete badError.event.result;
  assert.throws(() => validateHeadlessEvent(badError));
});

test('transcript_full.jsonl rows keep the measured shape', () => {
  const rows = readJsonl<Json>(TRANSCRIPT_FIXTURE);
  assert.equal(rows.length, 6);
  for (const row of rows) {
    validateTranscriptRow(row);
  }
  assert.ok(rows.some((row) => row.type === 'USER_INPUT'));
  assert.ok(rows.some((row) => row.type === 'PLANNER_RESPONSE' && has(row, 'tool_calls')));
  assert.ok(rows.some((row) => row.type === 'PLANNER_RESPONSE' && !has(row, 'tool_calls')));
  assert.ok(rows.some((row) => row.type === 'GENERIC'));

  const missingStatus = cloneJson(rows[0]!);
  delete missingStatus.status;
  assert.throws(() => validateTranscriptRow(missingStatus));

  const missingModel = cloneJson(rows[1]!);
  delete missingModel.model;
  assert.throws(() => validateTranscriptRow(missingModel));
});

test('conversation_summaries metadata keeps the measured schema', () => {
  const metadata = JSON.parse(readFileSync(SUMMARIES_FIXTURE, 'utf8')) as Json;
  validateSummariesMetadata(metadata);

  const missingRowField = cloneJson(metadata);
  const sampleRows = missingRowField.sampleRows as Json[];
  delete sampleRows[0]!.last_modified_time;
  assert.throws(() => validateSummariesMetadata(missingRowField));

  const missingColumn = cloneJson(metadata);
  (missingColumn.columns as string[]).splice(
    (missingColumn.columns as string[]).indexOf('last_modified_time'),
    1,
  );
  assert.throws(() => validateSummariesMetadata(missingColumn));
});

test('the measured available_commands_update frame reads as the advertised slash commands', () => {
  const record = acpRecordById('acp-session-update-available-commands');
  const params = recordAt(record.frame.params, 'session/update.params');
  const update = recordAt(
    field(params, 'update', 'session/update.params'),
    'session/update.params.update',
  ) as AgyAcpUpdate;

  const commands = readAgyAcpAvailableCommands(update);
  assert.ok(commands, 'the reader must recognize an available_commands_update frame');
  assert.equal(commands.length, 9, 'the measured frame advertises nine commands');
  assert.deepEqual(
    commands.map((command) => command.name),
    [
      'goal',
      'compact',
      'schedule',
      'browser',
      'plan',
      'grill-me',
      'learn',
      'agy-customizations',
      'antigravity-guide',
    ],
  );
  for (const command of commands) {
    assert.ok(command.name.trim(), 'every advertised command must carry a non-empty name');
    assert.ok(command.description?.trim(), `command ${command.name} must carry a non-empty description`);
  }

  // The reader takes the frame out of the transcript path deliberately: it is
  // not an unknown kind, so normalizing it must neither emit a row nor reach
  // `onDropped`. This is the "read, not dropped" half of the criterion.
  const dropped: string[] = [];
  const rows = normalizeAgyAcpUpdate(update, {
    sessionId: 'app-session',
    blockKey: 'block-1',
    onDropped: (kind) => dropped.push(kind),
  });
  assert.deepEqual(rows, [], 'a control frame is not a transcript row');
  assert.deepEqual(dropped, [], 'available_commands_update is read, never reported as an unknown frame');

  assert.equal(
    readAgyAcpAvailableCommands({ sessionUpdate: 'agent_message_chunk' } as typeof update),
    null,
    'a non-command frame is not claimed by the reader',
  );
});

test('a usage_update frame yields the token_budget shape the composer consumes', () => {
  const options = { sessionId: 'app-session', blockKey: 'block-1' };
  const usageFrames = (update: AgyAcpUpdate) =>
    normalizeAgyAcpUpdate(update, options).filter(
      (message) => message.kind === 'status' && message.status === 'usage',
    );

  // The first turn's `used: 0` is a "no reading yet" placeholder, measured in
  // `08-acp-zeroframe-timing.jsonl` to arrive ~5ms after `session/prompt` and
  // before every `agent_message_chunk`; the second and third turns never send
  // it. The normalization layer drops it (a client dedupe would still let the
  // chip flash 0), while the established `status:'usage'` frame is untouched.
  const zero = normalizeAgyAcpUpdate(
    { sessionUpdate: 'usage_update', used: 0, size: 1048576 },
    options,
  );
  assert.equal(usageFrames({ sessionUpdate: 'usage_update', used: 0, size: 1048576 }).length, 1);
  assert.equal(
    zero.filter((message) => message.text === 'token_budget').length,
    0,
    'a used:0 frame must not produce a token_budget frame',
  );

  // The measured three-turn table. Every turn's frame `used` equals that same
  // turn's `session/prompt` result `usage.totalTokens` (README §8.1), and the
  // frame's `size` is the per-model window (200_000 for v4.1flash here).
  const records = readJsonl<Json>(USAGE_TIMING_LOG);
  const turnResults = records
    .filter((record) => record.kind === 'turn-result')
    .map((record) => record.resultUsage as { totalTokens: number });
  const measuredUpdates = records
    .filter((record) => record.kind === 'notification')
    .map((record) => record.update as Json | undefined)
    .filter(
      (update): update is Json =>
        update !== undefined
        && update.sessionUpdate === 'usage_update'
        && typeof update.used === 'number'
        && update.used > 0,
    );
  assert.equal(turnResults.length, 3, 'the log holds the three measured turns');
  assert.equal(measuredUpdates.length, 3, 'one positive usage_update per measured turn');

  const table = turnResults.map((result, index) => {
    const update = measuredUpdates[index]!;
    assert.equal(
      update.used,
      result.totalTokens,
      `frame ${index + 1} used must equal that turn's usage.totalTokens`,
    );
    return {
      used: update.used as number,
      size: update.size as number,
      totalTokens: result.totalTokens,
    };
  });
  assert.deepEqual(
    table.map((row) => row.used),
    [11288, 12068, 12132],
    'the table must be driven by the measured 08 log, not a hand-typed choice',
  );

  for (const row of table) {
    const frames = normalizeAgyAcpUpdate(
      { sessionUpdate: 'usage_update', used: row.used, size: row.size },
      options,
    );
    const budgetFrame = frames.find((message) => message.text === 'token_budget');
    assert.ok(budgetFrame, `used=${row.used} must produce a token_budget frame`);
    const budget = budgetFrame.tokenBudget as Record<string, unknown>;
    assert.equal(budget.used, row.totalTokens);
    assert.equal(budget.total, row.size);
    const breakdown = budget.breakdown as { input: number; output: number };
    assert.equal(
      breakdown.input + breakdown.output,
      budget.used,
      `breakdown must sum to used for ${row.used}`,
    );
    // The existing status:'usage' frame is retained alongside the new one.
    assert.equal(
      frames.filter((message) => message.kind === 'status' && message.status === 'usage').length,
      1,
    );
  }

  // A frame without `size` falls back to the shared default window. The budget
  // still carries a `total`, but it is a declared default rather than a
  // measured occupancy, so `used/total` must not read as a complete occupancy.
  const noSize = normalizeAgyAcpUpdate(
    { sessionUpdate: 'usage_update', used: 11288 },
    options,
  );
  const fallbackFrame = noSize.find((message) => message.text === 'token_budget');
  assert.ok(fallbackFrame, 'a used:>0 frame without size still produces a token_budget frame');
  const fallbackBudget = fallbackFrame.tokenBudget as Record<string, number>;
  assert.equal(fallbackBudget.total, 160000, 'size-less frames fall back to resolveContextWindow()');
  assert.ok(
    fallbackBudget.used < fallbackBudget.total,
    'the fallback window must not be reported as complete occupancy',
  );
  assert.notEqual(fallbackBudget.used / fallbackBudget.total, 1);
});

test('fake agy runs under a temp PATH without a real agy or ~/.gemini', async () => {
  const sandbox = await createFakeAgySandbox();
  try {
    assert.equal(measuredVersionFrom(sandbox), MEASURED_AGY_VERSION);
    assert.equal(sandbox.env.HOME, sandbox.homeDir);
    assert.ok(sandbox.env.PATH);
    const pathEntries = String(sandbox.env.PATH).split(path.delimiter);
    const realAgyDirs = String(process.env.PATH ?? '')
      .split(path.delimiter)
      .filter((entry) => entry && existsSync(path.join(entry, 'agy')));
    for (const realAgyDir of realAgyDirs) {
      assert.ok(
        !pathEntries.includes(realAgyDir),
        `the fake sandbox must not inherit the real agy PATH entry ${realAgyDir}`,
      );
    }
    assert.equal(existsSync(path.join(sandbox.homeDir, '.gemini')), false);

    const withoutFake = spawnSync('agy', ['--version'], {
      env: { HOME: sandbox.homeDir, PATH: path.dirname(process.execPath) },
      encoding: 'utf8',
    });
    assert.equal(withoutFake.status, null, 'a sanitized PATH must not resolve a real agy');
    assert.equal((withoutFake.error as NodeJS.ErrnoException | undefined)?.code, 'ENOENT');
  } finally {
    await sandbox.dispose();
  }
});

test('the version guard is readable and rejects a different CLI version', async () => {
  const current = await createFakeAgySandbox();
  try {
    const version = measuredVersionFrom(current);
    assertMeasuredVersion(version);
    for (const record of acpRecords) {
      assert.equal(record.agyVersion, version);
    }
    const initializeResult = acpRecordById('acp-initialize-result');
    const result = initializeResult.frame.result as Json;
    const agentInfo = result.agentInfo as Json;
    assert.equal(agentInfo.version, version);
  } finally {
    await current.dispose();
  }

  const stale = await createFakeAgySandbox({ version: '1.5.24' });
  try {
    const version = measuredVersionFrom(stale);
    assert.throws(() => assertMeasuredVersion(version), /1\.5\.25/);
  } finally {
    await stale.dispose();
  }
});

test('fake ACP transport serves initialize, session/new, session/prompt and permission', async () => {
  const sandbox = await createFakeAgySandbox();
  const transport = spawnFakeAcpTransport(sandbox);
  try {
    const initialize = await transport.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
    });
    const initResult = recordAt(initialize.result, 'initialize.result');
    const agentInfo = recordAt(initResult.agentInfo, 'initialize.result.agentInfo');
    assert.equal(agentInfo.version, MEASURED_AGY_VERSION);

    const created = await transport.request('session/new', { cwd: sandbox.dir, mcpServers: [] });
    const newResult = recordAt(created.result, 'session/new.result');
    const sessionId = str(newResult, 'sessionId', 'session/new.result');

    const prompt = await transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'Say exactly FAKE_ACP_OK' }],
    });
    const promptResult = recordAt(prompt.result, 'session/prompt.result');
    assert.equal(str(promptResult, 'stopReason', 'session/prompt.result'), 'end_turn');

    const message = await transport.waitForUpdate(
      (update) => update.sessionUpdate === 'agent_message_chunk',
    );
    const messageContent = recordAt(message.content, 'agent_message_chunk.content');
    assert.equal(messageContent.text, 'FAKE_ACP_OK');

    const permissionPrompt = await transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'FAKE_AGY_PERMISSION please' }],
    });
    const permissionResult = recordAt(permissionPrompt.result, 'session/prompt.result');
    assert.equal(str(permissionResult, 'stopReason', 'session/prompt.result'), 'end_turn');

    const permissionRequest = transport.frames.find(
      (frame) => frame.method === 'session/request_permission',
    );
    assert.ok(permissionRequest, 'fake agy must emit session/request_permission');
    const params = recordAt(permissionRequest.params, 'session/request_permission.params');
    const options = arr(params, 'options', 'session/request_permission.params');
    assert.deepEqual(
      options.map((option) => recordAt(option, 'options[]').optionId),
      ['allow', 'deny'],
    );

    const completed = await transport.waitForUpdate(
      (update) => update.sessionUpdate === 'tool_call_update' && update.status === 'completed',
    );
    assert.match(JSON.stringify(completed), /FAKE_AGY_PERMISSION/);
    assert.equal(completed.name, 'run_command');
    assert.equal(completed.kind, 'execute');
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
});

test('a denied permission is reported as a failed tool, not a silent success', async () => {
  const sandbox = await createFakeAgySandbox();
  const transport = spawnFakeAcpTransport(sandbox, { permissionDecision: 'deny' });
  try {
    await transport.request('initialize', { protocolVersion: 1 });
    const created = await transport.request('session/new', { cwd: sandbox.dir, mcpServers: [] });
    const sessionId = str(
      recordAt(created.result, 'session/new.result'),
      'sessionId',
      'session/new.result',
    );
    await transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'FAKE_AGY_PERMISSION' }],
    });
    const failed = await transport.waitForUpdate(
      (update) => update.sessionUpdate === 'tool_call_update' && update.status === 'failed',
    );
    assert.match(JSON.stringify(failed), /Permission denied/);
    const message = await transport.waitForUpdate(
      (update) =>
        update.sessionUpdate === 'agent_message_chunk' &&
        recordAt(update.content, 'content').text === 'DENIED',
    );
    assert.equal(message.sessionUpdate, 'agent_message_chunk');
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
});

test('fake headless stream-json accepts two event=user turns on one conversation', async () => {
  const sandbox = await createFakeAgySandbox();
  try {
    const input =
      JSON.stringify({
        event: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'Reply with exactly MT_ONE' }] },
      }) +
      '\n' +
      JSON.stringify({
        event: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'Reply with exactly MT_TWO' }] },
      }) +
      '\n';
    const run = runFakeAgy(
      sandbox,
      ['--disable-slash-commands', '--input-format', 'stream-json', '--output-format', 'stream-json'],
      { input },
    );
    assert.equal(run.status, 0, run.stderr);
    const lines = run.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Json);
    const init = lines.filter((line) => line.event === 'init');
    const results = lines
      .filter((line) => line.event === 'result')
      .map((line) => recordAt(line.result, 'headless result'));
    assert.equal(init.length, 1);
    assert.equal(results.length, 2);
    assert.deepEqual(results.map((result) => result.num_turns), [1, 2]);
    assert.equal(new Set(results.map((result) => result.conversation_id)).size, 1);
    assert.ok(results.every((result) => result.status === 'SUCCESS'));
    const stepUpdates = lines.filter((line) => line.event === 'step_update');
    assert.ok(stepUpdates.length >= 6, 'each turn must emit its step_update sequence');
  } finally {
    await sandbox.dispose();
  }
});

test('fake headless stream-json reproduces the measured error branches', async () => {
  const sandbox = await createFakeAgySandbox();
  const args = [
    '--disable-slash-commands',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
  ];
  try {
    const missingEvent = runFakeAgy(sandbox, args, {
      input: JSON.stringify({ type: 'user', message: { role: 'user', content: [] } }) + '\n',
    });
    assert.equal(missingEvent.status, 1);
    const missingEventResult = recordAt(
      (JSON.parse(
        missingEvent.stdout.split('\n').filter((line) => line.includes('"event":"result"'))[0]!,
      ) as Json).result,
      'error result',
    );
    assert.equal(missingEventResult.status, 'ERROR');
    assert.match(String(missingEventResult.error), /missing the "event" field/);
    assert.match(missingEvent.stderr, /missing the "event" field/);

    const missingMessage = runFakeAgy(sandbox, args, {
      input: JSON.stringify({ event: 'user', content: [{ type: 'text', text: 'hi' }] }) + '\n',
    });
    assert.equal(missingMessage.status, 1);
    const missingMessageResult = recordAt(
      (JSON.parse(
        missingMessage.stdout.split('\n').filter((line) => line.includes('"event":"result"'))[0]!,
      ) as Json).result,
      'error result',
    );
    assert.equal(missingMessageResult.status, 'ERROR');
    assert.match(String(missingMessageResult.error), /missing the "message" field/);

    const unsupported = runFakeAgy(sandbox, args, {
      input: JSON.stringify({ event: 'user_message', message: { role: 'user', content: [] } }) + '\n',
    });
    assert.equal(unsupported.status, 0);
    assert.match(unsupported.stderr, /ignoring unsupported stream input message event "user_message"/);
    assert.equal(
      unsupported.stdout.split('\n').filter((line) => line.includes('"event":"result"')).length,
      0,
    );
  } finally {
    await sandbox.dispose();
  }
});

test('a history read stamps every persisted assistant row with its turn identity', async () => {
  // A complete transcript whose last two turns were opened by messages delivered
  // into the session (a background-task receipt), not by a typed prompt — the
  // shape that leaves a tail page with assistant rows and no visible user row
  // once the page window starts past the turn opener. Every assistant row must
  // come out carrying `agy-<session>-<turn>-<segment>`, the same turn half the
  // live driver mints, so `turnEchoMembership` can scope a live echo by turn
  // without a user row in sight.
  const sessionId = '7b5a9c1d-2e3f-4a5b-8c9d-0e1f2a3b4c5d';
  const sharedBody = 'the reply both turns happen to give';
  const stamp = (seconds: number) => new Date(Date.UTC(2026, 11, 9, 2, 15, seconds)).toISOString();
  const receipt = (task: number, seconds: number) => ({
    step_index: 0,
    source: 'MODEL',
    type: 'SYSTEM_MESSAGE',
    status: 'DONE',
    created_at: stamp(seconds),
    content:
      'The following is a <SYSTEM_MESSAGE> not actually sent by the user. '
      + 'It is provided by the system as important information to pay attention to.\n\n'
      + '<SYSTEM_MESSAGE>\n'
      + `[Message] timestamp=${stamp(seconds)} sender=${sessionId}/task-${task} `
      + `priority=MESSAGE_PRIORITY_HIGH content=Task ${task} finished.\n`
      + '</SYSTEM_MESSAGE>',
  });

  const rows: Json[] = [
    {
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: stamp(0),
      content: '<USER_REQUEST>\nturn one\n</USER_REQUEST>',
    },
    {
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: stamp(1),
      model: 'gemini-4-hydrogen-high',
      input_tokens: 120,
      cache_read_tokens: 0,
      output_tokens: 12,
      content: sharedBody,
    },
    { ...receipt(1, 2), step_index: 2 },
    {
      step_index: 3,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: stamp(3),
      model: 'gemini-4-hydrogen-high',
      input_tokens: 140,
      cache_read_tokens: 0,
      output_tokens: 12,
      content: sharedBody,
    },
    { ...receipt(2, 4), step_index: 4 },
    {
      step_index: 5,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: stamp(5),
      model: 'gemini-4-hydrogen-high',
      input_tokens: 160,
      cache_read_tokens: 0,
      output_tokens: 12,
      thinking: 'deciding how to close the third turn',
      content: sharedBody,
    },
    {
      step_index: 6,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: stamp(6),
      model: 'gemini-4-hydrogen-high',
      input_tokens: 180,
      cache_read_tokens: 0,
      output_tokens: 20,
      tool_calls: [{ name: 'run_command', args: { CommandLine: 'true' } }],
    },
    {
      step_index: 7,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      created_at: stamp(7),
      content: 'Command exited with code 0.',
    },
    {
      step_index: 8,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: stamp(8),
      model: 'gemini-4-hydrogen-high',
      input_tokens: 200,
      cache_read_tokens: 0,
      output_tokens: 12,
      content: 'the closing sentence',
    },
  ];

  const sandboxDirectory = await mkdtemp(path.join(os.tmpdir(), 'agy-history-identity-'));
  const transcriptPath = path.join(sandboxDirectory, 'transcript_full.jsonl');
  await writeFile(transcriptPath, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');

  try {
    const history = await readAgySessionTranscript(sessionId, transcriptPath);
    const assistantRows = history.messages.filter(
      (message) => message.role === 'assistant' && (message.kind === 'text' || message.kind === 'thinking'),
    );
    const assistantKeys = assistantRows.map((message) => `${message.id}=${message.blockKey ?? '(none)'}`);

    // The pre-fix reading of this array was six `(none)` values; the assertion
    // names the ids so a regression reports which row lost its identity.
    assert.deepEqual(
      assistantRows.map((message) => message.blockKey),
      [
        `agy-${sessionId}-1-1`,
        `agy-${sessionId}-2-1`,
        `agy-${sessionId}-3-1#thought`,
        `agy-${sessionId}-3-1`,
        `agy-${sessionId}-3-3`,
      ],
      `every persisted assistant row must carry its turn identity, got: ${assistantKeys.join(', ')}`,
    );

    // Three turns, each opened by a row the reader draws as a user row: the
    // typed prompt, then the two delivered receipts.
    const userRows = history.messages.filter(
      (message) => message.role === 'user' && message.kind === 'text',
    );
    assert.equal(userRows.length, 3, 'a prompt and the two receipts are the three turn openers');
    assert.ok(
      userRows.every((message) => !message.blockKey),
      'a turn opener is not an assistant block and carries no block key',
    );

    // Identity is the turn half, not the whole key: the third turn's thought,
    // first reply and closing reply share `agy-<session>-3` even though each
    // names a different segment.
    const turnHalf = (blockKey: string | undefined) =>
      (blockKey ?? '').replace(/#thought$/, '').replace(/-\d+$/, '');
    const thirdTurn = assistantRows.filter((message) => message.content === sharedBody && message.kind === 'text' && turnHalf(message.blockKey) === `agy-${sessionId}-3`);
    assert.equal(thirdTurn.length, 1, 'the third turn has one text row at its first segment');
    assert.deepEqual(
      assistantRows
        .filter((message) => message.id === 'agy-thinking-5' || message.id === 'agy-assistant-5' || message.id === 'agy-assistant-8')
        .map((message) => turnHalf(message.blockKey)),
      [`agy-${sessionId}-3`, `agy-${sessionId}-3`, `agy-${sessionId}-3`],
      'same-turn rows share one turn identity',
    );
    assert.equal(
      turnHalf(assistantRows.find((message) => message.id === 'agy-assistant-1')?.blockKey),
      `agy-${sessionId}-1`,
      'the first turn keeps its own identity',
    );
    assert.equal(
      turnHalf(assistantRows.find((message) => message.id === 'agy-assistant-3')?.blockKey),
      `agy-${sessionId}-2`,
      'the first host-opened turn keeps its own identity',
    );

    // The three turns say exactly the same words; identity is the only thing
    // that tells their rows apart, which is what the merge relies on.
    assert.deepEqual(
      history.messages
        .filter((message) => message.kind === 'text' && message.role === 'assistant')
        .map((message) => message.content),
      [sharedBody, sharedBody, sharedBody, 'the closing sentence'],
      'measured shape: turns 1-3 repeat the same reply word for word',
    );
  } finally {
    await rm(sandboxDirectory, { recursive: true, force: true });
  }
});
