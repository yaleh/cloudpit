#!/usr/bin/env node
/**
 * Deterministic fake `dsh` for the DSH provider M0 contract.
 *
 * This is NOT a reimplementation of @deepseek-ai/dsh. It reproduces only the
 * measured surfaces the M0 contract pins, so the contract test can run on a
 * host with no real DSH installed and no DeepSeek credential:
 *
 *   · `--version` prints the pinned measured version (overridable through
 *     FAKE_DSH_VERSION for the negative arm of the version guard);
 *   · `--profile acp --dump-config` prints the measured composed-profile
 *     excerpt, including the compression overlay layer;
 *   · `dsh --profile acp` speaks the measured newline-delimited JSON-RPC 2.0
 *     ACP transport: initialize, session/new, session/list, session/resume,
 *     session/close, session/set_config_option, session/prompt,
 *     session/update notifications, session/request_permission client
 *     requests, and the id-less session/cancel notification;
 *   · sessions are materialized under `$DSH_HOME/sessions` with the measured
 *     `session.v4.jsonl` / `session.v4.jsonl.zstd` naming, chosen by the
 *     `compression` value of the `--patch` overlay.
 *
 * Measured facts and their provenance live in
 * `docs/proposals/dsh-provider-integration.md` and in the sanitized fixtures
 * beside this file. The fake's prompt/tool/permission bodies are a test
 * double: real prompt behaviour needs a valid credential and stays
 * not-evaluated.
 */

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const PINNED_VERSION = '0.2.2-rc.5';
const ANONYMOUS_USER_FILE = '.anonymous-user-id';
const ACP_PROFILE = 'acp';

const argv = process.argv.slice(2);

/**
 * Test-observability knobs, off unless the test sets them.
 *
 * `FAKE_DSH_FRAME_LOG` appends every inbound raw line, so a criterion can read
 * the exact wire shape the production client sent (for example that
 * `session/cancel` carries no id). `FAKE_DSH_EVENT_LOG` appends the fake's own
 * ordering markers (`cancel-complete`, `prompt-rejected-cancelling`) so a
 * criterion can ask whether the next prompt was written BEFORE or AFTER the
 * agent finished cancelling. `FAKE_DSH_DESCENDANT_PID_FILE` starts one
 * long-lived worker in the same process group and records its pid, so a
 * criterion can prove the group stop reached a descendant.
 */
const frameLogPath = process.env.FAKE_DSH_FRAME_LOG;
const eventLogPath = process.env.FAKE_DSH_EVENT_LOG;

const logInboundFrame = (line) => {
  if (!frameLogPath) return;
  appendFileSync(frameLogPath, `${line}\n`);
};

/** Appends one ordering marker. The payload is JSON so a reader can filter by `event`. */
const logEvent = (event, fields = {}) => {
  if (!eventLogPath) return;
  appendFileSync(eventLogPath, `${JSON.stringify({ event, at: Date.now(), ...fields })}\n`);
};

/**
 * How long the fake's held prompt takes to finish after `session/cancel`
 * arrives. The real agent does not stop at the same instant; a criterion drives
 * this window to prove the next prompt waited.
 */
const cancelDelayMs = Number(process.env.FAKE_DSH_CANCEL_DELAY_MS ?? '0') || 0;

const delay = (milliseconds) => new Promise((resolveDelay) => {
  setTimeout(resolveDelay, milliseconds);
});

const readFlagValues = (name) => {
  const values = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === name && argv[index + 1] !== undefined) {
      values.push(argv[index + 1]);
      index += 1;
    }
  }
  return values;
};

const hasFlag = (name) => argv.includes(name);

if (hasFlag('--version') || hasFlag('-V')) {
  process.stdout.write(`${process.env.FAKE_DSH_VERSION ?? PINNED_VERSION}\n`);
  process.exit(0);
}

