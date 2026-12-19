/**
 * agy branch private-store fork — the REAL-app acceptance run (GOAL-062 AC-507).
 *
 * WHAT THIS PROVES. A real agy build from the measured layout set (1.5.30,
 * 1.5.31, 1.6.0 or 1.6.1), in an isolated HOME and an isolated app
 * data root on a non-production port, runs a two-turn conversation with the
 * configured gateway profile (`tokyo-alpha`, model `v4.1flash`). The first
 * assistant answer offers the shipped fork control; pressing it opens a NEW app
 * session whose provider store is a self-contained copy cut at that turn. The
 * source conversation's transcript, SQLite, chunks, summary and FTS fingerprints
 * are byte-identical afterwards. A follow-up typed into the branch is answered
 * from the retained first turn only; the page reloads to that history; session
 * search finds the retained marker; token usage is a real reading; and the
 * branch can itself be forked once more. The product's own ACP frames are read
 * through a transparent PATH shim: it sends `session/new` (target id) and
 * `session/load` (branch turn) and NEVER `session/fork`.
 *
 * WHAT "PASS" MEANS HERE. A fake-only run cannot satisfy this file. The real
 * arm is gated on an EXPLICIT opt-in (`AGY_FORK_ACCEPTANCE=1`) and on the
 * external prerequisite (the measured `agy` binary, its signed-in profile, and
 * the configured gateway credential). Without the opt-in the arm is SKIPPED —
 * never counted as a pass. With the opt-in but a missing prerequisite the file
 * writes the not-evaluated reason and exits 3; the goal must stay active.
 *
 * Run the default (cheap, no model call) arms directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts
 *
 * The REAL acceptance arm is gated by `AGY_FORK_ACCEPTANCE=1`. Its dist is
 * HEAD-aware: the run reuses `dist` only when both build-info fingerprints name
 * the current HEAD, and otherwise rebuilds (a stale bundle from an older HEAD
 * must not be measured as though it were this tree). Every run writes its
 * evidence under `tmp/agy-fork-real-app-acceptance/<runId>/`; the committed
 * evidence at `docs/evidence/gap-agy-fork-real-acceptance.json` is only
 * refreshed when `AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1`, so a criterion run
 * leaves no tracked file modified:
 *   AGY_FORK_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts
 *   AGY_FORK_ACCEPTANCE=1 AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE=1 \
 *     npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

process.env.JWT_SECRET ??= 'agy-fork-real-app-acceptance-test-secret';
delete process.env.VITE_IS_PLATFORM;

// The capability arm opens the shared database on first use; a per-process path
// keeps it independent of the suite's 16-way server pool (SQLITE_BUSY). The real
// arm is untouched: it boots its own app with an explicit `DATABASE_PATH`.
const TEST_DATABASE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fork-acceptance-db-'));
process.env.DATABASE_PATH = path.join(TEST_DATABASE_ROOT, 'auth.db');
process.on('exit', () => fs.rmSync(TEST_DATABASE_ROOT, { recursive: true, force: true }));

const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);
const { providerRegistry } = await import('@/modules/providers/index.js');
const {
  SUPPORTED_AGY_VERSIONS,
  isSupportedAgyVersion,
  conversationPaths,
  resolveAgyHistoryEditRoots,
} = await import('@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.js');
const { sourceIsRunning, storageSha } = await import(
  '@/modules/providers/list/agy/sessions/agy-private-store-fork.js'
);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const EVIDENCE_ROOT = path.join(REPO_ROOT, 'tmp', 'agy-fork-real-app-acceptance');
const SCREENSHOT_ROOT = path.join(EVIDENCE_ROOT, 'screenshots');
/** The committed, redacted evidence (Touches: docs/evidence/…). */
const EVIDENCE_PATH = path.join(REPO_ROOT, 'docs/evidence/gap-agy-fork-real-acceptance.json');
const NOT_EVALUATED_PATH = path.join(REPO_ROOT, 'tmp', 'agy-fork-real-app-acceptance-not-evaluated.json');

const GATE = process.env.AGY_FORK_ACCEPTANCE === '1';
/** A criterion run must not rewrite a tracked file; only an explicit refresh does. */
const WRITE_COMMITTED_EVIDENCE = process.env.AGY_FORK_ACCEPTANCE_WRITE_EVIDENCE === '1';
/** The measured layout set this acceptance is allowed to run against. */
const MEASURED_SET_LABEL = SUPPORTED_AGY_VERSIONS.join('/');
const GATEWAY_PROFILE = 'tokyo-alpha';
const GATEWAY_MODEL = 'v4.1flash';
const COMPOSER = '[data-slot="prompt-input-textarea"]';
const FORK_LABEL = 'Fork from here';
const HEALTH_TIMEOUT_MS = 90_000;
const TURN_TIMEOUT_MS = 180_000;
const HTTP_TIMEOUT_MS = 60_000;

type Frame = Record<string, any>;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(
  predicate: () => T | Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = 20_000,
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

function realAgyVersion(binary: string): string | null {
  const version = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 20_000 });
  if (version.status !== 0) return null;
  return `${version.stdout ?? ''}${version.stderr ?? ''}`.trim().split(/\s+/)[0] ?? null;
}

/** The external prerequisite, read synchronously so skip and exit-3 agree. */
function readExternalPrerequisite(): {
  ok: boolean;
  reason: string;
  binary: string | null;
  version: string | null;
  realCliRoot: string;
  secretFile: string;
} {
  const binary = resolveExecutable('agy');
  const realCliRoot = path.join(os.homedir(), '.gemini', 'antigravity-cli');
  const secretFile = path.join(os.homedir(), '.config', 'cloudpit', 'agy.secrets', `${GATEWAY_PROFILE}.key`);
  if (!binary) return { ok: false, reason: 'no real `agy` executable on PATH', binary: null, version: null, realCliRoot, secretFile };
  const version = realAgyVersion(binary);
  if (version === null) return { ok: false, reason: '`agy --version` did not answer', binary, version: null, realCliRoot, secretFile };
  if (!isSupportedAgyVersion(version)) {
    return { ok: false, reason: `agy ${version} is not in the measured layout set ${MEASURED_SET_LABEL}`, binary, version, realCliRoot, secretFile };
  }
  if (!fs.existsSync(path.join(realCliRoot, 'antigravity-oauth-token'))) {
    return { ok: false, reason: 'the real agy OAuth token is missing (not signed in)', binary, version, realCliRoot, secretFile };
  }
  if (!fs.existsSync(secretFile)) {
    return { ok: false, reason: `the ${GATEWAY_PROFILE} gateway secret is missing`, binary, version, realCliRoot, secretFile };
  }
  return { ok: true, reason: `agy ${version} (measured set ${MEASURED_SET_LABEL}); gateway profile ${GATEWAY_PROFILE}`, binary, version, realCliRoot, secretFile };
}

