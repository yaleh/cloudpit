#!/usr/bin/env node
/**
 * Turns the seeded demo state into the state the documentation screenshots are captured from.
 *
 * WHY THIS EXISTS. `scripts/docs-demo-seed.mjs` deliberately reuses the acceptance instance's own
 * project directory (`acceptance-fixture-project`) so the seeded frontend is not a fourth project
 * beside the three demo ones. That directory name is what the app would paint as the project's
 * title, and a renamed project makes the sidebar print the full host path beside it — neither
 * belongs in a published screenshot. This script therefore, before the instance boots:
 *
 *   1. renames the demo frontend directory to `northwind-console` and moves its transcripts'
 *      project directory with it;
 *   2. rewrites the host path the transcripts display inside their tool rows to the invented
 *      `/work/<project>` root (the row-level `cwd` stays the real state path, because that is what
 *      the server indexes the session under);
 *   3. points the seeded ArchGuard scope at the renamed directory (it stores absolute sources);
 *   4. marks the resident demo session `lifecycle_mode=resident` in the isolated database.
 *
 * The row-level `cwd` keeps the REAL state path on purpose (the server indexes the session under
 * it); `scripts/docs/capture-screenshots.mjs` redacts the state dir and worktree roots to
 * `/work/state` before the forbidden scan and records the replacement in the manifest, so a state
 * under `/home/…` or `/tmp` does not fail the capture. Keep the display rewrite here consistent
 * with that sanctioned `/work/` root, and never hardcode a real HOME.
 *
 * Every step is idempotent: a second run on a prepared state changes nothing.
 *
 * USAGE
 *   node scripts/docs/capture-state.mjs --state-dir <abs> --prepare [--json]
 *   node scripts/docs/capture-state.mjs --state-dir <abs> --onboarding off|on [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/** `better-sqlite3` is CommonJS; the repo's scripts run as ESM. */
const require = createRequire(import.meta.url);

const OLD_SLUG = 'acceptance-fixture-project';
const NEW_SLUG = 'northwind-console';
const DEMO_SLUGS = ['northwind-console', 'northwind-api', 'northwind-notes'];
export const RESIDENT_SESSION = 'c41e7a90-6d3b-4f82-8a15-2e9b7c0d4a63';

/** Claude stores a project's transcripts under the project path with non-alphanumerics dashed. */
/** @param {string} projectPath @returns {string} */
function transcriptDirectoryName(projectPath) {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-');
}

/** Rewrites every string in a transcript row except the row-level `cwd` index key. */
/** @param {any} value @param {string} from @param {string} to @returns {any} */
function rewriteContent(value, from, to) {
  if (typeof value === 'string') return value.split(from).join(to);
  if (Array.isArray(value)) return value.map((entry) => rewriteContent(entry, from, to));
  if (value && typeof value === 'object') {
    /** @type {Record<string, any>} */
    const out = {};
    for (const [key, entry] of Object.entries(value)) out[key] = key === 'cwd' ? entry : rewriteContent(entry, from, to);
    return out;
  }
  return value;
}

/** Rewrites every JSONL transcript of one project, in place. */
/** @param {string} claudeProjects @param {string} from @param {string} to @param {boolean} [includeCwd] */
function rewriteTranscripts(claudeProjects, from, to, includeCwd = false) {
  const directory = path.join(claudeProjects, transcriptDirectoryName(from));
  if (!fs.existsSync(directory)) return 0;
  let files = 0;
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith('.jsonl')) continue;
    const filePath = path.join(directory, name);
    const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean);
    const rewritten = lines.map((line) => {
      const row = JSON.parse(line);
      const body = rewriteContent(row, from, to);
      // The row-level `cwd` is the project identity the server indexes the session under; the
      // display rewrite must leave it alone, the directory rename must NOT.
      if (includeCwd && typeof row.cwd === 'string') body.cwd = row.cwd.split(from).join(to);
      return JSON.stringify(body);
    });
    fs.writeFileSync(filePath, `${rewritten.join('\n')}\n`);
    files += 1;
  }
  return files;
}

