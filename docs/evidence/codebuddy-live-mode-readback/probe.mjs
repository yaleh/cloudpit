#!/usr/bin/env node
/**
 * Real-app probe for task codebuddy-live-mode-readback (DoD arm).
 *
 * Boots THIS worktree's built server against a private HOME/DB/port with the
 * real `codebuddy` 2.190.0 binary behind an ACP byte-logging wrapper, drives
 * the real browser, and records, per turn:
 *
 *   (A) UI Default Mode baseline: the page applies `default` and the CLI log's
 *       `[SandboxFinalState] … permissionMode=default` agrees;
 *   (B) UI switch to Bypass Permissions: a tool turn runs with no approval
 *       card, the page receives one `status:'permission_mode'` frame reading
 *       `bypassPermissions`, the ACP wire shows `session/set_mode` answered by
 *       `current_mode_update`, and the CLI log agrees;
 *   (B2) UI switch back to Default Mode: the genuine change emits one frame
 *       reading `default`, the real CLI pushes `current_mode_update`, and the
 *       CLI log agrees;
 *   (C) the picker stays on `default` while a page-socket send asks for
 *       `bypassPermissions`: the page renders the runtime reading it received;
 *   (C2) a UI turn that agrees again clears that notice;
 *   (D) UI switch back to Bypass Permissions: a genuine default -> bypass frame;
 *   (E) a page-socket send with an illegal mode: the REAL CLI rejects
 *       `session/set_mode`, the page shows a readable error, and no
 *       `session/prompt` is written for that turn.
 *
 * Artifacts are written under docs/evidence/codebuddy-live-mode-readback/.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// This file lives at <repo>/docs/evidence/<task>/probe.mjs.
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
const TASK = 'codebuddy-live-mode-readback';
const EVIDENCE_ROOT = path.join(REPO_ROOT, 'docs', 'evidence', TASK);
const STATE = path.join(REPO_ROOT, 'tmp', 'cb-live-mode', `run-${Date.now()}`);
const AUTH_DIRECTORY = ['.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth'];
const AUTH_PRODUCT_FILE = 'Tencent-Cloud.coding-copilot.info';

fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
fs.mkdirSync(EVIDENCE_ROOT, { recursive: true });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, label, timeoutMs = 30_000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await wait(intervalMs);
  }
}

function resolveExecutable(name) {
  const found = spawnSync('which', [name], { encoding: 'utf8' });
  const candidate = found.status === 0 ? found.stdout.trim() : '';
  return candidate && fs.existsSync(candidate) ? candidate : null;
}

function readRealCredential() {
  const file = path.join(os.homedir(), ...AUTH_DIRECTORY, AUTH_PRODUCT_FILE);
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  const expiresAt = typeof parsed?.auth?.expiresAt === 'number'
    ? parsed.auth.expiresAt
    : Date.parse(String(parsed?.auth?.expiresAt ?? ''));
  if (!parsed?.auth?.accessToken || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new Error('CodeBuddy credential missing or expired');
  }
  return { path: file, expiresAt };
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

async function api(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(30_000),
  });
  let body = {};
  try { body = await response.json(); } catch { body = {}; }
  return { status: response.status, ok: response.ok, body };
}

/** A `codebuddy` wrapper that records every ACP byte in both directions. */
function writeFrameLoggerBin(directory, logPath) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const wrapper = path.join(directory, 'codebuddy');
  fs.writeFileSync(wrapper, `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
const logPath = process.env.CB_ACP_FRAME_LOG || '/tmp/cb-acp-wrapper-fallback.log';
const log = createWriteStream(logPath, { flags: 'a' });
log.write(JSON.stringify({ boot: true, argv: process.argv.slice(2), real: process.env.CB_REAL_BINARY }) + '\\n');
const child = spawn(process.env.CB_REAL_BINARY || 'codebuddy', process.argv.slice(2), { stdio: ['pipe', 'pipe', 'pipe'] });
process.stdin.on('data', (chunk) => {
  log.write(JSON.stringify({ dir: 'client->agent', chunk: chunk.toString() }) + '\\n');
  child.stdin.write(chunk);
});
process.stdin.on('end', () => child.stdin.end());
child.stdout.on('data', (chunk) => {
  log.write(JSON.stringify({ dir: 'agent->client', chunk: chunk.toString() }) + '\\n');
  process.stdout.write(chunk);
});
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('exit', (code) => { log.end(); process.exit(code ?? 1); });
`, { mode: 0o755 });
  return wrapper;
}