// Launcher flags end at the first token the launcher does not own. `dsh acp`
// abbreviates `dsh --profile acp`; anything after the launcher flags is the
// app's own argv, which this fake ignores.
const patchFiles = readFlagValues('--patch');
let profile;
for (let index = 0; index < argv.length; index += 1) {
  const token = argv[index];
  if (token === '--profile') {
    profile = argv[index + 1];
    index += 1;
    continue;
  }
  if (token === '--patch' || token === '--from-default-profile') {
    index += 1;
    continue;
  }
  if (token === '--dump-config' || token === '--dump-default-config' || token === '--dump-config-schema') {
    continue;
  }
  if (!token.startsWith('-') && profile === undefined) profile = token;
}

const startFailure = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const readPatchText = () => {
  if (patchFiles.length === 0) return '';
  return patchFiles.map((file) => {
    if (!existsSync(file)) startFailure(`dsh: patch file not found: ${file}`);
    return readFileSync(file, 'utf8');
  }).join('\n');
};

const patchText = readPatchText();

/** `none` only when a patch says so; the shipped default is zstd. */
const compressionFromPatches = () => {
  const match = /^[ \t]*compression:[ \t]*(none|zstd)[ \t]*$/m.exec(patchText);
  return match === null ? 'zstd' : match[1];
};

/** The measured overlay row replaces the row's whole `config` object. */
const patchRestatesSessionRoot = () =>
  /^[ \t]*root:[ \t]*!!js[ \t]+dshHomePath\('sessions'\)[ \t]*$/m.test(patchText);

if (hasFlag('--dump-config')) {
  const lines = [];
  lines.push('# == @deepseek-ai/dsh-base');
  if (patchFiles.length === 0) {
    lines.push('- id: session-persistence-jsonl');
    lines.push("  name: '@deepseek-ai/dsh-session-persistence-jsonl'");
    lines.push('  config:');
    lines.push("    root: !!js dshHomePath('sessions')");
  } else {
    for (const file of patchFiles) {
      lines.push(`# == @deepseek-ai/dsh-base, patched by ${resolve(file)}`);
      lines.push('- id: session-persistence-jsonl');
      lines.push("  name: '@deepseek-ai/dsh-session-persistence-jsonl'");
      lines.push('  config:');
      lines.push(`    compression: ${compressionFromPatches()}`);
    }
  }
  lines.push('# == @deepseek-ai/dsh-base, patched by @deepseek-ai/dsh-acp-app');
  lines.push('- id: system-prompt');
  lines.push("  name: '@deepseek-ai/dsh-system-prompt'");
  lines.push('  config:');
  lines.push('    personaPrefix: You are a coding agent powered by the {{model}} model.');
  lines.push('# == @deepseek-ai/dsh-acp-app');
  lines.push('- id: acp-app-startup');
  lines.push("  name: '@deepseek-ai/dsh-acp-app'");
  lines.push('- id: acp');
  lines.push("  name: '@deepseek-ai/dsh-acp'");
  lines.push('  inject:');
  lines.push('    - acpAppStartup');
  lines.push('  config:');
  lines.push('    provider: deepseek-official');
  lines.push('    model: deepseek-v4-flash');
  process.stdout.write(`${lines.join('\n')}\n`);
  process.exit(0);
}

if (hasFlag('--dump-config-schema') || hasFlag('--dump-default-config')) {
  startFailure('fake dsh: only --dump-config and --profile acp are reproduced');
}

if (profile !== ACP_PROFILE) {
  startFailure(`fake dsh: unsupported profile ${JSON.stringify(profile ?? '')}; the M0 contract covers only "acp"`);
}

// Measured boot failure: the overlay row's `config` replaces the base row's, so
// a compression patch that omits `root` fails startup with this validation.
if (patchFiles.length > 0 && !patchRestatesSessionRoot()) {
  startFailure(
    'dsh: startup failed: 1 required plugin did not activate\n\n'
    + '  session-persistence-jsonl\n'
    + '    ValidationError: invalid config:\n'
    + '      - $.root missing required value (at root)',
  );
}

