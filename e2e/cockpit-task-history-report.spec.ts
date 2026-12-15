import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import http from 'node:http';

import { expect, request, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';

import {
  navigateClientBounded,
  warmClientStartup,
} from './support/client-startup-warmup';
import type { ClientStartupEvidence } from './support/client-startup-warmup';

/**
 * The Cockpit project view presents the task-history semantic report (THSR-004), in a real
 * browser against the real server.
 *
 * THE FIXTURE IS THREE REAL PROJECTS, three real report stores on disk. Project A has a fresh
 * successful run; project B's last success is old AND a newer generation failed (the preserved-
 * success rule); project C only has an old success (stale). No API is mocked: the server reads
 * the report directories the spec writes, exactly as it reads a production store.
 *
 * WHAT IS READ, AND WHY EACH LEG EXISTS:
 *   · project switching — the same board route with three different `project` segments;
 *   · evidence navigation — each evidence ref is a link carrying the explicit task id and pointing
 *     at the project board (no task/session association is guessed);
 *   · judgment visibility — an open judgment with two candidate readings is drawn;
 *   · stale / failed states — B shows the failed refresh beside the preserved report, C shows stale;
 *   · mechanical vs semantic — the two sections declare their source, so interpretation never
 *     reads as Quay fact.
 *
 * The UI scenario runner is also invoked against the same three projects and its JSON report is
 * written under tmp/. Its arms replace a hand-written DOM assertion where a structured reading is
 * the honest answer.
 */

const TAG = '[cockpit-task-history-report]';
/** Where the DoD's screenshots land; `tmp/` is git-ignored. */
const SHOT_DIR = path.join(process.cwd(), 'tmp', 'thsr-004');
const SCENARIO_DIR = path.join(process.cwd(), 'tmp', 'thsr-004');
const DATA_DIR = process.env.QUAY_E2E_DATA_DIR ?? '';
const FIXTURE_HOME = process.env.QUAY_E2E_DEBUG_AGENT_HOME ?? '';
const RUNNER = path.join(process.cwd(), 'scripts', 'ui-scenario.mjs');
const USERNAME = 'cockpit-task-history-e2e';
const PASSWORD = 'cockpit-task-history-e2e-pass';
const DAY_MS = 24 * 60 * 60 * 1000;

type ProjectFixture = { workspace: string; name: string; projectId: string };

let baseURL = '';
let token = '';
let scenarioFile = '';
const projects: Record<'fresh' | 'failed' | 'stale', ProjectFixture> = {
  fresh: { workspace: '', name: 'thsr-fresh', projectId: '' },
  failed: { workspace: '', name: 'thsr-failed', projectId: '' },
  stale: { workspace: '', name: 'thsr-stale', projectId: '' },
};
/** THSR-005 fixtures: a project with no report (generate) and one with an old success (failure). */
const generation: Record<'generate' | 'fail', ProjectFixture> = {
  generate: { workspace: '', name: 'thsr-generate', projectId: '' },
  fail: { workspace: '', name: 'thsr-generate-fail', projectId: '' },
};
/** THSR-008: a project indexed before the test, so the product-created document can generate. */
const uiSetup: ProjectFixture = { workspace: '', name: 'thsr-ui-setup', projectId: '' };
/** THSR-008: a clean project whose unconfigured refusal drives the report panel's deep link. */
const uiDeepLink: ProjectFixture = { workspace: '', name: 'thsr-ui-deep-link', projectId: '' };
/** THSR-009: a project with NO local feature settings, so the server-level Settings block applies. */
const uiFeature: ProjectFixture = { workspace: '', name: 'thsr-ui-feature', projectId: '' };
/** The shared document the e2e server's isolated HOME resolves; it must not exist before Save. */
const SHARED_INFERENCE_PATH = path.join(DATA_DIR, '.config', 'cloudpit', 'inference.settings.json');
/** THSR-009: the server-level feature block Settings edits for `uiFeature`. */
const SERVER_FEATURE_SETTINGS = path.join(DATA_DIR, '.config', 'cloudpit', 'task-history-report.settings.json');
const INFERENCE_KEY_DIR = path.join(DATA_DIR, '.config', 'cloudpit', 'inference-keys');
const UI_SECRET_DEFAULT = 'e2e-secret-default-8f3c';
const UI_SECRET_TASK_HISTORY = 'e2e-secret-task-history-5a91';

const FIXTURE = path.join(process.cwd(), 'scripts', '__fixtures__', 'task-history');
const RECORDED_PROVIDER = path.join(FIXTURE, 'recorded-model', 'provider.mjs');
const SEMANTICS = path.join(FIXTURE, 'recorded-model', 'semantics.json');
const GENERATED_MODEL = 'fixture:thsr-generation';
const FAILED_MODEL = 'fixture:thsr-generation-fail';

/** A fake OpenAI-compatible completion endpoint the real server calls over HTTP. */
let fakeServer: http.Server | null = null;
let fakeBaseUrl = '';

const startupEvidence: ClientStartupEvidence = {
  pageErrors: [],
  consoleErrors: [],
  requestFailures: [],
  warmup: null,
};

function iso(msAgo: number): string {
  return new Date(Date.now() - msAgo).toISOString();
}

/** One minimal but schema-valid semantic report for a fixture project. */
function reportFixture(name: string, generatedAt: string): Record<string, unknown> {
  return {
    schema: 'task-history-semantic-report/v1',
    schemaVersion: '1.0.0',
    promptVersion: 'task-history-semantic-prompt/v1',
    generatedAt,
    snapshotHash: `sha256:${'a'.repeat(64)}`,
    inputHash: `sha256:${'b'.repeat(64)}`,
    provider: { id: 'e2e-fixture', kind: 'command', model: `fixture:${name}` },
    mechanicalBaseline: { taskCount: 2, statusCounts: { done: 1, 'needs-human': 1 } },
    taskSemantics: [
      { taskId: 'task-alpha', status: 'done', labels: ['gap'], dependsOn: [] },
      { taskId: 'task-beta', status: 'needs-human', labels: ['gap'], dependsOn: [] },
    ],
    themes: [{ id: 'theme-1', title: `${name} theme` }],
    developments: [
      {
        id: `${name}-dev-1`,
        themeId: 'theme-1',
        taskId: 'task-alpha',
        at: generatedAt,
        expectation: `${name} expectation`,
        interpretation: `${name} interpretation`,
        currentBoundary: `${name} boundary`,
        evidence: [
          { taskId: 'task-alpha', section: 'evidence', startLine: 4, endLine: 8, excerptHash: `sha256:${'c'.repeat(64)}` },
          { taskId: 'task-beta', section: 'proposal', startLine: 2, endLine: 3, excerptHash: `sha256:${'d'.repeat(64)}` },
        ],
      },
    ],
    openItems: [
      {
        id: `${name}-open-1`,
        category: 'needs-human-verification',
        status: 'pending-verification',
        source: 'mechanical',
        question: `${name} verification is pending?`,
        reason: 'pending',
        taskIds: ['task-beta'],
        evidenceRefs: [],
      },
    ],
    reportHash: `sha256:${'e'.repeat(64)}`,
  };
}

/** The THSR-003 store: one open judgment with two candidates and opposing evidence. */
function judgmentFixture(name: string): Record<string, unknown> {
  return {
    schema: 'task-history-judgment-store/v1',
    schemaVersion: '1.0.0',
    createdAt: iso(DAY_MS),
    updatedAt: iso(0),
    judgments: [
      {
        judgmentId: `${name}-judgment-1`,
        status: 'open',
        question: `${name}: is task-beta verified?`,
        createdAt: iso(DAY_MS),
        creationTrigger: { kind: 'uncertain-input', key: `${name}-k`, detail: 'pending verification' },
        candidateInterpretations: [
          {
            id: 'candidate-1',
            interpretation: 'It is genuinely unknown; keep it pending.',
            evidenceFor: [{ kind: 'model', taskId: 'task-beta', section: null, excerptHash: null, detail: 'needs-human' }],
            evidenceAgainst: [],
          },
          {
            id: 'candidate-2',
            interpretation: 'It resolved outside the frozen window.',
            evidenceFor: [],
            evidenceAgainst: [{ kind: 'mechanical', taskId: 'task-alpha', section: null, excerptHash: null, detail: 'done' }],
          },
        ],
        positiveEvidence: [{ kind: 'model', taskId: 'task-beta', section: null, excerptHash: null, detail: 'pending' }],
        negativeEvidence: [{ kind: 'mechanical', taskId: 'task-beta', section: null, excerptHash: null, detail: 'needs-human' }],
      },
    ],
  };
}

/** Writes one run directory the production reader will discover. */
function seedRun(
  workspace: string,
  runId: string,
  options: { generatedAt: string; status?: 'success' | 'failed'; failure?: { code: string; message: string } },
): void {
  const dir = path.join(workspace, '.quay', 'task-history-reports', runId);
  fs.mkdirSync(dir, { recursive: true });
  const name = path.basename(workspace);
  fs.writeFileSync(path.join(dir, 'run.json'), `${JSON.stringify({
    schema: 'task-history-report-run-store/v1',
    runId,
    projectPath: workspace,
    status: options.status ?? 'success',
    finishedAt: options.generatedAt,
    ...(options.failure ? { error: options.failure } : {}),
  }, null, 2)}\n`);
  if (options.status !== 'failed') {
    fs.writeFileSync(path.join(dir, 'report.json'), `${JSON.stringify(reportFixture(name, options.generatedAt), null, 2)}\n`);
    fs.writeFileSync(path.join(dir, 'judgments.json'), `${JSON.stringify(judgmentFixture(name), null, 2)}\n`);
  }
}

/**
 * Start the fake completion endpoint the real server calls over HTTP.
 *
 * THSR-008 deliberately does NOT publish the shared inference document here: the real browser
 * test below starts from an empty Settings → Inference, creates both profiles through the
 * product, and proves the document appears only after the UI's Save. The endpoint address is
 * published so the UI test can type it into the profile editor.
 */
async function startFakeCompletionServer(): Promise<void> {
  fakeServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw === '' ? '{}' : raw) as Record<string, unknown>;
      const model = typeof body.model === 'string' ? body.model : '';
      const messages = Array.isArray(body.messages) ? body.messages as Array<Record<string, unknown>> : [];
      const user = messages
        .filter((message) => message.role === 'user')
        .map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)))
        .join('\n');
      if (model.endsWith('-fail')) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'forced e2e failure' } }));
        return;
      }
      // The generate arm must stay observable as "running" long enough for a 409.
      const delay = model === GENERATED_MODEL ? 600 : 0;
      setTimeout(() => {
        // TEST-ONLY: replay the recorded provider to obtain deterministic JSON. Production
        // generation makes its own HTTP call and spawns nothing.
        const run = spawnSync(process.execPath, [RECORDED_PROVIDER, '--semantics', SEMANTICS], {
          input: `${user}\n`,
          encoding: 'utf8',
        });
        if (run.status !== 0) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'recorded provider failed' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: run.stdout.trim() }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }));
      }, delay);
    });
  });
  await new Promise<void>((resolve) => fakeServer?.listen(0, '127.0.0.1', resolve));
  const address = fakeServer.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  fakeBaseUrl = `http://127.0.0.1:${port}/v1`;
}