/** Records the size of every codebuddy CLI log so an arm can read only its delta. */
function snapshotCliLogs(home) {
  const root = path.join(home, '.codebuddy', 'logs');
  const sizes = {};
  for (const file of listCliLogFiles(root)) {
    try { sizes[file] = fs.statSync(file).size; } catch { /* gone */ }
  }
  return { root, sizes };
}

function listCliLogFiles(root) {
  const files = [];
  if (!fs.existsSync(root)) return files;
  for (const day of fs.readdirSync(root)) {
    const dayDir = path.join(root, day);
    try {
      if (!fs.statSync(dayDir).isDirectory()) continue;
    } catch { continue; }
    for (const name of fs.readdirSync(dayDir)) {
      const file = path.join(dayDir, name);
      if (name.endsWith('.log')) files.push(file);
    }
  }
  return files;
}

function deltaCliLogs(home, snapshot) {
  // Include files the CLI created AFTER the snapshot (the first turn creates
  // the session log), reading those from offset 0.
  const files = new Set([...Object.keys(snapshot.sizes), ...listCliLogFiles(snapshot.root)]);
  const parts = [];
  for (const file of files) {
    const offset = snapshot.sizes[file] ?? 0;
    if (!fs.existsSync(file)) continue;
    const size = fs.statSync(file).size;
    if (size <= offset) continue;
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(size - offset);
      fs.readSync(fd, buffer, 0, buffer.length, offset);
      parts.push(buffer.toString('utf8'));
    } finally {
      fs.closeSync(fd);
    }
  }
  return parts.join('\n');
}

function sandboxLines(text) {
  return text.split('\n').filter((line) => line.includes('[SandboxFinalState]'));
}

/** Parses the ACP byte log delta into ordered client->agent / agent->client strings. */
function readAcpDelta(logPath, offset) {
  if (!fs.existsSync(logPath)) return { client: '', agent: '', raw: '' };
  const size = fs.statSync(logPath).size;
  if (size <= offset) return { client: '', agent: '', raw: '' };
  const fd = fs.openSync(logPath, 'r');
  const buffer = Buffer.alloc(size - offset);
  fs.readSync(fd, buffer, 0, buffer.length, offset);
  fs.closeSync(fd);
  const raw = buffer.toString('utf8');
  const rows = raw.split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
  return {
    client: rows.filter((row) => row.dir === 'client->agent').map((row) => row.chunk).join(''),
    agent: rows.filter((row) => row.dir === 'agent->client').map((row) => row.chunk).join(''),
    raw,
  };
}

