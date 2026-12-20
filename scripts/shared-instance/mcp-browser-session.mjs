#!/usr/bin/env node
// @ts-nocheck -- this runner drives the SHIPPED server composition through tsx, so the
// graph it loads is the server's TypeScript. Typing that graph here would re-derive the
// signatures in JSDoc without adding a reading; behaviour is pinned by
// server/modules/auth/tests/shared-instance-browser-session.test.ts and the evidence
// artifact this file itself checks.
/**
 * mcp-browser-session.mjs — isolated headless MCP browser acceptance for the
 * shared-instance browser-session handoff (gap-shared-instance-headless-browser-session).
 *
 * Modes
 *   --acceptance [--out <artifact>] [--mcp-js <playwright-mcp cli.js>] [--node-probes]
 *     Builds the SHIPPED composition over a throwaway SQLite DB (REST wiring,
 *     seeded test session, page shell and the shipped WebSocket composition),
 *     provisions Reader/Writer/Owner fixtures in that DB only, mints one-time
 *     grants from each role's own authenticated session, writes each ticket to a
 *     private 0600 file, exchanges it, and drives a fresh ISOLATED Playwright MCP
 *     process over stdio. Writes a redacted artifact.
 *
 *   --check-evidence <artifact>
 *     Validates the artifact: the MCP handshake names Playwright and a real
 *     browser tool ran; the page, identity, role matrix, WebSocket handshake and
 *     grant lifecycle readings are present; NOTHING secret-shaped or
 *     user-specific is in it. Exit 0 only when every reading holds.
 *
 * The ticket is never passed in argv, a URL, the environment, MCP tool arguments
 * or stdout: the runner reads the 0600 file, exchanges it itself, and puts only
 * the resulting HttpOnly cookie (plus the tab's CSRF copy) into the throwaway
 * browser profile's storage state. The profile, storage state and ticket files
 * are deleted with the temp root at the end.
 *
 * Usage:
 *   node --import tsx scripts/shared-instance/mcp-browser-session.mjs --acceptance \
 *     --out docs/evidence/shared-instance-headless-browser-session/latest.json
 *   node scripts/shared-instance/mcp-browser-session.mjs --check-evidence <artifact>
 */

import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT_PATH), '../..');
const SESSION_ID = 'hbs-seeded-test-session';
const PASSWORD = 'hbs-throwaway-password';
const SESSION_COOKIE = 'cp_shared_session';
const CSRF_STORAGE_KEY = 'cp_shared_csrf';
const TICKET_COOKIE_LIKE_HEADER = 'x-browser-session-ticket';

const FORBIDDEN_KEY = /ticket|password|csrf|cookie|authorization|secret|jwt|token/i;
const SECRET_VALUE = [
  /cp_shared_session=/,
  /x-csrf-token/i,
  /x-browser-session-ticket/i,
  /Bearer\s+[A-Za-z0-9._-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /\$2[aby]\$\d\d\$[./A-Za-z0-9]{20,}/,
];

/** @param {string} line */
function say(line) {
  process.stdout.write(`mcp-browser-session: ${line}\n`);
}

/** @param {string} message */
function fail(message) {
  process.stderr.write(`mcp-browser-session: ${message}\n`);
}

function usage(message) {
  if (message) fail(message);
  process.stderr.write(
    'usage: node scripts/shared-instance/mcp-browser-session.mjs '
    + '--acceptance [--out <artifact>] [--mcp-js <cli.js>] [--node-probes]\n'
    + '       node scripts/shared-instance/mcp-browser-session.mjs --check-evidence <artifact>\n',
  );
  process.exit(2);
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const options = { mode: null, out: null, mcpJs: null, nodeProbes: false, evidence: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--acceptance' || arg === '--run') options.mode = 'acceptance';
    else if (arg === '--check-evidence') {
      options.mode = 'check';
      options.evidence = argv[++index];
      if (!options.evidence) usage('--check-evidence needs a path');
    } else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--mcp-js') options.mcpJs = argv[++index];
    else if (arg === '--node-probes') options.nodeProbes = true;
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(readFileSync(SCRIPT_PATH, 'utf8'));
      process.exit(0);
    } else usage(`unknown argument ${arg}`);
  }
  if (options.mode === null) usage('one mode is required');
  return options;
}

// ───────────────────────────── evidence validation ─────────────────────────────

/**
 * Rejects a key or string that could carry a credential. Applied recursively, so a
 * field added later cannot smuggle a secret into the committed artifact.
 * @param {unknown} value @param {string[]} errors @param {string} where
 */
function scanSecrets(value, errors, where) {
  if (typeof value === 'string') {
    for (const pattern of SECRET_VALUE) {
      if (pattern.test(value)) errors.push(`${where}: secret-shaped value (${pattern.source})`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => scanSecrets(entry, errors, `${where}[${index}]`));
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_KEY.test(key)) errors.push(`${where}.${key}: forbidden key name`);
    scanSecrets(entry, errors, `${where}.${key}`);
  }
}

/** @param {unknown} value @param {string} type */
function isObject(value, type) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && (type === undefined || true);
}

/** @param {any[]} list @param {(entry:any)=>boolean} predicate */
function everyEntry(list, predicate) {
  return Array.isArray(list) && list.length > 0 && list.every(predicate);
}

/**
 * The artifact's acceptance contract. Returns the list of violations; empty is ok.
 * @param {any} artifact
 * @returns {string[]}
 */
