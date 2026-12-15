/**
 * Provider launch metadata and conversation search are provider-owned strategies.
 *
 * THE CLAIM. Two shared call sites used to choose a provider's behaviour by its
 * id: the session-creation route wrote the agy `service_profile_id` binding only
 * for `provider === 'agy'`, and the conversation-search service picked
 * Claude/Codex/agy transcript parsers with an if-ladder over `session.provider`.
 * Both decisions now live in a registry of capabilities, so the shared caller
 * validates common input, authorizes the session and aggregates results without
 * naming a provider.
 *
 * WHAT THIS FILE PINS, ARM BY ARM:
 *
 *   (a) launch metadata resolves by registered capability: agy's strategy writes
 *       the (model, service profile) pair on the row and reads it back; a
 *       selection missing either half writes nothing;
 *   (b) the launch negative control is capability selection, not row presence:
 *       a stray `service_profile_id` already on a Claude row is still read as
 *       "no recorded profile", and a bind for Claude never overwrites it;
 *   (c) the session-creation ROUTE persists agy's binding through that
 *       capability (HTTP 201 → row carries the selection), while the same route
 *       called for a provider without the capability leaves the column NULL even
 *       when the client sends a `serviceProfileId`;
 *   (d) conversation search resolves native parsers by registered capability:
 *       one real transcript per provider is parsed by that provider's parser, and
 *       a provider with no registered parser is explicit — its row is not
 *       searchable and no neighboring parser reads its file;
 *   (e) the shipped shared callers contain no provider-name branch for these
 *       behaviours (a source reading, with the scanner's own positive and
 *       negative controls, so a broken regex cannot pass vacuously).
 *
 * DSH owner authorization is untouched by this task: `searchConversations`
 * still drops DSH rows the caller does not own, and the route still refuses a
 * DSH session it cannot attribute.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/provider-launch-search-owner.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import express, { type NextFunction, type Request, type Response } from 'express';

import type { IProvider } from '@/shared/interfaces.js';
import type { ProviderModelOption } from '@/shared/types.js';

// Provider construction reaches modules that resolve their environment at load,
// so the environment is set before the aliased imports below are evaluated —
// the same ordering the sibling provider criteria use.
process.env.JWT_SECRET ??= 'provider-launch-search-owner-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { closeConnection, initializeDatabase, sessionProfileBindingDb, sessionsDb } = await import(
  '@/modules/database/index.js'
);
const {
  bindProviderLaunchMetadata,
  recordedServiceProfileId,
  resolveProviderLaunchMetadata,
} = await import('@/modules/providers/services/resident-launch-options.service.js');
const {
  isSearchableProvider,
  resolveProviderConversationSearch,
  searchConversations,
} = await import('@/modules/providers/services/sessions/session-conversations-search.service.js');
const { normalizeComparablePath } = await import(
  '@/modules/providers/services/sessions/session-conversations-search-ripgrep.js'
);
const { default: providerRouter } = await import('@/modules/providers/provider.routes.js');
const { installProviderRegistryPort } = await import('@/shared/ports/provider-registry.port.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');

const SEARCH_PROVIDERS = ['claude', 'codex', 'agy'] as const;
const NEEDLE = 'zebrafinch-launch-search-needle';
const TRANSCRIPT_INSTANT = '2026-10-15T14:30:05.049Z';

/** A provider id with a registered launch-metadata strategy, and ones without. */
const UNSUPPORTED_PROVIDERS = ['claude', 'codex', 'dsh', 'opencode'] as const;

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'provider-launch-search-owner-db-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/**
 * A provider whose only exercised facet is the model catalog the session route
 * validates a selection against. The capability table the route reads is keyed
 * by provider id, not by this object, which is exactly what arm (c) measures.
 */
function createFakeProvider(id: 'agy' | 'claude', models: ProviderModelOption[]): IProvider {
  return {
    id,
    models: {
      async getSupportedModels() {
        return { OPTIONS: models, DEFAULT: models[0]?.value ?? '' };
      },
      async getCurrentActiveModel() {
        return { model: models[0]?.value ?? null };
      },
    },
  } as unknown as IProvider;
}

