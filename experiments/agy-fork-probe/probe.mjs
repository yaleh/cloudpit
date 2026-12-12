#!/usr/bin/env node
/**
 * agy 1.5.30 session/fork edit contract — re-measurement probe.
 *
 * WHY THIS EXISTS.
 * `docs/proposals/agy-provider-integration.md` §10 (2026-12-12) measured agy
 * **1.5.29**: `session/fork` is a turn-boundary branch that only consumes the
 * nested `_meta.jetbrains.air.fork.messageId` shape, and the forked
 * `transcript_full.jsonl` starts at the step index right AFTER the retained
 * prefix (the retained prefix lives only in the per-conversation SQLite `.db`).
 * That reading is the basis for the edit-and-resend chain, but it is pinned to
 * 1.5.29 and four readings were never nailed down. This probe re-measures the
 * contract on the real **agy 1.5.30** at the configured gateway profile and
 * records:
 *
 *   1. the app anchor mapping `agy-user-<stepIndex>` -> provider `step-N`
 *      (user turn k = step `2*(k-1)`, assistant = `2*(k-1)+1`) and the
 *      truncation difference between forking at the PREVIOUS turn's user step
 *      (keeps through the previous turn, drops the edited turn) and at the
 *      EDITED turn's user step (keeps the edited turn — positive control);
 *   2. editing the FIRST message: `session/new` yields an empty conversation
 *      (0 steps) while `fork step-0` keeps turn 1 (2 steps), so the first
 *      message must take the empty-binding path, not fork;
 *   3. the forked transcript's first `step_index`, whether step numbering is
 *      globally monotonic across the fork, and the exact missing-prefix shape
 *      (retained steps present in the child `.db` but absent from the child
 *      `transcript_full.jsonl`);
 *   4. under the gateway profile, the model / effort / service-profile
 *      inheritance of `session/new` and `session/fork`, plus the parameter
 *      shape each verb accepts.
 *
 * WHAT THIS IS NOT. This is a measurement probe: it changes no product code.
 * The receipt is the contract T2/T3 consume; it does not implement the
 * rewind itself.
 *
 * ISOLATION. The child always runs with `HOME` pointed at a throwaway
 * directory (or the one passed with `--home`), so agy reads and writes
 * `$HOME/.gemini/antigravity-cli` under the throwaway tree, never the user's
 * real data root. The real data root's `conversations/` and `brain/` counts are
 * compared before/after and recorded. The gateway key is read from a file and
 * only ever placed in the child environment; it is never printed and never
 * included in the receipt (a defensive sanitizer redacts it anyway).
 *
 * USAGE
 *   node experiments/agy-fork-probe/probe.mjs --help
 *   node experiments/agy-fork-probe/probe.mjs \
 *     --expect-version 1.5.30 --json /tmp/agy-fork-contract.json
 *
 * Exit code 0 only when every assertion holds. A failing receipt is printed to
 * stderr and the process exits non-zero.
 *
 * Measured against agy 1.5.30 on 2026-12-13 (gateway profile
 * `http://127.0.0.1:26510`, model `v4.1flash`).
 */
import { spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export const PROBE_SCHEMA = 'agy-fork-probe/1';
export const DEFAULT_EXPECTED_VERSION = '1.5.30';

/** The gateway model the app's catalog discovery selects (`/v1/models` row). */
export const GATEWAY_MODEL = 'v4.1flash';

/** Fixed 4-digit-free markers so a later run can be compared line by line. */
export const MARKERS = {
  first: 'ALPHAONE',
  second: 'BETATWO',
  third: 'GAMMATHREE',
  afterFork: 'DELTAFOUR',
};

/** JSON-RPC codes measured on agy 1.5.30. */
export const MEASURED_CODES = {
  invalidParams: -32602,
};

/**
 * SQLite `step_type` -> agy transcript row `type`.
 *
 * The per-conversation `.db` stores an integer enum; `transcript_full.jsonl`
 * stores the string. The probe reads both so the retained-prefix reading can be
 * compared with the transcript's missing-prefix reading.
 */
export const STEP_TYPE_NAMES = {
  14: 'USER_INPUT',
  15: 'PLANNER_RESPONSE',
  17: 'ERROR_MESSAGE',
};

/** The known local gateway profile document the shipping app reads. */
const DEFAULT_PROFILES_FILE = path.join(
  os.homedir(),
  '.config',
  'cloudpit',
  'agy.settings.json',
);

/** Where the app keeps a profile's secret when the document leaves it empty. */
function defaultSecretFileFor(profileId) {
  return path.join(os.homedir(), '.config', 'cloudpit', 'agy.secrets', `${profileId}.key`);
}

/* ------------------------------------------------------------------------- *
 * Argument parsing and usage
 * ------------------------------------------------------------------------- */

export function parseArgs(argv) {
  const args = {
    help: false,
    json: null,
    expectVersion: DEFAULT_EXPECTED_VERSION,
    agy: 'agy',
    home: null,
    dataDir: null,
    gatewayUrl: null,
    gatewayKeyFile: null,
    profilesFile: DEFAULT_PROFILES_FILE,
    serviceProfileId: null,
    timeoutMs: 180_000,
  };
  const takesValue = new Map([
    ['--expect-version', 'expectVersion'],
    ['--json', 'json'],
    ['--agy', 'agy'],
    ['--home', 'home'],
    ['--data-dir', 'dataDir'],
    ['--gateway-url', 'gatewayUrl'],
    ['--gateway-key-file', 'gatewayKeyFile'],
    ['--profiles-file', 'profilesFile'],
    ['--service-profile-id', 'serviceProfileId'],
    ['--timeout-ms', 'timeoutMs'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--help' || token === '-h') {
      args.help = true;
      continue;
    }
    const key = takesValue.get(token);
    if (key) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`option ${token} needs a value`);
      }
      args[key] = value;
      index += 1;
      continue;
    }
    throw new Error(`unknown option: ${token}`);
  }
  const timeoutMs = Number(args.timeoutMs);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('--timeout-ms must be a positive number');
  }
  args.timeoutMs = timeoutMs;
  return args;
}

