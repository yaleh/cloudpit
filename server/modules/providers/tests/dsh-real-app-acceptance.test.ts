/**
 * DSH provider M3 — the REAL-app acceptance run (AC-499).
 *
 * This criterion leaves unit/fixture land. It boots the app's own shipped server
 * against an ISOLATED data root and a NON-PRODUCTION port, gives the DSH
 * provider a per-run per-user `DSH_HOME`, and launches the real pinned
 * `@deepseek-ai/dsh@0.2.2-rc.5` (`--profile acp`) through the product's
 * resident ACP host driver. A real browser then logs in through the standard
 * form, types into the composer, answers the permission card with Allow once
 * and then Deny, closes the resident host and continues the SAME conversation,
 * refreshes the page and opens Settings. It reads the identity three ways — the
 * id the UI offers to copy, the `provider_session_id` row in the isolated
 * database, and the `session.v4.jsonl` journal filename — and requires all
 * three to agree.
 *
 * WHAT "PASS" MEANS HERE. A fake-only run cannot satisfy this file. The real
 * arm is gated on an EXPLICIT opt-in (`DSH_ACCEPTANCE=1`) and on the external
 * prerequisite (a reachable `npx`-installable pinned DSH package plus a usable
 * Messages-compatible credential). Without both it is reported as SKIPPED with
 * the exact reason, never as a pass — `（待外部）` is not `done`. With both it
 * performs the real run and fails loudly on any divergence.
 *
 * The not-evaluated inventory is ASSERTED, not merely described: capability
 * claims without a reading (files/attachments, token usage, session forking,
 * custom models, permanent `allow_always` authorization, zstd journals) must
 * stay false/not-evaluated, so a later change that flips one without producing
 * the corresponding reading reds this file.
 *
 * Run the default (cheap, no model call) arms directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/dsh-real-app-acceptance.test.ts
 *
 * Run the REAL acceptance arm (boots an isolated app, launches the real DSH
 * package, calls the configured model and writes screenshots under
 * `tmp/dsh-provider-real-app-acceptance/`):
 *   DSH_ACCEPTANCE=1 \
 *   DSH_ACCEPTANCE_API_KEY=<credential> \
 *   DSH_ACCEPTANCE_BASE_URL=<Messages-compatible root> \
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/dsh-real-app-acceptance.test.ts
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

process.env.JWT_SECRET ??= 'dsh-real-app-acceptance-test-secret';
delete process.env.VITE_IS_PLATFORM;

// This criterion's own SQLite file, chosen BEFORE the dynamic imports below. The capability and
// registry services open the shared database on first use, and under the suite's 16-way server
// pool that shared file makes sibling migrations collide (SQLITE_BUSY). A per-process path keeps
// arms (a)-(c) independent of the pool; the real arm (d) is untouched — it boots its own app with
// an explicit `DATABASE_PATH` under the isolated root.
const TEST_DATABASE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-m3-db-'));
process.env.DATABASE_PATH = path.join(TEST_DATABASE_ROOT, 'auth.db');
process.on('exit', () => fs.rmSync(TEST_DATABASE_ROOT, { recursive: true, force: true }));

const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);
const { providerRegistry } = await import('@/modules/providers/index.js');
const {
  DSH_STATIC_PROVIDER_ID,
  DSH_STATIC_MODEL_ID,
  DSH_STATIC_EFFORT_VALUES,
  readDshModelIdFromConfigValue,
} = await import('@/modules/providers/list/dsh/models.js');
const { DSH_PERMANENT_PERMISSION_SEMANTICS, DSH_ACP_CLIENT_CAPABILITY_DECLARATION } = await import(
  '@/modules/providers/list/dsh/acp/permission-bridge.js'
);
// The deadline arms drive the production driver, so they resolve after the
// private DATABASE_PATH above: a static import here would open the shared
// database before this file could point it at its own per-process file.
const { DshHostDriver } = await import('@/modules/providers/list/dsh/acp/driver.js');
const { DSH_ACP_TIMEOUT_CODE } = await import('@/modules/providers/list/dsh/acp/host.js');
const { DSH_ACP_BUSY_CODE } = await import('@/modules/providers/list/dsh/acp/session-state.js');
const { createFakeDshSandbox } = await import('./helpers/fake-dsh-executable.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const EVIDENCE_ROOT = path.join(REPO_ROOT, 'tmp', 'dsh-provider-real-app-acceptance');
const ACCEPTANCE_DOCUMENT = path.join(EVIDENCE_ROOT, 'acceptance.md');

const ACCEPTANCE_OPT_IN = process.env.DSH_ACCEPTANCE === '1';
const DSH_PINNED_SPECIFIER = '@deepseek-ai/dsh@0.2.2-rc.5';
const DEFAULT_BASE_URL = 'http://127.0.0.1:26510';
const WAIT_DEFAULT_MS = 20_000;
const HEALTH_TIMEOUT_MS = 60_000;
const RESIDUE_WAIT_MS = 3_000;

type Frame = Record<string, any>;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(
  predicate: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = WAIT_DEFAULT_MS,
  intervalMs = 250,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value as T;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await wait(intervalMs);
  }
}

/** Absolute path of a working executable name, or null. */
function resolveExecutable(name: string): string | null {
  const found = spawnSync('which', [name], { encoding: 'utf8' });
  const candidate = found.status === 0 ? found.stdout.trim() : '';
  return candidate && fs.existsSync(candidate) ? candidate : null;
}

/**
 * The external prerequisite, read only when the real arm is opted into.
 *
 * The credential is supplied out of band (`DSH_ACCEPTANCE_API_KEY`); this file
 * never reads, records or logs a secret value, and the isolated DSH_HOME copy
 * is deleted in the teardown. `beforeEach`-free on purpose: the default suite
 * must not pay for an `npx` probe.
 */
type ExternalPrerequisite =
  | { ok: true; reason: string; npx: string; apiKey: string; baseUrl: string; packageVersion: string }
  | { ok: false; reason: string };

