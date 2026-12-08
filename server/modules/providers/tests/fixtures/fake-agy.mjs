#!/usr/bin/env node
/**
 * Fake `agy` executable for the agy contract tests.
 *
 * This is a fixture, not a product adapter. It speaks only the shapes that were
 * measured against agy 1.5.25 (see docs/proposals/agy-provider-integration.md):
 *
 *   · `agy --version`              -> the measured version string
 *   · `agy acp`                    -> newline-delimited JSON-RPC 2.0 over stdio
 *   · `agy --input-format stream-json --output-format stream-json`
 *                                  -> init / step_update / result NDJSON events
 *
 * It never reads a user home, the network, or `~/.gemini`. Everything it needs
 * comes from the flags and environment the caller passes. `FAKE_AGY_VERSION`
 * lets a test drive the version guard's negative arm.
 *
 * Methods whose semantics are still not-evaluated against the real CLI are
 * deliberately absent: `session/fork` (the real server timed out). A caller
 * that sends it gets a JSON-RPC method-not-found error instead of an invented
 * behaviour.
 *
 * `session/cancel` IS implemented as of M2 (agy-provider-m2-resident-acp),
 * because that task measured the real 1.5.25 behaviour: the request is a
 * notification with no reply, the in-flight `session/prompt` answers
 * `stopReason: "cancelled"`, the process survives, and the next prompt on the
 * same session is accepted. A prompt containing `FAKE_AGY_SLOW` stays in flight
 * (emitting `FAKE_ACP_WORKING` once) until that notification arrives, which is
 * what lets the criterion read "cancel while busy".
 */
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const VERSION = process.env.FAKE_AGY_VERSION || '1.5.25';
const argv = process.argv.slice(2);

const MODELS = {
  availableModels: [
    { modelId: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
    { modelId: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
    { modelId: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
    { modelId: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
  ],
  currentModelId: 'gemini-4-hydrogen-high',
};

/** The service-specific catalog a gateway-authenticated child advertises (1.5.26 shape). */
const GATEWAY_MODELS = {
  availableModels: [
    { modelId: 'v4.1flash', name: 'V4.1 Flash' },
    { modelId: 'gpt-5.5', name: 'GPT 5.5' },
    { modelId: 'qwen3.8-omni-flash', name: 'Qwen 3.8 Omni Flash' },
  ],
  currentModelId: 'qwen3.8-omni-flash',
};

const MODES = {  currentModeId: 'default',
  availableModes: [
    {
      id: 'default',
      name: 'Default',
      description: 'Ask before edits and commands, per your permission settings.',
    },
    {
      id: 'accept-edits',
      name: 'Accept Edits',
      description: 'Approve file edits in the workspace without asking.',
    },
    { id: 'plan', name: 'Plan', description: 'Plan carefully before executing a task.' },
  ],
};

const CONFIG_OPTIONS = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'gemini-4-hydrogen',
    options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }],
  },
  {
    id: 'thought_level',
    name: 'Thinking Level',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
      { value: 'xhigh', name: 'Extra' },
    ],
  },
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'default',
    options: MODES.availableModes.map((mode) => ({ ...mode })),
  },
];

const AUTH_METHODS = [
  { id: 'oauth-personal', name: 'Log in with Google', description: 'Log in with your Google account' },
  {
    id: 'oauth-business',
    name: 'Log in with Gemini Enterprise',
    description: 'Log in with your Gemini Enterprise account',
  },
  {
    id: 'gemini-api-key',
    name: 'Gemini API key',
    description: 'Use an API key with Gemini Developer API',
  },
  {
    id: 'agent-platform',
    name: 'Gemini Enterprise Agent Platform',
    description:
      'Use Gemini Enterprise Agent Platform (formerly Vertex AI) with Application Default Credentials',
  },
];

const sessionResult = (sessionId, models = MODELS) => ({
  sessionId,
  models,
  modes: MODES,
  configOptions: CONFIG_OPTIONS,
  _meta: {
    antigravity: {
      tier: {
        name: 'Antigravity Starter Quota',
        id: 'g1-plus-tier',
        upgradeUri: 'https://antigravity.google/g1-upgrade',
      },
    },
  },
});

const writeLine = (value) => {
  process.stdout.write(JSON.stringify(value) + '\n');
};