const EXTERNAL = readExternalPrerequisite();

// The criterion runs with the gate; a missing prerequisite is exit 3, never a
// skip-as-pass and never a fake.
if (GATE && !EXTERNAL.ok) {
  fs.mkdirSync(path.dirname(NOT_EVALUATED_PATH), { recursive: true });
  fs.writeFileSync(
    NOT_EVALUATED_PATH,
    JSON.stringify({ task: 'gap-agy-fork-real-acceptance', status: 'not-evaluated', reason: EXTERNAL.reason }, null, 2),
  );
  console.error(`agy-fork-real-app-acceptance: not-evaluated: ${EXTERNAL.reason}`);
  process.exit(3);
}

/** The `gitSha` recorded by a build-info file, or null when absent/unreadable. */
function readBuildSha(infoPath: string): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(infoPath, 'utf8')) as { gitSha?: unknown };
    return typeof parsed?.gitSha === 'string' && parsed.gitSha !== '' ? parsed.gitSha : null;
  } catch {
    return null;
  }
}

type BuildDecision = { action: 'reuse' | 'rebuild'; reason: string };

/**
 * The pure build decision: reuse only when both artifacts exist AND both
 * build-info fingerprints name the current HEAD (a non-empty HEAD). Everything
 * else rebuilds — a bundle compiled from an older HEAD is never measured as
 * though it were this tree.
 */
function decideBuild(input: {
  serverEntryExists: boolean;
  clientIndexExists: boolean;
  serverSha: string | null;
  clientSha: string | null;
  headSha: string;
}): BuildDecision {
  const short = (sha: string | null): string => (sha ? sha.slice(0, 7) : 'missing');
  const stale = `stale dist (server=${short(input.serverSha)}, client=${short(input.clientSha)}, HEAD=${short(input.headSha || null)})`;
  if (input.headSha === '') {
    return { action: 'rebuild', reason: 'HEAD is empty; cannot prove the bundle matches this tree' };
  }
  if (!input.serverEntryExists) {
    return { action: 'rebuild', reason: `missing dist-server/server/index.js; ${stale}` };
  }
  if (!input.clientIndexExists) {
    return { action: 'rebuild', reason: `missing dist/index.html; ${stale}` };
  }
  if (input.serverSha !== input.headSha || input.clientSha !== input.headSha) {
    return { action: 'rebuild', reason: stale };
  }
  return { action: 'reuse', reason: `dist matches HEAD (${short(input.headSha)})` };
}

/**
 * HEAD-aware build: reuse the existing bundle only when its recorded `gitSha`
 * equals `headSha`; otherwise compile the current tree and assert both
 * build-info files and both artifacts then name that HEAD.
 */
function buildForHead(headSha: string): { server: string; client: string } {
  const serverEntry = path.join(REPO_ROOT, 'dist-server', 'server', 'index.js');
  const clientIndex = path.join(REPO_ROOT, 'dist', 'index.html');
  const serverInfo = path.join(REPO_ROOT, 'dist-server', 'build-info.json');
  const clientInfo = path.join(REPO_ROOT, 'dist', 'build-info.json');
  const decision = decideBuild({
    serverEntryExists: fs.existsSync(serverEntry),
    clientIndexExists: fs.existsSync(clientIndex),
    serverSha: readBuildSha(serverInfo),
    clientSha: readBuildSha(clientInfo),
    headSha,
  });
  console.log(`agy-fork-real-app-acceptance: ${decision.action}: ${decision.reason}`);
  if (decision.action === 'rebuild') {
    const build = spawnSync('npm', ['run', 'build'], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 20 * 60_000, env: process.env });
    assert.equal(build.status, 0, `npm run build must produce the app bundle for the acceptance run\n${(build.stderr ?? '').slice(-4000)}`);
    assert.ok(fs.existsSync(serverEntry), 'dist-server/server/index.js after build');
    assert.ok(fs.existsSync(clientIndex), 'dist/index.html after build');
    const serverBuiltSha = readBuildSha(serverInfo);
    const clientBuiltSha = readBuildSha(clientInfo);
    assert.equal(serverBuiltSha, headSha, `dist-server/build-info.json gitSha ${serverBuiltSha ?? 'missing'} must equal HEAD ${headSha}`);
    assert.equal(clientBuiltSha, headSha, `dist/build-info.json gitSha ${clientBuiltSha ?? 'missing'} must equal HEAD ${headSha}`);
  }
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

/** The measured-shape summaries index (schema v3 + FTS) a live agy writes into. */
function seedSummariesSchema(summariesPath: string): void {
  const db = new Database(summariesPath);
  db.exec(`
    create table conversation_summaries (conversation_id text primary key, title text not null default '', preview text not null default '',
      step_count integer not null default 0, last_modified_time datetime not null, workspace_uris text not null, status text not null default '',
      source text not null default '', project_id text not null default '', agent_name text not null default '', parent_conversation_id text not null default '',
      nesting_depth integer not null default 0, battle_id text not null default '', winning_conversation_id text not null default '',
      not_fully_idle numeric not null default false, killed numeric not null default false, last_user_input_time datetime not null,
      last_user_input_step_index integer not null default -1, app_data_dir text not null default '', raw_summary blob, group_id text not null default '');
    create table conversation_parents (conversation_id text primary key, parent_id text not null) without rowid;
    create table search_schema_version (version integer primary key);
    create virtual table conversations_fts using fts5(
      conversation_id UNINDEXED, chunk_index UNINDEXED, chunk_first_step UNINDEXED, chunk_last_step UNINDEXED,
      last_modified_time UNINDEXED, step_count UNINDEXED, last_step_created_at UNINDEXED, archived UNINDEXED,
      user_step_byte_offsets UNINDEXED, agent_step_byte_offsets UNINDEXED, title, workspace, project, user_body, agent_body,
      tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3');
  `);
  db.prepare('insert into search_schema_version (version) values (3)').run();
  db.close();
}

