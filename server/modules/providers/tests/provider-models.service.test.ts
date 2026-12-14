import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { CodexModelDescriptor } from '@/modules/providers/list/codex/app-server/codex-app-server.client.js';
import {
  CODEX_PREDEFINED_MODELS,
  CodexProviderModels,
} from '@/modules/providers/list/codex/codex-models.provider.js';
import { createProviderModelsService } from '@/modules/providers/services/provider-models.service.js';
import type {
  CustomProviderModelInput,
  CustomProviderModelRecord,
  LLMProvider,
  ProviderCurrentActiveModel,
  ProviderModelsDefinition,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

const createModels = (value: string): ProviderModelsDefinition => ({
  OPTIONS: [{ value, label: value }],
  DEFAULT: value,
});

const createCurrentActiveModel = (model: string): ProviderCurrentActiveModel => ({ model });

/** In-memory stand-in for the `sessions` table rows the service reads and writes. */
const createSessionStore = (
  rows: Record<string, string | null> = {},
  efforts: Record<string, string | null> = {},
  permissionModes: Record<string, string | null> = {},
) => {
  const sessions = new Map(Object.entries(rows).map(([sessionId, model]) => [
    sessionId,
    {
      model,
      effort: efforts[sessionId] ?? null,
      permission_mode: permissionModes[sessionId] ?? null,
      // The upstream provider a session is bound to; NULL until recorded.
      model_provider_id: null as string | null,
    },
  ]));
  return {
    sessions,
    getSessionById: (sessionId: string) =>
      sessions.get(sessionId) ?? null,
    setSessionModel: (sessionId: string, model: string) => {
      const session = sessions.get(sessionId);
      if (session) {
        session.model = model;
      }
    },
    // Write-once, like the column: a second call cannot move the binding.
    setSessionModelProviderId: (sessionId: string, modelProviderId: string) => {
      const session = sessions.get(sessionId);
      if (!session || session.model_provider_id) {
        return false;
      }
      session.model_provider_id = modelProviderId;
      return true;
    },
    setSessionEffort: (sessionId: string, effort: string) => {
      const session = sessions.get(sessionId);
      if (session) {
        session.effort = effort;
      }
    },
    setSessionPermissionMode: (sessionId: string, permissionMode: string) => {
      const session = sessions.get(sessionId);
      if (!session) {
        return false;
      }
      session.permission_mode = permissionMode;
      return true;
    },
  };
};

const createCatalogStore = () => {
  const rows = new Map<LLMProvider, CustomProviderModelRecord[]>();
  let nextRecordId = 1;
  const readRows = (provider: LLMProvider) => rows.get(provider) ?? [];

  return {
    rows,
    listCustomProviderModels(provider: LLMProvider) {
      return [...readRows(provider)];
    },
    getCustomProviderModel(provider: LLMProvider, recordId: number) {
      return readRows(provider).find((record) => record.recordId === recordId) ?? null;
    },
    findCustomProviderModelByModelId(provider: LLMProvider, modelId: string) {
      return readRows(provider).find((record) => record.modelId === modelId) ?? null;
    },
    createCustomProviderModel(provider: LLMProvider, input: CustomProviderModelInput) {
      const record: CustomProviderModelRecord = {
        recordId: nextRecordId++,
        provider,
        modelId: input.id,
        model: input.model,
        config: input.config ?? null,
        effort: input.effort ?? null,
        sortOrder: readRows(provider).length,
      };
      rows.set(provider, [...readRows(provider), record]);
      return record;
    },
    updateCustomProviderModel(
      provider: LLMProvider,
      recordId: number,
      input: CustomProviderModelInput,
    ) {
      const existing = readRows(provider).find((record) => record.recordId === recordId);
      if (!existing) {
        return null;
      }
      // Same three-way contract as the SQL repository: omitted keeps the stored
      // declaration, `null` clears it, an object replaces it.
      const updated = {
        ...existing,
        modelId: input.id,
        model: input.model,
        ...(input.effort === undefined ? {} : { effort: input.effort }),
      };
      rows.set(provider, readRows(provider).map((record) => (
        record.recordId === recordId ? updated : record
      )));
      return updated;
    },
    deleteCustomProviderModel(provider: LLMProvider, recordId: number, _fallbackModelId: string) {
      const existing = readRows(provider).find((record) => record.recordId === recordId);
      if (!existing) {
        return null;
      }
      rows.set(provider, readRows(provider).filter((record) => record.recordId !== recordId));
      return existing;
    },
  };
};

const createTestService = (options: {
  catalog?: ReturnType<typeof createCatalogStore>;
  sessions?: ReturnType<typeof createSessionStore>;
  activeModel?: (provider: LLMProvider, sessionId?: string) => string;
  onCatalogRead?: (provider: LLMProvider) => void;
} = {}) => {
  const catalog = options.catalog ?? createCatalogStore();
  const sessions = options.sessions ?? createSessionStore();
  const service = createProviderModelsService({
    catalog,
    sessions,
    resolveProvider: (provider) => ({
      models: {
        getSupportedModels: async () => {
          options.onCatalogRead?.(provider);
          return createModels(`${provider}-default`);
        },
        getCurrentActiveModel: async (sessionId) => createCurrentActiveModel(
          options.activeModel?.(provider, sessionId) ?? `${provider}-default`,
        ),
      },
    }),
  });

  return { service, catalog, sessions };
};

test('provider catalogs merge source-controlled defaults with custom persistence rows', async () => {
  const calls: LLMProvider[] = [];
  const { service, catalog } = createTestService({ onCatalogRead: (provider) => calls.push(provider) });

  const models = await service.getProviderModels('codex');

  assert.deepEqual(calls, ['codex']);
  assert.equal(models.DEFAULT, 'codex-default');
  assert.deepEqual(models.OPTIONS[0], {
    value: 'codex-default',
    label: 'codex-default',
    isCustom: false,
  });
  assert.deepEqual(catalog.rows.get('codex'), undefined);
});

test('custom models can be created, edited, and deleted', async () => {
  const { service } = createTestService();
  const created = await service.createCustomModel('claude', {
    model: 'My Claude',
    id: 'claude-my-model',
  });
  const recordId = created.model.recordId as number;

  assert.equal(created.model.isCustom, true);
  assert.equal(created.models.OPTIONS.at(-1)?.value, 'claude-my-model');

  const updated = await service.updateCustomModel('claude', recordId, {
    model: 'My Better Claude',
    id: 'claude-my-model-v2',
  });
  assert.equal(updated.model.label, 'My Better Claude');
  assert.equal(updated.model.value, 'claude-my-model-v2');

  const removed = await service.deleteCustomModel('claude', recordId);
  assert.equal(removed.model.value, 'claude-my-model-v2');
  assert.equal(removed.models.OPTIONS.some((option) => option.recordId === recordId), false);
});

test('the merged Claude catalog publishes EFFORT_LEVELS and shapes a custom effort declaration', async () => {
  const { service } = createTestService();

  // The vocabulary comes from the capability matrix, not from the union of
  // built-in models: the Model Library renders its choices from here.
  const before = await service.getProviderModels('claude');
  assert.deepEqual(before.EFFORT_LEVELS, ['low', 'medium', 'high', 'xhigh', 'max']);

  const created = await service.createCustomModel('claude', {
    model: 'Effort Claude',
    id: 'effort-claude',
    effort: { values: ['low', 'medium', 'high'], default: 'medium' },
  });
  // A picker row carries `{ values: [{ value }], default? }`, not the storage
  // shape `{ values: string[] }` — the client reads entries.
  assert.deepEqual(created.model.effort, {
    default: 'medium',
    values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
  });

  const merged = await service.getProviderModels('claude');
  assert.deepEqual(merged.EFFORT_LEVELS, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(merged.OPTIONS.at(-1)?.effort, {
    default: 'medium',
    values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
  });
});

test('Claude accepts each of its five levels and refuses a level outside its vocabulary', async () => {
  const { service } = createTestService();
  const five = ['low', 'medium', 'high', 'xhigh', 'max'];

  const created = await service.createCustomModel('claude', {
    model: 'All Levels',
    id: 'all-levels',
    effort: { values: five },
  });
  assert.deepEqual(created.model.effort?.values.map((entry) => entry.value), five);

  // `ultracode` is a session-scoped setting, and `minimal` is not a Claude SDK
  // level: neither may be declared on a custom row.
  for (const level of ['ultracode', 'minimal']) {
    await assert.rejects(
      () => service.createCustomModel('claude', {
        model: `Bad ${level}`,
        id: `bad-${level}`,
        effort: { values: [level] },
      }),
      (error) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, 'INVALID_MODEL_EFFORT');
        assert.equal(error.statusCode, 400);
        assert.deepEqual((error.details as { invalid: string[] }).invalid, [level]);
        assert.deepEqual(
          (error.details as { supported: string[] }).supported,
          five,
          'the refusal names the vocabulary the caller may use',
        );
        return true;
      },
    );
  }
});

