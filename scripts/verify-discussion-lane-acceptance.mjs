#!/usr/bin/env node
/**
 * CANDIDATE PACKAGE for the discussion lane's HUMAN acceptance (AC-478).
 *
 * WHY THIS FILE EXISTS. The discussion lane landed as product code on `goal/GOAL-057`
 * (`gap-discussion-lane-app-integration`). A person still has to accept it by actually
 * using it — no automated pass, screenshot or script result may stand in for that. This
 * script only prepares the CANDIDATE: it builds the goal-rooted worktree, boots it as an
 * owned, isolated instance (reusing `scripts/acceptance-instance.mjs`), logs in with a real
 * Chromium through the standard form, opens the private fixture project/session, records the
 * candidate SHA / buildSha / URL / port / unit and real screenshots, and writes
 * `docs/evidence/discussion-lane-candidate.md` — whose first line states, in as many words,
 * that the package is WAITING FOR HUMAN ACCEPTANCE.
 *
 * WHAT IT DELIBERATELY DOES NOT DO. It never writes
 * `docs/evidence/discussion-lane-human-acceptance.json` (AC-478's record). That record is the
 * human's, written only after they have actually used the lane; an executor that pre-fills it
 * would be forging an acceptance. The probe refuses to run if that file already exists
 * (`human-record-precedes-probe`): its presence before the human has acted means someone
 * created it out of band.
 *
 * USAGE
 *   node scripts/verify-discussion-lane-acceptance.mjs --worktree <abs> --out <dir> [--json]
 *   node scripts/verify-discussion-lane-acceptance.mjs --check-record <file> [--root <abs>] [--json]
 *
 * `--check-record` re-reads the persisted record + screenshots and re-derives every reading; it
 * starts nothing, builds nothing, and calls no browser. A missing or mutated artifact fails
 * non-zero.
 *
 * TEST SEAMS. The probe's three side-effecting collaborators — the candidate resolver, the
 * instance command and the browser leg — are injected (`deps`), so
 * `scripts/verify-discussion-lane-acceptance.test.mjs` exercises the whole orchestration,
 * the record writer and the failure cleanup against fakes without ever starting a service.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  AcceptanceError,
  UNIT_PREFIX,
  atomicWriteFile,
  atomicWriteJson,
  gitInfo,
  pathInside,
  readJson,
  realpathLoose,
  resolveBinaries,
  runCommand,
  sha256File,
  sha256Text,
} from './acceptance-instance.mjs';

export const RECORD_SCHEMA_VERSION = 1;
export const RECORD_TASK = 'gap-discussion-lane-acceptance-package';
export const DEFAULT_GOAL_REF = 'goal/GOAL-057';
export const AWAITING_HUMAN_TEXT = '等待用户人工验收';
/** The candidate record (markdown, the thing the human reads) and its machine reading. */
export const CANDIDATE_RECORD_PATH = 'docs/evidence/discussion-lane-candidate.md';
export const CANDIDATE_JSON_PATH = 'docs/evidence/discussion-lane-candidate.json';
/** Screenshots live beside the record; repo-relative so they survive the worktree. */
export const ARTIFACT_DIRECTORY = 'docs/evidence/discussion-lane-candidate';
/** AC-478's record — written by the human only. The probe must never create it. */
export const HUMAN_ACCEPTANCE_PATH = 'docs/evidence/discussion-lane-human-acceptance.json';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Credential-shaped patterns the record may never carry. Kept identical in shape to the
 * acceptance-environment checker so a leak is caught by the same rule in both places.
 */
export const SECRET_PATTERN = /(?:authorization\s*:\s*bearer\s+[A-Za-z0-9._-]{12,})|(?:password"\s*:\s*"[^"]{4,})|(?:"(?:token|accessToken|refreshToken|jwtSecret|cookie)"\s*:\s*"[^"]{8,})/i;

/** @param {string} code @param {string} message @param {any} [details] @returns {never} */
function fail(code, message, details) {
  throw new AcceptanceError(code, message, details);
}

// ---------------------------- SMALL UTILITIES ----------------------------

/** @param {any} evidence @returns {string} */
export function computeContentSha(evidence) {
  const copy = { ...evidence };
  delete copy.contentSha256;
  return sha256Text(JSON.stringify(copy));
}

/** @param {any} evidence @returns {any} */
export function withContentSha(evidence) {
  const copy = { ...evidence };
  delete copy.contentSha256;
  return { ...copy, contentSha256: sha256Text(JSON.stringify(copy)) };
}

/** @param {any} left @param {any} right @returns {boolean} */
export function jsonEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Resolves a repo-relative artifact path against `root`; absolute paths are refused. */
/** @param {string} root @param {any} relativePath @returns {string|null} */
export function resolveArtifact(root, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.trim() === '') return null;
  if (path.isAbsolute(relativePath)) return null;
  const resolved = path.resolve(root, relativePath);
  return pathInside(resolved, root) ? resolved : null;
}

/** sha + size of one artifact, refusing a missing file by name. */
/** @param {string} root @param {string} relativePath @param {string} label @returns {any} */
export function artifactRecord(root, relativePath, label) {
  const resolved = resolveArtifact(root, relativePath);
  if (!resolved || !fs.existsSync(resolved)) {
    fail('artifact-missing', `required artifact ${relativePath} (${label}) does not exist under ${root}`);
  }
  const stats = fs.statSync(resolved);
  return {
    label,
    path: relativePath,
    sha256: sha256File(resolved),
    bytes: stats.size,
  };
}

/** Async child process: the probe must keep its event loop free while a unit boots. */
/** @param {string} bin @param {string[]} args @param {any} [options] @returns {Promise<any>} */
export function spawnCommand(bin, args, options = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs ?? 45 * 60_000);
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr: `${stderr}${error.message}`, timedOut, durationMs: Date.now() - startedAt });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut, durationMs: Date.now() - startedAt });
    });
  });
}

