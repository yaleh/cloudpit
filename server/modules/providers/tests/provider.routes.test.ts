import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type NextFunction, type Request, type Response } from 'express';

import {
  closeConnection,
  initializeDatabase,
  providerModelsDb,
  sessionProfileBindingDb,
  sessionsDb,
} from '@/modules/database/index.js';
import { providerModelsService, providerRegistry } from '@/modules/providers/index.js';
import { toAgyGatewayModelOptions } from '@/modules/providers/agy/agy-profile-model-catalog.js';
import { readAgyAvailableCommandsUnion } from '@/modules/providers/list/agy/host/resident/agy-resident-state.js';
import providerRouter from '@/modules/providers/provider.routes.js';
import type { ApprovalSessionDigest } from '@/modules/providers/shared/base/approval-digest.js';
import { installProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type { IProvider } from '@/shared/interfaces.js';
import type { ProviderModelsDefinition } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

async function withProviderServer(
  run: (baseUrl: string, workspacePath: string) => Promise<void>,
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'provider-routes-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();

  const app = express().use(express.json()).use('/api/providers', providerRouter);
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message },
      });
      return;
    }
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR' } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`, path.join(tempDirectory, 'workspace'));
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('session creation route names a Cloudpit session from the initial message', async () => {
  await withProviderServer(async (baseUrl, workspacePath) => {
    const response = await fetch(`${baseUrl}/api/providers/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'codex',
        projectPath: workspacePath,
        initialMessage: 'abcd  efg\nhij klm nop',
      }),
    });
    const payload = await response.json() as {
      data: { sessionId: string; sessionName: string };
    };

    assert.equal(response.status, 201);
    assert.equal(payload.data.sessionName, 'abcd efg hij klm');
    assert.equal(
      sessionsDb.getSessionById(payload.data.sessionId)?.custom_name,
      'abcd efg hij klm',
    );
  });
});

test('conversation search streams title matches before transcript results', async () => {
  await withProviderServer(async (baseUrl, workspacePath) => {
    sessionsDb.createAppSession(
      'title-only-session',
      'codex',
      workspacePath,
      'Release planning notes',
    );
    const transcriptPath = path.join(path.dirname(workspacePath), 'codex-search.jsonl');
    await writeFile(transcriptPath, `${JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-08-12T09:00:00.000Z',
      payload: {
        type: 'user_message',
        kind: 'plain',
        message: 'Release planning also appears in this conversation.',
      },
    })}\n`);
    sessionsDb.createSession(
      'transcript-session',
      'codex',
      workspacePath,
      'Unrelated session',
      undefined,
      undefined,
      transcriptPath,
    );

    const response = await fetch(
      `${baseUrl}/api/providers/search/sessions?q=release%20planning&limit=50`,
    );
    const eventStream = await response.text();
    const titleEventIndex = eventStream.indexOf('event: title-results');
    const conversationEventIndex = eventStream.indexOf('event: result');
    const doneEventIndex = eventStream.indexOf('event: done');

    assert.equal(response.status, 200);
    assert.ok(titleEventIndex >= 0);
    assert.ok(conversationEventIndex > titleEventIndex);
    assert.ok(doneEventIndex > titleEventIndex);

    const titleDataLine = eventStream
      .slice(titleEventIndex, conversationEventIndex)
      .split('\n')
      .find((line) => line.startsWith('data: '));
    assert.ok(titleDataLine);

    const titlePayload = JSON.parse(titleDataLine.slice('data: '.length)) as {
      titleResults: Array<{
        sessionId: string;
        sessionTitle: string;
        provider: string;
      }>;
    };
    assert.equal(titlePayload.titleResults.length, 1);
    assert.equal(titlePayload.titleResults[0]?.sessionId, 'title-only-session');
    assert.equal(titlePayload.titleResults[0]?.sessionTitle, 'Release planning notes');
    assert.equal(titlePayload.titleResults[0]?.provider, 'codex');
  });
});

test('reasoning effort is persisted and returned with the active session model', async () => {
  await withProviderServer(async (baseUrl, workspacePath) => {
    sessionsDb.createAppSession('effort-session', 'codex', workspacePath);

    const updateResponse = await fetch(
      `${baseUrl}/api/providers/codex/sessions/effort-session/active-effort`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ effort: 'ultra' }),
      },
    );
    const updatePayload = await updateResponse.json() as {
      data: { effort: string; sessionId: string };
    };

    assert.equal(updateResponse.status, 200);
    assert.equal(updatePayload.data.effort, 'ultra');
    assert.equal(sessionsDb.getSessionById('effort-session')?.effort, 'ultra');

    const readResponse = await fetch(
      `${baseUrl}/api/providers/codex/sessions/effort-session/active-model`,
    );
    const readPayload = await readResponse.json() as {
      data: { effort: string | null; sessionId: string };
    };

    assert.equal(readResponse.status, 200);
    assert.equal(readPayload.data.sessionId, 'effort-session');
    assert.equal(readPayload.data.effort, 'ultra');
  });
});

test('the active-model answer carries the recorded permission mode, and null before one is sent', async () => {
  await withProviderServer(async (baseUrl, workspacePath) => {
    sessionsDb.createAppSession('mode-session', 'claude', workspacePath);

    const unrecordedResponse = await fetch(
      `${baseUrl}/api/providers/claude/sessions/mode-session/active-model`,
    );
    const unrecordedPayload = await unrecordedResponse.json() as {
      data: { permissionMode: string | null };
    };
    assert.equal(unrecordedResponse.status, 200);
    // NULL is the answer for "no message has carried a mode yet": the client
    // reads it as "use the provider default", not as a mode of its own.
    assert.equal(unrecordedPayload.data.permissionMode, null);

    // Recorded the way a send records it, then read back over HTTP.
    const stored = providerModelsService.setSessionPermissionMode('claude', 'mode-session', 'acceptEdits');
    assert.equal(stored?.permissionMode, 'acceptEdits');

    const recordedResponse = await fetch(
      `${baseUrl}/api/providers/claude/sessions/mode-session/active-model`,
    );
    const recordedPayload = await recordedResponse.json() as {
      data: { permissionMode: string | null; sessionId: string };
    };
    assert.equal(recordedResponse.status, 200);
    assert.equal(recordedPayload.data.sessionId, 'mode-session');
    assert.equal(recordedPayload.data.permissionMode, 'acceptEdits');
  });
});

test('custom model effort: null clears, an omitted field preserves, and each structural violation is a 400', async () => {
  await withProviderServer(async (baseUrl) => {
    const postModel = (body: Record<string, unknown>) => fetch(`${baseUrl}/api/providers/claude/models`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const patchModel = (recordId: number, body: Record<string, unknown>) => fetch(
      `${baseUrl}/api/providers/claude/models/${recordId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    );

    // Structural arms. The route refuses each before the service sees it, so a
    // malformed declaration can never be coerced into a plausible one. The
    // 33-entry arm also proves the length guard is the ROUTE's: those levels are
    // not in Claude's vocabulary, so the service's message would differ.
    const invalidArms: Array<{ effort: unknown; message: RegExp }> = [
      { effort: 'high', message: /effort must be an object or null/ },
      { effort: ['low'], message: /effort must be an object or null/ },
      { effort: { values: 'low' }, message: /effort\.values must be an array/ },
      { effort: { values: [''] }, message: /effort\.values must be non-empty strings/ },
      { effort: { values: ['low', 3] }, message: /effort\.values must be non-empty strings/ },
      { effort: { values: ['low', 'low'] }, message: /effort\.values must not contain duplicates/ },
      {
        effort: { values: Array.from({ length: 33 }, (_unused, index) => `level-${index}`) },
        message: /effort\.values must have at most 32 entries/,
      },
      { effort: { values: ['low'], default: 'high' }, message: /effort\.default must be one of effort\.values/ },
    ];
    const rowsBefore = providerModelsDb.listCustomProviderModels('claude').length;
    for (const [index, arm] of invalidArms.entries()) {
      const response = await postModel({
        model: `Invalid Effort ${index}`,
        id: `invalid-effort-${index}`,
        effort: arm.effort,
      });
      const payload = await response.json() as { error: { code: string; message: string } };
      assert.equal(response.status, 400, `arm ${index} must be a 400`);
      assert.equal(payload.error.code, 'INVALID_MODEL_EFFORT', `arm ${index} uses the route's own code`);
      assert.match(payload.error.message, arm.message, `arm ${index} names the violated rule`);
    }
    assert.equal(
      providerModelsDb.listCustomProviderModels('claude').length,
      rowsBefore,
      'a structurally invalid effort mints no row',
    );

    // A legal payload reaches the service unchanged and comes back as the
    // picker shape; the storage boundary keeps the string list.
    const created = await postModel({
      model: 'Effort Model',
      id: 'effort-model',
      effort: { values: ['low', 'high'], default: 'high' },
    });
    const createdPayload = await created.json() as {
      data: {
        model: { recordId: number; effort?: { default?: string; values: Array<{ value: string }> } };
        models: { EFFORT_LEVELS?: string[] };
      };
    };
    assert.equal(created.status, 201);
    assert.deepEqual(createdPayload.data.model.effort, {
      default: 'high',
      values: [{ value: 'low' }, { value: 'high' }],
    });
    assert.deepEqual(
      createdPayload.data.models.EFFORT_LEVELS,
      ['low', 'medium', 'high', 'xhigh', 'max'],
      'the create envelope carries the merged catalog vocabulary',
    );
    assert.deepEqual(
      providerModelsDb.findCustomProviderModelByModelId('claude', 'effort-model')?.effort,
      { values: ['low', 'high'], default: 'high' },
      'the legal payload was decoded, not re-spelled, at the service boundary',
    );

    // An edit that omits `effort` keeps the stored declaration.
    const preserved = await patchModel(createdPayload.data.model.recordId, {
      model: 'Effort Model Renamed',
      id: 'effort-model',
    });
    const preservedPayload = await preserved.json() as {
      data: { model: { effort?: { default?: string; values: Array<{ value: string }> } } };
    };
    assert.equal(preserved.status, 200);
    assert.deepEqual(preservedPayload.data.model.effort, {
      default: 'high',
      values: [{ value: 'low' }, { value: 'high' }],
    });

    // `null` clears the declaration.
    const cleared = await patchModel(createdPayload.data.model.recordId, {
      model: 'Effort Model Renamed',
      id: 'effort-model',
      effort: null,
    });
    const clearedPayload = await cleared.json() as {
      data: { model: { effort?: unknown } };
    };
    assert.equal(cleared.status, 200);
    assert.equal(clearedPayload.data.model.effort, undefined, 'a cleared row omits the field');
    assert.equal(
      providerModelsDb.findCustomProviderModelByModelId('claude', 'effort-model')?.effort,
      null,
    );

    // An empty `values` array is the same "clear" statement in the other
    // accepted spelling, so an edit form that submits no selection clears it.
    const recreated = await postModel({
      model: 'Effort Model Again',
      id: 'effort-model-again',
      effort: { values: ['low'] },
    });
    const recreatedPayload = await recreated.json() as { data: { model: { recordId: number } } };
    const emptied = await patchModel(recreatedPayload.data.model.recordId, {
      model: 'Effort Model Again',
      id: 'effort-model-again',
      effort: { values: [] },
    });
    const emptiedPayload = await emptied.json() as { data: { model: { effort?: unknown } } };
    assert.equal(emptied.status, 200);
    assert.equal(emptiedPayload.data.model.effort, undefined);
    assert.equal(
      providerModelsDb.findCustomProviderModelByModelId('claude', 'effort-model-again')?.effort,
      null,
    );
  });
});