/** Rewrites only the top-level `cwd` of a project's transcripts, in its current directory. */
/** @param {string} claudeProjects @param {string} directoryProject @param {string} from @param {string} to */
function repairTranscriptCwd(claudeProjects, directoryProject, from, to) {
  const directory = path.join(claudeProjects, transcriptDirectoryName(directoryProject));
  if (!fs.existsSync(directory)) return 0;
  let files = 0;
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith('.jsonl')) continue;
    const filePath = path.join(directory, name);
    const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(Boolean);
    const rewritten = lines.map((line) => {
      const row = JSON.parse(line);
      if (typeof row.cwd === 'string') row.cwd = row.cwd.split(from).join(to);
      return JSON.stringify(row);
    });
    fs.writeFileSync(filePath, `${rewritten.join('\n')}\n`);
    files += 1;
  }
  return files;
}

/**
 * Rewrites a demo project's `.quay/config.yml` with ABSOLUTE task/goal/adr/meta directories.
 *
 * WHY. The seeded fixture ships a portable, relative config, but the quay CLI resolves a relative
 * `tasks_dir` against the PLUGIN root (its own vendor directory), not the project: a relative board
 * reads as an empty task list. An absolute path — the shape `quay init` writes for a real project —
 * makes the project's board readable. The file is inside the private state root, so the absolute
 * path is a demo path, not a user's.
 */
/** @param {string} projectDir @returns {boolean} */
function rewriteQuayConfig(projectDir) {
  const configPath = path.join(projectDir, '.quay', 'config.yml');
  if (!fs.existsSync(configPath)) return false;
  const board = path.join(projectDir, '.quay');
  const content = `# .quay/config.yml — demo project (invented)
providers:
  native:
    enabled: true
    tasks_dir: "${path.join(board, 'tasks')}"
    env:
      QUAY_NATIVE_TASKS_DIR: "${path.join(board, 'tasks')}"
      QUAY_NATIVE_GOAL_DIR: "${path.join(board, 'goals')}"
      QUAY_NATIVE_ADR_DIR: "${path.join(board, 'adr')}"
      QUAY_NATIVE_META_DIR: "${path.join(board, 'meta')}"
loop:
  repo_root: "${projectDir}"
  worktree_root: "${projectDir}"
  test_command: "go test ./..."
  board: native
`;
  if (fs.readFileSync(configPath, 'utf8') === content) return false;
  fs.writeFileSync(configPath, content);
  return true;
}

/** Rewrites the absolute project path stored in a seeded ArchGuard query manifest. */
/** @param {string} projectDir @param {string} from @param {string} to */
function rewriteArchguardPaths(projectDir, from, to) {
  const root = path.join(projectDir, '.archguard');
  if (!fs.existsSync(root)) return 0;
  let files = 0;
  /** @param {string} directory */
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(entryPath);
      else {
        const text = fs.readFileSync(entryPath, 'utf8');
        if (!text.includes(from)) continue;
        fs.writeFileSync(entryPath, text.split(from).join(to));
        files += 1;
      }
    }
  };
  walk(root);
  return files;
}

/**
 * Applies the four preparation steps. Returns what changed, so a reader can tell a first run
 * from a no-op.
 */