/** The last JSON object printed on stdout (acceptance-instance prints exactly one). */
/** @param {any} stdout @returns {any} */
export function parseSummary(stdout) {
  const lines = String(stdout ?? '').trim().split('\n').filter((line) => line.trim().startsWith('{'));
  if (lines.length === 0) return null;
  try {
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
}

// ---------------------------- GOAL-ROOT VALIDATION ----------------------------

/** Local `goal/*` refs (short names) that the worktree can resolve. */
/** @param {any} binaries @param {string} worktree @returns {string[]} */
export function listGoalRefs(binaries, worktree) {
  const result = runCommand(binaries.git, ['-C', worktree, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/goal/'], {
    timeoutMs: 20_000,
  });
  if (result.status !== 0) return [];
  return result.stdout.split('\n').map(/** @param {string} line */ (line) => line.trim()).filter(Boolean);
}

/**
 * Requires that the worktree HEAD descends from a goal branch — the candidate must be built
 * from the branch human acceptance is about, not an arbitrary feature branch. Returns the
 * goal ref and its commit so the record names exactly what it was built from.
 */
/** @param {{binaries:any, worktree:string, goalRef?:string|null}} args @returns {{goalRef:string, goalSha:string}} */
export function assertGoalRooted({ binaries, worktree, goalRef = DEFAULT_GOAL_REF }) {
  const candidates = [goalRef ?? DEFAULT_GOAL_REF, ...listGoalRefs(binaries, worktree)];
  const tried = [];
  for (const ref of Array.from(new Set(candidates))) {
    if (!ref) continue;
    const ancestor = runCommand(binaries.git, ['-C', worktree, 'merge-base', '--is-ancestor', ref, 'HEAD'], {
      timeoutMs: 20_000,
    });
    if (ancestor.status !== 0) {
      tried.push(`${ref}:exit${ancestor.status}`);
      continue;
    }
    const sha = runCommand(binaries.git, ['-C', worktree, 'rev-parse', `${ref}^{commit}`], { timeoutMs: 20_000 });
    if (sha.status !== 0 || !/^[0-9a-f]{40}$/.test(sha.stdout.trim())) {
      fail('goal-sha-unreadable', `could not read the commit of ${ref}`);
    }
    return { goalRef: ref, goalSha: sha.stdout.trim() };
  }
  fail(
    'worktree-not-goal-rooted',
    `--worktree ${worktree} is not rooted at a goal branch (expected ${DEFAULT_GOAL_REF} to be an ancestor; tried ${tried.join(', ') || 'none'})`,
  );
}

/** Resolves and validates the candidate: goal-rooted, clean, with a readable HEAD/tree. */
/** @param {{binaries:any, worktree:string, goalRef?:string|null}} args @returns {any} */
export function resolveCandidate({ binaries, worktree, goalRef = DEFAULT_GOAL_REF }) {
  const goal = assertGoalRooted({ binaries, worktree, goalRef });
  const git = gitInfo(binaries, worktree);
  if (!/^[0-9a-f]{40}$/.test(git.head)) fail('candidate-unreadable', 'could not read the worktree HEAD');
  if (git.trackedDirty) {
    fail('worktree-dirty', `the candidate worktree has tracked modifications: ${git.trackedChanges.join(', ')}`);
  }
  return { sha: git.head, tree: git.tree, clean: true, goalRef: goal.goalRef, goalSha: goal.goalSha };
}

// ---------------------------- HUMAN-RECORD GUARD ----------------------------

/**
 * AC-478's record is the human's. Refuse to proceed while it already exists: its presence
 * before the human has acted means an executor pre-filled an acceptance.
 */
/** @param {string} worktree @returns {void} */
export function assertHumanRecordAbsent(worktree) {
  const resolved = path.join(worktree, HUMAN_ACCEPTANCE_PATH);
  if (fs.existsSync(resolved)) {
    fail(
      'human-record-precedes-probe',
      `${HUMAN_ACCEPTANCE_PATH} already exists; that record is written by the human only after actually using the lane — an executor must not create it`,
    );
  }
}

// ---------------------------- INSTANCE READING ----------------------------

/** Projects one `acceptance-instance.mjs start/status` summary onto the record's instance block. */
/** @param {any} summary @returns {any} */
export function collectInstanceReading(summary) {
  const resources = summary.resources ?? {};
  return {
    unit: summary.unit,
    url: summary.url,
    port: summary.port,
    buildSha: summary.buildSha,
    candidateSha: summary.candidateSha,
    treeSha: summary.treeSha,
    mainPid: summary.mainPid,
    invocationId: summary.invocationId,
    controlGroup: summary.controlGroup,
    resources: {
      memoryMaxBytes: resources.memoryMaxBytes ?? null,
      memorySwapMaxBytes: resources.memorySwapMaxBytes ?? null,
      cpuQuotaPerSecUSec: resources.cpuQuotaPerSecUSec ?? null,
      tasksMax: resources.tasksMax ?? null,
    },
    health: {
      status: summary.health?.status ?? 'ok',
      buildSha: summary.health?.buildSha ?? summary.buildSha,
      checkedAt: new Date().toISOString(),
    },
    fixture: {
      username: summary.fixture?.username ?? null,
      projectId: summary.fixture?.projectId ?? null,
      projectDir: summary.fixture?.projectDir ?? null,
      sessionId: summary.fixture?.sessionId ?? null,
    },
  };
}

// ---------------------------- BROWSER LEG ----------------------------

/**
 * The click target for a piece of sidebar text (same preference order as the acceptance
 * environment probe): nearest visible button/anchor/[role=button] row, then the first visible
 * exact match, then its nearest visible ancestor.
 */
/** @param {any} page @param {string} text @returns {Promise<any>} */
async function clickTargetForText(page, text) {
  let matches = page.getByText(text, { exact: true });
  let count = await matches.count();
  if (count === 0) {
    matches = page.getByText(text, { exact: false });
    count = await matches.count();
  }
  if (count === 0) return null;
  for (let index = 0; index < count; index += 1) {
    const row = matches
      .nth(index)
      .locator('xpath=ancestor-or-self::*[self::button or self::a or @role="button"][1]')
      .filter({ visible: true })
      .first();
    if ((await row.count()) > 0) return row;
  }
  const visibleMatch = matches.filter({ visible: true }).first();
  if ((await visibleMatch.count()) > 0) return visibleMatch;
  const ancestor = matches.first().locator('xpath=ancestor::*').filter({ visible: true }).first();
  return (await ancestor.count()) > 0 ? ancestor : null;
}

/** @param {any} page @param {string} text @param {number} timeoutMs @returns {Promise<any>} */
async function waitForTextTarget(page, text, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let target = null;
    try {
      target = await clickTargetForText(page, text);
    } catch {
      target = null;
    }
    if (target) return target;
    if (Date.now() >= deadline) return null;
    await page.waitForTimeout(250);
  }
}