const promptText = (params) => {
  const parts = Array.isArray(params?.prompt) ? params.prompt : [];
  return parts
    .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('');
};

/**
 * `agy acp` — the ACP stdio server. Mirrors the measured frame shapes.
 */
const runAcp = () => {
  const sessionId = randomUUID();
  let buffer = '';
  let nextServerRequestId = 1000;
  const pendingPermissions = new Map();
  /** The prompt held open by FAKE_AGY_SLOW until a session/cancel arrives. */
  let activeSlowPrompt = null;
  /** Set by an explicit `authenticate({methodId:"gateway"})` on a flagged child. */
  let authenticatedGateway = false;

  // Optional protocol log: a test reads the method order and the launch facts
  // without the child's stdout (which is the JSON-RPC channel). Never prompt
  // text, never the API key value — only presence.
  const logPath = process.env.FAKE_AGY_ACP_LOG;
  const log = (value) => {
    if (!logPath) return;
    try {
      appendFileSync(logPath, JSON.stringify(value) + '\n');
    } catch {
      // A missing log path is a test-fixture detail, never a protocol failure.
    }
  };
  log({
    event: 'start',
    argv: argv.slice(),
    gateway: {
      enable: process.env.AGY_ACP_ENABLE_GATEWAY_AUTH === '1',
      url: process.env.AGY_LLM_GATEWAY_URL ?? null,
      wireProtocol: process.env.AGY_LLM_GATEWAY_WIRE_PROTOCOL ?? null,
      hasKey: Boolean(process.env.AGY_LLM_GATEWAY_API_KEY),
    },
  });

  const currentModels = () => (authenticatedGateway ? GATEWAY_MODELS : MODELS);

  const respond = (id, result) => writeLine({ jsonrpc: '2.0', id, result });
  const respondError = (id, code, message) =>
    writeLine({ jsonrpc: '2.0', id, error: { code, message } });
  const notify = (params) => writeLine({ jsonrpc: '2.0', method: 'session/update', params });

  const emitUpdate = (update) => notify({ sessionId, update });
  const update = (value) => emitUpdate(value);

  const handlePrompt = async (id, params) => {
    const text = promptText(params);
    update({ sessionUpdate: 'usage_update', used: 0, size: 1048576 });
    update({
      sessionUpdate: 'session_info_update',
      title: text.split('\n')[0].slice(0, 40) || 'Fake session',
    });

    if (/FAKE_AGY_SLOW/.test(text)) {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FAKE_ACP_WORKING' } });
      await new Promise((resolve) => {
        activeSlowPrompt = { id, resolve };
      });
      activeSlowPrompt = null;
      update({ sessionUpdate: 'usage_update', used: 42, size: 1048576 });
      // The measured real behaviour: the turn's terminal signal is the prompt
      // reply with stopReason=cancelled, not a reply to the cancel itself.
      respond(id, { stopReason: 'cancelled' });
      return;
    }

    if (/FAKE_AGY_THINK/.test(text)) {
      update({
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'Fake thought chunk for the contract harness.' },
      });
    }

    if (/FAKE_AGY_PERMISSION/.test(text)) {
      const toolCallId = 'call_fake_' + randomUUID().slice(0, 8);
      const toolCall = {
        sessionUpdate: 'tool_call',
        toolCallId,
        name: 'run_command',
        args: { CommandLine: 'echo FAKE_AGY_PERMISSION', WaitMsBeforeAsync: 5000, toolSummary: 'Fake permission probe' },
        status: 'pending',
        kind: 'execute',
        title: 'echo FAKE_AGY_PERMISSION',
        rawInput: { CommandLine: 'echo FAKE_AGY_PERMISSION', WaitMsBeforeAsync: 5000, toolSummary: 'Fake permission probe' },
      };
      update({ ...toolCall, status: 'in_progress' });

      const permissionId = nextServerRequestId++;
      const decision = await new Promise((resolve) => {
        pendingPermissions.set(permissionId, resolve);
        writeLine({
          jsonrpc: '2.0',
          id: permissionId,
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall,
            options: [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          },
        });
      });

      if (decision === 'allow') {
        update({
          sessionUpdate: 'tool_call_update',
          toolCallId,
          name: 'run_command',
          args: toolCall.args,
          status: 'completed',
          kind: 'execute',
          title: toolCall.title,
          rawInput: toolCall.rawInput,
          rawOutput: {
            output: 'Command exited with code 0.\n\nCommand output:\nFAKE_AGY_PERMISSION\r\n',
            exit_code: 0,
          },
          content: [
            {
              type: 'content',
              content: {
                type: 'text',
                text: 'Command exited with code 0.\n\nCommand output:\nFAKE_AGY_PERMISSION\r\n',
              },
            },
          ],
        });
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ALLOWED' } });
      } else {
        update({
          sessionUpdate: 'tool_call_update',
          toolCallId,
          name: 'run_command',
          args: toolCall.args,
          status: 'failed',
          kind: 'execute',
          title: toolCall.title,
          rawInput: toolCall.rawInput,
          content: [{ type: 'content', content: { type: 'text', text: 'Permission denied' } }],
        });
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DENIED' } });
      }
    } else {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FAKE_ACP_OK' } });
    }

    update({ sessionUpdate: 'usage_update', used: 42, size: 1048576 });
    respond(id, {
      stopReason: 'end_turn',
      usage: {
        inputTokens: 1,
        outputTokens: 2,
        cachedReadTokens: 0,
        cachedWriteTokens: 0,
        thoughtTokens: 0,
        totalTokens: 3,
      },
    });
  };

  const handleMessage = (message) => {
    if (message && typeof message === 'object' && 'result' in message && pendingPermissions.has(message.id)) {
      const resolve = pendingPermissions.get(message.id);
      pendingPermissions.delete(message.id);
      resolve(message.result?.outcome?.optionId);
      return;
    }
    if (!message || typeof message !== 'object' || typeof message.method !== 'string') return;

    if (message.method === 'session/cancel') {
      // A NOTIFICATION by protocol: the measured real server sends no reply.
      if (activeSlowPrompt) {
        const held = activeSlowPrompt;
        activeSlowPrompt = null;
        held.resolve();
      }
      return;
    }

    if (message.method === 'initialize') {
      log({ event: 'request', method: 'initialize' });
      respond(message.id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          load_session: true,
          promptCapabilities: { image: true, audio: false, embeddedContext: true },
          sessionCapabilities: {
            resume: {},
            close: {},
            load: {},
            list: {},
            additionalDirectories: {},
            fork: {},
          },
          session_capabilities: {
            resume: {},
            close: {},
            load: {},
            list: {},
            additionalDirectories: {},
            fork: {},
          },
          auth: { logout: {} },
          _meta: { antigravity: { tier: true, systemPrompt: { append: true }, autoReview: true } },
        },
        agentInfo: { name: 'Antigravity ACP Server', version: VERSION },
        authMethods: AUTH_METHODS,
      });
      return;
    }

    if (message.method === 'authenticate') {
      const methodId = message.params?.methodId;
      log({ event: 'request', method: 'authenticate', methodId });
      if (methodId === 'oauth-personal') {
        respond(message.id, { mode: 'oauth-personal' });
        return;
      }
      if (methodId !== 'gateway' || process.env.AGY_ACP_ENABLE_GATEWAY_AUTH !== '1') {
        respondError(message.id, -32602, `Unsupported auth method: "${String(methodId)}"`);
        return;
      }
      authenticatedGateway = true;
      respond(message.id, { mode: 'gateway' });
      return;
    }

    if (message.method === 'session/new') {
      log({ event: 'request', method: 'session/new' });
      respond(message.id, sessionResult(sessionId, currentModels()));
      return;
    }

    if (message.method === 'session/load') {
      log({ event: 'request', method: 'session/load', sessionId: message.params?.sessionId });
      // The negative arm: a load the child refuses must surface, not fall
      // through to a fresh conversation.
      if (process.env.FAKE_AGY_FAIL_LOAD === '1') {
        respondError(message.id, -32000, 'Session not found');
        return;
      }
      respond(message.id, sessionResult(message.params?.sessionId || sessionId, currentModels()));
      return;
    }

    if (message.method === 'session/prompt') {
      log({ event: 'request', method: 'session/prompt' });
      void handlePrompt(message.id, message.params);
      return;
    }

    if (message.method === 'session/set_model') {
      const requested = String(message.params?.modelId ?? '');
      log({ event: 'request', method: 'session/set_model', modelId: requested });
      if (!currentModels().availableModels.some((model) => model.modelId === requested)) {
        respondError(message.id, -32602, `Unknown model ID: ${requested}`);
        return;
      }
      respond(message.id, {});
      return;
    }

    if (message.method === 'session/set_mode') {
      log({ event: 'request', method: 'session/set_mode' });
      respond(message.id, {});
      return;
    }

    if (message.method === 'session/close') {
      log({ event: 'request', method: 'session/close' });
      respond(message.id, {});
      return;
    }

    // `session/fork` is intentionally not implemented: its real semantics were
    // not measured, so the fixture refuses to guess. `session/cancel` is a
    // notification and is handled above.
    respondError(message.id, -32601, `Method not found: ${message.method}`);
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

