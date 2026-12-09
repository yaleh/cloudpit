#!/usr/bin/env node
/**
 * agy cross-profile restore — shipping-app evidence probe (agy 1.5.26).
 *
 * WHAT THIS PROVES, AND WHAT IT DOES NOT.
 * `docs/proposals/agy-provider-integration.md` §9 recorded NATIVE agy behavior:
 * one ACP conversation can be replayed with `session/load` after the child was
 * authenticated for a DIFFERENT service profile (Google oauth-personal
 * <-> ACP gateway). That was a CLI experiment, not evidence about the shipping
 * application. This probe re-runs both directions in an isolated HOME and data
 * root through the same protocol order and fail-closed rules the app's
 * `AgyHostDriver` uses, and writes a sanitized report that can be reviewed
 * without the gateway key or the OAuth token.
 *
 * The app-level pieces emulated here (deliberately, with the shipped names):
 *   · the persisted binding is the source of truth: a restore reads
 *     `provider_session_id` and `serviceProfileId` from the app session row and
 *     resolves THAT profile — never "the first profile in Settings";
 *   · a profile that was deleted, or whose secret file is gone, is refused
 *     BEFORE a child is spawned (the app's `AGY_SERVICE_PROFILE_UNKNOWN` /
 *     `AGY_SERVICE_PROFILE_SECRET_MISSING` contract);
 *   · a failed `session/load` surfaces and never falls back to `session/new`;
 *   · plain Close and Force close both end the resident process and keep the
 *     app binding/history; Force close only bypasses the lease gate and never
 *     rebinds a profile.
 *
 * ISOLATION. The child always runs with HOME pointed at a throwaway directory
 * (or the one passed with `--home`). The user's normal agy data root is only
 * READ once, to copy the OAuth token into the isolated root; its conversations
 * directory is counted before and after and the report records the comparison.
 * The gateway key is read from a file (never argv) and only ever placed in the
 * child's environment; it is never printed, never part of an ACP frame, and a
 * final sanitizer redacts it from the report defensively.
 *
 * MODES
 *   --help            usage; prints option names, never secret values
 *   --verify          both restore directions with prior user/assistant/tool
 *                     records, target-model selection, and marker recall
 *   --negative-cases  measured error codes and the no-`session/new` proofs
 *   --lifecycle       plain Close / Force close process + binding + history
 *
 * The probe needs: the real `agy` binary at the expected version, a reachable
 * OpenAI-compatible local gateway URL + key, and (for the Google arm) a readable
 * agy OAuth token file. It writes no production state.
 */
import { spawn } from 'node:child_process';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

export const PROBE_SCHEMA = 'agy-cross-profile-restore/1';
export const EXPECTED_AGY_VERSION = '1.5.26';

/** Fixed 4-digit markers so a later run can be compared with an earlier one. */
export const MARKERS = {
  googleToGateway: '7391',
  gatewayToGoogle: '4826',
  lifecycle: '5164',
};

/** The gateway model the app's catalog discovery selects (`/v1/models` row). */
export const GATEWAY_MODEL = 'v4.1flash';

/** The implicit profile id the shipped settings schema reserves for Google. */
export const GOOGLE_OFFICIAL_PROFILE_ID = 'google-official';

/** The gateway profile the fixture points at the real local gateway. */
export const LOCAL_GATEWAY_PROFILE_ID = 'gateway-local';

/** A profile listed FIRST in the document whose URL is deliberately dead. */
export const DEAD_GATEWAY_PROFILE_ID = 'gateway-other';

/** Error codes measured on agy 1.5.26 (see the task's Evidence). */
export const MEASURED_CODES = {
  sessionNotFound: -32002,
  invalidParams: -32602,
};

/** Lease-gate vocabulary mirrored from `session-hosts.routes.ts` / the shared port. */
export const LEASE_GATE_CODE = 'SESSION_HAS_ACTIVE_LEASES';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'gateway-profile.json');

/* ------------------------------------------------------------------------- *
 * Argument parsing and usage
 * ------------------------------------------------------------------------- */