/**
 * The first URL the page moved to after `previousUrl`, or null if it never did.
 *
 * Deliberately a poll over `page.url()` rather than `page.waitForFunction` with
 * a string: the string form is evaluated as an EXPRESSION, so its argument is
 * not bound and `(previous) => window.location.href !== previous` reads
 * `!== undefined` — true on the first poll, before the navigation it exists to
 * observe. That made the probe record `discussionCreated: false` on a run whose
 * click had in fact forked and navigated.
 */
/** @param {any} page @param {string} previousUrl @param {number} timeoutMs @returns {Promise<string|null>} */
async function waitForUrlChange(page, previousUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const current = page.url();
    if (current !== previousUrl) return current;
    if (Date.now() >= deadline) return null;
    await page.waitForTimeout(100);
  }
}

/**
 * A REAL browser leg: standard login form, private fixture project, fixture session, the
 * assistant answer on screen. The discussion entry is recorded as a reading — it is a real
 * rendering of the goal branch, not something this probe can assume — and when it is visible
 * the probe also clicks it and screenshots the discussion that was forked.
 */
/** @param {any} options @returns {Promise<any>} */
export async function runBrowserLeg(options) {
  const { url, username, password, projectName, prompt, reply, root } = options;
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const origins = new Set();
    page.on('request', (request) => {
      try {
        const origin = new URL(request.url()).origin;
        if (origin.startsWith('http')) origins.add(origin);
      } catch {
        // A data:/blob: request has no meaningful origin.
      }
    });

    await page.goto(`${url}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForSelector('#username', { state: 'visible', timeout: 60_000 });
    await page.fill('#username', username);
    await page.fill('#password', password);
    await page.click('button[type="submit"]');

    const projectTarget = await waitForTextTarget(page, projectName, 90_000);
    if (!projectTarget) fail('browser-project-missing', `the fixture project "${projectName}" never appeared after login`);
    const loginShot = `${ARTIFACT_DIRECTORY}/login.png`;
    await page.screenshot({ path: path.join(root, loginShot), fullPage: true });

    let sessionTarget = await waitForTextTarget(page, prompt, 15_000);
    if (!sessionTarget) {
      await projectTarget.click();
      sessionTarget = await waitForTextTarget(page, prompt, 30_000);
    }
    if (!sessionTarget) {
      const projectAgain = await waitForTextTarget(page, projectName, 10_000);
      if (projectAgain) {
        await projectAgain.click();
        sessionTarget = await waitForTextTarget(page, prompt, 30_000);
      }
    }
    if (!sessionTarget) fail('browser-session-missing', `the fixture session "${prompt}" never appeared under the project`);
    await sessionTarget.click();
    const sessionOpened = await page
      .waitForURL(/\/session\//, { timeout: 30_000 })
      .then(() => true)
      .catch(() => false);
    const conversationVisible = await waitForTextTarget(page, reply, 30_000).then((target) => Boolean(target));

    const laneEntry = page.locator('[data-action="start-discussion"]').first();
    const laneEntryVisible = await laneEntry
      .waitFor({ state: 'visible', timeout: 8_000 })
      .then(() => true)
      .catch(() => false);

    const screenshots = [loginShot];
    const sessionShot = `${ARTIFACT_DIRECTORY}/session.png`;
    await page.screenshot({ path: path.join(root, sessionShot), fullPage: true });
    screenshots.push(sessionShot);

    let discussionCreated = false;
    let discussionUrl = null;
    let collectionVisible = false;
    if (laneEntryVisible) {
      const beforeUrl = page.url();
      try {
        await laneEntry.click();
        // Starting a discussion forks a read-only session and lands the reader in it.
        discussionUrl = await waitForUrlChange(page, beforeUrl, 30_000);
        discussionCreated = discussionUrl !== null;
        const createdShot = `${ARTIFACT_DIRECTORY}/discussion-created.png`;
        await page.screenshot({ path: path.join(root, createdShot), fullPage: true });
        screenshots.push(createdShot);
      } catch {
        // A refused click is a recorded reading, not a probe failure: the mandatory legs
        // (login → project → session → answer) already succeeded above.
      }
    }

    const productionOrigin = process.env.ACCEPTANCE_PRODUCTION_URL
      ? new URL(process.env.ACCEPTANCE_PRODUCTION_URL).origin
      : null;
    const networkOrigins = [...origins];
    return {
      real: true,
      loginPassed: true,
      projectOpened: true,
      sessionOpened,
      conversationVisible,
      laneEntryVisible,
      discussionCreated,
      discussionUrl,
      collectionVisible,
      origin: url,
      finalUrl: page.url(),
      routeMocksUsed: false,
      injectedToken: false,
      networkOrigins,
      productionOriginRequests: productionOrigin ? networkOrigins.filter((origin) => origin === productionOrigin).length : 0,
      screenshots: screenshots.map((relative) => artifactRecord(root, relative, path.basename(relative))),
    };
  } finally {
    await browser.close();
  }
}

// ---------------------------- RECORD RENDERING ----------------------------

/** @param {any} record @returns {string} */
export function renderCandidateMarkdown(record) {
  const instance = record.instance ?? {};
  const browser = record.browser ?? {};
  const screenshots = Array.isArray(browser.screenshots) ? browser.screenshots : [];
  const lane = browser.laneEntryVisible === true
    ? '讨论入口（assistant 尾部「开始讨论」按钮）在真实浏览器中可见'
    : '讨论入口（assistant 尾部「开始讨论」按钮）在真实浏览器中**未出现** — 这是候选的真实读数，供人工核验';
  const discussion = browser.discussionCreated === true
    ? `点击入口后成功创建讨论并跳转到只读讨论会话${typeof browser.discussionUrl === 'string' ? `（\`${browser.discussionUrl}\`）` : ''}`
    : '未（或无法）从入口创建讨论';
  const lines = [
    '# 讨论 lane 人工验收候选包',
    '',
    `> **状态：${AWAITING_HUMAN_TEXT}。** 本记录只证明候选可构建、可启动、可用真实浏览器登录并打开会话；`,
    '> 它 **不构成人工通过**。AC-478 的人工通过记录由用户在实际使用后亲自写入',
    `> \`${HUMAN_ACCEPTANCE_PATH}\`，执行者不得预填或代写。`,
    '',
    `- 任务: \`${record.task}\``,
    `- 生成时间: ${record.generatedAt}`,
    '',
    '## 候选身份',
    '',
    `- candidate SHA: \`${record.candidate?.sha}\``,
    `- tree SHA: \`${record.candidate?.tree}\``,
    `- goal 分支: \`${record.candidate?.goalRef}\` @ \`${record.candidate?.goalSha}\``,
    `- /health buildSha: \`${instance.buildSha}\`（与 candidate 一致: ${instance.buildSha === record.candidate?.sha}）`,
    '',
    '## 隔离实例（已启动后停止，可重跑）',
    '',
    `- unit: \`${instance.unit}.service\``,
    `- URL: ${instance.url}（port ${instance.port}）`,
    `- pid: ${instance.mainPid} / InvocationID: \`${instance.invocationId}\``,
    `- cgroup: \`${instance.controlGroup}\``,
    `- resources: MemoryMax=${instance.resources?.memoryMaxBytes}, CPUQuotaPerSecUSec=${instance.resources?.cpuQuotaPerSecUSec}, TasksMax=${instance.resources?.tasksMax}`,
    `- 测试账号: \`${instance.fixture?.username}\`（密码在实例状态目录的 \`credentials.json\`，不写入本记录）`,
    '',
    '## 浏览器证据',
    '',
    `- 真实 Chromium 登录（标准表单）: ${browser.loginPassed === true}`,
    `- 打开 fixture 项目: ${browser.projectOpened === true}；打开 fixture 会话: ${browser.sessionOpened === true}；对话可见: ${browser.conversationVisible === true}`,
    `- ${lane}`,
    `- ${discussion}`,
    `- 截图: ${screenshots.map(/** @param {any} entry */ (entry) => `\`${entry.path}\``).join(', ') || '（无）'}`,
    '',
    '## 人工验收步骤',
    '',
    '1. 用下面的命令重新启动一个隔离实例（保留运行，供实际使用）：',
    '',
    '   ```bash',
    '   node scripts/verify-discussion-lane-acceptance.mjs \\',
    `     --worktree ${record.candidate?.worktree} --out tmp/discussion-acceptance --keep-running`,
    '   ```',
    '',
    '2. 打开命令输出的 URL，用 `credentials.json` 里的账号登录。',
    '3. 打开 fixture 项目 → `Acceptance fixture conversation` 会话，在 assistant 回答尾部使用「开始讨论」入口，',
    '   并在侧栏「Discussions」集合里打开/收回讨论，确认只读标记与可逆性。',
    '4. 实际确认无误后，由用户本人写入 `' + HUMAN_ACCEPTANCE_PATH + '`。',
    '',
    '## 重跑（采集证据，不保留运行）',
    '',
    '```bash',
    `node scripts/verify-discussion-lane-acceptance.mjs --worktree . --out tmp/discussion-acceptance --json`,
    '```',
    '',
    '再次核对记录与截图（不启动任何服务）：',
    '',
    '```bash',
    `node scripts/verify-discussion-lane-acceptance.mjs --check-record ${CANDIDATE_JSON_PATH} --json`,
    '```',
    '',
    `Content digest: \`${record.contentSha256}\``,
    '',
  ];
  return `${lines.join('\n')}\n`;
}