const dshHome = process.env.DSH_HOME;
if (dshHome === undefined || dshHome.trim() === '') {
  startFailure('fake dsh: DSH_HOME must be set to an explicit per-user root');
}

// Optional same-group descendant: a real `dsh` may start workers, so a
// shutdown criterion must be able to see the group stop reach one.
const descendantPidFile = process.env.FAKE_DSH_DESCENDANT_PID_FILE;
if (descendantPidFile) {
  const descendant = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], {
    stdio: 'ignore',
  });
  if (typeof descendant.pid === 'number') {
    writeFileSync(descendantPidFile, `${descendant.pid}\n`);
  }
}

const compression = compressionFromPatches();
const sessionsRoot = join(dshHome, 'sessions');
const profileDir = join(dshHome, 'profiles', ACP_PROFILE);

// The real launcher initializes the profile under the resolved home. The fake
// writes only deterministic placeholders: no account identity, no secrets.
mkdirSync(profileDir, { recursive: true });
const profileEntries = {
  'cordis.yml': '# fake dsh profile root\n',
  'cordis.patch.yml': '# fake dsh profile patch layer\n',
  'package.json': `${JSON.stringify({ name: 'fixture-profile-acp', private: true }, null, 2)}\n`,
  'pnpm-workspace.yaml': 'packages: []\n',
};
for (const [entry, content] of Object.entries(profileEntries)) {
  const file = join(profileDir, entry);
  if (!existsSync(file)) writeFileSync(file, content);
}
if (!existsSync(join(dshHome, ANONYMOUS_USER_FILE))) {
  writeFileSync(join(dshHome, ANONYMOUS_USER_FILE), 'fixture-anonymous-user\n');
}
mkdirSync(sessionsRoot, { recursive: true });

let nextSessionNumber = 0;
const sessionId = () => {
  nextSessionNumber += 1;
  return `00000000-0000-4000-8000-${String(nextSessionNumber).padStart(12, '0')}`;
};

const cwdDirectoryName = (cwd) => `--${cwd.replace(/^\/+|\/+$/g, '').replaceAll('/', '-')}--`;

const sessionFileName = () =>
  compression === 'none' ? 'session.v4.jsonl' : 'session.v4.jsonl.zstd';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** A deterministic stand-in for zstd framing; never decoded by the contract. */
const zstdBytes = (text) => Buffer.concat([ZSTD_MAGIC, Buffer.from(text, 'utf8')]);

const measuredPresetRows = () => [
  { type: 'permission/preset', seq: 0, time: Date.now(), data: { preset: 'workspace-write' } },
  { type: 'sandbox/mode', seq: 1, time: Date.now(), data: { mode: 'workspace-write' } },
  { type: 'approval/policy', seq: 2, time: Date.now(), data: { policy: 'ask' } },
];

const modelOptionValue = (provider, model) => JSON.stringify([provider, model]);

const configOptionsFor = (session) => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: modelOptionValue(session.modelProvider, session.model),
    options: [{
      group: session.modelProvider,
      name: 'DeepSeek',
      options: [{ value: modelOptionValue(session.modelProvider, session.model), name: session.model }],
    }],
  },
  {
    id: 'reasoning_effort',
    name: 'Reasoning effort',
    category: 'thought_level',
    type: 'select',
    currentValue: session.reasoningEffort,
    options: [
      { value: 'off', name: 'Off', description: 'Use for simple tasks that do not need reasoning.' },
      { value: 'low', name: 'Low', description: 'Prefer for routine or latency-sensitive tasks.' },
      { value: 'high', name: 'High', description: 'The default balance for most tasks.' },
      { value: 'max', name: 'Max', description: 'Reserve for the hardest quality-first tasks.' },
    ],
  },
];

const sessions = new Map();

