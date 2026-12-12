#!/usr/bin/env node
/**
 * Real-app probe for task codebuddy-permission-always-allow (DoD arm).
 *
 * Boots THIS worktree's built server against a private root, drives the real
 * browser and the real `codebuddy` 2.190.0 binary, and measures the persistent
 * allow end to end:
 *
 *   (A) UI arm — permission mode "Default Mode" (Ask); a Bash prompt shows the
 *       approval card; "Always allow" is clicked; the same Bash tool is called a
 *       second time and must NOT show a card, and both commands' markers must be
 *       visible in the transcript.
 *   (B) MCP arm — the first card is answered through the real `/mcp`
 *       `approval_answer` tool with `scope:"always"`; the second same-tool call
 *       must likewise run unprompted.
 *
 * A `codebuddy` wrapper on the isolated PATH records the ACP stdin/stdout bytes,
 * so the reply frame's `optionId:"allow_always"` is a reading, not an inference.
 *
 * Artifacts are written under docs/evidence/codebuddy-permission-always-allow/.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
const EVIDENCE_ROOT = path.join(REPO_ROOT, 'docs', 'evidence', 'codebuddy-permission-always-allow');
const STATE = path.join(REPO_ROOT, 'tmp', 'cb-permission-always', `run-${Date.now()}`);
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
function writeFrameLoggerBin(directory, realBinary, logPath) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const wrapper = path.join(directory, 'codebuddy');
  fs.writeFileSync(wrapper, `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
const logPath = process.env.CB_ACP_FRAME_LOG || '/tmp/cb-acp-wrapper-fallback.log';
const log = createWriteStream(logPath, { flags: 'a' });
log.write(JSON.stringify({ boot: true, argv: process.argv.slice(2), path: process.env.PATH, real: process.env.CB_REAL_BINARY }) + '\\n');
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

async function main() {
  const realBinary = resolveExecutable('codebuddy');
  if (!realBinary) throw new Error('no real codebuddy executable on PATH');
  const version = spawnSync(realBinary, ['--version'], { encoding: 'utf8' }).stdout.trim();
  if (version !== '2.190.0') throw new Error(`unexpected codebuddy version ${version}`);
  const credential = readRealCredential();
  console.log(`[probe] codebuddy ${version}; credential expires ${new Date(credential.expiresAt).toISOString()}`);

  const home = path.join(STATE, 'home');
  const cloudpit = path.join(STATE, 'cloudpit');
  const projectA = path.join(home, 'work', 'cb-always-a');
  const projectB = path.join(home, 'work', 'cb-always-b');
  for (const directory of [
    home,
    path.join(home, '.config', 'cloudpit'),
    path.join(home, '.local', 'share'),
    path.join(home, '.local', 'state'),
    path.join(home, '.cache'),
    path.join(home, '.claude', 'projects'),
    projectA,
    projectB,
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
  const binDir = path.dirname(writeFrameLoggerBin(path.join(STATE, 'bin'), realBinary, acpLogPath));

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
    CB_REAL_BINARY: realBinary,
    CB_ACP_FRAME_LOG: acpLogPath,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    SERVER_PORT: String(port),
    JWT_SECRET: jwtSecret,
    MCP_ENABLED: 'true',
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
  };
  const serverEntry = path.join(REPO_ROOT, 'dist-server', 'server', 'index.js');
  if (!fs.existsSync(serverEntry)) throw new Error('dist-server missing; run npm run build:server');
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

  const nonce = crypto.randomBytes(4).toString('hex');
  const evidence = {
    task: 'codebuddy-permission-always-allow',
    startedAt: new Date().toISOString(),
    codebuddyVersion: version,
    isolated: { stateRoot: STATE, port, home, databasePath, credentialCopiedNotMutated: true },
    uiArm: {},
    mcpArm: {},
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

    const username = `always_${nonce}`;
    const password = crypto.randomBytes(24).toString('base64url');
    const registered = await api(baseUrl, '/api/auth/register', { method: 'POST', body: { username, password } });
    if (registered.status !== 200) throw new Error(`register: ${JSON.stringify(registered.body)}`);
    const token = String(registered.body?.token ?? '');
    await api(baseUrl, '/api/user/complete-onboarding', { method: 'POST', token });

    const createSessionFor = async (projectPath, customName) => {
      const project = await api(baseUrl, '/api/projects/create-project', {
        method: 'POST', token, body: { path: projectPath, customName },
      });
      if (project.status !== 200) throw new Error(`create project: ${JSON.stringify(project.body)}`);
      const created = await api(baseUrl, '/api/providers/sessions', {
        method: 'POST', token, body: { provider: 'codebuddy', projectPath, lifecycleMode: 'resident' },
      });
      if (created.status !== 201) throw new Error(`create session: ${JSON.stringify(created.body)}`);
      const appSessionId = String(created.body?.data?.sessionId ?? '');
      if (!appSessionId) throw new Error('no app session id');
      return { appSessionId, projectPath };
    };
    const sessionA = await createSessionFor(projectA, 'CodeBuddy Always A');
    const sessionB = await createSessionFor(projectB, 'CodeBuddy Always B');
    evidence.sessions = { ui: sessionA.appSessionId, mcp: sessionB.appSessionId };

    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    await context.addInitScript(() => {
      const Original = globalThis.WebSocket;
      // eslint-disable-next-line no-inner-declarations
      function RecordingWebSocket(...args) {
        const socket = new Original(...args);
        socket.addEventListener('message', (event) => {
          try { (globalThis.__cbWsFrames ||= []).push(String(event.data)); } catch { /* ignore */ }
        });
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

    const openSession = async (appSessionId) => {
      await page.goto(`${baseUrl}/session/${appSessionId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      const composer = page.locator('textarea[placeholder*="CodeBuddy"]').first();
      await composer.waitFor({ state: 'visible', timeout: 60_000 });
      return composer;
    };
    const screenshot = async (name) => {
      const target = path.join(EVIDENCE_ROOT, `${name}.png`);
      await page.screenshot({ path: target, fullPage: true });
      evidence.screenshots.push(path.relative(REPO_ROOT, target));
    };
    const wsFrames = async () => page.evaluate(() => (globalThis.__cbWsFrames ?? []).map((line) => {
      try { return JSON.parse(line); } catch { return { unparsed: String(line).slice(0, 200) }; }
    }));
    const turnSettled = async (timeoutMs = 240_000) => {
      await page.waitForFunction(() => {
        const dock = globalThis.document?.querySelector('[data-activity-dock]');
        return !dock || dock.getAttribute('data-activity-state') !== 'in-turn';
      }, undefined, { timeout: timeoutMs });
    };
    const bodyText = async () => page.locator('body').innerText().catch(() => '');
    const send = async (composer, text) => {
      await turnSettled();
      await composer.click();
      await composer.fill(text);
      await composer.press('Enter');
    };
    /** Picks the provider's "Default Mode" (ACP `default` = Ask) from the composer menu. */
    const selectDefaultMode = async () => {
      const trigger = page.locator('button[aria-label*="actions be approved"]').first();
      await trigger.waitFor({ state: 'visible', timeout: 60_000 });
      await trigger.click();
      const item = page.getByText('Default Mode', { exact: true }).first();
      await item.waitFor({ state: 'visible', timeout: 30_000 });
      await item.click();
      return { triggerAria: await trigger.getAttribute('aria-label') };
    };
    /** Waits for the next approval card, returning its request id from the wire. */
    const waitForCard = async (framesBefore) => {
      const card = page.locator('text=Permission required').first();
      await card.waitFor({ state: 'visible', timeout: 180_000 });
      const frames = await wsFrames();
      const request = [...frames.slice(framesBefore)].reverse().find((f) => f?.kind === 'permission_request');
      return { card, requestId: request?.requestId ?? null };
    };
    /**
     * Waits for a turn to end or a new card, whichever comes first. Returns
     * which one happened, plus the frames produced in the window.
     */
    const settleOrPrompt = async (framesBefore, timeoutMs = 240_000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const fresh = (await wsFrames()).slice(framesBefore);
        const prompt = fresh.find((f) => f?.kind === 'permission_request');
        if (prompt) return { outcome: 'permission_request', fresh, prompt };
        const terminal = fresh.find((f) => f?.kind === 'complete' || f?.kind === 'error');
        const dock = await page.evaluate(() => {
          const el = globalThis.document?.querySelector('[data-activity-dock]');
          return el ? el.getAttribute('data-activity-state') : null;
        });
        if (terminal && dock !== 'in-turn') return { outcome: 'settled', fresh, terminal };
        if (Date.now() >= deadline) return { outcome: 'timeout', fresh };
        await wait(250);
      }
    };

    // ------------------------------------------------------------------
    // (A) UI ARM: Always allow clicked by the person.
    // ------------------------------------------------------------------
    const markerA1 = `CB_ALWAYS_${nonce}_ONE`;
    const markerA2 = `CB_ALWAYS_${nonce}_TWO`;
    const composerA = await openSession(sessionA.appSessionId);
    evidence.uiArm.modeSelection = await selectDefaultMode();

    const framesBeforeA1 = (await wsFrames()).length;
    await send(composerA, `Use the Bash tool to run exactly: echo ${markerA1}. Then reply TURN_ONE_DONE.`);
    const cardA1 = await waitForCard(framesBeforeA1);
    evidence.uiArm.firstRequestId = cardA1.requestId;
    evidence.uiArm.cardVisible = true;
    const alwaysButton = page.getByRole('button', { name: 'Always allow' }).first();
    await alwaysButton.waitFor({ state: 'visible', timeout: 30_000 });
    evidence.uiArm.alwaysButtonVisible = true;
    await screenshot('01-ui-first-approval-card');
    await alwaysButton.click();
    await turnSettled();
    const afterA1 = (await wsFrames()).slice(framesBeforeA1);
    const ranA1 = afterA1.filter((f) => f?.kind === 'tool_result' && JSON.stringify(f).includes(markerA1));
    const bodyA1 = await bodyText();
    await screenshot('02-ui-first-tool-ran');
    evidence.uiArm.first = {
      prompt: `Use the Bash tool to run exactly: echo ${markerA1}. Then reply TURN_ONE_DONE.`,
      marker: markerA1,
      toolResultFrames: ranA1.length,
      markerVisibleInTranscript: bodyA1.includes(markerA1),
      permissionResolvedFrames: afterA1.filter((f) => f?.kind === 'permission_resolved').length,
    };

    const framesBeforeA2 = (await wsFrames()).length;
    await send(composerA, `Use the Bash tool to run exactly: echo ${markerA2}. Then reply TURN_TWO_DONE.`);
    const settleA2 = await settleOrPrompt(framesBeforeA2);
    if (settleA2.outcome === 'permission_request') {
      // The grant did not persist. Reject so the turn ends, and record the failure.
      const deny = page.getByRole('button', { name: 'Deny' }).first();
      await deny.click().catch(() => undefined);
      await turnSettled().catch(() => undefined);
    }
    const bodyA2 = await bodyText();
    const ranA2 = settleA2.fresh.filter((f) => f?.kind === 'tool_result' && JSON.stringify(f).includes(markerA2));
    await screenshot('03-ui-second-same-tool-no-card');
    evidence.uiArm.second = {
      prompt: `Use the Bash tool to run exactly: echo ${markerA2}. Then reply TURN_TWO_DONE.`,
      marker: markerA2,
      outcome: settleA2.outcome,
      promptedAgain: settleA2.outcome === 'permission_request',
      toolResultFrames: ranA2.length,
      markerVisibleInTranscript: bodyA2.includes(markerA2),
      permissionRequestFrames: settleA2.fresh.filter((f) => f?.kind === 'permission_request').length,
    };
    evidence.uiArm.pass = evidence.uiArm.first.markerVisibleInTranscript
      && evidence.uiArm.first.toolResultFrames > 0
      && evidence.uiArm.second.promptedAgain === false
      && evidence.uiArm.second.markerVisibleInTranscript;

    // ------------------------------------------------------------------
    // (B) MCP ARM: the first card answered through the real /mcp tool.
    // ------------------------------------------------------------------
    const markerB1 = `CB_MCP_${nonce}_ONE`;
    const markerB2 = `CB_MCP_${nonce}_TWO`;
    const composerB = await openSession(sessionB.appSessionId);
    evidence.mcpArm.modeSelection = await selectDefaultMode();

    const framesBeforeB1 = (await wsFrames()).length;
    await send(composerB, `Use the Bash tool to run exactly: echo ${markerB1}. Then reply MCP_ONE_DONE.`);
    const cardB1 = await waitForCard(framesBeforeB1);
    await screenshot('04-mcp-first-approval-card');

    const tokenResponse = await api(baseUrl, '/api/settings/access-tokens', {
      method: 'POST',
      token,
      body: { name: `always-${nonce}`, scopes: ['cloudpit:read', 'cloudpit:approve'], expiresInDays: 7 },
    });
    if (!tokenResponse.ok) throw new Error(`mint token: ${JSON.stringify(tokenResponse.body)}`);
    const mcpToken = String(
      tokenResponse.body?.token?.plaintext
      ?? tokenResponse.body?.data?.token?.plaintext
      ?? '',
    );
    if (!mcpToken) throw new Error(`no token in mint response: ${JSON.stringify(tokenResponse.body)}`);

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${mcpToken}` } },
    });
    const mcp = new Client({ name: 'codebuddy-always-dod', version: '0.0.0' });
    await mcp.connect(transport);

    const answer = await mcp.callTool({
      name: 'approval_answer',
      arguments: { requestId: cardB1.requestId, allow: true, scope: 'always' },
    });
    evidence.mcpArm.answer = {
      requestId: cardB1.requestId,
      isError: answer?.isError === true,
      text: Array.isArray(answer?.content)
        ? answer.content.map((block) => block?.text ?? '').join('')
        : '',
      structuredContent: answer?.structuredContent ?? null,
    };
    await turnSettled();
    const afterB1 = (await wsFrames()).slice(framesBeforeB1);
    const bodyB1 = await bodyText();
    await screenshot('05-mcp-first-tool-ran');
    evidence.mcpArm.first = {
      marker: markerB1,
      markerVisibleInTranscript: bodyB1.includes(markerB1),
      toolResultFrames: afterB1.filter((f) => f?.kind === 'tool_result' && JSON.stringify(f).includes(markerB1)).length,
    };

    const framesBeforeB2 = (await wsFrames()).length;
    await send(composerB, `Use the Bash tool to run exactly: echo ${markerB2}. Then reply MCP_TWO_DONE.`);
    const settleB2 = await settleOrPrompt(framesBeforeB2);
    if (settleB2.outcome === 'permission_request') {
      const deny = page.getByRole('button', { name: 'Deny' }).first();
      await deny.click().catch(() => undefined);
      await turnSettled().catch(() => undefined);
    }
    const bodyB2 = await bodyText();
    await screenshot('06-mcp-second-same-tool-no-card');
    evidence.mcpArm.second = {
      marker: markerB2,
      outcome: settleB2.outcome,
      promptedAgain: settleB2.outcome === 'permission_request',
      markerVisibleInTranscript: bodyB2.includes(markerB2),
      toolResultFrames: settleB2.fresh.filter((f) => f?.kind === 'tool_result' && JSON.stringify(f).includes(markerB2)).length,
      permissionRequestFrames: settleB2.fresh.filter((f) => f?.kind === 'permission_request').length,
    };
    evidence.mcpArm.pass = !evidence.mcpArm.answer.isError
      && evidence.mcpArm.first.markerVisibleInTranscript
      && evidence.mcpArm.second.promptedAgain === false
      && evidence.mcpArm.second.markerVisibleInTranscript;

    await transport.close().catch(() => undefined);

    // Stop the server first: its resident-host shutdown is what ends the
    // recording wrappers and flushes their append streams to the log.
    await stop();
    await wait(500);

    // ACP frames: the bridge's reply to session/request_permission must select
    // the request-carried `allow_always` option id.
    const acpLog = fs.readFileSync(acpLogPath, 'utf8');
    const acpLines = acpLog.split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch { return { dir: 'unparsed', chunk: line.slice(0, 500) }; }
    });
    const clientFrames = acpLines.filter((row) => row.dir === 'client->agent').map((row) => row.chunk).join('');
    const agentFrames = acpLines.filter((row) => row.dir === 'agent->client').map((row) => row.chunk).join('');
    evidence.acp = {
      logPath: path.relative(REPO_ROOT, acpLogPath),
      requestPermissionFrames: (agentFrames.match(/"session\/request_permission"/g) ?? []).length,
      allowAlwaysOptionOffered: (agentFrames.match(/"optionId":"allow_always"/g) ?? []).length,
      allowAlwaysOptionSelected: (clientFrames.match(/"optionId":"allow_always"/g) ?? []).length,
      allowOnceOptionSelected: (clientFrames.match(/"optionId":"allow"/g) ?? []).length,
    };

    evidence.pageErrors = pageErrors;
    const wsAll = await wsFrames();
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'ws-frames.jsonl'), `${wsAll.map((frame) => JSON.stringify(frame)).join('\n')}\n`);
    fs.copyFileSync(acpLogPath, path.join(EVIDENCE_ROOT, 'acp-frames.log'));
    fs.copyFileSync(logPath, path.join(EVIDENCE_ROOT, 'server-log.txt'));
    evidence.pass = Boolean(evidence.uiArm.pass && evidence.mcpArm.pass);
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'readings.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    console.log(`[probe] ${JSON.stringify({ pass: evidence.pass, ui: evidence.uiArm.pass, mcp: evidence.mcpArm.pass, acp: evidence.acp }, null, 2)}`);
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    await stop();
  }
}

main().catch((error) => {
  console.error('[probe] FAILED', error);
  process.exitCode = 1;
});