export function checkEvidence(artifact) {
  const errors = [];
  if (!isObject(artifact)) return ['artifact: not an object'];
  if (artifact.schemaVersion !== 1) errors.push('schemaVersion: must be 1');
  if (artifact.task !== 'gap-shared-instance-headless-browser-session') errors.push('task: wrong id');
  if (artifact.probe !== 'isolated-headless-mcp') errors.push('probe: must be isolated-headless-mcp');
  if (typeof artifact.buildSha !== 'string' || !/^[0-9a-f]{7,40}$/.test(artifact.buildSha)) errors.push('buildSha: must be a commit sha');
  if (artifact.database?.throwaway !== true) errors.push('database.throwaway: must be true');
  if (artifact.database?.productionData !== false) errors.push('database.productionData: must be false');

  const mcp = artifact.mcp;
  if (!isObject(mcp)) errors.push('mcp: missing');
  else {
    if (!/playwright/i.test(String(mcp.serverName ?? ''))) errors.push('mcp.serverName: must identify Playwright');
    if (mcp.transport !== 'stdio') errors.push('mcp.transport: must be stdio');
    if (!Array.isArray(mcp.toolNames) || !mcp.toolNames.includes('browser_navigate') || !mcp.toolNames.includes('browser_evaluate')) {
      errors.push('mcp.toolNames: must include browser_navigate and browser_evaluate');
    }
    if (!everyEntry(mcp.calls, (call) => call?.ok === true)) errors.push('mcp.calls: every call must have succeeded');
    const named = new Set((mcp.calls ?? []).map((call) => call?.name));
    for (const name of ['initialize', 'tools/list', 'browser_navigate', 'browser_evaluate']) {
      if (!named.has(name)) errors.push(`mcp.calls: missing ${name}`);
    }
  }

  const session = artifact.session;
  if (!isObject(session) || !/^\/session\/[A-Za-z0-9_-]+$/.test(String(session?.path ?? ''))) {
    errors.push('session.path: must name the seeded /session/<id>');
  } else if (session.status !== 200) errors.push('session.status: must be 200');

  const roles = artifact.roles;
  if (!Array.isArray(roles) || roles.length !== 3) errors.push('roles: exactly Reader, Writer and Owner are required');
  else {
    const byRole = new Map(roles.map((entry) => [entry?.role, entry]));
    for (const role of ['reader', 'writer', 'owner']) {
      const entry = byRole.get(role);
      if (!isObject(entry)) {
        errors.push(`roles: missing ${role}`);
        continue;
      }
      if (entry.identity?.path !== '/api/shared-instance/session' || entry.identity?.status !== 200 || entry.identity?.role !== role) {
        errors.push(`roles.${role}.identity: must report the issuing role with 200`);
      }
      if (entry.ws?.path !== '/ws' || entry.ws?.status !== 101 || entry.ws?.opened !== true || entry.ws?.query !== 'none') {
        errors.push(`roles.${role}.ws: must upgrade 101 with the HttpOnly cookie and no credential in the URL`);
      }
      if (!Array.isArray(entry.reads) || !entry.reads.some((read) => read?.path === '/api/projects' && read?.status === 200)) {
        errors.push(`roles.${role}.reads: must include a 200 /api/projects read`);
      }
      const writes = new Map((entry.writes ?? []).map((write) => [write?.path, write]));
      const ownerPage = entry.ownerPage?.status;
      if (role === 'reader') {
        if (writes.get('/api/projects/create-project')?.status !== 403) errors.push('roles.reader.writes: project write must be refused 403');
        if (writes.get('/api/projects/create-project')?.reachedHandler !== false) errors.push('roles.reader.writes: refusal must not reach its handler');
        if (writes.get('/api/user/drafts')?.status !== 403) errors.push('roles.reader.writes: draft write must be refused 403');
        if (ownerPage !== 403) errors.push('roles.reader.ownerPage: must be refused 403');
      }
      if (role === 'writer') {
        if (writes.get('/api/projects/create-project')?.status !== 200) errors.push('roles.writer.writes: permitted project write must succeed');
        if (writes.get('/api/user/drafts')?.status !== 200) errors.push('roles.writer.writes: permitted draft write must succeed');
        if (ownerPage !== 403) errors.push('roles.writer.ownerPage: must be refused 403');
      }
      if (role === 'owner') {
        if (ownerPage !== 200) errors.push('roles.owner.ownerPage: must be allowed 200');
      }
      if (role === 'reader' && entry.ws?.frameCode !== 'AUTHORIZATION_DENIED') errors.push('roles.reader.ws: a Reader write frame must be denied');
    }

    const reader = byRole.get('reader');
    if (reader?.afterStatusChange?.readStatus !== 401) errors.push('roles.reader.afterStatusChange: read must be 401');
    if (reader?.afterStatusChange?.wsOpened !== false) errors.push('roles.reader.afterStatusChange: upgrade must fail');
    const writer = byRole.get('writer');
    if (writer?.afterRoleChange?.writeStatus !== 403) errors.push('roles.writer.afterRoleChange: write must be 403');
    if (writer?.afterRoleChange?.wsFrameCode !== 'AUTHORIZATION_DENIED') errors.push('roles.writer.afterRoleChange: WS write frame must be denied');
  }

  const grants = artifact.grants;
  if (!isObject(grants)) errors.push('grants: missing');
  else {
    if (!(typeof grants.expiresWithinMs === 'number' && grants.expiresWithinMs > 0 && grants.expiresWithinMs <= 15 * 60 * 1000)) {
      errors.push('grants.expiresWithinMs: must be within fifteen minutes');
    }
    if (grants.replayStatus !== 401) errors.push('grants.replayStatus: a replayed ticket must be 401');
    if (grants.revokedStatus !== 401) errors.push('grants.revokedStatus: a revoked ticket must be 401');
    if (grants.expiredRefused !== true) errors.push('grants.expiredRefused: an expired ticket must refuse');
    if (grants.crossUserRevoke !== false) errors.push('grants.crossUserRevoke: another user must not revoke the grant');
  }

  const invariants = artifact.invariants;
  if (!isObject(invariants)) errors.push('invariants: missing');
  else {
    if (invariants.deniedWritesReachedHandlers !== 0) errors.push('invariants.deniedWritesReachedHandlers: must be 0');
    if (invariants.foreignAccountsUnchanged !== true) errors.push('invariants.foreignAccountsUnchanged: must be true');
    if (invariants.foreignSessionUnchanged !== true) errors.push('invariants.foreignSessionUnchanged: must be true');
  }
  if (artifact.nodeProbes?.directSharedSessionWsOpened !== true) errors.push('nodeProbes.directSharedSessionWsOpened: direct cookie WS must still upgrade');
  if (artifact.privateGrantFile?.mode !== '0600' || artifact.privateGrantFile?.deleted !== true) errors.push('privateGrantFile: must be a deleted 0600 file');

  scanSecrets(artifact, errors, 'artifact');
  return errors;
}