const persistSession = (session, events) => {
  const text = `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
  if (compression === 'none') writeFileSync(session.file, text);
  else writeFileSync(session.file, zstdBytes(text));
};

const appendSessionEvents = (session, events) => {
  const text = `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
  if (compression === 'none') {
    writeFileSync(session.file, text, { flag: 'a' });
  } else {
    writeFileSync(session.file, zstdBytes(text), { flag: 'a' });
  }
};

const createSession = ({ cwd, mcpServers }) => {
  const id = sessionId();
  const dir = join(sessionsRoot, cwdDirectoryName(cwd), id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'session.lock'), '');
  const session = {
    id,
    cwd,
    mcpServers: Array.isArray(mcpServers) ? mcpServers : [],
    modelProvider: 'deepseek-official',
    model: 'deepseek-v4-flash',
    reasoningEffort: 'high',
    active: true,
    cancelled: false,
    // ACP is one prompt at a time. Until the held prompt finishes cancelling,
    // a second `session/prompt` draws the measured refusal, exactly like DSH.
    promptInFlight: false,
    // `FAKE_DSH_REJECT_ONCE` in a prompt refuses only its first attempt.
    rejectOnceUsed: false,
    createdAt: Date.now(),
    file: join(dir, sessionFileName()),
  };
  mkdirSync(dir, { recursive: true });
  persistSession(session, [
    {
      type: 'session',
      version: 4,
      id,
      createdAt: session.createdAt,
      cwd,
      isSeeded: false,
      delegationDepth: 0,
    },
    ...measuredPresetRows(),
  ]);
  sessions.set(id, session);
  return session;
};

const closeSession = (session) => {
  session.active = false;
};

const requireSession = (id) => {
  const session = sessions.get(id);
  if (session === undefined) {
    throw rpcError(-32602, `Invalid params: unknown session: ${id}`);
  }
  return session;
};

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function rpcError(code, message) {
  return new RpcError(code, message);
}

const writeFrame = (frame) => {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
};

let nextClientRequestId = 9000;
const awaitedClientReplies = new Map();

const requestClient = (method, params) =>
  new Promise((resolvePromise, rejectPromise) => {
    const id = nextClientRequestId;
    nextClientRequestId += 1;
    const timer = setTimeout(() => {
      awaitedClientReplies.delete(id);
      rejectPromise(rpcError(-32000, `client did not answer ${method}`));
    }, 30_000);
    awaitedClientReplies.set(id, (message) => {
      clearTimeout(timer);
      resolvePromise(message);
    });
    writeFrame({ jsonrpc: '2.0', id, method, params });
  });

const emitUpdate = (session, update) => {
  writeFrame({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: session.id, update },
  });
};

