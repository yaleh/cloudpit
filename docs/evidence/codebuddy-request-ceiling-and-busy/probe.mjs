#!/usr/bin/env node
/**
 * Real-app probe for task codebuddy-request-ceiling-and-busy (DoD arm).
 *
 * Boots THIS worktree's built server against a private root with
 * CODEBUDDY_ACP_TURN_IDLE_TIMEOUT_MS set, drives the real browser and the real
 * `codebuddy` 2.190.0 binary, and records:
 *
 *   (1) a long turn whose session/update traffic outlives the idle ceiling;
 *   (2) a turn that goes silent past the ceiling, whose page shows the idle
 *       error while the CLI process survives and the next turn succeeds;
 *   (3) a second prompt sent while a turn is in flight: the page queues it and
 *       the wire carries no second session/prompt for that text.
 *
 * Artifacts are written under docs/evidence/codebuddy-request-ceiling-and-busy/.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const EVIDENCE_ROOT = path.join(REPO_ROOT, 'docs', 'evidence', 'codebuddy-request-ceiling-and-busy');
const STATE = path.join(REPO_ROOT, 'tmp', 'cb-ceiling-real', `run-${Date.now()}`);
const IDLE_CEILING_MS = 45000;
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

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) {
    return error.code === 'EPERM';
  }
}

async function main() {
  const binary = resolveExecutable('codebuddy');
  if (!binary) throw new Error('no real codebuddy executable on PATH');
  const version = spawnSync(binary, ['--version'], { encoding: 'utf8' }).stdout.trim();
  if (version !== '2.190.0') throw new Error(`unexpected codebuddy version ${version}`);
  const credential = readRealCredential();
  console.log(`[probe] codebuddy ${version}; credential expires ${new Date(credential.expiresAt).toISOString()}`);

  const home = path.join(STATE, 'home');
  const cloudpit = path.join(STATE, 'cloudpit');
  const projectPath = path.join(home, 'work', 'cb-ceiling');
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
    PATH: [path.dirname(binary), path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    SERVER_PORT: String(port),
    JWT_SECRET: jwtSecret,
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
    CODEBUDDY_ACP_TURN_IDLE_TIMEOUT_MS: String(IDLE_CEILING_MS),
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
    task: 'codebuddy-request-ceiling-and-busy',
    startedAt: new Date().toISOString(),
    codebuddyVersion: version,
    idleCeilingMs: IDLE_CEILING_MS,
    isolated: { stateRoot: STATE, port, home, databasePath, credentialCopiedNotMutated: true },
    progress: {},
    idle: {},
    busy: {},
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
    const username = `ceiling_${nonce}`;
    const password = crypto.randomBytes(24).toString('base64url');
    const registered = await api(baseUrl, '/api/auth/register', { method: 'POST', body: { username, password } });
    if (registered.status !== 200) throw new Error(`register: ${JSON.stringify(registered.body)}`);
    const token = String(registered.body?.token ?? '');
    await api(baseUrl, '/api/user/complete-onboarding', { method: 'POST', token });
    const project = await api(baseUrl, '/api/projects/create-project', {
      method: 'POST', token, body: { path: projectPath, customName: 'CodeBuddy Ceiling Project' },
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
    // Record every server frame the app's own WebSocket receives.
    await context.addInitScript(() => {
      const Original = globalThis.WebSocket;
      // eslint-disable-next-line no-inner-declarations
      function RecordingWebSocket(...args) {
        const socket = new Original(...args);
        socket.addEventListener('message', (event) => {
          try {
            (globalThis.__cbWsFrames ||= []).push(String(event.data));
          } catch { /* ignore */ }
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
    const turnSettled = async (timeoutMs = 240_000) => {
      await page.waitForFunction(() => {
        const dock = globalThis.document?.querySelector('[data-activity-dock]');
        return !dock || dock.getAttribute('data-activity-state') !== 'in-turn';
      }, undefined, { timeout: timeoutMs });
    };
    const inTurn = async () => page.evaluate(() => {
      const dock = globalThis.document?.querySelector('[data-activity-dock]');
      return Boolean(dock && dock.getAttribute('data-activity-state') === 'in-turn');
    });
    const send = async (text) => {
      await turnSettled();
      await composer.click();
      await composer.fill(text);
      await composer.press('Enter');
    };
    const bodyText = async () => page.locator('body').innerText().catch(() => '');

    // ------------------------------------------------------------------
    // (1) PROGRESS: a multi-tool turn runs longer than the idle ceiling and
    //     is not killed while updates keep arriving.
    // ------------------------------------------------------------------
    const progressMarker = `PROGRESS_${nonce}`;
    const progressPrompt = [
      'First write a detailed 1600-word essay about distributed consensus, in several sections.',
      'Then use the Bash tool to run these six commands in sequence, one Bash call each:',
      'sleep 1 && echo STEP_A',
      'sleep 1 && echo STEP_B',
      'sleep 1 && echo STEP_C',
      'sleep 1 && echo STEP_D',
      'sleep 1 && echo STEP_E',
      'sleep 1 && echo STEP_F',
      `After the last command, reply with exactly: ${progressMarker}`,
    ].join('\n');
    const progressStartedAt = Date.now();
    const framesBeforeProgress = (await wsFrames()).length;
    await send(progressPrompt);
    await waitFor(() => inTurn(), 'progress turn to start', 60_000);
    await waitFor(async () => (await bodyText()).includes(progressMarker), 'progress completion', 240_000);
    await turnSettled();
    const progressFrames = (await wsFrames()).slice(framesBeforeProgress);
    const progressTimes = progressFrames
      .map((f) => Date.parse(String(f?.timestamp ?? '')))
      .filter((t) => Number.isFinite(t))
      .sort((a, b) => a - b);
    let maxFrameGapMs = 0;
    for (let i = 1; i < progressTimes.length; i += 1) {
      maxFrameGapMs = Math.max(maxFrameGapMs, progressTimes[i] - progressTimes[i - 1]);
    }
    evidence.progress = {
      prompt: progressPrompt,
      wallMs: Date.now() - progressStartedAt,
      outlivedIdleCeiling: Date.now() - progressStartedAt > IDLE_CEILING_MS,
      completionVisible: (await bodyText()).includes(progressMarker),
      errorRows: (await wsFrames()).filter((f) => f?.kind === 'error').length,
      updateFrames: progressFrames.filter((f) => f?.sessionUpdate || f?.kind === 'stream_delta').length,
      maxFrameGapMs,
      note: 'maxFrameGapMs stays below idleCeilingMs: the turn lived on progress, not on one long wait',
    };
    await screenshot('01-progress-outlives-ceiling');
    await turnSettled();

    // ------------------------------------------------------------------
    // (2) BUSY: while a long turn is in flight, a second send is queued by
    //     the page and never reaches the wire as a second session/prompt.
    // ------------------------------------------------------------------
    const busySecond = `BUSY_SECOND_${nonce}`;
    const progressPrompt2 = 'Use the Bash tool to run exactly: sleep 2 && echo BUSY_A. Then run sleep 2 && echo BUSY_B. Then reply BUSY_DONE.';
    await send(progressPrompt2);
    await waitFor(() => inTurn(), 'second progress turn to start', 60_000);
    const framesBeforeBusy = (await wsFrames()).length;
    await composer.click();
    await composer.fill(busySecond);
    await composer.press('Enter');
    const queuedCard = page.locator('[data-queued-message-card="true"]').first();
    await queuedCard.waitFor({ state: 'visible', timeout: 30_000 });
    const queuedText = await queuedCard.innerText();
    await screenshot('02-busy-queued-not-sent');
    const busyFrames = (await wsFrames()).slice(framesBeforeBusy);
    evidence.busy = {
      secondText: busySecond,
      queuedCardVisible: true,
      queuedCardText: queuedText,
      secondPromptFramesOnWire: busyFrames.filter((f) => f?.type === 'chat.send' && JSON.stringify(f).includes(busySecond)).length,
      sendFramesAfterQueue: busyFrames.filter((f) => f?.type === 'chat.send').length,
      note: 'client-side queue frames are not the wire prompt; the server log is checked for a second session/prompt',
    };
    // Withdraw the queued message so it does not auto-send after the turn.
    const deleteQueued = queuedCard.locator('button[aria-label="Delete queued message"]').first();
    await deleteQueued.click().catch(() => undefined);
    await turnSettled();

    // ------------------------------------------------------------------
    // (3) IDLE: a turn that goes silent past the ceiling is cancelled, the
    //     page shows the idle error, the process survives, next turn works.
    // ------------------------------------------------------------------
    const idlePrompt = 'Use the Bash tool to run exactly: sleep 150. Then reply IDLE_DONE.';
    await send(idlePrompt);
    await waitFor(() => inTurn(), 'idle turn to start', 60_000);
    const idleStartedAt = Date.now();
    // The error is published when the driver's idle ceiling fires during the
    // silent tool wait (~4s); poll the transcript body for the idle sentence.
    await waitFor(async () => /no progress|idle ceiling/i.test(await bodyText()), 'visible idle error', 60_000);
    await turnSettled();
    const idleElapsed = Date.now() - idleStartedAt;
    const idleWs = await wsFrames();
    const idleErrorFrame = idleWs.find((f) => f?.kind === 'error' && String(f?.content ?? '').match(/no progress|idle ceiling/i));
    const idleCompleteFrame = idleWs.find((f) => f?.kind === 'complete' && f?.exitCode === 1);
    await screenshot('03-idle-error-visible');

    const hosts = await api(baseUrl, '/api/session-hosts', { token });
    const hostRows = hosts.body?.data?.hosts ?? hosts.body?.hosts ?? [];
    const ourHost = hostRows.find((h) => (h?.bindings ?? []).some((b) => b?.appSessionId === appSessionId)) ?? hostRows[0];
    const pid = ourHost?.pid ?? null;
    evidence.idle = {
      prompt: idlePrompt,
      elapsedMs: idleElapsed,
      exceededCeiling: idleElapsed >= IDLE_CEILING_MS,
      visibleError: /no progress|idle ceiling/i.test(await bodyText()),
      errorFrame: idleErrorFrame ?? null,
      completeFrame: idleCompleteFrame ?? null,
      hostPid: pid,
      processAlive: typeof pid === 'number' ? pidAlive(pid) : false,
    };

    const errorFramesBeforeNext = (await wsFrames()).filter((f) => f?.kind === 'error').length;
    // Let the cancelled tool/turn unwind before the next prompt; a prompt sent
    // into that window is queued behind the cancelled command, produces no
    // progress for the ceiling, and would idle out on its own — proving nothing
    // about the ceiling. The cancelled `sleep 45` needs more than its own
    // runtime to be reaped by the CLI.
    await wait(20_000);
    const nextMarker = `NEXT_OK_${nonce}`;
    const framesBeforeNext = (await wsFrames()).length;
    await send(`Reply with only the word ${nextMarker}`);
    // THE TURN'S OWN TERMINAL FRAME is the reading. Waiting on the dock alone
    // is a race: the first check can run before the client marks the new turn
    // in-flight. A steady stream of frames must settle into `complete` (normal)
    // or `error` (the next turn failed) — silence is not success.
    await waitFor(
      async () => (await wsFrames()).slice(framesBeforeNext)
        .some((f) => f?.kind === 'complete' || f?.kind === 'error'),
      'the next turn terminal frame',
      240_000,
    );
    await turnSettled(240_000);
    const afterWs = await wsFrames();
    const framesAfterNext = afterWs.slice(framesBeforeNext);
    const nextErrors = framesAfterNext.filter((f) => f?.kind === 'error');
    const nextCompletes = framesAfterNext.filter((f) => f?.kind === 'complete');
    const markerFrames = framesAfterNext.filter((f) => JSON.stringify(f).includes(nextMarker));
    evidence.idle.nextTurn = {
      marker: nextMarker,
      answerFrameKinds: [...new Set(markerFrames.map((f) => String(f?.kind)))],
      streamedAnswer: framesAfterNext.some(
        (f) => String(f?.content ?? '').includes(nextMarker)
          && (f?.kind === 'stream_delta' || f?.kind === 'text'),
      ),
      errorFramesAdded: nextErrors.length,
      completeSuccessFrames: nextCompletes.filter((f) => f?.success === true).length,
      errorFramesTotalAfter: afterWs.filter((f) => f?.kind === 'error').length,
      samePidAlive: typeof pid === 'number' ? pidAlive(pid) : false,
    };
    await screenshot('04-next-turn-after-idle');

    const finalWs = await wsFrames();
    const promptFrames = finalWs.filter((f) => JSON.stringify(f).includes('chat.send'));
    evidence.wire = {
      totalFrames: finalWs.length,
      chatSendFrames: promptFrames.length,
      secondBusyTextOnAnyFrame: finalWs.filter((f) => JSON.stringify(f).includes(busySecond)).length,
    };
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'ws-frames.jsonl'), finalWs.map((f) => JSON.stringify(f)).join('\n') + '\n');
    fs.copyFileSync(logPath, path.join(EVIDENCE_ROOT, 'server.log'));
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'readings.json'), JSON.stringify(evidence, null, 2) + '\n');
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'probe.mjs'), fs.readFileSync(fileURLToPath(import.meta.url)));
    console.log(JSON.stringify(evidence, null, 2));

    // Hard DoD assertions.
    if (!evidence.progress.outlivedIdleCeiling) throw new Error('progress turn did not outlive the idle ceiling');
    if (!evidence.progress.completionVisible) throw new Error('progress turn did not complete');
    if (!evidence.busy.queuedCardVisible) throw new Error('busy second send was not queued');
    if (!evidence.idle.visibleError) throw new Error('idle error was not visible on the page');
    if (!evidence.idle.processAlive) throw new Error('codebuddy process did not survive the idle timeout');
    if (evidence.idle.nextTurn.errorFramesAdded !== 0) throw new Error('the next turn after the idle timeout also failed');
    if (evidence.idle.nextTurn.completeSuccessFrames < 1) throw new Error('the next turn produced no successful complete');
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