export function usage() {
  return [
    'agy 1.5.30 session/fork edit contract probe',
    '',
    'Usage: node experiments/agy-fork-probe/probe.mjs [options]',
    '',
    'Options:',
    '  --help                     print this usage and exit 0',
    `  --expect-version <ver>     expected agy version (default: ${DEFAULT_EXPECTED_VERSION})`,
    '  --json <path>              write the sanitized JSON receipt to this path',
    '  --agy <path>               agy executable (default: agy)',
    '  --home <dir>               isolated HOME (default: a new mkdtemp directory)',
    '  --data-dir <dir>           isolated agy data root',
    "                             (default: <home>/.gemini/antigravity-cli)",
    '  --profiles-file <path>     gateway profile document the app reads',
    `                             (default: ${DEFAULT_PROFILES_FILE})`,
    '  --service-profile-id <id>  gateway profile id to launch under',
    '                             (default: the first enabled gateway profile)',
    '  --gateway-url <url>        local OpenAI-compatible gateway base URL',
    '                             (fallback: profile baseUrl, AGY_LLM_GATEWAY_URL)',
    '  --gateway-key-file <path>  SECRET INPUT: read the gateway API key from this',
    '                             file; it only enters the child environment',
    '                             (fallback: profile secretFile, AGY_LLM_GATEWAY_API_KEY)',
    '  --timeout-ms <n>           per-request ceiling (default: 180000)',
    '',
    'Isolation: the child HOME is always the isolated directory; the real agy',
    'data root is counted before and after and never written.',
  ].join('\n');
}

/* ------------------------------------------------------------------------- *
 * Secrets and sanitization
 * ------------------------------------------------------------------------- */

/** Reads a secret from a file (trimmed) or an environment fallback. */
export async function readSecret({ filePath, envName, env }) {
  if (filePath) {
    const value = (await readFile(filePath, 'utf8')).trim();
    if (value === '') throw new Error(`secret file is empty: ${filePath}`);
    return value;
  }
  const fromEnv = envName ? (env?.[envName] ?? '') : '';
  return fromEnv.trim() === '' ? null : fromEnv.trim();
}

/** Redacts a known secret value and key-shaped tokens from one string. */
export function sanitizeText(value, secrets = []) {
  let text = String(value);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      text = text.split(secret).join('[redacted]');
    }
  }
  return text.replace(/\bsk-[A-Za-z0-9_-]{6,}\b/g, 'sk-[redacted]');
}

/** Deep-copies a receipt while redacting every string. Defense in depth. */
export function sanitizeReport(value, secrets = []) {
  if (typeof value === 'string') return sanitizeText(value, secrets);
  if (Array.isArray(value)) return value.map((entry) => sanitizeReport(entry, secrets));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = sanitizeReport(entry, secrets);
    }
    return out;
  }
  return value;
}

/* ------------------------------------------------------------------------- *
 * Gateway profile resolution (the app's persisted launch seam)
 * ------------------------------------------------------------------------- */

/**
 * Resolves the gateway profile the child is launched under.
 *
 * The explicit `--gateway-url` / `--gateway-key-file` win; otherwise the
 * shipping app's profile document decides (first enabled gateway profile), and
 * a profile whose `secretFile` is empty falls back to the app's conventional
 * `agy.secrets/<id>.key`.
 */
export async function resolveGatewayProfile(args, { env = process.env } = {}) {
  let document = null;
  try {
    document = JSON.parse(await readFile(args.profilesFile, 'utf8'));
  } catch {
    document = null;
  }
  const profiles = Array.isArray(document?.serviceProfiles) ? document.serviceProfiles : [];
  const enabled = profiles.filter((profile) => (
    profile && profile.kind === 'gateway' && profile.enabled !== false && profile.id
  ));
  const chosen = args.serviceProfileId
    ? enabled.find((profile) => profile.id === args.serviceProfileId)
    : enabled[0];
  if (args.serviceProfileId && !chosen) {
    throw new Error(`service profile "${args.serviceProfileId}" is not an enabled gateway profile`);
  }
  const profileId = chosen?.id ?? args.serviceProfileId ?? 'gateway-local';
  const baseUrl = (args.gatewayUrl
    ?? chosen?.baseUrl
    ?? env.AGY_LLM_GATEWAY_URL
    ?? '').trim();
  if (baseUrl === '') {
    throw new Error('a gateway URL is required (--gateway-url, the profile document, or AGY_LLM_GATEWAY_URL)');
  }
  const secretFile = args.gatewayKeyFile
    ?? (chosen?.secretFile && String(chosen.secretFile).trim() !== ''
      ? chosen.secretFile
      : defaultSecretFileFor(profileId));
  const secret = await readSecret({
    filePath: secretFile,
    envName: 'AGY_LLM_GATEWAY_API_KEY',
    env,
  });
  if (!secret) {
    throw new Error('a gateway key is required (--gateway-key-file, the profile secretFile, or AGY_LLM_GATEWAY_API_KEY)');
  }
  return {
    id: profileId,
    label: chosen?.label ?? profileId,
    baseUrl,
    wireProtocol: chosen?.wireProtocol ?? 'openai',
    secret,
  };
}

