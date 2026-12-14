#!/usr/bin/env node
/**
 * Fake `codebuddy` executable for the codebuddy contract tests.
 *
 * This is a fixture, not a product adapter. It speaks only the shapes measured
 * against codebuddy 2.190.0 (docs/proposals/codebuddy-provider-integration.md,
 * 2026-12-10 session). It never reads the network and never executes a prompt:
 * the "agent executes the tool itself" arm fabricates the measured rawOutput
 * text instead of running anything.
 *
 * Measured surfaces reproduced here:
 *
 *   · `codebuddy --version`                      -> 2.190.0 (FAKE_CODEBUDDY_VERSION overrides)
 *   · `codebuddy --acp`                          -> newline-delimited JSON-RPC 2.0 over stdio
 *   · `codebuddy -p <prompt> --output-format {text,json,stream-json}`
 *   · `codebuddy -p --input-format stream-json --output-format stream-json`
 *
 * Deliberate guards (each one mirrors a measured real behaviour):
 *
 *   · Without a credential file under the throwaway HOME the CLI is logged out:
 *     `initialize` still succeeds and still claims `loadSession:true`, then every
 *     session method answers -32000 `{data:{category:"auth"}}`. Headless `-p`
 *     exits 0 with empty stdout and one stderr line. The handshake is therefore
 *     not evidence of usability, and the exit code is not either.
 *   · `session/cancel` works only as a JSON-RPC notification. Sent WITH an id it
 *     answers -32601 and cancels nothing.
 *   · A rejected permission request makes that turn `cancelled`/PERMISSION_DENIED
 *     and the NEXT turn `cancelled`/CANCELLED even though its body is complete.
 *   · `session/set_mode` validates `modeId` (whitelist); `session/set_model`
 *     echoes any id back, known or not. Echo is not acceptance.
 *   · Every `session/update` is sent in the real envelope
 *     `{"method":"session/update","params":{"sessionId":…,"update":{…}}}`,
 *     never as a bare `{sessionUpdate:…}` — else the adapter's off-by-one layer
 *     would be hidden by the fake.
 *   · SIGTERM on a headless turn exits 0 with no output, exactly like the real
 *     CLI; only SIGKILL reports a signal.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MEASURED_VERSION = '2.190.0';
const VERSION = Object.prototype.hasOwnProperty.call(process.env, 'FAKE_CODEBUDDY_VERSION')
  ? process.env.FAKE_CODEBUDDY_VERSION
  : MEASURED_VERSION;
const argv = process.argv.slice(2);
const HOME = process.env.HOME || '';

/** The measured credential location (§1.1). Its presence makes the fake logged in. */
const CREDENTIAL_FILE = path.join(
  HOME,
  '.local',
  'share',
  'CodeBuddyExtension',
  'Data',
  'Public',
  'auth',
  'Tencent-Cloud.coding-copilot.info',
);