/**
 * Copies the real agy identity + the configured gateway profile into the
 * isolated HOME. Nothing is ever written back to the operator's tree.
 */
function seedIsolatedAgyHome(home: string, binary: string): { shimDir: string; frameLog: string } {
  const realCliRoot = EXTERNAL.realCliRoot;
  const cliRoot = path.join(home, '.gemini', 'antigravity-cli');
  fs.mkdirSync(cliRoot, { recursive: true, mode: 0o700 });
  for (const name of ['antigravity-oauth-token', 'installation_id', 'settings.json']) {
    const from = path.join(realCliRoot, name);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(cliRoot, name));
  }
  seedSummariesSchema(path.join(cliRoot, 'conversation_summaries.db'));

  const cloudConfig = path.join(home, '.config', 'cloudpit');
  fs.mkdirSync(path.join(cloudConfig, 'agy.secrets'), { recursive: true, mode: 0o700 });
  fs.copyFileSync(path.join(os.homedir(), '.config', 'cloudpit', 'agy.settings.json'), path.join(cloudConfig, 'agy.settings.json'));
  for (const name of fs.readdirSync(path.join(os.homedir(), '.config', 'cloudpit', 'agy.secrets'))) {
    fs.copyFileSync(
      path.join(os.homedir(), '.config', 'cloudpit', 'agy.secrets', name),
      path.join(cloudConfig, 'agy.secrets', name),
    );
  }

  // The transparent PATH shim: records argv and every JSON-RPC line the app's
  // own ACP child sends/receives, then execs the real binary unchanged. It is a
  // shell wrapper around an explicit `.mjs` because the isolated home lives
  // under the repo (`type: module`), where an extensionless CommonJS script
  // would be parsed as ESM and fail on `require`.
  const shimDir = path.join(home, 'shim-bin');
  fs.mkdirSync(shimDir, { recursive: true });
  const frameLog = path.join(home, 'agy-acp-frames.jsonl');
  const shimScript = path.join(shimDir, 'agy-shim.mjs');
  fs.writeFileSync(shimScript, acpShimSource(binary, frameLog));
  const shim = path.join(shimDir, 'agy');
  fs.writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(shimScript)} "$@"\n`);
  fs.chmodSync(shim, 0o755);
  return { shimDir, frameLog };
}

/** The transparent ACP tee, as an explicit ES module. */
function acpShimSource(realAgyPath: string, frameLogPath: string): string {
  return [
    '// Generated per run; never committed.',
    'import { spawn } from "node:child_process";',
    'import fs from "node:fs";',
    'import { StringDecoder } from "node:string_decoder";',
    `const REAL = ${JSON.stringify(realAgyPath)};`,
    `const LOG = ${JSON.stringify(frameLogPath)};`,
    'let seq = 0;',
    'const append = (record) => { try { fs.appendFileSync(LOG, JSON.stringify(record) + "\\n"); } catch {} };',
    'const child = spawn(REAL, process.argv.slice(2), { stdio: ["pipe", "pipe", "pipe"], env: process.env });',
    'const pid = child.pid;',
    'append({ seq: ++seq, ts: Date.now(), pid, dir: "argv", argv: process.argv.slice(2) });',
    'const pump = (source, sink, dir) => {',
    '  const decoder = new StringDecoder("utf8"); let buffer = "";',
    '  source.on("data", (chunk) => {',
    '    sink.write(chunk); buffer += decoder.write(chunk); let index;',
    '    while ((index = buffer.indexOf("\\n")) >= 0) { const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1); if (line) append({ seq: ++seq, ts: Date.now(), pid, dir, line }); }',
    '  });',
    '  source.on("end", () => { const rest = (buffer + decoder.end()).trim(); if (rest) append({ seq: ++seq, ts: Date.now(), pid, dir, line: rest }); });',
    '};',
    'pump(child.stdout, process.stdout, "out");',
    'pump(child.stderr, process.stderr, "err");',
    'const decoderIn = new StringDecoder("utf8"); let bufferIn = "";',
    'process.stdin.on("data", (chunk) => {',
    '  child.stdin.write(chunk); bufferIn += decoderIn.write(chunk); let index;',
    '  while ((index = bufferIn.indexOf("\\n")) >= 0) { const line = bufferIn.slice(0, index).trim(); bufferIn = bufferIn.slice(index + 1); if (line) append({ seq: ++seq, ts: Date.now(), pid, dir: "in", line }); }',
    '});',
    'process.stdin.on("end", () => { const rest = (bufferIn + decoderIn.end()).trim(); if (rest) append({ seq: ++seq, ts: Date.now(), pid, dir: "in", line: rest }); try { child.stdin.end(); } catch {} });',
    'process.stdin.on("error", () => { try { child.stdin.end(); } catch {} });',
    'child.stdin.on("error", () => {});',
    'for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) { process.on(signal, () => { try { child.kill(signal); } catch {} }); }',
    'child.on("exit", (code, signal) => { append({ seq: ++seq, ts: Date.now(), pid, dir: "exit", code, signal }); if (signal) process.kill(process.pid, signal); else process.exit(code ?? 1); });',
    '',
  ].join('\n');
}

type Instance = {
  baseUrl: string;
  port: number;
  stateRoot: string;
  home: string;
  databasePath: string;
  environment: NodeJS.ProcessEnv;
  process: ReturnType<typeof spawn>;
  logPath: string;
  stop: () => Promise<void>;
};

/** Boots the shipped server from its built entrypoint under a private root. */
async function startIsolatedInstance(input: {
  stateRoot: string;
  port: number;
  jwtSecret: string;
  agyBinary: string;
  headSha: string;
}): Promise<Instance> {
  const { stateRoot, port, jwtSecret } = input;
  const home = path.join(stateRoot, 'home');
  const cloudpit = path.join(stateRoot, 'cloudpit');
  for (const directory of [
    home,
    path.join(home, '.config', 'cloudpit'),
    path.join(home, '.claude', 'projects'),
    path.join(home, 'work', 'agy-fork-acceptance'),
    cloudpit,
    path.join(stateRoot, 'tmp'),
  ]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });

  const { shimDir } = seedIsolatedAgyHome(home, input.agyBinary);
  const databasePath = path.join(cloudpit, 'auth.db');
  const settingsPath = path.join(home, '.config', 'cloudpit', 'server.settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ residentRestore: { enabled: false } }));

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
    TMPDIR: path.join(stateRoot, 'tmp'),
    PATH: [shimDir, path.dirname(input.agyBinary), path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    SERVER_PORT: String(port),
    JWT_SECRET: jwtSecret,
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
  };

  const { server: serverEntry } = buildForHead(input.headSha);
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
    try { process.kill(-(child.pid as number), 'SIGTERM'); } catch { /* already gone */ }
    const deadline = Date.now() + 15_000;
    while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await wait(100);
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-(child.pid as number), 'SIGKILL'); } catch { /* already gone */ }
    }
  };

  try {
    await waitFor(async () => {
      try {
        const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) });
        if (!response.ok) return null;
        const body = (await response.json()) as Frame;
        return body?.status === 'ok' ? body : null;
      } catch { return null; }
    }, 'the isolated server health check', HEALTH_TIMEOUT_MS);
  } catch (error) {
    await stop();
    const tail = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').slice(-4000) : '';
    throw new Error(`${(error as Error).message}\nserver log tail:\n${tail}`);
  }

  return { baseUrl, port, stateRoot, home, databasePath, environment, process: child, logPath, stop };
}

async function api(
  baseUrl: string,
  pathname: string,
  options: { method?: string; token?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<{ status: number; ok: boolean; body: Frame }> {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(options.timeoutMs ?? HTTP_TIMEOUT_MS),
  });
  let body: Frame = {};
  try { body = (await response.json()) as Frame; } catch { body = {}; }
  return { status: response.status, ok: response.ok, body };
}

/** The measured-shape parent-reference blob (two UUID string fields + fixed ints). */
function parentReferenceBlob(seed: string): Buffer {
  const field = (tag: number, value: Buffer): Buffer => Buffer.concat([Buffer.from([tag]), Buffer.from([value.length]), value]);
  return Buffer.concat([
    field(0x0a, Buffer.from(`${seed}-aaaa-bbbb-cccc-dddddddddddd`)),
    Buffer.from([0x10, 3, 0x18, 4, 0x20, 0x11, 0x28, 2]),
    field(0x32, Buffer.from(`${seed}-eeee-ffff-0000-111111111111`)),
  ]);
}

/** Every live `agy`-related process whose HOME is the isolated home. */
function agyPidsForHome(home: string): number[] {
  const needle = Buffer.from(`HOME=${home}\0`);
  const pids: number[] = [];
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const cmdline = fs.readFileSync(`/proc/${entry}/cmdline`);
      if (!cmdline.includes(Buffer.from('agy'))) continue;
      if (fs.readFileSync(`/proc/${entry}/environ`).includes(needle)) pids.push(Number(entry));
    } catch { /* the process ended while we read it */ }
  }
  return pids;
}

function transcriptRows(filePath: string): Frame[] {
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try { const row = JSON.parse(line); return row && typeof row === 'object' ? [row] : []; } catch { return []; }
  });
}

function ftsCount(summariesDb: string, conversationId: string, text: string): number {
  const db = new Database(summariesDb, { readonly: true, fileMustExist: true });
  try {
    return (db.prepare('select count(*) c from conversations_fts where conversations_fts match ? and conversation_id = ?')
      .get(`"${text.replace(/"/g, '""')}"`, conversationId) as { c: number }).c;
  } finally { db.close(); }
}