/**
 * Turns a project workspace into one a real in-process generation run can read: the frozen-10
 * fixture task store and its events, and a feature settings block that names the shared
 * `task-history` profile (with a per-project model override).
 */
function seedGenerationProject(workspace: string, model: string, options: { featureSettings?: boolean } = {}): void {
  const quay = path.join(workspace, '.quay');
  fs.mkdirSync(quay, { recursive: true });
  fs.writeFileSync(path.join(quay, 'config.yml'), 'project: fixture\n');
  fs.cpSync(path.join(FIXTURE, 'frozen-10', 'tasks'), path.join(workspace, 'tasks'), { recursive: true });

  const start = Date.now() - 2 * 60 * 60 * 1000;
  const events = fs.readFileSync(path.join(FIXTURE, 'frozen-10', 'events.jsonl'), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line, index) => {
      const event = JSON.parse(line) as Record<string, unknown>;
      const at = new Date(start + index * 1000).toISOString();
      return JSON.stringify({ ...event, at, recordedAt: at });
    });
  fs.writeFileSync(path.join(quay, 'task-status-events.jsonl'), `${events.join('\n')}\n`);

  if (options.featureSettings === false) return;
  fs.writeFileSync(path.join(quay, 'task-history-report.settings.json'), `${JSON.stringify({
    schema: 'task-history-report-settings/v2',
    profile: 'task-history',
    model,
    batchSize: 4,
    maxSectionChars: 4000,
  }, null, 2)}\n`);
}

