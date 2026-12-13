/**
 * codebuddy — the slash-command facet (`available_commands_update` → `/commands`).
 *
 * The reader and the per-session storage already existed (M1's normalizer and
 * M2's no-turn branch); this criterion pins the last hop only:
 *
 *   ① the provider mounts `IProviderCommands`, and a provider that mounts no
 *     facet still answers an empty list through the same route;
 *   ② the fake ACP arm — the fake emits `available_commands_update` after its
 *     `session/new` reply and before any `session/prompt` — makes
 *     `GET /api/providers/codebuddy/commands` answer exactly the frame's
 *     `{name, description}` rows;
 *   ③ `?sessionId=` narrows to one resident conversation, while the bare route
 *     answers the name-deduplicated union of every resident session and a
 *     session whose frame has not arrived (`availableCommands: null`) is not an
 *     error;
 *   ④ with no resident session at all the route answers HTTP 200 + `[]`.
 *
 * Falsifiable: remove the `commands` facet from `CodebuddyProvider` and ②/③
 * go red (the service falls into its empty-facet branch); the union helper
 * deleting its `seen` map makes the bare-route count double.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-commands-facet.test.ts
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type NextFunction, type Request, type Response } from 'express';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { CodebuddyProvider } from '@/modules/providers/list/codebuddy/codebuddy.provider.js';
import { readCodebuddyAvailableCommandsUnion } from '@/modules/providers/list/codebuddy/host/codebuddy-host-session-state.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import providerRouter from '@/modules/providers/provider.routes.js';
import type { IProvider, IProviderHostDriverSink } from '@/shared/interfaces.js';
import { installProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type {
  HostLease,
  ProcessHost,
  ProviderCommand,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import { createFakeCodebuddySandbox } from './helpers/fake-codebuddy-executable.js';

type CommandsPayload = {
  success: boolean;
  data: { provider: string; commands: ProviderCommand[] };
};

const commandNames = (commands: ProviderCommand[]): string[] =>
  commands.map((command) => command.name);

/** The five rows the fake advertises, in the frame's order. */
const ADVERTISED = [
  { name: 'background', description: 'Move this conversation to a background session and open the agent list' },
  { name: 'branch', description: 'Branch off the current conversation from here' },
  { name: 'clear', description: 'Clear the terminal and start a fresh conversation' },
  { name: 'compact', description: 'Compact the conversation' },
  { name: 'goal', description: 'Run until the specified goal is completely finished' },
];

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await wait(20);
  }
}

/** A recording sink; a `hostDriver.startHost` needs the manager's report face. */
function createSink(): IProviderHostDriverSink {
  return {
    leaseAdded(_appSessionId: string, _lease: HostLease): void {},
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(): void {},
  };
}

/** A host record with this one session bound, as the manager would have built it. */
function createHost(appSessionId: string): ProcessHost {
  const binding: SessionBinding = {
    appSessionId,
    providerSessionId: null,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
  return {
    hostId: `codebuddy-host-${appSessionId}`,
    provider: 'codebuddy',
    mode: 'resident',
    state: 'idle',
    pid: null,
    startedAt: Date.now(),
    bindings: new Map([[appSessionId, binding]]),
    closeReason: null,
    closeDetail: null,
    quietDeadlineAt: null,
    quietWindowStartAt: null,
  };
}

/** A writer that records every normalized frame the turn forwarded. */
function createWriter(): ProviderRuntimeWriter {
  return {
    send(): void {},
    setSessionId(): void {},
  };
}

/** The runtime context dispatch hands a driver; only the lookup seam is read here. */
function createContext(): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => null,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
}

const turn = (text: string, cwd: string) => ({ command: text, options: { cwd } });