function acpSize(logPath) {
  return fs.existsSync(logPath) ? fs.statSync(logPath).size : 0;
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

async function main() {
  const realBinary = resolveExecutable('codebuddy');
  if (!realBinary) throw new Error('no real codebuddy executable on PATH');
  const version = spawnSync(realBinary, ['--version'], { encoding: 'utf8' }).stdout.trim();
  if (version !== '2.190.0') throw new Error(`unexpected codebuddy version ${version}`);
  const credential = readRealCredential();
  console.log(`[probe] codebuddy ${version}; credential expires ${new Date(credential.expiresAt).toISOString()}`);

  const home = path.join(STATE, 'home');
  const cloudpit = path.join(STATE, 'cloudpit');
  const projectPath = path.join(home, 'work', 'cb-live-mode');
  for (const directory of [
    home,
    path.join(home, '.config', 'cloudpit'),
    path.join(home, '.local', 'share'),
    path.join(home, '.local', 'state'),
    path.join(home, '.cache'),
    path.join(home, '.claude', 'projects'),
    projectPath,
    cloudpit,
    path.join(STATE, 'tmp'),
  ]) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  const authDir = path.join(home, ...AUTH_DIRECTORY);
  fs.mkdirSync(authDir, { recursive: true, mode: 0o700 });
  fs.copyFileSync(credential.path, path.join(authDir, AUTH_PRODUCT_FILE));
  fs.chmodSync(path.join(authDir, AUTH_PRODUCT_FILE), 0o600);

  const settingsPath = path.join(home, '.config', 'cloudpit', 'server.settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ residentRestore: { enabled: false } }));
  const databasePath = path.join(cloudpit, 'auth.db');

  const acpLogPath = path.join(STATE, 'acp-frames.log');
  fs.writeFileSync(acpLogPath, '');
  const binDir = path.dirname(writeFrameLoggerBin(path.join(STATE, 'bin'), acpLogPath));

  const port = await pickFreePort();
  const jwtSecret = crypto.randomBytes(32).toString('hex');
  const environment = {
    HOME: home,
    CLOUDPIT_HOME: cloudpit,
    DATABASE_PATH: databasePath,
    SERVER_SETTINGS_PATH: settingsPath,
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    QUAY_FLEET_HOME: path.join(STATE, 'quay-fleet'),
    CODEX_HOME: path.join(home, '.codex'),
    TMPDIR: path.join(STATE, 'tmp'),
    PATH: [binDir, path.dirname(realBinary), path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    SERVER_PORT: String(port),
    JWT_SECRET: jwtSecret,
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
    CB_REAL_BINARY: realBinary,
    CB_ACP_FRAME_LOG: acpLogPath,
  };
  const serverEntry = path.join(REPO_ROOT, 'dist-server', 'server', 'index.js');
  if (!fs.existsSync(serverEntry)) throw new Error('dist-server missing; run npm run build first');
  const logPath = path.join(STATE, 'server.log');
  const log = fs.openSync(logPath, 'a');
  const child = spawn(process.execPath, [serverEntry], {
    cwd: REPO_ROOT,
    env: environment,
    stdio: ['ignore', log, log],
    detached: true,
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const stop = async () => {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
    const deadline = Date.now() + 10_000;
    while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await wait(100);
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    }
  };

  const evidence = {
    task: TASK,
    startedAt: new Date().toISOString(),
    codebuddyVersion: version,
    isolated: { stateRoot: STATE, port, home, databasePath, credentialCopiedNotMutated: true },
    arms: {},
    screenshots: [],
  };
  let browser = null;

  try {
    await waitFor(async () => {
      try {
        const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) });
        if (!r.ok) return null;
        const body = await r.json();
        return body?.status === 'ok' ? body : null;
      } catch { return null; }
    }, 'server health', 60_000);
    evidence.health = await (await fetch(`${baseUrl}/health`)).json();
    evidence.worktreeHead = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim();
    if (evidence.health?.gitSha && evidence.health.gitSha !== evidence.worktreeHead) {
      throw new Error(`stale build: health.gitSha=${evidence.health.gitSha} HEAD=${evidence.worktreeHead}`);
    }

    const nonce = crypto.randomBytes(4).toString('hex');
    const username = `livemode_${nonce}`;
    const password = crypto.randomBytes(24).toString('base64url');
    const registered = await api(baseUrl, '/api/auth/register', { method: 'POST', body: { username, password } });
    if (registered.status !== 200) throw new Error(`register: ${JSON.stringify(registered.body)}`);
    const token = String(registered.body?.token ?? '');
    await api(baseUrl, '/api/user/complete-onboarding', { method: 'POST', token });
    const project = await api(baseUrl, '/api/projects/create-project', {
      method: 'POST', token, body: { path: projectPath, customName: 'CodeBuddy Live Mode Project' },
    });
    if (project.status !== 200) throw new Error(`create project: ${JSON.stringify(project.body)}`);
    const created = await api(baseUrl, '/api/providers/sessions', {
      method: 'POST', token, body: { provider: 'codebuddy', projectPath, lifecycleMode: 'resident' },
    });
    if (created.status !== 201) throw new Error(`create session: ${JSON.stringify(created.body)}`);
    const appSessionId = String(created.body?.data?.sessionId ?? '');
    if (!appSessionId) throw new Error('no app session id');
    evidence.session = { appSessionId, projectPath, lifecycleMode: created.body.data.lifecycleMode };

    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    // Record every server frame the app's own WebSocket receives AND keep the
    // socket so the probe can send a deliberately illegal mode from the page.
    await context.addInitScript(() => {
      const Original = globalThis.WebSocket;
      // eslint-disable-next-line no-inner-declarations
      function RecordingWebSocket(...args) {
        const socket = new Original(...args);
        globalThis.__cbSocket = socket;
        socket.addEventListener('message', (event) => {
          try {
            (globalThis.__cbWsFrames ||= []).push(String(event.data));
          } catch { /* ignore */ }
        });
        // The page's own sends are the mode it actually applies for the turn.
        const originalSend = socket.send.bind(socket);
        socket.send = (payload) => {
          try { (globalThis.__cbSentFrames ||= []).push(String(payload)); } catch { /* ignore */ }
          return originalSend(payload);
        };
        return socket;
      }
      RecordingWebSocket.prototype = Original.prototype;
      Object.assign(RecordingWebSocket, Original);
      globalThis.WebSocket = RecordingWebSocket;
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('#username', { state: 'visible', timeout: 60_000 });
    await page.fill('#username', username);
    await page.fill('#password', password);
    await page.click('button[type="submit"]');
    await page.waitForFunction(() => !globalThis.document?.querySelector('#username'), { timeout: 60_000 });
    await page.goto(`${baseUrl}/session/${appSessionId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const composer = page.locator('textarea[placeholder*="CodeBuddy"]').first();
    await composer.waitFor({ state: 'visible', timeout: 60_000 });
    evidence.browserComposerPlaceholder = await composer.getAttribute('placeholder');

    const screenshot = async (name) => {
      const target = path.join(EVIDENCE_ROOT, `${name}.png`);
      await page.screenshot({ path: target, fullPage: true });
      evidence.screenshots.push(path.relative(REPO_ROOT, target));
      return target;
    };
    const wsFrames = async () => page.evaluate(() => (globalThis.__cbWsFrames ?? []).map((line) => {
      try { return JSON.parse(line); } catch { return { unparsed: String(line).slice(0, 200) }; }
    }));
    const sentFrames = async () => page.evaluate(() => (globalThis.__cbSentFrames ?? []).map((line) => {
      try { return JSON.parse(line); } catch { return { unparsed: String(line).slice(0, 200) }; }
    }));
    const bodyText = async () => page.locator('body').innerText().catch(() => '');
    const turnSettled = async (timeoutMs = 240_000) => {
      await page.waitForFunction(() => {
        const dock = globalThis.document?.querySelector('[data-activity-dock]');
        return !dock || dock.getAttribute('data-activity-state') !== 'in-turn';
      }, undefined, { timeout: timeoutMs });
    };
    const send = async (text) => {
      await turnSettled();
      await composer.click();
      await composer.fill(text);
      await composer.press('Enter');
    };
    const waitTerminal = async (framesBefore, timeoutMs = 240_000) => waitFor(async () => {
      const fresh = (await wsFrames()).slice(framesBefore);
      const terminal = fresh.find((f) => f?.kind === 'complete' || f?.kind === 'error');
      if (!terminal) return null;
      const dock = await page.evaluate(() => {
        const el = globalThis.document?.querySelector('[data-activity-dock]');
        return el ? el.getAttribute('data-activity-state') : null;
      });
      return terminal && dock !== 'in-turn' ? terminal : null;
    }, 'turn terminal frame', timeoutMs);
    const selectMode = async (label) => {
      const trigger = page.locator('button[aria-label*="actions be approved"]').first();
      await trigger.waitFor({ state: 'visible', timeout: 60_000 });
      await trigger.click();
      const item = page.getByText(label, { exact: true }).first();
      await item.waitFor({ state: 'visible', timeout: 30_000 });
      const selectedBefore = await page.locator('[role="menuitemradio"][aria-checked="true"]').first()
        .innerText().catch(() => null);
      await item.click();
      await wait(300);
      return { triggerAria: await trigger.getAttribute('aria-label'), selectedBefore: selectedBefore?.trim() ?? null };
    };
    /** The permissionMode the page itself put on its most recent chat.send. */
    const lastSentPermissionMode = async () => {
      const frames = await sentFrames();
      const sends = frames.filter((f) => f?.type === 'chat.send');
      return sends.at(-1)?.options?.permissionMode ?? null;
    };
    const sendFromPageSocket = async (frame) => {
      await page.evaluate((payload) => {
        if (!globalThis.__cbSocket) throw new Error('the app WebSocket is not exposed');
        globalThis.__cbSocket.send(JSON.stringify(payload));
      }, frame);
    };
    const permissionFrames = (frames) => frames.filter((f) => f?.status === 'permission_mode');
    const errorFrames = (frames) => frames.filter((f) => f?.kind === 'error');

    /** Runs one turn (composer or page socket) and captures its own evidence window. */
    const runTurn = async ({ marker, prompt, mode, viaSocket = false }) => {
      const arm = { marker, prompt, requestedMode: mode, viaSocket };
      arm.selection = viaSocket ? null : await selectMode(mode === 'default' ? 'Default Mode' : 'Bypass Permissions');
      const acpBefore = acpSize(acpLogPath);
      const cliSnapshot = snapshotCliLogs(home);
      const framesBefore = (await wsFrames()).length;
      if (viaSocket) {
        await sendFromPageSocket({
          type: 'chat.send', sessionId: appSessionId, content: prompt, options: { permissionMode: mode },
        });
      } else {
        await send(prompt);
      }
      arm.terminal = await waitTerminal(framesBefore);
      await turnSettled();
      // The CLI flushes its per-turn SandboxFinalState line asynchronously.
      const cliText = await waitFor(() => {
        const delta = deltaCliLogs(home, cliSnapshot);
        return delta.includes('[SandboxFinalState]') ? delta : null;
      }, `CLI SandboxFinalState line for ${marker}`, 6_000, 250).catch(() => deltaCliLogs(home, cliSnapshot));
      arm.appliedPermissionMode = viaSocket ? mode : await lastSentPermissionMode();
      const frames = (await wsFrames()).slice(framesBefore);
      const acp = readAcpDelta(acpLogPath, acpBefore);
      arm.permissionModeFrames = permissionFrames(frames);
      arm.errorFrames = errorFrames(frames);
      arm.complete = frames.find((f) => f?.kind === 'complete') ?? null;
      arm.toolResultFrames = frames.filter((f) => f?.kind === 'tool_result' && JSON.stringify(f).includes(marker));
      arm.permissionRequestFrames = frames.filter((f) => f?.kind === 'permission_request');
      arm.markerVisible = (await bodyText()).includes(marker);
      arm.acp = {
        setModeMatches: acp.client.includes('session/set_mode') && acp.client.includes(`"modeId":"${mode}"`),
        currentModeUpdateMatches: acp.agent.includes('current_mode_update') && acp.agent.includes(`"currentModeId":"${mode}"`),
        hasSetMode: acp.client.includes('session/set_mode'),
        hasCurrentModeUpdate: acp.agent.includes('current_mode_update'),
        hasSessionPrompt: acp.client.includes('session/prompt'),
      };
      arm.cliSandboxLines = sandboxLines(cliText);
      arm.cliPermissionModeMatches = arm.cliSandboxLines.some((line) => new RegExp(`permissionMode=${mode}\\b`).test(line));
      return arm;
    };

    // ------------------------------------------------------------------
    // (A) Default Mode baseline. The ACP session already reads `default`, so a
    //     same-mode turn is the baseline (no change frame by design). The page
    //     still applies default and the CLI log must agree.
    // ------------------------------------------------------------------
    const armA = await runTurn({
      marker: `MODE_DEFAULT_${nonce}`,
      prompt: `Reply with exactly MODE_DEFAULT_${nonce} and do not use any tools.`,
      mode: 'default',
    });
    armA.note = 'baseline: ACP session/new already reads default, so the driver emits no change frame';
    await screenshot('01-default-mode-turn');

    // ------------------------------------------------------------------
    // (B) UI switch to Bypass Permissions: a tool turn. The genuine default ->
    //     bypass change must emit one frame and the tool must run unasked.
    // ------------------------------------------------------------------
    const armB = await runTurn({
      marker: `MODE_BYPASS_${nonce}`,
      prompt: `Use the Bash tool to run exactly: echo MODE_BYPASS_${nonce}. Then reply with exactly MODE_BYPASS_${nonce}_DONE.`,
      mode: 'bypassPermissions',
    });
    await screenshot('02-bypass-mode-tool-ran');

    // ------------------------------------------------------------------
    // (B2) UI switch back to Default Mode: a genuine bypass -> default change
    //      must emit one frame reading default.
    // ------------------------------------------------------------------
    const armB2 = await runTurn({
      marker: `MODE_SWITCH_DEFAULT_${nonce}`,
      prompt: `Reply with exactly MODE_SWITCH_DEFAULT_${nonce} and do not use any tools.`,
      mode: 'default',
    });
    await screenshot('03-switch-to-default');

    // ------------------------------------------------------------------
    // (C) The picker stays on default while a page-socket send asks for
    //     bypassPermissions: the page must render the runtime reading.
    // ------------------------------------------------------------------
    const armC = await runTurn({
      marker: `MODE_MISMATCH_${nonce}`,
      prompt: `Reply with exactly MODE_MISMATCH_${nonce} and do not use any tools.`,
      mode: 'bypassPermissions',
      viaSocket: true,
    });
    armC.displayedMode = armB2.appliedPermissionMode;
    const notice = page.locator('[data-testid="permission-mode-notice"]').first();
    armC.noticeVisible = await notice.isVisible().catch(() => false);
    armC.notice = armC.noticeVisible ? {
      displayedMode: await notice.getAttribute('data-displayed-mode'),
      liveMode: await notice.getAttribute('data-live-mode'),
      text: (await notice.innerText()).trim(),
    } : null;
    await screenshot('04-live-reading-mismatch-notice');

    // ------------------------------------------------------------------
    // (C2) A UI turn that agrees again clears the notice.
    // ------------------------------------------------------------------
    const armC2 = await runTurn({
      marker: `MODE_CLEAR_${nonce}`,
      prompt: `Reply with exactly MODE_CLEAR_${nonce} and do not use any tools.`,
      mode: 'default',
    });
    armC2.noticeVisible = await page.locator('[data-testid="permission-mode-notice"]').first().isVisible().catch(() => false);
    await screenshot('05-notice-cleared');

    // ------------------------------------------------------------------
    // (D) UI switch back to Bypass Permissions: genuine default -> bypass.
    // ------------------------------------------------------------------
    const armD = await runTurn({
      marker: `MODE_BACK_BYPASS_${nonce}`,
      prompt: `Reply with exactly MODE_BACK_BYPASS_${nonce} and do not use any tools.`,
      mode: 'bypassPermissions',
    });
    await screenshot('06-switch-back-to-bypass');

    // ------------------------------------------------------------------
    // (E) An illegal mode from the page: the REAL CLI rejects `set_mode`,
    //     the page shows a readable error, and no prompt is written.
    // ------------------------------------------------------------------
    const armE = { marker: `SHOULD_NOT_RUN_${nonce}` };
    armE.requestedMode = 'not-a-mode';
    armE.displayedMode = armD.appliedPermissionMode;
    const acpBeforeE = acpSize(acpLogPath);
    const cliSnapshotE = snapshotCliLogs(home);
    const framesBeforeE = (await wsFrames()).length;
    await sendFromPageSocket({
      type: 'chat.send',
      sessionId: appSessionId,
      content: `Use the Bash tool to run exactly: echo SHOULD_NOT_RUN_${nonce}. Then reply DONE.`,
      options: { permissionMode: armE.requestedMode },
    });
    armE.terminal = await waitTerminal(framesBeforeE);
    await wait(800);
    const framesE = (await wsFrames()).slice(framesBeforeE);
    const acpE = readAcpDelta(acpLogPath, acpBeforeE);
    const cliTextE = deltaCliLogs(home, cliSnapshotE);
    armE.permissionModeFrames = permissionFrames(framesE);
    armE.errorFrames = errorFrames(framesE);
    armE.complete = framesE.find((f) => f?.kind === 'complete') ?? null;
    armE.toolResultFrames = framesE.filter((f) => f?.kind === 'tool_result' && JSON.stringify(f).includes(armE.marker));
    const after = await bodyText();
    armE.readableFailureVisible = /not-a-mode|rejected|Invalid mode|did not switch/i.test(after);
    armE.bodyExcerpt = after.split('\n').filter((line) => /not-a-mode|rejected|Invalid mode|did not switch/i.test(line)).slice(-3);
    armE.acp = {
      hasSetModeIllegal: acpE.client.includes('session/set_mode') && acpE.client.includes('not-a-mode'),
      hasSessionPrompt: acpE.client.includes('session/prompt'),
      agentRejected: /-32603|Invalid mode|invalid mode|Internal error/.test(acpE.agent),
    };
    armE.cliSandboxLines = sandboxLines(cliTextE);
    await screenshot('07-invalid-mode-visible-error');

    evidence.arms = {
      defaultBaseline: armA,
      bypassSwitch: armB,
      switchToDefault: armB2,
      mismatch: armC,
      noticeCleared: armC2,
      switchBackToBypass: armD,
      invalidMode: armE,
    };
    evidence.pageErrors = pageErrors;
    evidence.hostPid = null;
    evidence.hostAlive = null;

    // Hard DoD assertions.
    if (armA.appliedPermissionMode !== 'default') throw new Error(`arm A page did not apply default: ${armA.appliedPermissionMode}`);
    if (!armA.cliPermissionModeMatches) throw new Error('arm A CLI log has no SandboxFinalState permissionMode=default');

    if (armB.appliedPermissionMode !== 'bypassPermissions') throw new Error(`arm B page did not apply bypassPermissions: ${armB.appliedPermissionMode}`);
    if (!armB.permissionModeFrames.some((f) => f.permissionMode === 'bypassPermissions')) {
      throw new Error(`arm B produced no permission_mode frame reading bypassPermissions: ${JSON.stringify(armB.permissionModeFrames)}`);
    }
    if (armB.toolResultFrames.length === 0) throw new Error('arm B tool did not run under bypassPermissions');
    if (armB.permissionRequestFrames.length !== 0) throw new Error('arm B asked for approval under bypassPermissions');
    if (!armB.acp.setModeMatches) throw new Error('arm B sent no session/set_mode bypassPermissions');
    if (!armB.acp.currentModeUpdateMatches) throw new Error('arm B got no current_mode_update bypassPermissions');
    if (!armB.cliPermissionModeMatches) throw new Error('arm B CLI log has no SandboxFinalState permissionMode=bypassPermissions');

    if (armB2.appliedPermissionMode !== 'default') throw new Error(`arm B2 page did not apply default: ${armB2.appliedPermissionMode}`);
    if (!armB2.permissionModeFrames.some((f) => f.permissionMode === 'default')) {
      throw new Error(`arm B2 produced no permission_mode frame reading default: ${JSON.stringify(armB2.permissionModeFrames)}`);
    }
    if (!armB2.acp.setModeMatches) throw new Error('arm B2 sent no session/set_mode default');
    if (!armB2.acp.currentModeUpdateMatches) throw new Error('arm B2 got no current_mode_update default');
    if (!armB2.cliPermissionModeMatches) throw new Error('arm B2 CLI log has no SandboxFinalState permissionMode=default');

    if (!armC.permissionModeFrames.some((f) => f.permissionMode === 'bypassPermissions')) {
      throw new Error('arm C produced no permission_mode frame reading the requested bypassPermissions');
    }
    if (!armC.notice || armC.notice.liveMode !== 'bypassPermissions' || armC.notice.displayedMode !== 'default') {
      throw new Error(`arm C did not render the live-vs-displayed notice: ${JSON.stringify(armC.notice)}`);
    }
    if (armC2.noticeVisible) throw new Error('arm C2 notice did not clear when the live reading agreed again');
    if (armC2.appliedPermissionMode !== 'default') throw new Error(`arm C2 page did not apply default: ${armC2.appliedPermissionMode}`);

    if (armD.appliedPermissionMode !== 'bypassPermissions') throw new Error(`arm D page did not apply bypassPermissions: ${armD.appliedPermissionMode}`);
    if (!armD.permissionModeFrames.some((f) => f.permissionMode === 'bypassPermissions')) {
      throw new Error(`arm D produced no permission_mode frame reading bypassPermissions: ${JSON.stringify(armD.permissionModeFrames)}`);
    }
    if (!armD.acp.setModeMatches) throw new Error('arm D sent no session/set_mode bypassPermissions');
    if (!armD.acp.currentModeUpdateMatches) throw new Error('arm D got no current_mode_update bypassPermissions');
    if (!armD.cliPermissionModeMatches) throw new Error('arm D CLI log has no SandboxFinalState permissionMode=bypassPermissions');

    if (!armE.errorFrames.some((f) => String(f?.code ?? '') === 'CODEBUDDY_MODE_SET_FAILED')) {
      throw new Error(`arm E produced no CODEBUDDY_MODE_SET_FAILED error: ${JSON.stringify(armE.errorFrames)}`);
    }
    if (armE.complete?.exitCode !== 1) throw new Error(`arm E complete was not exitCode 1: ${JSON.stringify(armE.complete)}`);
    if (armE.toolResultFrames.length !== 0) throw new Error('arm E ran a tool under an unconfirmed mode');
    if (!armE.acp.hasSetModeIllegal) throw new Error('arm E never sent the illegal mode to the real CLI');
    if (armE.acp.hasSessionPrompt) throw new Error('arm E wrote a session/prompt after the mode was refused');
    if (!armE.readableFailureVisible) throw new Error('arm E failure was not readable on the page');

    const hosts = await api(baseUrl, '/api/session-hosts', { token });
    const hostRows = hosts.body?.data?.hosts ?? hosts.body?.hosts ?? [];
    const ourHost = hostRows.find((h) => (h?.bindings ?? []).some((b) => b?.appSessionId === appSessionId)) ?? hostRows[0];
    evidence.hostPid = ourHost?.pid ?? null;
    evidence.hostAlive = typeof evidence.hostPid === 'number' ? pidAlive(evidence.hostPid) : null;

    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'ws-frames.jsonl'), (await wsFrames()).map((f) => JSON.stringify(f)).join('\n') + '\n');
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'acp-frames.log'), fs.readFileSync(acpLogPath));
    fs.copyFileSync(logPath, path.join(EVIDENCE_ROOT, 'server.log'));
    const cliAll = listCliLogFiles(path.join(home, '.codebuddy', 'logs')).map((file) => {
      try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
    }).join('\n');
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'cli-log-sandbox-lines.txt'), sandboxLines(cliAll).join('\n') + '\n');
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'readings.json'), JSON.stringify(evidence, null, 2) + '\n');
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'probe.mjs'), fs.readFileSync(fileURLToPath(import.meta.url)));
    console.log(JSON.stringify({
      pass: true,
      defaultBaseline: armA.permissionModeFrames.map((f) => f.permissionMode),
      bypassSwitch: armB.permissionModeFrames.map((f) => f.permissionMode),
      switchToDefault: armB2.permissionModeFrames.map((f) => f.permissionMode),
      mismatchNotice: armC.notice,
      switchBackToBypass: armD.permissionModeFrames.map((f) => f.permissionMode),
      invalid: { error: armE.errorFrames.map((f) => f.code), complete: armE.complete?.exitCode, prompt: armE.acp.hasSessionPrompt },
    }, null, 2));
    console.log('[probe] ALL DOD READINGS PRESENT');
  } finally {
    await stop();
    await browser?.close().catch(() => undefined);
    console.log(`[probe] server log: ${logPath}`);
  }
}

main().catch((error) => {
  console.error('[probe] FAILED:', error?.stack ?? error);
  process.exitCode = 1;
});