test('providers without effort refuse a custom effort declaration instead of dropping it', async () => {
  const { service } = createTestService();

  // Cursor accepts custom models but has no effort vocabulary at all.
  await assert.rejects(
    () => service.createCustomModel('cursor', {
      model: 'Cursor Effort',
      id: 'cursor-effort',
      effort: { values: ['low'] },
    }),
    (error) => error instanceof AppError
      && error.code === 'MODEL_EFFORT_NOT_SUPPORTED'
      && error.statusCode === 400,
  );

  // CodeBuddy and agy cannot host a custom row in the first place, so the write
  // stops at that refusal; the effort is rejected either way.
  for (const provider of ['codebuddy', 'agy'] as const) {
    await assert.rejects(
      () => service.createCustomModel(provider, {
        model: 'No Custom Row',
        id: `${provider}-effort`,
        effort: { values: ['low'] },
      }),
      (error) => error instanceof AppError
        && error.code === 'MODEL_CUSTOM_UNSUPPORTED'
        && error.statusCode === 409,
    );
  }

  // Their merged catalogs publish no levels, so the Model Library cannot offer
  // a choice that the service would then refuse.
  for (const provider of ['cursor', 'codebuddy', 'agy'] as const) {
    assert.deepEqual((await service.getProviderModels(provider)).EFFORT_LEVELS, []);
  }
});