// ---------------------------- RECORD CHECKER ----------------------------

/** @param {string[]} errors @param {any} condition @param {string} message */
function requireValue(errors, condition, message) {
  if (!condition) errors.push(message);
}

/** @param {string[]} errors @param {any} value @param {string} message @param {number} [length] */
function requireHex(errors, value, message, length = 40) {
  requireValue(errors, typeof value === 'string' && new RegExp(`^[0-9a-f]{${length}}$`).test(value), `${message} must be a ${length}-character lowercase hex string`);
}

/** @param {string[]} errors @param {any} value @param {string} message */
function requirePositiveNumber(errors, value, message) {
  requireValue(errors, typeof value === 'number' && Number.isFinite(value) && value > 0, `${message} must be a positive finite number (got ${JSON.stringify(value)})`);
}

/** Finds any negative numeric value in a reading tree (counts may never go below zero). */
/** @param {any} value @param {string[]} trail @returns {string[]} */
export function findNegativeCounts(value, trail) {
  /** @type {string[]} */
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      if (typeof entry === 'number' && entry < 0) found.push(`${trail.join('.')}[${index}]`);
      else if (entry && typeof entry === 'object') found.push(...findNegativeCounts(entry, [...trail, `[${index}]`]));
    });
    return found;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === 'number' && entry < 0) found.push([...trail, key].join('.'));
      else if (entry && typeof entry === 'object') found.push(...findNegativeCounts(entry, [...trail, key]));
    }
  }
  return found;
}

