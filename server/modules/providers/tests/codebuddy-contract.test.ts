/**
 * codebuddy provider M0 — measured contract, fixtures and fake ACP harness.
 *
 * Everything asserted here was measured against codebuddy 2.190.0 on
 * 2026-12-10 (see docs/proposals/codebuddy-provider-integration.md). The test is
 * deliberately offline: it reads committed fixtures and drives a fake
 * `codebuddy` executable under a throwaway HOME/PATH, so it passes on a host
 * with no codebuddy installed and never touches the real `~/.codebuddy`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-contract.test.ts
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MEASURED_CODEBUDDY_VERSION,
  assertMeasuredCodebuddyVersion,
  createFakeCodebuddySandbox,
  runFakeCodebuddy,
  spawnFakeCodebuddy,
  spawnFakeCodebuddyAcp,
} from './helpers/fake-codebuddy-executable.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const ACP_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'codebuddy-acp-frames.jsonl');
const HEADLESS_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'codebuddy-headless-events.jsonl');

type Json = Record<string, unknown>;

interface AcpFixtureRecord {
  id: string;
  class: string;
  direction: string;
  codebuddyVersion: string;
  provenance: string;
  sourceCommand: string;
  frame: Json;
}

interface HeadlessFixtureRecord {
  id: string;
  class: string;
  codebuddyVersion: string;
  provenance: string;
  sourceCommand: string;
  event: Json;
}

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const has = (object: Json, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(object, key);

const recordAt = (value: unknown, at: string): Json => {
  assert.ok(isRecord(value), `${at} must be a JSON object`);
  return value;
};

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

const acpRecordById = (id: string): AcpFixtureRecord => {
  const record = acpRecords.find((candidate) => candidate.id === id);
  assert.ok(record, `fixture has no record with id ${id}`);
  return record;
};

const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const deleteAtPath = (value: unknown, keys: readonly string[]): void => {
  let cursor: unknown = value;
  for (const key of keys.slice(0, -1)) {
    assert.ok(isRecord(cursor), `cannot walk ${keys.join('.')}`);
    cursor = cursor[key];
  }
  const last = keys[keys.length - 1]!;
  assert.ok(isRecord(cursor), `cannot delete ${keys.join('.')}`);
  delete cursor[last];
};

const UPDATE_KINDS = [
  'agent_message_chunk',
  'agent_thought_chunk',
  'available_commands_update',
  'config_option_update',
  'current_mode_update',
  'session_info_update',
  'tool_call',
  'tool_call_update',
  'usage_update',
  'user_message_chunk',
] as const;

type UpdateKind = (typeof UPDATE_KINDS)[number];

const updateOf = (record: AcpFixtureRecord): Json => {
  const params = recordAt(field(record.frame, 'params', 'session/update'), 'session/update.params');
  return recordAt(field(params, 'update', 'session/update.params'), 'session/update.params.update');
};

const requiredPathsForAcp = (record: AcpFixtureRecord): string[][] => {
  const frame = record.frame;
  switch (record.class) {
    case 'acp-initialize':
      if (record.direction === 'client->agent') {
        return [['frame', 'method'], ['frame', 'id'], ['frame', 'params', 'protocolVersion'], ['frame', 'params', 'clientCapabilities']];
      }
      return [
        ['frame', 'result', 'protocolVersion'],
        ['frame', 'result', 'agentCapabilities', 'loadSession'],
        ['frame', 'result', 'authMethods'],
      ];
    case 'acp-session-new':
      if (record.direction === 'client->agent') {
        return [['frame', 'method'], ['frame', 'params', 'cwd'], ['frame', 'params', 'mcpServers']];
      }
      return [
        ['frame', 'result', 'sessionId'],
        ['frame', 'result', 'models', 'availableModels'],
        ['frame', 'result', 'models', 'currentModelId'],
        ['frame', 'result', 'modes', 'availableModes'],
        ['frame', 'result', 'modes', 'currentModeId'],
        ['frame', 'result', 'configOptions'],
        ['frame', 'result', 'multitaskOn'],
      ];
    case 'acp-session-new-unauthenticated':
      return [['frame', 'error', 'code'], ['frame', 'error', 'message'], ['frame', 'error', 'data', 'category']];
    case 'acp-session-prompt':
      if (record.direction === 'client->agent') {
        return [['frame', 'method'], ['frame', 'params', 'sessionId'], ['frame', 'params', 'prompt']];
      }
      return [
        ['frame', 'result', 'stopReason'],
        ['frame', 'result', 'userMessageId'],
        ['frame', 'result', '_meta', 'codebuddy.ai/requestId'],
        ['frame', 'result', '_meta', 'codebuddy.ai/conversationRequestId'],
        ['frame', 'result', '_meta', 'codebuddy.ai/outcome'],
      ];
    case 'acp-session-cancel':
      if (record.direction === 'client->agent') {
        return [['frame', 'method'], ['frame', 'params', 'sessionId']];
      }
      return [['frame', 'error', 'code'], ['frame', 'error', 'data', 'method']];
    case 'acp-session-set-mode':
      if (record.direction === 'client->agent') {
        return [['frame', 'method'], ['frame', 'params', 'sessionId'], ['frame', 'params', 'modeId']];
      }
      if (has(frame, 'error')) {
        return [['frame', 'error', 'code'], ['frame', 'error', 'message']];
      }
      return [['frame', 'result']];
    case 'acp-session-set-model':
      return [['frame', 'result', 'modelId']];
    case 'acp-session-fork':
      return [['frame', 'error', 'code'], ['frame', 'error', 'data', 'method']];
    case 'acp-session-resume':
      return [['frame', 'error', 'code'], ['frame', 'error', 'data', 'cwd', '_errors']];
    case 'acp-session-request-permission':
      return [
        ['frame', 'method'],
        ['frame', 'params', 'sessionId'],
        ['frame', 'params', 'options'],
        ['frame', 'params', 'toolCall', 'toolCallId'],
        ['frame', 'params', 'toolCall', 'rawInput'],
      ];
    case 'acp-session-request-permission-reply':
      return [['frame', 'result', 'outcome', 'outcome'], ['frame', 'result', 'outcome', 'optionId']];
    case 'acp-terminal-create':
      return [['frame', 'method'], ['frame', 'params', 'command'], ['frame', 'params', 'sessionId']];
    case 'acp-terminal':
      return [['frame', 'method'], ['frame', 'params', 'sessionId'], ['frame', 'params', 'terminalId']];
    case 'acp-session-update': {
      const update = updateOf(record);
      const kind = field(update, 'sessionUpdate', 'update') as UpdateKind;
      assert.ok(UPDATE_KINDS.includes(kind), `unmeasured sessionUpdate ${String(kind)}`);
      const common: string[][] = [['frame', 'method'], ['frame', 'params', 'sessionId'], ['frame', 'params', 'update', 'sessionUpdate']];
      switch (kind) {
        case 'agent_message_chunk':
        case 'agent_thought_chunk':
          return [...common, ['frame', 'params', 'update', 'content', 'type'], ['frame', 'params', 'update', 'content', 'text']];
        case 'tool_call':
          return [
            ...common,
            ['frame', 'params', 'update', 'toolCallId'],
            ['frame', 'params', 'update', 'title'],
            ['frame', 'params', 'update', 'kind'],
            ['frame', 'params', 'update', 'status'],
          ];
        case 'tool_call_update':
          return [
            ...common,
            ['frame', 'params', 'update', 'toolCallId'],
            has(update, 'rawOutput')
              ? ['frame', 'params', 'update', 'rawOutput', 'text']
              : ['frame', 'params', 'update', 'rawInput', 'command'],
          ];
        case 'usage_update':
          return [
            ...common,
            ['frame', 'params', 'update', 'used'],
            ['frame', 'params', 'update', 'size'],
            ['frame', 'params', 'update', '_meta', 'codebuddy.ai/usageByCategory'],
          ];
        case 'config_option_update':
          return [...common, ['frame', 'params', 'update', 'configOptions']];
        case 'available_commands_update':
          return [...common, ['frame', 'params', 'update', 'availableCommands']];
        case 'current_mode_update':
          return [...common, ['frame', 'params', 'update', 'currentModeId']];
        case 'user_message_chunk':
          return [
            ...common,
            ['frame', 'params', 'update', 'content', 'text'],
            ['frame', 'params', 'update', '_meta', 'codebuddy.ai', 'mode'],
          ];
        case 'session_info_update': {
          const updateMeta = isRecord(update._meta) ? update._meta : null;
          if (updateMeta && has(updateMeta, 'codebuddy.ai/historyReplay')) {
            return [...common, ['frame', 'params', 'update', '_meta', 'codebuddy.ai/historyReplay']];
          }
          if (has(update, 'title')) {
            return [...common, ['frame', 'params', 'update', 'title'], ['frame', 'params', '_meta', 'codebuddy.ai', 'mode']];
          }
          return [...common, ['frame', 'params', 'update', '_meta', 'codebuddy.ai/agentPhase']];
        }
      }
      throw new Error(`no required paths for update kind ${kind}`);
    }
    default:
      throw new Error(`unknown ACP fixture class: ${record.class}`);
  }
};

const validateAcpFrame = (record: AcpFixtureRecord): void => {
  str(record as unknown as Json, 'id', 'record');
  str(record as unknown as Json, 'class', 'record');
  assert.match(record.direction, /^(client->agent|agent->client)$/);
  assert.equal(record.codebuddyVersion, MEASURED_CODEBUDDY_VERSION);
  assert.match(record.provenance, /^measured/);
  assert.ok(record.sourceCommand.trim().length > 0);
  assert.equal(record.frame.jsonrpc, '2.0');

  const frame = record.frame;
  const paths = requiredPathsForAcp(record);
  for (const keys of paths) {
    let cursor: unknown = record;
    for (const key of keys) {
      cursor = recordAt(cursor, keys.join('.'))[key];
    }
    assert.notEqual(cursor, undefined, `required field ${keys.join('.')} is missing`);
  }

  if (record.class === 'acp-session-prompt' && record.direction === 'agent->client') {
    assert.ok(['end_turn', 'cancelled'].includes(String(frame.result && (frame.result as Json).stopReason)));
    const meta = recordAt((frame.result as Json)._meta, 'prompt._meta');
    assert.ok(['SUCCESS', 'PERMISSION_DENIED', 'CANCELLED'].includes(String(meta['codebuddy.ai/outcome'])));
    assert.match(String(meta['codebuddy.ai/finishReason']), /^(stop|tool_calls)$/);
  }
  if (record.class === 'acp-initialize' && record.direction === 'agent->client') {
    const caps = recordAt((frame.result as Json).agentCapabilities, 'initialize.agentCapabilities');
    bool(caps, 'loadSession', 'initialize.agentCapabilities');
    assert.equal(caps.loadSession, true, 'the measured handshake claims loadSession:true');
    const methods = arr((frame.result as Json), 'authMethods', 'initialize.result');
    assert.ok(methods.length >= 4);
  }
  if (record.class === 'acp-session-new' && record.direction === 'agent->client') {
    const result = recordAt(frame.result, 'session/new.result');
    const models = recordAt(result.models, 'session/new.models');
    assert.ok(arr(models, 'availableModels', 'models').length >= 10, 'the measured catalog has 17 models');
    const modes = recordAt(result.modes, 'session/new.modes');
    assert.equal(arr(modes, 'availableModes', 'modes').length, 7, 'the measured mode whitelist has seven entries');
    assert.equal(arr(result, 'configOptions', 'session/new.result').length, 5);
    bool(result, 'multitaskOn', 'session/new.result');
  }
  if (record.class === 'acp-session-request-permission') {
    const params = recordAt(frame.params, 'permission.params');
    const options = arr(params, 'options', 'permission.params') as Json[];
    assert.deepEqual(options.map((option) => option.optionId).sort(), ['allow', 'allow_always', 'reject']);
    assert.deepEqual(options.map((option) => option.kind).sort(), ['allow_always', 'allow_once', 'reject_once']);
  }
  if (record.class === 'acp-session-cancel' && record.direction === 'client->agent') {
    assert.equal(frame.id, undefined, 'session/cancel must be a notification (no id)');
    assert.equal(frame.method, 'session/cancel');
  }
  if (record.class === 'acp-session-cancel' && record.direction === 'agent->client') {
    assert.equal((frame.error as Json).code, -32601, 'a cancel sent with an id is method-not-found');
  }
};

const requiredPathsForHeadless = (record: HeadlessFixtureRecord): string[][] => {
  switch (record.class) {
    case 'headless-message':
      return [['event', 'type'], ['event', 'role'], ['event', 'content'], ['event', 'sessionId']];
    case 'headless-reasoning':
      return [['event', 'type'], ['event', 'rawContent'], ['event', 'content'], ['event', 'providerData', 'model']];
    case 'headless-file-history':
      return [['event', 'type'], ['event', 'snapshot', 'trackedFileBackups'], ['event', 'messageId']];
    case 'headless-result':
      return [
        ['event', 'type'],
        ['event', 'subtype'],
        ['event', 'is_error'],
        ['event', 'session_id'],
        ['event', 'num_turns'],
        ['event', 'permission_denials'],
      ];
    case 'headless-function-call':
      return [
        ['event', 'type'],
        ['event', 'name'],
        ['event', 'callId'],
        ['event', 'arguments'],
      ];
    case 'headless-function-call-result':
      return [
        ['event', 'type'],
        ['event', 'name'],
        ['event', 'callId'],
        ['event', 'status'],
        ['event', 'output', 'type'],
        ['event', 'providerData', 'toolResult'],
      ];
    case 'headless-stream':
      return [['event', 'typeSequence']];
    default:
      throw new Error(`unknown headless fixture class: ${record.class}`);
  }
};

const validateHeadlessEvent = (record: HeadlessFixtureRecord): void => {
  str(record as unknown as Json, 'id', 'record');
  str(record as unknown as Json, 'class', 'record');
  assert.equal(record.codebuddyVersion, MEASURED_CODEBUDDY_VERSION);
  assert.match(record.provenance, /^measured/);
  assert.ok(record.sourceCommand.trim().length > 0);
  for (const keys of requiredPathsForHeadless(record)) {
    let cursor: unknown = record;
    for (const key of keys) {
      cursor = recordAt(cursor, keys.join('.'))[key];
    }
    assert.notEqual(cursor, undefined, `required field ${keys.join('.')} is missing`);
  }

  const event = record.event;
  if (record.class === 'headless-result') {
    assert.equal(event.type, 'result');
    assert.equal(event.subtype, 'success', 'the measured whole-turn result row is always subtype success');
    bool(event, 'is_error', 'headless-result');
    assert.equal(event.is_error, false);
    const usage = recordAt(event.usage, 'headless-result.usage');
    num(usage, 'input_tokens', 'headless-result.usage');
    num(usage, 'output_tokens', 'headless-result.usage');
    assert.ok(Array.isArray(event.permission_denials));
  }
  if (record.class === 'headless-function-call') {
    assert.equal(typeof event.arguments, 'string', 'arguments is a JSON string, not an object');
    JSON.parse(event.arguments as string);
  }
  if (record.class === 'headless-function-call-result') {
    const toolResult = recordAt(event.providerData && (event.providerData as Json).toolResult, 'toolResult');
    if (event.status === 'completed') {
      assert.ok(has(toolResult, 'rawResponse'), 'a completed tool result carries rawResponse');
    } else {
      assert.ok(has(toolResult, 'error'), 'a denied tool result carries error and no rawResponse');
      assert.equal(has(toolResult, 'rawResponse'), false);
    }
  }
  if (record.class === 'headless-stream') {
    assert.deepEqual(record.event.typeSequence, [
      ['system', 'init', null],
      ['system', 'status', null],
      ['system', 'usage_update', null],
      ['assistant', '', 'assistant'],
      ['system', 'usage_update', null],
      ['result', 'success', null],
      ['file-history-snapshot', '', null],
    ]);
  }
};

// ── Fixtures ────────────────────────────────────────────────────────────────

test('the fixtures cover the ten measured sessionUpdate kinds and every ACP method family', () => {
  const kinds = new Set(
    acpRecords
      .filter((record) => record.class === 'acp-session-update')
      .map((record) => String(field(updateOf(record), 'sessionUpdate', 'update'))),
  );
  assert.deepEqual([...kinds].sort(), [...UPDATE_KINDS].sort());

  const classes = new Set(acpRecords.map((record) => record.class));
  for (const required of [
    'acp-initialize',
    'acp-session-new',
    'acp-session-new-unauthenticated',
    'acp-session-prompt',
    'acp-session-cancel',
    'acp-session-set-mode',
    'acp-session-set-model',
    'acp-session-fork',
    'acp-session-resume',
    'acp-session-request-permission',
    'acp-session-request-permission-reply',
    'acp-terminal-create',
    'acp-terminal',
  ]) {
    assert.ok(classes.has(required), `fixture is missing class ${required}`);
  }

  const headlessClasses = new Set(headlessRecords.map((record) => record.class));
  for (const required of [
    'headless-message',
    'headless-reasoning',
    'headless-file-history',
    'headless-result',
    'headless-function-call',
    'headless-function-call-result',
    'headless-stream',
  ]) {
    assert.ok(headlessClasses.has(required), `headless fixture is missing class ${required}`);
  }

  assert.ok(acpRecords.length >= 39, 'the fixture must retain the measured variants');
  assert.ok(headlessRecords.length >= 10);
});

test('every ACP fixture frame has the measured field shape', () => {
  for (const record of acpRecords) validateAcpFrame(record);
});

test('every headless fixture event has the measured field shape', () => {
  for (const record of headlessRecords) validateHeadlessEvent(record);
});

test('deleting any required fixture field turns the contract red', () => {
  // One-off in-memory mutation: nothing is written back to disk. Every frame
  // class and every required field it names is exercised, so no fixture record
  // can silently lose a field without a red.
  for (const record of acpRecords) {
    for (const keys of requiredPathsForAcp(record)) {
      const mutated = cloneJson(record);
      deleteAtPath(mutated, keys);
      assert.throws(
        () => validateAcpFrame(mutated),
        Error,
        `${record.id}: removing ${keys.join('.')} must be rejected`,
      );
    }
  }
  for (const record of headlessRecords) {
    for (const keys of requiredPathsForHeadless(record)) {
      const mutated = cloneJson(record);
      deleteAtPath(mutated, keys);
      assert.throws(
        () => validateHeadlessEvent(mutated),
        Error,
        `${record.id}: removing ${keys.join('.')} must be rejected`,
      );
    }
  }

  const wrongVersion = cloneJson(acpRecords[0]!);
  wrongVersion.codebuddyVersion = '2.189.9';
  assert.throws(() => validateAcpFrame(wrongVersion), /2\.189\.9|codebuddyVersion|expected/);

  const unknownUpdate = cloneJson(acpRecordById('acp-session-update-agent-message'));
  (unknownUpdate.frame.params as Json).update = { sessionUpdate: 'unmeasured_update' };
  assert.throws(() => validateAcpFrame(unknownUpdate), /unmeasured/);
});

test('fixtures contain no credentials, trace headers, hostname or account nickname', () => {
  const text = readFileSync(ACP_FIXTURE, 'utf8') + readFileSync(HEADLESS_FIXTURE, 'utf8');
  assert.equal((text.match(/accessToken|traceparent|baggage/g) ?? []).length, 0);
  assert.equal(text.includes(os.hostname()), false, 'the real hostname must not appear');
  assert.equal(/"nickname"/.test(text), false, 'no account nickname may appear, not even a fake one');
  assert.equal(/Tencent-Cloud/.test(text), false, 'raw credential paths are not fixture data');
});

test('the measured tool_call arrives twice for one id: kind "other" then the real kind', () => {
  const preview = acpRecordById('acp-session-update-tool-call-preview');
  const typed = acpRecordById('acp-session-update-tool-call-typed');
  const previewUpdate = updateOf(preview);
  const typedUpdate = updateOf(typed);
  assert.equal(previewUpdate.kind, 'other');
  assert.deepEqual(previewUpdate.input, {});
  assert.ok(['read', 'edit', 'execute'].includes(String(typedUpdate.kind)));
  assert.equal(typedUpdate.kind, 'execute');
  assert.equal(
    previewUpdate.toolCallId,
    typedUpdate.toolCallId,
    'the second frame is an upsert of the SAME toolCallId, not a new call',
  );
  assert.notEqual(String(previewUpdate.title), String(typedUpdate.title));

  const completed = updateOf(acpRecordById('acp-session-update-tool-call-update-completed'));
  assert.equal(completed.status, 'completed');
  assert.equal(recordAt(completed.rawOutput, 'rawOutput').type, 'text');
  assert.match(String((completed.rawOutput as Json).text), /Exit(ed)? with code 0|Exit Code: 0/);
});

test('the permission request offers the three measured options, not agy two-value ids', () => {
  const record = acpRecordById('acp-session-request-permission');
  validateAcpFrame(record);
  const options = (record.frame.params as Json).options as Json[];
  assert.deepEqual(options.map((option) => option.optionId), ['allow_always', 'allow', 'reject']);
  const reply = acpRecordById('acp-session-request-permission-reply');
  assert.deepEqual(reply.frame.result, { outcome: { outcome: 'selected', optionId: 'reject' } });
});

test('cancel is measured only in notification form; the request form is refused', () => {
  const notification = acpRecordById('acp-session-cancel-notification');
  assert.equal(notification.frame.id, undefined);
  assert.equal(notification.frame.method, 'session/cancel');
  const refused = acpRecordById('acp-session-cancel-with-id-error');
  assert.equal((refused.frame.error as Json).code, -32601);
  assert.match(String((refused.frame.error as Json).message), /session\/cancel/);
});

test('set_mode validates while set_model echoes: two different entry shapes', () => {
  const wrongField = acpRecordById('acp-session-set-mode-missing-modeid-error');
  assert.equal((wrongField.frame.error as Json).code, -32602);
  assert.ok(has(((wrongField.frame.error as Json).data as Json).modeId as Json, '_errors'));

  const invalid = acpRecordById('acp-session-set-mode-invalid-error');
  assert.equal((invalid.frame.error as Json).code, -32603);
  assert.match(String(((invalid.frame.error as Json).data as Json).details), /Invalid mode/);

  const accepted = acpRecordById('acp-session-set-mode-result');
  assert.deepEqual(accepted.frame.result, {});

  const currentMode = updateOf(acpRecordById('acp-session-update-current-mode'));
  assert.equal(currentMode.currentModeId, 'plan');
  assert.equal(has(currentMode, 'sessionUpdate'), true);

  const echoed = acpRecordById('acp-session-set-model-unknown-echo');
  assert.equal((echoed.frame.result as Json).modelId, 'no-such-model-xyz');
});

test('the historyReplay bracket frames carry the replay semantics', () => {
  for (const id of [
    'acp-session-update-history-replay-start',
    'acp-session-update-history-title',
    'acp-session-update-user-message-chunk',
    'acp-session-update-history-replay-end',
  ]) {
    acpRecordById(id);
  }
  const start = updateOf(acpRecordById('acp-session-update-history-replay-start'))._meta as Json;
  assert.equal(start['codebuddy.ai/historyReplay'], 'start');
  assert.equal(typeof start['codebuddy.ai/historyReplayTotalItems'], 'number');
  const end = updateOf(acpRecordById('acp-session-update-history-replay-end'))._meta as Json;
  assert.equal(end['codebuddy.ai/historyReplay'], 'end');
  const title = acpRecordById('acp-session-update-history-title');
  assert.equal(typeof updateOf(title).title, 'string');
  const titleMeta = (title.frame.params as Json)._meta as Json;
  assert.equal((titleMeta['codebuddy.ai'] as Json).mode, 'history');
  const user = updateOf(acpRecordById('acp-session-update-user-message-chunk'));
  assert.equal(((user._meta as Json)['codebuddy.ai'] as Json).mode, 'history');
});

test('the measured reject family is three different cancelled outcomes', () => {
  const denied = acpRecordById('acp-session-prompt-result-permission-denied');
  const next = acpRecordById('acp-session-prompt-result-next-turn-cancelled');
  const normal = acpRecordById('acp-session-prompt-result-end-turn');
  const outcome = (record: AcpFixtureRecord): unknown =>
    ((record.frame.result as Json)._meta as Json)['codebuddy.ai/outcome'];
  assert.equal(outcome(denied), 'PERMISSION_DENIED');
  assert.equal((denied.frame.result as Json).stopReason, 'cancelled');
  assert.match(String(((denied.frame.result as Json)._meta as Json)['codebuddy.ai/errorMessage']), /Permission denied/);
  assert.equal(outcome(next), 'CANCELLED');
  assert.equal((next.frame.result as Json).stopReason, 'cancelled');
  assert.equal(outcome(normal), 'SUCCESS');
  assert.equal((normal.frame.result as Json).stopReason, 'end_turn');
});

test('the logged-out session/new error is measured, not invented', () => {
  const record = acpRecordById('acp-session-new-unauthenticated-error');
  const error = record.frame.error as Json;
  assert.equal(error.code, -32000);
  assert.equal(error.message, 'Authentication required');
  assert.deepEqual(error.data, { category: 'auth' });
});

// ── Fake executable ─────────────────────────────────────────────────────────

test('fake codebuddy spawns under a temp HOME/PATH where `command -v codebuddy` is empty', async () => {
  const sandbox = await createFakeCodebuddySandbox();
  try {
    const version = runFakeCodebuddy(sandbox, ['--version']);
    assert.equal(version.status, 0);
    assert.equal(version.stdout.trim(), MEASURED_CODEBUDDY_VERSION);
    assert.equal(version.stderr, '');

    const pathEntries = String(sandbox.env.PATH).split(path.delimiter);
    const realCodebuddyDirs = String(process.env.PATH ?? '')
      .split(path.delimiter)
      .filter((entry) => entry && existsSync(path.join(entry, 'codebuddy')));
    for (const realDir of realCodebuddyDirs) {
      assert.equal(pathEntries.includes(realDir), false, `sandbox PATH must not inherit ${realDir}`);
    }

    const lookup = spawnSync('/bin/sh', ['-c', 'command -v codebuddy'], {
      env: sandbox.env,
      encoding: 'utf8',
    });
    assert.notEqual(lookup.status, 0);
    assert.equal((lookup.stdout ?? '').trim(), '');

    assert.equal(existsSync(path.join(sandbox.homeDir, '.codebuddy')), false);

    // ...and the absolute-path spawn works even with that empty lookup.
    const help = runFakeCodebuddy(sandbox, ['--not-a-real-command']);
    assert.equal(help.status, 2, 'the fake is reachable by absolute path');
  } finally {
    await sandbox.dispose();
  }
});

test('the version guard is readable and rejects 2.189.9 and an empty version', async () => {
  const current = await createFakeCodebuddySandbox();
  const older = await createFakeCodebuddySandbox({ version: '2.189.9' });
  const empty = await createFakeCodebuddySandbox({ version: '' });
  try {
    assertMeasuredCodebuddyVersion(runFakeCodebuddy(current, ['--version']).stdout);
    assert.equal(runFakeCodebuddy(current, ['--version']).stdout.trim(), MEASURED_CODEBUDDY_VERSION);

    assert.throws(
      () => assertMeasuredCodebuddyVersion(runFakeCodebuddy(older, ['--version']).stdout),
      /unexpected codebuddy version "2\.189\.9": the contract was measured against 2\.190\.0/,
    );
    assert.throws(
      () => assertMeasuredCodebuddyVersion(runFakeCodebuddy(empty, ['--version']).stdout),
      /unexpected codebuddy version <empty>/,
    );
  } finally {
    await Promise.all([current.dispose(), older.dispose(), empty.dispose()]);
  }
});

test('the logged-out handshake claims loadSession:true but session/new is -32000 auth', async () => {
  const sandbox = await createFakeCodebuddySandbox();
  const transport = spawnFakeCodebuddyAcp(sandbox);
  try {
    const initialized = await transport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const capabilities = ((initialized.result as Json).agentCapabilities as Json);
    assert.equal(capabilities.loadSession, true);

    // The wrong belief this case exists to kill: "the handshake succeeded,
    // therefore the provider is usable". If this case is deleted, a caller
    // that only checks `loadSession` passes silently.
    const handshakeLooksUsable = capabilities.loadSession === true;
    assert.equal(handshakeLooksUsable, true, 'the handshake is deliberately misleading');

    const created = await transport.request('session/new', { cwd: sandbox.dir, mcpServers: [] });
    const error = created.error as Json;
    assert.equal(error.code, -32000);
    assert.equal(error.message, 'Authentication required');
    assert.deepEqual(error.data, { category: 'auth' });
    assert.equal(handshakeLooksUsable && created.result === undefined, true, 'usable evidence must not be read from the handshake');
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
});

test('the fake reproduces the ten sessionUpdate kinds in the real envelope', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const transport = spawnFakeCodebuddyAcp(sandbox);
  try {
    await transport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await transport.request('session/new', { cwd: sandbox.dir, mcpServers: [] });
    const sessionId = String((created.result as Json).sessionId);

    const first = await transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'FAKE_CODEBUDDY_REPLAY Reply with only the word PLAIN' }],
    });
    assert.equal((first.result as Json).stopReason, 'end_turn');
    assert.equal(((first.result as Json)._meta as Json)['codebuddy.ai/outcome'], 'SUCCESS');
    assert.equal(transport.updates.some((update) => update.sessionUpdate === 'user_message_chunk'), true);
    assert.equal(transport.updates.some((update) => update.sessionUpdate === 'agent_thought_chunk'), true);
    assert.equal(
      transport.updates
        .filter((update) => update.sessionUpdate === 'agent_message_chunk')
        .map((update) => (update.content as Json).text)
        .join(''),
      'PLAIN',
    );

    const second = await transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'Reply with only the word NEXT' }],
    });
    assert.equal((second.result as Json).stopReason, 'end_turn');
    assert.equal(
      transport.updates
        .filter((update) => update.sessionUpdate === 'agent_message_chunk')
        .map((update) => (update.content as Json).text)
        .join(''),
      'PLAINNEXT',
    );

    await transport.request('session/set_mode', { sessionId, modeId: 'plan' });
    await transport.waitForUpdate((update) => update.sessionUpdate === 'current_mode_update');
    const kinds = new Set(transport.updates.map((update) => String(update.sessionUpdate)));
    for (const required of UPDATE_KINDS) {
      if (required === 'tool_call' || required === 'tool_call_update') continue;
      assert.ok(kinds.has(required), `the fake never sent ${required}`);
    }
    for (const frame of transport.frames.filter((candidate) => candidate.method === 'session/update')) {
      const params = frame.params as Json;
      assert.equal(typeof params.sessionId, 'string', 'every update carries a sessionId');
      assert.ok(isRecord(params.update), 'every update nests the object under params.update, never at top level');
    }
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
});

test('the fake makes a tool_call double frame and executes it itself with clientCapabilities:{}', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const transport = spawnFakeCodebuddyAcp(sandbox, { permissionDecision: 'allow' });
  try {
    await transport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await transport.request('session/new', { cwd: sandbox.dir, mcpServers: [] });
    const sessionId = String((created.result as Json).sessionId);
    const result = await transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'Run exactly this bash command: echo SELF-EXEC' }],
    });
    assert.equal((result.result as Json).stopReason, 'end_turn');

    const toolCalls = transport.updates.filter((update) => update.sessionUpdate === 'tool_call');
    assert.equal(toolCalls.length, 2, 'the preview and the typed frame share one id');
    assert.equal(toolCalls[0]!.kind, 'other');
    assert.equal(toolCalls[1]!.kind, 'execute');
    assert.equal(toolCalls[0]!.toolCallId, toolCalls[1]!.toolCallId);

    const completed = transport.updates.filter(
      (update) => update.sessionUpdate === 'tool_call_update' && update.status === 'completed',
    );
    assert.equal(completed.length, 1);
    assert.match(String((completed[0]!.rawOutput as Json).text), /SELF-EXEC/);
    assert.match(String((completed[0]!.rawOutput as Json).text), /Exit Code: 0/);

    const terminalFrames = transport.frames.filter(
      (frame) => typeof frame.method === 'string' && frame.method.startsWith('terminal/'),
    );
    assert.deepEqual(terminalFrames, [], 'no terminal delegation when clientCapabilities is empty');
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
});

test('the declared terminal arm delegates the four measured client requests', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const transport = spawnFakeCodebuddyAcp(sandbox, { permissionDecision: 'allow' });
  try {
    await transport.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
    });
    const created = await transport.request('session/new', { cwd: sandbox.dir, mcpServers: [] });
    const sessionId = String((created.result as Json).sessionId);
    await transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'Run exactly this bash command: echo TERMINAL-OK' }],
    });
    const methods = transport.frames
      .map((frame) => frame.method)
      .filter((method): method is string => typeof method === 'string');
    for (const required of ['terminal/create', 'terminal/wait_for_exit', 'terminal/output', 'terminal/release']) {
      assert.ok(methods.includes(required), `declared terminal arm must send ${required}`);
    }
    const completed = transport.updates.filter(
      (update) => update.sessionUpdate === 'tool_call_update' && update.status === 'completed',
    );
    assert.match(String((completed[0]!.rawOutput as Json).text), /TERMINAL-OK/);
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
});

test('a rejected permission leaks into the next turn as CANCELLED with a complete body', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const transport = spawnFakeCodebuddyAcp(sandbox, { permissionDecision: 'reject' });
  try {
    await transport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await transport.request('session/new', { cwd: sandbox.dir, mcpServers: [] });
    const sessionId = String((created.result as Json).sessionId);

    const rejected = await transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'Run exactly this bash command: echo REJ2' }],
    });
    assert.equal((rejected.result as Json).stopReason, 'cancelled');
    assert.equal(((rejected.result as Json)._meta as Json)['codebuddy.ai/outcome'], 'PERMISSION_DENIED');
    assert.match(String(((rejected.result as Json)._meta as Json)['codebuddy.ai/errorMessage']), /Permission denied/);

    const permission = transport.frames.find((frame) => frame.method === 'session/request_permission');
    assert.ok(permission);
    const options = (permission!.params as Json).options as Json[];
    assert.deepEqual(options.map((option) => option.optionId), ['allow_always', 'allow', 'reject']);

    const messagesBefore = transport.updates.filter((update) => update.sessionUpdate === 'agent_message_chunk').length;
    const next = await transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'Reply with only the word AFTER' }],
    });
    assert.equal((next.result as Json).stopReason, 'cancelled');
    assert.equal(((next.result as Json)._meta as Json)['codebuddy.ai/outcome'], 'CANCELLED');
    const nextBody = transport.updates
      .filter((update) => update.sessionUpdate === 'agent_message_chunk')
      .slice(messagesBefore)
      .map((update) => (update.content as Json).text)
      .join('');
    assert.equal(nextBody, 'AFTER', 'the body is complete even though stopReason says cancelled');

    const third = await transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'Reply with only the word CLEAN' }],
    });
    assert.equal((third.result as Json).stopReason, 'end_turn', 'the reject is not sticky');
    assert.equal(((third.result as Json)._meta as Json)['codebuddy.ai/outcome'], 'SUCCESS');
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
});

test('cancel cancels only as a notification; the request form is refused and cancels nothing', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const transport = spawnFakeCodebuddyAcp(sandbox);
  try {
    await transport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await transport.request('session/new', { cwd: sandbox.dir, mcpServers: [] });
    const sessionId = String((created.result as Json).sessionId);

    const pendingPrompt = transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'FAKE_CODEBUDDY_SLOW please hold' }],
    });
    await transport.waitForUpdate((update) => update.sessionUpdate === 'session_info_update');

    const refused = await transport.request('session/cancel', { sessionId });
    assert.equal((refused.error as Json).code, -32601);
    assert.equal(
      transport.frames.some((frame) => (frame.result as Json | undefined)?.stopReason === 'cancelled'),
      false,
      'the request-form cancel must not cancel the in-flight turn',
    );

    transport.notify('session/cancel', { sessionId });
    const result = await pendingPrompt;
    assert.equal((result.result as Json).stopReason, 'cancelled');
    assert.equal(has((result.result as Json)._meta as Json, 'codebuddy.ai/outcome'), false, 'a notification cancel has no outcome key');
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
});

test('session/load replays inside historyReplay brackets while session/resume does not replay', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const transport = spawnFakeCodebuddyAcp(sandbox);
  try {
    await transport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });

    const loaded = await transport.request('session/load', { sessionId: 'fixture-load', cwd: sandbox.dir, mcpServers: [] });
    assert.deepEqual(Object.keys(loaded.result as Json).sort(), ['configOptions', 'models', 'modes', 'multitaskOn']);
    await transport.waitForUpdate(
      (update) => ((update._meta as Json | undefined)?.['codebuddy.ai/historyReplay'] ?? null) === 'end',
    );
    const loadedUpdates = transport.updates.map((update) => String(update.sessionUpdate));
    const startIndex = transport.updates.findIndex(
      (update) => ((update._meta as Json)?.['codebuddy.ai/historyReplay'] ?? null) === 'start',
    );
    const userIndex = loadedUpdates.indexOf('user_message_chunk');
    const endIndex = transport.updates.findIndex(
      (update) => ((update._meta as Json)?.['codebuddy.ai/historyReplay'] ?? null) === 'end',
    );
    assert.ok(startIndex >= 0 && userIndex > startIndex && endIndex > userIndex, 'the user chunk is inside the bracket');
    assert.ok(!loadedUpdates.slice(0, startIndex).includes('user_message_chunk'), 'nothing replays before the bracket');

    const before = transport.updates.filter((update) => update.sessionUpdate === 'user_message_chunk').length;
    const resumed = await transport.request('session/resume', { sessionId: 'fixture-resume', cwd: sandbox.dir, mcpServers: [] });
    assert.deepEqual(Object.keys(resumed.result as Json).sort(), ['configOptions', 'models', 'modes']);
    const after = transport.updates.filter((update) => update.sessionUpdate === 'user_message_chunk').length;
    assert.equal(after, before, 'session/resume replays no history');
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
});

test('set_mode validates the whitelist and set_model echoes any id back', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const transport = spawnFakeCodebuddyAcp(sandbox);
  try {
    await transport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await transport.request('session/new', { cwd: sandbox.dir, mcpServers: [] });
    const sessionId = String((created.result as Json).sessionId);

    const wrongField = await transport.request('session/set_mode', { sessionId, mode: 'plan' });
    assert.equal((wrongField.error as Json).code, -32602);
    assert.ok(has(((wrongField.error as Json).data as Json).modeId as Json, '_errors'));

    const invalid = await transport.request('session/set_mode', { sessionId, modeId: 'no-such-mode' });
    assert.equal((invalid.error as Json).code, -32603);
    assert.match(String(((invalid.error as Json).data as Json).details), /Invalid mode/);

    const accepted = await transport.request('session/set_mode', { sessionId, modeId: 'plan' });
    assert.deepEqual(accepted.result, {});
    const modeUpdate = await transport.waitForUpdate((update) => update.sessionUpdate === 'current_mode_update');
    assert.equal(modeUpdate.currentModeId, 'plan');

    const echoed = await transport.request('session/set_model', { sessionId, modelId: 'no-such-model-xyz' });
    assert.equal((echoed.result as Json).modelId, 'no-such-model-xyz');
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
});

test('headless -p: the logged-out arm exits 0 with empty stdout and one stderr line', async () => {
  const sandbox = await createFakeCodebuddySandbox();
  try {
    const run = runFakeCodebuddy(sandbox, ['-p', 'hi', '--output-format', 'json']);
    assert.equal(run.status, 0, 'the measured logged-out exit code is 0, not an error code');
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /^Authentication required\. Please use \/login command to sign in to your account\n$/);
  } finally {
    await sandbox.dispose();
  }
});

test('headless SIGTERM during a turn exits 0 silently; SIGKILL is the only visible signal', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  try {
    const term = spawnFakeCodebuddy(sandbox, ['-p', 'FAKE_CODEBUDDY_SLOW', '--output-format', 'json']);
    let stdout = '';
    let stderr = '';
    term.stdout.setEncoding('utf8');
    term.stderr.setEncoding('utf8');
    term.stdout.on('data', (chunk: string) => { stdout += chunk; });
    term.stderr.on('data', (chunk: string) => { stderr += chunk; });
    const termExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      term.on('exit', (code, signal) => resolve({ code, signal }));
    });
    // Wait until the fake has registered its SIGTERM handler and is holding
    // the turn; signalling during process start would test node, not the CLI.
    const ready = path.join(sandbox.homeDir, '.codebuddy', 'fake-headless', 'slow.ready');
    const deadline = Date.now() + 10_000;
    while (!existsSync(ready) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(existsSync(ready), true, 'the fake must reach its in-flight state before the signal');
    term.kill('SIGTERM');
    const termResult = await termExit;
    assert.equal(termResult.code, 0);
    assert.equal(termResult.signal, null);
    assert.equal(stdout, '');
    assert.equal(stderr, '');

    const killed = spawnFakeCodebuddy(sandbox, ['-p', 'FAKE_CODEBUDDY_SLOW', '--output-format', 'json']);
    const killExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      killed.on('exit', (code, signal) => resolve({ code, signal }));
    });
    killed.kill('SIGKILL');
    const killResult = await killExit;
    assert.equal(killResult.signal, 'SIGKILL');
  } finally {
    await sandbox.dispose();
  }
});

test('headless json output carries the measured result row and -r resumes it', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  try {
    const first = runFakeCodebuddy(sandbox, [
      '-p', 'Remember this word: POMELO. Reply OK only.', '--output-format', 'json',
    ]);
    assert.equal(first.status, 0);
    const rows = JSON.parse(first.stdout) as Json[];
    const result = rows.find((row) => row.type === 'result');
    assert.ok(result, 'the array must contain the result row');
    assert.equal(result!.subtype, 'success');
    assert.equal(result!.is_error, false);
    assert.equal(result!.result, 'OK');
    const sessionId = String(result!.session_id);
    assert.ok(sessionId.length > 0);

    const second = runFakeCodebuddy(sandbox, [
      '-r', sessionId, '-p', 'What word did I ask you to remember?', '--output-format', 'json',
    ]);
    const resumedRows = JSON.parse(second.stdout) as Json[];
    const resumed = resumedRows.find((row) => row.type === 'result');
    assert.equal(resumed!.result, 'POMELO');
    assert.equal(resumed!.session_id, sessionId);
  } finally {
    await sandbox.dispose();
  }
});

test('headless stream-json keeps the measured event order and remembers across two stdin turns', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  try {
    const input = [
      JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Remember this word: KIWI. Reply OK only.' }] } }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'What word did I ask you to remember?' }] } }),
    ].join('\n') + '\n';
    const run = runFakeCodebuddy(sandbox, [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    ], { input });
    assert.equal(run.status, 0);
    const lines = run.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Json);
    const sequence = lines.map((line) => [line.type, line.subtype ?? '', line.role ?? null]);
    assert.ok(sequence.some((entry) => entry[0] === 'system' && entry[1] === 'init'));
    const results = lines.filter((line) => line.type === 'result');
    assert.equal(results.length, 2, 'one result row per user turn');
    assert.equal(results[1]!.result, 'KIWI');
    assert.equal(lines[lines.length - 1]!.type, 'file-history-snapshot', 'measured order ends on the snapshot row');
  } finally {
    await sandbox.dispose();
  }
});

test('--session-id is honoured and --fork-session writes a new id, leaving the old session intact', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  try {
    const fixed = 'fixture-fixed-session';
    const first = runFakeCodebuddy(sandbox, [
      '-p', 'Remember this word: MANGO. Reply OK only.', '--session-id', fixed, '--output-format', 'json',
    ]);
    const firstRows = JSON.parse(first.stdout) as Json[];
    assert.equal((firstRows.find((row) => row.type === 'result') as Json).session_id, fixed);

    const forked = 'fixture-forked-session';
    const fork = runFakeCodebuddy(sandbox, [
      '-r', fixed, '--fork-session', '--session-id', forked,
      '-p', 'What word did I ask you to remember?', '--output-format', 'json',
    ]);
    const forkRows = JSON.parse(fork.stdout) as Json[];
    const forkedResult = forkRows.find((row) => row.type === 'result') as Json;
    assert.equal(forkedResult.session_id, forked);
    assert.equal(forkedResult.result, 'MANGO', 'the fork inherits the history');

    const old = runFakeCodebuddy(sandbox, [
      '-r', fixed, '-p', 'What word did I ask you to remember?', '--output-format', 'json',
    ]);
    const oldRows = JSON.parse(old.stdout) as Json[];
    assert.equal((oldRows.find((row) => row.type === 'result') as Json).session_id, fixed, 'the old session still exists');
  } finally {
    await sandbox.dispose();
  }
});