function hashTree(root: string): string {
  const hash = createHash('sha256');
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) {
        hash.update(`d:${path.relative(root, full)}\n`);
        walk(full);
      } else {
        hash.update(`f:${path.relative(root, full)}:${fs.readFileSync(full, 'utf8')}\n`);
      }
    }
  };
  walk(root);
  return hash.digest('hex');
}

function runDirectories(workspace: string): string[] {
  const root = path.join(workspace, '.quay', 'task-history-reports');
  return fs.existsSync(root)
    ? fs.readdirSync(root).filter((name) => !name.startsWith('.')).sort()
    : [];
}

async function createAccount(api: APIRequestContext): Promise<string> {
  const register = await api.post('/api/auth/register', { data: { username: USERNAME, password: PASSWORD } });
  const registered = await register.json().catch(() => null);
  if (typeof registered?.token === 'string') {
    await api.post('/api/user/complete-onboarding', { headers: { Authorization: `Bearer ${registered.token}` } });
    return registered.token;
  }
  const login = await api.post('/api/auth/login', { data: { username: USERNAME, password: PASSWORD } });
  const loggedIn = await login.json().catch(() => null);
  if (typeof loggedIn?.token !== 'string') {
    throw new Error(`could not create or sign in as ${USERNAME}: ${register.status()} / ${login.status()}`);
  }
  return loggedIn.token;
}

async function armScenario(api: APIRequestContext, projectPath: string, name: string): Promise<void> {
  const scenario = {
    version: 1,
    dialect: 'claude',
    home: 'gate',
    transcript: { mode: 'per-row-jsonl' },
    seed: { title: `THSR ${name}`, userText: `Report fixture for ${name}.` },
    steps: [{ at: 0, op: 'wait' }],
    expect: { rows: { delta: 0 }, content: { mustContain: [name] } },
  };
  const response = await api.post('/api/debug-agent/scenarios', { data: { projectPath, scenario } });
  if (!response.ok()) {
    throw new Error(`arming ${name} failed (${response.status()}): ${await response.text()}`);
  }
}

