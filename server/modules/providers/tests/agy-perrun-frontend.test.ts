import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { agyPerRunRuntime } from '@/modules/providers/list/agy/host/agy-runtime.provider.js';
import {
  isAgySoftDenial,
  normalizeAgyHeadlessLine,
} from '@/modules/providers/list/agy/host/agy-headless-normalize.js';
import {
  createFakeAgySandbox,
  type FakeAgySandbox,
} from './helpers/fake-agy-executable.js';
import type { AnyRecord, ProviderModelsDefinition } from '@/shared/types.js';
import type { ProviderRuntimeContext, ProviderRuntimeWriter } from '@/shared/types.js';

/**
 * AC-486 — the agy PER-RUN headless fallback, end to end against the checked-in
 * fake executable, plus the frontend contract this milestone closes out.
 *
 * The runtime is driven exactly as the websocket dispatch drives it (a writer
 * that records frames, a context that maps the app session id to the
 * provider-native conversation id). Every child runs from the throwaway
 * HOME/PATH the fake helper builds, so the criterion never reads a real
 * `~/.gemini` or depends on agy being installed.
 *
 * The four arms that make the reading non-circular:
 *   1. two turns, two processes, ONE conversation id — the second process only
 *      sees that id because the runtime passed `--conversation`;
 *   2. a tool step becomes a `tool_use` + `tool_result` pair with the measured
 *      parameters/output;
 *   3. the measured SOFT DENIAL (`status: "SUCCESS"`, empty response,
 *      `denied_actions`) is a visible failure, never an empty successful turn;
 *   4. abort stops the process group and sends no terminal `complete` (the
 *      websocket abort handler owns that frame).
 */

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../../..');

/** A writer that records every frame the runtime emits. */
type Recorder = {
  frames: AnyRecord[];
  nativeSessionIds: string[];
  writer: ProviderRuntimeWriter;
};

const createRecorder = (): Recorder => {
  const frames: AnyRecord[] = [];
  const nativeSessionIds: string[] = [];
  return {
    frames,
    nativeSessionIds,
    writer: {
      send(data: unknown): void {
        if (data && typeof data === 'object') {
          frames.push(data as AnyRecord);
        }
      },
      setSessionId(id: string): void {
        nativeSessionIds.push(id);
      },
      userId: null,
    },
  };
};

/** The app→provider session mapping the real context reads from the DB. */
const createContext = (lookups: Map<string, string>): ProviderRuntimeContext => ({
  resolveProviderSessionId: (sessionId) =>
    typeof sessionId === 'string' ? (lookups.get(sessionId) ?? null) : null,
  resolveResumeModel: async (_sessionId, requestedModel) => requestedModel ?? undefined,
  getProviderModels: async () => ({ OPTIONS: [] } as unknown as ProviderModelsDefinition),
  normalizeMessage: () => [],
  isProviderInstalled: async () => true,
});

const ENV_KEYS = ['AGY_BIN', 'HOME', 'AGY_CUSTOM_ENDPOINT_SETTINGS_PATH'] as const;

/**
 * Runs one arm inside an isolated fake-agy environment and restores the
 * process environment afterwards. The explicit endpoint-settings path is a
 * nonexistent file so an operator's own agy endpoint cannot reach a child.
 */
async function withFakeAgy<T>(run: (sandbox: FakeAgySandbox) => Promise<T>): Promise<T> {
  const sandbox = await createFakeAgySandbox();
  const saved = new Map<string, string | undefined>(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  );
  process.env.AGY_BIN = path.join(sandbox.dir, 'bin', 'agy');
  process.env.HOME = sandbox.homeDir;
  process.env.AGY_CUSTOM_ENDPOINT_SETTINGS_PATH = path.join(sandbox.dir, 'no-endpoint.json');
  try {
    return await run(sandbox);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await sandbox.dispose();
  }
}