async function withProviderServer(
  providers: Record<string, IProvider>,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  await withIsolatedDatabase(async () => {
    installProviderRegistryPort({
      listProviders: () => Object.values(providers),
      resolveProvider: (id: string) => {
        const provider = providers[id];
        if (provider === undefined) {
          throw new Error(`Unsupported provider "${id}".`);
        }
        return provider;
      },
    });

    const app = express().use(express.json()).use('/api/providers', providerRouter);
    app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const statusCode = (error as { statusCode?: number }).statusCode ?? 500;
      const code = (error as { code?: string }).code ?? 'INTERNAL_ERROR';
      res.status(statusCode).json({ success: false, error: { code } });
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');

    try {
      const address = server.address() as AddressInfo;
      await run(`http://127.0.0.1:${address.port}`);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });
}

type CreatedSession = { sessionId: string; provider: string };

async function postSession(baseUrl: string, body: Record<string, unknown>): Promise<CreatedSession> {
  const response = await fetch(`${baseUrl}/api/providers/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json() as { data?: CreatedSession };
  assert.equal(response.status, 201, `session creation must answer 201, got ${response.status}`);
  assert.ok(payload.data?.sessionId, 'the response must carry the minted session id');
  return payload.data;
}

// ---------------------------------------------------------------------------
// (a) + (b) launch metadata: capability positive and negative controls
// ---------------------------------------------------------------------------

test('launch metadata resolves by registered capability, not by provider id', async () => {
  await withIsolatedDatabase(async () => {
    assert.ok(resolveProviderLaunchMetadata('agy'), 'agy registers a launch-metadata strategy');
    for (const providerId of UNSUPPORTED_PROVIDERS) {
      assert.equal(
        resolveProviderLaunchMetadata(providerId),
        undefined,
        `${providerId} must not pretend to have a launch-metadata strategy`,
      );
    }

    // Positive: the agy strategy persists the selection the route handed it and
    // the restore read answers the same pair from the row.
    sessionsDb.createSession('agy-launch-binding', 'agy', '/workspace/provider-launch-search');
    bindProviderLaunchMetadata('agy', 'agy-launch-binding', {
      model: 'v4.1flash',
      serviceProfileId: 'gateway-a',
    });
    const agyRow = sessionProfileBindingDb.read('agy-launch-binding');
    assert.equal(agyRow?.provider, 'agy');
    assert.equal(agyRow?.model, 'v4.1flash', 'the capability records the model half of the offer');
    assert.equal(agyRow?.service_profile_id, 'gateway-a', 'the capability records the profile half');
    assert.equal(recordedServiceProfileId('agy', 'agy-launch-binding'), 'gateway-a');

    // Negative: a partial selection is not a restorable identity — no write.
    sessionsDb.createSession('agy-partial-binding', 'agy', '/workspace/provider-launch-search');
    bindProviderLaunchMetadata('agy', 'agy-partial-binding', { serviceProfileId: 'gateway-a' });
    assert.equal(
      sessionProfileBindingDb.read('agy-partial-binding')?.service_profile_id,
      null,
      'a profile without a model must not be persisted as a binding',
    );
    bindProviderLaunchMetadata('agy', 'agy-partial-binding', { model: 'v4.1flash' });
    assert.equal(
      sessionProfileBindingDb.read('agy-partial-binding')?.model,
      null,
      'a model without a profile must not be persisted as a binding',
    );

    // Negative control: the read is capability selection, not "does the row
    // happen to carry the column". A stray value on a provider with no strategy
    // is still reported as absent, and that provider cannot write one either.
    sessionsDb.createSession('claude-stray-binding', 'claude', '/workspace/provider-launch-search');
    assert.equal(
      sessionProfileBindingDb.write('claude-stray-binding', {
        model: 'claude-test',
        serviceProfileId: 'gateway-a',
      }),
      true,
      'the fixture seeds the stray column value it is about to disprove',
    );
    assert.equal(
      recordedServiceProfileId('claude', 'claude-stray-binding'),
      null,
      'a provider without a strategy reports no recorded profile even when the row carries one',
    );
    bindProviderLaunchMetadata('claude', 'claude-stray-binding', {
      model: 'claude-test',
      serviceProfileId: 'gateway-b',
    });
    assert.equal(
      sessionProfileBindingDb.read('claude-stray-binding')?.service_profile_id,
      'gateway-a',
      'a provider without a strategy never writes the binding column',
    );
  });
});

// ---------------------------------------------------------------------------
// (c) the session-creation route persists through the capability
// ---------------------------------------------------------------------------

test('session creation persists launch metadata through the capability only', async () => {
  const agyModels: ProviderModelOption[] = [{ value: 'gemini-test', label: 'Gemini Test' }];
  const claudeModels: ProviderModelOption[] = [{ value: 'claude-test', label: 'Claude Test' }];
  await withProviderServer(
    {
      agy: createFakeProvider('agy', agyModels),
      claude: createFakeProvider('claude', claudeModels),
    },
    async (baseUrl) => {
      const agySession = await postSession(baseUrl, {
        provider: 'agy',
        projectPath: '/workspace/provider-launch-search-route',
        model: 'gemini-test',
        serviceProfileId: 'google-official',
      });
      const agyRow = sessionProfileBindingDb.read(agySession.sessionId);
      assert.equal(agyRow?.provider, 'agy');
      assert.equal(agyRow?.model, 'gemini-test');
      assert.equal(
        agyRow?.service_profile_id,
        'google-official',
        'the route lets agy\'s capability persist the profile the selection named',
      );

      // The same route, a provider with no launch-metadata capability, and a
      // client that still sends the field: nothing may be written.
      const claudeSession = await postSession(baseUrl, {
        provider: 'claude',
        projectPath: '/workspace/provider-launch-search-route',
        model: 'claude-test',
        serviceProfileId: 'not-a-claude-profile',
      });
      assert.equal(claudeSession.provider, 'claude');
      const claudeRow = sessionProfileBindingDb.read(claudeSession.sessionId);
      assert.equal(
        claudeRow?.service_profile_id,
        null,
        'without a capability a client-supplied serviceProfileId must not reach the row',
      );
    },
  );
});

// ---------------------------------------------------------------------------
// (d) conversation-search parsers resolve by registered capability
// ---------------------------------------------------------------------------

function claudeTranscript(sessionId: string): string[] {
  return [
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: `please find the ${NEEDLE} sample` },
      uuid: 'claude-prompt-1',
      timestamp: TRANSCRIPT_INSTANT,
      sessionId,
    }),
  ];
}

function codexTranscript(): string[] {
  return [
    JSON.stringify({
      type: 'event_msg',
      payload: { type: 'user_message', message: `please find the ${NEEDLE} sample` },
    }),
  ];
}

function agyTranscript(): string[] {
  return [
    JSON.stringify({
      type: 'USER_INPUT',
      content: `<USER_REQUEST>please find the ${NEEDLE} sample</USER_REQUEST>`,
      created_at: TRANSCRIPT_INSTANT,
    }),
  ];
}

test('conversation search parses each provider through its registered capability', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'provider-launch-search-corpus-'));
  const transcriptPath = (name: string): string => path.join(directory, `${name}.jsonl`);
  const writeTranscript = async (name: string, rows: string[]): Promise<string> => {
    const target = transcriptPath(name);
    await writeFile(target, `${rows.join('\n')}\n`, 'utf8');
    return target;
  };

  try {
    await withIsolatedDatabase(async () => {
      const claudeSessionId = 'claude-launch-search';
      const codexSessionId = 'codex-launch-search';
      const agySessionId = 'agy-launch-search';
      const unsupportedSessionId = 'opencode-launch-search';
      const created = '2026-10-15T14:30:05.049Z';

      sessionsDb.createSession(
        claudeSessionId,
        'claude',
        '/workspace/provider-launch-search',
        'Claude search',
        created,
        created,
        await writeTranscript(claudeSessionId, claudeTranscript(claudeSessionId)),
      );
      sessionsDb.createSession(
        codexSessionId,
        'codex',
        '/workspace/provider-launch-search',
        'Codex search',
        created,
        created,
        await writeTranscript(codexSessionId, codexTranscript()),
      );
      sessionsDb.createSession(
        agySessionId,
        'agy',
        '/workspace/provider-launch-search',
        'Agy search',
        created,
        created,
        await writeTranscript(agySessionId, agyTranscript()),
      );
      // A provider with no native parser still has a transcript containing the
      // needle: the scan must not read it with a neighboring parser.
      sessionsDb.createSession(
        unsupportedSessionId,
        'opencode',
        '/workspace/provider-launch-search',
        'OpenCode search',
        created,
        created,
        await writeTranscript(unsupportedSessionId, claudeTranscript(unsupportedSessionId)),
      );

      for (const providerId of SEARCH_PROVIDERS) {
        const capability = resolveProviderConversationSearch(providerId);
        assert.ok(capability, `${providerId} must register a conversation-search capability`);
        assert.equal(capability.provider, providerId, 'the capability owns the id it is keyed by');
        assert.equal(isSearchableProvider(providerId), true);
      }
      assert.equal(
        resolveProviderConversationSearch('opencode'),
        undefined,
        'an unsupported provider has no parser rather than borrowing one',
      );
      assert.equal(isSearchableProvider('opencode'), false);

      const { results, totalMatches } = await searchConversations(NEEDLE, 50, null, null, null, {
        // Every candidate file "matches": the parsers, not ripgrep, decide what
        // the conversation says, so this arm stays deterministic on any host.
        scanFiles: async (_pattern, filePaths) =>
          new Set(filePaths.map((filePath) => normalizeComparablePath(filePath))),
      });

      const parsedProviders = results
        .flatMap((project) => project.sessions)
        .map((session) => session.provider)
        .sort();
      assert.deepEqual(
        parsedProviders,
        [...SEARCH_PROVIDERS].sort(),
        'each registered provider parser answers for its own transcript',
      );
      assert.equal(totalMatches, 3, 'the unsupported provider contributes no match');

      const parsedSessionIds = results.flatMap((project) => project.sessions).map((session) => session.sessionId);
      assert.equal(
        parsedSessionIds.includes(unsupportedSessionId),
        false,
        'a provider without a registered parser is never searched',
      );
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// (e) the shipped shared callers contain no provider-name branch
// ---------------------------------------------------------------------------

/** Comparisons of a provider value against a registered provider's literal id. */
function providerNameBranches(text: string): string[] {
  const alternation = SEARCH_PROVIDERS.join('|');
  const right = new RegExp(`(?:===|!==)\\s*['"](?:${alternation})['"]`, 'g');
  const left = new RegExp(`['"](?:${alternation})['"]\\s*(?:===|!==)`, 'g');
  return [...text.matchAll(right), ...text.matchAll(left)].map((match) => match[0]);
}

test('shared callers delegate these behaviours without a provider-name branch', () => {
  // The scanner's own controls: it sees both comparison directions, and it does
  // not blur a provider literal into an unrelated id.
  assert.equal(providerNameBranches("if (provider === 'agy') {}").length, 1);
  assert.equal(providerNameBranches("if ('codex' !== row.provider) {}").length, 1);
  assert.deepEqual(providerNameBranches("if (session.provider !== 'dsh') {}"), []);

  const sharedCallers = [
    'server/modules/providers/provider.routes.ts',
    'server/modules/providers/services/resident-launch-options.service.ts',
    'server/modules/providers/services/sessions/session-conversations-search.service.ts',
  ];
  for (const relativePath of sharedCallers) {
    const text = fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
    assert.deepEqual(
      providerNameBranches(text),
      [],
      `${relativePath} must select launch metadata / search parsers through the capability registry`,
    );
  }

  // And the delegation is present, not merely the branch removed.
  const read = (relativePath: string): string => fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
  assert.match(read('server/modules/providers/provider.routes.ts'), /bindProviderLaunchMetadata\(/);
  assert.match(
    read('server/modules/providers/services/resident-launch-options.service.ts'),
    /resolveProviderLaunchMetadata\(/,
  );
  assert.match(
    read('server/modules/providers/services/sessions/session-conversations-search.service.ts'),
    /resolveProviderConversationSearch\(/,
  );
});