/** Scrubs every agy route variable from the parent environment. */
export function scrubbedBaseEnvironment(source = process.env) {
  const env = { ...source };
  for (const key of Object.keys(env)) {
    if (key.startsWith('AGY_LLM_GATEWAY_') || key === 'AGY_ACP_ENABLE_GATEWAY_AUTH') {
      delete env[key];
    }
    if (key === 'GEMINI_API_KEY' || key === 'GOOGLE_GEMINI_BASE_URL' || key === 'GOOGLE_API_KEY') {
      delete env[key];
    }
    if (key === 'XDG_CONFIG_HOME' || key === 'XDG_DATA_HOME' || key === 'XDG_CACHE_HOME') {
      delete env[key];
    }
  }
  return env;
}

/* ------------------------------------------------------------------------- *
 * ACP client over `agy acp`
 * ------------------------------------------------------------------------- */

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Signal-0 probe for one process group (mirrors `agy-acp-process.ts`). */
export function groupAlive(pid) {
  if (typeof pid !== 'number') return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

/**
 * One newline-delimited JSON-RPC connection to a real `agy acp` child.
 *
 * The child is its own process group leader (`detached: true`) so `close()`
 * reaches descendants. Every request method is recorded (params carry session
 * ids and marker prompts — never the gateway key).
 */
export class AcpClient {
  constructor({ command, cwd, env, timeoutMs, label }) {
    this.label = label;
    this.timeoutMs = timeoutMs;
    this.pending = new Map();
    this.nextId = 0;
    this.updates = [];
    this.frames = [];
    this.stderr = [];
    this.exited = false;
    this.child = spawn(command, ['acp'], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    this.pid = this.child.pid ?? null;
    this.child.stderr.on('data', (chunk) => {
      this.stderr.push(String(chunk));
      if (this.stderr.length > 200) this.stderr.shift();
    });
    this.reader = readline.createInterface({ input: this.child.stdout });
    this.reader.on('line', (line) => this.handleLine(line));
    this.child.on('error', (error) => this.failAll(error));
    this.child.on('exit', () => {
      this.exited = true;
      this.failAll(new Error(`agy acp exited (${this.label})`));
    });
    this.child.stdin.on('error', () => {});
  }

  handleLine(line) {
    const trimmed = line.trim();
    if (trimmed === '') return;
    let frame;
    try {
      frame = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (frame.id !== undefined && frame.id !== null && this.pending.has(frame.id)) {
      const pending = this.pending.get(frame.id);
      this.pending.delete(frame.id);
      clearTimeout(pending.timer);
      if (frame.error) {
        pending.reject(Object.assign(
          new Error(`${pending.method} failed: ${frame.error.message ?? 'unknown error'}`),
          { code: frame.error.code, method: pending.method },
        ));
      } else {
        pending.resolve(frame.result);
      }
      return;
    }
    if (frame.method === 'session/update') {
      this.updates.push(frame.params?.update ?? {});
      return;
    }
    if (frame.method === 'session/request_permission') {
      // The probe never performs a tool round-trip, but a stray permission
      // request must still be answered so the agent is never parked.
      const options = Array.isArray(frame.params?.options) ? frame.params.options : [];
      const allow = options.find((option) => option?.optionId === 'allow')
        ?? options.find((option) => option?.kind === 'allow_once')
        ?? options[0];
      const optionId = allow?.optionId ?? 'allow';
      this.write({ jsonrpc: '2.0', id: frame.id, result: { outcome: { outcome: 'selected', optionId } } });
      return;
    }
    if (frame.method && frame.id !== undefined && frame.id !== null) {
      this.write({
        jsonrpc: '2.0',
        id: frame.id,
        error: { code: -32601, message: `Method not found: ${frame.method}` },
      });
    }
  }

  write(frame) {
    try {
      this.child.stdin.write(`${JSON.stringify(frame)}\n`);
    } catch {
      // A write after the process died is reported by the exit path.
    }
  }

  request(method, params) {
    const id = (this.nextId += 1);
    this.frames.push({ method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error(`${method} timed out after ${this.timeoutMs}ms`), {
          code: 'TIMEOUT',
          method,
        }));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  initialize() {
    return this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
    });
  }

  takeUpdates() {
    const taken = this.updates.slice();
    this.updates.length = 0;
    return taken;
  }

  methods() {
    return this.frames.map((frame) => frame.method);
  }

  failAll(error) {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  alive() {
    return !this.exited && groupAlive(this.pid);
  }

  /** `session/close` (best effort), then SIGTERM/SIGKILL the whole group. */
  async close({ sessionId } = {}) {
    if (sessionId) {
      try {
        await this.request('session/close', { sessionId });
      } catch {
        // Best effort: the process is about to end anyway.
      }
    }
    try {
      this.child.stdin.end();
    } catch {
      // Already closed.
    }
    this.reader.close();
    const signal = (name) => {
      if (typeof this.pid !== 'number') return;
      try {
        process.kill(-this.pid, name);
      } catch {
        try {
          this.child.kill(name);
        } catch {
          // Already gone.
        }
      }
    };
    if (!groupAlive(this.pid)) return { groupEmpty: true, escalated: false };
    signal('SIGTERM');
    for (let waited = 0; waited < 1500; waited += 25) {
      if (!groupAlive(this.pid)) return { groupEmpty: true, escalated: false };
      await wait(25);
    }
    signal('SIGKILL');
    for (let waited = 0; waited < 1500; waited += 25) {
      if (!groupAlive(this.pid)) return { groupEmpty: true, escalated: true };
      await wait(25);
    }
    return { groupEmpty: !groupAlive(this.pid), escalated: true };
  }
}

/* ------------------------------------------------------------------------- *
 * ACP update summarization
 * ------------------------------------------------------------------------- */

/** Collapses one turn's live updates into the fields the probe asserts on. */
export function summarizeUpdates(updates) {
  const assistantChunks = [];
  const assistantMessageIds = [];
  for (const update of updates) {
    if (update?.sessionUpdate === 'agent_message_chunk') {
      const text = update?.content?.text;
      if (typeof text === 'string') assistantChunks.push(text);
      const messageId = typeof update?.messageId === 'string' ? update.messageId : null;
      if (messageId) assistantMessageIds.push(messageId);
    }
  }
  return {
    assistant: assistantChunks.join(''),
    assistantMessageIds,
  };
}

/* ------------------------------------------------------------------------- *
 * Disk readers (SQLite steps + transcript_full.jsonl)
 * ------------------------------------------------------------------------- */

/** Maps the integer `step_type` enum to agy's transcript row type name. */
export function stepTypeName(stepType) {
  return STEP_TYPE_NAMES[stepType] ?? `UNKNOWN_${stepType}`;
}

/** Reads a per-conversation `.db`'s `steps` table in `idx` order. */
export async function readConversationSteps(dbPath) {
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare('select idx, step_type, status from steps order by idx').all();
    return {
      present: true,
      count: rows.length,
      indices: rows.map((row) => row.idx),
      types: rows.map((row) => stepTypeName(row.step_type)),
      rows: rows.map((row) => ({ idx: row.idx, type: stepTypeName(row.step_type), status: row.status })),
    };
  } catch (error) {
    return { present: false, error: error?.message ?? String(error), count: 0, indices: [], types: [], rows: [] };
  } finally {
    try {
      db?.close();
    } catch {
      // Already closed.
    }
  }
}

/** Reads a `transcript_full.jsonl` and returns its `step_index`/`type` rows. */
export async function readTranscriptRows(transcriptPath) {
  let text;
  try {
    text = await readFile(transcriptPath, 'utf8');
  } catch (error) {
    return { present: false, error: error?.code ?? String(error), count: 0, indices: [], rows: [] };
  }
  const rows = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const row = JSON.parse(line);
      rows.push({
        stepIndex: typeof row.step_index === 'number' ? row.step_index : null,
        type: String(row.type ?? ''),
      });
    } catch {
      rows.push({ stepIndex: null, type: 'INVALID_JSON' });
    }
  }
  return {
    present: true,
    count: rows.length,
    indices: rows.map((row) => row.stepIndex),
    rows,
  };
}