export function parseArgs(argv) {
  const args = { help: false, verify: false, negativeCases: false, lifecycle: false, json: false };
  const takesValue = new Map([
    ['--home', 'home'],
    ['--data-dir', 'dataDir'],
    ['--agy', 'agy'],
    ['--agy-version', 'agyVersion'],
    ['--gateway-url', 'gatewayUrl'],
    ['--gateway-key-file', 'gatewayKeyFile'],
    ['--google-token-file', 'googleTokenFile'],
    ['--report', 'report'],
    ['--timeout-ms', 'timeoutMs'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--help' || token === '-h') {
      args.help = true;
      continue;
    }
    if (token === '--verify') {
      args.verify = true;
      continue;
    }
    if (token === '--negative-cases') {
      args.negativeCases = true;
      continue;
    }
    if (token === '--lifecycle') {
      args.lifecycle = true;
      continue;
    }
    if (token === '--json') {
      args.json = true;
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
  return args;
}

export function usage() {
  return [
    'agy cross-profile restore evidence probe (agy 1.5.26)',
    '',
    'Usage: node experiments/agy-cross-profile-restore/probe.mjs <mode> [options]',
    '',
    'Modes:',
    '  --help            print this usage and exit 0 (no secret value is read or printed)',
    '  --verify          run Google->gateway and gateway->Google session/load replays',
    '  --negative-cases  prove the measured error codes and the no-session/new cases',
    '  --lifecycle       prove plain Close and Force close keep the app binding/history',
    '',
    'Options:',
    '  --agy <path>                agy executable (default: agy)',
    `  --agy-version <version>     expected agy version (default: ${EXPECTED_AGY_VERSION})`,
    '  --home <dir>                isolated HOME (default: a new mkdtemp directory)',
    '  --data-dir <dir>            isolated agy data root',
    "                              (default: <home>/.gemini/antigravity-cli)",
    '  --google-token-file <path>  SECRET INPUT: read the agy Google OAuth token from this',
    '                              file and copy it into the isolated data root; the value',
    '                              is never printed or included in the report',
    '  --gateway-url <url>         local OpenAI-compatible gateway base URL',
    '                              (fallback: AGY_LLM_GATEWAY_URL)',
    '  --gateway-key-file <path>   SECRET INPUT: read the gateway API key from this file;',
    '                              it only enters the child environment (never argv, never',
    '                              a frame, never the report)',
    '                              (fallback: AGY_LLM_GATEWAY_API_KEY)',
    '  --report <path>             sanitized JSON report output',
    '                              (default: <home>/agy-cross-profile-report.json)',
    '  --json                      also print the sanitized report as JSON on stdout',
    '  --timeout-ms <n>            per-request ceiling (default: 180000)',
    '',
    'Isolation: the child HOME is always the isolated directory; the real HOME is',
    'read only for the OAuth token. The report proves the real data root was not',
    'modified.',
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

/** Deep-copies a report value while redacting every string. Defense in depth. */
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
 * reaches descendants, exactly like the shipped transport. Every outbound
 * frame is recorded with its method; request params are recorded too (they
 * carry session ids, cwds and marker prompts — never a secret).
 */
export class AcpClient {
  constructor({ command, cwd, env, timeoutMs, label }) {
    this.label = label;
    this.timeoutMs = timeoutMs;
    this.pending = new Map();
    this.nextId = 0;
    this.updates = [];
    this.frames = [];
    this.permissions = [];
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

  static async start(options) {
    const client = new AcpClient(options);
    await client.initialize();
    return client;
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
      const options = Array.isArray(frame.params?.options) ? frame.params.options : [];
      const allow = options.find((option) => option?.optionId === 'allow')
        ?? options.find((option) => option?.kind === 'allow_once')
        ?? options[0];
      const optionId = allow?.optionId ?? 'allow';
      this.permissions.push({ toolCall: frame.params?.toolCall ?? null, optionId });
      this.write({ jsonrpc: '2.0', id: frame.id, result: { outcome: { outcome: 'selected', optionId } } });
      return;
    }
    if (frame.method && frame.id !== undefined && frame.id !== null) {
      // The shipped client answers unimplemented agent->client requests with
      // method-not-found rather than parking the agent.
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

  async initialize() {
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

/** Collapses one turn (or one `session/load` replay) into the records a user sees. */
export function summarizeUpdates(updates) {
  const userChunks = [];
  const assistantChunks = [];
  const toolRecords = [];
  const completedTools = [];
  for (const update of updates) {
    const kind = update?.sessionUpdate;
    if (kind === 'user_message_chunk') {
      const text = update?.content?.text;
      if (typeof text === 'string') userChunks.push(text);
      continue;
    }
    if (kind === 'agent_message_chunk') {
      const text = update?.content?.text;
      if (typeof text === 'string') assistantChunks.push(text);
      continue;
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const name = String(update?.name ?? update?.title ?? 'tool');
      const status = String(update?.status ?? '');
      toolRecords.push({ name, status, kind });
      if (status === 'completed' && !completedTools.includes(name)) completedTools.push(name);
    }
  }
  return {
    user: userChunks.join(''),
    assistant: assistantChunks.join(''),
    tools: toolRecords,
    completedTools,
  };
}

/* ------------------------------------------------------------------------- *
 * Profiles (the app's persisted-binding seam)
 * ------------------------------------------------------------------------- */

/**
 * Reads the fixture and produces the document written into the isolated HOME.
 *
 * The REAL gateway profile (`gateway-local`) points at `--gateway-url`; the
 * profile listed FIRST (`gateway-other`) deliberately points at a dead port.
 * A restore that inferred the profile from the settings order would therefore
 * fail, which is what makes the persisted-binding assertion meaningful.
 */
export async function buildProfilesDocument({ gatewayUrl, secret, home }) {
  const fixture = JSON.parse(await readFile(FIXTURE, 'utf8'));
  const secretDirectory = path.join(home, 'profiles', 'agy.secrets');
  await mkdir(secretDirectory, { recursive: true });
  const profiles = fixture.serviceProfiles.map((profile) => {
    const secretFile = path.join(secretDirectory, `${profile.id}.key`);
    return {
      ...profile,
      baseUrl: profile.id === LOCAL_GATEWAY_PROFILE_ID ? gatewayUrl : profile.baseUrl,
      secretFile,
      _writeSecret: secret,
    };
  });
  for (const profile of profiles) {
    await writeFile(profile.secretFile, `${profile._writeSecret}\n`, { mode: 0o600 });
    await chmod(profile.secretFile, 0o600);
    delete profile._writeSecret;
  }
  const documentPath = path.join(home, 'profiles', 'agy.settings.json');
  await writeFile(documentPath, JSON.stringify({ serviceProfiles: profiles }, null, 2));
  return { documentPath, profiles };
}

/** Mirrors `readAgyGatewayProfiles` + `readAgyGatewayProfileSecret` in the app. */
export function readGatewayProfiles(document) {
  const entries = Array.isArray(document?.serviceProfiles) ? document.serviceProfiles : [];
  return entries
    .filter((entry) => entry && entry.kind === 'gateway' && entry.enabled !== false)
    .map((entry) => ({
      id: String(entry.id ?? '').trim(),
      label: String(entry.label ?? entry.id ?? '').trim(),
      baseUrl: String(entry.baseUrl ?? '').trim(),
      wireProtocol: String(entry.wireProtocol ?? 'openai').trim(),
      secretFile: String(entry.secretFile ?? '').trim(),
    }))
    .filter((entry) => entry.id !== '' && entry.baseUrl !== '');
}

/**
 * Resolves the profile the APP SESSION ROW recorded, before any spawn.
 *
 * This is the shipped `agyResidentProfileLaunch` contract at the probe's level:
 * the row's `serviceProfileId` decides; an unknown id is
 * `AGY_SERVICE_PROFILE_UNKNOWN`, a missing secret file is
 * `AGY_SERVICE_PROFILE_SECRET_MISSING`. Both are thrown BEFORE a child exists.
 */
export async function resolveProfileForRestore(row, { profiles, googleAvailable }) {
  const serviceProfileId = row.serviceProfileId ?? GOOGLE_OFFICIAL_PROFILE_ID;
  if (serviceProfileId === GOOGLE_OFFICIAL_PROFILE_ID) {
    if (!googleAvailable) {
      throw Object.assign(new Error('Google Official needs an agy OAuth token in the isolated data root'), {
        code: 'AGY_GOOGLE_AUTH_MISSING',
      });
    }
    return { id: GOOGLE_OFFICIAL_PROFILE_ID, kind: 'google-official', label: 'Google Official' };
  }
  const profile = profiles.find((candidate) => candidate.id === serviceProfileId);
  if (!profile) {
    throw Object.assign(
      new Error(`Unknown or unavailable agy service profile "${serviceProfileId}"`),
      { code: 'AGY_SERVICE_PROFILE_UNKNOWN' },
    );
  }
  let secretValue = '';
  try {
    secretValue = (await readFile(profile.secretFile, 'utf8')).trim();
  } catch {
    secretValue = '';
  }
  if (secretValue === '') {
    throw Object.assign(
      new Error(`agy service profile "${serviceProfileId}" has no credential`),
      { code: 'AGY_SERVICE_PROFILE_SECRET_MISSING' },
    );
  }
  return { ...profile, kind: 'gateway', secretValue };
}

/** The child environment for one resolved profile; the secret lives here only. */
export function profileChildEnvironment(profile, { home, baseEnv, secret }) {
  const env = { ...baseEnv, HOME: home };
  if (profile.kind === 'gateway') {
    env.AGY_ACP_ENABLE_GATEWAY_AUTH = '1';
    env.AGY_LLM_GATEWAY_URL = profile.baseUrl;
    env.AGY_LLM_GATEWAY_API_KEY = profile.secretValue ?? secret;
    env.AGY_LLM_GATEWAY_WIRE_PROTOCOL = profile.wireProtocol || 'openai';
  }
  return env;
}

/**
 * The parent environment, scrubbed of every agy route variable.
 *
 * A host shell that exported `AGY_LLM_GATEWAY_*` or `GEMINI_API_KEY` must not
 * silently turn the Google arm into a gateway/Gemini-endpoint arm.
 */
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
 * Isolation
 * ------------------------------------------------------------------------- */

/** Real agy data root for one HOME. */
export function agyDataRoot(home) {
  return path.join(home, '.gemini', 'antigravity-cli');
}

async function countConversations(dataRoot) {
  try {
    const entries = await readdir(path.join(dataRoot, 'conversations'));
    return entries.length;
  } catch {
    return 0;
  }
}

/**
 * Creates the isolated HOME/data root and copies the OAuth token in.
 *
 * `--data-dir` other than the default is linked at the path agy actually reads
 * (`$HOME/.gemini/antigravity-cli`), so no agy-specific env var is invented.
 */
export async function createIsolation({ realHome, homeOption, dataDirOption, googleTokenOption }) {
  const home = homeOption
    ? path.resolve(homeOption)
    : await mkdtemp(path.join(os.tmpdir(), 'agy-cross-profile-'));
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
  const realConversationsBefore = await countConversations(realDataRoot);
  const realDataRootResolved = path.resolve(realDataRoot);
  if (path.resolve(dataRoot) === realDataRootResolved) {
    throw new Error('refusing to run: the isolated data root equals the real agy data root');
  }

  const tokenSource = googleTokenOption
    ? path.resolve(googleTokenOption)
    : path.join(realDataRoot, 'antigravity-oauth-token');
  let googleTokenCopied = false;
  try {
    const tokenTarget = path.join(dataRoot, 'antigravity-oauth-token');
    await copyFile(tokenSource, tokenTarget);
    await chmod(tokenTarget, 0o600);
    googleTokenCopied = true;
  } catch {
    googleTokenCopied = false;
  }

  return {
    home,
    dataRoot,
    realDataRoot,
    realConversationsBefore,
    googleTokenCopied,
    tokenSource,
  };
}

/* ------------------------------------------------------------------------- *
 * Modes
 * ------------------------------------------------------------------------- */

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** Runs one creation turn-pair and returns the records the app would persist. */
async function createConversation({
  profile, marker, tag, cwd, home, baseEnv, secret, timeoutMs, gatewayModel, agyCommand,
}) {
  const client = new AcpClient({
    command: agyCommand,
    cwd,
    env: profileChildEnvironment(profile, { home, baseEnv, secret }),
    timeoutMs,
    label: `create-${tag}`,
  });
  try {
    const init = await client.initialize();
    const authMethods = (init?.authMethods ?? []).map((method) => method?.id).filter(Boolean);
    if (profile.kind === 'gateway') {
      await client.request('authenticate', { methodId: 'gateway' });
    }
    const session = await client.request('session/new', { cwd, mcpServers: [] });
    const catalog = (session?.models?.availableModels ?? [])
      .map((model) => model?.modelId)
      .filter(Boolean);
    let selectedModel = session?.models?.currentModelId ?? null;
    if (profile.kind === 'gateway') {
      assert(catalog.includes(gatewayModel), `gateway catalog does not advertise ${gatewayModel}`);
      await client.request('session/set_model', { sessionId: session.sessionId, modelId: gatewayModel });
      selectedModel = gatewayModel;
    }
    client.takeUpdates();
    const first = await client.request('session/prompt', {
      sessionId: session.sessionId,
      prompt: [{
        type: 'text',
        text: `My secret marker is ${marker}. Reply with exactly ${tag}_PONG.`,
      }],
    });
    const firstUpdates = summarizeUpdates(client.takeUpdates());
    const second = await client.request('session/prompt', {
      sessionId: session.sessionId,
      prompt: [{
        type: 'text',
        text: 'Run exactly `pwd` using run_command, then report the output.',
      }],
    });
    const secondUpdates = summarizeUpdates(client.takeUpdates());
    assert(first?.stopReason === 'end_turn', `${tag} first turn did not end (${first?.stopReason})`);
    assert(second?.stopReason === 'end_turn', `${tag} second turn did not end (${second?.stopReason})`);
    assert(firstUpdates.assistant.includes(`${tag}_PONG`), `${tag} first answer missing the pong marker`);
    assert(
      secondUpdates.completedTools.includes('run_command') || secondUpdates.tools.some((tool) => tool.name === 'run_command'),
      `${tag} tool turn never produced a run_command record`,
    );
    const closed = await client.close({ sessionId: session.sessionId });
    assert(closed.groupEmpty, `${tag} create process group did not end`);
    return {
      appSessionId: null,
      providerSessionId: session.sessionId,
      serviceProfileId: profile.id,
      model: selectedModel,
      catalogCount: catalog.length,
      catalogIncludesGatewayModel: catalog.includes(gatewayModel),
      authMethods,
      gatewayAuthListed: authMethods.includes('gateway'),
      turns: [
        { stopReason: first?.stopReason ?? null, user: firstUpdates.user, assistant: firstUpdates.assistant },
        {
          stopReason: second?.stopReason ?? null,
          tools: secondUpdates.tools,
          completedTools: secondUpdates.completedTools,
        },
      ],
      processEnded: closed.groupEmpty,
    };
  } finally {
    if (client.alive()) await client.close();
  }
}

/** One restore: persisted id -> session/load -> target model -> marker follow-up. */
async function restoreConversation({
  profile, providerSessionId, marker, cwd, home, baseEnv, secret, timeoutMs, gatewayModel, agyCommand,
}) {
  const client = new AcpClient({
    command: agyCommand,
    cwd,
    env: profileChildEnvironment(profile, { home, baseEnv, secret }),
    timeoutMs,
    label: `restore-${profile.id}`,
  });
  try {
    const init = await client.initialize();
    const authMethods = (init?.authMethods ?? []).map((method) => method?.id).filter(Boolean);
    if (profile.kind === 'gateway') {
      await client.request('authenticate', { methodId: 'gateway' });
    }
    client.takeUpdates();
    const loaded = await client.request('session/load', {
      sessionId: providerSessionId,
      cwd,
      mcpServers: [],
    });
    // The replay arrives as `session/update` notifications after the reply.
    for (let waited = 0; waited < 1500; waited += 50) {
      if (client.updates.length > 0) break;
      await wait(50);
    }
    await wait(500);
    const replay = summarizeUpdates(client.takeUpdates());
    const catalog = (loaded?.models?.availableModels ?? [])
      .map((model) => model?.modelId)
      .filter(Boolean);
    let selectedModel = loaded?.models?.currentModelId ?? null;
    if (profile.kind === 'gateway') {
      assert(catalog.includes(gatewayModel), `restored gateway catalog does not advertise ${gatewayModel}`);
      await client.request('session/set_model', { sessionId: providerSessionId, modelId: gatewayModel });
      selectedModel = gatewayModel;
    }
    client.takeUpdates();
    const recallTurn = await client.request('session/prompt', {
      sessionId: providerSessionId,
      prompt: [{
        type: 'text',
        text: 'What was the secret marker in this conversation? Reply with exactly the 4 digits.',
      }],
    });
    const recall = summarizeUpdates(client.takeUpdates());
    const methods = client.methods();
    const closed = await client.close({ sessionId: providerSessionId });
    assert(closed.groupEmpty, 'restore process group did not end');
    return {
      serviceProfileId: profile.id,
      methods,
      authMethods,
      catalogCount: catalog.length,
      catalogIncludesGatewayModel: catalog.includes(gatewayModel),
      selectedModel,
      replay: {
        user: replay.user,
        assistant: replay.assistant,
        tools: replay.tools,
        completedTools: replay.completedTools,
        hasUserRecord: replay.user.includes(marker),
        hasAssistantRecord: replay.assistant.trim() !== '',
        hasToolRecord: replay.tools.some((tool) => tool.name === 'run_command'),
      },
      recall: {
        stopReason: recallTurn?.stopReason ?? null,
        answer: recall.assistant.trim(),
        markerRecalled: recall.assistant.includes(marker),
        toolCalls: recall.tools.length,
      },
      sessionNewRequests: methods.filter((method) => method === 'session/new').length,
      processEnded: closed.groupEmpty,
    };
  } finally {
    if (client.alive()) await client.close();
  }
}

/** Asserts the user/assistant/tool replay and the no-repeat-tool follow-up. */
function assertRestore(restored, marker, expectedProfileId, expectedModel) {
  assert(restored.serviceProfileId === expectedProfileId, 'restore resolved the wrong profile');
  assert(restored.replay.hasUserRecord, 'restore did not replay the prior user marker');
  assert(restored.replay.hasAssistantRecord, 'restore did not replay a prior assistant record');
  assert(restored.replay.hasToolRecord, 'restore did not replay the prior run_command tool record');
  assert(restored.recall.markerRecalled, 'follow-up did not recall the prior marker');
  assert(restored.recall.toolCalls === 0, 'follow-up repeated the tool instead of answering from history');
  assert(restored.sessionNewRequests === 0, 'restore issued session/new');
  assert(restored.selectedModel === expectedModel, `selected model ${restored.selectedModel} != ${expectedModel}`);
  assert(restored.processEnded, 'restore process group did not end');
}

/** Runs `--verify`. */
export async function runVerify(context) {
  const {
    isolation, profiles, baseEnv, secret, gatewayUrl, cwd, timeoutMs, agyCommand,
  } = context;
  const google = await resolveProfileForRestore(
    { serviceProfileId: GOOGLE_OFFICIAL_PROFILE_ID },
    { profiles, googleAvailable: isolation.googleTokenCopied },
  );
  const gateway = await resolveProfileForRestore(
    { serviceProfileId: LOCAL_GATEWAY_PROFILE_ID },
    { profiles, googleAvailable: isolation.googleTokenCopied },
  );
  assert(gateway.baseUrl === gatewayUrl, 'the local gateway profile did not resolve to --gateway-url');

  // Direction A: Google oauth-personal creates -> gateway loads.
  const createdGoogle = await createConversation({
    profile: google,
    marker: MARKERS.googleToGateway,
    tag: 'GOOGLE',
    cwd,
    home: isolation.home,
    baseEnv,
    secret,
    timeoutMs,
    gatewayModel: GATEWAY_MODEL,
    agyCommand,
  });
  const rowA = {
    appSessionId: 'app-google-to-gateway',
    provider: 'agy',
    providerSessionId: createdGoogle.providerSessionId,
    serviceProfileId: GOOGLE_OFFICIAL_PROFILE_ID,
    model: createdGoogle.model,
  };
  // The host is closed; the app now rebinds the persisted row to the gateway
  // profile. This is the explicit closed-host rebind the app allows.
  rowA.serviceProfileId = LOCAL_GATEWAY_PROFILE_ID;
  rowA.model = GATEWAY_MODEL;
  const resolvedA = await resolveProfileForRestore(rowA, {
    profiles,
    googleAvailable: isolation.googleTokenCopied,
  });
  assert(resolvedA.id === LOCAL_GATEWAY_PROFILE_ID, 'row A resolved a profile other than its persisted id');
  const restoredA = await restoreConversation({
    profile: resolvedA,
    providerSessionId: rowA.providerSessionId,
    marker: MARKERS.googleToGateway,
    cwd,
    home: isolation.home,
    baseEnv,
    secret,
    timeoutMs,
    gatewayModel: GATEWAY_MODEL,
    agyCommand,
  });
  assertRestore(restoredA, MARKERS.googleToGateway, LOCAL_GATEWAY_PROFILE_ID, GATEWAY_MODEL);

  // Direction B: gateway creates -> Google oauth-personal loads.
  const createdGateway = await createConversation({
    profile: gateway,
    marker: MARKERS.gatewayToGoogle,
    tag: 'GATEWAY',
    cwd,
    home: isolation.home,
    baseEnv,
    secret,
    timeoutMs,
    gatewayModel: GATEWAY_MODEL,
    agyCommand,
  });
  const rowB = {
    appSessionId: 'app-gateway-to-google',
    provider: 'agy',
    providerSessionId: createdGateway.providerSessionId,
    serviceProfileId: LOCAL_GATEWAY_PROFILE_ID,
    model: GATEWAY_MODEL,
  };
  rowB.serviceProfileId = GOOGLE_OFFICIAL_PROFILE_ID;
  rowB.model = createdGateway.model;
  const resolvedB = await resolveProfileForRestore(rowB, {
    profiles,
    googleAvailable: isolation.googleTokenCopied,
  });
  assert(resolvedB.id === GOOGLE_OFFICIAL_PROFILE_ID, 'row B resolved a profile other than its persisted id');
  const restoredB = await restoreConversation({
    profile: resolvedB,
    providerSessionId: rowB.providerSessionId,
    marker: MARKERS.gatewayToGoogle,
    cwd,
    home: isolation.home,
    baseEnv,
    secret,
    timeoutMs,
    gatewayModel: GATEWAY_MODEL,
    agyCommand,
  });
  // Google's target model is the built-in catalog's current model (there is no
  // gateway catalog on this route); the report records its id.
  assert(
    restoredB.catalogIncludesGatewayModel === false,
    'the Google route must expose the built-in catalog, not the gateway catalog',
  );
  assert(restoredB.selectedModel && restoredB.selectedModel !== GATEWAY_MODEL,
    'the Google route must select a built-in model, not the gateway model');
  assertRestore(restoredB, MARKERS.gatewayToGoogle, GOOGLE_OFFICIAL_PROFILE_ID, restoredB.selectedModel);

  return {
    mode: 'verify',
    ok: true,
    directions: {
      googleToGateway: {
        from: GOOGLE_OFFICIAL_PROFILE_ID,
        to: LOCAL_GATEWAY_PROFILE_ID,
        appSessionId: rowA.appSessionId,
        providerSessionId: rowA.providerSessionId,
        // The document's first profile is the dead one; the restore still used
        // the persisted row. This is the "not current Settings order" proof.
        settingsFirstProfileId: profiles[0]?.id ?? null,
        persistedProfileId: rowA.serviceProfileId,
        restoredProfileId: restoredA.serviceProfileId,
        created: createdGoogle,
        restored: restoredA,
        rebindAfterHostClosed: true,
      },
      gatewayToGoogle: {
        from: LOCAL_GATEWAY_PROFILE_ID,
        to: GOOGLE_OFFICIAL_PROFILE_ID,
        appSessionId: rowB.appSessionId,
        providerSessionId: rowB.providerSessionId,
        settingsFirstProfileId: profiles[0]?.id ?? null,
        persistedProfileId: rowB.serviceProfileId,
        restoredProfileId: restoredB.serviceProfileId,
        created: createdGateway,
        restored: restoredB,
        rebindAfterHostClosed: true,
      },
    },
  };
}

/** One ACP session opened only to measure an error. */
async function measureError({ env, cwd, timeoutMs, run, agyCommand }) {
  const client = new AcpClient({ command: agyCommand, cwd, env, timeoutMs, label: 'negative' });
  let error = null;
  let value = null;
  try {
    await client.initialize();
    try {
      value = await run(client);
    } catch (failure) {
      error = { code: failure?.code ?? null, message: String(failure?.message ?? failure) };
    }
  } finally {
    if (client.alive()) await client.close();
  }
  return { error, value, methods: client.methods() };
}

/** Runs `--negative-cases`. */
export async function runNegativeCases(context) {
  const {
    isolation, profiles, baseEnv, secret, gatewayUrl, documentPath, cwd, timeoutMs, agyCommand,
  } = context;
  const gateway = await resolveProfileForRestore(
    { serviceProfileId: LOCAL_GATEWAY_PROFILE_ID },
    { profiles, googleAvailable: isolation.googleTokenCopied },
  );
  const gatewayEnv = profileChildEnvironment(gateway, { home: isolation.home, baseEnv, secret });
  const missingSessionId = '00000000-0000-4000-8000-000000000000';

  // (1) nonexistent provider_session_id -> -32002, and no session/new.
  const missingSession = await measureError({
    env: gatewayEnv,
    cwd,
    timeoutMs,
    agyCommand,
    run: async (client) => {
      await client.request('authenticate', { methodId: 'gateway' });
      return client.request('session/load', { sessionId: missingSessionId, cwd, mcpServers: [] });
    },
  });

  // (2) unknown target model -> -32602 (measured at set_model, before a prompt).
  const unknownModel = await measureError({
    env: gatewayEnv,
    cwd,
    timeoutMs,
    agyCommand,
    run: async (client) => {
      await client.request('authenticate', { methodId: 'gateway' });
      const session = await client.request('session/new', { cwd, mcpServers: [] });
      return client.request('session/set_model', {
        sessionId: session.sessionId,
        modelId: 'definitely-not-a-model',
      });
    },
  });

  // (3) gateway URL/key missing -> -32602. The app refuses a configured profile
  // before launch; this arm records agy's own refusal when the env is absent.
  const envWithoutGateway = { ...baseEnv, HOME: isolation.home, AGY_ACP_ENABLE_GATEWAY_AUTH: '1' };
  const missingGateway = await measureError({
    env: envWithoutGateway,
    cwd,
    timeoutMs,
    agyCommand,
    run: async (client) => client.request('authenticate', { methodId: 'gateway' }),
  });

  // (4) a deleted profile and a missing secret are refused BEFORE any spawn.
  const deletedProfile = await (async () => {
    try {
      await resolveProfileForRestore(
        { serviceProfileId: 'deleted-profile' },
        { profiles, googleAvailable: isolation.googleTokenCopied },
      );
      return { refusedWith: null, spawned: false, sessionNewRequests: 0 };
    } catch (error) {
      return { refusedWith: error?.code ?? null, spawned: false, sessionNewRequests: 0 };
    }
  })();
  const missingSecret = await (async () => {
    const profilesWithoutSecret = profiles.map((profile) => (
      profile.id === LOCAL_GATEWAY_PROFILE_ID
        ? { ...profile, secretFile: path.join(isolation.home, 'profiles', 'missing.key') }
        : profile
    ));
    try {
      await resolveProfileForRestore(
        { serviceProfileId: LOCAL_GATEWAY_PROFILE_ID },
        { profiles: profilesWithoutSecret, googleAvailable: isolation.googleTokenCopied },
      );
      return { refusedWith: null, spawned: false, sessionNewRequests: 0 };
    } catch (error) {
      return { refusedWith: error?.code ?? null, spawned: false, sessionNewRequests: 0 };
    }
  })();

  const missingSessionMethods = missingSession.methods;
  const cases = {
    nonexistentProviderSession: {
      expectedCode: MEASURED_CODES.sessionNotFound,
      code: missingSession.error?.code ?? null,
      message: missingSession.error?.message ?? null,
      methods: missingSessionMethods,
      sessionNewRequests: missingSessionMethods.filter((method) => method === 'session/new').length,
      ok: missingSession.error?.code === MEASURED_CODES.sessionNotFound
        && !missingSessionMethods.includes('session/new'),
    },
    unknownTargetModel: {
      expectedCode: MEASURED_CODES.invalidParams,
      code: unknownModel.error?.code ?? null,
      message: unknownModel.error?.message ?? null,
      methods: unknownModel.methods,
      ok: unknownModel.error?.code === MEASURED_CODES.invalidParams,
    },
    missingGatewayUrlKey: {
      expectedCode: MEASURED_CODES.invalidParams,
      code: missingGateway.error?.code ?? null,
      message: missingGateway.error?.message ?? null,
      methods: missingGateway.methods,
      ok: missingGateway.error?.code === MEASURED_CODES.invalidParams,
    },
    deletedProfile: {
      expected: { refusedWith: 'AGY_SERVICE_PROFILE_UNKNOWN', spawned: false },
      ...deletedProfile,
      ok: deletedProfile.refusedWith === 'AGY_SERVICE_PROFILE_UNKNOWN' && deletedProfile.spawned === false,
    },
    missingSecret: {
      expected: { refusedWith: 'AGY_SERVICE_PROFILE_SECRET_MISSING', spawned: false },
      ...missingSecret,
      ok: missingSecret.refusedWith === 'AGY_SERVICE_PROFILE_SECRET_MISSING' && missingSecret.spawned === false,
    },
    failedLoadIssuesNoSessionNew: {
      code: missingSession.error?.code ?? null,
      methods: missingSessionMethods,
      sessionNewRequests: missingSessionMethods.filter((method) => method === 'session/new').length,
      ok: !missingSessionMethods.includes('session/new'),
    },
  };
  const ok = Object.values(cases).every((entry) => entry.ok === true);
  return {
    mode: 'negative-cases',
    ok,
    gatewayUrl,
    profilesDocumentPath: documentPath,
    cases,
  };
}

/**
 * The app's lease gate, mirrored from `session-hosts.routes.ts`: a resident
 * host holding a `cron`/`background-task` lease refuses an unforced close.
 */
export function evaluateCloseGate({ leases, force }) {
  const blocking = (leases ?? []).filter(
    (lease) => lease?.kind === 'cron' || lease?.kind === 'background-task',
  );
  if (blocking.length > 0 && force !== true) {
    return { refused: true, code: LEASE_GATE_CODE, blocking };
  }
  return { refused: false, code: null, blocking: [] };
}

/** Runs `--lifecycle`. */
export async function runLifecycle(context) {
  const {
    isolation, profiles, baseEnv, secret, gatewayUrl, cwd, timeoutMs, agyCommand,
  } = context;
  const gateway = await resolveProfileForRestore(
    { serviceProfileId: LOCAL_GATEWAY_PROFILE_ID },
    { profiles, googleAvailable: isolation.googleTokenCopied },
  );
  assert(gateway.baseUrl === gatewayUrl, 'lifecycle gateway profile did not resolve');

  // Create one conversation with prior user/assistant/tool history.
  const created = await createConversation({
    profile: gateway,
    marker: MARKERS.lifecycle,
    tag: 'LIFECYCLE',
    cwd,
    home: isolation.home,
    baseEnv,
    secret,
    timeoutMs,
    gatewayModel: GATEWAY_MODEL,
    agyCommand,
  });
  const row = {
    appSessionId: 'app-lifecycle',
    provider: 'agy',
    providerSessionId: created.providerSessionId,
    serviceProfileId: LOCAL_GATEWAY_PROFILE_ID,
    model: GATEWAY_MODEL,
    leases: [],
    history: { user: created.turns[0]?.user ?? '', assistant: created.turns[0]?.assistant ?? '' },
  };
  const bindingSnapshot = JSON.stringify({
    providerSessionId: row.providerSessionId,
    serviceProfileId: row.serviceProfileId,
    history: row.history,
  });

  // Plain Close opens its own host so the probe can observe the process end.
  const plainHost = new AcpClient({
    command: agyCommand,
    cwd,
    env: profileChildEnvironment(gateway, { home: isolation.home, baseEnv, secret }),
    timeoutMs,
    label: 'plain-close-host',
  });
  let plainClose;
  try {
    await plainHost.initialize();
    await plainHost.request('authenticate', { methodId: 'gateway' });
    await plainHost.request('session/load', {
      sessionId: row.providerSessionId,
      cwd,
      mcpServers: [],
    });
    await wait(300);
    plainHost.takeUpdates();
    const gate = evaluateCloseGate({ leases: row.leases, force: undefined });
    assert(gate.refused === false, 'plain close was refused without a lease');
    const pid = plainHost.pid;
    const closed = await plainHost.close({ sessionId: row.providerSessionId });
    plainClose = {
      pid,
      closed: true,
      processEnded: closed.groupEmpty && !plainHost.alive(),
      bindingUnchanged: JSON.stringify({
        providerSessionId: row.providerSessionId,
        serviceProfileId: row.serviceProfileId,
        history: row.history,
      }) === bindingSnapshot,
      profileRebound: row.serviceProfileId !== LOCAL_GATEWAY_PROFILE_ID,
    };
  } finally {
    if (plainHost.alive()) await plainHost.close();
  }

  // Force close begins from a restored host that holds a blocking `cron` lease.
  const forceHost = new AcpClient({
    command: agyCommand,
    cwd,
    env: profileChildEnvironment(gateway, { home: isolation.home, baseEnv, secret }),
    timeoutMs,
    label: 'force-close-host',
  });
  let forceClose;
  try {
    await forceHost.initialize();
    await forceHost.request('authenticate', { methodId: 'gateway' });
    const loaded = await forceHost.request('session/load', {
      sessionId: row.providerSessionId,
      cwd,
      mcpServers: [],
    });
    await wait(300);
    const replay = summarizeUpdates(forceHost.takeUpdates());
    row.leases = [{ kind: 'cron', id: 'probe-cron-lease' }];
    const refusedGate = evaluateCloseGate({ leases: row.leases, force: undefined });
    const stillAliveAfterRefusal = forceHost.alive();
    assert(refusedGate.refused === true, 'the lease gate did not refuse the unforced close');
    assert(stillAliveAfterRefusal, 'the refused close must leave the process running');
    const forcedGate = evaluateCloseGate({ leases: row.leases, force: true });
    assert(forcedGate.refused === false, 'force:true must bypass the lease gate');
    const pid = forceHost.pid;
    const closed = await forceHost.close({ sessionId: row.providerSessionId });
    row.leases = [];
    forceClose = {
      pid,
      activeLease: { kind: 'cron' },
      unforcedClose: {
        refused: refusedGate.refused,
        code: refusedGate.code,
        processAlive: stillAliveAfterRefusal,
      },
      forcedClose: {
        bypassedLeaseGate: true,
        processEnded: closed.groupEmpty && !forceHost.alive(),
      },
      bindingUnchanged: JSON.stringify({
        providerSessionId: row.providerSessionId,
        serviceProfileId: row.serviceProfileId,
        history: row.history,
      }) === bindingSnapshot,
      profileRebound: row.serviceProfileId !== LOCAL_GATEWAY_PROFILE_ID,
      restoredReplayBeforeClose: {
        hasUserRecord: replay.user.includes(MARKERS.lifecycle),
        hasAssistantRecord: replay.assistant.trim() !== '',
        hasToolRecord: replay.tools.some((tool) => tool.name === 'run_command'),
        currentModelId: loaded?.models?.currentModelId ?? null,
      },
    };
  } finally {
    if (forceHost.alive()) await forceHost.close();
  }

  // Restore after force close: the conversation and the app binding survive.
  const resolved = await resolveProfileForRestore(row, {
    profiles,
    googleAvailable: isolation.googleTokenCopied,
  });
  const restoredAfterForce = await restoreConversation({
    profile: resolved,
    providerSessionId: row.providerSessionId,
    marker: MARKERS.lifecycle,
    cwd,
    home: isolation.home,
    baseEnv,
    secret,
    timeoutMs,
    gatewayModel: GATEWAY_MODEL,
    agyCommand,
  });
  assert(restoredAfterForce.replay.hasUserRecord, 'force-closed history was not restored');
  assert(restoredAfterForce.recall.markerRecalled, 'force-closed history marker was not recalled');
  assert(restoredAfterForce.sessionNewRequests === 0, 'restore after force close issued session/new');

  return {
    mode: 'lifecycle',
    ok: plainClose.processEnded
      && plainClose.bindingUnchanged
      && forceClose.unforcedClose.refused
      && forceClose.forcedClose.processEnded
      && forceClose.bindingUnchanged,
    appSessionId: row.appSessionId,
    providerSessionId: row.providerSessionId,
    serviceProfileId: row.serviceProfileId,
    plainClose,
    forceClose,
    restoredAfterForceClose: {
      profile: restoredAfterForce.serviceProfileId,
      methods: restoredAfterForce.methods,
      replay: restoredAfterForce.replay,
      recall: restoredAfterForce.recall,
      sessionNewRequests: restoredAfterForce.sessionNewRequests,
      profileRebound: false,
    },
  };
}

/* ------------------------------------------------------------------------- *
 * Context + main
 * ------------------------------------------------------------------------- */

/** Builds the isolated context every mode shares. */
export async function createContext(args, { env = process.env } = {}) {
  const realHome = os.homedir();
  const isolation = await createIsolation({
    realHome,
    homeOption: args.home,
    dataDirOption: args.dataDir,
    googleTokenOption: args.googleTokenFile,
  });
  const timeoutMs = args.timeoutMs ? Number(args.timeoutMs) : 180_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('--timeout-ms must be a positive number');
  const gatewayUrl = args.gatewayUrl ?? env.AGY_LLM_GATEWAY_URL ?? '';
  if (gatewayUrl.trim() === '') {
    throw new Error('a local gateway URL is required (--gateway-url or AGY_LLM_GATEWAY_URL)');
  }
  const secret = await readSecret({
    filePath: args.gatewayKeyFile,
    envName: 'AGY_LLM_GATEWAY_API_KEY',
    env,
  });
  if (!secret) {
    throw new Error('a gateway key is required (--gateway-key-file or AGY_LLM_GATEWAY_API_KEY)');
  }
  const { documentPath, profiles } = await buildProfilesDocument({
    gatewayUrl,
    secret,
    home: isolation.home,
  });
  const cwd = path.join(isolation.home, 'workspace');
  await mkdir(cwd, { recursive: true });
  return {
    isolation,
    gatewayUrl,
    secret,
    profiles,
    documentPath,
    cwd,
    timeoutMs,
    agyCommand: args.agy ?? 'agy',
    baseEnv: scrubbedBaseEnvironment(env),
    args,
  };
}

/** Writes the report, then returns it sanitized. */
export async function finishReport(report, context) {
  const secrets = [context.secret];
  const sanitized = sanitizeReport({
    schema: PROBE_SCHEMA,
    generatedAt: new Date().toISOString(),
    agyVersion: report.agyVersion,
    expectedAgyVersion: EXPECTED_AGY_VERSION,
    gateway: {
      url: context.gatewayUrl,
      local: isLoopbackUrl(context.gatewayUrl),
      key: 'set',
    },
    isolation: {
      home: context.isolation.home,
      dataDir: context.isolation.dataRoot,
      realDataRoot: context.isolation.realDataRoot,
      realConversationsBefore: context.isolation.realConversationsBefore,
      realConversationsAfter: await countConversations(context.isolation.realDataRoot),
      googleTokenCopied: context.isolation.googleTokenCopied,
    },
    ...report,
    redactions: ['gateway-key', 'oauth-token'],
  }, secrets);
  sanitized.isolation.realDataUntouched = (
    sanitized.isolation.realConversationsBefore === sanitized.isolation.realConversationsAfter
  );
  const reportPath = context.args.report
    ? path.resolve(context.args.report)
    : path.join(context.isolation.home, 'agy-cross-profile-report.json');
  await writeFile(reportPath, `${JSON.stringify(sanitized, null, 2)}\n`);
  sanitized.reportPath = reportPath;
  return sanitized;
}

/** True for a loopback gateway (the task asks for a LOCAL gateway). */
export function isLoopbackUrl(rawUrl) {
  try {
    const { hostname } = new URL(rawUrl);
    return hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost';
  } catch {
    return false;
  }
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
      const version = out.trim() || err.trim();
      resolve(version);
    });
  });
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
  const modes = [args.verify, args.negativeCases, args.lifecycle].filter(Boolean).length;
  if (modes !== 1) {
    console.error('exactly one of --verify, --negative-cases or --lifecycle is required');
    console.error('');
    console.error(usage());
    return 2;
  }
  const context = await createContext(args, { env });
  try {
    const agyVersion = await readAgyVersion({
      command: args.agy ?? 'agy',
      home: context.isolation.home,
      baseEnv: context.baseEnv,
      timeoutMs: Math.min(context.timeoutMs, 30_000),
    });
    const expected = args.agyVersion ?? EXPECTED_AGY_VERSION;
    if (agyVersion !== expected) {
      throw new Error(`agy version ${agyVersion} does not match the expected ${expected}`);
    }
    let report;
    if (args.verify) {
      report = await runVerify(context);
    } else if (args.negativeCases) {
      report = await runNegativeCases(context);
    } else {
      report = await runLifecycle(context);
    }
    const sanitized = await finishReport({ agyVersion, ...report }, context);
    if (sanitized.ok !== true) {
      console.error(JSON.stringify(sanitized, null, 2));
      return 1;
    }
    if (args.json) {
      console.log(JSON.stringify(sanitized, null, 2));
    } else {
      console.log(`mode=${sanitized.mode} ok=true agy=${agyVersion}`);
      console.log(`report=${sanitized.reportPath}`);
      if (sanitized.mode === 'verify') {
        const first = sanitized.directions.googleToGateway;
        const second = sanitized.directions.gatewayToGoogle;
        console.log(`googleToGateway recall=${first.restored.recall.markerRecalled} `
          + `profile=${first.restored.serviceProfileId} model=${first.restored.selectedModel}`);
        console.log(`gatewayToGoogle recall=${second.restored.recall.markerRecalled} `
          + `profile=${second.restored.serviceProfileId} model=${second.restored.selectedModel}`);
      }
      if (sanitized.mode === 'lifecycle') {
        console.log(`plainClose=${sanitized.plainClose.processEnded} `
          + `forceClose=${sanitized.forceClose.forcedClose.processEnded} `
          + `leaseGate=${sanitized.forceClose.unforcedClose.code}`);
      }
    }
    return 0;
  } catch (error) {
    const message = sanitizeText(error?.message ?? String(error), [context.secret]);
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