const runPrompt = async (session, params) => {
  if (!Array.isArray(params.prompt) || params.prompt.length === 0) {
    throw rpcError(-32602, 'Invalid params: prompt must contain at least one content block');
  }
  const promptText = params.prompt
    .map((block) => (block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join(' ');

  // Ordering marker for "was this prompt written before or after the agent
  // finished cancelling?" — the criterion compares indices in this one log.
  logEvent('prompt-arrived', { sessionId: session.id });

  // ACP is one prompt at a time. A prompt that arrives while the previous turn
  // has not finished cancelling draws the measured refusal; the production gate
  // is what keeps this fake branch from ever firing.
  if (session.promptInFlight) {
    logEvent('prompt-rejected-cancelling', { sessionId: session.id, once: false });
    throw rpcError(-32602, `Invalid params: session is already active: ${session.id}`);
  }
  // The deterministic one-shot refusal arm: the FIRST attempt of a prompt that
  // carries this marker is refused, the (single) retry runs normally.
  if (promptText.includes('FAKE_DSH_REJECT_ONCE') && !session.rejectOnceUsed) {
    session.rejectOnceUsed = true;
    logEvent('prompt-rejected-cancelling', { sessionId: session.id, once: true });
    throw rpcError(-32602, `Invalid params: session is already active: ${session.id}`);
  }

  session.promptInFlight = true;
  try {
    session.cancelled = false;
    const holdsForCancel = promptText.includes('[wait-for-cancel]');
    const toolCallId = `tool-${session.id.slice(-4)}`;
    emitUpdate(session, {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'workspace_read',
      kind: 'other',
      status: 'in_progress',
      rawInput: { path: 'README.md' },
    });

    const reply = await requestClient('session/request_permission', {
      sessionId: session.id,
      toolCall: { toolCallId },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    });
    const outcome = reply.result?.outcome;
    const allowed = outcome?.outcome === 'selected' && outcome?.optionId === 'allow-once';

    // A prompt marked `[late-answer]` keeps working past the client's window and
    // answers anyway: a test double for an agent that was already past a
    // tool-call's cancellation point when the client timed out (the measured
    // incident: the client stopped waiting at 120s, the agent finished at 242s).
    // The cancel notification is deliberately ignored in this mode.
    if (promptText.includes('[late-answer]')) {
      const lateAnswerDelayMs = Number(process.env.FAKE_DSH_LATE_ANSWER_MS ?? '700');
      await delay(Number.isFinite(lateAnswerDelayMs) && lateAnswerDelayMs >= 0 ? lateAnswerDelayMs : 700);
      emitUpdate(session, {
        sessionUpdate: 'agent_message_chunk',
        messageId: `msg-late-${session.id.slice(-4)}`,
        content: { type: 'text', text: `late answer: ${promptText}` },
      });
      appendSessionEvents(session, [
        { type: 'user/message', seq: 3, time: Date.now(), data: { content: promptText } },
        { type: 'assistant/message', seq: 4, time: Date.now(), data: { content: `late answer: ${promptText}` } },
      ]);
      return { stopReason: 'end_turn' };
    }

    // A prompt marked for cancellation stays in flight until the id-less
    // `session/cancel` notification arrives. This is a test double for a long
    // tool call, not a claim about real turn timing.
    if (holdsForCancel) {
      const deadline = Date.now() + 30_000;
      while (!session.cancelled && Date.now() < deadline) {
        await delay(10);
      }
    }

    if (session.cancelled) {
      // The real agent does not stop at the instant it receives the notification.
      if (holdsForCancel && cancelDelayMs > 0) {
        await delay(cancelDelayMs);
      }
      emitUpdate(session, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: 'cancelled' } }],
      });
      appendSessionEvents(session, [
        { type: 'user/message', seq: 3, time: Date.now(), data: { content: promptText } },
      ]);
      // Recorded BEFORE the reply frame: a criterion compares the next prompt's
      // inbound index against this marker.
      logEvent('cancel-complete', { sessionId: session.id });
      return { stopReason: 'cancelled' };
    }
    emitUpdate(session, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: allowed ? 'completed' : 'failed',
      content: [{ type: 'content', content: { type: 'text', text: allowed ? 'fixture tool ok' : 'rejected' } }],
    });

    emitUpdate(session, {
      sessionUpdate: 'agent_message_chunk',
      messageId: `msg-${session.id.slice(-4)}`,
      content: { type: 'text', text: `fake dsh reply: ${promptText}` },
    });
    appendSessionEvents(session, [
      { type: 'user/message', seq: 3, time: Date.now(), data: { content: promptText } },
      { type: 'assistant/message', seq: 4, time: Date.now(), data: { content: `fake dsh reply: ${promptText}` } },
    ]);
    return { stopReason: 'end_turn' };
  } finally {
    session.promptInFlight = false;
  }
};