/* ------------------------------------------------------------------------- *
 * Paths inside one isolated data root
 * ------------------------------------------------------------------------- */

export function agyDataRoot(home) {
  return path.join(home, '.gemini', 'antigravity-cli');
}

export function conversationDbPath(dataRoot, sessionId) {
  return path.join(dataRoot, 'conversations', `${sessionId}.db`);
}

export function transcriptFullPath(dataRoot, sessionId) {
  return path.join(
    dataRoot,
    'brain',
    sessionId,
    '.system_generated',
    'logs',
    'transcript_full.jsonl',
  );
}

async function countEntries(directory) {
  try {
    return (await readdir(directory)).length;
  } catch {
    return 0;
  }
}

/* ------------------------------------------------------------------------- *
 * Isolation
 * ------------------------------------------------------------------------- */

/**
 * Creates the isolated HOME/data root.
 *
 * `--data-dir` other than the default is linked at the path agy actually reads
 * (`$HOME/.gemini/antigravity-cli`), so no agy-specific env var is invented.
 * The real data root is counted before/after and never written.
 */
export async function createIsolation({ realHome, homeOption, dataDirOption }) {
  const home = homeOption
    ? path.resolve(homeOption)
    : await mkdtemp(path.join(os.tmpdir(), 'agy-fork-probe-'));
  await mkdir(home, { recursive: true });
  const defaultDataRoot = agyDataRoot(home);
  await mkdir(path.dirname(defaultDataRoot), { recursive: true });
  const dataRoot = dataDirOption ? path.resolve(dataDirOption) : defaultDataRoot;
  if (dataRoot !== defaultDataRoot) {
    await mkdir(dataRoot, { recursive: true });
    try {
      await lstat(defaultDataRoot);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      await symlink(dataRoot, defaultDataRoot, 'dir');
    }
  } else {
    await mkdir(dataRoot, { recursive: true });
  }

  const realDataRoot = agyDataRoot(realHome);
  if (path.resolve(dataRoot) === path.resolve(realDataRoot)) {
    throw new Error('refusing to run: the isolated data root equals the real agy data root');
  }
  const realConversationsBefore = await countEntries(path.join(realDataRoot, 'conversations'));
  const realBrainBefore = await countEntries(path.join(realDataRoot, 'brain'));

  return {
    home,
    dataRoot,
    realDataRoot,
    realConversationsBefore,
    realBrainBefore,
  };
}

/* ------------------------------------------------------------------------- *
 * One ACP session against the real agy
 * ------------------------------------------------------------------------- */

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** Nested `_meta` fork shape (the only one agy consumes). */
export function nestedForkMeta(messageId) {
  return { _meta: { jetbrains: { air: { fork: { messageId } } } } };
}

/** Flat `_meta` fork shape (ignored by agy — negative control). */
export function flatForkMeta(messageId) {
  return { _meta: { 'jetbrains.air.fork': { messageId } } };
}

