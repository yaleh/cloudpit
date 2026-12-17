/**
 * codebuddy — the five not-evaluated capability claims, measured one by one.
 *
 * WHY THIS FILE EXISTS. The M5 real-app acceptance left four capability claims
 * and one synchronizer behaviour explicitly `not-evaluated`:
 *
 *   supportsFiles / supportsEffort / supportsSessionForking /
 *   supportsCustomModels / the `memory/` + `tool-results/` index exclusion.
 *
 * This criterion closes them with READINGS, not declarations, arm by arm:
 *
 *   (a) FILE: a real file attachment becomes an ACP `resource` content block in
 *       the `session/prompt` frame, and the block carries the file's text — the
 *       shape a live 2.190.0 run answered with the file's nonce (2026-12-11).
 *       An attachment outside the allowlist fails loudly instead of being
 *       dropped. `supportsFiles` is true BECAUSE of this reading.
 *
 *   (b) EFFORT: `session/new` DECLARES `thought_level` and
 *       `set_config_option` accepts it, but the real A/B (identical prompt,
 *       separate sessions) found no reproducible reasoning-token delta —
 *       deepseek-v4.1-flash high 429/459/400 vs enabled 488/545/449/403;
 *       minimax-m4 high 21/37 vs enabled 24/38. The driver therefore sends no
 *       thought-level verb and `supportsEffort` stays false: a declaration is
 *       not a measured effect. The arm asserts the absence of the verb, so
 *       flipping the flag without wiring (and without a positive reading) reds.
 *
 *   (c) FORK: ACP `session/fork` answers -32601 and `session/resume` returns the
 *       SAME conversation id (resume is not fork) — so the resident verb is still
 *       not a branch. The measured per-run CLI verb
 *       (`codebuddy -r <source> --fork-session --session-id <new>`, NO `-p`)
 *       DOES write a new transcript that ACP `session/load` replays (proposal §3,
 *       2026-12-13). `supportsSessionForking` is true BECAUSE of that reading,
 *       and `codebuddy-fork.test.ts` drives the wire/file contract.
 *
 *   (d) CUSTOM MODELS: `session/set_model` (and `set_config_option model`)
 *       echoes an arbitrary id, but the served catalog only contains what
 *       `session/new` advertised — there is no registration endpoint, so an
 *       echo is not acceptance. `supportsCustomModels` stays false.
 *
 *   (e) SYNCHRONIZER: `memory/`, `tool-results/`, and a session-side
 *       `<sessionId>/tool-results/*.jsonl` are not indexed; the normal
 *       `<slug>/<sessionId>.jsonl` is.
 *
 *   (f) MATRIX: the shipped capability row equals the measurement ledger, so a
 *       flag flipped without a reading (or a reading that contradicts the row)
 *       reds here.
 *
 * The transport is injected, so every arm is hermetic and never spawns
 * `codebuddy`. The protocol shapes are the measured 2.190.0 shapes.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-capability-measurements.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { CodebuddyAcpTransport } from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js';
import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostLease,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

// Provider construction can resolve environment at module load, so the
// environment is set before the aliased imports below — the same ordering the
// sibling provider criteria use.
process.env.JWT_SECRET ??= 'codebuddy-capability-measurements-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { closeConnection, initializeDatabase, sessionsDb } = await import(
  '@/modules/database/index.js'
);
const { CodebuddyAcpConnection } = await import(
  '@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js'
);
const { CodebuddyProvider } = await import(
  '@/modules/providers/list/codebuddy/codebuddy.provider.js'
);
const { CodebuddyProviderModels } = await import(
  '@/modules/providers/list/codebuddy/codebuddy-models.provider.js'
);
const { CodebuddySessionSynchronizer, listCodebuddyTranscripts } = await import(
  '@/modules/providers/list/codebuddy/sessions/codebuddy-sessions.js'
);
const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);

type CodebuddyProviderInstance = InstanceType<typeof CodebuddyProvider>;

type Frame = Record<string, unknown>;

type CapturedCall = { method: string; params: Frame; result?: Frame };

/**
 * The measurement ledger the capability row must equal.
 *
 * `reading` is what makes an entry a READING rather than a claim: every false
 * entry names the experiment that rejected it, and the one true entry names the
 * frame that carried the file into the model. A flag changed without changing
 * its ledger entry reds arm (f).
 */
