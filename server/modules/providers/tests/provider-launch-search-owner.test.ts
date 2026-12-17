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
 * WHY A CHILD PROBE. The goal's criterion runs this file as a bare
 * `npx tsx --test <file>` from the repository root, where the root tsconfig maps
 * the alias to `src/*`. This file's production imports name server modules, so
 * evaluating them under the root mapping dies with `ERR_MODULE_NOT_FOUND` before
 * a single test registers. The module body therefore names no aliased value at
 * evaluation time: the parent (which the bare command runs) spawns this same
 * file as a child under `server/tsconfig.json`, the child drives the real
 * database / route / search behaviour and prints one JSON reading, and the
 * parent asserts that reading at full strength. Arm (e) is a source reading and
 * stays in the parent. The four test names are unchanged.
 *
 * Run directly (the goal criterion):
 *   npx tsx --test server/modules/providers/tests/provider-launch-search-owner.test.ts
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import express, { type NextFunction, type Request, type Response } from 'express';

// Type-only aliases are erased by the TypeScript transform, so the bare command
// never has to resolve an aliased value at module evaluation time.
type IProvider = import('@/shared/interfaces.js').IProvider;
type ProviderModelOption = import('@/shared/types.js').ProviderModelOption;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const THIS_FILE = fileURLToPath(import.meta.url);

const SEARCH_PROVIDERS = ['claude', 'codex', 'agy'] as const;
const NEEDLE = 'zebrafinch-launch-search-needle';
const TRANSCRIPT_INSTANT = '2026-10-15T14:30:05.049Z';

/** A provider id with a registered launch-metadata strategy, and ones without. */
const UNSUPPORTED_PROVIDERS = ['claude', 'codex', 'dsh', 'opencode'] as const;

/** Set only in the child probe; the parent never registers tests in that mode. */
const PROBE_ENV_VAR = 'PROBE_VAR';
const PROBE_MARKER = 'PROBE_JSON:';

/** One session row's launch-metadata binding columns, as read back from the DB. */
interface BindingRowReading {
  provider: string | null;
  model: string | null;
  service_profile_id: string | null;
}

/** Everything the child drives and the parent asserts, one field per reading. */
interface ProbeReadings {
  launchMetadata: {
    agyRegistered: boolean;
    unsupportedRegistered: Record<string, boolean>;
    boundRow: BindingRowReading | null;
    recordedProfile: string | null;
    partialProfileOnlyServiceProfileId: string | null;
    partialModelOnlyModel: string | null;
    claudeStraySeedWrite: boolean;
    claudeRecordedProfile: string | null;
    claudeStrayAfterBind: string | null;
  };
  route: {
    agyStatus: number;
    agySessionId: string | null;
    agySessionProvider: string | null;
    agyRow: BindingRowReading | null;
    claudeStatus: number;
    claudeSessionId: string | null;
    claudeSessionProvider: string | null;
    claudeRowServiceProfileId: string | null;
  };
  search: {
    providers: Array<{
      id: string;
      hasCapability: boolean;
      capabilityProvider: string | null;
      isSearchable: boolean;
    }>;
    opencodeHasCapability: boolean;
    opencodeSearchable: boolean;
    parsedProviders: string[];
    totalMatches: number;
    parsedSessionIds: string[];
    unsupportedSessionId: string;
  };
}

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

/**
 * Drives arms (a)-(d) against the real server modules and returns their
 * readings. Runs only in the child process, which is started under
 * `server/tsconfig.json`; the aliased value imports below therefore resolve to
 * the server tree rather than the root `src/*` mapping.
 */
