#!/usr/bin/env node
/**
 * Deterministic stand-in for `agy` in the agy-permission browser criterion.
 *
 * The shipped `AgyHostDriver` is driven against this process by the
 * `AGY_BIN` seam the launch facts already read; nothing in the product is
 * stubbed. The stand-in speaks the measured 1.5.25 ACP dialect (newline-
 * delimited JSON-RPC 2.0) and, for every `session/prompt`, asks one
 * `session/request_permission` for a `run_command` tool call — which is the
 * surface the criterion is about.
 *
 * Every frame it receives and every decision it applies is appended to
 * `QUAY_E2E_AGY_READINGS`, so the spec's readings are this process's own
 * account of whether the command executed, not a DOM inference.
 *
 * `agy --version` and `agy models` are answered too, because the provider's
 * read facets probe installation and the model catalog before the picker draws.
 */
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const VERSION = '1.5.25';
const argv = process.argv.slice(2);
const READINGS_PATH = process.env.QUAY_E2E_AGY_READINGS || '';

const MODELS = {
  availableModels: [
    { modelId: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
    { modelId: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
    { modelId: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
    { modelId: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
  ],
  currentModelId: 'gemini-4-hydrogen-high',
};

const MODES = {
  currentModeId: 'default',
  availableModes: [
    { id: 'default', name: 'Default', description: 'Ask before edits and commands.' },
    { id: 'accept-edits', name: 'Accept Edits', description: 'Approve file edits without asking.' },
    { id: 'plan', name: 'Plan', description: 'Plan before executing.' },
  ],
};

const READINGS = {
  pid: process.pid,
  startedAt: new Date().toISOString(),
  sessionIds: [],
  permissionRequests: [],
  permissionReplies: [],
  toolCalls: [],
  prompts: [],
  /** Every `session/set_mode` the shipped driver sent, in arrival order. */
  modeChanges: [],
  /** Headless per-run invocations (`agy --print … --output-format stream-json`). */
  headless: [],
};

const flush = () => {
  if (!READINGS_PATH) return;
  try {
    fs.writeFileSync(READINGS_PATH, `${JSON.stringify(READINGS, null, 2)}\n`, 'utf8');
  } catch {
    // A missing readings path is the criterion's broken selection, not this
    // fixture's failure to speak ACP; the frames still flow.
  }
};

const writeLine = (value) => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

/** `agy models` — the measured header plus `id<TAB>name` rows. */
const runModels = () => {
  process.stdout.write('Fetching available models...\n');
  for (const model of MODELS.availableModels) {
    process.stdout.write(`${model.modelId}\t${model.name}\n`);
  }
};

const sessionResult = (sessionId, modeId = MODES.currentModeId) => ({
  sessionId,
  models: MODELS,
  modes: { ...MODES, currentModeId: modeId },
  configOptions: [],
});

/**
 * The per-run headless branch: `agy --disable-slash-commands --output-format
 * stream-json [--conversation <id>] --print <prompt>`.
 *
 * The shipped `agy-runtime.provider.ts` spawns exactly this argv. The prompt is
 * the spec's own text; a message containing `FAKE_AGY_TOOL` adds a measured
 * `run_command` step, so the transcript has both an assistant text row and a
 * tool row to read. Every invocation is recorded under `READINGS.headless`,
 * which is how the spec proves the turn took the PER-RUN path (an ACP turn
 * would have recorded `sessionIds`/`permissionRequests` instead).
 */
const runHeadless = () => {
  const conversationFlag = argv.findIndex(
    (arg) => arg === '--conversation' || arg === '-r' || arg === '--resume',
  );
  const conversationId = conversationFlag >= 0
    ? (argv[conversationFlag + 1] || randomUUID())
    : randomUUID();
  const printIndex = argv.findIndex((arg) => arg === '--print' || arg === '-p' || arg === '--prompt');
  const prompt = printIndex >= 0 ? (argv[printIndex + 1] || '') : '';
  READINGS.headless.push({
    conversationId,
    prompt,
    startedAt: new Date().toISOString(),
  });
  flush();

  const usage = {
    input_tokens: 12000,
    output_tokens: 4,
    thinking_tokens: 0,
    cache_read_tokens: 0,
    total_tokens: 12004,
  };
  const emit = (value) => writeLine(value);

  emit({
    event: 'init',
    conversation_id: conversationId,
    init: {
      model: 'gemini-4-hydrogen-low',
      cwd: process.cwd(),
      tools: ['run_command', 'view_file', 'write_to_file'],
      permission_mode: 'request-review',
    },
  });
  emit({
    event: 'step_update',
    step_update: {
      conversation_id: conversationId,
      step_index: 0,
      state: 'DONE',
      step_type: 'user_input',
    },
  });
  emit({
    event: 'step_update',
    step_update: {
      conversation_id: conversationId,
      step_index: 1,
      state: 'ACTIVE',
      step_type: 'agent_response',
      text_delta: 'AGY_E2E_',
    },
  });

  if (prompt.includes('FAKE_AGY_TOOL')) {
    emit({
      event: 'step_update',
      step_update: {
        conversation_id: conversationId,
        step_index: 2,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'run_command',
        tool_info: { name: 'run_command', parameters: { CommandLine: 'echo AGY_E2E_TOOL' } },
      },
    });
    emit({
      event: 'step_update',
      step_update: {
        conversation_id: conversationId,
        step_index: 2,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'run_command',
        duration_seconds: 0.01,
        tool_info: {
          name: 'run_command',
          parameters: { CommandLine: 'echo AGY_E2E_TOOL' },
          output: {
            output: 'Command exited with code 0.\n\nCommand output:\nAGY_E2E_TOOL\r\n',
            exit_code: 0,
          },
        },
      },
    });
  }

  emit({
    event: 'step_update',
    step_update: {
      conversation_id: conversationId,
      step_index: 1,
      state: 'DONE',
      step_type: 'agent_response',
      text_delta: 'REPLY\n',
      duration_seconds: 0.01,
      usage,
    },
  });
  emit({
    event: 'result',
    result: {
      conversation_id: conversationId,
      status: 'SUCCESS',
      response: 'AGY_E2E_REPLY\n',
      duration_seconds: 0.02,
      num_turns: 1,
      usage,
    },
  });
};

/**
 * The ACP server: one conversation per process, one prompt at a time.
 */
const runAcp = () => {
  const sessionId = randomUUID();
  READINGS.sessionIds.push(sessionId);
  flush();

  let buffer = '';
  let nextServerRequestId = 1000;
  const pendingPermissions = new Map();
  let activePrompt = null;
  /** The live mode of this conversation, as the real server keeps it. */
  let currentModeId = MODES.currentModeId;

  const respond = (id, result) => writeLine({ jsonrpc: '2.0', id, result });
  const respondError = (id, code, message) =>
    writeLine({ jsonrpc: '2.0', id, error: { code, message } });
  const update = (body) => writeLine({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId, update: body },
  });

  const askPermission = (toolCall) => new Promise((resolve) => {
    const rpcId = nextServerRequestId++;
    pendingPermissions.set(rpcId, resolve);
    READINGS.permissionRequests.push({
      rpcId,
      sessionId,
      toolCallId: toolCall.toolCallId,
      toolName: toolCall.name,
      title: toolCall.title,
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
      receivedAt: new Date().toISOString(),
    });
    flush();
    writeLine({
      jsonrpc: '2.0',
      id: rpcId,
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

  const handlePrompt = async (id, params) => {
    const text = Array.isArray(params?.prompt)
      ? params.prompt.filter((part) => part?.type === 'text').map((part) => part.text).join('')
      : '';
    const toolCallId = `call_e2e_${randomUUID().slice(0, 8)}`;
    const commandLine = /AGY_E2E_[A-Z_]+/.exec(text)?.[0] ?? 'echo AGY_E2E';
    activePrompt = { id };

    update({ sessionUpdate: 'usage_update', used: 0, size: 1048576 });
    update({
      sessionUpdate: 'session_info_update',
      title: text.split('\n')[0].slice(0, 40) || 'agy permission e2e',
    });

    const toolCall = {
      sessionUpdate: 'tool_call',
      toolCallId,
      name: 'run_command',
      args: { CommandLine: commandLine, WaitMsBeforeAsync: 5000, toolSummary: 'E2E permission probe' },
      status: 'pending',
      kind: 'execute',
      title: commandLine,
      rawInput: { CommandLine: commandLine, WaitMsBeforeAsync: 5000, toolSummary: 'E2E permission probe' },
    };
    update({ ...toolCall, status: 'in_progress' });

    // The unattended criterion closes the browser before the agent asks; the
    // marker gives it that window deterministically instead of racing the
    // permission frame against a socket close.
    if (/AGY_E2E_DELAY/.test(text)) {
      await new Promise((resolve) => setTimeout(resolve, 2_500));
    }

    let decision = 'not-asked';
    if (currentModeId === 'plan') {
      // Plan mode does not execute the command and, measured, does not ask:
      // the turn still ends normally.
      READINGS.toolCalls.push({
        toolCallId, status: 'failed', executed: false, output: null, mode: currentModeId,
      });
      flush();
      update({
        ...toolCall,
        sessionUpdate: 'tool_call_update',
        status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: 'Plan mode: command not executed' } }],
      });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'PLAN_ONLY' } });
    } else if (currentModeId === 'accept-edits') {
      // Accept Edits runs workspace commands without asking, which is what
      // makes it a real permissive resident default without the removed flag.
      const output = `Command exited with code 0.\n\nCommand output:\n${commandLine}\r\n`;
      READINGS.toolCalls.push({ toolCallId, status: 'completed', executed: true, output, mode: currentModeId });
      flush();
      update({
        ...toolCall,
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        rawOutput: { output, exit_code: 0 },
        content: [{ type: 'content', content: { type: 'text', text: output } }],
      });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'COMMAND_EXECUTED' } });
    } else {
      decision = await askPermission(toolCall);

      if (decision === 'allow') {
        const output = `Command exited with code 0.\n\nCommand output:\n${commandLine}\r\n`;
        READINGS.toolCalls.push({
          toolCallId, status: 'completed', executed: true, output, mode: currentModeId,
        });
        flush();
        update({
          ...toolCall,
          sessionUpdate: 'tool_call_update',
          status: 'completed',
          rawOutput: { output, exit_code: 0 },
          content: [{ type: 'content', content: { type: 'text', text: output } }],
        });
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'COMMAND_EXECUTED' } });
      } else {
        READINGS.toolCalls.push({
          toolCallId, status: 'failed', executed: false, output: null, mode: currentModeId,
        });
        flush();
        update({
          ...toolCall,
          sessionUpdate: 'tool_call_update',
          status: 'failed',
          content: [{ type: 'content', content: { type: 'text', text: 'Permission denied' } }],
        });
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'COMMAND_DENIED' } });
      }
    }

    update({ sessionUpdate: 'usage_update', used: 42, size: 1048576 });
    READINGS.prompts.push({
      sessionId, toolCallId, decision, stopReason: 'end_turn', text, mode: currentModeId,
    });
    flush();
    activePrompt = null;
    respond(id, { stopReason: 'end_turn' });
  };

  const handleMessage = (message) => {
    if (message && typeof message === 'object' && 'result' in message && pendingPermissions.has(message.id)) {
      const resolve = pendingPermissions.get(message.id);
      pendingPermissions.delete(message.id);
      const optionId = message.result?.outcome?.optionId ?? 'deny';
      READINGS.permissionReplies.push({ rpcId: message.id, optionId, answeredAt: new Date().toISOString() });
      flush();
      resolve(optionId);
      return;
    }
    if (!message || typeof message !== 'object' || typeof message.method !== 'string') return;

    if (message.method === 'session/cancel') {
      // A notification by protocol: no reply. The in-flight prompt settles itself.
      if (activePrompt) {
        const held = activePrompt;
        activePrompt = null;
        READINGS.prompts.push({ sessionId, decision: 'cancelled', stopReason: 'cancelled' });
        flush();
        respond(held.id, { stopReason: 'cancelled' });
      }
      return;
    }

    if (message.method === 'initialize') {
      respond(message.id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, audio: false, embeddedContext: true },
          sessionCapabilities: { load: {}, list: {}, close: {} },
        },
        agentInfo: { name: 'Antigravity ACP Server', version: VERSION },
        authMethods: [{ id: 'oauth-personal', name: 'Log in with Google', description: 'Google account' }],
      });
      return;
    }
    if (message.method === 'authenticate') {
      // The shipped driver authenticates the Google Official route explicitly
      // before session/new; a stand-in that does not answer this reads as a
      // failed turn, not as an unauthenticated one.
      const methodId = String(message.params?.methodId ?? '');
      if (methodId === 'oauth-personal') {
        respond(message.id, { mode: 'oauth-personal' });
        return;
      }
      respondError(message.id, -32602, `Unsupported auth method: "${methodId}"`);
      return;
    }
    if (message.method === 'session/new' || message.method === 'session/load') {
      respond(message.id, sessionResult(message.params?.sessionId || sessionId, currentModeId));
      return;
    }
    if (message.method === 'session/prompt') {
      void handlePrompt(message.id, message.params);
      return;
    }
    if (message.method === 'session/set_mode') {
      const modeId = String(message.params?.modeId ?? '');
      if (!MODES.availableModes.some((mode) => mode.id === modeId)) {
        respondError(message.id, -32602, `Unknown mode ID: ${modeId}`);
        return;
      }
      currentModeId = modeId;
      READINGS.modeChanges.push({ modeId, sessionId, at: new Date().toISOString() });
      flush();
      respond(message.id, {});
      // Measured order (probe2.mjs): empty result, then the reading frame.
      update({ sessionUpdate: 'current_mode_update', currentModeId: modeId });
      return;
    }
    if (
      message.method === 'session/set_model'
      || message.method === 'session/close'
    ) {
      respond(message.id, {});
      return;
    }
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

if (argv[0] === '--version' || argv[0] === 'version') {
  process.stdout.write(`${VERSION}\n`);
} else if (argv[0] === 'models') {
  runModels();
} else if (argv[0] === 'acp' || argv.length === 0) {
  runAcp();
} else if (
  argv.includes('--print')
  || argv.includes('-p')
  || argv.includes('--prompt')
  || argv.includes('--input-format')
) {
  runHeadless();
} else {
  process.stderr.write(`fake agy: unsupported command ${argv.join(' ')}\n`);
  process.exit(2);
}