/** Drives `GET /api/projects` until the workspace is indexed; answers its Cloudpit project id. */
async function waitForProject(api: APIRequestContext, workspace: string, budgetMs = 45_000): Promise<string> {
  const deadline = Date.now() + budgetMs;
  let last = 'never asked';
  while (Date.now() < deadline) {
    const response = await api.get('/api/projects');
    if (response.ok()) {
      const rows = (await response.json()) as Array<{ projectId?: string; fullPath?: string; path?: string }>;
      const row = rows.find((candidate) => (candidate.fullPath ?? candidate.path) === workspace);
      if (row && typeof row.projectId === 'string') return row.projectId;
      last = `GET /api/projects listed no project at ${workspace}`;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`the fixture project never appeared after ${budgetMs}ms: ${last}`);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  baseURL = test.info().project.use.baseURL ?? '';
  if (baseURL === '') throw new Error('playwright.config.ts must give this project a baseURL');
  if (DATA_DIR === '' || FIXTURE_HOME === '') {
    throw new Error('playwright.config.ts must publish QUAY_E2E_DATA_DIR and QUAY_E2E_DEBUG_AGENT_HOME');
  }
  fs.mkdirSync(SHOT_DIR, { recursive: true });

  for (const key of ['fresh', 'failed', 'stale'] as const) {
    projects[key].workspace = path.join(FIXTURE_HOME, projects[key].name);
    fs.mkdirSync(path.join(projects[key].workspace, '.quay'), { recursive: true });
    fs.writeFileSync(path.join(projects[key].workspace, '.quay', 'config.yml'), 'project: fixture\n');
  }
  seedRun(projects.fresh.workspace, 'run-success', { generatedAt: iso(60 * 60 * 1000) });
  seedRun(projects.failed.workspace, 'run-old-success', { generatedAt: iso(10 * DAY_MS) });
  seedRun(projects.failed.workspace, 'run-failed', {
    generatedAt: iso(60 * 60 * 1000),
    status: 'failed',
    failure: { code: 'provider-429', message: 'rate limited during generation' },
  });
  seedRun(projects.stale.workspace, 'run-old-success', { generatedAt: iso(10 * DAY_MS) });

  generation.generate.workspace = path.join(FIXTURE_HOME, generation.generate.name);
  generation.fail.workspace = path.join(FIXTURE_HOME, generation.fail.name);
  uiSetup.workspace = path.join(FIXTURE_HOME, uiSetup.name);
  uiDeepLink.workspace = path.join(FIXTURE_HOME, uiDeepLink.name);
  uiFeature.workspace = path.join(FIXTURE_HOME, uiFeature.name);
  await startFakeCompletionServer();
  seedGenerationProject(generation.generate.workspace, GENERATED_MODEL);
  seedGenerationProject(generation.fail.workspace, FAILED_MODEL);
  seedGenerationProject(uiSetup.workspace, GENERATED_MODEL);
  seedGenerationProject(uiDeepLink.workspace, GENERATED_MODEL);
  // THSR-009: this project has no `.quay` feature file — the Settings-edited server-level block
  // is the one a generation run must read.
  seedGenerationProject(uiFeature.workspace, GENERATED_MODEL, { featureSettings: false });
  fs.rmSync(SERVER_FEATURE_SETTINGS, { force: true });
  seedRun(generation.fail.workspace, 'run-old-success', { generatedAt: iso(10 * DAY_MS) });

  const bootstrap = await request.newContext({ baseURL });
  token = await createAccount(bootstrap);
  await bootstrap.dispose();

  const api = await request.newContext({ baseURL, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
  for (const key of ['fresh', 'failed', 'stale'] as const) {
    await armScenario(api, projects[key].workspace, projects[key].name);
  }
  for (const key of ['generate', 'fail'] as const) {
    await armScenario(api, generation[key].workspace, generation[key].name);
  }
  await armScenario(api, uiSetup.workspace, uiSetup.name);
  await armScenario(api, uiDeepLink.workspace, uiDeepLink.name);
  await armScenario(api, uiFeature.workspace, uiFeature.name);
  for (const key of ['fresh', 'failed', 'stale'] as const) {
    projects[key].projectId = await waitForProject(api, projects[key].workspace);
  }
  for (const key of ['generate', 'fail'] as const) {
    generation[key].projectId = await waitForProject(api, generation[key].workspace);
  }
  uiSetup.projectId = await waitForProject(api, uiSetup.workspace);
  uiDeepLink.projectId = await waitForProject(api, uiDeepLink.workspace);
  uiFeature.projectId = await waitForProject(api, uiFeature.workspace);
  await api.dispose();

  startupEvidence.warmup = await warmClientStartup(baseURL, DATA_DIR);

  scenarioFile = path.join(SCENARIO_DIR, 'cockpit-task-history-report.json');
  fs.writeFileSync(scenarioFile, `${JSON.stringify({
    name: 'cockpit-task-history-report',
    description: 'THSR-004: fresh report, a failed refresh preserving the last success, and a stale report, each on its own project board.',
    steps: [
      {
        open: 'cockpit-board',
        project: projects.fresh.projectId,
        checkpoint: true,
        expect: {
          routeIncludes: '/cockpit',
          cockpitViewIs: 'board',
          taskHistoryReportState: 'fresh',
          taskHistoryReportStale: false,
          taskHistoryReportDevelopmentIds: ['thsr-fresh-dev-1'],
          taskHistoryReportJudgmentIds: ['thsr-fresh-judgment-1'],
          taskHistoryReportCandidateCount: 2,
          taskHistoryReportEvidenceTaskIds: ['task-alpha', 'task-beta'],
          taskHistoryReportProvenanceModel: 'fixture:thsr-fresh',
          taskHistoryReportMechanicalStatusCounts: { done: 1, 'needs-human': 1 },
        },
      },
      {
        open: 'cockpit-board',
        project: projects.failed.projectId,
        checkpoint: true,
        expect: {
          taskHistoryReportState: 'failed',
          taskHistoryReportFailureCode: 'provider-429',
          taskHistoryReportDevelopmentIds: ['thsr-failed-dev-1'],
        },
      },
      {
        open: 'cockpit-board',
        project: projects.stale.projectId,
        checkpoint: true,
        expect: {
          taskHistoryReportState: 'stale',
          taskHistoryReportStale: true,
        },
      },
      {
        // THSR-005: the generated project was run by the test above; the surface publishes the
        // job's terminal state, so the scenario asserts the same declaration the panel draws.
        open: 'cockpit-board',
        project: generation.generate.projectId,
        checkpoint: true,
        expect: {
          taskHistoryReportState: 'fresh',
          taskHistoryReportGenerationStatus: 'succeeded',
          taskHistoryReportProvenanceModel: GENERATED_MODEL,
        },
      },
    ],
  }, null, 2)}\n`);
  console.log(`${TAG} projects=${JSON.stringify(projects)}`);
});

async function openBoard(browser: Browser, projectId: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  await context.addInitScript(({ authToken }: { authToken: string }) => {
    window.localStorage.setItem('auth-token', authToken);
    window.localStorage.setItem('userLanguage', 'en');
  }, { authToken: token });
  const page = await context.newPage();
  page.on('pageerror', (error) => startupEvidence.pageErrors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') startupEvidence.consoleErrors.push(message.text());
  });
  await navigateClientBounded(page, `/cockpit?view=board&project=${encodeURIComponent(projectId)}`, '[data-testid="cockpit-page"]', startupEvidence);
  await page.locator('[data-testid="cockpit-task-history-report"]').first().waitFor({ state: 'visible', timeout: 30_000 });
  return { page, close: () => context.close() };
}

test('a fresh report is the project view, with Quay facts and model interpretation visibly separate', async ({ browser }) => {
  const { page, close } = await openBoard(browser, projects.fresh.projectId);
  try {
    await expect(page.locator('[data-testid="cockpit-task-history-report"]')).toHaveAttribute('data-report-state', 'fresh');
    const mechanical = page.locator('[data-testid="task-history-mechanical"]');
    await expect(mechanical).toHaveAttribute('data-source', 'quay-authority');
    await expect(mechanical).toContainText('Mechanical facts · Quay authority');
    await expect(mechanical).toContainText('2 frozen tasks');
    const semantic = page.locator('[data-testid="task-history-semantic"]');
    await expect(semantic).toHaveAttribute('data-source', 'model-interpretation');
    await expect(semantic).toContainText('thsr-fresh interpretation');
    // Provenance is on screen: provider, prompt and schema versions.
    const provenance = page.locator('[data-testid="task-history-provenance"]');
    await expect(provenance).toContainText('fixture:thsr-fresh');
    await expect(provenance).toContainText('task-history-semantic-prompt/v1');
    await page.screenshot({ path: path.join(SHOT_DIR, 'fresh-report.png'), fullPage: true });
    console.log(`${TAG} fresh provenance=${(await provenance.textContent()) ?? ''}`);
  } finally {
    await close();
  }
});

test('an open judgment and its candidate readings are visible', async ({ browser }) => {
  const { page, close } = await openBoard(browser, projects.fresh.projectId);
  try {
    const judgment = page.locator('[data-testid="task-history-judgment"]').first();
    await expect(judgment).toBeVisible();
    await expect(judgment).toContainText('thsr-fresh: is task-beta verified?');
    await expect(page.locator('[data-testid="task-history-judgment-candidate"]')).toHaveCount(2);
    await page.screenshot({ path: path.join(SHOT_DIR, 'open-judgment.png'), fullPage: true });
  } finally {
    await close();
  }
});

test('evidence navigation names an explicit Quay task and opens the project board', async ({ browser }) => {
  const { page, close } = await openBoard(browser, projects.fresh.projectId);
  try {
    const evidence = page.locator('[data-testid="task-history-evidence"][data-task-id="task-alpha"]').first();
    await expect(evidence).toBeVisible();
    const href = await evidence.getAttribute('href');
    expect(href ?? '', 'an unfocusable evidence ref links to the project board').toContain('/cockpit?view=board');
    // The task id is explicit; there is no session anywhere in the report declaration.
    const declaration = await page.locator('[data-testid="cockpit-task-history-report"]')
      .getAttribute('data-cockpit-task-history-report');
    expect(declaration ?? '').not.toContain('session');
    expect(JSON.parse(declaration ?? '{}').evidenceTaskIds).toEqual(['task-alpha', 'task-beta']);
    await page.screenshot({ path: path.join(SHOT_DIR, 'evidence-navigation.png'), fullPage: true });
    console.log(`${TAG} evidence href=${href ?? ''}`);
  } finally {
    await close();
  }
});

test('a failed refresh keeps the last successful report and names the failure', async ({ browser }) => {
  const { page, close } = await openBoard(browser, projects.failed.projectId);
  try {
    await expect(page.locator('[data-testid="cockpit-task-history-report"]')).toHaveAttribute('data-report-state', 'failed');
    const failure = page.locator('[data-testid="task-history-failure"]');
    await expect(failure).toBeVisible();
    await expect(failure).toContainText('showing the last successful report');
    await expect(failure).toContainText('provider-429');
    // The preserved report's semantic body is still drawn beside the failure.
    await expect(page.locator('[data-testid="task-history-semantic"]')).toContainText('thsr-failed interpretation');
    await page.screenshot({ path: path.join(SHOT_DIR, 'failed-refresh.png'), fullPage: true });
  } finally {
    await close();
  }
});

test('a stale report is labelled stale while its content stays visible', async ({ browser }) => {
  const { page, close } = await openBoard(browser, projects.stale.projectId);
  try {
    await expect(page.locator('[data-testid="cockpit-task-history-report"]')).toHaveAttribute('data-report-state', 'stale');
    await expect(page.locator('[data-testid="task-history-stale"]')).toContainText('Stale report');
    await expect(page.locator('[data-testid="task-history-semantic"]')).toContainText('thsr-stale interpretation');
    await page.screenshot({ path: path.join(SHOT_DIR, 'stale-report.png'), fullPage: true });
  } finally {
    await close();
  }
});

/** A signed-in workspace page in a context whose storage already carries the e2e token. */
async function openWorkspacePage(context: import('@playwright/test').BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await navigateClientBounded(page, '/', '[data-app-shell]', startupEvidence);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 });
  return page;
}