/** The child environment for the resolved gateway profile; the secret lives here only. */
export function profileChildEnvironment(profile, { home, baseEnv }) {
  return {
    ...baseEnv,
    HOME: home,
    AGY_ACP_ENABLE_GATEWAY_AUTH: '1',
    AGY_LLM_GATEWAY_URL: profile.baseUrl,
    AGY_LLM_GATEWAY_API_KEY: profile.secret,
    AGY_LLM_GATEWAY_WIRE_PROTOCOL: profile.wireProtocol || 'openai',
  };
}

/** Records the parameter shape a verb accepted so T2/T3 can copy it verbatim. */
function parameterShape(params) {
  return {
    topLevelKeys: Object.keys(params).sort(),
    metaKind: params?._meta === undefined
      ? 'absent'
      : (params._meta?.['jetbrains.air.fork'] !== undefined ? 'flat' : 'nested'),
  };
}

/**
 * Runs one prompt and waits for its `session/prompt` reply.
 *
 * The reply is the turn's terminal signal (updates stop arriving before the
 * turn is done). The probe never performs a tool round-trip; a marker-only
 * prompt keeps the turn a single assistant step.
 */
async function runPrompt(client, sessionId, text) {
  const result = await client.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text }],
  });
  // Give the transcript flush a beat before the disk is read.
  await wait(250);
  return result;
}

/* ------------------------------------------------------------------------- *
 * The fork contract measurement
 * ------------------------------------------------------------------------- */

/**
 * The fork arms, in measurement order.
 *
 * `messageId` is a provider step id (`step-N`). `forkStep` = N. The retained
 * step set is every step the child `.db` keeps; the missing-prefix set is the
 * retained steps absent from the child `transcript_full.jsonl`.
 */
export const FORK_ARMS = [
  // Editing turn 3 means forking at turn 2's user step (step-2): keep turns 1-2.
  { key: 'previousTurnUserStep', label: 'nested previous-turn user step (edit turn 3 -> step-2)', meta: () => nestedForkMeta('step-2'), forkStep: 2, expect: 'truncated', expectedRetainedCount: 4 },
  // Positive control: forking at the edited turn's user step (step-4) keeps it.
  { key: 'editedTurnUserStep', label: 'nested edited-turn user step (positive control -> step-4)', meta: () => nestedForkMeta('step-4'), forkStep: 4, expect: 'truncated', expectedRetainedCount: 6 },
  // The 1.5.29 reading: forking at turn 1's assistant step keeps turn 1.
  { key: 'assistantStep', label: 'nested assistant step (step-1, the 1.5.29 reading)', meta: () => nestedForkMeta('step-1'), forkStep: 1, expect: 'truncated', expectedRetainedCount: 2 },
  // Negative control: flat `_meta` is ignored -> full copy, no truncation.
  { key: 'flatMeta', label: 'flat _meta step-1 (negative control)', meta: () => flatForkMeta('step-1'), forkStep: null, expect: 'full', expectedRetainedCount: 6 },
  // Negative control: missing `_meta` -> full copy, no truncation.
  { key: 'noMeta', label: 'no _meta (negative control)', meta: () => ({}), forkStep: null, expect: 'full', expectedRetainedCount: 6 },
  // First user step: fork keeps turn 1 (so it cannot be the first-message path).
  { key: 'firstUserStepZero', label: 'nested step-0 (first user step)', meta: () => nestedForkMeta('step-0'), forkStep: 0, expect: 'truncated', expectedRetainedCount: 2 },
  // Error arms: unknown and malformed step ids are -32602.
  { key: 'unknownStep', label: 'nested step-999 (unknown)', meta: () => nestedForkMeta('step-999'), forkStep: 999, expect: 'error', expectedRetainedCount: null },
  { key: 'malformedStep', label: 'nested "abc" (not a step id)', meta: () => nestedForkMeta('abc'), forkStep: null, expect: 'error', expectedRetainedCount: null },
];

/**
 * Runs the whole measurement and returns the receipt body.
 *
 * Every spawned session is `session/close`d; the caller asserts the process
 * group ended. Sessions never touch the real data root (the child HOME is the
 * isolated tree).
 */