/** @param {string} stateDir @returns {Record<string, any>} */
export function prepareState(stateDir) {
  const stateRoot = path.resolve(stateDir);
  const projectsRoot = path.join(stateRoot, 'projects');
  const claudeProjects = path.join(stateRoot, 'home', '.claude', 'projects');
  const oldDir = path.join(projectsRoot, OLD_SLUG);
  const newDir = path.join(projectsRoot, NEW_SLUG);
  const result = { renamed: false, transcripts: 0, archguardFiles: 0, quayConfigs: 0, resident: false, stateRoot };

  // 1. Rename the demo frontend out of the acceptance fixture's directory name.
  if (fs.existsSync(oldDir) && !fs.existsSync(newDir)) {
    rewriteTranscripts(claudeProjects, oldDir, newDir, true);
    const oldTranscripts = path.join(claudeProjects, transcriptDirectoryName(oldDir));
    const newTranscripts = path.join(claudeProjects, transcriptDirectoryName(newDir));
    if (fs.existsSync(oldTranscripts) && !fs.existsSync(newTranscripts)) fs.renameSync(oldTranscripts, newTranscripts);
    fs.renameSync(oldDir, newDir);
    result.renamed = true;
  }
  // A state prepared by an older run (or by hand) can still carry the old `cwd`; repair it so
  // the server indexes these sessions under the renamed directory.
  result.transcripts += repairTranscriptCwd(claudeProjects, newDir, oldDir, newDir);

  // 2. Replace the host path the transcript CONTENT prints with the invented /work root.
  for (const slug of DEMO_SLUGS) {
    const projectDir = path.join(projectsRoot, slug);
    const displayRoot = `/work/${slug}`;
    result.transcripts += rewriteTranscripts(claudeProjects, projectDir, displayRoot);
    // 3. A seeded ArchGuard manifest lists the project's absolute source roots, and the scope
    //    hygiene check requires them to stay inside the project root. The rename in step 1 moved
    //    a manifest that names the OLD directory; fold that spelling to the real (new) one. A
    //    state prepared by an earlier variant may also carry the display root here; fold it back.
    if (fs.existsSync(projectDir)) {
      result.archguardFiles += rewriteArchguardPaths(projectDir, displayRoot, projectDir);
      result.archguardFiles += rewriteArchguardPaths(projectDir, oldDir, projectDir);
      if (rewriteQuayConfig(projectDir)) result.quayConfigs = (result.quayConfigs ?? 0) + 1;
    }
  }

  // 4. The demo's resident session is stored resident; it has no live host and reports that.
  const databasePath = path.join(stateRoot, 'cloudpit', 'auth.db');
  if (fs.existsSync(databasePath)) {
    result.resident = setResidentLifecycle(databasePath, RESIDENT_SESSION);
  }
  return result;
}

/** Marks one session resident in the isolated database. Returns true when a row changed. */
/** @param {string} databasePath @param {string} sessionId @returns {boolean} */
export function setResidentLifecycle(databasePath, sessionId) {
  // Loaded lazily: --onboarding on a never-booted state must not require the native addon.
  const Database = require('better-sqlite3');
  const database = new Database(databasePath);
  try {
    return database.prepare("UPDATE sessions SET lifecycle_mode='resident' WHERE session_id=?").run(sessionId).changes > 0;
  } finally {
    database.close();
  }
}

/** Flips the isolated user's first-run flag. Returns the number of rows changed. */
/** @param {string} stateDir @param {boolean} pending @returns {number} */
export function setOnboardingPending(stateDir, pending) {
  const Database = require('better-sqlite3');
  const database = new Database(path.join(path.resolve(stateDir), 'cloudpit', 'auth.db'));
  try {
    return database.prepare('UPDATE users SET has_completed_onboarding=?').run(pending ? 0 : 1).changes;
  } finally {
    database.close();
  }
}

/** @param {string[]} argv @returns {{stateDir: string|null, prepare: boolean, onboarding: string|null, json: boolean}} */
function parseArgs(argv) {
  /** @type {any} */
  const options = { stateDir: null, prepare: false, onboarding: null, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--state-dir') options.stateDir = argv[(index += 1)] ?? null;
    else if (arg === '--prepare') options.prepare = true;
    else if (arg === '--onboarding') options.onboarding = argv[(index += 1)] ?? null;
    else if (arg === '--json') options.json = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!options.stateDir || !path.isAbsolute(options.stateDir)) throw new Error('--state-dir must be an absolute path');
  if (options.onboarding !== null && options.onboarding !== 'off' && options.onboarding !== 'on') {
    throw new Error('--onboarding takes off|on');
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const stateDir = /** @type {string} */ (options.stateDir);
  /** @type {Record<string, any>} */
  const result = { ok: true, stateDir };
  if (options.prepare) result.prepared = prepareState(stateDir);
  if (options.onboarding !== null) result.onboardingRows = setOnboardingPending(stateDir, options.onboarding === 'off');
  if (options.json) process.stdout.write(`${JSON.stringify(result)}\n`);
  else process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`capture-state: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
}
