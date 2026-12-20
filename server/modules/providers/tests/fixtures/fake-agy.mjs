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
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

/** Resolves builtins from this module (an ESM fixture cannot call `require`). */
const requireBuiltin = createRequire(import.meta.url);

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

/**
 * The service-specific catalog a gateway-authenticated child advertises.
 *
 * This is the 1.5.28 capture in `docs/evidence/agy-models-catalog/`
 * (2026-12-10, tokyo-alpha profile): twenty-one rows whose two Gemini builtins
 * are `gemini-4-hydrogen` (Medium) and `gemini-4-neon` (High). The default
 * `MODELS` above stays the official OAuth route's catalog — a different route
 * with a different, smaller list — so both routes have a faithful stand-in.
 */
const GATEWAY_MODELS = {
  availableModels: [
    { modelId: 'qwen3.8-omni-flash', name: 'qwen3.8-omni-flash' },
    { modelId: 'v4.1flash-anthropic', name: 'v4.1flash-anthropic' },
    { modelId: 'v4.1flash', name: 'v4.1flash' },
    { modelId: 'v4pro', name: 'v4pro' },
    { modelId: 'gpt-5.6-sol', name: 'gpt-5.6-sol' },
    { modelId: 'gpt-5.6-terra', name: 'gpt-5.6-terra' },
    { modelId: 'gpt-6.1-sol', name: 'gpt-6.1-sol' },
    { modelId: 'gpt-6-sol', name: 'gpt-6-sol' },
    { modelId: 'gpt-6-astra', name: 'gpt-6-astra' },
    { modelId: 'glm-5.3', name: 'glm-5.3' },
    { modelId: 'qwen3.8-max', name: 'qwen3.8-max' },
    { modelId: 'qwen3.8-flash', name: 'qwen3.8-flash' },
    { modelId: 'glm-5.2', name: 'glm-5.2' },
    { modelId: 'v4.1flash-tc', name: 'v4.1flash-tc' },
    { modelId: 'gpt-5.5', name: 'gpt-5.5' },
    { modelId: 'gpt-6-luna', name: 'gpt-6-luna' },
    { modelId: 'v4pro-anthropic', name: 'v4pro-anthropic' },
    { modelId: 'gpt-5.6-luna', name: 'gpt-5.6-luna' },
    { modelId: 'v4.1flash-tc-anthropic', name: 'v4.1flash-tc-anthropic' },
    { modelId: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen (Medium)' },
    { modelId: 'gemini-4-neon', name: 'Gemini 4 Neon (High)' },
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

/**
 * The slash commands the fake ACP server advertises for a session.
 *
 * The real 1.5.25 server sends an `available_commands_update` frame right after
 * `session/new`/`session/load` — before any turn exists. Reproducing that order
 * is what lets the driver criterion prove the frame is read rather than dropped
 * by the "no turn in flight" early return. `quay:execute` keeps the namespaced
 * shape the real server advertises when a plugin is installed.
 */
const AVAILABLE_COMMANDS = [
  { name: 'goal', description: 'Run until the specified goal is completely finished.' },
  { name: 'swarm', description: 'Run a swarm of agents working in parallel.' },
  { name: 'quay:execute', description: 'Drive a quay task toward done.' },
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

const sessionResult = (sessionId, models = MODELS, modeId = MODES.currentModeId) => ({
  sessionId,
  models,
  modes: { ...MODES, currentModeId: modeId },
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

/**
 * Whether `session/new`'s reply and the `available_commands_update` that follows
 * it leave the child in ONE stdout write.
 *
 * The real 1.5.25 server writes both back-to-back. Whether the parent's readline
 * sees one chunk or two is a transport accident, and the commands frame is
 * dispatched before the `session/new` reply's continuation adopts the ACP
 * session id. Making the single-chunk case deterministic turns that accident
 * into a criterion: with the switch on, the pre-adopt frame path is exercised
 * on EVERY run instead of ~1 run in 10 under load
 * (gap-ac483-available-commands-session-new-chunk-race).
 */
const COALESCE_SESSION_NEW_COMMANDS = process.env.FAKE_AGY_COALESCE_SESSION_NEW_COMMANDS === '1';

/** Writes several JSON-RPC lines in one `stdout.write`, i.e. one parent chunk. */
const writeLines = (values) => {
  process.stdout.write(values.map((value) => JSON.stringify(value) + '\n').join(''));
};

/**
 * The five frames one turn's thought arrives in, as `agent_thought_chunk`s.
 *
 * The real CLI emits a thought as a run of frames; this fixture used to emit a
 * single one, which is why the "N frames must fold onto one block" defect had no
 * browser-level coverage. The frames concatenate to exactly {@link WHOLE_THOUGHT},
 * the text a `PLANNER_RESPONSE` records for the same step when persistence is on.
 */
const THOUGHT_FRAMES = [
  'Fake thought frame 1: ',
  'the harness emits the thought ',
  'in five separate chunks so the client ',
  'must fold every frame onto one row ',
  'before the answer body streams.',
];
const WHOLE_THOUGHT = THOUGHT_FRAMES.join('');

/** The second thought segment a split-thought prompt emits after its tool call. */
const SECOND_THOUGHT_FRAMES = [
  'Fake thought frame 6: ',
  'the tool call ended, so this is ',
  'a second, semantically distinct thought ',
  'and it must draw as its OWN block, ',
  'not merge into the first one.',
];
const WHOLE_SECOND_THOUGHT = SECOND_THOUGHT_FRAMES.join('');

/**
 * The "say → act → say" turn, with the same lengths the defect's real turn had.
 *
 * Two narration steps (77 and 23 characters) separated by tool calls, then the
 * 2741-character body. The live path streams each as its own segment and the
 * persisted transcript records one `PLANNER_RESPONSE` per step, so a refresh
 * must draw the same three prose rows in the same order — never the body twice.
 */
const SEGMENT_NARRATION_ONE = '已确认候选 ID 空闲：`quay task view` 返回 `not found`，现在按方案 A 写入正文内容，随后用 task_get 复核完毕。';
const SEGMENT_NARRATION_TWO = '任务对象已创建，ID 未被占用。现在写入正文。';
const SEGMENT_BODY_PREFIX = '任务已经写入存储盘，并通过 `task_get` 核查完毕。';
const SEGMENT_BODY = (SEGMENT_BODY_PREFIX
  + '本条结论已在存储盘上复核，正文按方案 A 逐字保留。'.repeat(200)).slice(0, 2741);
const SEGMENT_THOUGHT_ONE = '先确认候选 ID 空闲，再写入正文。';
const SEGMENT_THOUGHT_TWO = '对象已创建，按方案 A 写正文。';
const SEGMENT_THOUGHT_THREE = '正文已写入存储盘，用 task_get 复核。';

/**
 * Writes the persisted agy artefacts the app's history read uses, so a refresh
 * draws the same turn the live stream just drew.
 *
 * Two files, in the order the watcher depends on: the summaries index first
 * (the session is indexed from it, and a transcript event arriving before its
 * summary row would be dropped as "no workspace"), then the transcript. Every
 * write is gated on `FAKE_AGY_PERSIST_TRANSCRIPT=1`; the protocol tests keep the
 * fixture side-effect free.
 */
const persistTurn = ({ sessionId, cwd, prompt, thinking, body, stepIndex, secondThought, segments }) => {
  if (process.env.FAKE_AGY_PERSIST_TRANSCRIPT !== '1') {
    return;
  }
  const home = process.env.HOME;
  if (!home || !sessionId) {
    return;
  }

  const cliRoot = path.join(home, '.gemini', 'antigravity-cli');
  const transcriptPath = path.join(
    cliRoot,
    'brain',
    sessionId,
    '.system_generated',
    'logs',
    'transcript_full.jsonl',
  );
  const now = new Date().toISOString();

  // The index row is what `AgySessionSynchronizer.indexTranscript` reads for the
  // project path; without it a transcript is not a session.
  mkdirSync(cliRoot, { recursive: true });
  const summariesPath = path.join(cliRoot, 'conversation_summaries.db');
  try {
    // node:sqlite is a builtin in the Node versions this repo runs; imported
    // lazily so the fixture still starts where it is absent.
    const { DatabaseSync } = requireBuiltin('node:sqlite');
    const db = new DatabaseSync(summariesPath);
    db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        preview TEXT,
        step_count INTEGER,
        last_modified_time TEXT,
        workspace_uris TEXT,
        status TEXT,
        project_id TEXT,
        app_data_dir TEXT,
        last_user_input_time TEXT
      )
    `);
    db.prepare(`
      INSERT INTO conversation_summaries (
        conversation_id, title, preview, step_count, last_modified_time,
        workspace_uris, status, project_id, app_data_dir, last_user_input_time
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        title = excluded.title,
        preview = excluded.preview,
        step_count = excluded.step_count,
        last_modified_time = excluded.last_modified_time,
        workspace_uris = excluded.workspace_uris,
        last_user_input_time = excluded.last_user_input_time
    `).run(
      sessionId,
      prompt.split('\n')[0].slice(0, 40) || 'Fake session',
      prompt.slice(0, 80),
      3,
      now,
      JSON.stringify(cwd ? [`file://${cwd}`] : []),
      'completed',
      'fake-project',
      cliRoot,
      now,
    );
    db.close();
  } catch (error) {
    process.stderr.write(`fake-agy: summary db write failed: ${String(error)}\n`);
  }

  mkdirSync(path.dirname(transcriptPath), { recursive: true });
  const rows = segments
    ? [
        // Say → act → say → act → say, in the real turn's shape: each narration
        // step carries prose AND the tool call it makes (which is why the old
        // normalization dropped it), and the body step comes last, once.
        {
          type: 'USER_INPUT',
          content: `<USER_REQUEST>${prompt}</USER_REQUEST>`,
          created_at: now,
          step_index: stepIndex,
        },
        {
          type: 'PLANNER_RESPONSE',
          content: SEGMENT_NARRATION_ONE,
          thinking: SEGMENT_THOUGHT_ONE,
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo FAKE_AGY_SEGMENTS_ONE' } }],
          created_at: now,
          step_index: stepIndex + 1,
        },
        {
          type: 'GENERIC',
          content: 'FAKE_AGY_SEGMENTS_ONE\r\n',
          created_at: now,
          step_index: stepIndex + 2,
        },
        {
          type: 'PLANNER_RESPONSE',
          content: SEGMENT_NARRATION_TWO,
          thinking: SEGMENT_THOUGHT_TWO,
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo FAKE_AGY_SEGMENTS_TWO' } }],
          created_at: now,
          step_index: stepIndex + 3,
        },
        {
          type: 'GENERIC',
          content: 'FAKE_AGY_SEGMENTS_TWO\r\n',
          created_at: now,
          step_index: stepIndex + 4,
        },
        {
          type: 'PLANNER_RESPONSE',
          content: body,
          thinking: SEGMENT_THOUGHT_THREE,
          created_at: now,
          step_index: stepIndex + 5,
          input_tokens: 1,
          output_tokens: 2,
        },
      ]
    : secondThought
    ? [
        // Think → act → think: three steps, so the history read draws the same two
        // thoughts around a tool row that the live stream did.
        {
          type: 'USER_INPUT',
          content: `<USER_REQUEST>${prompt}</USER_REQUEST>`,
          created_at: now,
          step_index: stepIndex,
        },
        {
          type: 'PLANNER_RESPONSE',
          thinking,
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo FAKE_AGY_THINK_SPLIT' } }],
          created_at: now,
          step_index: stepIndex + 1,
        },
        {
          type: 'GENERIC',
          content: 'FAKE_AGY_THINK_SPLIT\r\n',
          created_at: now,
          step_index: stepIndex + 2,
        },
        {
          type: 'PLANNER_RESPONSE',
          content: body,
          thinking: secondThought,
          created_at: now,
          step_index: stepIndex + 3,
          input_tokens: 1,
          output_tokens: 2,
        },
      ]
    : [
        {
          type: 'USER_INPUT',
          content: `<USER_REQUEST>${prompt}</USER_REQUEST>`,
          created_at: now,
          step_index: stepIndex,
        },
        {
          type: 'PLANNER_RESPONSE',
          content: body,
          thinking,
          created_at: now,
          step_index: stepIndex + 1,
          input_tokens: 1,
          output_tokens: 2,
        },
      ];
  try {
    appendFileSync(transcriptPath, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  } catch (error) {
    process.stderr.write(`fake-agy: transcript write failed: ${String(error)}\n`);
  }
};

/**
 * The next step index a persisted transcript ends at (`max step_index + 1`), or
 * 0 when the conversation has written nothing. Real agy keeps this counter for
 * the conversation across processes, so a `session/load` continues it.
 */
const transcriptStepCount = (conversationId) => {
  const home = process.env.HOME;
  if (!home || !conversationId) {
    return 0;
  }
  const transcriptPath = path.join(
    home,
    '.gemini',
    'antigravity-cli',
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript_full.jsonl',
  );
  try {
    let max = -1;
    for (const line of readFileSync(transcriptPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (typeof row?.step_index === 'number') {
          max = Math.max(max, row.step_index);
        }
      } catch {
        // A torn row cannot name the counter.
      }
    }
    return max + 1;
  } catch {
    return 0;
  }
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
  /**
   * The ACP session the conversation is ACTUALLY on.
   *
   * `session/new` uses the process's fresh id; `session/load` moves the
   * conversation onto the caller's existing id. The measured 1.5.28 server
   * names every later `session/update` with that loaded id (evidence
   * `docs/evidence/agy-token-usage/09-acp-session-load-resume.jsonl`), so a
   * restored turn's frames must not keep the throwaway new-process id.
   */
  let activeSessionId = sessionId;
  let buffer = '';
  let nextServerRequestId = 1000;
  const pendingPermissions = new Map();
  /** The prompt held open by FAKE_AGY_SLOW until a session/cancel arrives. */
  let activeSlowPrompt = null;
  /**
   * While non-zero, the conversation is unwinding a cancelled turn: a prompt
   * that arrives now is refused with the measured "running prompt is being
   * cancelled" error, exactly like the real server.
   */
  let cancellingUntil = 0;
  /** Set once a FAKE_AGY_CANCEL_REJECT_ONCE prompt has been refused. */
  let rejectedWhileCancelling = false;
  /** Set by an explicit `authenticate({methodId:"gateway"})` on a flagged child. */
  let authenticatedGateway = false;
  /** The workspace `session/new` named; the persisted summary reports it. */
  let sessionCwd = '';
  /** The live ACP mode, as the measured server keeps it per conversation. */
  let currentModeId = MODES.availableModes.some((mode) => mode.id === process.env.FAKE_AGY_INITIAL_MODE)
    ? process.env.FAKE_AGY_INITIAL_MODE
    : MODES.currentModeId;
  /** The next persisted step index, so two turns of one session get distinct row ids. */
  let persistedStepIndex = 0;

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

  const emitUpdate = (update) => notify({ sessionId: activeSessionId, update });
  const update = (value) => emitUpdate(value);
  /** A `session/update` about a named session (a load answers with the caller's id). */
  const emitUpdateFor = (targetSessionId, value) =>
    writeLine({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: targetSessionId, update: value } });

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

    if (/FAKE_AGY_ABORT_TOOL/.test(text)) {
      // A tool still running when the person aborts: the call opens, then the
      // turn is cancelled before the agent can send any `tool_call_update`.
      // The measured server answers the prompt with `stopReason: cancelled` and
      // never sends the update — the open-call tail the driver must settle.
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'call_fake_abort_tool',
        name: 'run_command',
        args: { CommandLine: 'sleep 30' },
        rawInput: { CommandLine: 'sleep 30' },
        status: 'in_progress',
        kind: 'execute',
        title: 'sleep 30',
      });
      await new Promise((resolve) => {
        activeSlowPrompt = { id, resolve };
      });
      activeSlowPrompt = null;
      respond(id, { stopReason: 'cancelled' });
      return;
    }

    /**
     * The thought frames one turn emits, as a run of consecutive chunks.
     *
     * This is the behaviour under the thought-rows criterion: a single thought
     * arrives as N frames, and the client is required to draw it as one block.
     */
    const emitThoughtFrames = (frames) => {
      for (const frame of frames) {
        update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: frame } });
      }
    };

    let persistedThinking = '';
    let persistedSecondThought = undefined;
    let persistedBody = 'FAKE_ACP_OK';
    let persistedSegments = false;

    if (/FAKE_AGY_THINK_SPLIT/.test(text)) {
      // Two semantically distinct thoughts with a tool call between them: the
      // client must draw TWO blocks, not fold the second into the first.
      emitThoughtFrames(THOUGHT_FRAMES);
      const splitToolCallId = 'call_fake_thought_' + randomUUID().slice(0, 8);
      update({
        sessionUpdate: 'tool_call',
        toolCallId: splitToolCallId,
        name: 'run_command',
        args: { CommandLine: 'echo FAKE_AGY_THINK_SPLIT' },
        rawInput: { CommandLine: 'echo FAKE_AGY_THINK_SPLIT' },
        status: 'completed',
        kind: 'execute',
        title: 'echo FAKE_AGY_THINK_SPLIT',
        rawOutput: { output: 'FAKE_AGY_THINK_SPLIT\r\n', exit_code: 0 },
        content: [{ type: 'content', content: { type: 'text', text: 'FAKE_AGY_THINK_SPLIT\r\n' } }],
      });
      emitThoughtFrames(SECOND_THOUGHT_FRAMES);
      persistedThinking = WHOLE_THOUGHT;
      persistedSecondThought = WHOLE_SECOND_THOUGHT;
    } else if (/FAKE_AGY_THINK/.test(text)) {
      emitThoughtFrames(THOUGHT_FRAMES);
      persistedThinking = WHOLE_THOUGHT;
    }

    /** One text chunk of a segment; the real CLI splits prose across frames. */
    const emitChunk = (chunkText) => update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: chunkText },
    });

    /** One completed `run_command` call — the frame the driver treats as a segment boundary. */
    const emitToolCall = (marker) => {
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'call_fake_segments_' + randomUUID().slice(0, 8),
        name: 'run_command',
        args: { CommandLine: `echo ${marker}` },
        rawInput: { CommandLine: `echo ${marker}` },
        status: 'completed',
        kind: 'execute',
        title: `echo ${marker}`,
        rawOutput: { output: `${marker}\r\n`, exit_code: 0 },
        content: [{ type: 'content', content: { type: 'text', text: `${marker}\r\n` } }],
      });
    };

    /** Emits `text` as two chunks, so one segment is visibly more than one frame. */
    const emitProseSegment = (segmentText) => {
      const splitAt = Math.ceil(segmentText.length / 2);
      emitChunk(segmentText.slice(0, splitAt));
      emitChunk(segmentText.slice(splitAt));
    };

    /**
     * The marker a `FAKE_AGY_PERMISSION` turn writes only when its command
     * really executed. The mode arms read the file's presence/exact contents
     * instead of inferring "ran" from a streamed word.
     */
    const permissionMarkerPath = process.env.FAKE_AGY_PERMISSION_MARKER;
    const recordPermissionExecution = (commandLine) => {
      if (!permissionMarkerPath) return;
      try {
        appendFileSync(permissionMarkerPath, `${commandLine}\n`);
      } catch {
        // A missing marker path is the criterion's own omission, not a protocol failure.
      }
    };

    if (/FAKE_AGY_TURN_SEGMENTS/.test(text)) {
      // The segment-boundary criterion's one-tool turn: two chunks, a tool call,
      // two chunks. The driver must close the first block at the call, so the
      // turn produces exactly two `stream_end` frames with different keys.
      emitProseSegment('first segment, both frames in one block.');
      emitToolCall('FAKE_AGY_TURN_SEGMENTS');
      emitProseSegment('second segment, split by the tool frame.');
      persistedBody = 'FAKE_AGY_TURN_SEGMENTS';
    } else if (/FAKE_AGY_SEGMENTS/.test(text)) {
      // The page criterion's say → act → say → act → say turn, persisted with
      // one prose row per step so a refresh must reproduce the live sequence.
      emitThoughtFrames([SEGMENT_THOUGHT_ONE]);
      emitProseSegment(SEGMENT_NARRATION_ONE);
      emitToolCall('FAKE_AGY_SEGMENTS_ONE');
      emitThoughtFrames([SEGMENT_THOUGHT_TWO]);
      emitProseSegment(SEGMENT_NARRATION_TWO);
      emitToolCall('FAKE_AGY_SEGMENTS_TWO');
      emitThoughtFrames([SEGMENT_THOUGHT_THREE]);
      emitProseSegment(SEGMENT_BODY);
      persistedBody = SEGMENT_BODY;
      persistedSegments = true;
    } else if (/FAKE_AGY_PERMISSION/.test(text)) {
      const commandLine = /FAKE_AGY_PERMISSION_[A-Z_]*/.exec(text)?.[0] ?? 'echo FAKE_AGY_PERMISSION';
      const toolCallId = 'call_fake_' + randomUUID().slice(0, 8);
      const toolCall = {
        sessionUpdate: 'tool_call',
        toolCallId,
        name: 'run_command',
        args: { CommandLine: commandLine, WaitMsBeforeAsync: 5000, toolSummary: 'Fake permission probe' },
        status: 'pending',
        kind: 'execute',
        title: commandLine,
        rawInput: { CommandLine: commandLine, WaitMsBeforeAsync: 5000, toolSummary: 'Fake permission probe' },
      };
      update({ ...toolCall, status: 'in_progress' });

      /** The completed branch: the command ran under this mode. */
      const completeCommand = () => {
        recordPermissionExecution(commandLine);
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
        persistedBody = 'ALLOWED';
      };

      if (currentModeId === 'plan') {
        // The measured Plan posture: the agent does not execute the tool, and
        // the turn still ends normally. No approval card exists in this mode.
        update({
          sessionUpdate: 'tool_call_update',
          toolCallId,
          name: 'run_command',
          args: toolCall.args,
          status: 'failed',
          kind: 'execute',
          title: toolCall.title,
          rawInput: toolCall.rawInput,
          content: [{ type: 'content', content: { type: 'text', text: 'Plan mode: command not executed' } }],
        });
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'PLANNED' } });
        persistedBody = 'PLANNED';
      } else {
        // Measured on 1.5.29: `accept-edits` only auto-approves FILE EDITS.
        // A `run_command` still sends `session/request_permission` in every
        // non-bypass mode, so the branch that asks is the honest stand-in for
        // both `default` and `accept-edits`. `bypassPermissions` is an app-level
        // policy: the ACP session stays in `default` and the broker answers the
        // request without a card.
        const permissionId = nextServerRequestId++;
        const decision = await new Promise((resolve) => {
          pendingPermissions.set(permissionId, resolve);
          writeLine({
            jsonrpc: '2.0',
            id: permissionId,
            method: 'session/request_permission',
            params: {
              sessionId: activeSessionId,
              toolCall,
              options: [
                { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
              ],
            },
          });
        });

        if (decision === 'allow') {
          completeCommand();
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
          persistedBody = 'DENIED';
        }
      }
    } else if (/FAKE_AGY_CANCEL_TOOL/.test(text)) {
      // The agent cancelled the call itself: the measured update carries
      // `status: 'cancelled'` on the same `toolCallId`, and the turn still ends
      // normally. The row must settle from that update, not stay `tool_use`.
      const toolCallId = 'call_fake_cancel_tool';
      update({
        sessionUpdate: 'tool_call',
        toolCallId,
        name: 'run_command',
        args: { CommandLine: 'echo FAKE_AGY_CANCEL_TOOL' },
        rawInput: { CommandLine: 'echo FAKE_AGY_CANCEL_TOOL' },
        status: 'in_progress',
        kind: 'execute',
        title: 'echo FAKE_AGY_CANCEL_TOOL',
      });
      update({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        name: 'run_command',
        status: 'cancelled',
        kind: 'execute',
        content: [{ type: 'content', content: { type: 'text', text: 'Cancelled by the user' } }],
      });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'CANCELLED' } });
      persistedBody = 'CANCELLED';
    } else if (/FAKE_AGY_ERROR_TOOL/.test(text)) {
      // The other measured terminal failure status. Same id, same requirement:
      // one error result, no lingering `tool_use`.
      const toolCallId = 'call_fake_error_tool';
      update({
        sessionUpdate: 'tool_call',
        toolCallId,
        name: 'run_command',
        args: { CommandLine: 'echo FAKE_AGY_ERROR_TOOL' },
        rawInput: { CommandLine: 'echo FAKE_AGY_ERROR_TOOL' },
        status: 'in_progress',
        kind: 'execute',
        title: 'echo FAKE_AGY_ERROR_TOOL',
      });
      update({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        name: 'run_command',
        status: 'error',
        kind: 'execute',
        content: [{ type: 'content', content: { type: 'text', text: 'Tool crashed' } }],
      });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ERRORED' } });
      persistedBody = 'ERRORED';
    } else if (/FAKE_AGY_COMPLETE_TOOL/.test(text)) {
      // The normal completion: one result, not an error, and the turn-end sweep
      // must not add a second one.
      const toolCallId = 'call_fake_complete_tool';
      update({
        sessionUpdate: 'tool_call',
        toolCallId,
        name: 'run_command',
        args: { CommandLine: 'echo FAKE_AGY_COMPLETE_TOOL' },
        rawInput: { CommandLine: 'echo FAKE_AGY_COMPLETE_TOOL' },
        status: 'in_progress',
        kind: 'execute',
        title: 'echo FAKE_AGY_COMPLETE_TOOL',
      });
      update({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        name: 'run_command',
        status: 'completed',
        kind: 'execute',
        rawOutput: { output: 'FAKE_AGY_COMPLETE_TOOL\r\n', exit_code: 0 },
        content: [{ type: 'content', content: { type: 'text', text: 'FAKE_AGY_COMPLETE_TOOL\r\n' } }],
      });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'COMPLETED' } });
      persistedBody = 'COMPLETED';
    } else if (/FAKE_AGY_FAILED_TOOL/.test(text)) {
      // `failed` keeps its existing isError reading and must not gain a second
      // result from the sweep.
      const toolCallId = 'call_fake_failed_tool';
      update({
        sessionUpdate: 'tool_call',
        toolCallId,
        name: 'run_command',
        args: { CommandLine: 'echo FAKE_AGY_FAILED_TOOL' },
        rawInput: { CommandLine: 'echo FAKE_AGY_FAILED_TOOL' },
        status: 'in_progress',
        kind: 'execute',
        title: 'echo FAKE_AGY_FAILED_TOOL',
      });
      update({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        name: 'run_command',
        status: 'failed',
        kind: 'execute',
        content: [{ type: 'content', content: { type: 'text', text: 'Command exited with code 1' } }],
      });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FAILED' } });
      persistedBody = 'FAILED';
    } else if (/FAKE_AGY_MODE_SWITCH/.test(text)) {
      // An agent-initiated mode change inside a turn: the measured server emits
      // `current_mode_update` for it too, and the driver must consume it while
      // the turn's writer is live.
      const requested = /FAKE_AGY_MODE_SWITCH:([a-z-]+)/.exec(text)?.[1] ?? 'plan';
      currentModeId = requested;
      update({ sessionUpdate: 'current_mode_update', currentModeId: requested });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `MODE_SWITCHED:${requested}` } });
      persistedBody = `MODE_SWITCHED:${requested}`;
    } else if (/FAKE_AGY_ECHO_PROSE/.test(text)) {
      // The prompt's own tail is the reply, so two consecutive turns of one
      // session can produce DIFFERENT prose and the parity reading is not
      // trivially satisfied by two identical strings.
      const echo = text.replace(/^[\s\S]*?FAKE_AGY_ECHO_PROSE:\s*/, '');
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: echo } });
      persistedBody = echo;
    } else {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FAKE_ACP_OK' } });
    }

    update({ sessionUpdate: 'usage_update', used: 42, size: 1048576 });
    persistTurn({
      sessionId: activeSessionId,
      cwd: sessionCwd,
      prompt: text,
      thinking: persistedThinking,
      secondThought: persistedSecondThought,
      body: persistedBody,
      stepIndex: persistedStepIndex,
      segments: persistedSegments,
    });
    persistedStepIndex += persistedSegments ? 6 : persistedSecondThought ? 4 : 2;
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
      log({ event: 'cancel', sessionId });
      const delayMs = Number(process.env.FAKE_AGY_CANCEL_DELAY_MS ?? 0);
      if (activeSlowPrompt) {
        const held = activeSlowPrompt;
        activeSlowPrompt = null;
        if (Number.isFinite(delayMs) && delayMs > 0) {
          // The unwinding window: prompts arriving before it closes are refused.
          cancellingUntil = Date.now() + delayMs;
          setTimeout(() => {
            cancellingUntil = 0;
            log({ event: 'cancel-complete', sessionId, at: Date.now() });
            held.resolve();
          }, delayMs);
        } else {
          held.resolve();
        }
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
      activeSessionId = sessionId;
      sessionCwd = typeof message.params?.cwd === 'string' ? message.params.cwd : '';
      // Measured order: the commands frame follows the session reply and
      // arrives with no turn in flight. With the coalescing switch on, both
      // lines are one write — the parent's readline then dispatches the frame
      // before `session/new`'s reply continuation can adopt the id.
      if (COALESCE_SESSION_NEW_COMMANDS) {
        writeLines([
          { jsonrpc: '2.0', id: message.id, result: sessionResult(sessionId, currentModels(), currentModeId) },
          {
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: { sessionUpdate: 'available_commands_update', availableCommands: AVAILABLE_COMMANDS },
            },
          },
        ]);
        return;
      }
      respond(message.id, sessionResult(sessionId, currentModels(), currentModeId));
      emitUpdateFor(sessionId, {
        sessionUpdate: 'available_commands_update',
        availableCommands: AVAILABLE_COMMANDS,
      });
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
      const loadedSessionId = message.params?.sessionId || sessionId;
      activeSessionId = loadedSessionId;
      // A conversation's step counter is durable: the measured real CLI
      // continues the transcript's numbering after a fresh process loads it
      // (0–2 → 3–5). Mirroring that is what lets the restart criterion read a
      // live key that names the persisted row of the resumed turn.
      persistedStepIndex = transcriptStepCount(loadedSessionId);
      respond(message.id, sessionResult(loadedSessionId, currentModels(), currentModeId));
      emitUpdateFor(loadedSessionId, {
        sessionUpdate: 'available_commands_update',
        availableCommands: AVAILABLE_COMMANDS,
      });
      return;
    }

    if (message.method === 'session/prompt') {
      const text = promptText(message.params);
      if (cancellingUntil > Date.now()) {
        // The measured real refusal, verbatim: the prompt is NOT accepted, so a
        // caller may re-send it once the cancellation finishes.
        log({ event: 'prompt-rejected-cancelling', sessionId });
        respondError(
          message.id,
          -32602,
          `Can't add this prompt to session ${sessionId}: the running prompt is being cancelled; wait for it to finish, then send this prompt again`,
        );
        return;
      }
      if (/FAKE_AGY_CANCEL_REJECT_ONCE/.test(text) && !rejectedWhileCancelling) {
        // A deterministic arm for the bounded retry: refuse the first attempt
        // without any real cancellation behind it.
        rejectedWhileCancelling = true;
        log({ event: 'prompt-rejected-cancelling', sessionId, once: true });
        respondError(
          message.id,
          -32602,
          `Can't add this prompt to session ${sessionId}: the running prompt is being cancelled; wait for it to finish, then send this prompt again`,
        );
        return;
      }
      log({ event: 'request', method: 'session/prompt', at: Date.now() });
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
      const modeId = String(message.params?.modeId ?? '');
      log({ event: 'request', method: 'session/set_mode', modeId });
      if (!MODES.availableModes.some((mode) => mode.id === modeId)) {
        respondError(message.id, -32602, `Unknown mode ID: ${modeId}`);
        return;
      }
      currentModeId = modeId;
      respond(message.id, {});
      // The measured order (probe2.mjs): the empty result, then the frame that
      // carries the mode the session is now in.
      update({ sessionUpdate: 'current_mode_update', currentModeId: modeId });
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