export async function runMeasure(context) {
  const {
    isolation, profile, cwd, baseEnv, timeoutMs, agyCommand, agyVersion,
  } = context;
  const dataRoot = isolation.dataRoot;
  const client = new AcpClient({
    command: agyCommand,
    cwd,
    env: profileChildEnvironment(profile, { home: isolation.home, baseEnv }),
    timeoutMs,
    label: 'fork-probe',
  });
  const closedSessions = [];
  const closeSession = async (sessionId) => {
    if (!sessionId) return;
    try {
      await client.request('session/close', { sessionId });
      closedSessions.push({ sessionId, closed: true });
    } catch (error) {
      closedSessions.push({ sessionId, closed: false, error: String(error?.message ?? error) });
    }
  };

  // Hoisted so the assertion pass (after the process group is closed) can read
  // every reading the try block collected.
  let sessionCapabilities = null;
  let forkCapability = false;
  let sessionId = null;
  let configOptionIds = [];
  let anchorMapping = [];
  let parentSteps = null;
  let parentTranscript = null;
  const turns = [];
  const arms = [];
  let emptySessionId = null;
  let emptySteps = null;
  let closed = null;

  try {
    /* ---- 1. initialize: the fork capability gate ---- */
    const init = await client.initialize();
    sessionCapabilities = init?.agentCapabilities?.sessionCapabilities ?? null;
    forkCapability = sessionCapabilities !== null
      && typeof sessionCapabilities === 'object'
      && Object.prototype.hasOwnProperty.call(sessionCapabilities, 'fork');

    /* ---- 2. gateway auth + a 3-turn baseline ---- */
    await client.request('authenticate', { methodId: 'gateway' });
    const created = await client.request('session/new', { cwd, mcpServers: [] });
    sessionId = created?.sessionId;
    assert(typeof sessionId === 'string' && sessionId !== '', 'session/new did not return a sessionId');
    configOptionIds = (created?.configOptions ?? []).map((option) => option?.id).filter(Boolean);
    await client.request('session/set_model', { sessionId, modelId: GATEWAY_MODEL });
    client.takeUpdates();

    for (const [index, marker] of [MARKERS.first, MARKERS.second, MARKERS.third].entries()) {
      const result = await runPrompt(
        client,
        sessionId,
        `Reply with exactly ${marker}. Do not use tools.`,
      );
      const summary = summarizeUpdates(client.takeUpdates());
      turns.push({
        turn: index + 1,
        marker,
        stopReason: result?.stopReason ?? null,
        assistant: summary.assistant.trim(),
        assistantMessageIds: summary.assistantMessageIds,
      });
      assert(result?.stopReason === 'end_turn', `baseline turn ${index + 1} did not end (${result?.stopReason})`);
      assert(
        summary.assistantMessageIds.length > 0,
        `baseline turn ${index + 1} did not carry a messageId`,
      );
    }

    // The app anchor mapping: user turn k = step 2*(k-1); assistant = 2*(k-1)+1.
    anchorMapping = turns.map((turn) => {
      const assistantStep = turn.assistantMessageIds[0];
      const assistantIndex = Number(String(assistantStep).replace(/^step-/, ''));
      return {
        userTurn: turn.turn,
        marker: turn.marker,
        appUserAnchor: `agy-user-${assistantIndex - 1}`,
        providerAssistantStep: assistantStep,
        providerUserStep: `step-${assistantIndex - 1}`,
        stepIndex: assistantIndex - 1,
      };
    });

    parentSteps = await readConversationSteps(conversationDbPath(dataRoot, sessionId));
    parentTranscript = await readTranscriptRows(transcriptFullPath(dataRoot, sessionId));
    assert(parentSteps.count === 6, `baseline .db should have 6 steps, got ${parentSteps.count}`);

    /* ---- 3. fork arms ---- */
    for (const arm of FORK_ARMS) {
      const params = { sessionId, cwd, ...arm.meta() };
      const record = {
        key: arm.key,
        label: arm.label,
        expected: arm.expect,
        request: parameterShape(params),
        messageId: params?._meta?.jetbrains?.air?.fork?.messageId
          ?? params?._meta?.['jetbrains.air.fork']?.messageId
          ?? null,
      };
      let forkResult = null;
      let forkError = null;
      try {
        forkResult = await client.request('session/fork', params);
        await wait(250);
      } catch (error) {
        forkError = { code: error?.code ?? null, message: String(error?.message ?? error) };
      }

      if (forkError) {
        record.outcome = 'error';
        record.error = forkError;
        record.ok = forkError.code === MEASURED_CODES.invalidParams;
        arms.push(record);
        continue;
      }

      const forkSessionId = forkResult?.sessionId;
      record.outcome = 'forked';
      record.newSessionId = forkSessionId ?? null;
      record.models = {
        currentModelId: forkResult?.models?.currentModelId ?? null,
        catalogCount: Array.isArray(forkResult?.models?.availableModels)
          ? forkResult.models.availableModels.length
          : 0,
      };
      record.configOptionIds = (forkResult?.configOptions ?? []).map((option) => option?.id).filter(Boolean);
      record.currentModeId = forkResult?.modes?.currentModeId ?? null;

      // The pure truncation reading: the child `.db` right after the fork.
      const forkedSteps = await readConversationSteps(conversationDbPath(dataRoot, forkSessionId));
      record.stepCountAfterFork = forkedSteps.count;
      record.retainedIndices = forkedSteps.indices;
      record.retainedTypes = forkedSteps.types;
      const retainedCount = forkedSteps.count;
      const firstNewStep = retainedCount; // globally monotonic: continues after the retained prefix

      // Append one turn on the fork so a transcript exists to read.
      let promptStopReason = null;
      try {
        const promptResult = await runPrompt(
          client,
          forkSessionId,
          `Reply with exactly ${MARKERS.afterFork}. Do not use tools.`,
        );
        promptStopReason = promptResult?.stopReason ?? null;
      } catch (error) {
        record.promptError = String(error?.message ?? error);
      }
      client.takeUpdates();
      await wait(250);

      const childSteps = await readConversationSteps(conversationDbPath(dataRoot, forkSessionId));
      const childTranscript = await readTranscriptRows(transcriptFullPath(dataRoot, forkSessionId));
      record.promptStopReason = promptStopReason;
      record.stepCountAfterTurn = childSteps.count;
      record.stepTypesAfterTurn = childSteps.types;
      record.transcript = {
        present: childTranscript.present,
        count: childTranscript.count,
        indices: childTranscript.indices,
        types: childTranscript.rows.map((row) => row.type),
      };
      record.transcriptFirstStepIndex = childTranscript.indices[0] ?? null;
      // Missing-prefix shape: retained steps absent from the child transcript.
      record.missingPrefixInTranscript = childTranscript.present
        ? childSteps.indices.filter((index) => !childTranscript.indices.includes(index))
        : [];
      // Global monotonicity: the post-fork turn's step indices continue at the
      // retained count and are contiguous/unique.
      const postForkIndices = childTranscript.present
        ? childTranscript.indices.filter((index) => typeof index === 'number' && index >= firstNewStep)
        : [];
      const contiguous = postForkIndices.every((index, position) => index === firstNewStep + position);
      record.stepNumbering = {
        retainedCount,
        firstNewStep,
        postForkIndices,
        globallyMonotonic: contiguous && new Set(postForkIndices).size === postForkIndices.length,
      };

      // Assertions per arm: the retained step count is pinned per arm, and the
      // model must have been inherited from the parent's `set_model`.
      const retainedOk = arm.expectedRetainedCount === null
        || retainedCount === arm.expectedRetainedCount;
      record.modelInherited = record.models.currentModelId === GATEWAY_MODEL;
      record.ok = retainedOk && record.modelInherited;
      arms.push(record);

      await closeSession(forkSessionId);
    }

    /* ---- 4. first-message path: session/new is the only empty conversation ---- */
    const emptySession = await client.request('session/new', { cwd, mcpServers: [] });
    emptySessionId = emptySession?.sessionId;
    emptySteps = await readConversationSteps(conversationDbPath(dataRoot, emptySessionId));
    await closeSession(emptySessionId);

    /* ---- 5. cleanup + real-data-root proof ---- */
    await closeSession(sessionId);
  } finally {
    if (client.alive()) await client.close();
  }

  closed = await client.close();
  const realConversationsAfter = await countEntries(path.join(isolation.realDataRoot, 'conversations'));
  const realBrainAfter = await countEntries(path.join(isolation.realDataRoot, 'brain'));

  const byKey = Object.fromEntries(arms.map((arm) => [arm.key, arm]));

  /* ---- 6. pinned assertions ---- */
  // Capability gate.
  assert(forkCapability, 'initialize did not advertise sessionCapabilities.fork');
  // The 1.5.29-equivalent baseline is 3 turns = 6 steps.
  assert(parentSteps.count === 6, `baseline .db should have 6 steps, got ${parentSteps.count}`);
  // Turn-boundary truncation: every nested arm keeps the turn containing the
  // fork point (and only the steps up to it).
  assert(byKey.assistantStep.stepCountAfterFork === 2, 'nested step-1 must retain turn 1 (2 steps)');
  assert(
    byKey.previousTurnUserStep.stepCountAfterFork === 4,
    'nested step-2 (previous-turn user step) must retain turns 1-2 (4 steps)',
  );
  assert(
    byKey.editedTurnUserStep.stepCountAfterFork === 6,
    'nested step-4 (edited-turn user step) must retain the edited turn (6 steps)',
  );
  assert(
    byKey.firstUserStepZero.stepCountAfterFork === 2,
    'nested step-0 must retain turn 1 (2 steps) — fork cannot produce an empty conversation',
  );
  // Negative controls: flat and missing _meta are full copies (no truncation).
  assert(byKey.flatMeta.stepCountAfterFork === 6, 'flat _meta must not truncate (full 6-step copy)');
  assert(byKey.noMeta.stepCountAfterFork === 6, 'missing _meta must not truncate (full 6-step copy)');
  // Unknown / malformed step ids are -32602 with the full text.
  assert(byKey.unknownStep.outcome === 'error', 'unknown step must fail');
  assert(byKey.unknownStep.error?.code === MEASURED_CODES.invalidParams, 'unknown step must be -32602');
  assert(
    String(byKey.unknownStep.error?.message ?? '').includes('has no step 999 to fork at'),
    'unknown step error must name the missing step',
  );
  assert(byKey.malformedStep.outcome === 'error', 'malformed id must fail');
  assert(byKey.malformedStep.error?.code === MEASURED_CODES.invalidParams, 'malformed id must be -32602');
  assert(
    String(byKey.malformedStep.error?.message ?? '').includes('is not a message of this agent'),
    'malformed id error must say it is not a message',
  );
  // Fork/new inheritance: model carried over, no effort option advertised.
  for (const arm of arms.filter((entry) => entry.outcome === 'forked')) {
    assert(arm.modelInherited, `fork arm ${arm.key} did not inherit the model ${GATEWAY_MODEL}`);
  }
  assert(!configOptionIds.includes('effort'), 'agy advertised an effort config option; update the contract');
  // Global monotonic numbering: every forked transcript continues after the
  // retained prefix.
  for (const arm of arms.filter((entry) => entry.outcome === 'forked')) {
    assert(
      arm.stepNumbering.globallyMonotonic,
      `fork arm ${arm.key} did not continue step numbering monotonically (${JSON.stringify(arm.stepNumbering)})`,
    );
    assert(
      arm.transcriptFirstStepIndex === arm.stepNumbering.firstNewStep,
      `fork arm ${arm.key} transcript must start at step ${arm.stepNumbering.firstNewStep}`,
    );
  }
  // First-message edit: session/new is empty; step-0 fork is not.
  assert(emptySteps.count === 0, `session/new must open an empty conversation, got ${emptySteps.count} steps`);
  // Cleanup: every session closed, process group ended, real data root untouched.
  assert(closed.groupEmpty, 'the probe process group did not end');
  assert(
    realConversationsAfter === isolation.realConversationsBefore,
    `real conversations/ changed (${isolation.realConversationsBefore} -> ${realConversationsAfter})`,
  );
  assert(
    realBrainAfter === isolation.realBrainBefore,
    `real brain/ changed (${isolation.realBrainBefore} -> ${realBrainAfter})`,
  );

  const contractTable = [
    {
      request: 'session/new {cwd, mcpServers:[]}',
      reading: `empty conversation, ${emptySteps.count} steps`,
      tier: 'measured',
    },
    ...arms.map((arm) => ({
      request: `session/fork {sessionId, cwd, _meta:${arm.request.metaKind}}${arm.messageId ? ` messageId:${arm.messageId}` : ''}`,
      reading: arm.outcome === 'error'
        ? `${arm.error.code} ${arm.error.message}`
        : `new sessionId; .db steps=${arm.stepCountAfterFork}; transcript first step_index=${arm.transcriptFirstStepIndex}`,
      tier: 'measured',
    })),
  ];

  return {
    mode: 'fork-contract',
    ok: true,
    agyVersion,
    profile: {
      id: profile.id,
      label: profile.label,
      baseUrl: profile.baseUrl,
      wireProtocol: profile.wireProtocol,
    },
    capabilityGate: {
      sessionCapabilities,
      fork: forkCapability,
    },
    configOptions: { ids: configOptionIds, effortAdvertised: configOptionIds.includes('effort') },
    anchorMapping,
    baseline: {
      sessionId,
      turns,
      stepCount: parentSteps.count,
      stepTypes: parentSteps.types,
      transcriptFirstStepIndex: parentTranscript.indices[0] ?? null,
    },
    arms,
    firstMessagePath: {
      sessionNew: { sessionId: emptySessionId, stepCount: emptySteps.count },
      forkStepZero: {
        sessionId: byKey.firstUserStepZero.newSessionId ?? null,
        stepCountAfterFork: byKey.firstUserStepZero.stepCountAfterFork,
      },
      conclusion: 'first message edit must use the empty session/new binding; fork step-0 keeps turn 1',
    },
    transcriptProjection: {
      missingPrefix: 'the retained prefix (steps 0..forkStep) is present in the child .db but absent from the child transcript_full.jsonl; the child transcript is the post-fork suffix',
      globallyMonotonic: arms
        .filter((arm) => arm.outcome === 'forked')
        .every((arm) => arm.stepNumbering.globallyMonotonic),
    },
    cleanup: {
      closedSessions,
      processGroupEmpty: closed.groupEmpty,
      escalatedToSigkill: closed.escalated,
      realConversationsBefore: isolation.realConversationsBefore,
      realConversationsAfter,
      realBrainBefore: isolation.realBrainBefore,
      realBrainAfter,
    },
    isolation: {
      home: isolation.home,
      dataRoot,
    },
    contractTable,
  };
}

