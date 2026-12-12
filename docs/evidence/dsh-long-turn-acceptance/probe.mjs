#!/usr/bin/env node
/**
 * Real-app probe for task dsh-long-turn-acceptance (DoD arm).
 *
 * Boots THIS worktree's built server against a private data root, configures
 * the DSH provider with the operator's local LiteLLM route, launches the real
 * pinned `@deepseek-ai/dsh@0.2.2-rc.5` through the product's resident ACP host
 * driver, and drives the real browser:
 *
 *   (1) PROGRESS — a turn with several Bash calls (each `sleep 20`) plus a long
 *       streamed answer runs well past the old fixed 120s request ceiling while
 *       `session/update` frames keep arriving. The page must show the final
 *       marker and NO 120s timeout error.
 *   (2) IDLE — a turn that runs `sleep 45` goes silent past the configured idle
 *       window (30s). The page must show the coded idle error, the host pid must
 *       survive, and the next turn must succeed on the same process.
 *
 * Artifacts land under docs/evidence/dsh-long-turn-acceptance/.
 * The credential is read from the operator's existing DSH profile and copied
 * into the isolated server's settings store; it is never printed or written to
 * an evidence file.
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
const EVIDENCE_ROOT = path.join(REPO_ROOT, 'docs', 'evidence', 'dsh-long-turn-acceptance');
const STATE = path.join(REPO_ROOT, 'tmp', 'dsh-long-turn-acceptance', `run-${Date.now()}`);
const IDLE_MS = Number(process.env.DSH_EVIDENCE_IDLE_MS ?? 30_000);
const OLD_FIXED_CEILING_MS = Number(process.env.DSH_EVIDENCE_OLD_CEILING_MS ?? 120_000);
const PROGRESS_STEPS = Number(process.env.DSH_EVIDENCE_PROGRESS_STEPS ?? 7);
const PROGRESS_SLEEP_SECONDS = Number(process.env.DSH_EVIDENCE_PROGRESS_SLEEP ?? 20);
const IDLE_SLEEP_SECONDS = Number(process.env.DSH_EVIDENCE_IDLE_SLEEP ?? 45);
const POST_IDLE_WAIT_MS = Number(process.env.DSH_EVIDENCE_POST_IDLE_WAIT_MS ?? 25_000);
const TURN_TIMEOUT_MS = 600_000;

fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
fs.mkdirSync(EVIDENCE_ROOT, { recursive: true });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, label, timeoutMs = 60_000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await wait(intervalMs);
  }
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

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** The operator's configured DSH route + credential (never logged). */
function readLiveDshProfile() {
  const profilePath = path.join(os.homedir(), '.config', 'cloudpit', 'dsh', 'users', '1', 'profile.json');
  if (!fs.existsSync(profilePath)) throw new Error(`no DSH profile at ${profilePath}`);
  const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  const secretPath = path.join(path.dirname(profilePath), 'secrets', String(profile.credentialRef));
  const apiKey = fs.readFileSync(secretPath, 'utf8').trim();
  if (!apiKey) throw new Error('the configured DSH credential is empty');
  return { endpoint: profile.endpoint, apiKey };
}

async function api(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.ifMatch ? { 'If-Match': `"${options.ifMatch}"` } : {}),
      ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(60_000),
  });
  let body = {};
  try { body = await response.json(); } catch { body = {}; }
  return { status: response.status, ok: response.ok, body, etag: response.headers.get('etag') };
}

function newestDshJournal(root) {
  const found = [];
  const walk = (directory) => {
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/^session\.v\d+\.jsonl$/.test(entry.name)) {
        found.push({ file: full, mtimeMs: fs.statSync(full).mtimeMs });
      }
    }
  };
  walk(root);
  found.sort((left, right) => right.mtimeMs - left.mtimeMs);
  return found[0]?.file ?? null;
}