/**
 * Headless `agy --input-format stream-json --output-format stream-json`.
 * Mirrors the measured init / step_update / result events and the two measured
 * error branches for malformed stream input.
 *
 * Also answers the per-run invocation (`agy --print <prompt>
 * --output-format stream-json`, optionally `--conversation <id>`), which is
 * what `agy-runtime.provider.ts` drives. The M5 arm adds two measured shapes:
 *
 *   · a `tool` step (`FAKE_AGY_TOOL`) with `tool_info.parameters` /
 *     `tool_info.output`; and
 *   · a SOFT DENIAL (`FAKE_AGY_SOFT_DENY`): `result.status: "SUCCESS"` with an
 *     empty response and `denied_actions`, exactly the reading the real 1.5.25
 *     CLI produced when headless mode could not prompt for a command.
 */
const runHeadless = (promptFromArgv) => {
  const conversationFlag = argv.findIndex((arg) => arg === '--conversation' || arg === '-r' || arg === '--resume');
  const modelFlag = argv.findIndex((arg) => arg === '--model');
  const conversationId = conversationFlag >= 0
    ? (argv[conversationFlag + 1] || randomUUID())
    : randomUUID();
  const model = modelFlag >= 0 ? (argv[modelFlag + 1] || 'gemini-4-hydrogen-low') : 'gemini-4-hydrogen-low';
  let numTurns = 0;
  let buffer = '';

  const emit = (value) => writeLine(value);

  emit({
    event: 'init',
    conversation_id: conversationId,
    init: {
      model,
      cwd: process.cwd(),
      tools: ['run_command', 'read_file', 'write_to_file'],
      permission_mode: 'request-review',
    },
  });

  const usage = {
    input_tokens: 12,
    output_tokens: 3,
    thinking_tokens: 0,
    cache_read_tokens: 0,
    total_tokens: 15,
  };

  const runTurn = (text) => {
    numTurns += 1;
    emit({
      event: 'step_update',
      step_update: {
        conversation_id: conversationId,
        step_index: numTurns * 3 - 3,
        state: 'DONE',
        step_type: 'user_input',
      },
    });

    if (/FAKE_AGY_SOFT_DENY/.test(text)) {
      const command = 'echo FAKE_AGY_SOFT_DENY';
      const errorMessage = 'permission check failed for unsandboxed "' + command + '": user denied permission to run command:\n'
        + command
        + '\nDo not attempt to circumvent this denial by rephrasing the command, using alternative tools/scripts, or accessing the same target resource.';
      emit({
        event: 'step_update',
        step_update: {
          conversation_id: conversationId,
          step_index: numTurns * 3 - 2,
          state: 'DONE',
          step_type: 'agent_response',
          duration_seconds: 0.01,
          usage,
        },
      });
      emit({
        event: 'step_update',
        step_update: {
          conversation_id: conversationId,
          step_index: numTurns * 3 - 1,
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: command } },
        },
      });
      emit({
        event: 'step_update',
        step_update: {
          conversation_id: conversationId,
          step_index: numTurns * 3 - 1,
          state: 'ERROR',
          step_type: 'tool',
          tool_name: 'run_command',
          duration_seconds: 0.01,
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: command },
            error: { type: 'TOOL_ERROR', message: errorMessage },
          },
        },
      });
      process.stderr.write(
        'jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.\n',
      );
      emit({
        event: 'result',
        result: {
          conversation_id: conversationId,
          status: 'SUCCESS',
          response: '',
          duration_seconds: 0.02,
          num_turns: numTurns,
          usage: { ...usage, output_tokens: 0, total_tokens: usage.input_tokens },
          denied_actions: [{ action: 'command', display_name: 'Bash' }],
        },
      });
      return;
    }

    emit({
      event: 'step_update',
      step_update: {
        conversation_id: conversationId,
        step_index: numTurns * 3 - 2,
        state: 'ACTIVE',
        step_type: 'agent_response',
        text_delta: 'FAKE_STREAM_O',
      },
    });

    if (/FAKE_AGY_TOOL/.test(text)) {
      emit({
        event: 'step_update',
        step_update: {
          conversation_id: conversationId,
          step_index: numTurns * 3 - 1,
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'echo FAKE_AGY_TOOL' } },
        },
      });
      emit({
        event: 'step_update',
        step_update: {
          conversation_id: conversationId,
          step_index: numTurns * 3 - 1,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          duration_seconds: 0.01,
          tool_info: {
            name: 'run_command',
            parameters: { CommandLine: 'echo FAKE_AGY_TOOL' },
            output: { output: 'Command exited with code 0.\n\nCommand output:\nFAKE_AGY_TOOL\r\n', exit_code: 0 },
          },
        },
      });
    }

    emit({
      event: 'step_update',
      step_update: {
        conversation_id: conversationId,
        step_index: numTurns * 3 - 2,
        state: 'DONE',
        step_type: 'agent_response',
        text_delta: 'K\n',
        duration_seconds: 0.01,
        usage,
      },
    });
    emit({
      event: 'result',
      result: {
        conversation_id: conversationId,
        status: 'SUCCESS',
        response: 'FAKE_STREAM_OK\n',
        duration_seconds: 0.02,
        num_turns: numTurns,
        usage,
      },
    });
    void text;
  };

  const fail = (message) => {
    emit({
      event: 'result',
      result: {
        conversation_id: conversationId,
        status: 'ERROR',
        response: '',
        error: message,
        duration_seconds: 0,
        num_turns: 0,
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          thinking_tokens: 0,
          cache_read_tokens: 0,
          total_tokens: 0,
        },
        finished_reason: 'error',
      },
    });
    process.stderr.write(`error: ${message}\n`);
    process.exitCode = 1;
  };

  const handleStreamMessage = (message) => {
    if (!message || typeof message !== 'object' || typeof message.event !== 'string') {
      fail('stream input message is missing the "event" field');
      return;
    }
    if (message.event !== 'user') {
      process.stderr.write(
        `warning: ignoring unsupported stream input message event "${message.event}"\n`,
      );
      return;
    }
    if (!message.message || typeof message.message !== 'object') {
      fail('stream input "user" message is missing the "message" field');
      return;
    }
    const content = Array.isArray(message.message.content) ? message.message.content : [];
    const text = content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('');
    runTurn(text);
  };

  if (argv.includes('--input-format')) {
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
          fail('stream input message is not valid JSON');
          return;
        }
        handleStreamMessage(message);
        if (process.exitCode) return;
      }
    });
    process.stdin.on('end', () => {
      if (!process.exitCode) process.exitCode = 0;
    });
    return;
  }

  if (/FAKE_AGY_SLOW/.test(promptFromArgv || '')) {
    // The per-run abort arm: the turn opens (init is already emitted) and stays
    // alive until the runtime signals its process group.
    setInterval(() => {}, 1_000);
    return;
  }

  runTurn(promptFromArgv || '');
};


const printIndex = argv.findIndex((arg) => arg === '--print' || arg === '-p' || arg === '--prompt');
if (argv.includes('--version')) {
  process.stdout.write(VERSION + '\n');
  process.exit(0);
} else if (argv[0] === 'acp') {
  runAcp();
} else if (printIndex >= 0) {
  runHeadless(argv[printIndex + 1] || '');
} else if (argv.includes('--input-format')) {
  runHeadless('');
} else {
  process.stderr.write('Usage: fake-agy --version | fake-agy acp | fake-agy --print=<prompt>\n');
  process.exitCode = 2;
}
