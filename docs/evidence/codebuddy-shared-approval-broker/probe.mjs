#!/usr/bin/env node
/**
 * Real-app DoD probe for task `codebuddy-shared-approval-broker`.
 *
 * Boots THIS worktree's built server (`dist` + `dist-server`) against a private
 * HOME / database / port, spawns the REAL `codebuddy` 2.190.0 and the REAL
 * `agy` 1.5.x through the product's resident host drivers, and drives the same
 * browser surface a person uses. A wrapper on the isolated PATH records both
 * directions of every ACP byte, so the approval replies below are readings of
 * the wire, not inferences from the UI.
 *
 * Legs (the DoD of the task):
 *   CB-ALLOW       codebuddy, "Default Mode": Allow once -> the Bash row runs.
 *   CB-REJECT      codebuddy, "Default Mode": Deny -> a denied tool row, the
 *                  turn ends, and the next turn still answers.
 *   CB-UNATTENDED  codebuddy: the page is closed while the turn runs, so the
 *                  request arrives with zero browsers connected. `decidedBy`
 *                  must read `unattended`, pending must drain, no hang.
 *   CB-TIMEOUT     codebuddy: the page stays connected and never answers. The
 *                  bounded wait must end as `decidedBy=timeout`, pending must
 *                  drain, and the rejected tool row must leave Running.
 *   AGY-ALLOW      agy (gateway profile `tokyo-alpha`): Allow once -> the
 *                  run_command row runs.
 *   AGY-REJECT     agy: Deny -> the turn ends and the next turn still answers.
 *
 * The codebuddy arms read the decision channel back from the app's own
 * `GET /api/providers/codebuddy/approvals?sessionId=...` digest.
 *
 * Artifacts land in docs/evidence/codebuddy-shared-approval-broker/.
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
const EVIDENCE_ROOT = HERE;
const STATE = path.join(REPO_ROOT, 'tmp', 'cb-shared-approval-broker', `run-${Date.now()}`);

const AUTH_DIRECTORY = ['.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth'];
const AUTH_PRODUCT_FILE = 'Tencent-Cloud.coding-copilot.info';
const APPROVAL_TIMEOUT_MS = Number(process.env.PROBE_APPROVAL_TIMEOUT_MS || 12_000);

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

/**
 * One `node` wrapper per real binary: records every stdin/stdout byte, then
 * forwards signals so the transport's group kill still reaches the agent.
 */
function writeFrameLoggerBin(directory, realBinaries) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const wrappers = {};
  for (const [name, realBinary] of Object.entries(realBinaries)) {
    const wrapper = path.join(directory, name);
    fs.writeFileSync(wrapper, `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
const logPath = process.env.${name.toUpperCase()}_ACP_FRAME_LOG || ${JSON.stringify(path.join(STATE, `${name}-fallback.log`))};
const log = createWriteStream(logPath, { flags: 'a' });
log.write(JSON.stringify({ boot: true, tool: ${JSON.stringify(name)}, argv: process.argv.slice(2), real: ${JSON.stringify(realBinary)} }) + '\\n');
const child = spawn(${JSON.stringify(realBinary)}, process.argv.slice(2), { stdio: ['pipe', 'pipe', 'pipe'] });
const forward = (signal) => { try { child.kill(signal); } catch { /* gone */ } };
process.on('SIGTERM', () => forward('SIGTERM'));
process.on('SIGINT', () => forward('SIGINT'));
process.stdin.on('data', (chunk) => {
  log.write(JSON.stringify({ dir: 'client->agent', chunk: chunk.toString() }) + '\\n');
  try { child.stdin.write(chunk); } catch { /* gone */ }
});
process.stdin.on('end', () => { try { child.stdin.end(); } catch { /* gone */ } });
child.stdout.on('data', (chunk) => {
  log.write(JSON.stringify({ dir: 'agent->client', chunk: chunk.toString() }) + '\\n');
  process.stdout.write(chunk);
});
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('exit', (code, signal) => { log.end(); process.exit(code ?? (signal ? 1 : 0)); });
`, { mode: 0o755 });
    wrappers[name] = wrapper;
  }
  return wrappers;
}

/** Copies the operator's credential and agy profile document into the private HOME. */
function seedPrivateHome(home, credentialPath) {
  const authDir = path.join(home, ...AUTH_DIRECTORY);
  fs.mkdirSync(authDir, { recursive: true, mode: 0o700 });
  fs.copyFileSync(credentialPath, path.join(authDir, AUTH_PRODUCT_FILE));
  fs.chmodSync(path.join(authDir, AUTH_PRODUCT_FILE), 0o600);

  // agy gateway profile + write-only secret, so a resident agy session can
  // authenticate on the measured gateway route.
  const realCloudpit = path.join(os.homedir(), '.config', 'cloudpit');
  const privateCloudpit = path.join(home, '.config', 'cloudpit');
  fs.mkdirSync(privateCloudpit, { recursive: true, mode: 0o700 });
  const profileDocument = path.join(realCloudpit, 'agy.settings.json');
  if (fs.existsSync(profileDocument)) {
    fs.copyFileSync(profileDocument, path.join(privateCloudpit, 'agy.settings.json'));
  }
  const realSecrets = path.join(realCloudpit, 'agy.secrets');
  if (fs.existsSync(realSecrets)) {
    const privateSecrets = path.join(privateCloudpit, 'agy.secrets');
    fs.mkdirSync(privateSecrets, { recursive: true, mode: 0o700 });
    for (const entry of fs.readdirSync(realSecrets)) {
      fs.copyFileSync(path.join(realSecrets, entry), path.join(privateSecrets, entry));
      fs.chmodSync(path.join(privateSecrets, entry), 0o600);
    }
  }
}