/**
 * Re-derives every reading from the persisted record + screenshots. Never throws on bad input
 * (the CLI turns `ok:false` into exit 1).
 */
/** @param {string} recordPath @param {{root?: string}} [options] @returns {any} */
export function checkCandidateRecord(recordPath, options = {}) {
  /** @type {string[]} */
  const errors = [];
  const root = options.root ? path.resolve(options.root) : process.cwd();
  let record;
  try {
    record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  } catch (error) {
    return { ok: false, errors: [`the candidate record ${recordPath} is unreadable: ${error instanceof Error ? error.message : String(error)}`] };
  }
  if (!record || typeof record !== 'object') return { ok: false, errors: ['the candidate record is not a JSON object'] };

  // 1. Shape and self-digest.
  requireValue(errors, record.schemaVersion === RECORD_SCHEMA_VERSION, 'schemaVersion must be the current record schema');
  requireValue(errors, record.task === RECORD_TASK, 'task must be the acceptance-package task');
  requireValue(errors, record.ok === true, 'ok must be true');
  requireValue(errors, record.real === true, 'real must be true');
  requireValue(errors, typeof record.contentSha256 === 'string' && record.contentSha256 === computeContentSha(record), 'contentSha256 must match the record body');

  // 2. Candidate identity, bound to a goal branch.
  const candidate = record.candidate ?? {};
  requireHex(errors, candidate.sha, 'candidate.sha');
  requireHex(errors, candidate.tree, 'candidate.tree');
  requireHex(errors, candidate.goalSha, 'candidate.goalSha');
  requireValue(errors, typeof candidate.goalRef === 'string' && candidate.goalRef.startsWith('goal/'), 'candidate.goalRef must name a goal branch');
  requireValue(errors, candidate.clean === true, 'candidate.clean');
  requireValue(errors, path.isAbsolute(String(candidate.worktree ?? '')), 'candidate.worktree must be an absolute path');

  // 3. Instance identity and health bind the candidate.
  const instance = record.instance ?? {};
  requireValue(errors, instance.buildSha === candidate.sha, 'instance.buildSha must equal the candidate');
  requireValue(errors, instance.health?.status === 'ok', 'instance.health.status must be ok');
  requireValue(errors, instance.health?.buildSha === candidate.sha, 'instance.health.buildSha must equal the candidate');
  requireValue(errors, typeof instance.unit === 'string' && instance.unit.startsWith(UNIT_PREFIX), 'instance.unit must be an owned acceptance unit');
  requireValue(errors, typeof instance.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(instance.url), 'instance.url must be a loopback URL');
  requirePositiveNumber(errors, instance.port, 'instance.port');
  requirePositiveNumber(errors, instance.mainPid, 'instance.mainPid');
  requireValue(errors, typeof instance.invocationId === 'string' && instance.invocationId !== '', 'instance.invocationId must be non-empty');
  requireValue(errors, typeof instance.controlGroup === 'string' && instance.controlGroup !== '', 'instance.controlGroup must be non-empty');
  requirePositiveNumber(errors, instance.resources?.memoryMaxBytes, 'instance.resources.memoryMaxBytes');
  requirePositiveNumber(errors, instance.resources?.cpuQuotaPerSecUSec, 'instance.resources.cpuQuotaPerSecUSec');

  // 4. Browser leg: real, logged in, on the instance origin, with real screenshots.
  const browser = record.browser ?? {};
  for (const key of ['real', 'loginPassed', 'projectOpened', 'sessionOpened', 'conversationVisible']) {
    requireValue(errors, browser[key] === true, `browser.${key} must be true`);
  }
  requireValue(errors, browser.routeMocksUsed === false, 'browser.routeMocksUsed must be false');
  requireValue(errors, browser.injectedToken === false, 'browser.injectedToken must be false');
  requireValue(errors, browser.origin === instance.url, 'browser.origin must equal the instance URL');
  requireValue(errors, browser.productionOriginRequests === 0, 'browser.productionOriginRequests must be 0');
  requireValue(errors, Array.isArray(browser.screenshots) && browser.screenshots.length >= 2, 'browser.screenshots must carry at least the login and session readings');
  for (const screenshot of Array.isArray(browser.screenshots) ? browser.screenshots : []) {
    requireValue(errors, typeof screenshot.sha256 === 'string' && screenshot.sha256.length === 64, `browser screenshot ${String(screenshot.label)} sha256`);
    const resolved = resolveArtifact(root, screenshot.path);
    if (!resolved || !fs.existsSync(resolved)) {
      errors.push(`required artifact ${String(screenshot.path)} (screenshot ${String(screenshot.label)}) is missing`);
      continue;
    }
    requireValue(errors, sha256File(resolved) === screenshot.sha256, `browser screenshot ${String(screenshot.label)} sha256`);
    requireValue(errors, fs.statSync(resolved).size > 8, `browser screenshot ${String(screenshot.label)} must not be empty`);
  }

  // 5. Human acceptance is explicitly NOT claimed, and the human's record is still absent.
  requireValue(errors, record.humanAcceptance?.written === false, 'humanAcceptance.written must be false — the executor does not write AC-478');
  requireValue(errors, record.humanAcceptance?.awaitingHumanAcceptance === true, 'humanAcceptance.awaitingHumanAcceptance must be true');
  if (fs.existsSync(path.join(root, HUMAN_ACCEPTANCE_PATH))) {
    errors.push(`${HUMAN_ACCEPTANCE_PATH} exists; the executor must not create the human acceptance record`);
  }

  // 6. No secrets and no negative counts.
  const text = JSON.stringify(record);
  if (SECRET_PATTERN.test(text)) errors.push('the record body matches a credential-shaped pattern');
  for (const banned of ['authorization:', 'bearer ', 'set-cookie']) {
    if (text.toLowerCase().includes(banned)) errors.push(`the record body contains a forbidden credential marker: ${banned}`);
  }
  const negative = findNegativeCounts(record, []);
  if (negative.length > 0) errors.push(`negative count(s) present at: ${negative.join(', ')}`);

  // 7. The markdown record must exist and state the awaiting-human status.
  const markdownResolved = resolveArtifact(root, CANDIDATE_RECORD_PATH);
  if (!markdownResolved || !fs.existsSync(markdownResolved)) {
    errors.push(`required artifact ${CANDIDATE_RECORD_PATH} is missing under ${root}`);
  } else if (!fs.readFileSync(markdownResolved, 'utf8').includes(AWAITING_HUMAN_TEXT)) {
    errors.push(`${CANDIDATE_RECORD_PATH} must state "${AWAITING_HUMAN_TEXT}"`);
  }

  return { ok: errors.length === 0, errors, record };
}