const handleRequest = async (message) => {
  switch (message.method) {
    case 'initialize':
      return {
        protocolVersion: 1,
        agentInfo: { name: 'deepseek-harness-acp', version: '0.0.1' },
        agentCapabilities: {
          mcpCapabilities: { http: true },
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          sessionCapabilities: { close: {}, list: {}, resume: {} },
        },
        authMethods: [],
      };
    case 'session/new': {
      const cwd = message.params?.cwd;
      if (typeof cwd !== 'string' || cwd.length === 0) {
        throw rpcError(-32602, 'Invalid params: cwd must be an absolute path');
      }
      const session = createSession(message.params);
      return { sessionId: session.id, configOptions: configOptionsFor(session) };
    }
    case 'session/list': {
      const cwd = message.params?.cwd;
      const listed = [...sessions.values()]
        .filter((session) => !session.active)
        .filter((session) => cwd === undefined || cwd === null || session.cwd === cwd)
        .sort((left, right) => right.createdAt - left.createdAt)
        .map((session) => ({ sessionId: session.id, cwd: session.cwd }));
      return { sessions: listed };
    }
    case 'session/resume': {
      const id = message.params?.sessionId;
      const cwd = message.params?.cwd;
      if (typeof id !== 'string') throw rpcError(-32602, 'Invalid params: sessionId is required');
      const existing = sessions.get(id);
      if (existing?.active === true) {
        throw rpcError(-32602, `Invalid params: session is already active: ${id}`);
      }
      if (existing === undefined || !existsSync(existing.file)) {
        throw rpcError(-32602, `Invalid params: session is not resumable: ${id}`);
      }
      if (existing.cwd !== cwd) {
        throw rpcError(-32602, `Invalid params: session cwd does not match: ${cwd}`);
      }
      existing.active = true;
      return { configOptions: configOptionsFor(existing) };
    }
    case 'session/close': {
      const session = requireSession(message.params?.sessionId);
      closeSession(session);
      return {};
    }
    case 'session/set_config_option': {
      const session = requireSession(message.params?.sessionId);
      const configId = message.params?.configId;
      const value = message.params?.value;
      if (configId === 'reasoning_effort') {
        if (!['off', 'low', 'high', 'max'].includes(value)) {
          throw rpcError(-32602, `Invalid params: unknown reasoning_effort value: ${String(value)}`);
        }
        session.reasoningEffort = value;
      } else if (configId === 'model') {
        if (typeof value !== 'string') throw rpcError(-32602, 'Invalid params: model value must be a string');
        const [provider, model] = JSON.parse(value);
        session.modelProvider = provider;
        session.model = model;
      } else {
        throw rpcError(-32602, `Invalid params: unknown configuration option: ${String(configId)}`);
      }
      return { configOptions: configOptionsFor(session) };
    }
    case 'session/prompt': {
      const session = requireSession(message.params?.sessionId);
      return runPrompt(session, message.params);
    }
    default:
      throw rpcError(-32601, `Method not found: ${String(message.method)}`);
  }
};

const handleNotification = (message) => {
  if (message.method === 'session/cancel') {
    const session = sessions.get(message.params?.sessionId);
    if (session !== undefined) session.cancelled = true;
    // The measured cancel is a notification: no response is written.
  }
};

const lineReader = createInterface({ input: process.stdin, crlfDelay: Infinity });
lineReader.on('line', (line) => {
  const trimmed = line.trim();
  if (trimmed === '') return;
  logInboundFrame(trimmed);
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    writeFrame({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  if (message.method === undefined && message.id !== undefined) {
    const resolveReply = awaitedClientReplies.get(message.id);
    if (resolveReply !== undefined) {
      awaitedClientReplies.delete(message.id);
      resolveReply(message);
    }
    return;
  }
  if (message.id === undefined) {
    handleNotification(message);
    return;
  }
  handleRequest(message).then((result) => {
    writeFrame({ jsonrpc: '2.0', id: message.id, result });
  }).catch((error) => {
    const code = error instanceof RpcError ? error.code : -32603;
    writeFrame({ jsonrpc: '2.0', id: message.id, error: { code, message: String(error.message ?? error) } });
  });
});
lineReader.on('close', () => process.exit(0));