test('a duplicate inherits the source effort when omitted and replaces it when supplied', async () => {
  const { service } = createTestService();
  const source = await service.createCustomModel('claude', {
    model: 'Effort Source',
    id: 'effort-source',
    effort: { values: ['low', 'high'], default: 'high' },
  });
  const sourceRecordId = source.model.recordId as number;

  // Omitted: the copy carries the source declaration, the same way an omitted
  // config copies the source secrets server-side.
  const inherited = await service.duplicateCustomModel('claude', sourceRecordId, {
    model: 'Effort Copy',
    id: 'effort-copy',
  });
  assert.deepEqual(inherited.model.effort, {
    default: 'high',
    values: [{ value: 'low' }, { value: 'high' }],
  });

  // Supplied: the request wins, so a person may narrow the copy's levels.
  const replaced = await service.duplicateCustomModel('claude', sourceRecordId, {
    model: 'Effort Copy 2',
    id: 'effort-copy-2',
    effort: { values: ['medium'] },
  });
  assert.deepEqual(replaced.model.effort, { values: [{ value: 'medium' }] });
});

test('duplicate model ids are rejected within one provider', async () => {
  const { service } = createTestService();
  await service.createCustomModel('cursor', { model: 'First', id: 'custom-id' });

  await assert.rejects(
    () => service.createCustomModel('cursor', { model: 'Second', id: 'custom-id' }),
    (error) => error instanceof AppError
      && error.code === 'MODEL_ID_ALREADY_EXISTS'
      && error.statusCode === 409,
  );

  await assert.rejects(
    () => service.createCustomModel('cursor', {
      model: 'Duplicate built-in',
      id: 'cursor-default',
    }),
    (error) => error instanceof AppError
      && error.code === 'MODEL_ID_ALREADY_EXISTS'
      && error.statusCode === 409,
  );
});