// ---------------------------- PROBE ORCHESTRATION ----------------------------

/** @param {string} stateDir @returns {string} */
function manifestPathFor(stateDir) {
  return path.join(stateDir, 'instance.json');
}

/** @param {any} [options] @param {any} [deps] @returns {Promise<any>} */
export async function runProbe(options = {}, deps = {}) {
  const binaries = deps.binaries ?? resolveBinaries();
  const log = deps.log ?? ((/** @type {string} */ message) => process.stderr.write(`[verify-discussion-lane] ${message}\n`));
  const worktree = realpathLoose(path.resolve(options.worktree ?? '.'));
  const outDir = path.resolve(worktree, options.out ?? 'tmp/discussion-acceptance');
  if (!pathInside(outDir, worktree)) fail('out-outside-worktree', `--out must stay inside the candidate worktree: ${outDir}`);
  const stateDir = path.resolve(options.stateDir ?? path.join(outDir, 'state'));
  if (!pathInside(stateDir, worktree)) fail('state-outside-worktree', `--state-dir must stay inside the candidate worktree: ${stateDir}`);

  // The human's record must not exist before the human has acted.
  assertHumanRecordAbsent(worktree);

  const resolveFn = deps.resolveCandidate ?? ((/** @type {string} */ wt) => resolveCandidate({ binaries, worktree: wt, goalRef: options.goalRef ?? DEFAULT_GOAL_REF }));
  const candidate = resolveFn(worktree);
  log(`candidate ${candidate.sha} (tree ${candidate.tree}) rooted at ${candidate.goalRef}@${candidate.goalSha}`);

  // Start from fresh, disposable state.
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const scriptPath = path.join(SCRIPT_DIR, 'acceptance-instance.mjs');
  const instanceCommand = deps.instanceCommand ?? (async (/** @type {string[]} */ args, /** @type {any} */ extraEnv = {}, /** @type {number} */ timeoutMs = 45 * 60_000) => {
    const result = await spawnCommand(binaries.node ?? process.execPath, [scriptPath, ...args, '--json'], {
      cwd: worktree,
      env: { ...process.env, ...extraEnv },
      timeoutMs,
    });
    return { ...result, summary: parseSummary(result.stdout) };
  });
  const browserLeg = deps.runBrowserLeg ?? runBrowserLeg;

  /** @param {any} result @param {string} label @returns {any} */
  const requireStart = (result, label) => {
    if (result.status !== 0 || !result.summary?.ok) {
      fail(
        'instance-start-failed',
        `${label} exited ${result.status}: ${String(result.summary?.error ?? 'no JSON summary')} ${String(result.summary?.message ?? result.stderr).slice(-1500)}`,
        { stdout: String(result.stdout).slice(-4000), stderr: String(result.stderr).slice(-4000) },
      );
    }
    return result.summary;
  };

  const startArgs = ['start', '--worktree', worktree, '--state-dir', stateDir, '--candidate', candidate.sha];
  const statusArgs = ['status', '--state-dir', stateDir];
  const stopArgs = ['stop', '--state-dir', stateDir];

  /** @type {any} */
  let summary = null;
  let stopped = false;
  try {
    summary = requireStart(await instanceCommand(startArgs), 'start');
    if (summary.buildSha !== candidate.sha) {
      fail('build-sha-mismatch', `the instance reports ${String(summary.buildSha)}, not ${candidate.sha}`);
    }

    const status = await instanceCommand(statusArgs);
    if (status.status !== 0 || !status.summary?.running || !status.summary?.healthy) {
      fail('instance-unhealthy', `status was running=${status.summary?.running} healthy=${status.summary?.healthy}`);
    }

    const credentials = JSON.parse(fs.readFileSync(summary.credentialsPath, 'utf8'));
    const instance = collectInstanceReading(summary);
    const browser = await browserLeg({
      url: summary.url,
      username: credentials.username,
      password: credentials.password,
      projectName: path.basename(summary.fixture.projectDir),
      prompt: summary.fixture.prompt,
      reply: summary.fixture.reply,
      root: worktree,
    });
    if (!browser.sessionOpened || !browser.conversationVisible) {
      fail('browser-leg-incomplete', 'the browser never opened the fixture session with its conversation');
    }

    /** @type {any} */
    let residuals = { ownedResidualProcesses: 0, ownedResidualScopes: 0, ownedResidualListeners: 0, stopped: false };
    if (options.keepRunning) {
      residuals = { ...residuals, stopped: false, keptRunning: true };
    } else {
      const stop = await instanceCommand(stopArgs);
      if (stop.status !== 0 || !stop.summary?.ok) {
        fail('instance-stop-failed', `stop exited ${stop.status}: ${String(stop.summary?.message ?? stop.stderr).slice(-1500)}`);
      }
      stopped = true;
      const stopResiduals = stop.summary.residuals ?? {};
      residuals = {
        ownedResidualProcesses: stopResiduals.ownedResidualProcesses ?? 0,
        ownedResidualScopes: stopResiduals.ownedResidualScopes ?? 0,
        ownedResidualListeners: stopResiduals.ownedResidualListeners ?? 0,
        stopped: true,
      };
      if (residuals.ownedResidualProcesses !== 0 || residuals.ownedResidualScopes !== 0 || residuals.ownedResidualListeners !== 0) {
        fail('stop-residuals', `stop left owned resources: ${JSON.stringify(residuals)}`, residuals);
      }
    }

    const record = withContentSha({
      schemaVersion: RECORD_SCHEMA_VERSION,
      task: RECORD_TASK,
      generatedAt: new Date().toISOString(),
      ok: true,
      real: true,
      candidate: { sha: candidate.sha, tree: candidate.tree, worktree, clean: true, goalRef: candidate.goalRef, goalSha: candidate.goalSha },
      instance,
      browser,
      humanAcceptance: {
        recordPath: HUMAN_ACCEPTANCE_PATH,
        written: false,
        awaitingHumanAcceptance: true,
        note: 'AC-478 的人工通过记录由用户在实际使用后写入；执行者不得代写',
      },
      residuals,
    });

    // No secret may reach the record, the raw reading or the markdown.
    if (typeof credentials.password === 'string' && credentials.password !== '' && JSON.stringify(record).includes(credentials.password)) {
      fail('record-secret-leak', 'the fixture password appears in the candidate record');
    }
    if (SECRET_PATTERN.test(JSON.stringify(record))) {
      fail('record-secret-pattern', 'the candidate record matches a credential-shaped pattern');
    }

    fs.mkdirSync(path.join(worktree, ARTIFACT_DIRECTORY), { recursive: true });
    atomicWriteJson(path.join(worktree, CANDIDATE_JSON_PATH), record);
    atomicWriteFile(path.join(worktree, CANDIDATE_RECORD_PATH), renderCandidateMarkdown(record));

    const check = checkCandidateRecord(path.join(worktree, CANDIDATE_JSON_PATH), { root: worktree });
    if (!check.ok) fail('record-self-check-failed', `the written candidate record did not re-derive: ${check.errors.join('; ')}`);

    return {
      ok: true,
      real: true,
      recordPath: CANDIDATE_RECORD_PATH,
      recordAbsolutePath: path.join(worktree, CANDIDATE_JSON_PATH),
      candidateSha: candidate.sha,
      goalRef: candidate.goalRef,
      unit: instance.unit,
      url: instance.url,
      port: instance.port,
      buildSha: instance.buildSha,
      laneEntryVisible: browser.laneEntryVisible === true,
      discussionCreated: browser.discussionCreated === true,
      discussionUrl: typeof browser.discussionUrl === 'string' ? browser.discussionUrl : null,
      screenshots: browser.screenshots.map(/** @param {any} entry */ (entry) => entry.path),
      contentSha256: record.contentSha256,
      stopped,
    };
  } finally {
    // A failed probe must not leave its owned instance running.
    if (!stopped && !options.keepRunning) {
      try {
        const manifest = readJson(manifestPathFor(stateDir));
        if (manifest && manifest.phase !== 'stopped') {
          await instanceCommand(stopArgs, {}, 120_000);
        }
      } catch {
        // Best-effort teardown; the original failure is the one worth reporting.
      }
    }
  }
}