test('the duplicate route answers the create envelope and its error codes', async () => {
  await withProviderServer(async (baseUrl) => {
    const createResponse = await fetch(`${baseUrl}/api/providers/claude/models`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'Gateway Origin',
        id: 'gw-origin',
        config: { env: [
          { key: 'ANTHROPIC_BASE_URL', kind: 'value', value: 'https://gw.example' },
          { key: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', value: 'sk-origin-secret' },
        ] },
      }),
    });
    const createPayload = await createResponse.json() as { data: { model: { recordId: number } } };
    assert.equal(createResponse.status, 201);
    const sourceRecordId = createPayload.data.model.recordId;

    const duplicateResponse = await fetch(
      `${baseUrl}/api/providers/claude/models/${sourceRecordId}/duplicate`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'Gateway Copy',
          id: 'gw-origin-copy',
          config: { env: [
            { key: 'ANTHROPIC_BASE_URL', kind: 'value', value: 'https://gw.example' },
            { key: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret' },
          ] },
        }),
      },
    );
    const duplicatePayload = await duplicateResponse.json() as {
      success: boolean;
      data: {
        provider: string;
        model: { value: string; label: string; recordId: number; isCustom: boolean };
        models: { OPTIONS: Array<{ value: string }> };
      };
    };
    assert.equal(duplicateResponse.status, 201);
    assert.equal(duplicatePayload.success, true);
    // The client reads the copy through the same envelope as a create, so the
    // key set is part of the contract, not an implementation detail.
    assert.deepEqual(Object.keys(duplicatePayload.data).sort(), ['model', 'models', 'provider']);
    assert.equal(duplicatePayload.data.provider, 'claude');
    assert.equal(duplicatePayload.data.model.value, 'gw-origin-copy');
    assert.equal(duplicatePayload.data.model.label, 'Gateway Copy');
    assert.equal(duplicatePayload.data.model.isCustom, true);
    assert.equal(
      duplicatePayload.data.models.OPTIONS.some((option) => option.value === 'gw-origin-copy'),
      true,
    );

    const badRecordId = await fetch(
      `${baseUrl}/api/providers/claude/models/not-a-number/duplicate`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'Copy', id: 'copy-x' }),
      },
    );
    assert.equal(badRecordId.status, 400);
    assert.equal(
      ((await badRecordId.json()) as { error: { code: string } }).error.code,
      'INVALID_MODEL_RECORD_ID',
    );

    const unknownSource = await fetch(
      `${baseUrl}/api/providers/claude/models/999999/duplicate`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'Copy', id: 'copy-x' }),
      },
    );
    assert.equal(unknownSource.status, 404);
    assert.equal(
      ((await unknownSource.json()) as { error: { code: string } }).error.code,
      'MODEL_NOT_FOUND',
    );

    const takenId = await fetch(
      `${baseUrl}/api/providers/claude/models/${sourceRecordId}/duplicate`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'Copy', id: 'gw-origin-copy' }),
      },
    );
    assert.equal(takenId.status, 409);
    assert.equal(
      ((await takenId.json()) as { error: { code: string } }).error.code,
      'MODEL_ID_ALREADY_EXISTS',
    );
  });
});