async function runProbe(): Promise<ProbeReadings> {
  // Provider construction reaches modules that resolve their environment at load,
  // so the environment is set before the aliased imports below are evaluated —
  // the same ordering the sibling provider criteria use.
  process.env.JWT_SECRET ??= 'provider-launch-search-owner-test-secret';
  delete process.env.VITE_IS_PLATFORM;

  const { closeConnection, initializeDatabase, sessionProfileBindingDb, sessionsDb } = await import('@/modules/database/index.js');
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
  const { normalizeComparablePath } = await import('@/modules/providers/services/sessions/session-conversations-search-ripgrep.js');
  const { default: providerRouter } = await import('@/modules/providers/provider.routes.js');
  // The registry installs the shared port at module evaluation. The launch and
  // search arms below read provider-owned facets through that port (the task's
  // single registration surface), so it must be installed before they run.
  const { providerRegistry } = await import('@/modules/providers/index.js');
  const { installProviderRegistryPort } = await import('@/shared/ports/provider-registry.port.js');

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
   * validates a selection against. The provider-owned facets (launch metadata,
   * conversation search) come from the REAL provider object under the same id,
   * because the route and the search engine now read them there — the fake only
   * replaces the catalog.
   */
  function createFakeProvider(id: 'agy' | 'claude', models: ProviderModelOption[]): IProvider {
    const real = providerRegistry.resolveProvider(id);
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
      launchMetadata: real.launchMetadata,
      conversationSearch: real.conversationSearch,
    } as unknown as IProvider;
  }

  async function withProviderServer(
    providers: Record<string, IProvider>,
    run: (baseUrl: string) => Promise<void>,
  ): Promise<void> {
    try {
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
    } finally {
      // The route arm installs a catalog-only registry; the search arm that
      // follows reads the real providers' own facets, so restore the real port.
      installProviderRegistryPort(providerRegistry);
    }
  }

  type CreatedSession = { sessionId: string; provider: string };

  async function postSession(
    baseUrl: string,
    body: Record<string, unknown>,
  ): Promise<{ status: number; data: CreatedSession | undefined }> {
    const response = await fetch(`${baseUrl}/api/providers/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json() as { data?: CreatedSession };
    return { status: response.status, data: payload.data };
  }

  const readBinding = (sessionId: string | null | undefined): BindingRowReading | null => {
    if (!sessionId) {
      return null;
    }
    const row = sessionProfileBindingDb.read(sessionId);
    return row
      ? {
        provider: row.provider,
        model: row.model,
        service_profile_id: row.service_profile_id,
      }
      : null;
  };

  // -------------------------------------------------------------------------
  // (a) + (b) launch metadata: capability positive and negative controls
  // -------------------------------------------------------------------------

  let launchMetadata!: ProbeReadings['launchMetadata'];
  await withIsolatedDatabase(async () => {
    sessionsDb.createSession('agy-launch-binding', 'agy', '/workspace/provider-launch-search');
    bindProviderLaunchMetadata('agy', 'agy-launch-binding', {
      model: 'v4.1flash',
      serviceProfileId: 'gateway-a',
    });

    // Negative: a partial selection is not a restorable identity — no write.
    sessionsDb.createSession('agy-partial-binding', 'agy', '/workspace/provider-launch-search');
    bindProviderLaunchMetadata('agy', 'agy-partial-binding', { serviceProfileId: 'gateway-a' });
    const partialProfileOnlyServiceProfileId =
      sessionProfileBindingDb.read('agy-partial-binding')?.service_profile_id ?? null;
    bindProviderLaunchMetadata('agy', 'agy-partial-binding', { model: 'v4.1flash' });
    const partialModelOnlyModel = sessionProfileBindingDb.read('agy-partial-binding')?.model ?? null;

    // Negative control: the read is capability selection, not "does the row
    // happen to carry the column". A stray value on a provider with no strategy
    // is still reported as absent, and that provider cannot write one either.
    sessionsDb.createSession('claude-stray-binding', 'claude', '/workspace/provider-launch-search');
    const claudeStraySeedWrite = sessionProfileBindingDb.write('claude-stray-binding', {
      model: 'claude-test',
      serviceProfileId: 'gateway-a',
    });
    const claudeRecordedProfile = recordedServiceProfileId('claude', 'claude-stray-binding');
    bindProviderLaunchMetadata('claude', 'claude-stray-binding', {
      model: 'claude-test',
      serviceProfileId: 'gateway-b',
    });
    const claudeStrayAfterBind =
      sessionProfileBindingDb.read('claude-stray-binding')?.service_profile_id ?? null;

    launchMetadata = {
      agyRegistered: resolveProviderLaunchMetadata('agy') !== undefined,
      unsupportedRegistered: Object.fromEntries(
        UNSUPPORTED_PROVIDERS.map((providerId) => [
          providerId,
          resolveProviderLaunchMetadata(providerId) !== undefined,
        ]),
      ),
      boundRow: readBinding('agy-launch-binding'),
      recordedProfile: recordedServiceProfileId('agy', 'agy-launch-binding'),
      partialProfileOnlyServiceProfileId,
      partialModelOnlyModel,
      claudeStraySeedWrite,
      claudeRecordedProfile,
      claudeStrayAfterBind,
    };
  });

  // -------------------------------------------------------------------------
  // (c) the session-creation route persists through the capability
  // -------------------------------------------------------------------------

  let route!: ProbeReadings['route'];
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
      const agyRow = readBinding(agySession.data?.sessionId);

      // The same route, a provider with no launch-metadata capability, and a
      // client that still sends the field: nothing may be written.
      const claudeSession = await postSession(baseUrl, {
        provider: 'claude',
        projectPath: '/workspace/provider-launch-search-route',
        model: 'claude-test',
        serviceProfileId: 'not-a-claude-profile',
      });
      const claudeRow = readBinding(claudeSession.data?.sessionId);

      route = {
        agyStatus: agySession.status,
        agySessionId: agySession.data?.sessionId ?? null,
        agySessionProvider: agySession.data?.provider ?? null,
        agyRow,
        claudeStatus: claudeSession.status,
        claudeSessionId: claudeSession.data?.sessionId ?? null,
        claudeSessionProvider: claudeSession.data?.provider ?? null,
        claudeRowServiceProfileId: claudeRow?.service_profile_id ?? null,
      };
    },
  );

  // -------------------------------------------------------------------------
  // (d) conversation-search parsers resolve by registered capability
  // -------------------------------------------------------------------------

  let search!: ProbeReadings['search'];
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
      const parsedSessionIds = results
        .flatMap((project) => project.sessions)
        .map((session) => session.sessionId);

      search = {
        providers: SEARCH_PROVIDERS.map((providerId) => {
          const capability = resolveProviderConversationSearch(providerId);
          return {
            id: providerId,
            hasCapability: capability !== undefined,
            capabilityProvider: capability?.provider ?? null,
            isSearchable: isSearchableProvider(providerId),
          };
        }),
        opencodeHasCapability: resolveProviderConversationSearch('opencode') !== undefined,
        opencodeSearchable: isSearchableProvider('opencode'),
        parsedProviders,
        totalMatches,
        parsedSessionIds,
        unsupportedSessionId,
      };
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  return { launchMetadata, route, search };
}

/** Spawns this file under the server tsconfig and parses the child's JSON reading. */
function collectProbeReadings(): Promise<ProbeReadings> {
  const tsxCli = path.join(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs');
  const env: NodeJS.ProcessEnv = { ...process.env, [PROBE_ENV_VAR]: '1' };
  // The parent is itself a node test child; do not leak that context into the
  // probe, which is a plain script rather than a nested test run.
  delete env.NODE_TEST_CONTEXT;

  return new Promise<ProbeReadings>((resolve, reject) => {
    const child = spawn(process.execPath, [tsxCli, '--tsconfig', 'server/tsconfig.json', THIS_FILE], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      reject(new Error(`child probe failed to spawn: ${error.message}`));
    });
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(
          `child probe exited ${code}\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`,
        ));
        return;
      }
      const marker = stdout.split('\n').find((line) => line.startsWith(PROBE_MARKER));
      if (marker === undefined) {
        reject(new Error(
          `child probe did not print ${PROBE_MARKER}\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`,
        ));
        return;
      }
      try {
        resolve(JSON.parse(marker.slice(PROBE_MARKER.length)) as ProbeReadings);
      } catch (error) {
        reject(new Error(`child probe marker is not JSON: ${(error as Error).message}`));
      }
    });
  });
}

let probeReadings: Promise<ProbeReadings> | undefined;

function probe(): Promise<ProbeReadings> {
  probeReadings ??= collectProbeReadings();
  return probeReadings;
}

// The probe branch runs and exits before any test registers; under the bare
// command it is inert, so the four tests below are the whole of the parent.
if (process.env[PROBE_ENV_VAR] === '1') {
  const readings = await runProbe();
  await new Promise<void>((resolve) => {
    process.stdout.write(`${PROBE_MARKER}${JSON.stringify(readings)}\n`, () => resolve());
  });
  process.exit(0);
}

test('launch metadata resolves by registered capability, not by provider id', async () => {
  const { launchMetadata } = await probe();

  assert.equal(launchMetadata.agyRegistered, true, 'agy registers a launch-metadata strategy');
  for (const providerId of UNSUPPORTED_PROVIDERS) {
    assert.equal(
      launchMetadata.unsupportedRegistered[providerId],
      false,
      `${providerId} must not pretend to have a launch-metadata strategy`,
    );
  }

  // Positive: the agy strategy persists the selection the route handed it and
  // the restore read answers the same pair from the row.
  assert.equal(launchMetadata.boundRow?.provider, 'agy');
  assert.equal(launchMetadata.boundRow?.model, 'v4.1flash', 'the capability records the model half of the offer');
  assert.equal(launchMetadata.boundRow?.service_profile_id, 'gateway-a', 'the capability records the profile half');
  assert.equal(launchMetadata.recordedProfile, 'gateway-a');

  // Negative: a partial selection is not a restorable identity — no write.
  assert.equal(
    launchMetadata.partialProfileOnlyServiceProfileId,
    null,
    'a profile without a model must not be persisted as a binding',
  );
  assert.equal(
    launchMetadata.partialModelOnlyModel,
    null,
    'a model without a profile must not be persisted as a binding',
  );

  // Negative control: the read is capability selection, not "does the row
  // happen to carry the column".
  assert.equal(
    launchMetadata.claudeStraySeedWrite,
    true,
    'the fixture seeds the stray column value it is about to disprove',
  );
  assert.equal(
    launchMetadata.claudeRecordedProfile,
    null,
    'a provider without a strategy reports no recorded profile even when the row carries one',
  );
  assert.equal(
    launchMetadata.claudeStrayAfterBind,
    'gateway-a',
    'a provider without a strategy never writes the binding column',
  );
});

test('session creation persists launch metadata through the capability only', async () => {
  const { route } = await probe();

  assert.equal(route.agyStatus, 201, `session creation must answer 201, got ${route.agyStatus}`);
  assert.ok(route.agySessionId, 'the response must carry the minted session id');
  assert.equal(route.agySessionProvider, 'agy');
  assert.equal(route.agyRow?.provider, 'agy');
  assert.equal(route.agyRow?.model, 'gemini-test');
  assert.equal(
    route.agyRow?.service_profile_id,
    'google-official',
    'the route lets agy\'s capability persist the profile the selection named',
  );

  // The same route, a provider with no launch-metadata capability, and a
  // client that still sends the field: nothing may be written.
  assert.equal(route.claudeStatus, 201, `session creation must answer 201, got ${route.claudeStatus}`);
  assert.ok(route.claudeSessionId, 'the response must carry the minted session id');
  assert.equal(route.claudeSessionProvider, 'claude');
  assert.equal(
    route.claudeRowServiceProfileId,
    null,
    'without a capability a client-supplied serviceProfileId must not reach the row',
  );
});

test('conversation search parses each provider through its registered capability', async () => {
  const { search } = await probe();

  for (const entry of search.providers) {
    assert.equal(entry.hasCapability, true, `${entry.id} must register a conversation-search capability`);
    assert.equal(entry.capabilityProvider, entry.id, 'the capability owns the id it is keyed by');
    assert.equal(entry.isSearchable, true);
  }
  assert.equal(
    search.opencodeHasCapability,
    false,
    'an unsupported provider has no parser rather than borrowing one',
  );
  assert.equal(search.opencodeSearchable, false);

  assert.deepEqual(
    search.parsedProviders,
    [...SEARCH_PROVIDERS].sort(),
    'each registered provider parser answers for its own transcript',
  );
  assert.equal(search.totalMatches, 3, 'the unsupported provider contributes no match');

  assert.equal(
    search.parsedSessionIds.includes(search.unsupportedSessionId),
    false,
    'a provider without a registered parser is never searched',
  );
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