// ---------------------------- CLI ----------------------------

export const USAGE = `usage:
  node scripts/verify-discussion-lane-acceptance.mjs --worktree <abs> --out <dir> [--json]
  node scripts/verify-discussion-lane-acceptance.mjs --check-record <file> [--root <abs>] [--json]

Builds the goal-rooted candidate worktree, boots it as an owned isolated instance, logs in with a
real browser through the standard form, opens the private fixture project/session, records the
candidate SHA / buildSha / URL / port / unit and real screenshots, and writes
${CANDIDATE_RECORD_PATH} — which states it is ${AWAITING_HUMAN_TEXT}.

--keep-running   leave the isolated instance running for the human to use (default: stop it)
--goal <ref>     the goal branch the worktree must descend from (default ${DEFAULT_GOAL_REF})

--check-record re-reads the persisted record and screenshots and re-derives every value. It starts
no service, builds nothing and opens no browser. Missing or mutated artifacts fail non-zero.`;

/** @param {string[]} argv @returns {Record<string, any>} */
export function parseArgv(argv) {
  /** @type {Record<string, any>} */
  const options = {};
  const takesValue = new Set(['worktree', 'out', 'state-dir', 'goal', 'check-record', 'root']);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) fail('usage', `unexpected argument: ${token}`);
    const [rawName, inlineValue] = token.slice(2).split('=', 2);
    if (rawName === 'json') {
      options.json = true;
      continue;
    }
    if (rawName === 'help') {
      options.help = true;
      continue;
    }
    if (rawName === 'keep-running') {
      options.keepRunning = true;
      continue;
    }
    if (!takesValue.has(rawName)) fail('usage', `unknown option --${rawName}`);
    const value = inlineValue === undefined ? argv[++index] : inlineValue;
    if (value === undefined) fail('usage', `--${rawName} requires a value`);
    const name = rawName.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    options[name] = value;
  }
  return options;
}

/** @param {any} value */
export function printJson(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/** @param {string[]} [argv] @returns {Promise<number>} */
export async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgv(argv);
  } catch (error) {
    if (error instanceof AcceptanceError) {
      printJson({ ok: false, error: error.code, message: error.message });
      return 2;
    }
    throw error;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  try {
    if (options.checkRecord) {
      const result = checkCandidateRecord(path.resolve(options.checkRecord), { root: options.root });
      printJson({ ok: result.ok, recordPath: options.checkRecord, errors: result.errors });
      return result.ok ? 0 : 1;
    }
    if (typeof options.worktree !== 'string' || options.worktree.trim() === '') {
      fail('worktree-required', '--worktree is required (run it from the candidate worktree)');
    }
    const summary = await runProbe(options);
    printJson(summary);
    return summary.ok ? 0 : 1;
  } catch (error) {
    const named = error instanceof AcceptanceError;
    printJson({
      ok: false,
      error: named ? error.code : 'internal',
      message: error instanceof Error ? error.message : String(error),
      ...(named && error.details ? { details: error.details } : {}),
    });
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => {
    process.exitCode = code;
  });
}