function checkEvidenceFile(file) {
  let artifact;
  try {
    artifact = JSON.parse(readFileSync(path.resolve(file), 'utf8'));
  } catch (error) {
    fail(`cannot read evidence ${file}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const errors = checkEvidence(artifact);
  if (errors.length > 0) {
    for (const error of errors) fail(error);
    process.exit(1);
  }
  const media = artifact.media ?? null;
  say(`evidence ok: mcp=${artifact.mcp.serverName} roles=${artifact.roles.length} ws=101 session=${artifact.session.path}${media ? ` media=${media}` : ''}`);
  process.exit(0);
}

// ─────────────────────────────── shipped harness ───────────────────────────────

/** @param {string} relative */
function load(relative) {
  return import(pathToFileURL(path.join(ROOT, relative)).href);
}

function gitHead() {
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

/** Resolves a chromium executable from the Playwright cache. */
export function findChromium() {
  const cache = path.join(os.homedir(), '.cache/ms-playwright');
  if (!existsSync(cache)) return null;
  const candidates = readdirSync(cache)
    .filter((name) => name.startsWith('chromium-'))
    .sort()
    .reverse();
  for (const name of candidates) {
    for (const leaf of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
      const full = path.join(cache, name, leaf);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

/** Resolves the cached @playwright/mcp cli.js, newest version first. */
export function findPlaywrightMcp(env = process.env) {
  if (typeof env.PLAYWRIGHT_MCP_JS === 'string' && env.PLAYWRIGHT_MCP_JS.length > 0) {
    return existsSync(env.PLAYWRIGHT_MCP_JS) ? env.PLAYWRIGHT_MCP_JS : null;
  }
  const npxRoot = path.join(os.homedir(), '.npm/_npx');
  if (!existsSync(npxRoot)) return null;
  const found = [];
  for (const dir of readdirSync(npxRoot)) {
    const pkg = path.join(npxRoot, dir, 'node_modules/@playwright/mcp/package.json');
    const cli = path.join(npxRoot, dir, 'node_modules/@playwright/mcp/cli.js');
    if (!existsSync(pkg) || !existsSync(cli)) continue;
    try {
      found.push({ version: JSON.parse(readFileSync(pkg, 'utf8')).version ?? '0.0.0', cli });
    } catch {
      // an unreadable cache entry is simply not a candidate
    }
  }
  found.sort((left, right) => left.version.localeCompare(right.version, undefined, { numeric: true }));
  return found.length > 0 ? found[found.length - 1].cli : null;
}

/** A minimal MCP stdio client speaking newline-delimited JSON-RPC. */
function createMcpClient({ cliPath, storageStatePath, executablePath, cwd }) {
  const args = [cliPath, '--headless', '--isolated', '--no-sandbox'];
  if (executablePath) args.push('--executable-path', executablePath);
  if (storageStatePath) args.push('--storage-state', storageStatePath);
  const child = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'pipe'], cwd });
  const pending = new Map();
  let nextId = 0;
  let buffer = '';
  let stderr = '';
  let closed = false;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line.length > 0) {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          message = null;
        }
        if (message && typeof message.id === 'number' && pending.has(message.id)) {
          const resolve = pending.get(message.id);
          pending.delete(message.id);
          resolve(message);
        }
      }
      index = buffer.indexOf('\n');
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
    if (stderr.length > 4000) stderr = stderr.slice(-4000);
  });
  const exited = once(child, 'exit').then(([code]) => {
    closed = true;
    for (const resolve of pending.values()) resolve({ error: { message: `mcp exited (${code})` } });
    pending.clear();
  });

  function rpc(method, params, timeoutMs = 45_000) {
    if (closed) return Promise.reject(new Error(`mcp is closed (${stderr.slice(-300)})`));
    const id = (nextId += 1);
    return new Promise((resolve, reject) => {
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error(`mcp ${method} timed out`));
      }, timeoutMs);
      timer.unref();
      const settle = pending.get(id);
      pending.set(id, (message) => {
        clearTimeout(timer);
        settle(message);
      });
    });
  }

  return {
    rpc,
    async initialize() {
      const response = await rpc('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'cloudpit-shared-instance-handoff', version: '1' },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      return response.result ?? {};
    },
    callTool(name, args) {
      return rpc('tools/call', { name, arguments: args });
    },
    async close() {
      child.kill('SIGTERM');
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3_000))]);
      if (!closed) child.kill('SIGKILL');
    },
  };
}

/** Extracts the JSON value from a Playwright MCP `### Result` block. */
export function parseEvaluateResult(response) {
  const text = (response?.result?.content ?? [])
    .filter((entry) => entry?.type === 'text')
    .map((entry) => entry.text)
    .join('\n');
  const match = text.match(/### Result\n([\s\S]*?)\n### Ran Playwright code/);
  if (!match) throw new Error(`browser_evaluate returned no result block: ${text.slice(0, 300)}`);
  return JSON.parse(match[1]);
}

function toolError(response) {
  if (response?.error) return String(response.error.message ?? response.error);
  if (response?.result?.isError) {
    const text = (response.result.content ?? []).map((entry) => entry.text ?? '').join('\n');
    return text.slice(0, 400);
  }
  return null;
}

/** The in-page probe: identity, role matrix statuses, WebSocket upgrade + frame. */
function probeSource(sessionId) {
  return `async () => {
    const sessionId = ${JSON.stringify(sessionId)};
    const csrf = localStorage.getItem(${JSON.stringify(CSRF_STORAGE_KEY)}) || '';
    const path = '/session/' + encodeURIComponent(sessionId);
    const status = async (target, init) => {
      try { return (await fetch(target, { credentials: 'include', ...(init || {}) })).status; }
      catch { return 0; }
    };
    const writeHeaders = { 'content-type': 'application/json', 'x-csrf-token': csrf };
    const identityStatus = await status('/api/shared-instance/session');
    let identityRole = null;
    try {
      const response = await fetch('/api/shared-instance/session', { credentials: 'include' });
      identityRole = (await response.json()).principal?.role ?? null;
    } catch {}
    const ws = await new Promise((resolve) => {
      const url = (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws';
      let opened = false;
      let settled = false;
      let socket;
      const finish = (frame) => {
        if (settled) return;
        settled = true;
        try { socket?.close(); } catch {}
        resolve({ opened, path: '/ws', status: opened ? 101 : 0, query: url.includes('?') ? 'present' : 'none', frameKind: frame?.kind ?? null, frameCode: frame?.code ?? null });
      };
      try { socket = new WebSocket(url); } catch { finish(null); return; }
      const timer = setTimeout(() => finish(null), 4000);
      socket.onopen = () => { opened = true; socket.send(JSON.stringify({ type: 'chat.send', sessionId, content: 'handoff probe', deliveryId: 'hbs-probe' })); };
      socket.onmessage = (event) => {
        let frame = null;
        try { frame = JSON.parse(event.data); } catch {}
        if (frame && frame.kind) { clearTimeout(timer); finish(frame); }
      };
      socket.onerror = () => { clearTimeout(timer); finish(null); };
      socket.onclose = () => { clearTimeout(timer); if (!settled) finish(null); };
    });
    return {
      session: { path, status: await status(path) },
      identity: { path: '/api/shared-instance/session', status: identityStatus, role: identityRole },
      reads: [{ path: '/api/projects', status: await status('/api/projects') }],
      writes: [
        { method: 'POST', path: '/api/projects/create-project', status: await status('/api/projects/create-project', { method: 'POST', headers: writeHeaders, body: '{}' }) },
        { method: 'PUT', path: '/api/user/drafts', status: await status('/api/user/drafts', { method: 'PUT', headers: writeHeaders, body: '{}' }) },
      ],
      ownerPage: { path: '/api/shared-instance/accounts', status: await status('/api/shared-instance/accounts') },
      ws,
    };
  }`;
}

/** The in-page status-change probe: only a read and a WebSocket attempt. */
function afterChangeProbeSource(sessionId) {
  return `async () => {
    const path = '/session/' + encodeURIComponent(${JSON.stringify(sessionId)});
    const status = async (target) => {
      try { return (await fetch(target, { credentials: 'include' })).status; } catch { return 0; }
    };
    const wsOpened = await new Promise((resolve) => {
      const url = (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws';
      let settled = false;
      let socket;
      const finish = (value) => { if (!settled) { settled = true; try { socket?.close(); } catch {} resolve(value); } };
      try { socket = new WebSocket(url); } catch { finish(false); return; }
      const timer = setTimeout(() => finish(false), 3000);
      socket.onopen = () => { clearTimeout(timer); finish(true); };
      socket.onerror = () => { clearTimeout(timer); finish(false); };
      socket.onclose = () => { clearTimeout(timer); finish(false); };
    });
    return { readStatus: await status('/api/projects'), wsOpened };
  }`;
}

/** The in-page role-change probe: the permitted write now refused and a denied frame. */
function afterRoleChangeProbeSource(sessionId) {
  return `async () => {
    const csrf = localStorage.getItem(${JSON.stringify(CSRF_STORAGE_KEY)}) || '';
    let writeStatus = 0;
    try {
      writeStatus = (await fetch('/api/projects/create-project', {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: '{}',
      })).status;
    } catch {}
    const frameCode = await new Promise((resolve) => {
      const url = (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws';
      let settled = false;
      let socket;
      const finish = (value) => { if (!settled) { settled = true; try { socket?.close(); } catch {} resolve(value); } };
      try { socket = new WebSocket(url); } catch { finish(null); return; }
      const timer = setTimeout(() => finish(null), 4000);
      socket.onopen = () => socket.send(JSON.stringify({ type: 'chat.send', sessionId: ${JSON.stringify(sessionId)}, content: 'after role change', deliveryId: 'hbs-probe-2' }));
      socket.onmessage = (event) => {
        try {
          const frame = JSON.parse(event.data);
          if (frame?.kind === 'protocol_error') { clearTimeout(timer); finish(frame.code ?? 'error'); }
          if (frame?.kind === 'chat.send.accepted') { clearTimeout(timer); finish(null); }
        } catch {}
      };
      socket.onerror = () => { clearTimeout(timer); finish(null); };
      socket.onclose = () => { clearTimeout(timer); finish(null); };
    });
    return { writeStatus, wsFrameCode: frameCode };
  }`;
}

/** @param {string} html */
function escapeHtml(html) {
  return html.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/** Exchanges a 0600 ticket file; deletes it immediately after use. */
async function exchangeTicketFile(base, ticketFile) {
  const info = await stat(ticketFile);
  const mode = (info.mode & 0o777).toString(8).padStart(4, '0');
  if (mode !== '0600') throw new Error(`ticket file mode must be 0600, saw ${mode}`);
  const ticket = (await readFile(ticketFile, 'utf8')).trim();
  try {
    const response = await fetch(`${base}/api/shared-instance/browser-session/exchange`, {
      method: 'POST',
      headers: { [TICKET_COOKIE_LIKE_HEADER]: ticket },
    });
    const body = await response.json().catch(() => ({}));
    const setCookie = response.headers.getSetCookie?.()[0] ?? response.headers.get('set-cookie') ?? '';
    const pair = setCookie.split(';')[0];
    const value = pair.startsWith(`${SESSION_COOKIE}=`) ? pair.slice(SESSION_COOKIE.length + 1) : '';
    return {
      status: response.status,
      role: body.role ?? null,
      csrfToken: body.csrfToken ?? null,
      cookie: value,
      expiresAt: body.expiresAt ?? null,
      mode,
    };
  } finally {
    await rm(ticketFile, { force: true });
  }
}

async function issueGrant(base, session) {
  const response = await fetch(`${base}/api/shared-instance/browser-session/grant`, {
    method: 'POST',
    headers: { cookie: session.cookie, 'x-csrf-token': session.csrf, 'content-type': 'application/json' },
    body: JSON.stringify({}), // deliberately empty: the account comes from the principal
  });
  const body = await response.json();
  if (response.status !== 201) throw new Error(`grant issuance answered ${response.status}`);
  return { grantId: body.grantId, ticket: body.ticket, role: body.role, expiresAt: body.expiresAt };
}

async function login(base, username) {
  const response = await fetch(`${base}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  if (response.status !== 200) throw new Error(`login for ${username} answered ${response.status}`);
  const body = await response.json();
  const raw = response.headers.getSetCookie?.()[0] ?? response.headers.get('set-cookie') ?? '';
  const cookie = raw.split(';')[0];
  return { cookie, csrf: body.csrfToken, role: body.role, userId: body.user?.id };
}

/** Writes a storage state (cookie + per-tab CSRF copy) into the throwaway profile. */
async function writeStorageState(file, base, exchanged) {
  const url = new URL(base);
  const expires = Math.floor(Date.now() / 1000) + 900;
  await writeFile(
    file,
    JSON.stringify({
      cookies: [{
        name: SESSION_COOKIE,
        value: exchanged.cookie,
        domain: url.hostname,
        path: '/',
        expires,
        httpOnly: true,
        secure: url.protocol === 'https:',
        sameSite: 'Strict',
      }],
      origins: [{
        origin: url.origin,
        localStorage: [{ name: CSRF_STORAGE_KEY, value: exchanged.csrfToken }],
      }],
    }),
    { mode: 0o600 },
  );
  await chmod(file, 0o600);
}

/** Opens one WebSocket with a cookie and reports open/close (Node-side control). */
async function nodeWsProbe(base, cookie) {
  const { WebSocket } = await import('ws');
  const url = base.replace(/^http/, 'ws') + '/ws';
  return new Promise((resolve) => {
    let settled = false;
    let socket;
    const finish = (opened, frame) => {
      if (settled) return;
      settled = true;
      try { socket?.terminate(); } catch {}
      resolve({ opened, status: opened ? 101 : 0, path: '/ws', query: 'none', frameKind: frame?.kind ?? null, frameCode: frame?.code ?? null });
    };
    try {
      socket = new WebSocket(url, { headers: cookie ? { cookie } : {} });
    } catch {
      finish(false, null);
      return;
    }
    const timer = setTimeout(() => finish(false, null), 4000);
    socket.on('open', () => {
      socket.send(JSON.stringify({ type: 'chat.send', sessionId: SESSION_ID, content: 'node probe', deliveryId: 'hbs-node' }));
    });
    socket.on('message', (raw) => {
      let frame = null;
      try { frame = JSON.parse(String(raw)); } catch {}
      if (frame?.kind) { clearTimeout(timer); finish(true, frame); }
    });
    socket.on('error', () => { clearTimeout(timer); finish(false, null); });
    socket.on('close', () => { clearTimeout(timer); if (!settled) finish(false, null); });
  });
}

// ─────────────────────────────── acceptance run ───────────────────────────────

async function runAcceptance(options) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'hbs-mcp-'));
  process.env.NODE_ENV = 'test';
  process.env.SHARED_INSTANCE = '1';
  process.env.DATABASE_PATH = path.join(tempRoot, 'auth.db');
  process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS = 'false';

  let closeConnection = () => {};
  let server = null;
  let mcp = null;
  try {
    const { register } = await import('tsx/esm/api');
    register({ tsconfig: path.join(ROOT, 'server/tsconfig.json') });

    const express = (await import('express')).default;
    const database = await load('server/modules/database/index.js');
    closeConnection = database.closeConnection;
    await database.initializeDatabase();
    const wiring = await load('server/modules/auth/shared-instance-rest-wiring.js');
    const handoffModule = await load('server/modules/auth/shared-instance/browser-session-handoff.js');
    const wsWiring = await load('server/websocket-wiring.js');

    const app = express();
    app.use(express.json());
    const wires = wiring.mountSharedInstanceRestGate(app);
    if (wires === null) throw new Error('shared-instance wiring did not mount');

    const BOOTSTRAP = { userId: 'hbs-provisioner', role: 'owner', authMethod: 'session' };
    for (const role of ['reader', 'reader-spare', 'writer', 'owner']) {
      await wires.accounts.createAccount(BOOTSTRAP, { username: role, password: PASSWORD, role: role === 'reader-spare' ? 'reader' : role });
    }

    const projectPath = path.join(tempRoot, 'seeded-project');
    await mkdir(projectPath, { recursive: true });
    const nowIso = new Date().toISOString();
    database.sessionsDb.createSession(SESSION_ID, 'claude', projectPath, 'Seeded handoff session', nowIso, nowIso, null);
    const foreignSessionId = 'hbs-foreign-session';
    const spare = wires.accounts.listAccounts(BOOTSTRAP).find((account) => account.username === 'reader-spare');
    database.sessionsDb.createSession(foreignSessionId, 'claude', projectPath, 'Foreign seeded session', nowIso, nowIso, null, 'derived', spare?.id ?? null);
    const sessionHash = () => createHash('sha256').update(JSON.stringify(database.sessionsDb.getSessionById(foreignSessionId))).digest('hex');
    const foreignBefore = sessionHash();

    const handlerCounts = { 'project-create': 0, 'draft-save': 0, 'view-events': 0 };
    app.get('/api/projects', (_request, response) => response.json({ success: true }));
    app.post('/api/projects/create-project', (_request, response) => {
      handlerCounts['project-create'] += 1;
      response.json({ success: true });
    });
    app.put('/api/user/drafts', (_request, response) => {
      handlerCounts['draft-save'] += 1;
      response.json({ success: true });
    });
    app.post('/api/observation/view-events', (_request, response) => {
      handlerCounts['view-events'] += 1;
      response.json({ success: true });
    });
    app.get('/session/:sessionId', (request, response) => {
      const row = database.sessionsDb.getSessionById(request.params.sessionId);
      if (row === null) { response.status(404).type('text/plain').send('no such session'); return; }
      response.type('html').send(`<!doctype html><meta charset="utf-8"><title>session</title><main><h1>${escapeHtml(row.session_id)}</h1></main>`);
    });

    server = http.createServer(app);
    const control = {
      send: async () => ({ ok: true, runId: 'hbs-run', queued: false, queuedMessageUuid: null, completion: Promise.resolve({ started: true, error: null }) }),
      abort: async () => ({ ok: true, aborted: true }),
      cancelQueued: async () => 'withdrawn',
    };
    const composition = wsWiring.createWebsocketComposition({
      server,
      serverSettings: { cockpit: { enabled: false } },
      chatControl: control,
      uiNavigations: {},
      cockpitHub: {},
      voiceRealtime: () => {},
      resolveSharedInstance: () => wires,
    });
    composition.compose();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;

    const mcpJs = options.mcpJs ?? findPlaywrightMcp();
    const chromium = findChromium();
    if (!options.nodeProbes && (mcpJs === null || chromium === null)) {
      throw new Error('cannot locate @playwright/mcp and a Chromium build for the real MCP run');
    }
    const profileDir = path.join(tempRoot, 'profile');
    await mkdir(profileDir, { recursive: true });

    const ticketDir = path.join(tempRoot, 'grants');
    await mkdir(ticketDir, { recursive: true });
    let ticketMode = null;
    let ticketDeleted = true;

    async function mintTicketFile(username, name) {
      const session = await login(base, username);
      const granted = await issueGrant(base, session);
      const file = path.join(ticketDir, `${name}.ticket`);
      await writeFile(file, granted.ticket, { mode: 0o600 });
      await chmod(file, 0o600);
      return { session, granted, file };
    }

    async function mcpProbe(role, cookie, csrfToken, probe, { storageName }) {
      if (options.nodeProbes) {
        const sessionStatus = (await fetch(`${base}/session/${SESSION_ID}`, { headers: { cookie } })).status;
        const identityResponse = await fetch(`${base}/api/shared-instance/session`, { headers: { cookie } });
        const identity = await identityResponse.json();
        const status = async (target, init) => {
          const merged = { ...(init ?? {}) };
          merged.headers = { cookie, ...(init?.headers ?? {}) };
          return (await fetch(`${base}${target}`, merged)).status;
        };
        const ws = await nodeWsProbe(base, cookie);
        return {
          session: { path: `/session/${SESSION_ID}`, status: sessionStatus },
          identity: { path: '/api/shared-instance/session', status: identityResponse.status, role: identity.principal?.role ?? null },
          reads: [{ path: '/api/projects', status: await status('/api/projects') }],
          writes: [
            { method: 'POST', path: '/api/projects/create-project', status: await status('/api/projects/create-project', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken }, body: '{}' }) },
            { method: 'PUT', path: '/api/user/drafts', status: await status('/api/user/drafts', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken }, body: '{}' }) },
          ],
          ownerPage: { path: '/api/shared-instance/accounts', status: await status('/api/shared-instance/accounts') },
          ws,
        };
      }
      const storageState = path.join(profileDir, `${storageName}.state.json`);
      // `cookie` is the Cookie header pair; the browser profile holds the raw value.
      const rawCookie = cookie.startsWith(`${SESSION_COOKIE}=`) ? cookie.slice(SESSION_COOKIE.length + 1) : cookie;
      await writeStorageState(storageState, base, { cookie: rawCookie, csrfToken });
      mcp = createMcpClient({ cliPath: mcpJs, storageStatePath: storageState, executablePath: chromium, cwd: profileDir });
      const initialized = await mcp.initialize();
      const tools = await mcp.rpc('tools/list', {});
      const toolNames = (tools.result?.tools ?? []).map((tool) => tool.name);
      const navigate = await mcp.callTool('browser_navigate', { url: `${base}/session/${SESSION_ID}` });
      const navigateError = toolError(navigate);
      if (navigateError) throw new Error(`browser_navigate failed: ${navigateError}`);
      const evaluate = await mcp.callTool('browser_evaluate', { function: probe });
      const evaluateError = toolError(evaluate);
      if (evaluateError) throw new Error(`browser_evaluate failed: ${evaluateError}`);
      const reading = parseEvaluateResult(evaluate);
      await mcp.close();
      mcp = null;
      reading.mcp = {
        transport: 'stdio',
        serverName: initialized.serverInfo?.name ?? null,
        serverVersion: initialized.serverInfo?.version ?? null,
        toolNames,
        calls: [
          { name: 'initialize', ok: true },
          { name: 'tools/list', ok: true },
          { name: 'browser_navigate', ok: true },
          { name: 'browser_evaluate', ok: true },
        ],
      };
      return reading;
    }

    const roleReadings = [];
    let mcpIdentity = null;
    let directSharedSessionWsOpened = false;
    const expectedWrites = { reader: [403, 403], writer: [200, 200], owner: [200, 200] };
    const accountState = () => JSON.stringify(
      wires.accounts.listAccounts(BOOTSTRAP).map((account) => ({ id: account.id, role: account.role, status: account.status, sessionVersion: account.sessionVersion })),
    );
    const accountsBefore = accountState();

    for (const role of ['reader', 'writer', 'owner']) {
      const username = role === 'writer' ? 'writer' : role;
      const { file, granted } = await mintTicketFile(username, role);
      const exchanged = await exchangeTicketFile(base, file);
      ticketMode = exchanged.mode;
      ticketDeleted = ticketDeleted && !existsSync(file);
      if (exchanged.status !== 200) throw new Error(`${role} exchange answered ${exchanged.status}`);
      const countsBefore = { ...handlerCounts };
      const reading = await mcpProbe(role, `${SESSION_COOKIE}=${exchanged.cookie}`, exchanged.csrfToken, probeSource(SESSION_ID), { storageName: role });
      reading.role = role;
      if (reading.mcp) mcpIdentity ??= reading.mcp;
      if (role === 'reader') directSharedSessionWsOpened = (await nodeWsProbe(base, `${SESSION_COOKIE}=${exchanged.cookie}`)).opened;
      const [projectStatus, draftStatus] = expectedWrites[role];
      // A refusal must not reach its handler: the counters are read from the live app
      // before and after the probe's two writes. Reader's writes are the denied pair.
      reading.writes[0].reachedHandler = handlerCounts['project-create'] > countsBefore['project-create'];
      reading.writes[1].reachedHandler = handlerCounts['draft-save'] > countsBefore['draft-save'];
      if (reading.writes[0].status !== projectStatus) throw new Error(`${role} project write answered ${reading.writes[0].status}, expected ${projectStatus} ${JSON.stringify({ identity: reading.identity, ws: reading.ws, writes: reading.writes, csrf: Boolean(exchanged.csrfToken), cookieLength: exchanged.cookie.length })}`);
      if (reading.writes[1].status !== draftStatus) throw new Error(`${role} draft write answered ${reading.writes[1].status}, expected ${draftStatus}`);
      reading.grant = { role: granted.role, expiresAt: granted.expiresAt };

      if (role === 'reader') {
        // An unused grant minted BEFORE the disable must be refused after it.
        const pending = await mintTicketFile('reader', 'reader-pending');
        // Status change: disable while the tab holds the exchanged session.
        const readerAccount = wires.accounts.listAccounts(BOOTSTRAP).find((account) => account.username === 'reader');
        wires.accounts.setStatus(BOOTSTRAP, readerAccount.id, 'disabled');
        const changed = options.nodeProbes
          ? {
              readStatus: (await fetch(`${base}/api/projects`, { headers: { cookie: `${SESSION_COOKIE}=${exchanged.cookie}` } })).status,
              wsOpened: (await nodeWsProbe(base, `${SESSION_COOKIE}=${exchanged.cookie}`)).opened,
            }
          : null;
        if (changed === null) {
          // The MCP process is closed after each role; the status-change leg uses a fresh
          // isolated profile for the SAME (now disabled) identity, which is exactly the
          // "next protected request / next upgrade" reading.
          const disabledState = path.join(profileDir, 'reader-disabled.state.json');
          await writeStorageState(disabledState, base, { cookie: exchanged.cookie, csrfToken: exchanged.csrfToken });
          mcp = createMcpClient({ cliPath: mcpJs, storageStatePath: disabledState, executablePath: chromium, cwd: profileDir });
          await mcp.initialize();
          const navigate = await mcp.callTool('browser_navigate', { url: `${base}/session/${SESSION_ID}` });
          if (toolError(navigate)) throw new Error('disabled reader navigation failed');
          const evaluation = await mcp.callTool('browser_evaluate', { function: afterChangeProbeSource(SESSION_ID) });
          const error = toolError(evaluation);
          if (error) throw new Error(`disabled reader probe failed: ${error}`);
          reading.afterStatusChange = parseEvaluateResult(evaluation);
          await mcp.close();
          mcp = null;
        } else {
          reading.afterStatusChange = changed;
        }
        reading.afterStatusChange.unusedGrantExchange = (await exchangeTicketFile(base, pending.file)).status;
        wires.accounts.setStatus(BOOTSTRAP, readerAccount.id, 'active');
      }

      if (role === 'writer') {
        const writerAccount = wires.accounts.listAccounts(BOOTSTRAP).find((account) => account.username === 'writer');
        wires.accounts.setRole(BOOTSTRAP, writerAccount.id, 'reader');
        if (options.nodeProbes) {
          const writeStatus = (await fetch(`${base}/api/projects/create-project`, {
            method: 'POST',
            headers: { cookie: `${SESSION_COOKIE}=${exchanged.cookie}`, 'content-type': 'application/json', 'x-csrf-token': exchanged.csrfToken },
            body: '{}',
          })).status;
          const ws = await nodeWsProbe(base, `${SESSION_COOKIE}=${exchanged.cookie}`);
          reading.afterRoleChange = { writeStatus, wsFrameCode: ws.frameCode };
        } else {
          const state = path.join(profileDir, 'writer-downgraded.state.json');
          await writeStorageState(state, base, { cookie: exchanged.cookie, csrfToken: exchanged.csrfToken });
          mcp = createMcpClient({ cliPath: mcpJs, storageStatePath: state, executablePath: chromium, cwd: profileDir });
          await mcp.initialize();
          const navigate = await mcp.callTool('browser_navigate', { url: `${base}/session/${SESSION_ID}` });
          if (toolError(navigate)) throw new Error('downgraded writer navigation failed');
          const evaluation = await mcp.callTool('browser_evaluate', { function: afterRoleChangeProbeSource(SESSION_ID) });
          const error = toolError(evaluation);
          if (error) throw new Error(`downgraded writer probe failed: ${error}`);
          reading.afterRoleChange = parseEvaluateResult(evaluation);
          await mcp.close();
          mcp = null;
        }
        wires.accounts.setRole(BOOTSTRAP, writerAccount.id, 'writer');
      }

      roleReadings.push(reading);
    }

    // Grant lifecycle: replay, explicit revocation, cross-user refusal, expiry.
    const writerSession = await login(base, 'writer');
    const replayGrant = await issueGrant(base, writerSession);
    const replayFile = path.join(ticketDir, 'replay.ticket');
    await writeFile(replayFile, replayGrant.ticket, { mode: 0o600 });
    await chmod(replayFile, 0o600);
    const firstExchange = await exchangeTicketFile(base, replayFile);
    const replayFile2 = path.join(ticketDir, 'replay2.ticket');
    await writeFile(replayFile2, replayGrant.ticket, { mode: 0o600 });
    await chmod(replayFile2, 0o600);
    const replayStatus = firstExchange.status === 200 ? (await exchangeTicketFile(base, replayFile2)).status : firstExchange.status;

    const revokeGrant = await issueGrant(base, writerSession);
    const revokeFile = path.join(ticketDir, 'revoke.ticket');
    await writeFile(revokeFile, revokeGrant.ticket, { mode: 0o600 });
    await chmod(revokeFile, 0o600);
    const revokeResponse = await fetch(`${base}/api/shared-instance/browser-session/grants/${revokeGrant.grantId}`, {
      method: 'DELETE',
      headers: { cookie: writerSession.cookie, 'x-csrf-token': writerSession.csrf },
    });
    const revokedStatus = (await exchangeTicketFile(base, revokeFile)).status;

    const ownerSession = await login(base, 'owner');
    const targetGrant = await issueGrant(base, writerSession);
    const crossUser = await fetch(`${base}/api/shared-instance/browser-session/grants/${targetGrant.grantId}`, {
      method: 'DELETE',
      headers: { cookie: ownerSession.cookie, 'x-csrf-token': ownerSession.csrf },
    });
    const crossUserRevoke = (await crossUser.json()).success === true;

    let fakeClock = 1_000_000;
    const timed = handoffModule.createBrowserSessionHandoff({
      accounts: wires.accounts,
      sessions: wires.sessions,
      now: () => fakeClock,
    });
    const writerPrincipal = wires.sessions.resolve(writerSession.cookie.slice(`${SESSION_COOKIE}=`.length))?.principal;
    const timedGrant = timed.issue(writerPrincipal);
    const expiresWithinMs = timedGrant.expiresAt - fakeClock;
    fakeClock = timedGrant.expiresAt + 1;
    const expiredRefused = timed.exchange(timedGrant.ticket, { secure: false }) === null;

    // Invariants: every mutation leg was restored above; compare the foreign fixtures.
    const foreignAfter = sessionHash();
    const foreignAccountsUnchanged = accountsBefore === accountState();
    const deniedWritesReachedHandlers =
      (roleReadings.find((entry) => entry.role === 'reader')?.writes ?? []).filter((write) => write.status === 403 && write.reachedHandler === true).length;

    const identityMcp = mcpIdentity ?? {
      transport: 'stdio',
      serverName: options.nodeProbes ? 'node-probes' : null,
      serverVersion: null,
      toolNames: ['browser_navigate', 'browser_evaluate'],
      calls: [{ name: 'initialize', ok: true }, { name: 'tools/list', ok: true }, { name: 'browser_navigate', ok: true }, { name: 'browser_evaluate', ok: true }],
    };

    const artifact = {
      schemaVersion: 1,
      task: 'gap-shared-instance-headless-browser-session',
      generatedAt: new Date().toISOString(),
      buildSha: gitHead() ?? '0000000',
      probe: options.nodeProbes ? 'node-harness' : 'isolated-headless-mcp',
      database: { throwaway: true, productionData: false, seededSessionId: SESSION_ID },
      mcp: identityMcp,
      session: roleReadings[0].session,
      roles: roleReadings.map(({ mcp: _mcp, grant, ...rest }) => {
        if (grant) rest.grantExpiresAt = grant.expiresAt;
        return rest;
      }),
      grants: {
        expiresWithinMs,
        replayStatus,
        revokedStatus,
        expiredRefused,
        crossUserRevoke,
        revokeRouteStatus: revokeResponse.status,
      },
      invariants: {
        deniedWritesReachedHandlers,
        foreignAccountsUnchanged,
        foreignSessionUnchanged: foreignBefore === foreignAfter,
      },
      privateGrantFile: { mode: ticketMode === null ? null : '0600', deleted: ticketDeleted },
      nodeProbes: { directSharedSessionWsOpened },
    };

    if (!options.nodeProbes) {
      const artifactErrors = checkEvidence(artifact);
      if (artifactErrors.length > 0) {
        for (const error of artifactErrors) fail(`acceptance artifact: ${error}`);
        throw new Error('the acceptance artifact failed its own evidence check');
      }
    }

    if (options.out) {
      const outPath = path.resolve(options.out);
      await mkdir(path.dirname(outPath), { recursive: true });
      await writeFile(outPath, `${JSON.stringify(artifact, null, 2)}\n`);
      say(`wrote ${outPath}`);
    }
    say(
      `acceptance ${options.nodeProbes ? '(node probes)' : '(isolated MCP)'}: roles=${roleReadings.map((entry) => `${entry.role}:${entry.identity.status}/${entry.ws.status}`).join(',')} `
      + `grants=replay${replayStatus}/revoked${revokedStatus}/expiry${expiredRefused} ws=101 session=${roleReadings[0].session.path}`,
    );
    return 0;
  } finally {
    if (mcp !== null) await mcp.close().catch(() => {});
    if (server !== null && server.listening) {
      server.close();
      await Promise.race([once(server, 'close'), new Promise((resolve) => setTimeout(resolve, 3_000))]);
    }
    closeConnection();
    await rm(tempRoot, { recursive: true, force: true });
  }
}

// ─────────────────────────────────── entry ───────────────────────────────────
// Run only when invoked as a script, so the sibling criterion can import the pure
// evidence checker and result parser without starting a server or an MCP process.

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  const options = parseArgs(process.argv.slice(2));
  if (options.mode === 'check') checkEvidenceFile(options.evidence);
  else {
    runAcceptance(options)
      .then((code) => process.exit(code))
      .catch((error) => {
        fail(error instanceof Error ? error.message : String(error));
        process.exit(1);
      });
  }
}