/* ------------------------------------------------------------------------- *
 * Context + main
 * ------------------------------------------------------------------------- */

/** Builds the isolated context the measurement shares. */
export async function createContext(args, { env = process.env } = {}) {
  const realHome = os.homedir();
  const isolation = await createIsolation({
    realHome,
    homeOption: args.home,
    dataDirOption: args.dataDir,
  });
  const profile = await resolveGatewayProfile(args, { env });
  const cwd = path.join(isolation.home, 'workspace');
  await mkdir(cwd, { recursive: true });
  return {
    isolation,
    profile,
    cwd,
    timeoutMs: args.timeoutMs,
    agyCommand: args.agy,
    baseEnv: scrubbedBaseEnvironment(env),
    args,
  };
}

/** Reads `agy --version` in the isolated HOME. */
export async function readAgyVersion({ command, home, baseEnv, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, ['--version'], {
      env: { ...baseEnv, HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += String(chunk); });
    child.stderr.on('data', (chunk) => { err += String(chunk); });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* gone */ }
      reject(new Error('agy --version timed out'));
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out.trim() || err.trim());
    });
  });
}

/** Renders the human-readable contract table for stderr/stdout. */
export function renderContractTable(contractTable) {
  const lines = [
    '| request | reading | tier |',
    '| --- | --- | --- |',
  ];
  for (const row of contractTable) {
    lines.push(`| \`${row.request}\` | ${row.reading} | ${row.tier} |`);
  }
  return lines.join('\n');
}