test('a duplicate keeps the SOURCE secret, even with a sibling holding the same key', async () => {
  const { service } = createTestService();
  const source = await service.createCustomModel('claude', {
    model: 'Source',
    id: 'source-1',
    config: {
      env: [
        { key: 'ANTHROPIC_BASE_URL', kind: 'value', value: 'https://source.example' },
        { key: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', value: 'sk-source-secret' },
      ],
    },
  });
  // Same secret key, different value: an implementation that resolved the blank
  // row against anything but this source (a lookup by key, a sibling row, the
  // target's own — nonexistent — config) would answer with this one, or 400.
  await service.createCustomModel('claude', {
    model: 'Sibling',
    id: 'sibling-1',
    config: { env: [{ key: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', value: 'sk-sibling-secret' }] },
  });

  await service.duplicateCustomModel('claude', source.model.recordId as number, {
    model: 'Source copy',
    id: 'source-1-copy',
    // A blank secret row means "keep the stored one" — and the only row that can
    // supply it is the one being copied.
    config: { env: [{ key: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret' }] },
  });

  assert.deepEqual(service.getCustomModelConfigForRuntime('claude', 'source-1-copy')?.env, [
    { key: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', value: 'sk-source-secret' },
  ]);
});

test('a duplicate copies the whole config when the request sends none', async () => {
  const { service } = createTestService();
  const source = await service.createCustomModel('claude', {
    model: 'Source',
    id: 'source-2',
    config: {
      env: [
        { key: 'ANTHROPIC_BASE_URL', kind: 'value', value: 'https://source.example' },
        { key: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', value: 'sk-source-two' },
        { key: 'ANTHROPIC_API_KEY', kind: 'unset' },
      ],
    },
  });

  const duplicated = await service.duplicateCustomModel('claude', source.model.recordId as number, {
    model: 'Source two',
    id: 'source-2-copy',
  });

  assert.equal(duplicated.model.isCustom, true);
  assert.equal(duplicated.model.value, 'source-2-copy');
  assert.deepEqual(service.getCustomModelConfigForRuntime('claude', 'source-2-copy')?.env, [
    { key: 'ANTHROPIC_BASE_URL', kind: 'value', value: 'https://source.example' },
    { key: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', value: 'sk-source-two' },
    { key: 'ANTHROPIC_API_KEY', kind: 'unset' },
  ]);
  // The new row owns its own values: rewriting the copy must not reach the source.
  const sourceRows = service.getCustomModelConfigForRuntime('claude', 'source-2');
  const copiedRows = service.getCustomModelConfigForRuntime('claude', 'source-2-copy')?.env;
  assert.notStrictEqual(copiedRows, sourceRows?.env);
  assert.notStrictEqual(copiedRows?.[0], sourceRows?.env[0]);
});

test('a duplicate copies only the rows the request sends', async () => {
  const { service } = createTestService();
  const source = await service.createCustomModel('claude', {
    model: 'Source',
    id: 'source-3',
    config: {
      env: [
        { key: 'ANTHROPIC_BASE_URL', kind: 'value', value: 'https://source.example' },
        { key: 'ANTHROPIC_DEFAULT_OPUS_MODEL', kind: 'value', value: 'upstream-opus' },
        { key: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', value: 'sk-source-three' },
      ],
    },
  });

  await service.duplicateCustomModel('claude', source.model.recordId as number, {
    model: 'Source three',
    id: 'source-3-copy',
    // Only the row the user kept, retargeted; the other two are absent, so they
    // are not copied at all — including the secret.
    config: { env: [{ key: 'ANTHROPIC_BASE_URL', kind: 'value', value: 'https://other.example' }] },
  });

  assert.deepEqual(service.getCustomModelConfigForRuntime('claude', 'source-3-copy')?.env, [
    { key: 'ANTHROPIC_BASE_URL', kind: 'value', value: 'https://other.example' },
  ]);
});

test('duplicating an unknown or built-in record reports it as not found', async () => {
  const { service } = createTestService();
  const source = await service.createCustomModel('claude', { model: 'Source', id: 'source-4' });

  // Built-in models live in source control, not in `provider_models`, so they
  // have no row to read a config from and cannot be duplicated.
  const models = await service.getProviderModels('claude');
  const builtIn = models.OPTIONS.find((option) => !option.isCustom);
  assert.ok(builtIn);
  assert.equal(builtIn.recordId, undefined);

  for (const recordId of [9999, 0]) {
    await assert.rejects(
      () => service.duplicateCustomModel('claude', recordId, { model: 'Copy', id: 'copy-1' }),
      (error) => error instanceof AppError
        && error.code === 'MODEL_NOT_FOUND'
        && error.statusCode === 404,
    );
  }

  const catalog = await service.getProviderModels('claude');
  assert.equal(catalog.OPTIONS.some((option) => option.value === 'copy-1'), false);
  assert.equal(catalog.OPTIONS.some((option) => option.recordId === source.model.recordId), true);
});

test('a duplicate onto a taken id is rejected, built-in ids included', async () => {
  const { service } = createTestService();
  await service.createCustomModel('cursor', { model: 'First', id: 'taken-id' });
  const source = await service.createCustomModel('cursor', { model: 'Source', id: 'source-5' });
  const recordId = source.model.recordId as number;

  await assert.rejects(
    () => service.duplicateCustomModel('cursor', recordId, { model: 'Copy', id: 'taken-id' }),
    (error) => error instanceof AppError
      && error.code === 'MODEL_ID_ALREADY_EXISTS'
      && error.statusCode === 409,
  );
  await assert.rejects(
    () => service.duplicateCustomModel('cursor', recordId, {
      model: 'Copy of a built-in',
      id: 'cursor-default',
    }),
    (error) => error instanceof AppError
      && error.code === 'MODEL_ID_ALREADY_EXISTS'
      && error.statusCode === 409,
  );
  // The source row is untouched by a rejected copy.
  assert.equal(service.getCustomModelConfigForRuntime('cursor', 'source-5'), null);
});

test('predefined models have no database record or mutation target', async () => {
  const { service, catalog } = createTestService();
  const models = await service.getProviderModels('opencode');
  assert.equal(models.OPTIONS[0]?.recordId, undefined);
  assert.equal(models.OPTIONS[0]?.isCustom, false);
  assert.deepEqual(catalog.rows.get('opencode'), undefined);

  await assert.rejects(
    () => service.updateCustomModel('opencode', 999, { model: 'Changed', id: 'changed' }),
    (error) => error instanceof AppError && error.code === 'MODEL_NOT_FOUND',
  );
});

test('resolveSessionModel asks the provider adapter for the requested session', async () => {
  const calls: Array<{ provider: LLMProvider; sessionId?: string }> = [];
  const { service } = createTestService({
    sessions: createSessionStore({ 'session-123': null }),
    activeModel: (provider, sessionId) => {
      calls.push({ provider, sessionId });
      return `${provider}-${sessionId}`;
    },
  });

  const resolved = await service.resolveSessionModel('opencode', { sessionId: 'session-123' });

  assert.deepEqual(calls, [{ provider: 'opencode', sessionId: 'session-123' }]);
  assert.equal(resolved.model, 'opencode-session-123');
});

test('setSessionModel records the model on the session row', () => {
  const sessions = createSessionStore({ 'session-1': null });
  const { service } = createTestService({ sessions });

  const stored = service.setSessionModel('claude', 'session-1', 'opus');

  assert.deepEqual(stored, {
    provider: 'claude',
    sessionId: 'session-1',
    model: 'opus',
    effort: null,
    permissionMode: null,
    // The fixture installs no provider registry and binds no model entry, so
    // no upstream provider is recorded and there is nothing to mark.
    modelProviderId: null,
    modelProviderProblem: null,
    source: 'session',
  });
  assert.equal(sessions.sessions.get('session-1')?.model, 'opus');
});

test('setSessionModel ignores sessions that have no row yet', () => {
  const sessions = createSessionStore();
  const { service } = createTestService({ sessions });

  assert.equal(service.setSessionModel('claude', 'missing-session', 'opus'), null);
  assert.equal(sessions.sessions.size, 0);
});

test('setSessionEffort records an explicit effort on the session row', () => {
  const sessions = createSessionStore({ 'session-1': 'gpt-5.6-sol' });
  const { service } = createTestService({ sessions });

  const stored = service.setSessionEffort('codex', 'session-1', 'ultra');

  assert.deepEqual(stored, {
    provider: 'codex',
    sessionId: 'session-1',
    effort: 'ultra',
    source: 'session',
  });
  assert.equal(sessions.sessions.get('session-1')?.effort, 'ultra');
});

test('setSessionEffort ignores sessions that have no row yet', () => {
  const sessions = createSessionStore();
  const { service } = createTestService({ sessions });

  assert.equal(service.setSessionEffort('codex', 'missing-session', 'high'), null);
  assert.equal(sessions.sessions.size, 0);
});

test('setSessionPermissionMode records a mode the provider supports', () => {
  const sessions = createSessionStore({ 'mode-session-1': null });
  const { service } = createTestService({ sessions });

  const stored = service.setSessionPermissionMode('claude', 'mode-session-1', 'plan');

  assert.deepEqual(stored, {
    provider: 'claude',
    sessionId: 'mode-session-1',
    permissionMode: 'plan',
    source: 'session',
  });
  assert.equal(sessions.sessions.get('mode-session-1')?.permission_mode, 'plan');
});

test('setSessionPermissionMode ignores a mode outside the provider capability matrix', () => {
  const sessions = createSessionStore({ 'mode-session-2': null, 'mode-session-3': null });
  const { service } = createTestService({ sessions });

  // Unknown to every provider, and real but not offered by this one.
  assert.equal(service.setSessionPermissionMode('claude', 'mode-session-2', 'yolo'), null);
  assert.equal(service.setSessionPermissionMode('codex', 'mode-session-3', 'plan'), null);

  assert.equal(sessions.sessions.get('mode-session-2')?.permission_mode, null);
  assert.equal(sessions.sessions.get('mode-session-3')?.permission_mode, null);
});

test('setSessionPermissionMode ignores sessions that have no row yet', () => {
  const sessions = createSessionStore();
  const { service } = createTestService({ sessions });

  // Unreachable from a send: the gateway refuses a frame naming a session
  // whose row is missing, and the id it would name is minted by the call that
  // writes the row. Answered here so the writer has one rule, not two.
  assert.equal(service.setSessionPermissionMode('claude', 'mode-session-4', 'acceptEdits'), null);
  assert.equal(sessions.sessions.size, 0);
});

test('resolveSessionModel surfaces the recorded permission mode, null when unrecorded', async () => {
  const { service } = createTestService({
    sessions: createSessionStore(
      { 'mode-session-6': 'haiku', 'mode-session-7': 'haiku' },
      {},
      { 'mode-session-6': 'bypassPermissions' },
    ),
  });

  const recorded = await service.resolveSessionModel('claude', { sessionId: 'mode-session-6' });
  assert.equal(recorded.permissionMode, 'bypassPermissions');

  const unrecorded = await service.resolveSessionModel('claude', { sessionId: 'mode-session-7' });
  assert.equal(unrecorded.permissionMode, null);
});

test('setSessionModel leaves the recorded permission mode untouched', () => {
  const sessions = createSessionStore({ 'mode-session-8': 'haiku' }, {}, { 'mode-session-8': 'plan' });
  const { service } = createTestService({ sessions });

  const stored = service.setSessionModel('claude', 'mode-session-8', 'opus');

  assert.equal(stored?.permissionMode, 'plan');
  assert.equal(sessions.sessions.get('mode-session-8')?.permission_mode, 'plan');
});

test('resolveSessionModel prefers the recorded session model', async () => {
  const { service } = createTestService({
    sessions: createSessionStore({ 'session-1': 'haiku' }, { 'session-1': 'high' }),
    activeModel: () => 'provider-reported',
  });

  const resolved = await service.resolveSessionModel('claude', {
    sessionId: 'session-1',
    requestedModel: 'sonnet',
  });

  assert.equal(resolved.model, 'haiku');
  assert.equal(resolved.effort, 'high');
  assert.equal(resolved.source, 'session');
});

test('resolveSessionModel uses provider session state for unrecorded external sessions', async () => {
  const { service } = createTestService({
    sessions: createSessionStore({ 'session-1': null }),
    activeModel: () => 'provider-reported',
  });

  const resolved = await service.resolveSessionModel('opencode', {
    sessionId: 'session-1',
    requestedModel: 'requested',
  });

  assert.equal(resolved.model, 'provider-reported');
  assert.equal(resolved.source, 'provider');
});

test('resolveSessionModel uses the requested model when provider reports the catalog default', async () => {
  const { service } = createTestService({
    sessions: createSessionStore({ 'session-1': null }),
  });

  const resolved = await service.resolveSessionModel('claude', {
    sessionId: 'session-1',
    requestedModel: 'haiku',
  });

  assert.equal(resolved.model, 'haiku');
  assert.equal(resolved.source, 'session');
});

test('resolveSessionModel returns a requested model before a session exists', async () => {
  const { service } = createTestService();

  const resolved = await service.resolveSessionModel('codex', { requestedModel: 'gpt-5.5' });

  assert.equal(resolved.model, 'gpt-5.5');
  assert.equal(resolved.sessionId, null);
  assert.equal(resolved.source, 'session');
});

test('resolveSessionModel falls back to the provider adapter default', async () => {
  const { service } = createTestService();

  const resolved = await service.resolveSessionModel('codex');

  assert.equal(resolved.model, 'codex-default');
  assert.equal(resolved.source, 'default');
});

test('resolveResumeModel prefers the recorded session model over the requested one', async () => {
  const { service } = createTestService({
    sessions: createSessionStore({ 'session-456': 'composer-2' }),
  });

  const model = await service.resolveResumeModel('cursor', 'session-456', 'composer-2-fast');
  assert.equal(model, 'composer-2');
});

test('resolveResumeModel never consults provider-global state', async () => {
  let providerLookups = 0;
  const { service } = createTestService({
    sessions: createSessionStore({ 'session-456': null }),
    activeModel: () => {
      providerLookups += 1;
      return 'global-config-model';
    },
  });

  const model = await service.resolveResumeModel('codex', 'session-456', 'gpt-5.5');

  assert.equal(model, 'gpt-5.5');
  assert.equal(providerLookups, 0);
});

/**
 * The picker shows exactly `CODEX_PREDEFINED_MODELS`, so that curation is a
 * claim about what the packaged CLI can run. The bundled catalog cannot judge
 * it: it still advertises retired slugs (gpt-5.5, gpt-5.2). Only a refresh
 * against the signed-in account narrows the catalog to the supported set, so
 * this case reads that refresh and compares it to the curated list.
 */
test('the predefined Codex catalog equals the packaged CLI account catalog', async (t) => {
  let launcher: string;
  try {
    launcher = createRequire(import.meta.url).resolve('@openai/codex/bin/codex.js');
  } catch {
    t.skip('the packaged @openai/codex launcher is not installed');
    return;
  }

  // The refresh needs an account auth; an empty CODEX_HOME only yields the
  // bundled catalog. Copy just `auth.json` so the host's config.toml cannot
  // steer the reading, and skip when there is no account to ask.
  const hostAuthPath = path.join(os.homedir(), '.codex', 'auth.json');
  const codexHome = await mkdtemp(path.join(os.tmpdir(), 'codex-catalog-'));
  try {
    try {
      await copyFile(hostAuthPath, path.join(codexHome, 'auth.json'));
    } catch {
      t.skip('no Codex account auth is available to refresh the model catalog');
      return;
    }

    type Catalog = { models: Array<{ slug: string; visibility: string }> };
    const readCatalog = (args: string[]): Catalog | null => {
      const result = spawnSync(process.execPath, [launcher, 'debug', ...args], {
        encoding: 'utf8',
        timeout: 30_000,
        // The refreshed catalog is ~310 KiB of JSON; the 1 MiB default is too close.
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, CODEX_HOME: codexHome },
      });
      if (result.error || result.status !== 0) {
        return null;
      }
      return JSON.parse(result.stdout) as Catalog;
    };
    const visibleSlugs = (catalog: Catalog): string[] => (
      catalog.models
        .filter((model) => model.visibility === 'list')
        .map((model) => model.slug)
        .sort()
    );

    const refreshed = readCatalog(['models']);
    if (!refreshed) {
      t.skip('the packaged CLI could not dump its model catalog');
      return;
    }
    // A failed refresh silently falls back to the bundled catalog, which still
    // lists the retired slugs. That reading says nothing about the account's
    // supported set, so it must not be asserted against the curated one.
    const bundled = readCatalog(['models', '--bundled']);
    const visible = visibleSlugs(refreshed);
    if (!bundled || visible.join(',') === visibleSlugs(bundled).join(',')) {
      t.skip('the packaged CLI could not refresh the account model catalog');
      return;
    }

    const offered = CODEX_PREDEFINED_MODELS.OPTIONS.map((option) => option.value).sort();
    console.log(`codex-catalog OPTIONS=${offered.join(',')} visible=${visible.join(',')}`);
    assert.deepEqual(offered, visible);
  } finally {
    await rm(codexHome, { recursive: true, force: true });
  }
});

/**
 * A three-entry `model/list` reply: one hidden, one `isDefault`, and different
 * effort sets. The adapter under test never spawns a CLI — the lister is
 * injected — so these cases read the mapping, cache and fallback logic itself.
 */
const LIVE_DESCRIPTORS: CodexModelDescriptor[] = [
  {
    id: 'codex-live-default',
    displayName: 'Codex Live Default',
    description: 'The default live model.',
    hidden: false,
    isDefault: true,
    defaultReasoningEffort: 'high',
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
  },
  {
    id: 'codex-live-fast',
    displayName: 'Codex Live Fast',
    description: 'A fast live model.',
    hidden: false,
    isDefault: false,
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'minimal' }],
  },
  {
    id: 'codex-live-hidden',
    displayName: 'Codex Live Hidden',
    hidden: true,
    isDefault: false,
    defaultReasoningEffort: 'low',
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
  },
];

const COUNTING_LISTER = (descriptors: () => CodexModelDescriptor[] | null) => {
  let calls = 0;
  return {
    calls: () => calls,
    listModels: async () => {
      calls += 1;
      return descriptors();
    },
  };
};

test('the Codex adapter maps the live model/list reply onto the picker contract', async () => {
  const lister = COUNTING_LISTER(() => LIVE_DESCRIPTORS);
  const adapter = new CodexProviderModels({ listModels: lister.listModels, now: () => 0 });

  const catalog = await adapter.getSupportedModels();

  assert.equal(lister.calls(), 1);
  assert.equal(adapter.lastCatalogSource(), 'live');
  assert.deepEqual(catalog, {
    OPTIONS: [
      {
        value: 'codex-live-default',
        label: 'Codex Live Default',
        description: 'The default live model.',
        effort: {
          default: 'high',
          values: [{ value: 'low' }, { value: 'high' }],
        },
      },
      {
        value: 'codex-live-fast',
        label: 'Codex Live Fast',
        description: 'A fast live model.',
        effort: {
          default: 'low',
          values: [{ value: 'low' }, { value: 'minimal' }],
        },
      },
    ],
    DEFAULT: 'codex-live-default',
  });
  console.log(`codex-live mapped=${JSON.stringify(catalog.OPTIONS.map((option) => option.value))} DEFAULT=${catalog.DEFAULT} source=${adapter.lastCatalogSource()}`);
});

test('the Codex adapter caches a live catalog for its TTL and serves it as cache', async () => {
  const lister = COUNTING_LISTER(() => LIVE_DESCRIPTORS);
  let clock = 1_000;
  const adapter = new CodexProviderModels({ listModels: lister.listModels, now: () => clock });

  await adapter.getSupportedModels();
  await adapter.getSupportedModels();
  assert.equal(lister.calls(), 1, 'a second read inside the TTL must not call the lister');
  assert.equal(adapter.lastCatalogSource(), 'cache');

  clock += 5 * 60_000;
  await adapter.getSupportedModels();
  assert.equal(lister.calls(), 2, 'a read past the 5-minute TTL must refresh');
  assert.equal(adapter.lastCatalogSource(), 'live');
  console.log(`codex-ttl calls=${lister.calls()} source=${adapter.lastCatalogSource()}`);
});

test('concurrent cold Codex reads single-flight into one lister call', async () => {
  let calls = 0;
  let release: (descriptors: CodexModelDescriptor[]) => void = () => {};
  const gate = new Promise<CodexModelDescriptor[]>((resolve) => {
    release = resolve;
  });
  const adapter = new CodexProviderModels({
    listModels: async () => {
      calls += 1;
      return gate;
    },
    now: () => 0,
  });

  const first = adapter.getSupportedModels();
  const second = adapter.getSupportedModels();
  release(LIVE_DESCRIPTORS);

  const [firstCatalog, secondCatalog] = await Promise.all([first, second]);
  assert.equal(calls, 1, 'two concurrent cold reads must share one lister call');
  assert.deepEqual(firstCatalog, secondCatalog);
  console.log(`codex-single-flight calls=${calls}`);
});

test('the Codex adapter falls back to the static catalog and remembers the failure for 30s', async () => {
  const lister = COUNTING_LISTER(() => {
    throw new Error('spawn failed');
  });
  let clock = 10_000;
  const adapter = new CodexProviderModels({ listModels: lister.listModels, now: () => clock });

  assert.deepEqual(await adapter.getSupportedModels(), CODEX_PREDEFINED_MODELS);
  assert.equal(adapter.lastCatalogSource(), 'fallback');

  clock += 29_999;
  assert.deepEqual(await adapter.getSupportedModels(), CODEX_PREDEFINED_MODELS);
  assert.equal(lister.calls(), 1, 'a failure inside the 30s window must not retry');
  assert.equal(adapter.lastCatalogSource(), 'fallback');

  clock += 2;
  assert.deepEqual(await adapter.getSupportedModels(), CODEX_PREDEFINED_MODELS);
  assert.equal(lister.calls(), 2, 'a failure past the 30s window must retry');
  console.log(`codex-fallback calls=${lister.calls()} source=${adapter.lastCatalogSource()}`);
});

test('an empty live catalog is treated as a failed discovery', async () => {
  const lister = COUNTING_LISTER(() => []);
  const adapter = new CodexProviderModels({ listModels: lister.listModels, now: () => 0 });

  assert.deepEqual(await adapter.getSupportedModels(), CODEX_PREDEFINED_MODELS);
  assert.equal(adapter.lastCatalogSource(), 'fallback');
  assert.equal(lister.calls(), 1);
});

test('the service merges custom rows over a live-discovered catalog, leaving predefined rows immutable', async () => {
  const adapter = new CodexProviderModels({
    listModels: async () => LIVE_DESCRIPTORS,
    now: () => 0,
  });
  const catalog = createCatalogStore();
  const service = createProviderModelsService({
    catalog,
    sessions: createSessionStore(),
    resolveProvider: () => ({ models: adapter }),
  });

  await service.createCustomModel('codex', { model: 'My Live Model', id: 'my-live-model' });
  const models = await service.getProviderModels('codex');

  assert.deepEqual(models.OPTIONS.map((option) => option.value), [
    'codex-live-default',
    'codex-live-fast',
    'my-live-model',
  ]);
  assert.equal(models.DEFAULT, 'codex-live-default');
  assert.equal(models.OPTIONS[0].isCustom, false);
  assert.equal(models.OPTIONS[0].recordId, undefined);
  assert.equal(models.OPTIONS.at(-1)?.isCustom, true);

  // A built-in option has no SQLite row, so the edit path has nothing to read;
  // and its id cannot be claimed by a custom row either.
  await assert.rejects(
    () => service.updateCustomModel('codex', 999, { model: 'Renamed', id: 'renamed' }),
    (error) => error instanceof AppError && error.code === 'MODEL_NOT_FOUND',
  );
  await assert.rejects(
    () => service.createCustomModel('codex', { model: 'Shadow', id: 'codex-live-default' }),
    (error) => error instanceof AppError && error.code === 'MODEL_ID_ALREADY_EXISTS',
  );
  console.log(`codex-merge ids=${JSON.stringify(models.OPTIONS.map((option) => option.value))} custom=${JSON.stringify(catalog.rows.get('codex')?.map((row) => row.modelId))}`);
});

test('a resident-only provider refuses custom model create/duplicate/update and ignores legacy rows', async () => {
  const { service, catalog } = createTestService();
  // A row persisted before the A decision: the library still has it, but the
  // provider's runtime cannot select it, so the picker must not merge it.
  const legacy = catalog.createCustomProviderModel('agy', {
    id: 'v41',
    model: 'V4.1 Flash',
    config: null,
  });

  const models = await service.getProviderModels('agy');
  assert.deepEqual(models.OPTIONS.map((option) => option.value), ['agy-default']);
  assert.equal(models.DEFAULT, 'agy-default', 'the built-in default survives the filtered legacy row');

  const rejected = (error: unknown): boolean => error instanceof AppError
    && error.code === 'MODEL_CUSTOM_UNSUPPORTED'
    && error.statusCode === 409;

  await assert.rejects(
    () => service.createCustomModel('agy', { model: 'Another', id: 'another' }),
    rejected,
  );
  await assert.rejects(
    () => service.duplicateCustomModel('agy', legacy.recordId, { model: 'Copy', id: 'copy' }),
    rejected,
  );
  await assert.rejects(
    () => service.updateCustomModel('agy', legacy.recordId, { model: 'Renamed', id: 'renamed' }),
    rejected,
  );
  assert.equal(catalog.rows.get('agy')?.length, 1, 'no write may reach the catalog');
  assert.equal(catalog.rows.get('agy')?.[0]?.modelId, 'v41');

  // The refusal is the provider's own declaration, not a global switch: the
  // same service still creates custom rows for a provider that supports them.
  const claude = await service.createCustomModel('claude', { model: 'Still Allowed', id: 'still-allowed' });
  assert.equal(claude.model.isCustom, true);
  assert.ok(claude.models.OPTIONS.some((option) => option.value === 'still-allowed'));

  // Deleting a legacy row is the cleanup path and stays available.
  await service.deleteCustomModel('agy', legacy.recordId);
  assert.equal(catalog.rows.get('agy')?.length, 0);

  console.log(`agy-custom-refusal options=${JSON.stringify(models.OPTIONS.map((option) => option.value))} legacyIgnored=1`);
});