/** A signed-in workspace page, where the sidebar and command palette are mounted. */
async function openWorkspace(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  await context.addInitScript(({ authToken }: { authToken: string }) => {
    window.localStorage.setItem('auth-token', authToken);
    window.localStorage.setItem('userLanguage', 'en');
  }, { authToken: token });
  return { page: await openWorkspacePage(context), close: () => context.close() };
}

/**
 * Open Settings → Inference through the command palette.
 *
 * The palette entry is `SETTINGS_MAIN_TABS`'s Inference row, so this leg also proves the tab is
 * reachable from the command palette; the sidebar button is asserted beside it.
 */
async function openInferenceSettings(page: Page): Promise<void> {
  await page.keyboard.press('Control+k');
  const search = page.getByPlaceholder(/Type to search anything/);
  await search.waitFor({ state: 'visible', timeout: 15_000 });
  await search.fill('inference');
  await page.getByText('Settings: Inference').first().click();
  const surface = page.locator('[data-inference-settings]').first();
  await surface.waitFor({ state: 'visible', timeout: 30_000 });
  // The tab renders its loading branch inside the same container; wait for the reading so a
  // following edit/fill is not racing the first GET (its inputs are disabled while loading).
  await expect(surface).not.toHaveAttribute('data-inference-status', 'loading', { timeout: 30_000 });
}