/** Writes the sanitized receipt, then returns it. */
export async function finishReport(report, context) {
  const sanitized = sanitizeReport({
    schema: PROBE_SCHEMA,
    generatedAt: new Date().toISOString(),
    ...report,
    redactions: ['gateway-key'],
  }, [context.profile.secret]);
  const receiptPath = context.args.json ? path.resolve(context.args.json) : null;
  if (receiptPath) {
    await mkdir(path.dirname(receiptPath), { recursive: true });
    await writeFile(receiptPath, `${JSON.stringify(sanitized, null, 2)}\n`);
    sanitized.receiptPath = receiptPath;
  }
  return sanitized;
}

export async function main(argv = process.argv.slice(2), { env = process.env } = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    console.error('');
    console.error(usage());
    return 2;
  }
  if (args.help) {
    console.log(usage());
    return 0;
  }
  const context = await createContext(args, { env });
  try {
    const agyVersion = await readAgyVersion({
      command: args.agy,
      home: context.isolation.home,
      baseEnv: context.baseEnv,
      timeoutMs: Math.min(context.timeoutMs, 30_000),
    });
    if (agyVersion !== args.expectVersion) {
      throw new Error(`agy version ${agyVersion} does not match the expected ${args.expectVersion}`);
    }
    const report = await runMeasure({ ...context, agyVersion });
    const sanitized = await finishReport(report, context);
    if (args.json) {
      console.log(`receipt=${sanitized.receiptPath}`);
      console.log(renderContractTable(sanitized.contractTable));
    } else {
      console.log(JSON.stringify(sanitized, null, 2));
    }
    return sanitized.ok === true ? 0 : 1;
  } catch (error) {
    const message = sanitizeText(error?.message ?? String(error), [context.profile.secret]);
    console.error(`probe failed: ${message}`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    console.error(error);
    process.exitCode = 2;
  });
}