async function withProviderServer(
  provider: IProvider,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-commands-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();

  // The route resolves its facet through the registry port, so the criterion
  // installs the provider it built with the fake launch instead of the process-
  // wide singleton (whose launch facts are the real CLI's).
  installProviderRegistryPort({
    listProviders: () => [provider],
    resolveProvider: (id) => {
      if (id === provider.id) return provider;
      throw new AppError(`Unsupported provider "${id}".`, {
        code: 'UNSUPPORTED_PROVIDER',
        statusCode: 400,
      });
    },
  });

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
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    installProviderRegistryPort(providerRegistry);
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

// ---------------------------
//--------------- (a) THE UNION HELPER: DEDUPE, NARROW, AND NULL ------------
test('the command union de-duplicates by name, narrows by session and ignores a null reading', () => {
  const readings = [
    {
      appSessionId: 'session-a',
      commands: [
        { name: 'goal', description: 'run to a goal' },
        { name: 'compact', description: 'compact' },
      ],
    },
    {
      appSessionId: 'session-b',
      commands: [
        { name: 'goal', description: 'run to a goal' },
        { name: 'browser', description: 'browser agent' },
      ],
    },
    { appSessionId: 'session-c', commands: null },
  ];

  assert.deepEqual(
    commandNames(readCodebuddyAvailableCommandsUnion(readings)),
    ['goal', 'compact', 'browser'],
    'two sessions advertising `goal` must contribute one row, and a null session must contribute none',
  );
  assert.deepEqual(
    commandNames(readCodebuddyAvailableCommandsUnion(readings, 'session-b')),
    ['goal', 'browser'],
    'a session id must narrow the union to that conversation',
  );
  assert.deepEqual(
    readCodebuddyAvailableCommandsUnion(readings, 'session-c'),
    [],
    'a resident session whose frame has not arrived must answer an empty list, not throw',
  );
});

// ---------------------------
//--------------- (b) COLD START: NO RESIDENT SESSION, NO ERROR ------------
test('with no resident session the route answers HTTP 200 and an empty command list', async () => {
  const provider = new CodebuddyProvider({ hostDriver: { launch: {} } });
  await withProviderServer(provider, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/providers/codebuddy/commands`);
    const payload = await response.json() as CommandsPayload;
    assert.equal(response.status, 200, 'a cold provider must not surface a 5xx');
    assert.equal(payload.success, true);
    assert.equal(payload.data.provider, 'codebuddy');
    assert.deepEqual(payload.data.commands, [], 'nothing has been advertised yet');
  });
});

// ---------------------------
//--------------- (c) FAKE ACP ARM: THE ADVERTISED FRAME REACHES THE ROUTE ------------
test('the fake ACP advertisement is served by the commands route, narrowed and de-duplicated', async () => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const provider = new CodebuddyProvider({
    hostDriver: {
      launch: { command: sandbox.executable, args: ['--acp'], cwd: sandbox.dir, env: sandbox.env },
      interruptGraceMs: 500,
    },
  });
  const driver = provider.residentHostDriver;
  const hosts: ProcessHost[] = [];

  const openTurnSession = async (appSessionId: string): Promise<void> => {
    const host = createHost(appSessionId);
    hosts.push(host);
    await driver.startHost(host, createSink());
    await driver.bind(host, [...host.bindings.values()][0]);
    await driver.run(
      appSessionId,
      turn('Say exactly: CB_CMD_FACET', sandbox.dir),
      createWriter(),
      createContext(),
    );
  };

  try {
    await withProviderServer(provider, async (baseUrl) => {
      // Before any host answers, the same route is the cold-start arm.
      const cold = await (await fetch(`${baseUrl}/api/providers/codebuddy/commands`)).json() as CommandsPayload;
      assert.deepEqual(cold.data.commands, [], 'the cold-start answer precedes the first advertisement');

      await openTurnSession('codebuddy-commands-a');
      await openTurnSession('codebuddy-commands-b');
      // A third resident session is bound but never runs a turn, so its
      // `available_commands_update` has not arrived: `commands: null`.
      const pendingHost = createHost('codebuddy-commands-pending');
      hosts.push(pendingHost);
      await driver.startHost(pendingHost, createSink());
      await driver.bind(pendingHost, [...pendingHost.bindings.values()][0]);

      await waitFor(
        () => driver.readSession('codebuddy-commands-a').availableCommands !== null
          && driver.readSession('codebuddy-commands-b').availableCommands !== null,
        'both turn sessions to store the advertised commands',
      );

      const readingA = driver.readSession('codebuddy-commands-a');
      const readingB = driver.readSession('codebuddy-commands-b');
      const readingPending = driver.readSession('codebuddy-commands-pending');
      assert.deepEqual(readingA.availableCommands, ADVERTISED, 'the per-session reading is the frame itself');
      assert.deepEqual(readingB.availableCommands, ADVERTISED);
      assert.equal(
        readingPending.availableCommands,
        null,
        'a bound session that never answered must stay null, not be invented',
      );

      const allResponse = await fetch(`${baseUrl}/api/providers/codebuddy/commands`);
      const allPayload = await allResponse.json() as CommandsPayload;
      assert.equal(allResponse.status, 200);
      assert.equal(allPayload.success, true);
      assert.equal(allPayload.data.provider, 'codebuddy');
      assert.deepEqual(
        allPayload.data.commands,
        ADVERTISED,
        'the route must answer the frame rows exactly: name and description per command',
      );
      assert.equal(
        new Set(commandNames(allPayload.data.commands)).size,
        allPayload.data.commands.length,
        'two resident sessions advertising the same names must yield one row per name',
      );
      assert.deepEqual(
        commandNames(allPayload.data.commands),
        commandNames(ADVERTISED),
        'a null-command session must not add, drop or error a row',
      );

      const narrowedResponse = await fetch(
        `${baseUrl}/api/providers/codebuddy/commands?sessionId=codebuddy-commands-a`,
      );
      const narrowedPayload = await narrowedResponse.json() as CommandsPayload;
      assert.equal(narrowedResponse.status, 200);
      assert.deepEqual(
        narrowedPayload.data.commands,
        ADVERTISED,
        'a session id must answer exactly that resident conversation',
      );

      const pendingResponse = await fetch(
        `${baseUrl}/api/providers/codebuddy/commands?sessionId=codebuddy-commands-pending`,
      );
      const pendingPayload = await pendingResponse.json() as CommandsPayload;
      assert.equal(pendingResponse.status, 200, 'a null-command session must not error the route');
      assert.deepEqual(pendingPayload.data.commands, [], 'nor invent rows it never advertised');

      console.log(
        `[codebuddy-commands] routeCommands=${commandNames(allPayload.data.commands).join(',')} `
          + `sessions=2 pending=null`,
      );
    });
  } finally {
    for (const host of hosts) {
      await driver.closeHost(host, 'user').catch(() => undefined);
    }
    await sandbox.dispose();
  }
});