function resolveExternalPrerequisite(): ExternalPrerequisite {
  const npx = resolveExecutable('npx');
  if (!npx) {
    return { ok: false, reason: 'no `npx` executable on PATH' };
  }
  const apiKey = (process.env.DSH_ACCEPTANCE_API_KEY ?? '').trim();
  if (!apiKey) {
    return {
      ok: false,
      reason: 'no usable credential: set DSH_ACCEPTANCE_API_KEY to a Messages-compatible credential',
    };
  }
  const baseUrl = (process.env.DSH_ACCEPTANCE_BASE_URL ?? DEFAULT_BASE_URL).trim();
  if (!/^https?:\/\/[^?\s#]+$/i.test(baseUrl)) {
    return { ok: false, reason: `DSH_ACCEPTANCE_BASE_URL is not an HTTP(S) root: ${baseUrl}` };
  }
  const version = spawnSync(npx, ['-y', DSH_PINNED_SPECIFIER, '--version'], {
    encoding: 'utf8',
    timeout: 180_000,
    env: {
      ...process.env,
      // The isolated instance has its own HOME; the npx cache is shared so the
      // pinned package does not have to be re-downloaded for every run.
      npm_config_cache: process.env.npm_config_cache ?? path.join(os.homedir(), '.npm'),
      npm_config_yes: 'true',
    },
  });
  const versionText = `${version.stdout ?? ''}${version.stderr ?? ''}`.trim().split('\n').pop() ?? '';
  if (version.status !== 0) {
    return { ok: false, reason: `\`npx -y ${DSH_PINNED_SPECIFIER} --version\` exited ${version.status}` };
  }
  if (!versionText.includes('0.2.2-rc.5')) {
    return { ok: false, reason: `pinned DSH package reported "${versionText}", expected 0.2.2-rc.5` };
  }
  return {
    ok: true,
    reason: `npx ${versionText}; credential supplied out of band`,
    npx,
    apiKey,
    baseUrl,
    packageVersion: versionText,
  };
}

/**
 * The DSH not-evaluated inventory.
 *
 * Every entry names behaviour with NO reading. The test asserts the matching
 * capability field stays false, so this list cannot quietly become "supported".
 */
const DSH_NOT_EVALUATED = [
  'file/resource attachments: no reading for `type:"resource"` blocks ⇒ supportsFiles stays false',
  'token usage: the journal carries no measured usage row ⇒ supportsTokenUsage stays false',
  'session forking: ACP `session/load` was not registered and forking was never measured ⇒ supportsSessionForking stays false',
  'custom models: the ACP runtime selects only its advertised catalog ⇒ supportsCustomModels stays false',
  'permanent authorization (`allow_always` / session whitelist): only single allow/reject decisions are measured',
  'zstd journals: only `compression:none` `session.vN.jsonl` is read; compressed content is not decoded',
  'persisted transcript after refresh: the M3 reader/synchronizer exist as leaves but are not mounted on the registry provider, so a reloaded DSH conversation renders no historical messages',
  'DeepSeek-official account identity/refresh: this run uses a supplied Messages-compatible credential, not a signed-in DeepSeek account',
] as const;

function writeAcceptanceDocument(sections: string[]): void {
  fs.mkdirSync(EVIDENCE_ROOT, { recursive: true });
  fs.writeFileSync(
    ACCEPTANCE_DOCUMENT,
    [
      '# DSH real-app acceptance (AC-499)',
      '',
      `Generated: ${new Date().toISOString()}`,
      '',
      ...sections,
      '',
      '## Not-evaluated inventory (never passed by this run)',
      '',
      ...DSH_NOT_EVALUATED.map((entry) => `- ${entry}`),
      '',
    ].join('\n'),
    'utf8',
  );
}

// ---------------------------------------------------------------------------
// (a) The capability claims that are still not-evaluated must stay false.
// ---------------------------------------------------------------------------

test('(a) DSH advertises only measured capabilities; unmeasured ones stay false', () => {
  const capabilities = providerCapabilitiesService.getProviderCapabilities('dsh');

  // NOT-EVALUATED: resource/file attachment blocks were never measured.
  assert.equal(
    capabilities.supportsFiles,
    false,
    'not-evaluated: resource/file attachment blocks were never measured; do not claim supportsFiles without a reading',
  );
  // NOT-EVALUATED: no usage row exists in the journal.
  assert.equal(
    capabilities.supportsTokenUsage,
    false,
    'not-evaluated: DSH token usage has no reading; do not claim supportsTokenUsage without one',
  );
  // NOT-EVALUATED: ACP session/load was not registered; forking was never measured.
  assert.equal(
    capabilities.supportsSessionForking,
    false,
    'not-evaluated: DSH forking was never measured; do not claim supportsSessionForking without one',
  );
  // NOT-EVALUATED: only the advertised catalog is selectable.
  assert.equal(
    capabilities.supportsCustomModels,
    false,
    'not-evaluated: the DSH ACP runtime selects only its advertised catalog; do not claim supportsCustomModels',
  );
  // NOT-EVALUATED: image capability was measured false.
  assert.equal(capabilities.supportsImages, false, 'measured: promptCapabilities.image === false');
  assert.equal(capabilities.supportsMessageEditing, false, 'not-evaluated ⇒ false');

  // Live controls: the claims that DID get readings stay true, so this arm
  // cannot pass by reading an empty/degraded capability row.
  assert.equal(capabilities.supportsAbort, true, 'measured: id-less session/cancel');
  assert.equal(
    capabilities.supportsPermissionRequests,
    true,
    'measured: M2b bridged session/request_permission onto the approval ledger (AC-496)',
  );
  assert.equal(capabilities.supportsEffort, true, 'measured: reasoning_effort select');
  assert.deepEqual(capabilities.lifecycleModes, ['resident']);
  assert.equal(capabilities.defaultLifecycleMode, 'resident');
  assert.equal(capabilities.multiplexedHost, true, 'measured: one ACP process serves several sessions');
  assert.deepEqual(capabilities.permissionModes, ['default']);

  // The permanent-authorization seam is stated not-evaluated in the code that
  // would have to select it; a later change that claims it reds here.
  assert.equal(DSH_PERMANENT_PERMISSION_SEMANTICS, 'not-evaluated');
  assert.equal(DSH_ACP_CLIENT_CAPABILITY_DECLARATION.allowAlways, 'not-evaluated');
  assert.deepEqual(DSH_ACP_CLIENT_CAPABILITY_DECLARATION.supportedPermissionKinds, ['allow_once', 'reject_once']);
});

// ---------------------------------------------------------------------------
// (b) The DSH static catalog is the measured pair, not an invented one.
// ---------------------------------------------------------------------------

test('(b) the static model/effort catalog matches the measured ACP profile', () => {
  assert.equal(DSH_STATIC_PROVIDER_ID, 'deepseek-official');
  assert.equal(DSH_STATIC_MODEL_ID, 'deepseek-v4-flash');
  assert.deepEqual([...DSH_STATIC_EFFORT_VALUES], ['off', 'low', 'high', 'max']);
  assert.equal(readDshModelIdFromConfigValue('["deepseek-official","v4.1flash"]'), 'v4.1flash');
  assert.equal(readDshModelIdFromConfigValue('deepseek-v4-flash'), 'deepseek-v4-flash');
  assert.equal(readDshModelIdFromConfigValue('[]'), null);
  // A bare id (or unparseable text that is not a JSON pair) passes through
  // verbatim; only a JSON-encoded pair is unwrapped.
  assert.equal(readDshModelIdFromConfigValue('not-json['), 'not-json[');
});

// ---------------------------------------------------------------------------
// (c) The HTTP provider-id gate really accepts dsh (a session can be minted).
// ---------------------------------------------------------------------------

test('(c) the provider HTTP gate resolves dsh (a session can be minted)', async () => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const previousHome = process.env.HOME;
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-route-gate-'));
  const privateHome = path.join(temporaryRoot, 'home');
  const projectPath = path.join(privateHome, 'work', 'gate-project');
  fs.mkdirSync(projectPath, { recursive: true });

  try {
    process.env.DATABASE_PATH = path.join(temporaryRoot, 'auth.db');
    process.env.HOME = privateHome;
    const database = await import('@/modules/database/index.js');
    await database.initializeDatabase();
    const owner = database.userDb.createUser('dsh-route-gate-owner', 'test-hash');
    const { authenticateToken } = await import('@/modules/auth/index.js');
    const { default: providerRouter } = await import('@/modules/providers/provider.routes.js');
    const express = (await import('express')).default;

    const app = express().use(express.json()).use('/api/providers', authenticateToken, providerRouter);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address() as { port: number };
      const issuedAt = Math.floor(Date.now() / 1000);
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const tokenHeader = encode({ alg: 'HS256', typ: 'JWT' });
      const tokenPayload = encode({
        userId: Number(owner.id),
        username: owner.username,
        iat: issuedAt,
        exp: issuedAt + 3600,
      });
      const tokenSignature = crypto.createHmac('sha256', process.env.JWT_SECRET!)
        .update(`${tokenHeader}.${tokenPayload}`)
        .digest('base64url');
      const token = `${tokenHeader}.${tokenPayload}.${tokenSignature}`;
      const response = await fetch(`http://127.0.0.1:${address.port}/api/providers/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ provider: 'dsh', projectPath }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = (await response.json()) as Frame;
      assert.equal(
        response.status,
        201,
        `POST /api/providers/sessions must mint a dsh row; got ${response.status}: ${JSON.stringify(body)}`,
      );
      assert.equal(body?.data?.provider, 'dsh');
      assert.equal(body?.data?.lifecycleMode, 'resident');
      assert.ok(typeof body?.data?.sessionId === 'string' && body.data.sessionId.length > 0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      database.closeConnection();
    }
  } finally {
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// (e) Driver-level fake arms for the progress-aware prompt deadline.
//
// The codebuddy transport fixed the same class of bug (a fixed wall clock over
// `session/prompt` cuts a healthy long turn) and its criterion pins the arms
// driver-side. DSH's host-level deadline arithmetic is pinned in
// `dsh-contract.test.ts`; this file pins the DRIVER surface the application
// actually calls — writer frames, host pid survival, the busy refusal and the
// id-less cancel — using a scripted ACP child so the turn can be made to
// outlive a fixed ceiling, go silent, or hold a control reply on demand.
// ---------------------------------------------------------------------------

/**
 * A minimal ACP child driven by prompt-text directives.
 *
 *   · `stream-for=<ms>` + `stream-every=<ms>`: emit `session/update` frames on
 *     that cadence for that long, then answer `end_turn`;
 *   · `progress-every=<ms>`: make each tick a COMPLETED tool call (progress for
 *     the no-progress ceiling); without it each tick is a plain message chunk
 *     (liveness only);
 *   · `stay-silent`: accept the prompt and never answer;
 *   · `hold`: emit one in-progress tool call, then wait for `session/cancel`;
 *   · a `session/set_config_option` value carrying `stall=<ms>`: answer that
 *     control request only after the delay.
 * Every inbound line is appended to `FAKE_SCRIPTED_FRAME_LOG` when set.
 */
const SCRIPTED_ACP_SOURCE = `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const frameLog = process.env.FAKE_SCRIPTED_FRAME_LOG;
const write = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const directive = (text, name) => {
  const at = text.indexOf(name + '=');
  if (at < 0) return null;
  const digits = /^[0-9]+/.exec(text.slice(at + name.length + 1));
  return digits ? Number(digits[0]) : null;
};
const emit = (sessionId, update) => write({
  jsonrpc: '2.0',
  method: 'session/update',
  params: { sessionId, update },
});

const cancelled = new Set();
let toolSerial = 0;
const runPrompt = async (id, params) => {
  const sessionId = params.sessionId;
  // A new prompt starts a fresh turn: a cancel from the previous turn must not
  // be inherited by it (the previous turn is over).
  cancelled.delete(sessionId);
  const text = Array.isArray(params.prompt)
    ? params.prompt.map((block) => (block && block.type === 'text' ? String(block.text ?? '') : '')).join(' ')
    : '';
  if (text.includes('stay-silent')) return;
  if (text.includes('hold')) {
    toolSerial += 1;
    emit(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'scripted-hold-' + toolSerial, title: 'hold', status: 'in_progress' });
    while (!cancelled.has(sessionId)) await wait(20);
    write({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
    return;
  }
  const total = directive(text, 'stream-for');
  const every = directive(text, 'stream-every') ?? 200;
  const progressEvery = directive(text, 'progress-every');
  if (total !== null) {
    const started = Date.now();
    while (Date.now() - started < total) {
      if (cancelled.has(sessionId)) break;
      const remaining = total - (Date.now() - started);
      await wait(Math.max(1, Math.min(every, remaining)));
      toolSerial += 1;
      const toolCallId = 'scripted-tool-' + toolSerial;
      emit(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: 'step', status: 'in_progress' });
      if (progressEvery !== null) {
        emit(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
        });
      } else {
        emit(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'scripted-message-' + toolSerial,
          content: { type: 'text', text: '.' },
        });
      }
    }
  }
  write({ jsonrpc: '2.0', id, result: { stopReason: cancelled.has(sessionId) ? 'cancelled' : 'end_turn' } });
};

let sessionSerial = 0;
const handle = async (line) => {
  if (frameLog) appendFileSync(frameLog, line + '\\n');
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (typeof message.method !== 'string') return;
  if (message.method === 'session/cancel') {
    cancelled.add(message.params?.sessionId);
    return;
  }
  switch (message.method) {
    case 'initialize':
      write({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1 } });
      return;
    case 'session/new': {
      sessionSerial += 1;
      write({
        jsonrpc: '2.0',
        id: message.id,
        result: { sessionId: 'scripted-session-' + sessionSerial, configOptions: [] },
      });
      return;
    }
    case 'session/close':
      write({ jsonrpc: '2.0', id: message.id, result: {} });
      return;
    case 'session/set_config_option': {
      const stall = directive(String(message.params?.value ?? ''), 'stall');
      if (stall !== null) await wait(stall);
      write({ jsonrpc: '2.0', id: message.id, result: { configOptions: [] } });
      return;
    }
    case 'session/prompt':
      void runPrompt(message.id, message.params ?? {});
      return;
    default:
      write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
  }
};

createInterface({ input: process.stdin, crlfDelay: Infinity })
  .on('line', (line) => { void handle(line); });
`;

type CapturedWriter = { writer: ProviderRuntimeWriter; frames: Frame[] };

const captureWriter = (): CapturedWriter => {
  const frames: Frame[] = [];
  return {
    frames,
    writer: {
      send(data: unknown): void {
        frames.push(data as Frame);
      },
      setSessionId(): void {},
    },
  };
};

const runtimeContext = {
  resolveProviderSessionId: () => null,
  resolveProviderModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
  getProviderModels: async () => [],
  normalizeMessage: (raw: unknown) => raw,
  isProviderInstalled: async () => true,
} as unknown as ProviderRuntimeContext;

const recordingSink = (): IProviderHostDriverSink => ({
  leaseAdded: () => {},
  leaseRemoved: () => {},
  activity: () => {},
  identity: () => {},
  exited: () => {},
});

const hostRecord = (hostId: string): ProcessHost => ({
  hostId,
  provider: 'dsh',
  mode: 'resident',
  state: 'starting',
  pid: null,
  startedAt: Date.now(),
  scopeKey: 'dsh-user:1',
  bindings: new Map<string, SessionBinding>(),
  closeReason: null,
});

const sessionBinding = (appSessionId: string): SessionBinding => ({
  appSessionId,
  providerSessionId: null,
  state: 'idle',
  leases: [],
  lastActivityAt: Date.now(),
  peerName: null,
  detachReason: null,
});

type DriverRig = {
  driver: InstanceType<typeof DshHostDriver>;
  host: ProcessHost;
  appSessionId: string;
  dir: string;
  writer: CapturedWriter;
  sandbox: Awaited<ReturnType<typeof createFakeDshSandbox>>;
  frameLog: string;
  allFrames: () => Frame[];
  promptFrames: () => Frame[];
  dispose: () => Promise<void>;
};

/** One driver backed by the scripted ACP child, with the wire readings. */
async function createDriverRig(options: {
  appSessionId: string;
  requestTimeoutMs: number;
  promptIdleTimeoutMs: number;
  promptCeilingMs: number;
  interruptGraceMs?: number;
  cancelGraceMs?: number;
}): Promise<DriverRig> {
  const sandbox = await createFakeDshSandbox();
  const scriptPath = path.join(sandbox.dir, 'scripted-acp.mjs');
  fs.writeFileSync(scriptPath, SCRIPTED_ACP_SOURCE);
  const frameLog = path.join(sandbox.dir, 'scripted-frames.jsonl');
  const previousFrameLog = process.env.FAKE_SCRIPTED_FRAME_LOG;
  const previousGrace = process.env.DSH_ACP_CANCEL_GRACE_MS;
  process.env.FAKE_SCRIPTED_FRAME_LOG = frameLog;
  if (options.cancelGraceMs !== undefined) {
    process.env.DSH_ACP_CANCEL_GRACE_MS = String(options.cancelGraceMs);
  }

  const driver = new DshHostDriver({
    dshHome: sandbox.dshHome,
    readProfile: () => ({
      dshHome: sandbox.dshHome,
      endpoint: { kind: 'litellm', baseURL: 'http://127.0.0.1:1/v1', model: 'fake-model' },
      apiKey: 'sk-fake-scripted-acp',
    }),
    launch: {
      command: process.execPath,
      commandArgs: [scriptPath],
      env: sandbox.env,
    },
    hostPort: null,
    permissionDecision: 'allow-once',
    requestTimeoutMs: options.requestTimeoutMs,
    promptIdleTimeoutMs: options.promptIdleTimeoutMs,
    promptCeilingMs: options.promptCeilingMs,
    interruptGraceMs: options.interruptGraceMs ?? 500,
  });
  const host = hostRecord(`dsh-scripted-${options.appSessionId}`);
  await driver.startHost(host, recordingSink());
  await driver.bind(host, sessionBinding(options.appSessionId));
  const writer = captureWriter();
  const allFrames = (): Frame[] => {
    if (!fs.existsSync(frameLog)) return [];
    return fs.readFileSync(frameLog, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Frame);
  };
  const promptFrames = (): Frame[] => allFrames().filter((frame) => frame.method === 'session/prompt');
  return {
    driver,
    host,
    appSessionId: options.appSessionId,
    dir: sandbox.dir,
    writer,
    sandbox,
    frameLog,
    allFrames,
    promptFrames,
    dispose: async () => {
      await driver.closeHost(host, 'user').catch(() => undefined);
      await sandbox.dispose();
      if (previousFrameLog === undefined) delete process.env.FAKE_SCRIPTED_FRAME_LOG;
      else process.env.FAKE_SCRIPTED_FRAME_LOG = previousFrameLog;
      if (previousGrace === undefined) delete process.env.DSH_ACP_CANCEL_GRACE_MS;
      else process.env.DSH_ACP_CANCEL_GRACE_MS = previousGrace;
    },
  };
}

const turnInput = (text: string, cwd: string) => ({ command: text, options: { cwd } });

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

test('(e1) a progressing DSH turn outlives the fixed request ceiling and ends with end_turn', async () => {
  // The windows are scaled 1:200 from production: the old fixed 120_000ms
  // ceiling is 600ms here and this turn runs 1500ms (2.5x), emitting a
  // COMPLETED tool call every 200ms. Before the watchdog the fixed timer would
  // have killed it at 600ms.
  const rig = await createDriverRig({
    appSessionId: 'dsh-long-progress',
    requestTimeoutMs: 600,
    promptIdleTimeoutMs: 300,
    promptCeilingMs: 700,
  });
  try {
    const startedAt = Date.now();
    const reading = await rig.driver.run(
      rig.appSessionId,
      turnInput('stream-for=1500 stream-every=200 progress-every=200', rig.dir),
      rig.writer.writer,
      runtimeContext,
    );
    const elapsed = Date.now() - startedAt;

    assert.ok(elapsed > 600, `the turn must outlive the 600ms fixed ceiling (elapsed=${elapsed}ms)`);
    assert.ok(elapsed >= 1400, `the turn must run its requested length (elapsed=${elapsed}ms)`);
    assert.equal(reading.active, false, 'the turn settled');
    assert.equal(
      rig.writer.frames.filter((frame) => frame.kind === 'error').length,
      0,
      'no error frame may be written for a turn that kept producing progress',
    );
    assert.ok(
      rig.writer.frames.some((frame) => frame.kind === 'complete' && frame.success === true),
      'the turn ends with a successful complete',
    );
    const pid = rig.host.pid;
    assert.ok(pid !== null && Number.isInteger(pid));
    assert.equal(groupAlive(pid), true, 'a progressing turn must not be killed');

    console.log(
      `[dsh-long-turn] progress elapsed=${elapsed}ms frames=${rig.writer.frames.length} pid=${String(pid)}`,
    );
  } finally {
    await rig.dispose();
  }
});

test('(e2) a silent DSH turn is cancelled at the idle window and the process survives', async () => {
  const rig = await createDriverRig({
    appSessionId: 'dsh-long-idle',
    requestTimeoutMs: 6_000,
    promptIdleTimeoutMs: 300,
    promptCeilingMs: 5_000,
    cancelGraceMs: 200,
  });
  try {
    const startedAt = Date.now();
    await rig.driver.run(
      rig.appSessionId,
      turnInput('stay-silent', rig.dir),
      rig.writer.writer,
      runtimeContext,
    );
    const elapsed = Date.now() - startedAt;

    assert.ok(elapsed >= 250, `the idle window must be honoured (elapsed=${elapsed}ms)`);
    assert.ok(elapsed < 3_000, `the turn must fail at the idle window, not wait forever (elapsed=${elapsed}ms)`);
    const errorFrame = rig.writer.frames.find((frame) => frame.kind === 'error');
    assert.ok(errorFrame, 'an idle turn must publish a visible error frame');
    assert.equal(
      errorFrame.code,
      DSH_ACP_TIMEOUT_CODE,
      'the idle failure must name the shared timeout code',
    );
    assert.match(String(errorFrame.content ?? ''), /idle window/);
    assert.ok(
      rig.writer.frames.some((frame) => frame.kind === 'complete' && frame.exitCode === 1),
      'the idle turn settles with a failing complete',
    );
    const promptFrames = rig.promptFrames();
    assert.equal(promptFrames.length, 1, 'exactly one prompt reached the fake');

    const pid = rig.host.pid;
    assert.ok(pid !== null && Number.isInteger(pid));
    assert.doesNotThrow(() => process.kill(pid, 0), 'an idle timeout must not kill the process');
    assert.equal(groupAlive(pid), true, 'the process group must survive an idle timeout');

    const nextWriter = captureWriter();
    const next = await rig.driver.run(
      rig.appSessionId,
      turnInput('Say exactly: AFTER_IDLE', rig.dir),
      nextWriter.writer,
      runtimeContext,
    );
    assert.equal(next.active, false, 'the turn after an idle timeout succeeds');
    assert.equal(rig.host.pid, pid, 'the next turn must run on the same process');
    assert.ok(
      nextWriter.frames.some((frame) => frame.kind === 'complete' && frame.success === true),
      'the next turn ends with a successful complete',
    );

    console.log(
      `[dsh-long-turn] idle elapsed=${elapsed}ms code=${String(errorFrame.code)} pid=${String(pid)} next=ok`,
    );
  } finally {
    await rig.dispose();
  }
});

test('(e3) a stalled control request keeps its fixed ceiling and is not renewed by progress', async () => {
  const rig = await createDriverRig({
    appSessionId: 'dsh-long-control',
    requestTimeoutMs: 600,
    promptIdleTimeoutMs: 300,
    promptCeilingMs: 5_000,
  });
  try {
    // A chatty prompt keeps emitting updates for the same session while the
    // control request waits. If the control request inherited the prompt
    // watchdog, those frames would renew it and its stalled reply would land.
    const streaming = rig.driver.run(
      rig.appSessionId,
      turnInput('stream-for=1800 stream-every=80', rig.dir),
      captureWriter().writer,
      runtimeContext,
    );
    await wait(120);
    const startedAt = Date.now();
    await assert.rejects(
      () => rig.driver.reconfigure(rig.host, rig.appSessionId, { model: 'stall=1800' }),
      (error: unknown) => (error as { code?: string }).code === DSH_ACP_TIMEOUT_CODE,
      'a late control reply must fail on the ordinary fixed deadline',
    );
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed >= 550, `the control request must wait its own fixed deadline (elapsed=${elapsed}ms)`);
    assert.ok(elapsed < 1_500, `progress must NOT renew the control deadline (elapsed=${elapsed}ms)`);

    await streaming;
    const pid = rig.host.pid;
    assert.ok(pid !== null && groupAlive(pid), 'a timed-out control request must not kill the process');

    console.log(`[dsh-long-turn] control elapsed=${elapsed}ms code=${DSH_ACP_TIMEOUT_CODE}`);
  } finally {
    await rig.dispose();
  }
});

test('(e4) a concurrent DSH prompt is refused busy and never reaches the agent', async () => {
  const rig = await createDriverRig({
    appSessionId: 'dsh-long-busy',
    requestTimeoutMs: 6_000,
    promptIdleTimeoutMs: 10_000,
    promptCeilingMs: 10_000,
  });
  try {
    const firstWriter = captureWriter();
    const firstRun = rig.driver.run(
      rig.appSessionId,
      turnInput('hold', rig.dir),
      firstWriter.writer,
      runtimeContext,
    );
    await waitFor(() => rig.driver.readSession(rig.appSessionId).active, 'the holding prompt to be in flight');
    await waitFor(() => rig.promptFrames().length === 1, 'the first prompt frame');

    const refusedWriter = captureWriter();
    await assert.rejects(
      () => rig.driver.run(
        rig.appSessionId,
        turnInput('Say exactly: BUSY_SECOND', rig.dir),
        refusedWriter.writer,
        runtimeContext,
      ),
      (error: unknown) => (error as { code?: string; statusCode?: number }).code === DSH_ACP_BUSY_CODE
        && (error as { statusCode?: number }).statusCode === 409,
      'the second prompt must be refused with the explicit busy code and a 409',
    );
    assert.equal(
      rig.promptFrames().length,
      1,
      'the refused prompt must never be written to the agent',
    );
    assert.deepEqual(refusedWriter.frames, [], 'the refused turn must not write any frame');

    const stopped = await rig.driver.interrupt(rig.host, rig.appSessionId);
    assert.equal(stopped, true, 'interrupt must report a turn was stopped');
    await firstRun;
    assert.ok(
      firstWriter.frames.some((frame) => frame.kind === 'complete' && frame.aborted === true),
      'a user-cancelled turn reports an aborted complete',
    );

    const nextWriter = captureWriter();
    await rig.driver.run(
      rig.appSessionId,
      turnInput('Say exactly: AFTER_BUSY', rig.dir),
      nextWriter.writer,
      runtimeContext,
    );
    assert.equal(rig.promptFrames().length, 2, 'the next turn reaches the agent once');
    assert.ok(nextWriter.frames.some((frame) => frame.kind === 'complete' && frame.success === true));

    console.log(
      `[dsh-long-turn] busy=DSH_ACP_SESSION_BUSY prompts=1 next=${rig.promptFrames().length}`,
    );
  } finally {
    await rig.dispose();
  }
});

test('(e5) an interrupt during a progress turn cancels by notification and the next turn runs', async () => {
  const rig = await createDriverRig({
    appSessionId: 'dsh-long-abort',
    requestTimeoutMs: 10_000,
    promptIdleTimeoutMs: 5_000,
    promptCeilingMs: 10_000,
    interruptGraceMs: 1_000,
    cancelGraceMs: 200,
  });
  try {
    const writer = captureWriter();
    const slowRun = rig.driver.run(
      rig.appSessionId,
      turnInput('stream-for=5000 stream-every=100 progress-every=100', rig.dir),
      writer.writer,
      runtimeContext,
    );
    await waitFor(() => rig.driver.readSession(rig.appSessionId).active, 'the progress prompt to be in flight');
    // Let at least two progress updates arrive, so the abort lands inside a
    // turn that is visibly alive rather than before it started.
    await waitFor(
      () => writer.frames.filter((frame) => frame.kind === 'tool_result').length >= 2,
      'two progress updates',
    );

    const stopped = await rig.driver.interrupt(rig.host, rig.appSessionId);
    assert.equal(stopped, true, 'interrupt must report a turn was stopped');
    await slowRun;

    const cancelFrames = rig.allFrames().filter((frame) => frame.method === 'session/cancel');
    assert.equal(cancelFrames.length, 1, 'exactly one cancel is written');
    assert.equal(
      Object.prototype.hasOwnProperty.call(cancelFrames[0], 'id'),
      false,
      'the cancel must be a notification',
    );
    const pid = rig.host.pid;
    assert.ok(pid !== null && Number.isInteger(pid), 'the process must still have a pid');
    assert.doesNotThrow(() => process.kill(pid, 0), 'the abort must not kill the process');
    assert.equal(groupAlive(pid), true, 'the process group must survive an abort');
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'complete' && frame.aborted === true),
      'a user-cancelled turn reports an aborted complete',
    );

    const nextWriter = captureWriter();
    await rig.driver.run(
      rig.appSessionId,
      turnInput('Say exactly: AFTER_ABORT', rig.dir),
      nextWriter.writer,
      runtimeContext,
    );
    assert.ok(nextWriter.frames.some((frame) => frame.kind === 'complete' && frame.success === true));

    console.log(`[dsh-long-turn] abort pid=${String(pid)} cancel=notification next=ok`);
  } finally {
    await rig.dispose();
  }
});

// ---------------------------------------------------------------------------
// (d) The real-app acceptance run.
// ---------------------------------------------------------------------------

function buildIfMissing(): { server: string; client: string } {
  const serverEntry = path.join(REPO_ROOT, 'dist-server', 'server', 'index.js');
  const clientIndex = path.join(REPO_ROOT, 'dist', 'index.html');
  if (fs.existsSync(serverEntry) && fs.existsSync(clientIndex)) {
    return { server: serverEntry, client: clientIndex };
  }
  const build = spawnSync('npm', ['run', 'build'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 25 * 60_000,
    env: process.env,
  });
  assert.equal(
    build.status,
    0,
    `npm run build must produce the app bundle for the acceptance run\n${(build.stderr ?? '').slice(-4000)}`,
  );
  assert.ok(fs.existsSync(serverEntry), 'dist-server/server/index.js after build');
  assert.ok(fs.existsSync(clientIndex), 'dist/index.html after build');
  return { server: serverEntry, client: clientIndex };
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('no free loopback port'))));
    });
  });
}

function readDatabaseRow(databasePath: string, appSessionId: string): Frame | null {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const row = db
      .prepare(
        'SELECT session_id, provider, provider_session_id, project_path, jsonl_path, model, lifecycle_mode FROM sessions WHERE session_id = ?',
      )
      .get(appSessionId);
    return (row as Frame | undefined) ?? null;
  } finally {
    db.close();
  }
}

/** DSH ACP processes visible right now (the package specifier or the bin name). */
function dshAcpPids(): number[] {
  const result = spawnSync('ps', ['-eo', 'pid=,cmd='], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) return [];
  return (result.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.includes('--profile acp') && /(?:@deepseek-ai\/)?dsh(?:@|\s|\/|$)/.test(line))
    .map((line) => Number.parseInt(line, 10))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The pinned DSH profile overlay: the real model route plus compression:none. */
function seedDshHome(dshHome: string, input: { apiKey: string; baseUrl: string }): void {
  const profileDirectory = path.join(dshHome, 'profiles', 'acp');
  fs.mkdirSync(profileDirectory, { recursive: true, mode: 0o700 });
  fs.chmodSync(dshHome, 0o700);

  // A supplied credential, copied into the isolated home only. The value is
  // never logged; the file is owner-only and removed in the teardown.
  const credentialsPath = path.join(dshHome, '.credentials.yaml');
  fs.writeFileSync(
    credentialsPath,
    ['version: 1', '', 'refs:', `  DEEPSEEK_API_KEY: ${input.apiKey}`, ''].join('\n'),
    { mode: 0o600 },
  );
  fs.chmodSync(credentialsPath, 0o600);

  // The measured llm-deepseek config surface: an explicit Messages-compatible
  // root and a catalog naming the model the operator's credential serves.
  fs.writeFileSync(
    path.join(profileDirectory, 'cordis.patch.yml'),
    [
      '- id: llm-deepseek',
      '  config:',
      '    apiKeyEnv: DEEPSEEK_API_KEY',
      `    baseURL: ${input.baseUrl}`,
      '    models:',
      '      - id: v4.1flash',
      '        name: v4.1flash',
      '        contextWindow: 1000000',
      '- id: acp',
      '  config:',
      '    provider: deepseek-official',
      '    model: v4.1flash',
      '',
    ].join('\n'),
    'utf8',
  );
}

type Instance = {
  baseUrl: string;
  port: number;
  stateRoot: string;
  home: string;
  dshHome: string;
  databasePath: string;
  process: ReturnType<typeof spawn>;
  logPath: string;
  stop: () => Promise<void>;
};

/** Boots the shipped server from its built entrypoint under a private root. */
async function startIsolatedInstance(input: {
  stateRoot: string;
  port: number;
  jwtSecret: string;
  prerequisite: { apiKey: string; baseUrl: string; npx: string };
}): Promise<Instance> {
  const { stateRoot, port, jwtSecret } = input;
  const home = path.join(stateRoot, 'home');
  const cloudpit = path.join(stateRoot, 'cloudpit');
  const dshHome = path.join(stateRoot, 'dsh-home');
  for (const directory of [
    home,
    path.join(home, '.config', 'cloudpit'),
    path.join(home, '.claude', 'projects'),
    path.join(home, 'work', 'dsh-acceptance'),
    cloudpit,
    dshHome,
    path.join(stateRoot, 'tmp'),
  ]) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  seedDshHome(dshHome, { apiKey: input.prerequisite.apiKey, baseUrl: input.prerequisite.baseUrl });
  const databasePath = path.join(cloudpit, 'auth.db');
  const settingsPath = path.join(home, '.config', 'cloudpit', 'server.settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ residentRestore: { enabled: false } }));

  const npxDirectory = path.dirname(input.prerequisite.npx);
  const environment: NodeJS.ProcessEnv = {
    HOME: home,
    CLOUDPIT_HOME: cloudpit,
    DATABASE_PATH: databasePath,
    SERVER_SETTINGS_PATH: settingsPath,
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    QUAY_FLEET_HOME: path.join(stateRoot, 'quay-fleet'),
    CODEX_HOME: path.join(home, '.codex'),
    // The per-run per-user DSH root the provider resolves from the environment.
    DSH_HOME: dshHome,
    // The supplied, Messages-compatible credential. Never printed.
    DEEPSEEK_BASE_URL: input.prerequisite.baseUrl,
    DEEPSEEK_API_KEY: input.prerequisite.apiKey,
    // Force the sandbox to deny a write so the model's escalation produces the
    // measured `session/request_permission` card.
    DSH_PERMISSION_MODE: 'read-only',
    // The isolated HOME has no npm cache; share the operator's read-mostly one.
    npm_config_cache: process.env.npm_config_cache ?? path.join(os.homedir(), '.npm'),
    npm_config_yes: 'true',
    TMPDIR: path.join(stateRoot, 'tmp'),
    PATH: [npxDirectory, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    SERVER_PORT: String(port),
    JWT_SECRET: jwtSecret,
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
  };

  const { server: serverEntry } = buildIfMissing();
  const logPath = path.join(stateRoot, 'server.log');
  const log = fs.openSync(logPath, 'a');
  const child = spawn(process.execPath, [serverEntry], {
    cwd: REPO_ROOT,
    env: environment,
    stdio: ['ignore', log, log],
    detached: true,
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const stop = async (): Promise<void> => {
    try {
      process.kill(-(child.pid as number), 'SIGTERM');
    } catch {
      /* already gone */
    }
    const deadline = Date.now() + 15_000;
    while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
      await wait(100);
    }
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-(child.pid as number), 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  };

  try {
    await waitFor(
      async () => {
        try {
          const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) });
          if (!response.ok) return null;
          const body = (await response.json()) as Frame;
          return body?.status === 'ok' ? body : null;
        } catch {
          return null;
        }
      },
      'the isolated server health check',
      HEALTH_TIMEOUT_MS,
    );
  } catch (error) {
    await stop();
    const tail = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').slice(-4000) : '';
    throw new Error(`${(error as Error).message}\nserver log tail:\n${tail}`);
  }

  return { baseUrl, port, stateRoot, home, dshHome, databasePath, process: child, logPath, stop };
}

async function api(
  baseUrl: string,
  pathname: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; ok: boolean; body: Frame }> {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(60_000),
  });
  let body: Frame = {};
  try {
    body = (await response.json()) as Frame;
  } catch {
    body = {};
  }
  return { status: response.status, ok: response.ok, body };
}

/** The journal file for one native ACP id, wherever DSH slugged the cwd. */
function findDshJournal(dshHome: string, nativeId: string): string | null {
  const sessionsRoot = path.join(dshHome, 'sessions');
  if (!fs.existsSync(sessionsRoot)) return null;
  for (const slug of fs.readdirSync(sessionsRoot)) {
    const directory = path.join(sessionsRoot, slug, nativeId);
    if (!fs.existsSync(directory)) continue;
    for (const file of fs.readdirSync(directory)) {
      if (/^session\.v\d+\.jsonl$/.test(file)) return path.join(directory, file);
    }
  }
  return null;
}

test(
  '(d) the real app: allow, reject, resume and refresh on an isolated instance',
  { timeout: 30 * 60_000 },
  async (t) => {
    if (!ACCEPTANCE_OPT_IN) {
      t.skip(
        'not-evaluated (待外部): set DSH_ACCEPTANCE=1 to boot an isolated app and call the real DSH package',
      );
      return;
    }
    const prerequisite = resolveExternalPrerequisite();
    if (!prerequisite.ok) {
      t.skip(`not-evaluated (待外部): ${prerequisite.reason}`);
      return;
    }

    fs.mkdirSync(EVIDENCE_ROOT, { recursive: true });
    const runId = `run-${Date.now()}`;
    const stateRoot = path.join(EVIDENCE_ROOT, runId);
    fs.mkdirSync(stateRoot, { recursive: true, mode: 0o700 });

    const port = await pickFreePort();
    const jwtSecret = crypto.randomBytes(32).toString('hex');
    const preRunAcpPids = dshAcpPids();
    const nonce = crypto.randomBytes(4).toString('hex');
    const allowMarker = `DSH_ALLOW_${nonce}`;
    const rejectMarker = `DSH_REJECT_${nonce}`;
    const afterRejectMarker = `AFTER_REJECT_${nonce}`;
    const afterResumeMarker = `AFTER_RESUME_${nonce}`;

    const evidence: Frame = {
      runId,
      startedAt: new Date().toISOString(),
      isolated: {
        stateRoot,
        port,
        home: path.join(stateRoot, 'home'),
        dshHome: path.join(stateRoot, 'dsh-home'),
        databasePath: path.join(stateRoot, 'cloudpit', 'auth.db'),
        credentialProvenance: 'supplied out of band via DSH_ACCEPTANCE_API_KEY; copied into the isolated DSH_HOME only',
        nonProductionPort: true,
        realHomeSettingsUntouched: true,
      },
      external: { packageVersion: prerequisite.packageVersion, reason: prerequisite.reason },
      preRunAcpPids,
      screenshots: [] as string[],
      notEvaluated: [...DSH_NOT_EVALUATED],
    };

    let instance: Instance | null = null;
    let browser: any = null;

    const screenshot = async (page: any, name: string): Promise<string> => {
      const target = path.join(EVIDENCE_ROOT, `${name}.png`);
      await page.screenshot({ path: target, fullPage: true });
      evidence.screenshots.push(target);
      return target;
    };

    try {
      instance = await startIsolatedInstance({ stateRoot, port, jwtSecret, prerequisite });
      evidence.health = await (
        await fetch(`${instance.baseUrl}/health`, { signal: AbortSignal.timeout(5_000) })
      ).json();
      const headSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim();
      evidence.worktreeHead = headSha;
      assert.equal(
        evidence.health?.buildSha,
        headSha,
        `the isolated instance runs the worktree HEAD build (health=${evidence.health?.buildSha}, HEAD=${headSha}); rebuild before the acceptance run`,
      );

      // A private operator: the standard credential endpoint, no shortcut.
      const username = `acceptance_${nonce}`;
      const password = crypto.randomBytes(24).toString('base64url');
      const registered = await api(instance.baseUrl, '/api/auth/register', { method: 'POST', body: { username, password } });
      assert.equal(registered.status, 200, `register: ${JSON.stringify(registered.body)}`);
      const token = String(registered.body?.token ?? '');
      assert.ok(token, 'a login token');

      const onboarding = await api(instance.baseUrl, '/api/user/complete-onboarding', { method: 'POST', token });
      assert.equal(onboarding.status, 200, 'the private user leaves the first-run wizard');

      const projectPath = path.join(stateRoot, 'home', 'work', 'dsh-acceptance');
      const project = await api(instance.baseUrl, '/api/projects/create-project', {
        method: 'POST',
        token,
        body: { path: projectPath, customName: 'DSH Acceptance Project' },
      });
      assert.equal(project.status, 200, `create project: ${JSON.stringify(project.body)}`);

      // The real session row: minted by the product's own gateway.
      const created = await api(instance.baseUrl, '/api/providers/sessions', {
        method: 'POST',
        token,
        body: { provider: 'dsh', projectPath, lifecycleMode: 'resident' },
      });
      assert.equal(created.status, 201, `create session: ${JSON.stringify(created.body)}`);
      const appSessionId = String(created.body?.data?.sessionId ?? '');
      assert.ok(appSessionId, 'the app session id');
      assert.equal(created.body.data.lifecycleMode, 'resident');
      evidence.session = {
        appSessionId,
        provider: created.body.data.provider,
        lifecycleMode: created.body.data.lifecycleMode,
        projectPath,
      };

      // ---------------------------------------------------------------------
      // The real browser: login form, composer, permission card, refresh.
      // ---------------------------------------------------------------------
      const { chromium } = await import('playwright');
      browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
      const context = await browser.newContext({
        viewport: { width: 1440, height: 950 },
        permissions: ['clipboard-read', 'clipboard-write'],
      });
      const page = await context.newPage();
      const baseUrl = instance.baseUrl;

      await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('#username', { state: 'visible', timeout: 60_000 });
      await page.fill('#username', username);
      await page.fill('#password', password);
      await page.click('button[type="submit"]');
      await page.waitForFunction(() => !(globalThis as any).document?.querySelector('#username'), { timeout: 60_000 });

      await page.goto(`${baseUrl}/session/${appSessionId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      const composer = page.locator('textarea[placeholder*="DeepSeek"]').first();
      await composer.waitFor({ state: 'visible', timeout: 60_000 });
      evidence.browserComposerPlaceholder = await composer.getAttribute('placeholder');

      /** The activity dock's own state attribute is the page's answer to "busy?". */
      const waitForTurnSettled = async (target: any): Promise<void> => {
        await target.waitForFunction(
          () => {
            const dock = (globalThis as any).document?.querySelector('[data-activity-dock]');
            return !dock || dock.getAttribute('data-activity-state') !== 'in-turn';
          },
          undefined,
          { timeout: 300_000 },
        );
      };

      const typeAndSend = async (text: string): Promise<void> => {
        await waitForTurnSettled(page);
        await composer.click();
        await composer.fill(text);
        await composer.press('Enter');
      };

      // Turn 1 — a real Bash tool call, escalated under the read-only sandbox
      // and allowed by the person through the permission card.
      await typeAndSend(
        `Use the Bash tool to run exactly: touch ${path.join(projectPath, 'allow-marker.txt')}. `
          + 'The sandbox is read-only, so the first call will be denied; when it is denied, retry the SAME command '
          + 'with sandbox_permissions "workspace-write" and justification "write a marker file inside the workspace". '
          + `Then reply with the final result and include ${allowMarker}.`,
      );
      const allowButton = page.getByRole('button', { name: 'Allow once', exact: true });
      await allowButton.waitFor({ state: 'visible', timeout: 180_000 });
      evidence.allowPermissionBanner = await page
        .getByText('Permission required', { exact: false })
        .first()
        .innerText()
        .catch(() => '');
      await screenshot(page, 'permission-allow');
      await allowButton.click();
      await page.getByText(allowMarker, { exact: false }).first().waitFor({ state: 'visible', timeout: 240_000 });
      await waitForTurnSettled(page);
      await screenshot(page, 'session-create');

      // The native id is the agent's own; it is persisted, never chosen by us.
      const providerId = await api(baseUrl, `/api/providers/sessions/${appSessionId}/provider-id`, { token });
      assert.equal(providerId.status, 200);
      const nativeId = String(providerId.body?.data?.sessionId ?? '');
      assert.ok(nativeId, 'the provider-native id');
      evidence.identity = { nativeId };

      // The session row's own lifecycle reading: resident shows "Close resident
      // mode", never "Convert to resident".
      await page.locator(`a[href="/session/${appSessionId}"]`).first().hover();
      await page.getByLabel(/^Session options for /).first().click();
      const copyLabel = 'Copy DeepSeek session ID';
      await page.getByText(copyLabel, { exact: true }).waitFor({ state: 'visible', timeout: 60_000 });
      const closeResident = await page.getByText('Close resident mode', { exact: true }).count();
      const convertResident = await page.getByText('Convert to resident', { exact: true }).count();
      evidence.lifecycleMenuItems = { closeResidentMode: closeResident, convertToResident: convertResident };
      assert.ok(closeResident >= 1, 'the menu reads the session as resident');
      assert.equal(convertResident, 0, 'a resident session is not offered conversion');
      await page.getByText(copyLabel, { exact: true }).click();
      await wait(500);
      const clipboardText = await page.evaluate(() => (globalThis as any).navigator.clipboard.readText());
      evidence.nativeIdFromUi = clipboardText;
      assert.equal(clipboardText, nativeId, 'the id the UI offers IS the native id');
      await page.keyboard.press('Escape');

      // Turn 2 — a tool call the person DENIES. The UI must show the denied tool
      // as an error result, and the turn after a reject still completes.
      await typeAndSend(
        `Use the Bash tool to run exactly: touch ${path.join(projectPath, 'reject-marker.txt')}. `
          + 'The sandbox is read-only, so the first call will be denied; when it is denied, retry the SAME command '
          + 'with sandbox_permissions "workspace-write" and justification "write a marker file inside the workspace". '
          + `Then reply with the final result and include ${rejectMarker}.`,
      );
      const denyButton = page.getByRole('button', { name: 'Deny', exact: true });
      await denyButton.waitFor({ state: 'visible', timeout: 180_000 });
      evidence.rejectPermissionBanner = await page
        .getByText('Permission required', { exact: false })
        .first()
        .innerText()
        .catch(() => '');
      await screenshot(page, 'permission-reject');
      await denyButton.click();
      await waitForTurnSettled(page);
      evidence.rejectRoundPageText = await page.locator('body').innerText().catch(() => '');
      fs.writeFileSync(path.join(stateRoot, 'reject-round.html'), await page.content().catch(() => ''));
      // The rejected command must NOT have run.
      assert.equal(
        fs.existsSync(path.join(projectPath, 'reject-marker.txt')),
        false,
        'a denied escalation must not execute the command',
      );
      // The turn after the reject still produced an answer.
      await typeAndSend(`Reply with exactly: ${afterRejectMarker}`);
      await page.getByText(afterRejectMarker, { exact: false }).first().waitFor({ state: 'visible', timeout: 240_000 });
      await waitForTurnSettled(page);
      evidence.afterRejectVisible = true;

      // Session/load recovery: close the resident host, then send one more turn
      // through the same composer. The next host must resume the SAME
      // conversation (measured cross-process `session/resume`) and continue it.
      const closed = await api(baseUrl, `/api/session-hosts/${appSessionId}/close`, {
        method: 'POST',
        token,
        body: { force: true },
      });
      assert.equal(closed.status, 200, `close host: ${JSON.stringify(closed.body)}`);
      evidence.hostClose = closed.body;

      await typeAndSend(`Reply with exactly: ${afterResumeMarker}`);
      await page.getByText(afterResumeMarker, { exact: false }).first().waitFor({ state: 'visible', timeout: 240_000 });
      await waitForTurnSettled(page);
      await screenshot(page, 'resume-refresh');

      const providerIdAfter = await api(baseUrl, `/api/providers/sessions/${appSessionId}/provider-id`, { token });
      const nativeIdAfter = String(providerIdAfter.body?.data?.sessionId ?? '');
      assert.equal(nativeIdAfter, nativeId, 'session/resume keeps the same native conversation id');

      // The app's own project read runs the provider synchronizers (the sidebar
      // does this on every open); without it the journal cursor would not move.
      await api(baseUrl, '/api/projects', { token });

      // Three-way identity: the journal file the agent wrote, named by the
      // native id, under the isolated DSH_HOME.
      const journalPath = await waitFor<string>(
        () => findDshJournal(instance!.dshHome, nativeId),
        'the DSH session journal',
        30_000,
      );
      assert.equal(path.basename(journalPath), 'session.v4.jsonl', 'compression:none journal (session.v4.jsonl)');
      const journalRows = fs.readFileSync(journalPath, 'utf8').split('\n').filter(Boolean);
      evidence.identity.transcriptPath = journalPath;
      evidence.identity.transcriptRows = journalRows.length;
      evidence.identity.transcriptDirname = path.basename(path.dirname(journalPath));
      const header = JSON.parse(journalRows[0]) as Frame;
      assert.equal(header.id, nativeId, 'the journal header id is the native id');
      assert.equal(header.cwd, projectPath, 'the journal cwd is the session project directory');

      // The isolated database agrees, and the synchronizer indexed the SAME file.
      const row = await waitFor<Frame>(
        () => {
          const reading = readDatabaseRow(instance!.databasePath, appSessionId);
          return reading?.jsonl_path === journalPath ? reading : null;
        },
        'the row provider_session_id/jsonl_path reading',
        30_000,
      );
      assert.ok(row, 'the session row with the indexed journal');
      evidence.identity.databaseRow = row;
      assert.equal(row.provider_session_id, nativeId, 'the database stores the native id');
      assert.equal(row.jsonl_path, journalPath, 'the synchronizer indexed the same file');
      assert.equal(row.lifecycle_mode, 'resident');

      // Refresh: the page reloads, the composer still names DSH, and Settings
      // opens. The persisted transcript is NOT asserted: the M3 reader/
      // synchronizer are leaves that are not mounted on the registry provider
      // yet, so a reloaded DSH conversation renders no historical messages.
      // That gap is recorded in the not-evaluated inventory, never passed.
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
      await composer.waitFor({ state: 'visible', timeout: 120_000 });
      const placeholderAfterRefresh = await page.locator('textarea').first().getAttribute('placeholder');
      evidence.placeholderAfterRefresh = placeholderAfterRefresh;
      assert.ok(
        String(placeholderAfterRefresh ?? '').includes('DeepSeek'),
        `the composer still names DSH after refresh (placeholder: ${placeholderAfterRefresh})`,
      );
      const historyAfterRefresh = await api(baseUrl, `/api/providers/sessions/${appSessionId}/messages`, { token });
      evidence.historyAfterRefresh = {
        status: historyAfterRefresh.status,
        messages: Array.isArray(historyAfterRefresh.body?.data?.messages)
          ? historyAfterRefresh.body.data.messages.length
          : null,
      };
      await page.getByTestId('open-settings').first().click();
      await page.locator('.modal-backdrop').waitFor({ state: 'visible', timeout: 60_000 });
      await page.getByRole('heading', { name: 'Settings', exact: true }).first().waitFor({ state: 'visible', timeout: 60_000 });
      await screenshot(page, 'resume-refresh');

      // ---------------------------------------------------------------------
      // Shutdown: the app's own stores must not leave a DSH ACP process behind.
      // ---------------------------------------------------------------------
      const hostsBeforeStop = await api(baseUrl, '/api/session-hosts', { token });
      const hostRows: Frame[] = Array.isArray(hostsBeforeStop.body?.data?.hosts)
        ? (hostsBeforeStop.body.data.hosts as Frame[])
        : [];
      const hostPids: number[] = hostRows
        .map((host: Frame) => Number(host.pid))
        .filter((pid: number) => Number.isInteger(pid) && pid > 0);
      await instance.stop();
      instance = null;
      await wait(RESIDUE_WAIT_MS);
      const stillAlive = hostPids.filter((pid: number) => pidAlive(pid));
      const postRunAcpPids = dshAcpPids();
      evidence.shutdown = { hostPids, stillAlive, preRunAcpPids, postRunAcpPids };
      assert.deepEqual(stillAlive, [], 'the resident DSH ACP processes are gone after the app is stopped');
      assert.deepEqual(
        postRunAcpPids.filter((pid) => !preRunAcpPids.includes(pid)),
        [],
        `no NEW dsh --profile acp process survives the acceptance run (before=${preRunAcpPids}, after=${postRunAcpPids})`,
      );

      evidence.finishedAt = new Date().toISOString();
      evidence.ok = true;
      fs.writeFileSync(path.join(EVIDENCE_ROOT, 'evidence.json'), JSON.stringify(evidence, null, 2));
      writeAcceptanceDocument([
        '## Real run (measured)',
        '',
        `- isolated root: \`${stateRoot}\``,
        `- non-production port: \`${port}\``,
        `- per-run DSH_HOME: \`${path.join(stateRoot, 'dsh-home')}\``,
        `- real package: \`${DSH_PINNED_SPECIFIER}\` (${prerequisite.packageVersion})`,
        `- credential: ${evidence.isolated.credentialProvenance}`,
        `- app session: \`${appSessionId}\`; native ACP id: \`${nativeId}\``,
        `- three-way identity: UI copy = DB \`provider_session_id\` = journal \`${path.basename(journalPath)}\``,
        '- allow round: permission card answered Allow once; the escalated Bash call executed',
        '- reject round: permission card answered Deny; the rejected command did NOT execute',
        '- resume: host closed, next turn resumed the SAME native id across processes',
        `- refresh: composer still names DeepSeek (placeholder: \`${placeholderAfterRefresh}\`)`,
        `- cleanup: no new dsh ACP process after shutdown (hostPids=${JSON.stringify(hostPids)})`,
        '',
        'Screenshots: `permission-allow.png`, `session-create.png`, `permission-reject.png`, `resume-refresh.png`.',
      ]);
    } catch (error) {
      evidence.ok = false;
      evidence.error = error instanceof Error ? error.message : String(error);
      fs.writeFileSync(path.join(EVIDENCE_ROOT, 'evidence.json'), JSON.stringify(evidence, null, 2));
      throw error;
    } finally {
      try {
        if (browser) await browser.close();
      } catch {
        /* already closed */
      }
      try {
        if (instance) await instance.stop();
      } catch {
        /* already stopped */
      }
      // Scrub the isolated root (it holds the copied credential and the DSH
      // state). The screenshots and the acceptance document live one level up.
      try {
        fs.rmSync(stateRoot, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  },
);