test('a real browser creates both profiles from an empty document and generates a fresh report', async ({ browser }) => {
  expect(fs.existsSync(SHARED_INFERENCE_PATH), 'the run starts with no shared inference document').toBe(false);
  const { page, close } = await openWorkspace(browser);
  try {
    await openInferenceSettings(page);

    // The sidebar lists the tab, and the empty state declares source/revision/status.
    await expect(page.locator('[data-settings-tab="inference"]')).toHaveCount(2); // desktop + mobile
    const surface = page.locator('[data-inference-settings]');
    await expect(surface).toHaveAttribute('data-inference-source', 'none');
    await expect(surface).toHaveAttribute('data-inference-status', 'unconfigured');
    await expect(page.locator('[data-inference-revision-badge]')).toHaveText('missing');
    await page.screenshot({ path: path.join(SHOT_DIR, 'inference-empty.png'), fullPage: true });

    // Both drafts are a review: opening and editing them writes nothing.
    await page.locator('[data-inference-setup-defaults]').click();
    await expect(page.locator('[data-inference-editor]')).toHaveCount(2);
    const fill = async (id: string, values: Record<string, string>): Promise<void> => {
      const editor = page.locator(`[data-inference-editor="${id}"]`);
      for (const [field, value] of Object.entries(values)) {
        await editor.locator(`[data-inference-field="${field}"]`).fill(value);
      }
    };
    await fill('default', {
      baseUrl: fakeBaseUrl,
      model: 'fixture:reply-suggestions',
      secret: UI_SECRET_DEFAULT,
    });
    // THSR-009 selects this profile for the task-history run, so it must speak the fake
    // endpoint's OpenAI wire dialect (the empty-state draft defaults to anthropic).
    await page.locator('[data-inference-editor="default"] [data-inference-field="protocol"]').selectOption('openai');
    await fill('task-history', {
      baseUrl: fakeBaseUrl,
      model: GENERATED_MODEL,
      secret: UI_SECRET_TASK_HISTORY,
    });
    expect(fs.existsSync(SHARED_INFERENCE_PATH), 'no document exists before the UI Save').toBe(false);
    await page.screenshot({ path: path.join(SHOT_DIR, 'inference-editor.png'), fullPage: true });

    await page.locator('[data-inference-save]').click();
    await expect(page.locator('[data-inference-profile="default"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-inference-profile="task-history"]')).toBeVisible();
    await expect(surface).toHaveAttribute('data-inference-source', 'file');
    await expect(surface).toHaveAttribute('data-inference-status', 'configured');
    await page.screenshot({ path: path.join(SHOT_DIR, 'inference-saved.png'), fullPage: true });

    // The product wrote the document, and the write-only secrets live in their 0600 key files.
    const sharedDocument = JSON.parse(fs.readFileSync(SHARED_INFERENCE_PATH, 'utf8')) as {
      schema?: string;
      profiles?: Record<string, { baseUrl?: string; model?: string }>;
    };
    expect(sharedDocument.schema).toBe('inference-settings/v1');
    expect(sharedDocument.profiles?.['task-history']?.model).toBe(GENERATED_MODEL);
    expect(sharedDocument.profiles?.default?.model).toBe('fixture:reply-suggestions');
    for (const [id, secret] of [['default', UI_SECRET_DEFAULT], ['task-history', UI_SECRET_TASK_HISTORY]] as const) {
      const keyFile = path.join(INFERENCE_KEY_DIR, `${id}.key`);
      expect(fs.existsSync(keyFile), `${id}.key exists`).toBe(true);
      expect(fs.readFileSync(keyFile, 'utf8')).toBe(secret);
      expect(fs.statSync(keyFile).mode & 0o777).toBe(0o600);
    }

    // THSR-009: the SAME tab edits the server-level task-history block. The project fixtures
    // keep their own `.quay` files; this save must create ONLY the server-level document.
    const feature = page.locator('[data-task-history-feature]');
    await feature.waitFor({ state: 'visible', timeout: 30_000 });
    const localFeatureFiles = [uiSetup.workspace, uiDeepLink.workspace, generation.generate.workspace]
      .map((workspace) => path.join(workspace, '.quay', 'task-history-report.settings.json'));
    const localBefore = localFeatureFiles.map((file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null));
    expect(fs.existsSync(SERVER_FEATURE_SETTINGS), 'no server-level feature block before the save').toBe(false);
    await page.locator('[data-task-history-field="profile"]').selectOption('default');
    await page.locator('[data-task-history-field="batchSize"]').fill('7');
    await page.locator('[data-task-history-field="maxSectionChars"]').fill('2000');
    await page.locator('[data-task-history-save]').click();
    await expect(page.locator('[data-task-history-revision-badge]')).not.toHaveText('missing', { timeout: 30_000 });
    const featureDocument = JSON.parse(fs.readFileSync(SERVER_FEATURE_SETTINGS, 'utf8')) as {
      schema?: string; profile?: string; batchSize?: number; maxSectionChars?: number;
    };
    expect(featureDocument.schema).toBe('task-history-report-settings/v2');
    expect(featureDocument.profile).toBe('default');
    expect(featureDocument.batchSize).toBe(7);
    expect(featureDocument.maxSectionChars).toBe(2000);
    expect(localFeatureFiles.map((file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)))
      .toEqual(localBefore);
    await page.screenshot({ path: path.join(SHOT_DIR, 'inference-task-history-saved.png'), fullPage: true });

    // No secret value and no settings path are rendered anywhere in the page.
    const rendered = await page.evaluate(() => document.body.innerText);
    for (const forbidden of [UI_SECRET_DEFAULT, UI_SECRET_TASK_HISTORY, '.config/cloudpit', 'inference.settings.json', 'inference-keys', 'task-history-report.settings.json']) {
      expect(rendered, `the page never renders ${forbidden}`).not.toContain(forbidden);
    }

    // Mobile remains usable: the pill bar carries the tab and the same panel renders at 390×844.
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileTab = page.locator('[data-settings-tab="inference"]').last();
    await expect(mobileTab).toBeVisible();
    await mobileTab.click();
    await expect(page.locator('[data-inference-settings]')).toBeVisible();
    await expect(page.locator('[data-inference-profile="default"]')).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'inference-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 900 });

    // Close Settings, open the cockpit board, and generate against the deterministic fake
    // endpoint — all through the product.
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-inference-settings]')).toHaveCount(0);
    await navigateClientBounded(
      page,
      `/cockpit?view=board&project=${encodeURIComponent(uiSetup.projectId)}`,
      '[data-testid="cockpit-task-history-report"]',
      startupEvidence,
    );
    const report = page.locator('[data-testid="cockpit-task-history-report"]');
    await expect(report).toHaveAttribute('data-report-state', 'none');
    await page.locator('[data-testid="task-history-generate"]').click();
    await expect(report).toHaveAttribute('data-report-state', 'fresh', { timeout: 30_000 });
    await expect(page.locator('[data-testid="task-history-provenance"]')).toContainText(GENERATED_MODEL);
    await page.screenshot({ path: path.join(SHOT_DIR, 'inference-generated-report.png'), fullPage: true });
    const dirs = runDirectories(uiSetup.workspace);
    expect(dirs.length, 'one generated run is installed').toBe(1);
    const manifest = JSON.parse(fs.readFileSync(
      path.join(uiSetup.workspace, '.quay', 'task-history-reports', dirs[0] ?? '', 'run.json'), 'utf8',
    )) as { status?: string; provider?: { profile?: string; model?: string } };
    expect(manifest.status).toBe('succeeded');
    expect(manifest.provider?.profile).toBe('task-history');
    expect(manifest.provider?.model).toBe(GENERATED_MODEL);

    // THSR-009: with no project-local override, the run reads the Settings-edited server block.
    // The profile selection and the batch size are visible in the installed run record.
    const featureTasks = hashTree(path.join(uiFeature.workspace, 'tasks'));
    await navigateClientBounded(
      page,
      `/cockpit?view=board&project=${encodeURIComponent(uiFeature.projectId)}`,
      '[data-testid="cockpit-task-history-report"]',
      startupEvidence,
    );
    const featureReport = page.locator('[data-testid="cockpit-task-history-report"]');
    await expect(featureReport).toHaveAttribute('data-report-state', 'none');
    await page.locator('[data-testid="task-history-generate"]').click();
    await expect(featureReport).toHaveAttribute('data-report-state', 'fresh', { timeout: 30_000 });
    await expect(page.locator('[data-testid="task-history-provenance"]')).toContainText('fixture:reply-suggestions');
    const featureDirs = runDirectories(uiFeature.workspace);
    expect(featureDirs.length, 'one settings-driven run is installed').toBe(1);
    const runRecord = JSON.parse(fs.readFileSync(
      path.join(uiFeature.workspace, '.quay', 'task-history-reports', featureDirs[0] ?? '', 'run-record.json'), 'utf8',
    )) as {
      provider?: { profile?: string; model?: string };
      batches?: Array<{ pass?: string; taskIds?: string[] }>;
    };
    const extraction = (runRecord.batches ?? []).filter((batch) => batch.pass === 'task-extraction');
    expect(extraction.length, 'batchSize=7 over the 11-task fixture is 2 extraction batches').toBe(2);
    expect(extraction.flatMap((batch) => batch.taskIds ?? [])).toHaveLength(11);
    expect(runRecord.provider?.profile, 'the Settings-selected profile is the one the run used').toBe('default');
    expect(runRecord.provider?.model).toBe('fixture:reply-suggestions');
    expect(hashTree(path.join(uiFeature.workspace, 'tasks')), 'the run never writes the task store').toBe(featureTasks);
    await page.screenshot({ path: path.join(SHOT_DIR, 'inference-task-history-generated.png'), fullPage: true });
  } finally {
    await close();
  }
});