/** Whether a real-looking credential file makes this child authenticated. */
const readCredential = () => {
  try {
    if (!existsSync(CREDENTIAL_FILE)) return null;
    const parsed = JSON.parse(readFileSync(CREDENTIAL_FILE, 'utf8'));
    const token = parsed?.auth?.accessToken;
    const expiresAt = Date.parse(parsed?.auth?.expiresAt ?? '');
    if (typeof token !== 'string' || !token) return null;
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
};
const isAuthenticated = () => readCredential() !== null;

/**
 * The whitelist `session/set_mode` validates against is the seven-id vocabulary
 * the real 2.190.0 session advertises. It deliberately stays WIDE while the
 * ADVERTISED list below is narrow: a criterion that only needs the default and
 * bypass rows must not make `set_mode plan` (a measured arm elsewhere) illegal.
 */
const MODE_IDS = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions', 'fullAccess'];

const MODE_LIBRARY = {
  default: { id: 'default', name: 'Always Ask', description: 'Prompts for permission on first use of each tool' },
  acceptEdits: { id: 'acceptEdits', name: 'Accept Edits', description: 'Automatically accepts file edit permissions for the session' },
  plan: { id: 'plan', name: 'Plan', description: 'Claude can analyze but not modify files or execute commands' },
  auto: { id: 'auto', name: 'Auto', description: 'An AI reviewer checks each action that would otherwise ask for approval' },
  dontAsk: { id: 'dontAsk', name: "Don't Ask", description: 'Never shows permission prompts' },
  bypassPermissions: { id: 'bypassPermissions', name: 'Bypass Permissions', description: 'Skips all permission prompts' },
  fullAccess: { id: 'fullAccess', name: 'Full Access', description: 'Skips ALL permission checks including dangerous commands' },
};

const MODEL_LIBRARY = {
  hy4std: { modelId: 'hy4std', name: 'Hy4', description: 'x0.29 credits', _meta: { supportsImages: true, supportsReasoning: true, credits: 'x0.29 credits', maxInputTokens: 960000, effortOptions: [{ value: 'high', name: 'High' }] } },
  'glm-5.4': { modelId: 'glm-5.4', name: 'GLM 5.4', description: 'x0.29 credits', _meta: { supportsImages: true, supportsReasoning: true, credits: 'x0.29 credits', maxInputTokens: 960000, effortOptions: [{ value: 'high', name: 'High' }] } },
  'hy4flash-free': { modelId: 'hy4flash-free', name: 'Hy4 flash', description: 'x0.00 credits', _meta: { supportsImages: true, supportsReasoning: true, credits: 'x0.00 credits', maxInputTokens: 960000, effortOptions: [{ value: 'high', name: 'High' }] } },
  hy4flash: { modelId: 'hy4flash', name: 'Hy4 flash', description: 'x0.03 credits', _meta: { supportsImages: true, supportsReasoning: true, credits: 'x0.03 credits', maxInputTokens: 960000, effortOptions: [{ value: 'high', name: 'High' }] } },
};

/** Reads a comma-separated id list; a blank/absent variable keeps the default. */
const readIdsEnv = (name, fallback) => {
  const raw = process.env[name];
  if (typeof raw !== 'string' || raw.trim() === '') return fallback;
  const ids = raw.split(',').map((value) => value.trim()).filter(Boolean);
  return ids.length > 0 ? ids : fallback;
};

// The advertised rows are what a criterion drives the selection arms against;
// the measured default session announces hy4std + glm-5.4 under default+bypass.
const ADVERTISED_MODEL_IDS = readIdsEnv('FAKE_CODEBUDDY_MODELS', ['hy4std', 'glm-5.4']);
const ADVERTISED_MODE_IDS = readIdsEnv('FAKE_CODEBUDDY_MODES', ['default', 'bypassPermissions']);

const MODES = {
  currentModeId: 'default',
  availableModes: ADVERTISED_MODE_IDS.map((id) => MODE_LIBRARY[id] ?? { id, name: id }),
};

const MODELS = {
  availableModels: ADVERTISED_MODEL_IDS.map((id) => MODEL_LIBRARY[id] ?? { modelId: id, name: id }),
  currentModelId: ADVERTISED_MODEL_IDS[0] ?? null,
};

const configOptionsFor = (state) => [
  {
    type: 'select', id: 'mode', name: 'Permission Mode', category: 'mode',
    currentValue: state.mode,
    options: MODES.availableModes.map((m) => ({ value: m.id, name: m.name, description: m.description })),
  },
  {
    type: 'select', id: 'model', name: 'Model', category: 'model',
    currentValue: state.modelId,
    options: MODELS.availableModels.map((m) => ({ value: m.modelId, name: m.name, description: m.description })),
  },
  {
    type: 'select', id: 'thought_level', name: 'Thinking Level', category: 'thought_level',
    currentValue: 'enabled',
    options: [{ value: 'high', name: 'High' }, { value: 'enabled', name: 'Enabled' }],
  },
  { type: 'boolean', id: 'sandbox', name: 'Sandbox', category: 'sandbox', currentValue: 'false' },
  { type: 'boolean', id: 'multitask', name: 'Multitask', category: 'multitask', currentValue: false },
];

const AVAILABLE_COMMANDS = [
  { name: 'background', description: 'Move this conversation to a background session and open the agent list', input: { hint: '[prompt]' } },
  { name: 'branch', description: 'Branch off the current conversation from here', input: { hint: '[name]' } },
  { name: 'clear', description: 'Clear the terminal and start a fresh conversation' },
  { name: 'compact', description: 'Compact the conversation', input: { hint: '[instructions]' } },
  { name: 'goal', description: 'Run until the specified goal is completely finished', input: { hint: '[goal]' } },
];

const INITIALIZE_RESULT = {
  protocolVersion: 1,
  agentCapabilities: {
    promptCapabilities: { image: true, embeddedContext: true },
    mcpCapabilities: { http: true, sse: true },
    loadSession: true,
    delegateToolsSupport: true,
    mainAgentSupport: false,
    multitaskSupport: true,
    toolModeSupport: false,
    codeModeSupport: false,
    metaPromptSupport: true,
  },
  authMethods: [
    { id: 'iOA', name: 'Login with iOA', description: null },
    { id: 'external', name: 'Login with Google/Github', description: null },
    { id: 'internal', name: 'Login with WeChat', description: null },
    { id: 'selfhosted', name: 'Login with Enterprise Domain', description: null },
  ],
};

const AUTH_ERROR = { code: -32000, message: 'Authentication required', data: { category: 'auth' } };

const writeLine = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

/**
 * The measured on-disk transcript layout, used by the rewind arms.
 *
 * A real resumed session reads `~/.codebuddy/projects/<slug>/<sessionId>.jsonl`.
 * The fake looks the same file up so a criterion can seed a transcript, run a
 * rewind against it, and read the truncation back from the file it wrote.
 */
const projectsRoot = () => path.join(HOME, '.codebuddy', 'projects');

const findTranscriptForSession = (sessionId) => {
  if (!sessionId) return null;
  const root = projectsRoot();
  if (!existsSync(root)) return null;
  for (const slug of readdirSync(root, { withFileTypes: true })) {
    if (!slug.isDirectory()) continue;
    const candidate = path.join(root, slug.name, `${sessionId}.jsonl`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
};

const readTranscriptRows = (file) => {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => {
        try { return JSON.parse(line); } catch { return null; }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
};

const messageText = (row) => {
  const blocks = Array.isArray(row?.content) ? row.content : [];
  return blocks
    .filter((block) => block && typeof block.text === 'string'
      && ['text', 'input_text', 'output_text'].includes(block.type))
    .map((block) => block.text)
    .join('\n');
};

/** The rewind readings channel a criterion asserts the request order through. */
const READINGS_PATH = process.env.FAKE_CODEBUDDY_READINGS;
const recordReading = (row) => {
  if (!READINGS_PATH) return;
  try {
    mkdirSync(path.dirname(READINGS_PATH), { recursive: true });
    writeFileSync(READINGS_PATH, `${JSON.stringify({ ...row, at: new Date().toISOString() })}\n`, { flag: 'a' });
  } catch {
    // A reading is evidence, never a reason for the fake to fail.
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The measured no-p fork (`-r <source> --fork-session --session-id <new>`).
 *
 * Measured on 2.190.0 (proposal §3): with NO `-p` the CLI writes
 * `~/.codebuddy/projects/<slug>/<new>.jsonl`, copying the source history and
 * appending one `session-meta` naming `meta.forkedFrom`. It calls no model and
 * needs no credential. It does NOT copy the source's `<source>/tool-results/`
 * sidecar — that is the provider's job.
 *
 * Negative arms (each a measured failure shape the provider must refuse):
 *   · FAKE_CODEBUDDY_FORK_NO_FILE     — exit 0, write nothing
 *   · FAKE_CODEBUDDY_FORK_EMPTY_FILE  — exit 0, write an empty file
 *   · FAKE_CODEBUDDY_FORK_STALL       — never exit until signalled (timeout arm)
 */
const runFork = () => {
  const flagValue = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const source = flagValue('-r') ?? flagValue('--resume');
  const newId = flagValue('--session-id');
  recordReading({ kind: 'fork', argv: [...argv], source, newId });

  if (readFlagEnv('FAKE_CODEBUDDY_FORK_STALL')) {
    if (process.env.FAKE_CODEBUDDY_FORK_PID_FILE) {
      writeFileSync(process.env.FAKE_CODEBUDDY_FORK_PID_FILE, String(process.pid));
    }
    process.on('SIGTERM', () => process.exit(0));
    setInterval(() => {}, 1_000);
    return;
  }

  // Measured noise: with no `-p` the CLI may print the last assistant message.
  // A provider that parsed stdout instead of the copied FILE could be fooled by
  // this line, so the criterion's success path has to ignore it.
  process.stdout.write('LAST ASSISTANT TEXT MUST NOT BE USED\n');

  const sourcePath = findTranscriptForSession(source);
  if (!sourcePath) {
    // Measured: a resume whose transcript does not exist is rc=0, empty stdout.
    process.stderr.write(`No conversation found with session ID: ${source}\n`);
    return;
  }
  if (readFlagEnv('FAKE_CODEBUDDY_FORK_NO_FILE') || !newId) {
    return;
  }
  const target = path.join(path.dirname(sourcePath), `${newId}.jsonl`);
  if (readFlagEnv('FAKE_CODEBUDDY_FORK_EMPTY_FILE')) {
    writeFileSync(target, '');
    return;
  }

  const sourceBytes = readFileSync(sourcePath, 'utf8');
  const meta = {
    type: 'session-meta',
    sessionId: newId,
    timestamp: new Date().toISOString(),
    cwd: process.cwd(),
    meta: { forkedFrom: source },
  };
  const separator = sourceBytes.endsWith('\n') || sourceBytes === '' ? '' : '\n';
  writeFileSync(target, `${sourceBytes}${separator}${JSON.stringify(meta)}\n`);
};


/** Reads a positive millisecond setting from the environment, else the fallback. */
const readEnvMs = (name, fallback) => {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/** Reads a boolean-ish environment flag: 1/true/yes/on enables; anything else is off. */
const readFlagEnv = (name) => {
  const raw = process.env[name];
  if (typeof raw !== 'string') return false;
  const value = raw.trim().toLowerCase();
  return value !== '' && value !== '0' && value !== 'false' && value !== 'no' && value !== 'off';
};

// ── ACP server ───────────────────────────────────────────────────────────────

const runAcp = () => {
  const clientCapabilities = { terminal: false, fs: false };
  const pending = new Map(); // client request id -> resolve(value)
  const sessions = new Map();
  let nextClientRequestId = 100;
  let buffer = '';
  let activePrompt = null; // { resolve, cancelled }

  const respond = (id, result) => writeLine({ jsonrpc: '2.0', id, result });
  const respondError = (id, code, message, data) =>
    writeLine({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
  const notify = (sessionId, update) =>
    writeLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });

  const requestClient = (method, params, timeoutMs = 30_000) => {
    const id = nextClientRequestId++;
    writeLine({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ error: { code: -32000, message: 'client did not answer' } });
      }, timeoutMs);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  };

  const emitPhase = (sessionId, phase, extra = {}) => {
    notify(sessionId, {
      sessionUpdate: 'session_info_update',
      _meta: { 'codebuddy.ai/agentPhase': { phase, startedAt: Date.now(), ...extra } },
    });
  };

  const promptText = (params) => {
    const blocks = Array.isArray(params?.prompt) ? params.prompt : [];
    return blocks.filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text).join('\n');
  };

  /** Whether the prompt carries an image content block (the measured image round). */
  const promptHasImage = (params) => {
    const blocks = Array.isArray(params?.prompt) ? params.prompt : [];
    return blocks.some((block) => block && block.type === 'image');
  };

  const finishTurn = (id, sessionId, { cancelledAt, denied, cancelledOutcome, body, finishReason = 'stop' }) => {    if (body) notify(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body } });
    const meta = {
      timestamp: new Date().toISOString(),
      'codebuddy.ai/requestId': randomUUID().replaceAll('-', ''),
      'codebuddy.ai/conversationRequestId': randomUUID().replaceAll('-', ''),
      'codebuddy.ai/finishReason': finishReason,
    };
    if (cancelledOutcome) {
      // The field-measured reject face: a real user reject ended the turn as
      // `cancelled` + `CANCELLED` (NOT PERMISSION_DENIED). Both faces must be
      // settleable, so the fake can produce either one.
      meta['codebuddy.ai/outcome'] = cancelledOutcome;
    } else if (denied) {
      meta['codebuddy.ai/errorMessage'] = 'Permission denied for tool(s): unknown';
      meta['codebuddy.ai/finishReason'] = 'tool_calls';
      meta['codebuddy.ai/outcome'] = 'PERMISSION_DENIED';
    } else if (cancelledAt) {
      // Measured: a notification cancel leaves the outcome key absent entirely.
    } else {
      meta['codebuddy.ai/outcome'] = 'SUCCESS';
    }
    respond(id, {
      stopReason: denied || cancelledAt || cancelledOutcome ? 'cancelled' : 'end_turn',
      userMessageId: randomUUID(),
      _meta: meta,
    });
  };

  /**
   * Delays a control reply while streaming `session/update` progress.
   *
   * Control requests are deliberately NOT progress-aware in the driver: a late
   * `session/set_mode`/`set_model` answer must still fail on its own fixed
   * deadline even though the conversation is visibly alive. Only a session that
   * asked for it (the `FAKE_CODEBUDDY_CONTROL_STALL` prompt token) stalls, so
   * every existing arm keeps answering immediately.
   */
  const stallControlReply = (session, reply) => {
    if (!session.controlStall) {
      reply();
      return;
    }
    const stallMs = readEnvMs('FAKE_CODEBUDDY_CONTROL_STALL_MS', 800);
    const stepMs = readEnvMs('FAKE_CODEBUDDY_CONTROL_PROGRESS_MS', 100);
    let elapsed = 0;
    const tick = () => {
      if (elapsed >= stallMs) {
        reply();
        return;
      }
      elapsed += stepMs;
      notify(session.id, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: `control progress ${elapsed}` },
      });
      const timer = setTimeout(tick, stepMs);
      timer.unref?.();
    };
    tick();
  };

  const runToolArm = async (id, session, sessionId, text) => {
    emitPhase(sessionId, 'preparing');
    notify(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'The user wants me to run exactly this command.' } });
    const toolCallId = `chatcmpl-tool-${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const command = /echo (\S+)/.exec(text)?.[1] ?? 'FAKE_CODEBUDDY_OK';
    // Frame 1 of the SAME id: a preview with kind "other" and an empty input.
    notify(sessionId, {
      sessionUpdate: 'tool_call', toolCallId, title: 'Bash', kind: 'other', status: 'in_progress',
      input: {}, rawInput: {}, _meta: { 'codebuddy.ai/toolName': 'Bash' },
    });
    // Frame 2 of the SAME id: the real kind and title arrive only now.
    notify(sessionId, {
      sessionUpdate: 'tool_call_update', toolCallId,
      rawInput: { command: `echo ${command}` },
      content: [{ type: 'content', content: { type: 'text', text: JSON.stringify({ command: `echo ${command}` }) } }],
      _meta: { 'codebuddy.ai/toolName': 'Bash' },
    });
    notify(sessionId, {
      sessionUpdate: 'tool_call', toolCallId, status: 'pending', kind: 'execute',
      title: `\`echo ${command}\``, rawInput: { command: `echo ${command}`, description: `Print ${command}` },
      _meta: { 'codebuddy.ai/toolName': 'Bash', 'codebuddy.ai/toolArgumentsComplete': true },
    });

    let allowed = true;
    if (session.mode === 'default' && !session.autoApprove) {
      emitPhase(sessionId, 'waiting_for_permission', { toolName: 'Bash' });
      const reply = await requestClient('session/request_permission', {
        sessionId,
        options: [
          { kind: 'allow_always', name: 'Always Allow', optionId: 'allow_always' },
          { kind: 'allow_once', name: 'Allow', optionId: 'allow' },
          { kind: 'reject_once', name: 'Reject', optionId: 'reject' },
        ],
        toolCall: {
          toolCallId,
          rawInput: { command: `echo ${command}`, description: `Print ${command}` },
          _meta: {
            'codebuddy.ai/toolName': 'Bash',
            // Measured team-member request shape (interruptionRequest meta):
            // the member's approval reaches the lead's connection labelled.
            ...(process.env.FAKE_CODEBUDDY_PERMISSION_MEMBER
              ? {
                  'codebuddy.ai/isTeamMember': true,
                  'codebuddy.ai/memberName': process.env.FAKE_CODEBUDDY_PERMISSION_MEMBER,
                  'codebuddy.ai/agentColor': '#10b981',
                }
              : {}),
          },
        },
      });
      const optionId = reply?.result?.outcome?.optionId;
      allowed = optionId === 'allow' || optionId === 'allow_always';
      if (optionId === 'allow_always') session.autoApprove = true;
      if (optionId === 'reject') {
        // Two measured reject faces. The symbolic PERMISSION_DENIED one is the
        // fixture's default; FAKE_CODEBUDDY_REJECT_CANCELLED reproduces the
        // field run where the same reject came back as plain CANCELLED.
        if (/FAKE_CODEBUDDY_REJECT_CANCELLED/.test(text)) {
          finishTurn(id, sessionId, { cancelledOutcome: 'CANCELLED' });
        } else {
          finishTurn(id, sessionId, { denied: true });
          session.rejectedTurn = true;
        }
        return;
      }
    }

    // The agent executes the tool itself (clientCapabilities is empty), so a
    // marker file written here is the tool really having run.
    if (allowed && command === 'FAKE_CODEBUDDY_TOOL_MARKER') {
      writeFileSync(path.join(session.cwd || process.cwd(), 'codebuddy-tool-marker.txt'), 'TOOL-RAN');
    }

    let output = `Stdout: ${command}\r\n\nStderr: (empty)\nExit Code: 0\nSignal: (none)\nWall Time: 0.1s`;
    if (clientCapabilities.terminal) {
      // The delegation arm: the client runs the command, the agent only consumes it.
      emitPhase(sessionId, 'tool_executing', { toolName: 'Bash' });
      const created = await requestClient('terminal/create', {
        command: `echo ${command}`, sessionId, outputByteLimit: 32000,
      });
      const terminalId = created?.result?.terminalId ?? 't1';
      await requestClient('terminal/wait_for_exit', { sessionId, terminalId });
      const collected = await requestClient('terminal/output', { sessionId, terminalId });
      await requestClient('terminal/release', { sessionId, terminalId });
      const textOut = collected?.result?.output;
      output = typeof textOut === 'string' ? textOut : output;
    } else if (clientCapabilities.fs && /FAKE_CODEBUDDY_WRITE/.test(text)) {
      const wrote = await requestClient('fs/write_text_file', {
        sessionId, path: path.join(session.cwd || '/tmp', 'witness-fs.txt'), content: 'WITNESS-FS',
      });
      output = wrote?.result === null || wrote?.result === undefined
        ? 'Successfully wrote to file: witness-fs.txt'
        : String(wrote.result);
    }

    notify(sessionId, {
      sessionUpdate: 'tool_call_update', toolCallId, status: 'completed',
      rawOutput: { type: 'text', text: allowed ? output : '' },
    });
    emitPhase(sessionId, 'model_done');
    finishTurn(id, sessionId, { body: `DONE ${command}` });
  };

  /**
   * The image arm (proposal §2.1, measured): before reading the image the agent
   * asks `session/request_permission` with `codebuddy.ai/toolName:"ViewImage"`.
   * Rejecting it ends the turn exactly like any denied tool.
   */
  const runImageArm = async (id, session, sessionId) => {
    emitPhase(sessionId, 'preparing');
    const toolCallId = `chatcmpl-tool-${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    notify(sessionId, {
      sessionUpdate: 'tool_call', toolCallId, title: 'ViewImage', kind: 'other', status: 'in_progress',
      input: {}, rawInput: {}, _meta: { 'codebuddy.ai/toolName': 'ViewImage' },
    });
    notify(sessionId, {
      sessionUpdate: 'tool_call', toolCallId, status: 'pending', kind: 'read', title: 'ViewImage',
      rawInput: { image: 'fixture' },
      _meta: { 'codebuddy.ai/toolName': 'ViewImage', 'codebuddy.ai/toolArgumentsComplete': true },
    });

    let allowed = true;
    if (session.mode === 'default' && !session.autoApprove) {
      emitPhase(sessionId, 'waiting_for_permission', { toolName: 'ViewImage' });
      const reply = await requestClient('session/request_permission', {
        sessionId,
        options: [
          { kind: 'allow_always', name: 'Always Allow', optionId: 'allow_always' },
          { kind: 'allow_once', name: 'Allow', optionId: 'allow' },
          { kind: 'reject_once', name: 'Reject', optionId: 'reject' },
        ],
        toolCall: {
          toolCallId,
          rawInput: { image: 'fixture' },
          _meta: { 'codebuddy.ai/toolName': 'ViewImage' },
        },
      });
      const optionId = reply?.result?.outcome?.optionId;
      allowed = optionId === 'allow' || optionId === 'allow_always';
      if (optionId === 'allow_always') session.autoApprove = true;
      if (optionId === 'reject') {
        finishTurn(id, sessionId, { denied: true });
        session.rejectedTurn = true;
        return;
      }
    }

    notify(sessionId, {
      sessionUpdate: 'tool_call_update', toolCallId, status: 'completed',
      rawOutput: { type: 'text', text: 'IMAGE-READ' },
    });
    emitPhase(sessionId, 'model_done');
    finishTurn(id, sessionId, { body: allowed ? 'RED' : '' });
  };

  /**
   * Two calls in one turn whose terminal `tool_call_update` statuses are the
   * non-completed terminal spellings (`cancelled` and `error`). Each must
   * normalize to a failed result row, and neither may reappear as `tool_use`.
   */
  const runTerminalToolArm = (id, sessionId) => {
    emitPhase(sessionId, 'preparing');
    for (const status of ['cancelled', 'error']) {
      const toolCallId = `chatcmpl-tool-${status}-${randomUUID().replaceAll('-', '').slice(0, 8)}`;
      notify(sessionId, {
        sessionUpdate: 'tool_call', toolCallId, status: 'in_progress',
        rawInput: { command: `echo ${status}` },
        _meta: { 'codebuddy.ai/toolName': 'Bash' },
      });
      notify(sessionId, {
        sessionUpdate: 'tool_call_update', toolCallId, status,
        rawOutput: { type: 'text', text: `${status} by the agent` },
      });
    }
    finishTurn(id, sessionId, { body: 'TERMINAL TOOLS' });
  };

  /**
   * One call opened and never settled: the agent finishes the turn without a
   * result. This is the shape an abort/crash leaves on the wire.
   */
  const runNoResultToolArm = (id, sessionId) => {
    emitPhase(sessionId, 'preparing');
    const toolCallId = `chatcmpl-tool-open-${randomUUID().replaceAll('-', '').slice(0, 8)}`;
    notify(sessionId, {
      sessionUpdate: 'tool_call', toolCallId, status: 'in_progress',
      title: 'Bash', rawInput: { command: 'sleep 1000' },
      _meta: { 'codebuddy.ai/toolName': 'Bash' },
    });
    emitPhase(sessionId, 'model_done');
    finishTurn(id, sessionId, { body: 'TURN ENDED' });
  };

  /* ── Agent Teams (2.190.0 shapes measured from AcpTeamBridge) ───────────── */

  const teamMember = (overrides = {}) => ({
    name: 'worker',
    agentType: 'general-purpose',
    color: '#f59e0b',
    description: 'Build widgets',
    status: 'running',
    taskId: 'team-task-1',
    sessionId: 'member-session-1',
    ...overrides,
  });

  /**
   * One delivered turn that carries the whole Phase-1 team surface: roster
   * frames, an `Agent` spawn row, a member's own tool/text frames (tagged with
   * `codebuddy.ai/memberEvent`), a nested explicit `parentToolCallId`, and a
   * `<teammate-message>` inbox chunk.
   */
  const runTeamArm = (id, sessionId) => {
    emitPhase(sessionId, 'preparing');
    notify(sessionId, {
      sessionUpdate: 'session_info_update',
      _meta: { 'codebuddy.ai/teamUpdate': { type: 'team_created', teamName: 'alpha' } },
    });
    notify(sessionId, {
      sessionUpdate: 'session_info_update',
      _meta: {
        'codebuddy.ai/teamUpdate': {
          type: 'member_status_change',
          teamName: 'alpha',
          isAutoTeam: false,
          hasLiveMembers: true,
          members: [teamMember()],
        },
      },
    });
    notify(sessionId, {
      sessionUpdate: 'session_info_update',
      _meta: { 'codebuddy.ai/teamUpdate': { type: 'team_busy', teamName: 'alpha' } },
    });
    const parentId = 'team-agent-call-1';
    notify(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: parentId,
      title: '@worker',
      kind: 'other',
      status: 'in_progress',
      rawInput: { description: 'Build widgets', subagent_type: 'general-purpose', name: 'worker' },
      _meta: {
        'codebuddy.ai/toolName': 'Agent',
        'codebuddy.ai/isSubagent': true,
        'codebuddy.ai/subagentType': 'general-purpose',
        'codebuddy.ai/memberName': 'worker',
        'codebuddy.ai/description': 'Build widgets',
      },
    });
    notify(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: 'member-tool-1',
      status: 'in_progress',
      rawInput: { command: 'ls' },
      _meta: { 'codebuddy.ai/toolName': 'Bash', 'codebuddy.ai/memberEvent': 'worker' },
    });
    notify(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'worker: listing done' },
      _meta: { 'codebuddy.ai/memberEvent': 'worker' },
    });
    notify(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'member-tool-1',
      status: 'completed',
      rawOutput: { type: 'text', text: 'a b c' },
      _meta: { 'codebuddy.ai/toolName': 'Bash', 'codebuddy.ai/memberEvent': 'worker' },
    });
    notify(sessionId, {
      sessionUpdate: 'tool_call',
      toolCallId: 'member-inner-1',
      status: 'in_progress',
      rawInput: { command: 'pwd' },
      _meta: {
        'codebuddy.ai/toolName': 'Bash',
        'codebuddy.ai/memberEvent': 'worker',
        'codebuddy.ai/parentToolCallId': 'member-tool-1',
      },
    });
    notify(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'member-inner-1',
      status: 'completed',
      rawOutput: { type: 'text', text: '/tmp' },
      _meta: {
        'codebuddy.ai/memberEvent': 'worker',
        'codebuddy.ai/parentToolCallId': 'member-tool-1',
      },
    });
    notify(sessionId, {
      sessionUpdate: 'user_message_chunk',
      content: {
        type: 'text',
        text: '<teammate-message teammate_id="worker" summary="Build finished">{"text":"All widgets built"}</teammate-message>',
      },
    });
    notify(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId: parentId,
      status: 'completed',
      rawOutput: { type: 'text', text: '@worker completed' },
      _meta: { 'codebuddy.ai/toolName': 'Agent' },
    });
    finishTurn(id, sessionId, { body: 'TEAM DONE' });
  };

  /**
   * A turn the process begins by itself after a finished delivered turn.
   *
   * The frame order is the measured fence shape: turn started → content/tool
   * frames → turn ended. No prompt request is in flight, so only the host's
   * unattended seam can carry the frames.
   */
  const scheduleUnattendedTurn = (sessionId) => {
    if (!readFlagEnv('FAKE_CODEBUDDY_UNATTENDED_TURN')) return;
    const delay = readEnvMs('FAKE_CODEBUDDY_UNATTENDED_DELAY_MS', 150);
    const timer = setTimeout(() => {
      const fence = (phase) => notify(sessionId, {
        sessionUpdate: 'session_info_update',
        _meta: {
          'codebuddy.ai/turn': { phase, turnId: 99, promptId: 'wake-1' },
          'codebuddy.ai/conversationRequestId': 'wake-1',
        },
      });
      fence('started');
      notify(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'WOKEN BY TEAMMATE' },
      });
      notify(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 'wake-tool-1',
        status: 'in_progress',
        rawInput: { command: 'echo hi' },
        _meta: { 'codebuddy.ai/toolName': 'Bash', 'codebuddy.ai/memberEvent': 'worker' },
      });
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'wake-tool-1',
        status: 'completed',
        rawOutput: { type: 'text', text: 'hi' },
        _meta: { 'codebuddy.ai/memberEvent': 'worker' },
      });
      fence('ended');
    }, delay);
    timer.unref?.();
  };

  /**
   * A process-originated turn in the shape the REAL 2.190.0 build emits: no
   * `codebuddy.ai/turn` fence, only the `agentPhase` sequence. The host must
   * still open one unattended run and settle it at `idle`.
   */
  const schedulePhaseWake = (sessionId) => {
    if (!readFlagEnv('FAKE_CODEBUDDY_PHASE_WAKE')) return;
    const delay = readEnvMs('FAKE_CODEBUDDY_PHASE_WAKE_DELAY_MS', 150);
    const timer = setTimeout(() => {
      emitPhase(sessionId, 'preparing');
      notify(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'PHASE WOKEN' },
      });
      emitPhase(sessionId, 'model_done');
      emitPhase(sessionId, 'idle');
    }, delay);
    timer.unref?.();
  };

  /**
   * Roster signals that arrive with no turn in flight: created → member
   * snapshot → busy, then idle, then deleted. The gaps are observable so a
   * criterion can read each state.
   */
  const scheduleIdleTeamSequence = (sessionId) => {
    if (!readFlagEnv('FAKE_CODEBUDDY_TEAM_IDLE_SEQUENCE')) return;
    const delay = readEnvMs('FAKE_CODEBUDDY_TEAM_IDLE_DELAY_MS', 200);
    const step = readEnvMs('FAKE_CODEBUDDY_TEAM_IDLE_STEP_MS', 300);
    const timer = setTimeout(() => {
      notify(sessionId, {
        sessionUpdate: 'session_info_update',
        _meta: { 'codebuddy.ai/teamUpdate': { type: 'team_created', teamName: 'idle-team' } },
      });
      notify(sessionId, {
        sessionUpdate: 'session_info_update',
        _meta: {
          'codebuddy.ai/teamUpdate': {
            type: 'member_status_change',
            teamName: 'idle-team',
            hasLiveMembers: true,
            members: [teamMember({ name: 'idle-worker' })],
          },
        },
      });
      notify(sessionId, {
        sessionUpdate: 'session_info_update',
        _meta: { 'codebuddy.ai/teamUpdate': { type: 'team_busy', teamName: 'idle-team' } },
      });
      const idle = setTimeout(() => {
        notify(sessionId, {
          sessionUpdate: 'session_info_update',
          _meta: { 'codebuddy.ai/teamUpdate': { type: 'team_idle', teamName: 'idle-team' } },
        });
        const deleted = setTimeout(() => {
          notify(sessionId, {
            sessionUpdate: 'session_info_update',
            _meta: { 'codebuddy.ai/teamUpdate': { type: 'team_deleted', teamName: 'idle-team' } },
          });
        }, step);
        deleted.unref?.();
      }, step);
      idle.unref?.();
    }, delay);
    timer.unref?.();
  };

  /** A turn fence arriving WHILE a delivered prompt is in flight. */
  const runBusyFenceArm = async (id, sessionId) => {
    const fence = (phase) => notify(sessionId, {
      sessionUpdate: 'session_info_update',
      _meta: { 'codebuddy.ai/turn': { phase, turnId: 41, promptId: 'busy-nested' } },
    });
    fence('started');
    await sleep(50);
    notify(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'DELIVERED WORK' },
    });
    fence('ended');
    finishTurn(id, sessionId, { body: 'BUSY DONE' });
  };

  const runPlainTurn = (id, session, sessionId, text) => {
    emitPhase(sessionId, 'preparing');
    emitPhase(sessionId, 'model_requesting');
    emitPhase(sessionId, 'model_streaming');
    if (/FAKE_CODEBUDDY_REPLAY/.test(text)) {
      // Measured: a live turn may re-send the user's own message as history,
      // always inside a historyReplay bracket.
      notify(sessionId, {
        sessionUpdate: 'session_info_update',
        _meta: { 'codebuddy.ai/historyReplay': 'start', 'codebuddy.ai/historyReplayTotalItems': 1 },
      });
      notify(sessionId, {
        sessionUpdate: 'user_message_chunk', content: { type: 'text', text },
        _meta: { 'codebuddy.ai': { mode: 'history', offset: 0 } },
      });
      notify(sessionId, { sessionUpdate: 'session_info_update', _meta: { 'codebuddy.ai/historyReplay': 'end' } });
    }
    const remembered = /Remember this word:\s*([A-Za-z0-9_-]+)/.exec(text)?.[1];
    if (remembered) session.words.push(remembered);
    const onlyWord = /Reply with only the word\s+([A-Za-z0-9_-]+)/i.exec(text)?.[1];
    const wantsRemembered = /What word did I ask you to remember\?/i.test(text);
    const body = onlyWord ?? (wantsRemembered ? (session.words[0] ?? 'NOTHING') : 'FAKE_CODEBUDDY_OK');
    // Measured: usage_update {used,size,_meta.usageByCategory} comes before the result.
    notify(sessionId, {
      sessionUpdate: 'usage_update', used: 0, size: 960000,
      _meta: { 'codebuddy.ai/usageByCategory': { systemPrompt: 0, conversation: 0, tools: 0, mcp: 0, skills: 0, version: 1 } },
    });
    if (session.rejectedTurn) {
      // Measured: the turn AFTER a reject answers fully but reports
      // stopReason:"cancelled" + outcome:"CANCELLED"; the reject is not sticky.
      notify(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body } });
      const meta = {
        timestamp: new Date().toISOString(),
        'codebuddy.ai/requestId': randomUUID().replaceAll('-', ''),
        'codebuddy.ai/conversationRequestId': randomUUID().replaceAll('-', ''),
        'codebuddy.ai/finishReason': 'stop',
        'codebuddy.ai/outcome': 'CANCELLED',
      };
      session.rejectedTurn = false;
      respond(id, { stopReason: 'cancelled', userMessageId: randomUUID(), _meta: meta });
      emitPhase(sessionId, 'idle');
      return;
    }
    notify(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking about the request.' } });
    notify(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body }, messageId: randomUUID() });
    // Measured on the free-model route (protocol probe, 2.190.0): once the turn
    // has content, the agent re-reports the context occupancy with a nonzero
    // `used`. The first zero frame above is the placeholder; the driver must
    // forward THIS one as a composer-facing token_budget frame.
    notify(sessionId, {
      sessionUpdate: 'usage_update', used: 58344, size: 960000,
      _meta: {
        'codebuddy.ai/usageByCategory': {
          systemPrompt: 3478, conversation: 6, tools: 54600, mcp: 221, skills: 39, version: 1,
        },
      },
    });
    finishTurn(id, sessionId, { body: null });
    emitPhase(sessionId, 'idle');
    // Signals that happen after the delivered turn has settled — the window
    // where the app has no active turn of its own.
    scheduleIdleTeamSequence(sessionId);
    scheduleUnattendedTurn(sessionId);
    schedulePhaseWake(sessionId);
  };

  const runSlowTurn = (id, sessionId) => {
    emitPhase(sessionId, 'model_streaming');
    // Stay in flight until session/cancel arrives as a notification.
    return new Promise((resolve) => {
      activePrompt = {
        resolve: () => {
          activePrompt = null;
          finishTurn(id, sessionId, { cancelledAt: true });
          resolve();
        },
      };
    });
  };

  /**
   * A long but healthy turn: one `session/update` every step until the total
   * window elapses, then `end_turn`. This is the arm a progress-aware ceiling
   * must NOT kill even when the turn outlives the configured idle window.
   */
  const runProgressTurn = async (id, sessionId) => {
    const stepMs = readEnvMs('FAKE_CODEBUDDY_PROGRESS_STEP_MS', 200);
    const totalMs = readEnvMs('FAKE_CODEBUDDY_PROGRESS_TOTAL_MS', 1_000);
    let cancelled = false;
    activePrompt = { resolve: () => { cancelled = true; } };
    const startedAt = Date.now();
    let emitted = 0;
    while (!cancelled && Date.now() - startedAt < totalMs) {
      await sleep(stepMs);
      if (cancelled) break;
      emitted += 1;
      notify(sessionId, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: `progress ${emitted}` },
      });
    }
    activePrompt = null;
    if (cancelled) {
      finishTurn(id, sessionId, { cancelledAt: true });
      return;
    }
    finishTurn(id, sessionId, { body: `PROGRESS DONE ${emitted}` });
  };

  /**
   * The idle arm: accept the prompt and then say NOTHING until a cancel
   * notification arrives. A wall-clock ceiling passes this arm; an idle
   * ceiling must fail it and the driver must cancel the stalled turn.
   */
  const runIdleTurn = (id, sessionId) => new Promise((resolve) => {
    activePrompt = {
      resolve: () => {
        activePrompt = null;
        finishTurn(id, sessionId, { cancelledAt: true });
        resolve();
      },
    };
  });

  const handlePrompt = async (id, params, session) => {
    const sessionId = session.id;
    const text = promptText(params);
    if (/FAKE_CODEBUDDY_CONTROL_STALL/.test(text)) {
      // A later control request on this conversation answers late while the
      // conversation streams progress (the control-timeout arm).
      session.controlStall = true;
    }
    if (/\bFAKE_CODEBUDDY_SLOW\b/.test(text)) {
      await runSlowTurn(id, sessionId);
      return;
    }
    if (/\bFAKE_CODEBUDDY_IDLE\b/.test(text)) {
      await runIdleTurn(id, sessionId);
      return;
    }
    if (/\bFAKE_CODEBUDDY_PROGRESS\b/.test(text)) {
      await runProgressTurn(id, sessionId);
      return;
    }
    // The measured image round asks ViewImage first. The text token lets a
    // driver-level arm reach the same arm without an image block on the wire.
    if (promptHasImage(params) || text.includes('FAKE_CODEBUDDY_IMAGE')) {
      await runImageArm(id, session, sessionId);
      return;
    }
    if (/\bFAKE_CODEBUDDY_TOOL_CANCELLED\b/.test(text)) {
      runTerminalToolArm(id, sessionId);
      return;
    }
    if (/\bFAKE_CODEBUDDY_TOOL_NO_RESULT\b/.test(text)) {
      runNoResultToolArm(id, sessionId);
      return;
    }
    if (/\bFAKE_CODEBUDDY_TEAM\b/.test(text)) {
      runTeamArm(id, sessionId);
      return;
    }
    if (/\bFAKE_CODEBUDDY_TURN_FENCE_WHILE_BUSY\b/.test(text)) {
      await runBusyFenceArm(id, sessionId);
      return;
    }
    if (/run exactly this bash command/i.test(text)) {
      await runToolArm(id, session, sessionId, text);
      return;
    }
    runPlainTurn(id, session, sessionId, text);
  };

  const sessionResult = (session) => ({
    sessionId: session.id,
    models: MODELS,
    modes: MODES,
    configOptions: configOptionsFor(session),
    multitaskOn: false,
  });

  const newSession = () => {
    const session = {
      id: randomUUID(),
      mode: 'default',
      modelId: MODELS.currentModelId,
      autoApprove: false,
      rejectedTurn: false,
      controlStall: false,
      words: [],
      cwd: '',
    };
    sessions.set(session.id, session);
    return session;
  };

  const requireAuth = (id) => {
    if (isAuthenticated()) return true;
    respondError(id, AUTH_ERROR.code, AUTH_ERROR.message, AUTH_ERROR.data);
    return false;
  };

  const handleMessage = (message) => {
    if (!message || typeof message !== 'object') return;
    if (message.id !== undefined && pending.has(message.id) && !message.method) {
      const settle = pending.get(message.id);
      pending.delete(message.id);
      settle(message);
      return;
    }
    if (typeof message.method !== 'string') return;

    if (message.method === 'initialize') {
      const caps = message.params?.clientCapabilities ?? {};
      clientCapabilities.terminal = caps.terminal === true;
      clientCapabilities.fs = Boolean(caps.fs && typeof caps.fs === 'object');
      respond(message.id, INITIALIZE_RESULT);
      return;
    }

    if (message.method === 'session/cancel') {
      // A NOTIFICATION has no id. A request form is measured to be rejected and
      // to cancel NOTHING — keep that shape so an adapter that sends the wrong
      // form cannot accidentally pass.
      if (message.id !== undefined) {
        respondError(message.id, -32601, '"Method not found": session/cancel', { method: 'session/cancel' });
        return;
      }
      activePrompt?.resolve();
      return;
    }

    if (message.method === 'session/new') {
      if (!requireAuth(message.id)) return;
      const session = newSession();
      session.cwd = typeof message.params?.cwd === 'string' ? message.params.cwd : '';
      respond(message.id, sessionResult(session));
      notify(session.id, { sessionUpdate: 'config_option_update', configOptions: configOptionsFor(session) });
      notify(session.id, { sessionUpdate: 'available_commands_update', availableCommands: AVAILABLE_COMMANDS });
      return;
    }

    if (message.method === 'session/load') {
      if (!requireAuth(message.id)) return;
      const session = newSession();
      session.cwd = typeof message.params?.cwd === 'string' ? message.params.cwd : '';
      // Measured key set: load omits sessionId and keeps multitaskOn.
      const full = sessionResult(session);
      respond(message.id, {
        configOptions: full.configOptions, models: full.models, modes: full.modes, multitaskOn: full.multitaskOn,
      });
      notify(session.id, { sessionUpdate: 'config_option_update', configOptions: configOptionsFor(session) });
      // A criterion that seeded a real transcript under this HOME gets that
      // transcript replayed — the shape a post-rewind `session/load` must show.
      const seeded = findTranscriptForSession(message.params?.sessionId);
      const seededRows = seeded
        ? readTranscriptRows(seeded).filter((row) => row?.type === 'message'
          && (row.role === 'user' || row.role === 'assistant')
          && messageText(row).trim())
        : [];
      if (seeded && seededRows.length > 0) {
        notify(session.id, {
          sessionUpdate: 'session_info_update',
          _meta: { 'codebuddy.ai/historyReplay': 'start', 'codebuddy.ai/historyReplayTotalItems': seededRows.length },
        });
        seededRows.forEach((row, offset) => {
          notify(session.id, {
            sessionUpdate: row.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
            content: { type: 'text', text: messageText(row) },
            _meta: { 'codebuddy.ai': { mode: 'history', offset } },
          });
        });
        notify(session.id, { sessionUpdate: 'session_info_update', _meta: { 'codebuddy.ai/historyReplay': 'end' } });
        return;
      }
      notify(session.id, {
        sessionUpdate: 'session_info_update',
        _meta: { 'codebuddy.ai/historyReplay': 'start', 'codebuddy.ai/historyReplayTotalItems': 2 },
      });
      notify(session.id, {
        sessionUpdate: 'session_info_update', title: 'Fixture history',
        _meta: { 'codebuddy.ai': { mode: 'history' } },
      });
      notify(session.id, {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: 'Reply with only the word PLAIN' },
        _meta: { 'codebuddy.ai': { mode: 'history', offset: 0 } },
      });
      notify(session.id, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'PLAIN' },
        _meta: { 'codebuddy.ai': { mode: 'history', offset: 1 } },
      });
      notify(session.id, { sessionUpdate: 'session_info_update', _meta: { 'codebuddy.ai/historyReplay': 'end' } });
      return;
    }

    if (message.method === 'session/resume') {
      if (!requireAuth(message.id)) return;
      const session = newSession();
      // Measured key set: resume omits sessionId and multitaskOn, and replays nothing.
      const full = sessionResult(session);
      respond(message.id, { configOptions: full.configOptions, models: full.models, modes: full.modes });
      return;
    }

    if (message.method === 'session/prompt') {
      if (!requireAuth(message.id)) return;
      const session = sessions.get(message.params?.sessionId);
      if (!session) {
        respondError(message.id, -32000, 'Session not found');
        return;
      }
      void handlePrompt(message.id, message.params, session);
      return;
    }

    if (message.method === 'session/set_model') {
      // Measured: any id is echoed, known or not. Echo is a shape guard, not
      // evidence that the model was accepted.
      const session = sessions.get(message.params?.sessionId);
      const reply = () => respond(message.id, { modelId: String(message.params?.modelId ?? '') });
      if (session) {
        stallControlReply(session, reply);
      } else {
        reply();
      }
      return;
    }

    if (message.method === 'session/set_config_option') {
      const session = sessions.get(message.params?.sessionId);
      if (!session) {
        respondError(message.id, -32000, 'Session not found');
        return;
      }
      const configId = message.params?.configId;
      const value = message.params?.value;
      if (configId === 'mode') {
        if (!MODE_IDS.includes(String(value))) {
          respondError(message.id, -32603, 'Internal error', { details: `Invalid mode: ${String(value)}` });
          return;
        }
        session.mode = String(value);
      } else if (configId === 'model') {
        session.modelId = String(value);
      }
      respond(message.id, { configOptions: configOptionsFor(session) });
      notify(session.id, { sessionUpdate: 'config_option_update', configOptions: configOptionsFor(session) });
      return;
    }

    if (message.method === 'session/set_mode') {
      const session = sessions.get(message.params?.sessionId);
      if (!session) {
        respondError(message.id, -32000, 'Session not found');
        return;
      }
      const modeId = message.params?.modeId;
      if (typeof modeId !== 'string') {
        // Measured: the field name is `modeId`; `{mode:...}` is -32602 here.
        respondError(message.id, -32602, 'Invalid params', {
          _errors: [], modeId: { _errors: ['Invalid input: expected string, received undefined'] },
        });
        return;
      }
      if (!MODE_IDS.includes(modeId)) {
        // Measured: an out-of-whitelist value is -32603 and the current value
        // does not change.
        respondError(message.id, -32603, 'Internal error', { details: `Invalid mode: ${modeId}` });
        notify(session.id, { sessionUpdate: 'config_option_update', configOptions: configOptionsFor(session) });
        return;
      }
      if (readFlagEnv('FAKE_CODEBUDDY_IGNORE_MODE')) {
        // The runtime ACCEPTS the verb (`{}`) but keeps its mode — the shape a
        // stale/ignoring agent produces. Only the readback reveals it; an
        // adapter that trusts the empty reply would report the requested mode.
        respond(message.id, {});
        notify(session.id, { sessionUpdate: 'current_mode_update', currentModeId: session.mode });
        notify(session.id, { sessionUpdate: 'config_option_update', configOptions: configOptionsFor(session) });
        return;
      }
      session.mode = modeId;
      stallControlReply(session, () => {
        respond(message.id, {});
        notify(session.id, { sessionUpdate: 'current_mode_update', currentModeId: modeId });
        notify(session.id, { sessionUpdate: 'config_option_update', configOptions: configOptionsFor(session) });
      });
      return;
    }

    // session/fork and every other unmeasured method: the real resident
    // transport answers method-not-found; never invent a behaviour.
    respondError(message.id, -32601, `"Method not found": ${message.method}`, { method: message.method });
  };

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        writeLine({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        continue;
      }
      handleMessage(message);
    }
  });
  process.stdin.on('end', () => process.exit(0));
};

// ── Headless ────────────────────────────────────────────────────────────────

const sessionRoot = () => path.join(HOME, '.codebuddy', 'fake-headless');
const sessionFile = (id) => path.join(sessionRoot(), `${id}.json`);

const loadHeadlessSession = (id) => {
  if (!id || !existsSync(sessionFile(id))) return null;
  try {
    return JSON.parse(readFileSync(sessionFile(id), 'utf8'));
  } catch {
    return null;
  }
};
const saveHeadlessSession = (state) => {
  mkdirSync(sessionRoot(), { recursive: true });
  writeFileSync(sessionFile(state.session_id), JSON.stringify(state));
};

/**
 * The measured stream-json control plane (`control_request` → `control_response`).
 *
 * Only the two verbs the edit path uses are modelled: `initialize` (answered so
 * an SDK-shaped client can handshake) and `rewind`. The rewind handler mirrors
 * the real 2.190.0 rules the criterion pins:
 *
 *   · no prompt has been dispatched yet          → `No active session`
 *   · the session has no on-disk transcript      → no resumable session
 *   · the target id is not a user message        → not a user message
 *   · the user message has no file-history row   → `No checkpoint associated …`
 *   · otherwise                                  → canRewind + historyRewound,
 *     and the measured on-disk tombstone (a `resend-fork-notice`) is appended.
 *
 * The reply deliberately does NOT remove the superseded rows: the real control
 * plane does not either, so the caller's own truncation is the only way the disk
 * can come to agree with `historyRewound:true`.
 */
const handleControlRequest = (state, message) => {
  const requestId = message.request_id;
  const request = message.request && typeof message.request === 'object' ? message.request : {};
  recordReading({
    kind: 'control_request',
    sessionId: state.session_id,
    request_id: requestId,
    request,
  });
  const respond = (body) => writeLine({
    type: 'control_response',
    response: { subtype: 'success', request_id: requestId, response: body },
  });

  if (request.subtype === 'initialize') {
    respond({});
    return;
  }

  if (request.subtype !== 'rewind') {
    respond({ canRewind: false, error: `unsupported control subtype ${String(request.subtype)}` });
    return;
  }

  const userMessageId = request.user_message_id;
  if (typeof userMessageId !== 'string' || !userMessageId) {
    respond({ canRewind: false, error: 'rewind requires a non-empty user_message_id' });
    return;
  }
  if (!state.current) {
    respond({ canRewind: false, error: 'No active session' });
    return;
  }
  const transcript = findTranscriptForSession(state.session_id);
  if (!transcript) {
    respond({ canRewind: false, error: `No resumable session found for ${state.session_id}` });
    return;
  }
  const rows = readTranscriptRows(transcript);
  const anchor = rows.find((row) => row?.type === 'message' && row.role === 'user' && row.id === userMessageId);
  if (!anchor) {
    respond({ canRewind: false, error: `${userMessageId} is not a user message in this session` });
    return;
  }
  const checkpoint = rows.find(
    (row) => row?.type === 'file-history-snapshot' && row?.snapshot?.messageId === userMessageId,
  );
  if (!checkpoint) {
    respond({ canRewind: false, error: `No checkpoint associated with user message ${userMessageId}` });
    return;
  }

  const scope = typeof request.scope === 'string' ? request.scope : 'CodeAndConversation';
  if (request.dry_run === true) {
    respond({
      canRewind: true,
      filesChanged: [],
      insertions: 0,
      deletions: 0,
      historyRewound: false,
    });
    return;
  }

  // The measured success shape: history is "rewound" in memory only; the file
  // keeps every row and gains one tombstone.
  const historyRewound = scope === 'Conversation' || scope === 'CodeAndConversation';
  if (historyRewound) {
    writeFileSync(transcript, `${JSON.stringify({
      type: 'resend-fork-notice',
      id: randomUUID(),
      timestamp: Date.now(),
      providerData: { skipRun: true, resendForkNotice: true },
    })}\n`, { flag: 'a' });
  }
  respond({
    canRewind: true,
    filesChanged: [],
    insertions: 0,
    deletions: 0,
    historyRewound,
  });
};

const replyFor = (state, text) => {
  const remembered = /Remember this word:\s*([A-Za-z0-9_-]+)/.exec(text)?.[1];
  if (remembered) {
    state.words.push(remembered);
    return 'OK';
  }
  if (/What word did I ask you to remember\?/i.test(text)) return state.words[0] ?? 'NOTHING';
  const onlyWord = /Reply with only the word\s+([A-Za-z0-9_-]+)/i.exec(text)?.[1];
  if (onlyWord) return onlyWord;
  return 'FAKE_CODEBUDDY_OK';
};

const resultRow = (state, resultText) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: resultText,
  uuid: randomUUID(),
  session_id: state.session_id,
  duration_ms: 12,
  duration_api_ms: 11,
  num_turns: 1,
  total_cost_usd: 0,
  usage: {
    input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0, cache_creation: null, server_tool_use: null, service_tier: null,
  },
  permission_denials: [],
  __timestamp: new Date().toISOString(),
});

const userRow = (text) => ({
  id: randomUUID(),
  timestamp: Date.now(),
  type: 'message',
  role: 'user',
  content: [{ type: 'input_text', text }],
  providerData: { agent: 'cli', conversationRequestId: randomUUID().replaceAll('-', '') },
});

const emitStreamTurn = (state, text, resultText) => {
  const assistant = {
    id: randomUUID(), type: 'message', role: 'assistant',
    content: [{ type: 'output_text', text: resultText }], sessionId: state.session_id,
  };
  writeLine({ type: 'system', subtype: 'init', session_id: state.session_id });
  writeLine({ type: 'system', subtype: 'status', status: 'running' });
  writeLine({ type: 'system', subtype: 'usage_update', session_id: state.session_id });
  writeLine({ type: 'assistant', message: assistant });
  writeLine({ type: 'system', subtype: 'usage_update', session_id: state.session_id });
  writeLine(resultRow(state, resultText));
  writeLine({ type: 'file-history-snapshot', messageId: randomUUID(), timestamp: Date.now(), isSnapshotUpdate: false });
};

const runHeadless = (promptFromArgv) => {
  const flagValue = (...names) => {
    for (const name of names) {
      const index = argv.indexOf(name);
      if (index >= 0) return argv[index + 1];
    }
    return undefined;
  };
  const outputFormat = flagValue('--output-format') ?? 'text';
  const streamInput = argv.includes('--input-format')
    && flagValue('--input-format') === 'stream-json';
  const resumeId = flagValue('-r', '--resume');
  const explicitId = flagValue('--session-id');
  const forkSession = argv.includes('--fork-session');
  const resumeCreateMissing = argv.includes('--resume-create-missing');

  // Measured: a logged-out -p exits 0 with EMPTY stdout and one stderr line.
  if (!isAuthenticated()) {
    process.stderr.write('Authentication required. Please use /login command to sign in to your account\n');
    return;
  }

  let state;
  if (resumeId) {
    const found = loadHeadlessSession(resumeId);
    if (!found) {
      if (!resumeCreateMissing) {
        // A real resumed session whose transcript exists on disk is usable even
        // when the fake's own headless state was never written: the rewind arms
        // seed a transcript and resume by id.
        if (findTranscriptForSession(resumeId)) {
          state = { session_id: resumeId, words: [], messages: [], current: false };
        } else {
          // Measured: no conversation found is also rc=0 with empty stdout.
          process.stderr.write(`No conversation found with session ID: ${resumeId}\n`);
          return;
        }
      } else {
        state = { session_id: resumeId, words: [], messages: [], current: false };
      }
    } else if (forkSession && explicitId) {
      // Measured: fork writes a NEW id and leaves the old session untouched.
      state = { ...found, session_id: explicitId, messages: [...found.messages] };
    } else {
      state = { ...found, messages: [...found.messages] };
    }
  } else {
    state = { session_id: explicitId ?? randomUUID(), words: [], messages: [], current: false };
  }

  // Measured: SIGTERM on an in-flight `-p` turn is rc=0 with no output at all.
  process.on('SIGTERM', () => process.exit(0));

  const runTurn = (text) => {
    const resultText = replyFor(state, text);
    state.messages = [...state.messages, { role: 'user', text }, { role: 'assistant', text: resultText }];
    saveHeadlessSession(state);
    if (outputFormat === 'stream-json') {
      emitStreamTurn(state, text, resultText);
      return;
    }
    if (outputFormat === 'json') {
      writeLine([userRow(text), {
        id: randomUUID(), type: 'message', role: 'assistant',
        content: [{ type: 'output_text', text: resultText }], sessionId: state.session_id,
      }, resultRow(state, resultText)]);
      return;
    }
    process.stdout.write(`${resultText}\n`);
  };

  if (streamInput) {
    let inputBuffer = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      inputBuffer += chunk;
      let index;
      while ((index = inputBuffer.indexOf('\n')) >= 0) {
        const line = inputBuffer.slice(0, index).trim();
        inputBuffer = inputBuffer.slice(index + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          process.stderr.write('invalid stream input message\n');
          process.exitCode = 1;
          return;
        }
        if (message?.type === 'control_request') {
          handleControlRequest(state, message);
          continue;
        }
        const blocks = Array.isArray(message?.message?.content) ? message.message.content : [];
        const text = blocks.filter((block) => block && block.type === 'text').map((block) => block.text).join('');
        recordReading({ kind: 'user', sessionId: state.session_id, text });
        // A prompt is what makes the conversation current; the measured rewind
        // handler refuses with "No active session" until one has arrived.
        state.current = true;
        runTurn(text);
      }
    });
    process.stdin.on('end', () => {
      if (!process.exitCode) process.exitCode = 0;
    });
    return;
  }

  if (/\bFAKE_CODEBUDDY_SLOW\b/.test(promptFromArgv)) {
    // Stay in flight; SIGTERM above exits 0 silently, exactly like the real CLI.
    mkdirSync(sessionRoot(), { recursive: true });
    writeFileSync(path.join(sessionRoot(), 'slow.ready'), '');
    setInterval(() => {}, 1_000);
    return;
  }

  runTurn(promptFromArgv ?? '');
};

// ── Dispatch ────────────────────────────────────────────────────────────────

const printIndex = argv.findIndex((arg) => arg === '-p' || arg === '--print');
if (argv.includes('--version') || argv.includes('-v')) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
} else if (argv.includes('--acp') || argv[0] === 'acp') {
  runAcp();
} else if (argv.includes('--fork-session') && printIndex < 0) {
  // The measured per-run fork verb, reached only WITHOUT `-p`; the `-p` branch
  // below keeps its own (different) fork shape.
  runFork();
} else if (printIndex >= 0) {
  runHeadless(argv[printIndex + 1] ?? '');
} else if (argv.includes('--input-format')) {
  runHeadless('');
} else {
  process.stderr.write('Usage: fake-codebuddy --version | fake-codebuddy --acp | fake-codebuddy -p <prompt>\n');
  process.exitCode = 2;
}