test('model routes expose immutable defaults and full custom model CRUD', async () => {
  await withProviderServer(async (baseUrl) => {
    const initialResponse = await fetch(`${baseUrl}/api/providers/codex/models`);
    const initialPayload = await initialResponse.json() as {
      data: {
        cache?: unknown;
        models: {
          OPTIONS: Array<{ recordId?: number; value: string; isCustom: boolean }>;
        };
      };
    };
    assert.equal(initialResponse.status, 200);
    assert.equal('cache' in initialPayload.data, false);
    const predefined = initialPayload.data.models.OPTIONS[0];
    assert.equal(predefined.isCustom, false);
    assert.equal(predefined.recordId, undefined);

    const createResponse = await fetch(`${baseUrl}/api/providers/codex/models`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'Gateway GPT', id: 'gateway/gpt' }),
    });
    const createPayload = await createResponse.json() as {
      data: { model: { recordId: number; value: string; label: string; isCustom: boolean } };
    };
    assert.equal(createResponse.status, 201);
    assert.equal(createPayload.data.model.isCustom, true);
    const customRecordId = createPayload.data.model.recordId;

    const updateResponse = await fetch(
      `${baseUrl}/api/providers/codex/models/${customRecordId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'Gateway GPT Updated', id: 'gateway/gpt-v2' }),
      },
    );
    const updatePayload = await updateResponse.json() as {
      data: { model: { value: string; label: string } };
    };
    assert.equal(updateResponse.status, 200);
    assert.equal(updatePayload.data.model.value, 'gateway/gpt-v2');
    assert.equal(updatePayload.data.model.label, 'Gateway GPT Updated');

    const immutableResponse = await fetch(
      `${baseUrl}/api/providers/codex/models/999999`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'Changed', id: 'changed' }),
      },
    );
    const immutablePayload = await immutableResponse.json() as { error: { code: string } };
    assert.equal(immutableResponse.status, 404);
    assert.equal(immutablePayload.error.code, 'MODEL_NOT_FOUND');

    const deleteResponse = await fetch(
      `${baseUrl}/api/providers/codex/models/${customRecordId}`,
      { method: 'DELETE' },
    );
    const deletePayload = await deleteResponse.json() as {
      data: { models: { OPTIONS: Array<{ recordId: number }> } };
    };
    assert.equal(deleteResponse.status, 200);
    assert.equal(
      deletePayload.data.models.OPTIONS.some((option) => option.recordId === customRecordId),
      false,
    );
  });
});

test('the commands route serves the provider facet, narrows by session, and answers empty when absent', async () => {
  const readings = [
    {
      appSessionId: 'session-a',
      commands: [
        { name: 'goal', description: 'Run until done.' },
        { name: 'swarm', description: 'Run a swarm.' },
      ],
    },
    {
      appSessionId: 'session-b',
      commands: [
        { name: 'goal', description: 'Run until done.' },
        { name: 'browser', description: 'Invoke the browser agent.' },
      ],
    },
  ];
  // The real merge the agy provider mounts: union de-duplicated by name, or one
  // session's list when `sessionId` is given.
  const agyProvider = {
    id: 'agy',
    commands: {
      listCommands: (options?: { sessionId?: string }) =>
        Promise.resolve(readAgyAvailableCommandsUnion(readings, options?.sessionId)),
    },
  } as unknown as IProvider;
  // A provider with no `commands` facet is the ordinary shape (skills are read
  // from disk); its route must answer an empty list, not an error.
  const claudeProvider = { id: 'claude' } as unknown as IProvider;

  installProviderRegistryPort({
    listProviders: () => [agyProvider, claudeProvider],
    resolveProvider: (id) => {
      if (id === 'agy') return agyProvider;
      if (id === 'claude') return claudeProvider;
      throw new AppError(`Unsupported provider "${id}".`, {
        code: 'UNSUPPORTED_PROVIDER',
        statusCode: 400,
      });
    },
  });

  try {
    await withProviderServer(async (baseUrl) => {
      const allResponse = await fetch(`${baseUrl}/api/providers/agy/commands`);
      const allPayload = await allResponse.json() as {
        success: boolean;
        data: { provider: string; commands: Array<{ name: string; description?: string }> };
      };
      assert.equal(allResponse.status, 200);
      assert.equal(allPayload.success, true);
      assert.equal(allPayload.data.provider, 'agy');
      assert.deepEqual(
        allPayload.data.commands.map((command) => command.name),
        ['goal', 'swarm', 'browser'],
        'without a session id the route answers the name-deduplicated union',
      );

      const sessionResponse = await fetch(
        `${baseUrl}/api/providers/agy/commands?sessionId=session-a`,
      );
      const sessionPayload = await sessionResponse.json() as {
        data: { commands: Array<{ name: string }> };
      };
      assert.equal(sessionResponse.status, 200);
      assert.deepEqual(
        sessionPayload.data.commands.map((command) => command.name),
        ['goal', 'swarm'],
        'a session id narrows the answer to that resident session',
      );

      const absentResponse = await fetch(`${baseUrl}/api/providers/claude/commands`);
      const absentPayload = await absentResponse.json() as {
        success: boolean;
        data: { provider: string; commands: unknown[] };
      };
      assert.equal(absentResponse.status, 200);
      assert.equal(absentPayload.success, true);
      assert.equal(absentPayload.data.provider, 'claude');
      assert.deepEqual(absentPayload.data.commands, [], 'a provider without the facet answers an empty list');
    });
  } finally {
    installProviderRegistryPort(providerRegistry);
  }
});

test('the active-model answer reports a stale agy pair and suggests a same-profile model', async () => {  const gatewayMain = {
    id: 'gateway-main',
    label: 'Gateway Main',
    baseUrl: 'https://gateway-main.example/v1',
    wireProtocol: 'openai',
    secretFile: '/tmp/agy/main.key',
  };
  const catalog: ProviderModelsDefinition = {
    OPTIONS: [
      { value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
      ...toAgyGatewayModelOptions([
        { profile: gatewayMain, models: [{ value: 'v4.1flash', label: 'V4.1 Flash' }] },
      ]),
    ],
    DEFAULT: 'gemini-4-hydrogen-high',
  };
  const installAgyProvider = (getSupportedModels: () => Promise<ProviderModelsDefinition>): void => {
    const agyProvider = {
      id: 'agy',
      models: {
        getSupportedModels,
        getCurrentActiveModel: async () => ({ model: 'v4.1flash' }),
      },
      hostDriver: {
        readModelSelectionHint: () => ({ modelId: 'v4.1flash', availableModels: [{ id: 'v4.1flash' }] }),
      },
    } as unknown as IProvider;
    installProviderRegistryPort({
      listProviders: () => [agyProvider],
      resolveProvider: (id) => {
        if (id === 'agy') {
          return agyProvider;
        }
        throw new AppError(`Unsupported provider "${id}".`, {
          code: 'UNSUPPORTED_PROVIDER',
          statusCode: 400,
        });
      },
    });
  };

  try {
    await withProviderServer(async (baseUrl, workspacePath) => {
      sessionsDb.createAppSession('agy-valid-pair', 'agy', workspacePath, 'Valid', { model: 'v4.1flash' });
      sessionProfileBindingDb.write('agy-valid-pair', {
        model: 'v4.1flash',
        serviceProfileId: 'gateway-main',
      });
      sessionsDb.createAppSession('agy-invalid-pair', 'agy', workspacePath, 'Invalid', {
        model: 'gemini-4-hydrogen-high',
      });
      sessionProfileBindingDb.write('agy-invalid-pair', {
        model: 'gemini-4-hydrogen-high',
        serviceProfileId: 'gateway-main',
      });

      installAgyProvider(async () => catalog);

      const read = async (sessionId: string) => {
        const response = await fetch(
          `${baseUrl}/api/providers/agy/sessions/${sessionId}/active-model`,
        );
        assert.equal(response.status, 200);
        return (await response.json()) as {
          data: {
            model: string;
            serviceProfileId?: string;
            modelSelectionProblem: {
              status: string;
              code: string;
              serviceProfileId: string;
              supportedModels: string[];
            } | null;
            suggestedModel: string | null;
          };
        };
      };

      const valid = await read('agy-valid-pair');
      assert.equal(valid.data.model, 'v4.1flash');
      assert.equal(valid.data.serviceProfileId, 'gateway-main');
      assert.equal(valid.data.modelSelectionProblem, null, 'a valid pair carries no problem');
      assert.equal(valid.data.suggestedModel, null);

      const invalid = await read('agy-invalid-pair');
      assert.equal(invalid.data.modelSelectionProblem?.status, 'invalid');
      assert.equal(invalid.data.modelSelectionProblem?.code, 'AGY_MODEL_NOT_ADVERTISED');
      assert.equal(invalid.data.modelSelectionProblem?.serviceProfileId, 'gateway-main');
      assert.deepEqual(invalid.data.modelSelectionProblem?.supportedModels, ['v4.1flash']);
      assert.equal(invalid.data.suggestedModel, 'v4.1flash');
      assert.equal(
        sessionProfileBindingDb.read('agy-invalid-pair')?.model,
        'gemini-4-hydrogen-high',
        'the read side never rewrites the row',
      );

      installAgyProvider(async () => {
        throw new Error('catalog discovery failed');
      });
      const unverified = await read('agy-invalid-pair');
      assert.equal(unverified.data.modelSelectionProblem?.status, 'unverified');
      assert.equal(unverified.data.modelSelectionProblem?.code, 'AGY_MODEL_CATALOG_UNAVAILABLE');
      assert.equal(unverified.data.suggestedModel, null);
      assert.equal(sessionProfileBindingDb.read('agy-invalid-pair')?.model, 'gemini-4-hydrogen-high');
    });
  } finally {
    installProviderRegistryPort(providerRegistry);
  }
});

test('GET /api/providers/agy/models?refresh=1 forces discovery while a normal read uses the cache', async () => {
  const oldCatalog: ProviderModelsDefinition = {
    OPTIONS: [{ value: 'old-model', label: 'Old Model' }],
    DEFAULT: 'old-model',
  };
  const newCatalog: ProviderModelsDefinition = {
    OPTIONS: [{ value: 'new-model', label: 'New Model' }],
    DEFAULT: 'new-model',
  };
  let current = oldCatalog;
  let refreshCalls = 0;
  const refreshArgs: Array<{ profileId?: string; reason?: string }> = [];

  // The adapter's own cache is doubled by the mutable `current` list: a normal
  // read serves it, `refreshCatalog` replaces it with the rediscovered list.
  const agyProvider = {
    id: 'agy',
    models: {
      getSupportedModels: async () => current,
      getCurrentActiveModel: async () => ({ model: current.DEFAULT }),
      refreshCatalog: async (profileId?: string, reason?: string) => {
        refreshCalls += 1;
        refreshArgs.push({ profileId, reason });
        current = newCatalog;
      },
    },
  } as unknown as IProvider;

  try {
    await withProviderServer(async (baseUrl) => {
      installProviderRegistryPort({
        listProviders: () => [agyProvider],
        resolveProvider: (id) => {
          if (id === 'agy') {
            return agyProvider;
          }
          throw new AppError(`Unsupported provider "${id}".`, {
            code: 'UNSUPPORTED_PROVIDER',
            statusCode: 400,
          });
        },
      });

      const readModels = async (queryString: string): Promise<string[]> => {
        const response = await fetch(`${baseUrl}/api/providers/agy/models${queryString}`);
        const text = await response.text();
        assert.equal(response.status, 200, text);
        const payload = JSON.parse(text) as {
          data: { models: ProviderModelsDefinition };
        };
        return payload.data.models.OPTIONS.map((option) => option.value);
      };

      assert.deepEqual(await readModels(''), ['old-model'], 'a normal read serves the cached list');
      assert.equal(refreshCalls, 0, 'a normal read does not force discovery');

      assert.deepEqual(
        await readModels('?refresh=1&profile=gateway-main&reason=user-refresh'),
        ['new-model'],
        '?refresh=1 answers the rediscovered list',
      );
      assert.equal(refreshCalls, 1, '?refresh=1 forces exactly one discovery');
      assert.deepEqual(
        refreshArgs[0],
        { profileId: 'gateway-main', reason: 'user-refresh' },
        'the profile and reason reach the adapter',
      );

      assert.deepEqual(
        await readModels(''),
        ['new-model'],
        'a later normal read serves the refreshed list from cache',
      );
      assert.equal(refreshCalls, 1, 'a normal read after the refresh uses the cache');
    });
  } finally {
    installProviderRegistryPort(providerRegistry);
  }
});

test('codebuddy MCP routes merge user+project+local and keep per-scope writes isolated', async () => {
  await withProviderServer(async (baseUrl, workspacePath) => {
    const previousHome = process.env.HOME;
    const sandboxHome = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-routes-home-'));
    process.env.HOME = sandboxHome;
    try {
      await mkdir(workspacePath, { recursive: true });
      const userConfigPath = path.join(sandboxHome, '.codebuddy', '.mcp.json');
      const projectConfigPath = path.join(workspacePath, '.mcp.json');
      const localConfigPath = path.join(sandboxHome, '.codebuddy.json');
      await mkdir(path.dirname(userConfigPath), { recursive: true });
      await writeFile(userConfigPath, `${JSON.stringify({
        mcpServers: { shared: { type: 'stdio', command: 'node', print: true } },
        disabledMcpServers: [],
      }, null, 2)}\n`);
      await writeFile(projectConfigPath, `${JSON.stringify({
        mcpServers: { shared: { type: 'stdio', command: 'node', print: true } },
        disabledMcpServers: [],
      }, null, 2)}\n`);
      await writeFile(localConfigPath, `${JSON.stringify({
        projects: {
          [path.resolve(workspacePath)]: {
            mcpServers: { shared: { type: 'http', url: 'https://local.test/mcp' } },
            disabledMcpServers: ['off'],
          },
        },
      }, null, 2)}\n`);

      const query = `?workspacePath=${encodeURIComponent(workspacePath)}`;
      const readScopes = async (): Promise<Record<string, Array<{ name: string; scope: string; transport: string }>>> => {
        const response = await fetch(`${baseUrl}/api/providers/codebuddy/mcp/servers${query}`);
        const text = await response.text();
        assert.equal(response.status, 200, text);
        const payload = JSON.parse(text) as {
          data: { scopes: Record<string, Array<{ name: string; scope: string; transport: string }>> };
        };
        return payload.data.scopes;
      };

      // The same server name lives in three scopes and each row keeps its own
      // scope label (a merge must not collapse names).
      let scopes = await readScopes();
      assert.deepEqual(scopes.user.map((server) => [server.name, server.scope]), [['shared', 'user']]);
      assert.deepEqual(scopes.project.map((server) => [server.name, server.scope]), [['shared', 'project']]);
      assert.deepEqual(scopes.local.map((server) => [server.name, server.scope, server.transport]), [
        ['shared', 'local', 'http'],
      ]);

      const upsert = async (body: Record<string, unknown>): Promise<void> => {
        const response = await fetch(`${baseUrl}/api/providers/codebuddy/mcp/servers`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ workspacePath, ...body }),
        });
        const text = await response.text();
        assert.equal(response.status, 201, text);
      };
      const remove = async (name: string, scope: string): Promise<void> => {
        const response = await fetch(
          `${baseUrl}/api/providers/codebuddy/mcp/servers/${encodeURIComponent(name)}?scope=${scope}&workspacePath=${encodeURIComponent(workspacePath)}`,
          { method: 'DELETE' },
        );
        const text = await response.text();
        assert.equal(response.status, 200, text);
      };

      await upsert({ name: 'project-only', scope: 'project', transport: 'stdio', command: 'node' });
      scopes = await readScopes();
      assert.ok(scopes.project.some((server) => server.name === 'project-only'));
      assert.ok(scopes.user.every((server) => server.name !== 'project-only'), 'a project upsert must not leak into user');
      assert.ok(scopes.local.every((server) => server.name !== 'project-only'), 'a project upsert must not leak into local');

      await remove('project-only', 'project');
      scopes = await readScopes();
      assert.ok(scopes.project.every((server) => server.name !== 'project-only'));
      assert.deepEqual(scopes.user.map((server) => server.name), ['shared']);
      assert.deepEqual(scopes.local.map((server) => server.name), ['shared']);
      const projectOnDisk = JSON.parse(await readFile(projectConfigPath, 'utf8')) as { mcpServers: Record<string, unknown> };
      assert.deepEqual(Object.keys(projectOnDisk.mcpServers), ['shared'], 'only the project file changed');
      const localOnDisk = JSON.parse(await readFile(localConfigPath, 'utf8')) as {
        projects: Record<string, { disabledMcpServers: string[] }>;
      };
      assert.deepEqual(localOnDisk.projects[path.resolve(workspacePath)].disabledMcpServers, ['off']);
    } finally {
      if (previousHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = previousHome;
      }
      await rm(sandboxHome, { recursive: true, force: true });
    }
  });
});

/**
 * The approvals read surface: one envelope, per-session rows, an optional
 * `sessionId` narrowing, and an empty structure — never an error — for a
 * provider that mounts no digest facet. The fake registry is installed only
 * for this criterion and restored to the real one afterwards, the same
 * pattern the commands-facet arm above uses.
 */
test('the approvals route answers per-session digests and an empty structure', async () => {
  const digestA: ApprovalSessionDigest = {
    sessionId: 'approval-session-a',
    provider: 'codebuddy',
    pending: 2,
    decided: 3,
    decidedBy: { client: 2, unattended: 1, timeout: 0, cancelled: 0, view_image_policy: 0 },
    lastDecidedAt: 1_767_000_000_000,
    retainedLimit: 50,
  };
  const digestB: ApprovalSessionDigest = {
    sessionId: 'approval-session-b',
    provider: 'codebuddy',
    pending: 0,
    decided: 1,
    decidedBy: { client: 0, unattended: 0, timeout: 0, cancelled: 0, view_image_policy: 1 },
    lastDecidedAt: 1_767_000_000_100,
    retainedLimit: 50,
  };
  const codebuddyProvider = {
    id: 'codebuddy',
    hostDriver: { permissions: { approvalDigests: () => [digestA, digestB] } },
  } as unknown as IProvider;
  // A provider whose host driver mounts no permission facet: the ordinary shape
  // for every provider that does not keep approval state.
  const claudeProvider = { id: 'claude' } as unknown as IProvider;

  installProviderRegistryPort({
    listProviders: () => [codebuddyProvider, claudeProvider],
    resolveProvider: (id) => {
      if (id === 'codebuddy') return codebuddyProvider;
      if (id === 'claude') return claudeProvider;
      throw new AppError(`Unsupported provider "${id}".`, {
        code: 'UNSUPPORTED_PROVIDER',
        statusCode: 400,
      });
    },
  });

  try {
    await withProviderServer(async (baseUrl) => {
      const all = await fetch(`${baseUrl}/api/providers/codebuddy/approvals`);
      const allPayload = await all.json() as {
        success: boolean;
        data: { sessions: ApprovalSessionDigest[] };
      };
      assert.equal(all.status, 200);
      assert.equal(allPayload.success, true);
      assert.deepEqual(allPayload.data.sessions, [digestA, digestB], 'one row per session, verbatim');

      const narrowed = await fetch(
        `${baseUrl}/api/providers/codebuddy/approvals?sessionId=approval-session-b`,
      );
      const narrowedPayload = await narrowed.json() as {
        success: boolean;
        data: { sessions: ApprovalSessionDigest[] };
      };
      assert.equal(narrowed.status, 200);
      assert.equal(narrowedPayload.success, true);
      assert.deepEqual(narrowedPayload.data.sessions, [digestB], '?sessionId= narrows to that session');

      const quiet = await fetch(
        `${baseUrl}/api/providers/codebuddy/approvals?sessionId=approval-session-never-seen`,
      );
      const quietPayload = await quiet.json() as {
        success: boolean;
        data: { sessions: ApprovalSessionDigest[] };
      };
      assert.equal(quiet.status, 200);
      assert.equal(quietPayload.success, true);
      assert.deepEqual(quietPayload.data.sessions, [], 'no reading is an empty structure, not an error');

      const noFacet = await fetch(`${baseUrl}/api/providers/claude/approvals`);
      const noFacetPayload = await noFacet.json() as {
        success: boolean;
        data: { sessions: ApprovalSessionDigest[] };
      };
      assert.equal(noFacet.status, 200);
      assert.equal(noFacetPayload.success, true);
      assert.deepEqual(
        noFacetPayload.data.sessions,
        [],
        'a provider without the facet answers an empty list rather than an error',
      );
    });
  } finally {
    installProviderRegistryPort(providerRegistry);
  }
});