test('the report panel deep link opens Settings → Inference with the task-history profile ready', async ({ browser }) => {
  const { page, close } = await openBoard(browser, uiDeepLink.projectId);
  const backup = `${SHARED_INFERENCE_PATH}.e2e-deep-link-bak`;
  try {
    // No document: a real Generate answers `profile-unconfigured` (the panel's own button is
    // the only entry driven here). The document is restored before the next test.
    fs.renameSync(SHARED_INFERENCE_PATH, backup);
    await page.locator('[data-testid="task-history-generate"]').click();
    await expect(page.locator('[data-testid="task-history-generation-failure"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-testid="task-history-generation-guidance"]')).toContainText('Settings → Inference');
    const setup = page.locator('[data-testid="task-history-setup-inference"]');
    await expect(setup).toBeVisible();
    await setup.click();

    await expect(page.locator('[data-inference-settings]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-inference-settings]')).toHaveAttribute('data-inference-source', 'none');
    await expect(page.locator('[data-inference-editor="task-history"]')).toBeVisible({ timeout: 30_000 });

    // THSR-009: this project carries its own `.quay` feature file; opening Settings from its
    // board names that override, and a save here still writes only the server-level document.
    const override = page.locator('[data-task-history-project-override]');
    await expect(override).toBeVisible({ timeout: 30_000 });
    await expect(override).toHaveAttribute('data-task-history-project-path', uiDeepLink.workspace);
    const localFeature = path.join(uiDeepLink.workspace, '.quay', 'task-history-report.settings.json');
    const localBytes = fs.readFileSync(localFeature, 'utf8');
    const revisionBadge = page.locator('[data-task-history-revision-badge]');
    const revisionBefore = await revisionBadge.textContent();
    await page.locator('[data-task-history-field="batchSize"]').fill('8');
    await page.locator('[data-task-history-save]').click();
    await expect(revisionBadge).not.toHaveText(revisionBefore ?? '', { timeout: 30_000 });
    expect(fs.readFileSync(localFeature, 'utf8'), 'the project override is never rewritten').toBe(localBytes);
    await expect(override).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'inference-task-history-override.png'), fullPage: true });
    await page.screenshot({ path: path.join(SHOT_DIR, 'inference-deep-link.png'), fullPage: true });
  } finally {
    fs.renameSync(backup, SHARED_INFERENCE_PATH);
    await close();
  }
});