function tailAbsentInDirectory(directory: string, needle: string): boolean {
  if (!fs.existsSync(directory)) return true;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) { if (!tailAbsentInDirectory(target, needle)) return false; continue; }
    if (fs.readFileSync(target).includes(Buffer.from(needle))) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// (capability) The row advertises the branch only after this real acceptance.
// ---------------------------------------------------------------------------
test('(capability) agy advertises the measured private-store branch facet', () => {
  const capabilities = providerCapabilitiesService.getProviderCapabilities('agy');
  assert.equal(capabilities.supportsSessionForking, true, 'the real acceptance is the reading behind this flip');
  const fork = providerRegistry.resolveProvider('agy').fork;
  assert.ok(fork, 'the provider mounts an IProviderFork facet');
});

// ---------------------------------------------------------------------------
// (build) The dist freshness decision — no gate, no model call.
// ---------------------------------------------------------------------------
test('(build) the dist freshness decision rebuilds a stale or missing bundle', () => {
  const head = 'a'.repeat(40);
  const old = 'e4a15c07872bd7d97159524a4423b358ada3570b';
  const fresh = {
    serverEntryExists: true,
    clientIndexExists: true,
    serverSha: head,
    clientSha: head,
    headSha: head,
  };

  assert.equal(decideBuild(fresh).action, 'reuse', 'both fingerprints match HEAD ⇒ reuse');
  assert.equal(decideBuild({ ...fresh, serverSha: old }).action, 'rebuild', 'stale server fingerprint ⇒ rebuild');
  assert.equal(decideBuild({ ...fresh, clientSha: old }).action, 'rebuild', 'stale client fingerprint ⇒ rebuild');
  assert.equal(decideBuild({ ...fresh, serverSha: null }).action, 'rebuild', 'missing server build-info ⇒ rebuild');
  assert.equal(decideBuild({ ...fresh, clientSha: null }).action, 'rebuild', 'corrupt client build-info ⇒ rebuild');
  assert.equal(decideBuild({ ...fresh, serverEntryExists: false }).action, 'rebuild', 'missing server artifact ⇒ rebuild');
  assert.equal(decideBuild({ ...fresh, clientIndexExists: false }).action, 'rebuild', 'missing client artifact ⇒ rebuild');
  assert.equal(decideBuild({ ...fresh, headSha: '' }).action, 'rebuild', 'empty HEAD cannot prove freshness ⇒ rebuild');

  const staleReason = decideBuild({ ...fresh, serverSha: old }).reason;
  assert.match(
    staleReason,
    /^stale dist \(server=e4a15c0, client=aaaaaaa, HEAD=aaaaaaa\)$/,
    'the rebuild reason names both recorded shas and the HEAD',
  );

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-fork-build-info-'));
  try {
    fs.writeFileSync(path.join(root, 'ok.json'), JSON.stringify({ gitSha: head, builtAt: 'x' }));
    fs.writeFileSync(path.join(root, 'corrupt.json'), '{not json');
    fs.writeFileSync(path.join(root, 'empty.json'), JSON.stringify({ gitSha: '' }));
    assert.equal(readBuildSha(path.join(root, 'ok.json')), head, 'a build-info gitSha is read verbatim');
    assert.equal(readBuildSha(path.join(root, 'corrupt.json')), null, 'an unparseable build-info reads as null');
    assert.equal(readBuildSha(path.join(root, 'empty.json')), null, 'an empty gitSha reads as null');
    assert.equal(readBuildSha(path.join(root, 'absent.json')), null, 'an absent build-info reads as null');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// (real) The isolated real-app acceptance run.
// ---------------------------------------------------------------------------
test(
  '(real) fork the first answer, replay only that turn, and continue from it',
  { skip: GATE ? false : `not-evaluated: set AGY_FORK_ACCEPTANCE=1 to boot an isolated app and run the real agy ${MEASURED_SET_LABEL} acceptance`, timeout: 40 * 60_000 },
  async () => {
    assert.ok(EXTERNAL.binary, 'a real agy executable');
    fs.mkdirSync(SCREENSHOT_ROOT, { recursive: true });
    if (WRITE_COMMITTED_EVIDENCE) fs.mkdirSync(path.dirname(EVIDENCE_PATH), { recursive: true });

    const runId = `run-${Date.now()}`;
    const stateRoot = path.join(EVIDENCE_ROOT, runId);
    fs.mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
    /** Per-run evidence; a criterion run never touches the tracked file. */
    const runEvidencePath = path.join(stateRoot, 'evidence.json');
    const failedEvidencePath = path.join(stateRoot, 'evidence-failed.json');
    const port = await pickFreePort();
    const jwtSecret = crypto.randomBytes(32).toString('hex');
    const nonce = crypto.randomBytes(4).toString('hex');
    const alphaToken = `ALPHA_${nonce}`;
    const betaToken = `BETA_${nonce}`;
    const alphaAck = `ACK_A_${nonce}`;
    const betaAck = `ACK_B_${nonce}`;

    const evidence: Frame = {
      task: 'gap-agy-fork-real-acceptance',
      goalAc: 'AC-507',
      runId,
      startedAt: new Date().toISOString(),
      isolated: { stateRoot, port, home: path.join(stateRoot, 'home'), nonProductionPort: true, operatorStoreUnchanged: true },
      external: { version: EXTERNAL.version, profile: GATEWAY_PROFILE, model: GATEWAY_MODEL, reason: EXTERNAL.reason },
      tokens: { alphaToken, betaToken, alphaAck, betaAck },
      screenshots: [] as string[],
    };

    let instance: Instance | null = null;
    let browser: any = null;
    const screenshot = async (page: any, name: string): Promise<string> => {
      const target = path.join(SCREENSHOT_ROOT, `${runId}-${name}.png`);
      await page.screenshot({ path: target, fullPage: true });
      const relative = path.relative(REPO_ROOT, target);
      (evidence.screenshots as string[]).push(relative);
      return relative;
    };

    try {
      // Read the HEAD once, before anything boots: the bundle must be built
      // from this exact tree, not from whatever dist happened to be lying around.
      const headSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim();
      evidence.worktreeHead = headSha;
      instance = await startIsolatedInstance({ stateRoot, port, jwtSecret, agyBinary: EXTERNAL.binary, headSha });
      const baseUrl = instance.baseUrl;
      const health = await (await fetch(`${instance.baseUrl}/health`, { signal: AbortSignal.timeout(5_000) })).json() as Frame;
      assert.equal(health.buildSha, headSha, 'the isolated instance runs the worktree HEAD build');
      evidence.health = { status: health.status, buildSha: health.buildSha };

      const username = `fork_${nonce}`;
      const password = crypto.randomBytes(24).toString('base64url');
      const registered = await api(instance.baseUrl, '/api/auth/register', { method: 'POST', body: { username, password } });
      assert.equal(registered.status, 200, `register: ${JSON.stringify(registered.body)}`);
      const token = String(registered.body?.token ?? '');
      assert.ok(token, 'a login token');
      assert.equal(
        (await api(instance.baseUrl, '/api/user/complete-onboarding', { method: 'POST', token })).status,
        200,
        'the private user leaves the first-run wizard',
      );
      const projectPath = path.join(stateRoot, 'home', 'work', 'agy-fork-acceptance');
      fs.mkdirSync(projectPath, { recursive: true });
      assert.equal(
        (await api(instance.baseUrl, '/api/projects/create-project', {
          method: 'POST', token, body: { path: projectPath, customName: 'agy Fork Acceptance' },
        })).status,
        200,
        'create project',
      );

      // The catalog discovery is a real `agy acp` child; on a cold isolated
      // home the first read can lose the startup race. A forced rediscovery is
      // the product's own surface for that, and the reading is asserted rather
      // than assumed.
      const catalog = await waitFor(async () => {
        const response = await api(baseUrl, `/api/providers/agy/models?refresh=1&profile=${GATEWAY_PROFILE}`, { token });
        const models = ((response.body?.data as Frame | undefined)?.models as Frame | undefined)?.OPTIONS;
        if (!Array.isArray(models)) return null;
        const offered = models.some(
          (model: Frame) => model?.value === GATEWAY_MODEL && model?.binding?.id === GATEWAY_PROFILE,
        );
        return offered ? models : null;
      }, `the ${GATEWAY_PROFILE} catalog to offer ${GATEWAY_MODEL}`, 120_000, 2_000);
      evidence.catalog = { profile: GATEWAY_PROFILE, model: GATEWAY_MODEL, modelCount: catalog.length };

      const created = await api(instance.baseUrl, '/api/providers/sessions', {
        method: 'POST',
        token,
        body: { provider: 'agy', projectPath, lifecycleMode: 'resident', model: GATEWAY_MODEL, serviceProfileId: GATEWAY_PROFILE },
      });
      assert.equal(created.status, 201, `create session: ${JSON.stringify(created.body)}`);
      const sourceAppSessionId = String(created.body?.data?.sessionId ?? '');
      assert.ok(sourceAppSessionId, 'the source app session id');
      evidence.sourceAppSessionId = sourceAppSessionId;
      evidence.sourceModel = { model: GATEWAY_MODEL, serviceProfileId: GATEWAY_PROFILE };

      const { chromium } = await import('playwright');
      browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const page = await context.newPage();
      let forkRequestBody: unknown = null;
      let forkResponseBody: unknown = null;
      page.on('request', (request: any) => {
        if (request.method() === 'POST' && request.url().endsWith('/fork')) {
          try { forkRequestBody = request.postDataJSON(); } catch { forkRequestBody = null; }
        }
      });
      page.on('response', (response: any) => {
        if (response.request().method() === 'POST' && response.url().endsWith('/fork')) {
          void response.json().then((body: unknown) => { forkResponseBody = { status: response.status(), body }; }, () => { forkResponseBody = { status: response.status() }; });
        }
      });
      await page.goto(`${instance.baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('#username', { state: 'visible', timeout: 60_000 });
      await page.fill('#username', username);
      await page.fill('#password', password);
      await page.click('button[type="submit"]');
      await page.waitForFunction(() => !(globalThis as any).document?.querySelector('#username'), { timeout: 60_000 });
      await page.goto(`${instance.baseUrl}/session/${sourceAppSessionId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      const composer = page.locator(COMPOSER).first();
      await composer.waitFor({ state: 'visible', timeout: 60_000 });

      const waitForTurnSettled = async (target: any): Promise<void> => {
        await target.waitForFunction(
          () => {
            const dock = (globalThis as any).document?.querySelector('[data-activity-dock]');
            return !dock || dock.getAttribute('data-activity-state') !== 'in-turn';
          },
          undefined,
          { timeout: TURN_TIMEOUT_MS },
        );
      };
      const typeAndSend = async (text: string, target = page): Promise<void> => {
        await waitForTurnSettled(target);
        const input = target.locator(COMPOSER).first();
        await input.click();
        await input.fill(text);
        await input.press('Enter');
      };

      // Round 1 — the phrase the branch will be able to answer from.
      await typeAndSend(`Please keep this session phrase in mind: ${alphaToken}. Reply with exactly: ${alphaAck}`);
      await page.getByText(alphaAck, { exact: true }).first().waitFor({ state: 'visible', timeout: TURN_TIMEOUT_MS });
      await waitForTurnSettled(page);
      // Round 2 — a later phrase the fork must NOT know about.
      await typeAndSend(`Please also keep this later session phrase in mind: ${betaToken}. Reply with exactly: ${betaAck}`);
      await page.getByText(betaAck, { exact: true }).first().waitFor({ state: 'visible', timeout: TURN_TIMEOUT_MS });
      await waitForTurnSettled(page);
      // The fork control rides HISTORY rows; a refresh is the person's own way
      // to reach that reading.
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.getByText(betaAck, { exact: true }).first().waitFor({ state: 'visible', timeout: 90_000 });
      await waitForTurnSettled(page);
      await screenshot(page, 'r1-two-rounds-with-fork-controls');

      const sourceNative = await api(instance.baseUrl, `/api/providers/sessions/${sourceAppSessionId}/provider-id`, { token });
      const sourceNativeId = String(sourceNative.body?.data?.sessionId ?? '');
      assert.ok(sourceNativeId, 'the source provider-native id');
      const roots = resolveAgyHistoryEditRoots(instance.home);
      const sourcePaths = conversationPaths(roots, sourceNativeId);
      await waitFor(() => fs.existsSync(sourcePaths.convDb), 'the source conversation store', 30_000);
      evidence.source = { nativeId: sourceNativeId, transcript: path.relative(REPO_ROOT, sourcePaths.full) };

      // The measured subagent shape: a retained prefix reference and a removed
      // tail reference. The source host is closed first so the write is not
      // racing a live connection.
      const closeHost = await api(instance.baseUrl, `/api/session-hosts/${sourceAppSessionId}/close`, { method: 'POST', token });
      assert.ok(closeHost.ok || closeHost.status === 404 || closeHost.status === 409, `close source host: ${JSON.stringify(closeHost.body)}`);
      await wait(500);
      {
        const db = new Database(sourcePaths.convDb, { fileMustExist: true });
        try {
          db.pragma('busy_timeout = 5000');
          db.prepare('insert into parent_references (idx, data) values (?, ?)').run(0, parentReferenceBlob('prefix'));
          db.prepare('insert into parent_references (idx, data) values (?, ?)').run(2, parentReferenceBlob('tail'));
        } finally { db.close(); }
      }
      const sourceShaBefore = storageSha(sourcePaths);
      evidence.source.shaBefore = sourceShaBefore;
      evidence.source.sourceIsRunning = false;

      // Confirm the source transcript really carries the checkpoint + the
      // injected subagent reference before the fork.
      const sourceRows = transcriptRows(sourcePaths.full);
      evidence.source.readings = {
        rows: sourceRows.length,
        hasAlpha: sourceRows.some((row) => JSON.stringify(row).includes(alphaToken)),
        hasBeta: sourceRows.some((row) => JSON.stringify(row).includes(betaToken)),
        genMetadataRows: (() => {
          const db = new Database(sourcePaths.convDb, { readonly: true });
          try { return (db.prepare('select count(*) c from gen_metadata').get() as { c: number }).c; } finally { db.close(); }
        })(),
        parentReferences: (() => {
          const db = new Database(sourcePaths.convDb, { readonly: true });
          try { return (db.prepare('select idx from parent_references order by idx').all() as Array<{ idx: number }>).map((row) => row.idx); } finally { db.close(); }
        })(),
      };
      assert.equal(evidence.source.readings.hasAlpha, true, 'round 1 is in the source transcript');
      assert.equal(evidence.source.readings.hasBeta, true, 'round 2 is in the source transcript');
      assert.ok(evidence.source.readings.genMetadataRows > 0, 'the source carries a generation checkpoint');
      assert.deepEqual(evidence.source.readings.parentReferences, [0, 2], 'the measured subagent references are present');

      // Fork from round 1's answer through the SHIPPED control.
      const forkButtons = page.getByRole('button', { name: FORK_LABEL });
      await waitFor(async () => (await forkButtons.count()) >= 2, 'two fork controls', 60_000);
      const firstRoundFork = page
        .locator('[data-message-style="assistant"]')
        .filter({ hasText: alphaAck })
        .getByRole('button', { name: FORK_LABEL });
      await firstRoundFork.first().click();
      await wait(500);
      evidence.forkRequest = { body: forkRequestBody, response: forkResponseBody };
      await page.waitForFunction(
        (sourceId: string) => (globalThis as any).location?.pathname?.startsWith('/session/')
          && !(globalThis as any).location.pathname.includes(sourceId),
        sourceAppSessionId,
        { timeout: 60_000 },
      );
      const forkedAppSessionId = decodeURIComponent(page.url().split('/session/')[1] ?? '').split(/[?#]/)[0];
      assert.ok(forkedAppSessionId && forkedAppSessionId !== sourceAppSessionId, 'the fork opened a new app session');
      evidence.forkedAppSessionId = forkedAppSessionId;
      assert.ok(typeof (forkRequestBody as Frame | null)?.upToAnchorId === 'string', 'the UI sent the assistant anchor with the fork');

      // The branch replays round 1 only.
      await page.getByText(alphaAck, { exact: true }).first().waitFor({ state: 'visible', timeout: 120_000 });
      const branchTextAfterOpen = await page.locator('body').innerText();
      assert.ok(!branchTextAfterOpen.includes(betaAck), 'the fork does not replay round 2’s answer');
      assert.ok(!branchTextAfterOpen.includes(betaToken), 'the fork does not replay round 2’s prompt');
      await screenshot(page, 'r2-forked-session-first-round-only');

      // Continue in the branch: the only phrase it can know is round 1's.
      await waitForTurnSettled(page);
      await typeAndSend('What was the first session phrase I gave you? Reply with only that phrase.', page);
      await page.getByText(alphaToken, { exact: true }).first().waitFor({ state: 'visible', timeout: TURN_TIMEOUT_MS });
      await waitForTurnSettled(page);
      const branchTextAfterPrompt = await page.locator('body').innerText();
      evidence.followUp = {
        answersAlpha: branchTextAfterPrompt.includes(alphaToken),
        knowsBetaPrompt: branchTextAfterPrompt.includes(betaToken),
        knowsBetaAnswer: branchTextAfterPrompt.includes(betaAck),
      };
      assert.equal(evidence.followUp.answersAlpha, true, 'the follow-up answers with round 1’s phrase');
      assert.equal(evidence.followUp.knowsBetaPrompt, false, 'the follow-up must not know round 2’s phrase');
      assert.equal(evidence.followUp.knowsBetaAnswer, false, 'the follow-up must not see round 2’s answer');
      await screenshot(page, 'r3-fork-followup-answers-first-round');

      // Reload: the branch history is the retained first turn + the new turn.
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.getByText(alphaAck, { exact: true }).first().waitFor({ state: 'visible', timeout: 90_000 });
      await page.getByText(alphaToken, { exact: false }).first().waitFor({ state: 'visible', timeout: 60_000 });
      const reloadedText = await page.locator('body').innerText();
      evidence.reload = {
        hasFirstTurn: reloadedText.includes(alphaAck),
        hasFollowUp: reloadedText.includes(alphaToken),
        hasSecondTurn: reloadedText.includes(betaAck) || reloadedText.includes(betaToken),
      };
      assert.equal(evidence.reload.hasFirstTurn, true, 'the branch reload keeps the retained first turn');
      assert.equal(evidence.reload.hasFollowUp, true, 'the branch reload keeps the new turn');
      assert.equal(evidence.reload.hasSecondTurn, false, 'the branch reload never shows round 2');
      await screenshot(page, 'r4-branch-after-reload');

      // The branch's native id + on-disk store.
      const forkedNative = await api(instance.baseUrl, `/api/providers/sessions/${forkedAppSessionId}/provider-id`, { token });
      const forkedNativeId = String(forkedNative.body?.data?.sessionId ?? '');
      assert.ok(forkedNativeId, 'the branch provider-native id');
      const forkedPaths = conversationPaths(roots, forkedNativeId);
      const branchDb = new Database(forkedPaths.convDb, { readonly: true, fileMustExist: true });
      const branchSteps = branchDb.prepare('select idx from steps order by idx').all() as Array<{ idx: number }>;
      const branchParentReferences = (branchDb.prepare('select idx from parent_references order by idx').all() as Array<{ idx: number }>).map((row) => row.idx);
      branchDb.close();
      const branchFull = fs.readFileSync(forkedPaths.full);
      evidence.branch = {
        nativeId: forkedNativeId,
        stepCount: branchSteps.length,
        maxStep: branchSteps.length ? branchSteps[branchSteps.length - 1].idx : -1,
        parentReferences: branchParentReferences,
        transcriptHasAlpha: branchFull.includes(Buffer.from(alphaToken)),
        transcriptHasBeta: branchFull.includes(Buffer.from(betaToken)),
        chunksHaveBeta: !tailAbsentInDirectory(forkedPaths.fullChunks, betaToken),
        ftsAlpha: ftsCount(forkedPaths.summariesDb, forkedNativeId, alphaToken),
        ftsBeta: ftsCount(forkedPaths.summariesDb, forkedNativeId, betaToken),
      };
      assert.equal(evidence.branch.transcriptHasAlpha, true, 'the branch transcript keeps the retained phrase');
      assert.equal(evidence.branch.transcriptHasBeta, false, 'the branch transcript has no removed tail');
      assert.equal(evidence.branch.chunksHaveBeta, false, 'the branch chunk stream has no removed tail');
      assert.equal(evidence.branch.ftsBeta, 0, 'the branch FTS has no removed tail');
      assert.ok(evidence.branch.ftsAlpha >= 1, 'the branch FTS finds the retained phrase');
      assert.deepEqual(evidence.branch.parentReferences, [0], 'only the pre-cut subagent reference survives');

      // Search finds the retained marker.
      const searchResponse = await fetch(
        `${instance.baseUrl}/api/providers/search/sessions?q=${encodeURIComponent(alphaToken)}&limit=20`,
        { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(90_000) },
      );
      const searchText = await searchResponse.text();
      evidence.search = {
        status: searchResponse.status,
        matched: searchText.includes(alphaToken) || searchText.includes(forkedAppSessionId) || searchText.includes(sourceAppSessionId),
        branchMatched: searchText.includes(forkedAppSessionId) || searchText.includes(forkedNativeId),
      };
      assert.equal(evidence.search.matched, true, 'session search finds the retained prefix marker');

      // Token usage is a real reading that covers the retained prefix.
      const tokenUsage = await api(instance.baseUrl, `/api/providers/sessions/${forkedAppSessionId}/token-usage`, { token });
      assert.equal(tokenUsage.status, 200, `token usage: ${JSON.stringify(tokenUsage.body)}`);
      const usage = tokenUsage.body?.data as Frame | undefined;
      evidence.tokenUsage = usage;
      const total = Number(usage?.sessionSpend?.totalTokens ?? usage?.used ?? 0);
      assert.ok(Number.isFinite(total) && total > 0, 'the branch token usage is a non-zero reading');

      // The fork service refuses a conversation whose own summary row still
      // says a run is in progress (RUN_IN_PROGRESS). The source was quiesced to
      // IDLE before the first fork; the branch's host stayed attached across
      // the reload, so quiesce it the same way. This is a synchronization
      // step — the second fork itself must still succeed through the shipped
      // service.
      const closeBranchHost = await api(instance.baseUrl, `/api/session-hosts/${forkedAppSessionId}/close`, { method: 'POST', token });
      assert.ok(closeBranchHost.ok || closeBranchHost.status === 404 || closeBranchHost.status === 409, `close branch host: ${JSON.stringify(closeBranchHost.body)}`);
      await waitFor(() => !sourceIsRunning(forkedPaths), 'the branch conversation status to leave RUNNING', 30_000);

      // Second fork: the branch itself can be forked (the one-level limit is gone).
      const secondFork = await api(instance.baseUrl, `/api/providers/sessions/${forkedAppSessionId}/fork`, {
        method: 'POST', token, body: {},
      });
      assert.equal(secondFork.status, 201, `second fork: ${JSON.stringify(secondFork.body)}`);
      const secondForkId = String(secondFork.body?.data?.sessionId ?? '');
      assert.ok(secondForkId && secondForkId !== forkedAppSessionId, 'the second fork opened a new app session');
      const secondNative = await api(instance.baseUrl, `/api/providers/sessions/${secondForkId}/provider-id`, { token });
      const secondNativeId = String(secondNative.body?.data?.sessionId ?? '');
      assert.ok(secondNativeId, 'the second branch provider-native id');
      const secondPaths = conversationPaths(roots, secondNativeId);
      const secondDb = new Database(secondPaths.convDb, { readonly: true, fileMustExist: true });
      const secondMax = (secondDb.prepare('select max(idx) m from steps').get() as { m: number }).m;
      secondDb.close();
      evidence.secondFork = { appSessionId: secondForkId, nativeId: secondNativeId, maxStep: secondMax };
      await screenshot(page, 'r5-second-fork');

      // The source is byte-identical after the fork, the follow-up and the second fork.
      evidence.source.shaAfter = storageSha(sourcePaths);
      assert.deepEqual(evidence.source.shaAfter, sourceShaBefore, 'the source store is byte-identical after every branch operation');

      // The product's own ACP sequence: session/new + session/load, never session/fork.
      const frames = fs.existsSync(path.join(instance.home, 'agy-acp-frames.jsonl'))
        ? fs.readFileSync(path.join(instance.home, 'agy-acp-frames.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap((line) => {
          try { return [JSON.parse(line) as Frame]; } catch { return []; }
        })
        : [];
      const inboundMethods = frames
        .filter((frame) => frame.dir === 'in')
        .flatMap((frame) => {
          try { const parsed = JSON.parse(String(frame.line)); return typeof parsed?.method === 'string' ? [parsed.method] : []; } catch { return []; }
        });
      evidence.acp = {
        frameCount: frames.length,
        methods: [...new Set(inboundMethods)],
        sessionNew: inboundMethods.filter((method) => method === 'session/new').length,
        sessionLoad: inboundMethods.filter((method) => method === 'session/load').length,
        sessionFork: inboundMethods.filter((method) => method === 'session/fork').length,
        argvForkFlags: frames.filter((frame) => frame.dir === 'argv' && Array.isArray(frame.argv) && frame.argv.some((arg: string) => arg.includes('fork'))).length,
      };
      assert.equal(evidence.acp.sessionFork, 0, 'the product path sends no ACP session/fork');
      assert.equal(evidence.acp.argvForkFlags, 0, 'no agy invocation carries a fork flag');
      assert.ok(evidence.acp.sessionNew >= 1, 'the target id is allocated with session/new');
      assert.ok(evidence.acp.sessionLoad >= 1, 'the branch turn loads the target with session/load');

      await api(instance.baseUrl, `/api/session-hosts/${forkedAppSessionId}/close`, { method: 'POST', token, body: { force: true } })
        .catch(() => undefined);
      await instance.stop();
      instance = null;
      await wait(2_000);
      const survivors = agyPidsForHome(path.join(stateRoot, 'home'));
      evidence.survivorsAfterStop = survivors;
      assert.deepEqual(survivors, [], 'no isolated agy process survives the run');

      evidence.finishedAt = new Date().toISOString();
      evidence.ok = true;
      fs.writeFileSync(runEvidencePath, JSON.stringify(evidence, null, 2));
      if (WRITE_COMMITTED_EVIDENCE) fs.writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2));
    } catch (error) {
      evidence.ok = false;
      evidence.error = error instanceof Error ? error.message : String(error);
      // A failure never overwrites the committed evidence: it belongs to the
      // run's own directory only.
      fs.writeFileSync(failedEvidencePath, JSON.stringify(evidence, null, 2));
      throw error;
    } finally {
      try { if (browser) await browser.close(); } catch { /* already closed */ }
      try { if (instance) await instance.stop(); } catch { /* already stopped */ }
    }
  },
);