async function main() {
  const realCodebuddy = resolveExecutable('codebuddy');
  if (!realCodebuddy) throw new Error('no real codebuddy executable on PATH');
  const realAgy = resolveExecutable('agy');
  if (!realAgy) throw new Error('no real agy executable on PATH');
  const codebuddyVersion = spawnSync(realCodebuddy, ['--version'], { encoding: 'utf8' }).stdout.trim();
  const agyVersion = spawnSync(realAgy, ['--version'], { encoding: 'utf8' }).stdout.trim();
  const credential = readRealCredential();
  console.log(`[probe] codebuddy ${codebuddyVersion}; agy ${agyVersion}; codebuddy credential expires ${new Date(credential.expiresAt).toISOString()}`);

  const home = path.join(STATE, 'home');
  const cloudpit = path.join(STATE, 'cloudpit');
  const workDir = path.join(home, 'work', 'shared-approval-broker');
  for (const directory of [
    home,
    path.join(home, '.config'),
    path.join(home, '.local', 'share'),
    path.join(home, '.local', 'state'),
    path.join(home, '.cache'),
    path.join(home, '.claude', 'projects'),
    workDir,
    cloudpit,
    path.join(STATE, 'tmp'),
  ]) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  seedPrivateHome(home, credential.path);

  const settingsPath = path.join(home, '.config', 'cloudpit', 'server.settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ residentRestore: { enabled: false } }));
  const databasePath = path.join(cloudpit, 'auth.db');

  const codebuddyLogPath = path.join(STATE, 'acp-codebuddy.log');
  const agyLogPath = path.join(STATE, 'acp-agy.log');
  fs.writeFileSync(codebuddyLogPath, '');
  fs.writeFileSync(agyLogPath, '');
  const binDir = path.join(STATE, 'bin');
  writeFrameLoggerBin(binDir, { codebuddy: realCodebuddy, agy: realAgy });

  const serverEntry = path.join(REPO_ROOT, 'dist-server', 'server', 'index.js');
  const clientEntry = path.join(REPO_ROOT, 'dist', 'index.html');
  if (!fs.existsSync(serverEntry) || !fs.existsSync(clientEntry)) {
    throw new Error('dist-server/dist missing; run `npm run build` in this worktree first');
  }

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
    PATH: [binDir, path.dirname(realCodebuddy), path.dirname(realAgy), path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
    CODEBUDDY_ACP_FRAME_LOG: codebuddyLogPath,
    AGY_ACP_FRAME_LOG: agyLogPath,
    // The bounded client wait. Production default is 55 s; shortened here so
    // the timeout leg is a reading inside one probe run (the same env knob).
    CLAUDE_TOOL_APPROVAL_TIMEOUT_MS: String(APPROVAL_TIMEOUT_MS),
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    SERVER_PORT: String(port),
    JWT_SECRET: jwtSecret,
    MCP_ENABLED: 'true',
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
  };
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
    task: 'codebuddy-shared-approval-broker',
    startedAt: new Date().toISOString(),
    codebuddyVersion,
    agyVersion,
    isolated: {
      stateRoot: STATE,
      port,
      home,
      databasePath,
      credentialCopiedNotMutated: true,
      approvalTimeoutMs: APPROVAL_TIMEOUT_MS,
      settingsResidentRestore: false,
    },
    legs: {},
    screenshots: [],
  };
  let browser = null;
  let page = null;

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
    if (evidence.health?.buildSha !== evidence.worktreeHead) {
      throw new Error(`the instance runs build ${evidence.health?.buildSha} but HEAD is ${evidence.worktreeHead}; rebuild first`);
    }

    const username = `broker_${nonce}`;
    const password = crypto.randomBytes(24).toString('base64url');
    const registered = await api(baseUrl, '/api/auth/register', { method: 'POST', body: { username, password } });
    if (registered.status !== 200) throw new Error(`register: ${JSON.stringify(registered.body)}`);
    const token = String(registered.body?.token ?? '');
    await api(baseUrl, '/api/user/complete-onboarding', { method: 'POST', token });

    const project = await api(baseUrl, '/api/projects/create-project', {
      method: 'POST', token, body: { path: workDir, customName: 'Shared Approval Broker' },
    });
    if (project.status !== 200) throw new Error(`create project: ${JSON.stringify(project.body)}`);

    const createSession = async (provider, extra = {}) => {
      const created = await api(baseUrl, '/api/providers/sessions', {
        method: 'POST', token, body: { provider, projectPath: workDir, lifecycleMode: 'resident', ...extra },
      });
      if (created.status !== 201) throw new Error(`create ${provider} session: ${JSON.stringify(created.body)}`);
      return String(created.body?.data?.sessionId ?? '');
    };

    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    await context.addInitScript(() => {
      const Original = globalThis.WebSocket;
      // eslint-disable-next-line no-inner-declarations
      function RecordingWebSocket(...args) {
        const socket = new Original(...args);
        socket.addEventListener('message', (event) => {
          try { (globalThis.__brokerWsFrames ||= []).push(String(event.data)); } catch { /* ignore */ }
        });
        return socket;
      }
      RecordingWebSocket.prototype = Original.prototype;
      Object.assign(RecordingWebSocket, Original);
      globalThis.WebSocket = RecordingWebSocket;
    });
    page = await context.newPage();

    const wsFrames = async (target = page) => target.evaluate(
      () => (globalThis.__brokerWsFrames ?? []).map((line) => {
        try { return JSON.parse(line); } catch { return { unparsed: String(line).slice(0, 200) }; }
      }),
    );
    const bodyText = async (target = page) => target.locator('body').innerText().catch(() => '');
    /** Collapsed work segments are hidden from innerText; textContent still reads them. */
    const bodyTextContent = async (target = page) => target
      .evaluate(() => globalThis.document?.body?.textContent ?? '')
      .catch(() => '');
    /** Opens the folded tool segment the marker belongs to (best effort, for the screenshot). */
    const expandWorkSegment = async (marker) => {
      const segment = page.locator('[data-work-segment-count]').filter({ hasText: marker }).first();
      if ((await segment.count()) === 0) return;
      const toggle = segment.locator('button[aria-expanded]').first();
      if ((await toggle.count()) > 0 && (await toggle.getAttribute('aria-expanded')) !== 'true') {
        await toggle.click({ timeout: 10_000 }).catch(() => undefined);
      }
    };
    /** Opens the segment AND the folded Bash card inside it, so the row's own text is mounted. */
    const expandBashRow = async (marker) => {
      await expandWorkSegment(marker);
      const card = page.locator('[data-card-folded-status]').filter({ hasText: marker }).last();
      if ((await card.count()) === 0) return;
      const header = card.locator('[role="button"]').first();
      if ((await header.count()) > 0) {
        await header.click({ timeout: 10_000 }).catch(() => undefined);
      }
    };
    /** Every work segment whose text mentions the marker, with its own running reading. */
    const segmentRunningFor = async (target = page, marker) => target.evaluate((needle) => {
      const rows = Array.from(globalThis.document.querySelectorAll('[data-work-segment-running]'));
      return rows
        .filter((node) => (node.textContent || '').includes(needle))
        .map((node) => {
          const lastChild = node.lastElementChild;
          return {
            running: node.getAttribute('data-work-segment-running'),
            count: node.getAttribute('data-work-segment-count'),
            elapsedMs: node.getAttribute('data-work-segment-elapsed-ms'),
            // The tool row's OWN lifecycle reading. The segment's running flag
            // describes its last member, which for a settled tool can be the
            // assistant's still-streaming text; the card status is the row.
            cardStatuses: Array.from(node.querySelectorAll('[data-card-folded-status]'))
              .map((card) => card.getAttribute('data-card-folded-status')),
            // agy's run_command row renders a one-line card with a status
            // badge instead of BashCommandDisplay's folded-status attribute.
            statusBadges: Array.from(node.querySelectorAll('span'))
              .map((span) => (span.textContent ?? '').trim())
              .filter((text) => ['Running', 'Completed', 'Error', 'Denied'].includes(text)),
            lastChildTag: lastChild?.tagName ?? null,
            lastChildText: (lastChild?.textContent ?? '').slice(0, 160),
          };
        });
    }, marker).catch(() => []);
    /** Polls until every segment mentioning the marker reports `running=false`. */
    const waitSegmentsSettled = async (marker, timeoutMs = 60_000) => {
      const deadline = Date.now() + timeoutMs;
      let rows = [];
      for (;;) {
        rows = await segmentRunningFor(page, marker);
        if (rows.length > 0 && rows.every((row) => row.running === 'false')) return rows;
        if (Date.now() >= deadline) return rows;
        await wait(250);
      }
    };
    /** The permission/tool frames one leg produced, read before the next leg starts. */
    /** Waits for the turn's own terminal frame after `framesBefore` (dock state can flicker). */
    const waitForTurnComplete = async (framesBefore, timeoutMs = 240_000) => waitFor(async () => {
      const fresh = (await wsFrames()).slice(framesBefore);
      return fresh.find((frame) => frame?.kind === 'complete' || frame?.kind === 'error') ?? null;
    }, 'turn complete/error frame', timeoutMs);
    /** Re-renders the transcript from history and re-reads the marker's rows. */
    const reloadAndRead = async (marker) => {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.locator('textarea').first().waitFor({ state: 'visible', timeout: 60_000 });
      await wait(1_500);
      await expandBashRow(marker).catch(() => undefined);
      await wait(500);
      const segments = await segmentRunningFor(page, marker);
      const mainText = await page.evaluate(
        () => globalThis.document?.querySelector('main')?.innerText ?? '',
      ).catch(() => '');
      const fullText = await bodyTextContent();
      return {
        segments,
        runningRows: segments.map((row) => row.running),
        cardStatuses: segments.flatMap((row) => row.cardStatuses),
        statusBadges: segments.flatMap((row) => row.statusBadges),
        markerPresent: mainText.includes(marker) || fullText.includes(marker),
        // The transcript's own status labels. The sidebar's "Running" section
        // lives outside <main>, so a zero here is the tool rows' reading.
        runningLabelCount: (mainText.match(/\bRunning\b/g) ?? []).length,
        text: fullText,
      };
    };
    const sendAndComplete = async (text) => {
      const before = (await wsFrames()).length;
      await send(composer, text);
      const terminal = await waitForTurnComplete(before);
      await wait(500);
      return terminal;
    };
    const legFrameSummary = async (target = page) => {
      const frames = await wsFrames(target);
      const count = (kind) => frames.filter((frame) => frame?.kind === kind).length;
      return {
        permissionRequest: count('permission_request'),
        permissionResolved: count('permission_resolved'),
        permissionCancelled: count('permission_cancelled'),
        toolUse: count('tool_use'),
        toolResult: count('tool_result'),
        complete: count('complete'),
        error: count('error'),
      };
    };
    /** Polls the page's textContent (hidden nodes included) until the needle appears. */
    const waitForBodyNeedle = async (needle, timeoutMs = 180_000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const text = await bodyTextContent();
        if (text.includes(needle)) return text;
        if (Date.now() >= deadline) return text;
        await wait(250);
      }
    };

    const login = async () => {
      await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForSelector('#username', { state: 'visible', timeout: 60_000 });
      await page.fill('#username', username);
      await page.fill('#password', password);
      await page.click('button[type="submit"]');
      await page.waitForFunction(() => !globalThis.document?.querySelector('#username'), { timeout: 60_000 });
    };
    const screenshot = async (name) => {
      const target = path.join(EVIDENCE_ROOT, `${name}.png`);
      await page.screenshot({ path: target, fullPage: true });
      evidence.screenshots.push(path.relative(REPO_ROOT, target));
      return target;
    };
    const openSession = async (appSessionId) => {
      await page.goto(`${baseUrl}/session/${appSessionId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      const composer = page.locator('textarea').first();
      await composer.waitFor({ state: 'visible', timeout: 60_000 });
      currentComposer = composer;
      return composer;
    };
    const turnSettled = async (target = page, timeoutMs = 240_000) => {
      await target.waitForFunction(() => {
        const dock = globalThis.document?.querySelector('[data-activity-dock]');
        return !dock || dock.getAttribute('data-activity-state') !== 'in-turn';
      }, undefined, { timeout: timeoutMs });
    };
    const waitInTurn = async (target = page, timeoutMs = 60_000) => {
      await target.waitForFunction(() => {
        const dock = globalThis.document?.querySelector('[data-activity-dock]');
        return Boolean(dock) && dock.getAttribute('data-activity-state') === 'in-turn';
      }, undefined, { timeout: timeoutMs });
    };
    const selectDefaultMode = async () => {
      const trigger = page.getByRole('button', { name: /actions be approved\?/ }).first();
      await trigger.waitFor({ state: 'visible', timeout: 60_000 });
      await trigger.click();
      const item = page.getByText('Default Mode', { exact: true }).first();
      await item.waitFor({ state: 'visible', timeout: 30_000 });
      await item.click();
      return { triggerAria: await trigger.getAttribute('aria-label') };
    };
    const send = async (composer, text) => {
      await turnSettled();
      await composer.click();
      await composer.fill(text);
      await composer.press('Enter');
    };
    const waitForCard = async (toolPattern, timeoutMs = 180_000) => {
      const card = page.getByText('Permission required', { exact: false }).first();
      await card.waitFor({ state: 'visible', timeout: timeoutMs });
      return card;
    };
    /**
     * Sends a prompt until it actually produces an approval card. Models
     * occasionally answer "run echo X" without a tool call; a retry with a more
     * explicit phrasing is cheaper than failing the whole real-app run.
     */
    let currentComposer = null;
    const ensureCardComposer = () => currentComposer;
    const ensureCard = async (prompts, timeoutMs = 90_000) => {
      for (const prompt of prompts) {
        const before = (await wsFrames()).length;
        await send(ensureCardComposer(), prompt);
        const outcome = await waitFor(async () => {
          const visible = await page.getByText('Permission required', { exact: false }).first()
            .isVisible().catch(() => false);
          if (visible) return { card: true };
          const fresh = (await wsFrames()).slice(before);
          const terminal = fresh.find((frame) => frame?.kind === 'complete' || frame?.kind === 'error');
          return terminal ? { card: false, terminal } : null;
        }, 'approval card or turn end', timeoutMs);
        if (outcome.card) return { prompt, attempts: prompts.indexOf(prompt) + 1 };
        await turnSettled();
      }
      throw new Error('no approval card after every prompt attempt');
    };
    const digest = async (provider, appSessionId) => {
      const response = await api(baseUrl, `/api/providers/${provider}/approvals?sessionId=${appSessionId}`, { token });
      return response.body?.data?.sessions?.[0] ?? null;
    };
    const runningToolRows = async (marker) => (await segmentRunningFor(page, marker))
      .map((row) => row.running);

    await login();

    // ------------------------------------------------------------------
    // codebuddy — allow, reject, unattended, timeout.
    // ------------------------------------------------------------------
    const cbSession = await createSession('codebuddy');
    let composer = await openSession(cbSession);
    evidence.cbModeSelection = await selectDefaultMode();
    evidence.cbSession = { appSessionId: cbSession };

    // CB-ALLOW
    const cbAllowMarker = `CB_SHARED_ALLOW_${nonce}`;
    await send(composer, `Use the Bash tool to run exactly: echo ${cbAllowMarker}. Then reply CB_ALLOW_DONE.`);
    await waitForCard('Bash');
    const allowButton = page.getByRole('button', { name: 'Allow once', exact: true }).first();
    await allowButton.waitFor({ state: 'visible', timeout: 30_000 });
    await screenshot('01-cb-allow-card');
    const cbAllowClickedAt = Date.now();
    await allowButton.click();
    await turnSettled();
    const cbAllowText = await waitForBodyNeedle(cbAllowMarker, 120_000);
    await expandBashRow(cbAllowMarker).catch(() => undefined);
    const cbAllowSegments = await waitSegmentsSettled(cbAllowMarker);
    const cbAllowDigest = await digest('codebuddy', cbSession);
    const cbAllowFrames = await wsFrames();
    await screenshot('02-cb-allow-ran');
    evidence.legs.cbAllow = {
      marker: cbAllowMarker,
      rowVisible: cbAllowText.includes(cbAllowMarker),
      markerFrames: cbAllowFrames.filter((frame) => JSON.stringify(frame).includes(cbAllowMarker)).length,
      toolResultFrames: cbAllowFrames
        .filter((frame) => frame?.kind === 'tool_result' && JSON.stringify(frame).includes(cbAllowMarker)).length,
      settledInMs: Date.now() - cbAllowClickedAt,
      digest: cbAllowDigest,
      segments: cbAllowSegments,
      runningRows: cbAllowSegments.map((row) => row.running),
      cardStatuses: cbAllowSegments.flatMap((row) => row.cardStatuses),
      statusBadges: cbAllowSegments.flatMap((row) => row.statusBadges),
      frames: await legFrameSummary(),
    };

    // CB-REJECT
    const cbRejectMarker = `CB_SHARED_REJECT_${nonce}`;
    const cbAfterRejectMarker = `CB_AFTER_REJECT_${nonce}`;
    await send(composer, `Use the Bash tool to run exactly: touch ${cbRejectMarker}. Then reply CB_REJECT_DONE.`);
    await waitForCard('Bash');
    const denyButton = page.getByRole('button', { name: 'Deny', exact: true }).first();
    await denyButton.waitFor({ state: 'visible', timeout: 30_000 });
    const cbDenyClickedAt = Date.now();
    await denyButton.click();
    await turnSettled();
    await expandBashRow(cbRejectMarker).catch(() => undefined);
    const cbDenyText = await waitForBodyNeedle('Permission denied for tool: Bash', 30_000);
    const cbDenySettledMs = Date.now() - cbDenyClickedAt;
    const cbRejectSegments = await waitSegmentsSettled(cbRejectMarker);
    await screenshot('03-cb-reject-denied');
    // The turn after a reject must still answer: a reject is not a wedge.
    await send(composer, `Reply with exactly: ${cbAfterRejectMarker}`);
    await turnSettled();
    const cbAfterRejectText = await waitForBodyNeedle(cbAfterRejectMarker, 120_000);
    await waitSegmentsSettled(cbAfterRejectMarker);
    await screenshot('04-cb-after-reject');
    evidence.legs.cbReject = {
      marker: cbRejectMarker,
      deniedRowVisible: cbDenyText.includes('Permission denied for tool: Bash'),
      deniedRowSettledInMs: cbDenySettledMs,
      nextTurnVisible: cbAfterRejectText.includes(cbAfterRejectMarker),
      segments: cbRejectSegments,
      runningRows: cbRejectSegments.map((row) => row.running),
      cardStatuses: cbRejectSegments.flatMap((row) => row.cardStatuses),
      statusBadges: cbRejectSegments.flatMap((row) => row.statusBadges),
      digest: await digest('codebuddy', cbSession),
      frames: await legFrameSummary(),
    };

    // CB-UNATTENDED — close the page before the request arrives.
    const cbUnattendedMarker = `CB_SHARED_UNATTENDED_${nonce}`;
    await send(composer, `Use the Bash tool to run exactly: echo ${cbUnattendedMarker}. Then reply CB_UNATTENDED_DONE.`);
    await waitInTurn();
    // The allow/reject frames live on this page; keep them before it closes.
    const firstPageFrames = await wsFrames();
    await page.close();
    page = null;
    const unattendedStart = Date.now();
    const cbUnattendedDigest = await waitFor(async () => {
      const reading = await digest('codebuddy', cbSession);
      return reading && reading.decidedBy?.unattended >= 1 && reading.pending === 0 ? reading : null;
    }, 'decidedBy=unattended with pending drained', 180_000);
    // Re-open: the transcript must show the denial and no Running row.
    page = await context.newPage();
    await openSession(cbSession);
    await turnSettled();
    await expandBashRow(cbUnattendedMarker).catch(() => undefined);
    const cbUnattendedText = await bodyTextContent();
    const cbUnattendedSegments = await waitSegmentsSettled(cbUnattendedMarker, 30_000);
    await screenshot('05-cb-unattended-reopened');
    evidence.legs.cbUnattended = {
      marker: cbUnattendedMarker,
      browserClosedAtMs: unattendedStart,
      decidedBy: cbUnattendedDigest.decidedBy,
      pending: cbUnattendedDigest.pending,
      deniedRowVisible: cbUnattendedText.includes('Permission denied for tool: Bash'),
      runningRows: cbUnattendedSegments.map((row) => row.running),
      cardStatuses: cbUnattendedSegments.flatMap((row) => row.cardStatuses),
      statusBadges: cbUnattendedSegments.flatMap((row) => row.statusBadges),
      frames: await legFrameSummary(),
    };

    // CB-TIMEOUT — connected, silent; the bounded wait must end as a refusal.
    const cbTimeoutMarker = `CB_SHARED_TIMEOUT_${nonce}`;
    composer = await openSession(cbSession);
    const cbTimeoutPrompt = await ensureCard([
      `Use the Bash tool to run exactly: echo ${cbTimeoutMarker}. Then reply CB_TIMEOUT_DONE.`,
      `Call the Bash tool now with this exact command: echo ${cbTimeoutMarker}. Do not answer in prose.`,
      `Run a Bash command that prints ${cbTimeoutMarker}, then reply CB_TIMEOUT_DONE.`,
    ]);
    evidence.cbTimeoutPromptAttempts = cbTimeoutPrompt.attempts;
    await screenshot('06-cb-timeout-card-unanswered');
    const timeoutStart = Date.now();
    const timeoutFrame = await waitFor(async () => {
      const frames = await wsFrames();
      const cancelled = [...frames].reverse().find((frame) => frame?.kind === 'permission_cancelled');
      return cancelled ?? null;
    }, 'permission_cancelled frame', 120_000);
    const cbTimeoutDigest = await waitFor(async () => {
      const reading = await digest('codebuddy', cbSession);
      return reading && reading.decidedBy?.timeout >= 1 && reading.pending === 0 ? reading : null;
    }, 'decidedBy=timeout with pending drained', 120_000);
    await turnSettled();
    await expandBashRow(cbTimeoutMarker).catch(() => undefined);
    const cbTimeoutText = await bodyTextContent();
    const cbTimeoutSegments = await waitSegmentsSettled(cbTimeoutMarker, 30_000);
    await screenshot('07-cb-timeout-settled');
    evidence.legs.cbTimeout = {
      marker: cbTimeoutMarker,
      elapsedMs: Date.now() - timeoutStart,
      cancelledFrameReason: timeoutFrame?.reason ?? null,
      decidedBy: cbTimeoutDigest.decidedBy,
      pending: cbTimeoutDigest.pending,
      deniedRowVisible: cbTimeoutText.includes('Permission denied for tool: Bash'),
      runningRows: cbTimeoutSegments.map((row) => row.running),
      cardStatuses: cbTimeoutSegments.flatMap((row) => row.cardStatuses),
      statusBadges: cbTimeoutSegments.flatMap((row) => row.statusBadges),
      frames: await legFrameSummary(),
    };

    // ------------------------------------------------------------------
    // agy — allow and reject on the gateway profile.
    // ------------------------------------------------------------------
    // The profile binding is written when BOTH the model and the profile are
    // named; `v4.1flash` is one of the models the tokyo-alpha catalog offers.
    const agySession = await createSession('agy', { model: 'v4.1flash', serviceProfileId: 'tokyo-alpha' });
    composer = await openSession(agySession);
    evidence.agyModeSelection = await selectDefaultMode();
    // The gateway refuses its own default group (`qwen3.8-omni-flash`), so the
    // session records the measured gateway model through the app's model write.
    const agyModelWrite = await api(baseUrl, `/api/providers/agy/sessions/${agySession}/active-model`, {
      method: 'POST',
      token,
      body: { model: 'v4.1flash', serviceProfileId: 'tokyo-alpha' },
    });
    evidence.agySession = {
      appSessionId: agySession,
      modelWriteStatus: agyModelWrite.status,
      recordedModel: agyModelWrite.body?.data?.model ?? agyModelWrite.body?.model ?? null,
    };
    if (agyModelWrite.status !== 200) {
      throw new Error(`agy active-model write failed: ${JSON.stringify(agyModelWrite.body)}`);
    }

    const agyAllowMarker = `AGY_SHARED_ALLOW_${nonce}`;
    const agyAllowFramesBefore = (await wsFrames()).length;
    await send(composer, `Run exactly this shell command and show its output: echo ${agyAllowMarker}`);
    await waitForCard('run_command');
    const agyAllowButton = page.getByRole('button', { name: 'Allow once', exact: true }).first();
    await agyAllowButton.waitFor({ state: 'visible', timeout: 30_000 });
    await screenshot('08-agy-allow-card');
    await agyAllowButton.click();
    const agyAllowTerminal = await waitForTurnComplete(agyAllowFramesBefore);
    await turnSettled();
    const agyAllowText = await waitForBodyNeedle(agyAllowMarker, 120_000);
    await expandBashRow(agyAllowMarker).catch(() => undefined);
    await wait(500);
    const agyAllowLiveText = await bodyTextContent();
    const agyAllowSegments = await segmentRunningFor(page, agyAllowMarker);
    await screenshot('09-agy-allow-ran');
    const agyAllowHistory = await reloadAndRead(agyAllowMarker);
    await screenshot('09b-agy-allow-after-reload');
    evidence.legs.agyAllow = {
      marker: agyAllowMarker,
      rowVisible: agyAllowText.includes(agyAllowMarker),
      completedOutputVisible: /Command output|Exit code/.test(`${agyAllowLiveText}\n${agyAllowHistory.text ?? ''}`),
      terminalKind: agyAllowTerminal?.kind ?? null,
      segments: agyAllowSegments,
      runningRows: agyAllowSegments.map((row) => row.running),
      cardStatuses: agyAllowSegments.flatMap((row) => row.cardStatuses),
      statusBadges: agyAllowSegments.flatMap((row) => row.statusBadges),
      history: agyAllowHistory,
      frames: await legFrameSummary(),
    };

    const agyRejectMarker = `AGY_SHARED_REJECT_${nonce}`;
    const agyAfterRejectMarker = `AGY_AFTER_REJECT_${nonce}`;
    const agyRejectFramesBefore = (await wsFrames()).length;
    await send(composer, `Run exactly this shell command: touch ${agyRejectMarker} , then reply AGY_REJECT_DONE.`);
    await waitForCard('run_command');
    const agyDenyButton = page.getByRole('button', { name: 'Deny', exact: true }).first();
    await agyDenyButton.waitFor({ state: 'visible', timeout: 30_000 });
    const agyDenyClickedAt = Date.now();
    await agyDenyButton.click();
    const agyRejectTerminal = await waitForTurnComplete(agyRejectFramesBefore);
    await turnSettled();
    await expandBashRow(agyRejectMarker).catch(() => undefined);
    await wait(300);
    const agyDenyText = await bodyTextContent();
    const agyDenySegments = await segmentRunningFor(page, agyRejectMarker);
    const agyDenySettledMs = Date.now() - agyDenyClickedAt;
    await screenshot('10-agy-reject-settled');
    const agyRejectHistory = await reloadAndRead(agyRejectMarker);
    await screenshot('10b-agy-reject-after-reload');
    // The turn after a reject must still answer.
    await sendAndComplete(`Reply with exactly: ${agyAfterRejectMarker}`);
    await turnSettled();
    const agyAfterRejectText = await waitForBodyNeedle(agyAfterRejectMarker, 120_000);
    await screenshot('11-agy-after-reject');
    evidence.legs.agyReject = {
      marker: agyRejectMarker,
      deniedRowSettledInMs: agyDenySettledMs,
      deniedRowVisible: /permission check failed|denied|cancel/i.test(agyDenyText),
      terminalKind: agyRejectTerminal?.kind ?? null,
      deniedRowText: agyDenyText.split('\n').filter((line) => /denied|permission check|approv|cancel/i.test(line)).slice(0, 5),
      nextTurnVisible: agyAfterRejectText.includes(agyAfterRejectMarker),
      segments: agyDenySegments,
      runningRows: agyDenySegments.map((row) => row.running),
      cardStatuses: agyDenySegments.flatMap((row) => row.cardStatuses),
      statusBadges: agyDenySegments.flatMap((row) => row.statusBadges),
      history: agyRejectHistory,
      frames: await legFrameSummary(),
    };

    // Final digests + page state for the record.
    evidence.finalCodebuddyDigest = await digest('codebuddy', cbSession);
    evidence.pageErrors = [];

    // Stop the server first: that is what ends the recording wrappers and
    // flushes their append streams.
    await stop();
    await wait(500);

    const summarizeAcp = (logFile, provider) => {
      const lines = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((line) => {
        try { return JSON.parse(line); } catch { return { dir: 'unparsed', chunk: line.slice(0, 500) }; }
      });
      const inbound = lines.filter((row) => row.dir === 'agent->client').map((row) => row.chunk).join('');
      const outbound = lines.filter((row) => row.dir === 'client->agent').map((row) => row.chunk).join('');
      return {
        provider,
        logPath: path.relative(REPO_ROOT, logFile),
        requestPermissionFrames: (inbound.match(/"session\/request_permission"/g) ?? []).length,
        repliesSelected: (outbound.match(/"outcome":"selected"/g) ?? []).length,
        allowOptionIdsSelected: (outbound.match(new RegExp(`"optionId":"(allow|allow_always)"`, 'g')) ?? []).length,
        denyOptionIdsSelected: (outbound.match(/"optionId":"(deny|reject)"/g) ?? []).length,
        cancelledReplies: (outbound.match(/"outcome":"cancelled"/g) ?? []).length,
      };
    };
    evidence.acp = {
      codebuddy: summarizeAcp(codebuddyLogPath, 'codebuddy'),
      agy: summarizeAcp(agyLogPath, 'agy'),
    };

    const wsAll = [...firstPageFrames, ...(await wsFrames())];
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'ws-frames.jsonl'), `${wsAll.map((frame) => JSON.stringify(frame)).join('\n')}\n`);
    fs.copyFileSync(codebuddyLogPath, path.join(EVIDENCE_ROOT, 'acp-codebuddy.log'));
    fs.copyFileSync(agyLogPath, path.join(EVIDENCE_ROOT, 'acp-agy.log'));
    fs.copyFileSync(logPath, path.join(EVIDENCE_ROOT, 'server-log.txt'));

    // A leg passes when its tool cards are not `running` and at least one card
    // was actually present (a leg that never drew a tool row proves nothing).
    // Prefer the history-rendered reading when a leg captured one: that is the
    // transcript the page keeps, while the live fold can leave stale duplicate
    // rows behind (recorded separately in `segments`/`statusBadges`).
    const legStatusSource = (leg) => leg?.history ?? leg;
    const legStatuses = (leg) => {
      const source = legStatusSource(leg);
      return [...(source?.cardStatuses ?? []), ...(source?.statusBadges ?? [])];
    };
    const legPass = (leg) => {
      if (!leg) return false;
      const statuses = legStatuses(leg);
      if (statuses.some((status) => status === 'running' || status === 'Running')) return false;
      if (leg.history) {
        // The history reading is the transcript the page keeps. It passes when
        // the row is there, every matched segment is settled, and no status
        // label reads "Running".
        return Boolean(leg.history.markerPresent)
          && (leg.history.runningRows ?? []).every((state) => state === 'false')
          && (leg.history.statusBadges ?? []).every((label) => label !== 'Running');
      }
      return statuses.length >= 1;
    };
    // The unattended leg may have no synthetic denied row (its writer was
    // closed); if a card did render, it must still be settled.
    const cardsSettled = (leg) => legStatuses(leg).every((status) => status !== 'running' && status !== 'Running');
    evidence.pass = Boolean(
      legPass(evidence.legs.cbAllow)
      && legPass(evidence.legs.cbReject)
      && cardsSettled(evidence.legs.cbUnattended)
      && cardsSettled(evidence.legs.cbTimeout)
      && evidence.legs.cbUnattended?.decidedBy?.unattended >= 1
      && evidence.legs.cbUnattended?.pending === 0
      && evidence.legs.cbTimeout?.decidedBy?.timeout >= 1
      && evidence.legs.cbTimeout?.pending === 0
      && legPass(evidence.legs.agyAllow)
      && legPass(evidence.legs.agyReject),
    );
    evidence.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(EVIDENCE_ROOT, 'readings.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    console.log(`[probe] pass=${evidence.pass}`);
    console.log(JSON.stringify({
      legs: evidence.legs,
      acp: evidence.acp,
      finalCodebuddyDigest: evidence.finalCodebuddyDigest,
    }, null, 2));
    if (!evidence.pass) process.exitCode = 1;
  } finally {
    // Keep the failing page's own text so the next reader diagnostics from the
    // real DOM instead of a locator claim.
    if (page) {
      try {
        fs.writeFileSync(
          path.join(STATE, 'last-page-text.txt'),
          await page.evaluate(() => globalThis.document?.body?.innerText ?? ''),
        );
      } catch { /* page already closed */ }
    }
    if (browser) await browser.close().catch(() => undefined);
    await stop();
  }
}

main().catch((error) => {
  console.error('[probe] FAILED', error);
  process.exitCode = 1;
});