test('a stale Settings editor gets a readable conflict and reloads the latest reading', async ({ browser }) => {
  test.setTimeout(120_000);
  const { page, close } = await openWorkspace(browser);
  try {
    await openInferenceSettings(page);
    const revisionBefore = await page.locator('[data-inference-revision-badge]').textContent();

    // Another editor saves first. It uses the same product route and the revision it read, so
    // the page below is genuinely stale — the arm is about the page's reaction, not the writer.
    const api = await request.newContext({ baseURL, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
    try {
      const readingNow = await (await api.get('/api/settings/inference')).json() as {
        revision: string;
        profiles: Array<Record<string, unknown>>;
      };
      // A real content change: the revision is the document's content hash, so an identical
      // save would keep the same revision and no conflict would exist.
      const profiles = readingNow.profiles.map((profile) => (
        profile.id === 'default' ? { ...profile, model: 'fixture:reply-suggestions-v2' } : profile
      ));
      const bumped = await api.put('/api/settings/inference', {
        data: { expectedRevision: readingNow.revision, profiles },
      });
      expect(bumped.status()).toBe(200);
    } finally {
      await api.dispose();
    }

    // The page's stale revision is refused and reloaded instead of overwriting.
    await page.locator('[data-inference-edit="default"]').click();
    const model = page.locator('[data-inference-editor="default"] [data-inference-field="model"]');
    await expect(model).toBeVisible();
    await expect(model).toBeEditable();
    await model.fill('fixture:reply-suggestions-v3');
    await page.locator('[data-inference-save]').click();
    await expect(page.locator('[data-inference-conflict]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-inference-revision-badge]')).not.toHaveText(revisionBefore ?? '');
    await expect(page.locator('[data-inference-profile="default"]')).toContainText('fixture:reply-suggestions-v2');
    await page.screenshot({ path: path.join(SHOT_DIR, 'inference-conflict.png'), fullPage: true });
  } finally {
    await close();
  }
});

test('Generate runs a real generation without a page reload, and a second trigger is refused', async ({ browser }) => {
  const workspace = generation.generate.workspace;
  const tasksBefore = hashTree(path.join(workspace, 'tasks'));
  const { page, close } = await openBoard(browser, generation.generate.projectId);
  try {
    const surface = page.locator('[data-testid="cockpit-task-history-report"]');
    await expect(surface).toHaveAttribute('data-report-state', 'none');
    const button = page.locator('[data-testid="task-history-generate"]');
    await expect(button).toHaveText('Generate report');
    await expect(button).toBeEnabled();

    await button.click();
    await expect(button).toHaveText('Generating…');
    await expect(button).toBeDisabled();
    await expect(surface).toHaveAttribute('data-generation-state', 'running');
    await page.screenshot({ path: path.join(SHOT_DIR, 'generation-running.png'), fullPage: true });

    // A second trigger through the same HTTP route is refused while the first job is in flight.
    const api = await request.newContext({ baseURL, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
    const refused = await api.post(`/api/quay/${encodeURIComponent(generation.generate.projectId)}/task-history-report/refresh`);
    expect(refused.status(), 'a second trigger must be refused').toBe(409);
    const refusedBody = (await refused.json()) as { ok?: boolean; reason?: string };
    expect(refusedBody.reason).toBe('generation-in-flight');
    await api.dispose();
    await page.screenshot({ path: path.join(SHOT_DIR, 'generation-refusal.png'), fullPage: true });

    // The panel polls, reloads by itself and shows the new fresh report — no page reload.
    await expect(surface).toHaveAttribute('data-report-state', 'fresh', { timeout: 30_000 });
    await expect(button).toHaveText('Regenerate');
    await expect(button).toBeEnabled();
    await expect(page.locator('[data-testid="task-history-provenance"]')).toContainText(GENERATED_MODEL);
    await expect(page.locator('[data-testid="task-history-development"]').first()).toBeVisible();
    await page.screenshot({ path: path.join(SHOT_DIR, 'generation-fresh.png'), fullPage: true });

    const dirs = runDirectories(workspace);
    expect(dirs.length, 'exactly the generated run is installed').toBe(1);
    const runDir = path.join(workspace, '.quay', 'task-history-reports', dirs[0] ?? '');
    const manifest = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8')) as {
      status?: string; provider?: { model?: string; profile?: string; protocol?: string; kind?: string };
    };
    expect(manifest.status).toBe('succeeded');
    expect(manifest.provider?.model).toBe(GENERATED_MODEL);
    expect(manifest.provider?.profile, 'the report records the resolved profile id').toBe('task-history');
    expect(manifest.provider?.protocol).toBe('openai');
    expect(manifest.provider?.kind).toBe('inference-profile');
    for (const file of ['report.json', 'judgments.json', 'run-record.json']) {
      expect(fs.existsSync(path.join(runDir, file)), `${file} is installed`).toBe(true);
    }
    expect(hashTree(path.join(workspace, 'tasks')), 'generation never writes the task store').toBe(tasksBefore);
  } finally {
    await close();
  }
});

test('a forced upstream failure and each typed refusal keep the last successful report and name an actionable reason', async ({ browser }) => {
  const workspace = generation.fail.workspace;
  const { page, close } = await openBoard(browser, generation.fail.projectId);
  try {
    const surface = page.locator('[data-testid="cockpit-task-history-report"]');
    await expect(surface).toHaveAttribute('data-report-state', 'stale');
    const button = page.locator('[data-testid="task-history-generate"]');
    await expect(button).toHaveText('Regenerate');
    await expect(page.locator('[data-testid="task-history-semantic"]')).toContainText('thsr-generate-fail interpretation');

    await button.click();
    await expect(button).toHaveText('Generating…');
    await expect(surface).toHaveAttribute('data-generation-state', 'failed', { timeout: 30_000 });

    const failure = page.locator('[data-testid="task-history-failure"]');
    await expect(failure).toBeVisible();
    await expect(failure).toContainText('upstream-http');
    await expect(failure).toContainText('The model gateway failed');
    await expect(page.locator('[data-testid="task-history-generation-failure"]')).toContainText('upstream-http');
    // The preserved successful report is still drawn beside the failure.
    await expect(page.locator('[data-testid="task-history-semantic"]')).toContainText('thsr-generate-fail interpretation');
    await expect(button).toBeEnabled();
    await expect(button).toHaveText('Regenerate');
    await page.screenshot({ path: path.join(SHOT_DIR, 'generation-failed.png'), fullPage: true });

    const manifests = runDirectories(workspace).map((name) => JSON.parse(
      fs.readFileSync(path.join(workspace, '.quay', 'task-history-reports', name, 'run.json'), 'utf8'),
    ) as { status?: string; errorCode?: string });
    const failed = manifests.find((manifest) => manifest.status === 'failed');
    expect(failed?.errorCode, 'the failed run manifest names the upstream failure').toBe('upstream-http');

    // THSR-006: each typed refusal is surfaced as an actionable reason while the last
    // successful report stays visible. All three run on the same page (one browser boot).
    const sharedSettings = path.join(DATA_DIR, '.config', 'cloudpit', 'inference.settings.json');
    const featureSettings = path.join(workspace, '.quay', 'task-history-report.settings.json');
    const writeFeature = (extra: Record<string, unknown>): void => {
      fs.writeFileSync(featureSettings, `${JSON.stringify({
        schema: 'task-history-report-settings/v2', profile: 'task-history', ...extra,
      }, null, 2)}\n`);
    };
    const generationFailure = page.locator('[data-testid="task-history-generation-failure"]');
    const guidance = page.locator('[data-testid="task-history-generation-guidance"]');
    const runOnce = async (code: string): Promise<void> => {
      await expect(button).toHaveText('Regenerate');
      await button.click();
      await expect(surface).toHaveAttribute('data-generation-state', 'failed', { timeout: 30_000 });
      await expect(generationFailure).toContainText(code);
      await expect(page.locator('[data-testid="task-history-semantic"]')).toContainText('thsr-generate-fail interpretation');
      await expect(button).toBeEnabled();
    };

    // 1. No shared document at all: a typed reason, never a settings-file path.
    fs.renameSync(sharedSettings, `${sharedSettings}.e2e-bak`);
    try {
      await runOnce('profile-unconfigured');
      await expect(guidance).toContainText('not configured');
      await expect(generationFailure).not.toContainText('.json');
    } finally {
      fs.renameSync(`${sharedSettings}.e2e-bak`, sharedSettings);
    }

    // 2. The requested output ceiling is above the profile's declared capability.
    writeFeature({ model: GENERATED_MODEL, maxOutputTokens: 999999 });
    await runOnce('capability-missing');
    await expect(guidance).toContainText('capability');

    // 3. A per-run token budget smaller than one answer.
    writeFeature({ model: GENERATED_MODEL, budget: { maxOutputTokensPerRun: 1 } });
    await runOnce('budget-exceeded');
    await expect(guidance).toContainText('budget');
    await page.screenshot({ path: path.join(SHOT_DIR, 'generation-refusals.png'), fullPage: true });
  } finally {
    await close();
  }
});

test('the UI scenario runner reads the same three boards and its checkpoints exist', async () => {
  const outDir = path.join(SHOT_DIR, 'ui-scenario');
  fs.mkdirSync(outDir, { recursive: true });
  const result = spawnSync(process.execPath, [
    RUNNER,
    scenarioFile,
    '--base-url', baseURL,
    '--auth-token', token,
    '--project', projects.fresh.projectId,
    '--out', outDir,
  ], { cwd: process.cwd(), encoding: 'utf8', timeout: 240_000, maxBuffer: 64 * 1024 * 1024 });
  const report = (() => {
    try {
      return JSON.parse(result.stdout) as {
        ok: boolean;
        failedStep: number | null;
        checkpoints: Array<{ step: number; file: string }>;
      };
    } catch {
      return null;
    }
  })();
  if (result.status !== 0) {
    console.log(`${TAG} runner stderr tail=${(result.stderr ?? '').slice(-2000)}`);
  }
  expect(report, `runner printed no JSON report; stderr=${(result.stderr ?? '').slice(-1000)}`).not.toBeNull();
  expect(report?.ok, `runner failed at step ${String(report?.failedStep)}`).toBe(true);
  expect(result.status).toBe(0);
  for (const checkpoint of report?.checkpoints ?? []) {
    expect(fs.statSync(checkpoint.file).size).toBeGreaterThan(0);
  }
  fs.writeFileSync(path.join(SHOT_DIR, 'ui-scenario-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`${TAG} runner checkpoints=${JSON.stringify(report?.checkpoints ?? [])}`);
});

test.afterAll(async () => {
  fs.writeFileSync(path.join(SHOT_DIR, 'startup-evidence.json'), `${JSON.stringify(startupEvidence, null, 2)}\n`);
  if (fakeServer !== null) await new Promise<void>((resolve) => fakeServer?.close(() => resolve()));
});