const CAPABILITY_MEASUREMENTS = {
  supportsFiles: {
    value: true,
    reading: 'session/prompt resource block carried the file text into the model (nonce reply, 2026-12-11)',
  },
  supportsEffort: {
    value: false,
    reading: '2.191.1 ACP accepts per-model thought_level values (low/medium/high/xhigh/max) and reads them back; bogus is rejected with minimal..max|enabled|disabled. Strict isolated A/B still shows no reproducible reasoning-token delta: minimax-m4 8/arm low median 217.5 vs max 277 (7/8 paired positive, ranges overlap); deepseek-v4.1-flash 7/arm low 225 vs high 283 vs max 270 (3/5 paired high>low). Acceptance/readback is not effect.',
  },
  supportsSessionForking: {
    value: true,
    reading: 'no-p `-r <source> --fork-session --session-id <new>` writes a new transcript ACP session/load replays; ACP session/fork itself is -32601',
  },
  supportsCustomModels: {
    value: false,
    reading: 'set_model echoes an arbitrary id but the served catalog only has session/new entries',
  },
} as const;

/** The `session/new` reply a live 2.190.0 run answers (shape, trimmed catalogue). */
const CONFIG_OPTIONS = [
  {
    type: 'select',
    id: 'thought_level',
    name: 'Deep Thinking',
    description: 'Choose reasoning effort level for this session',
    category: 'thought_level',
    currentValue: 'enabled',
    options: [
      { value: 'high', name: 'High', description: 'Deep reasoning' },
      { value: 'enabled', name: 'On (default)', description: 'Use the model default effort' },
    ],
  },
];

/** What a fake transport observed and how it answers each verb. */
type FakeScript = {
  /** The `models` block `session/new` carries. */
  newModels?: unknown;
  /** The reply to `session/prompt` (defaults to end_turn). */
  promptReply?: Frame;
};

function createFakeTransport(script: FakeScript, calls: CapturedCall[]): CodebuddyAcpTransport {
  let handler: ((frame: string) => void) | null = null;
  let alive = true;
  return {
    pid: null,
    write(frame: string): void {
      const parsed = JSON.parse(frame) as { id?: number; method?: string; params?: Frame };
      const method = parsed.method ?? '';
      const params = parsed.params ?? {};
      calls.push({ method, params });
      const reply = (result: unknown): void => {
        const captured = calls[calls.length - 1];
        if (captured && result && typeof result === 'object') {
          captured.result = result as Frame;
        }
        handler?.(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result }));
      };
      const fail = (code: number, message: string): void => {
        handler?.(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, error: { code, message } }));
      };
      if (method === 'initialize') {
        reply({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } });
        return;
      }
      if (method === 'session/new') {
        reply({
          sessionId: 'fake-capability-new-session',
          models: script.newModels ?? {
            availableModels: [{ modelId: 'hy4std', name: 'Hy4' }],
            currentModelId: 'hy4std',
          },
          // The declaration the EFFORT arm refuses to read as support.
          configOptions: CONFIG_OPTIONS,
          modes: {
            availableModes: [{ id: 'bypassPermissions' }],
            currentModeId: 'bypassPermissions',
          },
        });
        return;
      }
      if (method === 'session/prompt') {
        reply(script.promptReply ?? { stopReason: 'end_turn' });
        return;
      }
      if (method === 'session/fork') {
        fail(-32601, '"Method not found": session/fork');
        return;
      }
      if (method === 'session/resume') {
        reply({ sessionId: params.sessionId, models: script.newModels ?? {} });
        return;
      }
      if (method === 'session/set_model') {
        reply({ modelId: params.modelId });
        return;
      }
      if (method === 'session/set_config_option') {
        reply({
          configOptions: [
            { type: 'select', id: 'model', currentValue: params.value, options: [] },
            { type: 'select', id: 'thought_level', currentValue: params.value, options: [] },
          ],
        });
        return;
      }
      reply({});
    },
    onMessage(next): void {
      handler = next;
    },
    onExit(): void {},
    isAlive(): boolean {
      return alive;
    },
    async terminate(): Promise<void> {
      alive = false;
    },
  };
}

function createProvider(script: FakeScript, calls: CapturedCall[]): CodebuddyProviderInstance {
  return new CodebuddyProvider({
    hostDriver: {
      createConnection: (launch) => new CodebuddyAcpConnection({
        launch,
        createTransport: () => createFakeTransport(script, calls),
      }),
      host: {
        openHost: async () => {
          throw new Error('the fake host port must not open a host');
        },
        snapshot: () => [],
      },
      interruptGraceMs: 50,
    },
  });
}