/** Polls a predicate without depending on a fixed sleep long enough to flake. */
async function waitFor(
  predicate: () => boolean,
  budgetMs = 10_000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${label}`);
}

const frame = (
  recorder: Recorder,
  kind: string,
): AnyRecord | undefined => recorder.frames.find((entry) => entry.kind === kind);

const textFrames = (recorder: Recorder): AnyRecord[] =>
  recorder.frames.filter((entry) => entry.kind === 'text' && entry.role === 'assistant');

test('per-run headless keeps one conversation across two separate processes', async () => {
  await withFakeAgy(async (sandbox) => {
    const lookups = new Map<string, string>();
    const context = createContext(lookups);

    const first = createRecorder();
    const firstResult = await agyPerRunRuntime.run(
      'Reply with exactly M5_ONE',
      { sessionId: 'app-agy-m5', cwd: sandbox.dir, model: 'gemini-4-hydrogen-low' },
      first.writer,
      context,
    );
    assert.ok(firstResult, 'the first turn must settle with its result');

    const created = frame(first, 'session_created');
    assert.ok(created, 'a new per-run turn must announce the conversation it created');
    const conversationId = String(created.newSessionId);
    assert.match(conversationId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(first.nativeSessionIds.at(-1), conversationId, 'the writer must learn the native id');
    assert.equal(textFrames(first)[0]?.content, 'FAKE_STREAM_OK\n');
    const firstComplete = frame(first, 'complete');
    assert.equal(firstComplete?.exitCode, 0);
    assert.equal(firstComplete?.success, true);

    // The second process can only answer with the FIRST conversation id if the
    // runtime actually passed `--conversation <id>`; a missing flag makes the
    // fake mint a new id and the frame's sessionId below stops matching.
    lookups.set('app-agy-m5', conversationId);
    const second = createRecorder();
    await agyPerRunRuntime.run(
      'Reply with exactly M5_TWO',
      { sessionId: 'app-agy-m5', cwd: sandbox.dir, model: 'gemini-4-hydrogen-low' },
      second.writer,
      context,
    );

    assert.equal(frame(second, 'session_created'), undefined, 'a resumed turn must not re-announce');
    const secondText = textFrames(second)[0];
    assert.equal(secondText?.content, 'FAKE_STREAM_OK\n');
    assert.equal(secondText?.sessionId, conversationId, 'both processes must serve one conversation');
    assert.equal(frame(second, 'complete')?.success, true);
  });
});

test('per-run headless renders a tool row and refuses to disguise a soft denial', async () => {
  await withFakeAgy(async (sandbox) => {
    const context = createContext(new Map());

    const toolRun = createRecorder();
    await agyPerRunRuntime.run(
      'Run exactly this command using run_command: echo FAKE_AGY_TOOL',
      { sessionId: 'app-agy-tool', cwd: sandbox.dir },
      toolRun.writer,
      context,
    );
    const toolUse = frame(toolRun, 'tool_use');
    assert.ok(toolUse, 'a measured tool step must draw a tool row');
    assert.equal(toolUse.toolName, 'run_command');
    assert.deepEqual(toolUse.toolInput, { CommandLine: 'echo FAKE_AGY_TOOL' });
    const toolResult = frame(toolRun, 'tool_result');
    assert.ok(toolResult, 'the tool completion must be drawn as a result row');
    assert.equal(toolResult.toolId, toolUse.toolId);
    assert.equal(toolResult.isError, false);
    assert.match(String(toolResult.content), /FAKE_AGY_TOOL/);
    assert.equal(frame(toolRun, 'complete')?.success, true);

    // The measured soft-denial shape: SUCCESS + empty response + denied_actions.
    const measuredLine = JSON.stringify({
      event: 'result',
      result: {
        conversation_id: '00000000-0000-4000-8000-000000000000',
        status: 'SUCCESS',
        response: '',
        num_turns: 1,
        denied_actions: [{ action: 'command', display_name: 'Bash' }],
      },
    });
    const [measured] = normalizeAgyHeadlessLine(measuredLine);
    assert.equal(measured?.type, 'result');
    assert.ok(measured?.type === 'result' && isAgySoftDenial(measured), 'the measured shape must be read as a denial');

    const denyRun = createRecorder();
    await assert.rejects(
      () => agyPerRunRuntime.run(
        'please FAKE_AGY_SOFT_DENY',
        { sessionId: 'app-agy-deny', cwd: sandbox.dir },
        denyRun.writer,
        context,
      ),
      /auto-denied/i,
    );

    const deniedTool = frame(denyRun, 'tool_result');
    assert.equal(deniedTool?.isError, true, 'the unexecuted tool must be shown as an error');
    assert.match(String(deniedTool?.content), /denied permission/i);
    const errorFrame = frame(denyRun, 'error');
    assert.match(String(errorFrame?.content), /auto-denied/i);
    assert.match(
      String(errorFrame?.content),
      /cannot prompt for tool permission/,
      'the visible error must explain WHY the tool could not run',
    );
    assert.match(
      String(errorFrame?.content),
      /jetski: no output produced/,
      'the CLI stderr explanation must reach the user, not only the internal rejection',
    );
    const denyComplete = frame(denyRun, 'complete');
    assert.equal(denyComplete?.exitCode, 1, 'a soft denial must not complete as success');
    assert.equal(denyComplete?.success, false);
    assert.deepEqual(
      textFrames(denyRun),
      [],
      'a soft denial must not be rendered as an empty successful assistant answer',
    );
  });
});

test('per-run abort stops the process group and leaves the terminal frame to the caller', async () => {
  await withFakeAgy(async (sandbox) => {
    const context = createContext(new Map());
    const recorder = createRecorder();
    const runPromise = agyPerRunRuntime.run(
      'FAKE_AGY_SLOW',
      { sessionId: 'app-agy-abort', cwd: sandbox.dir },
      recorder.writer,
      context,
    );

    await waitFor(() => frame(recorder, 'session_created') !== undefined, 10_000, 'the slow turn to open');
    assert.equal(agyPerRunRuntime.abort('app-agy-abort'), true, 'the in-flight run must be aborted');
    assert.equal(agyPerRunRuntime.abort('app-agy-unknown'), false, 'an unknown run is not abortable');

    const settled = await Promise.race([
      runPromise.then(() => 'settled' as const),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 10_000)),
    ]);
    assert.equal(settled, 'settled', 'the aborted run must settle instead of hanging');
    assert.equal(frame(recorder, 'complete'), undefined, 'the abort caller emits the terminal complete');
  });
});

test('attachments are refused visibly instead of being silently dropped', async () => {
  await withFakeAgy(async (sandbox) => {
    const recorder = createRecorder();
    await assert.rejects(
      () => agyPerRunRuntime.run(
        'describe this image',
        { sessionId: 'app-agy-attachment', cwd: sandbox.dir, images: ['/tmp/agy-e2e.png'] },
        recorder.writer,
        createContext(new Map()),
      ),
      /cannot attach images or files/,
    );
    const errorFrame = frame(recorder, 'error');
    assert.match(String(errorFrame?.content), /cannot attach images or files/);
  });
});

test('the frontend descriptor, twelve locales and the API docs all name Antigravity', () => {
  const constants = fs.readFileSync(path.join(REPO_ROOT, 'src/shared/constants.ts'), 'utf8');
  const orderBlock = constants.slice(constants.indexOf('export const PROVIDER_ORDER'));
  const order = [...(orderBlock.match(/=\s*\[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(order, ['claude', 'codex', 'cursor', 'opencode', 'agy']);

  const descriptors = constants.slice(constants.indexOf('export const PROVIDER_DESCRIPTORS'));
  const agyDescriptor = /agy:\s*\{([\s\S]*?)\n  \},/.exec(descriptors)?.[1] ?? '';
  for (const field of [
    "displayName: 'Antigravity'",
    "vendorLabel: 'Google'",
    "loginTitle: 'Antigravity CLI Login'",
    "loginCommand: 'agy install'",
    "messageLabelKey: 'messageTypes.agy'",
  ]) {
    assert.ok(agyDescriptor.includes(field), `PROVIDER_DESCRIPTORS.agy must carry ${field}`);
  }

  const localesRoot = path.join(REPO_ROOT, 'src/modules/i18n/locales');
  const locales = fs.readdirSync(localesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.equal(locales.length, 12, `expected 12 language packs, found ${locales.length}`);
  for (const locale of locales) {
    const chat = JSON.parse(fs.readFileSync(path.join(localesRoot, locale, 'chat.json'), 'utf8')) as AnyRecord;
    const settings = JSON.parse(
      fs.readFileSync(path.join(localesRoot, locale, 'settings.json'), 'utf8'),
    ) as AnyRecord;
    const messageTypes = chat.messageTypes as AnyRecord | undefined;
    const providerSelection = chat.providerSelection as AnyRecord | undefined;
    const readyPrompt = providerSelection?.readyPrompt as AnyRecord | undefined;
    const mcpServers = settings.mcpServers as AnyRecord | undefined;
    const mcpDescription = mcpServers?.description as AnyRecord | undefined;
    const agents = settings.agents as AnyRecord | undefined;
    const account = agents?.account as AnyRecord | undefined;
    assert.ok(messageTypes?.agy, `${locale}/chat.json is missing messageTypes.agy`);
    assert.ok(readyPrompt?.agy, `${locale}/chat.json is missing providerSelection.readyPrompt.agy`);
    assert.ok(mcpDescription?.agy, `${locale}/settings.json is missing mcpServers.description.agy`);
    assert.ok(account?.agy, `${locale}/settings.json is missing agents.account.agy`);
  }

  const apiDocs = fs.readFileSync(path.join(REPO_ROOT, 'public/api-docs.html'), 'utf8');
  assert.match(
    apiDocs,
    /<code>claude<\/code>,\s*<code>codex<\/code>,\s*<code>cursor<\/code>,\s*<code>opencode<\/code>,\s*<code>agy<\/code>/,
    'the API docs must publish the provider order with agy last',
  );
});