async function main() {
  const live = readLiveDshProfile();
  const { endpoint, apiKey } = live;
  if (endpoint.kind !== 'litellm') throw new Error(`expected a litellm DSH endpoint, got ${endpoint.kind}`);
  console.log(`[probe] DSH route ${endpoint.baseURL} model=${endpoint.model}; idle window ${IDLE_MS}ms`);

  const home = path.join(STATE, 'home');
  const cloudpit = path.join(STATE, 'cloudpit');
  const dshHome = path.join(STATE, 'dsh-home');
  const projectPath = path.join(home, 'work', 'dsh-watchdog');
  for (const directory of [
    home,
    path.join(home, '.config', 'cloudpit'),
    path.join(home, '.local', 'share'),
    path.join(home, '.local', 'state'),
    path.join(home, '.cache'),
    path.join(home, '.claude', 'projects'),
    projectPath,
    cloudpit,
    dshHome,
    path.join(STATE, 'tmp'),
  ]) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  const settingsPath = path.join(home, '.config', 'cloudpit', 'server.settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ residentRestore: { enabled: false } }));
  const databasePath = path.join(cloudpit, 'auth.db');

  const port = await pickFreePort();
  const jwtSecret = crypto.randomBytes(32).toString('hex');
  const npx = spawnSync('which', ['npx'], { encoding: 'utf8' }).stdout.trim();
  if (!npx) throw new Error('npx is not on PATH');
  const npxDirectory = path.dirname(npx);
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
    DSH_HOME: dshHome,
    // The isolated HOME has no npm cache; share the operator's read-mostly one
    // so the pinned package is resolved offline.
    npm_config_cache: process.env.npm_config_cache ?? path.join(os.homedir(), '.npm'),
    npm_config_yes: 'true',
    TMPDIR: path.join(STATE, 'tmp'),
    PATH: [npxDirectory, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    SERVER_PORT: String(port),
    JWT_SECRET: jwtSecret,
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
    DSH_ACP_PROMPT_IDLE_TIMEOUT_MS: String(IDLE_MS),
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
    const deadline = Date.now() + 15_000;
    while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await wait(100);
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    }
  };

  const evidence = {
    task: 'dsh-long-turn-acceptance',
    startedAt: new Date().toISOString(),
    dshRoute: { kind: endpoint.kind, baseURL: endpoint.baseURL, model: endpoint.model },
    idleWindowMs: IDLE_MS,
    isolated: { stateRoot: STATE, port, home, dshHome, databasePath, credentialCopiedNotLogged: true },
    progress: {},
    idle: {},
    screenshots: [],
  };
  let browser = null;

  try {
    await waitFor(async () => {
      try {
        const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2_000) });
        if (!response.ok) return null;
        const body = await response.json();
        return body?.status === 'ok' ? body : null;
      } catch { return null; }
    }, 'server health', 90_000);
    evidence.health = await (await fetch(`${baseUrl}/health`)).json();
    evidence.worktreeHead = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim();
    if (!evidence.health?.buildSha) {
      throw new Error('the isolated instance did not report a buildSha; a stale build cannot be ruled out');
    }
    if (evidence.health.buildSha !== evidence.worktreeHead) {
      throw new Error(`stale build: health.buildSha=${evidence.health.buildSha} HEAD=${evidence.worktreeHead}`);
    }

    const nonce = crypto.randomBytes(4).toString('hex');
    const username = `dsh_ceiling_${nonce}`;
    const password = crypto.randomBytes(24).toString('base64url');
    const registered = await api(baseUrl, '/api/auth/register', { method: 'POST', body: { username, password } });
    if (registered.status !== 200) throw new Error(`register: ${JSON.stringify(registered.body)}`);
    const token = String(registered.body?.token ?? '');
    await api(baseUrl, '/api/user/complete-onboarding', { method: 'POST', token });

    // The DSH profile is per-user app state: write it through the product's
    // own settings route so the host driver resolves the same route the real
    // app does.
    const profileGet = await api(baseUrl, '/api/settings/dsh/profile', { token });
    const revision = String(profileGet.body?.revision ?? '');
    if (!revision) throw new Error(`DSH profile read: ${JSON.stringify(profileGet.body)}`);
    const profilePut = await api(baseUrl, '/api/settings/dsh/profile', {
      method: 'PUT',
      token,
      ifMatch: revision,
      body: {
        expectedRevision: revision,
        profile: { endpoint: { kind: endpoint.kind, baseURL: endpoint.baseURL, model: endpoint.model }, credentialRef: null },
        apiKey,
      },
    });
    if (profilePut.status !== 200) throw new Error(`DSH profile write: ${JSON.stringify(profilePut.body)}`);
    evidence.dshProfile = {
      endpoint: profilePut.body?.profile?.endpoint ?? null,
      credentialSet: profilePut.body?.credential?.set === true,
    };

    const project = await api(baseUrl, '/api/projects/create-project', {
      method: 'POST', token, body: { path: projectPath, customName: 'DSH Watchdog Project' },
    });
    if (project.status !== 200) throw new Error(`create project: ${JSON.stringify(project.body)}`);
    const created = await api(baseUrl, '/api/providers/sessions', {
      method: 'POST', token, body: { provider: 'dsh', projectPath, lifecycleMode: 'resident' },
    });
    if (created.status !== 201) throw new Error(`create session: ${JSON.stringify(created.body)}`);
    const appSessionId = String(created.body?.data?.sessionId ?? '');
    if (!appSessionId) throw new Error('no app session id');
    evidence.session = { appSessionId, projectPath, lifecycleMode: created.body.data.lifecycleMode };

    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    await context.addInitScript(() => {
      const Original = globalThis.WebSocket;
      // eslint-disable-next-line no-inner-declarations
      function RecordingWebSocket(...args) {
        const socket = new Original(...args);
        socket.addEventListener('message', (event) => {
          try { (globalThis.__dshWsFrames ||= []).push(String(event.data)); } catch { /* ignore */ }
        });
        return socket;
      }
      RecordingWebSocket.prototype = Original.prototype;
      const originalSend = Original.prototype.send;
      Original.prototype.send = function send(data) {
        try { (globalThis.__dshWsOut ||= []).push(String(data)); } catch { /* ignore */ }
        return originalSend.call(this, data);
      };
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
    const composer = page.locator('textarea[placeholder*="DeepSeek"]').first();
    await composer.waitFor({ state: 'visible', timeout: 60_000 });
    evidence.browserComposerPlaceholder = await composer.getAttribute('placeholder');

    const screenshot = async (name) => {
      const target = path.join(EVIDENCE_ROOT, `${name}.png`);
      await page.screenshot({ path: target, fullPage: true });
      evidence.screenshots.push(path.relative(REPO_ROOT, target));
      return target;
    };
    const wsFrames = async () => page.evaluate(() => (globalThis.__dshWsFrames ?? []).map((line) => {
      try { return JSON.parse(line); } catch { return { unparsed: String(line).slice(0, 200) }; }
    }));
    const inTurn = async () => page.evaluate(() => {
      const dock = globalThis.document?.querySelector('[data-activity-dock]');
      return Boolean(dock && dock.getAttribute('data-activity-state') === 'in-turn');
    });
    const turnSettled = async (timeoutMs = TURN_TIMEOUT_MS) => {
      await page.waitForFunction(() => {
        const dock = globalThis.document?.querySelector('[data-activity-dock]');
        return !dock || dock.getAttribute('data-activity-state') !== 'in-turn';
      }, undefined, { timeout: timeoutMs });
    };
    const bodyText = async () => page.locator('body').innerText().catch(() => '');
    const send = async (text) => {
      await turnSettled();
      await composer.click();
      await composer.fill(text);
      await composer.press('Enter');
    };

    // The permission prompt is a real DSH ACP request; answer it with the
    // product's Allow-once button whenever it appears so long tool turns keep
    // moving. The count is evidence, not a claim.
    let permissionClicks = 0;
    const allowButton = page.getByRole('button', { name: 'Allow once', exact: true });
    const clicker = setInterval(async () => {
      try {
        if (await allowButton.first().isVisible()) {
          await allowButton.first().click({ timeout: 3_000 });
          permissionClicks += 1;
        }
      } catch { /* no card, or a click raced a re-render */ }
    }, 600);

    try {
      // ------------------------------------------------------------------
      // (1) PROGRESS — a multi-tool turn outlives the old fixed 120s ceiling.
      // ------------------------------------------------------------------
      const progressMarker = `PROGRESS_${nonce}`;
      const steps = Array.from(
        { length: PROGRESS_STEPS },
        (_, index) => `sleep ${PROGRESS_SLEEP_SECONDS} && echo STEP_${index + 1}`,
      );
      const progressPrompt = [
        'Use the Bash tool to run the following commands ONE AT A TIME, each in its own separate Bash tool call,',
        'waiting for each command to finish before starting the next. Do not combine them into one call:',
        ...steps,
        '',
        'Then write a detailed 900-word essay about distributed consensus in several sections.',
        `Finally reply with exactly: ${progressMarker}`,
      ].join('\n');
      const progressStartedAt = Date.now();
      const framesBeforeProgress = (await wsFrames()).length;
      await send(progressPrompt);
      await waitFor(() => inTurn(), 'progress turn to start', 90_000);

      // ------------------------------------------------------------------
      // (3) BUSY — a second message while the turn is in flight is queued by
      //     this client, not sent: the content is preserved (editable and
      //     deletable) and the agent never receives a second prompt.
      // ------------------------------------------------------------------
      const busyMarker = `BUSY_SECOND_${nonce}`;
      const framesBeforeBusy = (await wsFrames()).length;
      await composer.click();
      await composer.fill(busyMarker);
      const inputBeforeEnter = await composer.inputValue();
      await composer.press('Enter');
      await wait(2_000);
      const inputAfterEnter = await composer.inputValue().catch(() => '');
      const queuedCard = page.locator('[data-queued-message-card="true"]').first();
      const queuedCount = await page.locator('[data-queued-message-card="true"]').count();
      const queuedText = queuedCount > 0 ? await queuedCard.innerText().catch(() => '') : '';
      // The durable draft mirror is where a queued message waits for the turn
      // to end; it is what makes the content re-sendable (survives reload).
      const draftMirror = await page.evaluate((sessionId) => {
        try {
          const raw = globalThis.localStorage?.getItem('chat-drafts');
          const parsed = raw ? JSON.parse(raw) : {};
          return { scopes: Object.keys(parsed), entry: parsed[sessionId] ?? null };
        } catch (error) {
          return { error: String(error) };
        }
      }, appSessionId);
      const busyFrames = (await wsFrames()).slice(framesBeforeBusy);
      const busySentFrames = busyFrames.filter((frame) => JSON.stringify(frame).includes(busyMarker));
      evidence.busy = {
        marker: busyMarker,
        inputBeforeEnter,
        inputAfterEnter,
        queuedCardCount: queuedCount,
        queuedText,
        draftMirror,
        sentFramesWhileBusy: busySentFrames.length,
      };
      if (queuedCount > 0) {
        await screenshot('04-busy-queued-not-sent');
        // Delete the queued draft so the agent never receives it, then let the
        // long progress turn finish.
        await page.getByRole('button', { name: 'Delete queued message', exact: true }).first().click();
        await queuedCard.waitFor({ state: 'detached', timeout: 30_000 }).catch(() => undefined);
        evidence.busy.deletedBeforeSend = true;
      }
      if (busySentFrames.length !== 0) {
        throw new Error(`a busy message reached the wire before the turn ended (${busySentFrames.length} frame(s))`);
      }

      await waitFor(async () => (await bodyText()).includes(progressMarker), 'progress completion', TURN_TIMEOUT_MS);
      await turnSettled();
      const progressWallMs = Date.now() - progressStartedAt;
      const progressFrames = (await wsFrames()).slice(framesBeforeProgress);
      const progressTimes = progressFrames
        .map((frame) => Date.parse(String(frame?.timestamp ?? '')))
        .filter((time) => Number.isFinite(time))
        .sort((left, right) => left - right);
      let maxFrameGapMs = 0;
      for (let index = 1; index < progressTimes.length; index += 1) {
        maxFrameGapMs = Math.max(maxFrameGapMs, progressTimes[index] - progressTimes[index - 1]);
      }
      const progressErrors = progressFrames.filter((frame) => frame?.kind === 'error');
      const timeoutSentences = progressFrames.filter(
        (frame) => /timed out after 120000ms|session\/prompt timed out/i.test(JSON.stringify(frame)),
      );
      evidence.progress = {
        prompt: progressPrompt,
        wallMs: progressWallMs,
        outlivedOldFixedCeiling: progressWallMs > OLD_FIXED_CEILING_MS,
        completionVisible: (await bodyText()).includes(progressMarker),
        errorFrames: progressErrors.length,
        oneHundredTwentySecondTimeoutFrames: timeoutSentences.length,
        updateFrames: progressFrames.filter(
          (frame) => frame?.sessionUpdate
            || ['stream_delta', 'thinking', 'tool_use', 'tool_result'].includes(String(frame?.kind ?? '')),
        ).length,
        maxFrameGapMs,
        permissionClicks,
        note: 'maxFrameGapMs stays under the idle window: the turn lived on progress, not one long wait',
      };
      await screenshot('01-progress-outlives-120s');
      if (!evidence.progress.outlivedOldFixedCeiling) throw new Error(`the progress turn did not exceed ${OLD_FIXED_CEILING_MS}ms`);
      if (!evidence.progress.completionVisible) throw new Error('the progress turn did not complete visibly');
      if (progressErrors.length !== 0) throw new Error(`progress turn published ${progressErrors.length} error frame(s)`);
      if (timeoutSentences.length !== 0) throw new Error('the page received a 120s timeout frame');

      // ------------------------------------------------------------------
      // (2) IDLE — silence past the idle window is a visible coded error; the
      //     host survives and the next turn runs on the same process.
      // ------------------------------------------------------------------
      const idlePrompt = `Use the Bash tool to run exactly: sleep ${IDLE_SLEEP_SECONDS}. Then reply with the word IDLE_DONE.`;
      await send(idlePrompt);
      await waitFor(() => inTurn(), 'idle turn to start', 90_000);
      const idleStartedAt = Date.now();
      await waitFor(
        async () => /no progress|idle window/i.test(await bodyText()),
        'visible idle error',
        120_000,
      );
      await turnSettled();
      const idleElapsedMs = Date.now() - idleStartedAt;
      const idleFrames = await wsFrames();
      const idleErrorFrame = idleFrames.find(
        (frame) => frame?.kind === 'error' && String(frame?.content ?? '').match(/no progress|idle window/i),
      );
      const idleCompleteFrame = [...idleFrames].reverse().find(
        (frame) => frame?.kind === 'complete' && frame?.exitCode === 1,
      );
      await screenshot('02-idle-error-visible');

      const hosts = await api(baseUrl, '/api/session-hosts', { token });
      const hostRows = hosts.body?.data?.hosts ?? hosts.body?.hosts ?? [];
      const ourHost = hostRows.find(
        (row) => (row?.bindings ?? []).some((binding) => binding?.appSessionId === appSessionId),
      ) ?? hostRows[0];
      const pid = ourHost?.pid ?? null;
      evidence.idle = {
        prompt: idlePrompt,
        elapsedMs: idleElapsedMs,
        exceededIdleWindow: idleElapsedMs >= IDLE_MS,
        visibleError: /no progress|idle window/i.test(await bodyText()),
        errorFrame: idleErrorFrame ?? null,
        completeFrame: idleCompleteFrame ?? null,
        hostPid: pid,
        processAlive: typeof pid === 'number' ? pidAlive(pid) : false,
        permissionClicks,
      };
      if (!evidence.idle.visibleError) throw new Error('the idle error is not visible on the page');
      if (!idleErrorFrame) throw new Error('no coded idle error frame reached the page');
      if (idleErrorFrame.code !== 'DSH_ACP_REQUEST_TIMEOUT') {
        throw new Error(`unexpected idle error code ${String(idleErrorFrame.code)}`);
      }

      if (!idleCompleteFrame) throw new Error('the idle turn produced no failing complete');
      if (!evidence.idle.processAlive) throw new Error('the DSH host process did not survive the idle timeout');

      // The real agent is still finishing its `sleep`; give it time to end the
      // ACP turn before the next prompt (this task does not add a cancel gate —
      // that is a sibling task; the next turn only has to work once the session
      // is free).
      await wait(POST_IDLE_WAIT_MS);
      const nextMarker = `NEXT_OK_${nonce}`;
      const framesBeforeNext = (await wsFrames()).length;
      await send(`Reply with only the word ${nextMarker}`);
      await waitFor(
        async () => (await wsFrames()).slice(framesBeforeNext)
          .some((frame) => frame?.kind === 'complete' || frame?.kind === 'error'),
        'the next turn terminal frame',
        TURN_TIMEOUT_MS,
      );
      await turnSettled();
      const afterNext = await wsFrames();
      const framesAfterNext = afterNext.slice(framesBeforeNext);
      const nextErrors = framesAfterNext.filter((frame) => frame?.kind === 'error');
      const nextCompletes = framesAfterNext.filter((frame) => frame?.kind === 'complete');
      evidence.idle.nextTurn = {
        marker: nextMarker,
        answerVisible: (await bodyText()).includes(nextMarker),
        errorFramesAdded: nextErrors.length,
        completeSuccessFrames: nextCompletes.filter((frame) => frame?.success === true).length,
        samePidAlive: typeof pid === 'number' ? pidAlive(pid) : false,
      };
      await screenshot('03-next-turn-after-idle');
      if (!evidence.idle.nextTurn.answerVisible) throw new Error('the next turn answer is not visible');
      if (evidence.idle.nextTurn.errorFramesAdded !== 0) throw new Error('the next turn also failed');
      if (evidence.idle.nextTurn.completeSuccessFrames < 1) throw new Error('the next turn produced no successful complete');

      const finalFrames = await wsFrames();
      evidence.wire = {
        totalFrames: finalFrames.length,
        errorFrames: finalFrames.filter((frame) => frame?.kind === 'error').length,
        completeFrames: finalFrames.filter((frame) => frame?.kind === 'complete').length,
      };
      evidence.pageErrors = pageErrors;
      fs.writeFileSync(path.join(EVIDENCE_ROOT, 'ws-frames.jsonl'), finalFrames.map((frame) => JSON.stringify(frame)).join('\n') + '\n');
      const journal = newestDshJournal(STATE);
      if (journal) {
        fs.copyFileSync(journal, path.join(EVIDENCE_ROOT, 'dsh-acp-journal.jsonl'));
        evidence.dshJournal = path.relative(REPO_ROOT, journal);
        // The agent's own NDJSON is the authority on what reached the model: a
        // deleted queued draft must appear ZERO times in it.
        const journalText = fs.readFileSync(journal, 'utf8');
        evidence.busy.journalOccurrences = journalText.split(busyMarker).length - 1;
        evidence.busy.contentPreserved = Boolean(
          evidence.busy.queuedText.includes(busyMarker)
          || JSON.stringify(evidence.busy.draftMirror ?? {}).includes(busyMarker),
        );
        if (evidence.busy.journalOccurrences !== 0) {
          throw new Error(`the busy message reached the agent journal ${evidence.busy.journalOccurrences} time(s)`);
        }
        if (!evidence.busy.contentPreserved) {
          throw new Error('the busy message content was not preserved anywhere (composer, queued card or draft mirror)');
        }
      }
      fs.copyFileSync(logPath, path.join(EVIDENCE_ROOT, 'server.log'));
      fs.writeFileSync(path.join(EVIDENCE_ROOT, 'readings.json'), `${JSON.stringify(evidence, null, 2)}\n`);
      fs.copyFileSync(fileURLToPath(import.meta.url), path.join(EVIDENCE_ROOT, 'probe.mjs'));
      console.log(JSON.stringify(evidence, null, 2));
      console.log('[probe] ALL DOD READINGS PRESENT');
    } finally {
      clearInterval(clicker);
      try {
        const debugFrames = await wsFrames();
        const debugOut = await page.evaluate(() => globalThis.__dshWsOut ?? []);
        fs.writeFileSync(
          path.join(STATE, 'ws-debug.jsonl'),
          [...debugOut.map((line) => JSON.stringify({ direction: 'out', line })), ...debugFrames.map((frame) => JSON.stringify({ direction: 'in', frame }))].join('\n') + '\n',
        );
      } catch { /* page already gone */ }
    }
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