function createHost(appSessionId: string, providerSessionId: string | null = null): ProcessHost {
  const binding: SessionBinding = {
    appSessionId,
    providerSessionId,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
  return {
    hostId: `codebuddy-capability-host-${appSessionId}`,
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

function createSink(): IProviderHostDriverSink {
  return {
    leaseAdded(_appSessionId: string, _lease: HostLease): void {},
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(): void {},
  };
}

function createWriter(): ProviderRuntimeWriter & { frames: Frame[] } {
  const frames: Frame[] = [];
  return {
    frames,
    send(data: unknown): void {
      frames.push(data as Frame);
    },
    setSessionId(): void {},
  };
}

function createContext(): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => null,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
}

/** Drives ONE turn through the resident driver, which announces via session/new. */
async function driveTurn(
  provider: CodebuddyProviderInstance,
  appSessionId: string,
  options: Frame,
): Promise<Frame[]> {
  const driver = provider.residentHostDriver;
  const host = createHost(appSessionId);
  const writer = createWriter();
  await driver.startHost(host, createSink());
  try {
    await driver.bind(host, [...host.bindings.values()][0]);
    await driver.run(appSessionId, { command: 'summarize the attachment', options }, writer, createContext());
  } finally {
    await driver.closeHost(host, 'user').catch(() => undefined);
  }
  return writer.frames;
}

// ---------------------------------------------------------------------------
// (a) supportsFiles: a real attachment becomes a resource block.
// ---------------------------------------------------------------------------

test('(a) supportsFiles: the file attachment rides a session/prompt resource block', async () => {
  const workdir = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-capability-files-'));
  const nonce = 'RESOURCE_NONCE_ABC123';
  try {
    await writeFile(path.join(workdir, 'note.txt'), `The secret nonce is ${nonce}.\n`);
    const calls: CapturedCall[] = [];
    const provider = createProvider({}, calls);

    await driveTurn(provider, 'codebuddy-capability-files', {
      cwd: workdir,
      files: [{ path: 'note.txt', name: 'note.txt', mimeType: 'text/plain' }],
    });

    const promptCall = calls.find((call) => call.method === 'session/prompt');
    assert.ok(promptCall, 'the turn must reach session/prompt');
    const blocks = promptCall.params.prompt as Frame[];
    assert.ok(Array.isArray(blocks), 'session/prompt must carry content blocks');
    assert.deepEqual(blocks[0], { type: 'text', text: 'summarize the attachment' });

    const resource = blocks.find((block) => block.type === 'resource') as
      | { type: 'resource'; resource: { uri: string; mimeType?: string; text: string } }
      | undefined;
    assert.ok(resource, 'the file must arrive as an ACP `resource` block, not be dropped');
    assert.match(resource.resource.uri, /^file:\/\/.*note\.txt$/);
    assert.equal(resource.resource.mimeType, 'text/plain');
    // The measured falsifier: the model answered this exact content in a live
    // 2.190.0 run, so the body of the block is the reading.
    assert.match(resource.resource.text, new RegExp(nonce));

    assert.equal(
      providerCapabilitiesService.getProviderCapabilities('codebuddy').supportsFiles,
      true,
      'the capability is true BECAUSE the resource block carries the file',
    );
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
});

test('(a2) supportsFiles stays fail-closed: an out-of-allowlist path refuses the turn', async () => {
  const workdir = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-capability-files-deny-'));
  const calls: CapturedCall[] = [];
  const provider = createProvider({}, calls);
  try {
    const frames = await driveTurn(provider, 'codebuddy-capability-files-deny', {
      cwd: workdir,
      files: [{ path: '/etc/hostname', name: 'hostname', mimeType: 'text/plain' }],
    });
    assert.equal(
      calls.some((call) => call.method === 'session/prompt'),
      false,
      'a refused attachment fails BEFORE the prompt is written',
    );
    const errorFrame = frames.find((frame) => frame.kind === 'error');
    assert.ok(errorFrame, 'the refusal is a visible error, not a silent drop');
    assert.equal(errorFrame.code, 'CODEBUDDY_FILE_PATH_DENIED');
    assert.match(String(errorFrame.content), /outside the allowed roots/);
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// (b) supportsEffort: the declaration is real, the effect is not.
// ---------------------------------------------------------------------------

test('(b) supportsEffort stays false: thought_level is accepted and read back, but the effect is not reproducible', async () => {
  const workdir = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-capability-effort-'));
  const calls: CapturedCall[] = [];
  const provider = createProvider({}, calls);
  try {
    await driveTurn(provider, 'codebuddy-capability-effort', { cwd: workdir, effort: 'high' });

    const newCall = calls.find((call) => call.method === 'session/new');
    assert.ok(newCall, 'the turn must announce the conversation');
    // The session reply DECLARES thought_level, and the real ACP accepts and
    // reads back the per-model values (2.191.1: low/medium/high/xhigh/max all
    // round-trip; bogus is rejected with minimal..max|enabled|disabled). That is
    // exactly why this arm must not read acceptance as support: the strict A/B
    // still found no reproducible reasoning-token delta.
    const declared = newCall.result?.configOptions;
    assert.ok(Array.isArray(declared), 'the fake reply carries the measured thought_level declaration');
    assert.equal(
      calls.some((call) => call.method === 'session/set_config_option'),
      false,
      'no thought-level verb is sent by the driver: the A/B found no reproducible reasoning-spend delta, so no path exists to claim',
    );

    assert.equal(
      providerCapabilitiesService.getProviderCapabilities('codebuddy').supportsEffort,
      false,
      'acceptance/readback is not effect: minimax-m4 8/arm low median 217.5 vs max 277 (7/8 paired positive, ranges overlap); deepseek-v4.1-flash 7/arm low 225 vs high 283 vs max 270 (3/5 paired high>low)',
    );
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// (c) supportsSessionForking: the resident verb is not fork; the CLI verb is.
// ---------------------------------------------------------------------------

test('(c) supportsSessionForking: ACP session/fork is -32601; the no-p CLI fork is measured', async () => {
  const calls: CapturedCall[] = [];
  const connection = new CodebuddyAcpConnection({
    createTransport: () => createFakeTransport({}, calls),
    requestTimeoutMs: 5_000,
  });
  try {
    await connection.initialize();
    const resumed = await connection.request('session/resume', {
      sessionId: 'measured-session',
      cwd: '/tmp/codebuddy-capability-fork',
    }) as Frame;
    assert.equal(resumed.sessionId, 'measured-session', 'session/resume keeps the same conversation id');

    await assert.rejects(
      connection.request('session/fork', {
        sessionId: 'measured-session',
        cwd: '/tmp/codebuddy-capability-fork',
      }),
      /session\/fork failed: .*Method not found/,
      'the measured protocol answer is -32601',
    );
    const forkCall = calls.find((call) => call.method === 'session/fork');
    assert.ok(forkCall, 'the fork verb really reached the wire');

    assert.equal(
      providerCapabilitiesService.getProviderCapabilities('codebuddy').supportsSessionForking,
      true,
      'the flag rests on the measured no-p CLI fork, not on this -32601 resident verb',
    );
  } finally {
    await connection.close();
  }
});

// ---------------------------------------------------------------------------
// (d) supportsCustomModels: an echo is not acceptance.
// ---------------------------------------------------------------------------

test('(d) supportsCustomModels: set_model echoes but the catalog stays session-owned', async () => {
  const calls: CapturedCall[] = [];
  const connection = new CodebuddyAcpConnection({
    createTransport: () => createFakeTransport({}, calls),
    requestTimeoutMs: 5_000,
  });
  const unknownId = 'totally-unknown-model-xyz';
  try {
    await connection.initialize();
    const echoed = await connection.request('session/set_model', {
      sessionId: 'measured-session',
      modelId: unknownId,
    }) as Frame;
    assert.equal(echoed.modelId, unknownId, 'the measured server echoes the arbitrary id');
    const adopted = await connection.request('session/set_config_option', {
      sessionId: 'measured-session',
      configId: 'model',
      value: unknownId,
    }) as Frame;
    const modelOption = (adopted.configOptions as Frame[]).find((option) => option.id === 'model');
    assert.equal(modelOption?.currentValue, unknownId, 'the session view adopts the echoed id');

    // The served catalog is only what session/new advertised; an echo adds no row.
    const models = new CodebuddyProviderModels();
    models.recordAvailableModels({
      availableModels: [{ modelId: 'hy4std', name: 'Hy4' }],
      currentModelId: 'hy4std',
    });
    const definition = await models.getSupportedModels();
    assert.deepEqual(definition.OPTIONS.map((option) => option.value), ['hy4std']);
    assert.equal(
      definition.OPTIONS.some((option) => option.value === unknownId),
      false,
      'no registration endpoint exists, so the echoed id is not a selectable custom model',
    );

    assert.equal(
      providerCapabilitiesService.getProviderCapabilities('codebuddy').supportsCustomModels,
      false,
      'echo is not acceptance',
    );
  } finally {
    await connection.close();
  }
});

// ---------------------------------------------------------------------------
// (e) The synchronizer excludes artifact directories, and keeps real ones.
// ---------------------------------------------------------------------------

test('(e) synchronizer: memory/ and tool-results/ are not indexed, the transcript is', async () => {
  const projectsRoot = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-capability-index-'));
  const databasePath = path.join(projectsRoot, 'auth.db');
  const previousDatabasePath = process.env.DATABASE_PATH;
  const slug = path.join(projectsRoot, 'tmp-project');
  const normalPath = path.join(slug, 'normal-session.jsonl');
  const memoryPath = path.join(slug, 'memory', 'ghost-session.jsonl');
  const toolResultsPath = path.join(slug, 'tool-results', 'ghost-session.jsonl');
  const sideToolResultsPath = path.join(slug, 'normal-session', 'tool-results', 'ghost.jsonl');
  const row = (value: Frame): string => JSON.stringify(value);

  try {
    await mkdir(path.dirname(memoryPath), { recursive: true });
    await mkdir(path.dirname(toolResultsPath), { recursive: true });
    await mkdir(path.dirname(sideToolResultsPath), { recursive: true });
    const transcript = [
      row({ type: 'session-meta', sessionId: 'normal-session', timestamp: 1797000000000 }),
      row({
        type: 'message',
        sessionId: 'normal-session',
        cwd: '/tmp/codebuddy-capability-project',
        message: { role: 'user', content: 'measured transcript' },
        timestamp: 1797000001000,
      }),
      row({ type: 'ai-title', sessionId: 'normal-session', title: 'Measured Transcript' }),
    ].join('\n');
    await writeFile(normalPath, `${transcript}\n`);
    const artifact = row({ type: 'session-meta', sessionId: 'ghost-session' });
    await writeFile(memoryPath, `${artifact}\n`);
    await writeFile(toolResultsPath, `${artifact}\n`);
    await writeFile(sideToolResultsPath, `${artifact}\n`);

    const discovered = await listCodebuddyTranscripts(projectsRoot);
    assert.deepEqual(
      discovered.map((transcriptFile) => transcriptFile.sessionId),
      ['normal-session'],
      'memory/ and tool-results/ files are not conversations; the normal file is',
    );

    closeConnection();
    process.env.DATABASE_PATH = databasePath;
    await initializeDatabase();
    const synchronizer = new CodebuddySessionSynchronizer({ projectsRoot });
    assert.equal(await synchronizer.synchronize(), 1, 'exactly the real transcript is indexed');
    assert.equal(await synchronizer.synchronizeFile(memoryPath), null, 'the watched memory file is refused');
    assert.equal(await synchronizer.synchronizeFile(toolResultsPath), null, 'the watched tool-results file is refused');
    assert.equal(await synchronizer.synchronizeFile(normalPath), 'normal-session', 'the normal transcript is re-indexed');

    const indexed = sessionsDb
      .getAllSessions()
      .filter((session) => session.provider === 'codebuddy')
      .map((session) => session.session_id);
    assert.deepEqual(indexed, ['normal-session'], 'the session list contains only the real transcript');
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(projectsRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// (f) The shipped row equals the measurement ledger.
// ---------------------------------------------------------------------------

test('(f) the capability matrix equals the measurement ledger, field by field', () => {
  const capabilities = providerCapabilitiesService.getProviderCapabilities('codebuddy');
  const row = capabilities as unknown as Record<string, unknown>;

  for (const [field, measurement] of Object.entries(CAPABILITY_MEASUREMENTS)) {
    assert.equal(
      row[field],
      measurement.value,
      `${field}: ${measurement.reading}`,
    );
    assert.ok(measurement.reading.length > 0, `${field} must name the reading behind its value`);
  }

  // Non-vacuity: the fork claim flipped by this task, and the two evaluated
  // rejections remain false. A row changed without its ledger entry reds above.
  assert.equal(capabilities.supportsFiles, true, 'file attachments have a positive reading');
  assert.equal(capabilities.supportsEffort, false);
  assert.equal(capabilities.supportsSessionForking, true, 'the no-p CLI fork has a positive reading');
  assert.equal(capabilities.supportsCustomModels, false);
  // The measured live control: image support is untouched by this task.
  assert.equal(capabilities.supportsImages, true);
});
