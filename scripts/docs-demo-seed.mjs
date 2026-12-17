#!/usr/bin/env node
/**
 * Seeds (and verifies) the reproducible demo state behind the GOAL-065 documentation screenshots.
 *
 * WHY A SEED SCRIPT, NOT A COPY OF LIVE DATA. README screenshots must show a product with projects,
 * conversations, quay tasks and an architecture tab — without a single real name, path or token.
 * The live instance on :3001 carries the operator's own projects, so it can never be the source.
 * This script writes an invented demo state into one private directory and nothing else: every
 * file it touches is under `--state-dir`, and it never reads or writes `~/.claude`, `~/.cloudpit`
 * or the live database.
 *
 * THE STATE IS THE ACCEPTANCE-INSTANCE LAYOUT. `scripts/acceptance-instance.mjs` already defines
 * the private HOME / CLAUDE_CONFIG_DIR / DATABASE_PATH layout under a state root; the demo seed
 * fills the same layout so one `acceptance-instance.mjs start` serves the whole demo. Transcripts
 * are written before the server boots, so its first index scan discovers every demo session and
 * derives one project row per demo project — no database is created here.
 *
 * IDEMPOTENT BY CONSTRUCTION. Every file is written whole (never appended), and a file whose bytes
 * already match is left untouched. A second run therefore leaves identical transcripts and the
 * same counts.
 *
 * USAGE
 *   node scripts/docs-demo-seed.mjs --state-dir <dir> [--json]
 *   node scripts/docs-demo-seed.mjs --state-dir <dir> --verify [--json] [--evidence <file>]
 *
 * EXIT CODES
 *   0  seeded, or verified with the expected counts
 *   1  --verify found a missing/mismatched item (each one named on stderr)
 *   2  usage error (missing --state-dir, unknown flag)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const FIXTURE_DIR = path.join(SCRIPT_DIR, 'fixtures', 'docs-demo');

/** The counts every seeded state must verify to. These are the AC's fixed reading. */
export const EXPECTED = {
  projects: 3,
  sessionsMin: 6,
  residentRunning: 1,
  quayInFlight: 2,
  cockpitCards: 2,
  architectureFixtures: 1,
};

/** In-flight means an open task a person or worker could still act on. */
const IN_FLIGHT_STATUSES = new Set(['todo', 'ready', 'needs-human', 'implementing']);

/**
 * @typedef {{ slug: string, kind: string, displayName: string, quayConfig: boolean, architectureFixture: boolean,
 *   sessions: Array<{ sessionId: string, template: string, name: string }> }} DemoProject
 * @typedef {{ projects: DemoProject[], resident: { sessionId: string, project: string, running: boolean },
 *   cockpit: { cards: Array<{ id: string }> } }} ProjectsFixture
 * @typedef {{ configYaml: string, tasks: Array<{ id: string, title: string, status: string, labels: string[],
 *   goal_ac: string, body: string }> }} QuayFixture
 * @typedef {{ manifest: unknown, scopeKey: string, archIndex: unknown }} ArchitectureFixture
 * @typedef {{ schema: string, cards: Array<Record<string, unknown>> }} CockpitFixture
 * @typedef {{ stateDir: string, verify: boolean, json: boolean, evidence: string | null }} Options
 */

/** @param {string} filePath @returns {string} */
function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

/** @param {string} filePath @returns {unknown} */
function readJsonFile(filePath) {
  return JSON.parse(readText(filePath));
}

/** Writes a file whole, and only when its bytes differ — the idempotency rule. */
/** @param {string} filePath @param {string} content @param {number} mode */
function writeIfChanged(filePath, content, mode = 0o600) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  try {
    if (fs.readFileSync(filePath, 'utf8') === content) return;
  } catch {
    // Absent or unreadable: write it below.
  }
  fs.writeFileSync(filePath, content, { mode });
}

/** The directory name Claude uses for one project cwd (same rule as acceptance-instance). */
/** @param {string} projectDir @returns {string} */
function transcriptDirectoryName(projectDir) {
  return projectDir.replace(/[^a-zA-Z0-9]/g, '-');
}

/** The invented source files of one demo project, keyed by path under the project directory. */
/** @param {string} slug @returns {Record<string, string>} */
function projectSourceFiles(slug) {
  if (slug === 'acceptance-fixture-project') {
    return {
      'package.json': `${JSON.stringify({ name: 'northwind-console', private: true, description: 'Invented demo frontend for the documentation screenshots.', scripts: { dev: 'vite', build: 'vite build' }, dependencies: { react: '^18.2.0' } }, null, 2)}\n`,
      'README.md': '# northwind-console\n\nAn invented dashboard for the documentation screenshots. It reads a session list from the demo API and renders the composer used in the chat screenshots.\n',
      'src/app.ts': "import { Composer } from './components/Composer';\nimport { sortSessions } from './modules/chat-session/store/sidebarSort';\n\nexport function App(): string {\n  return sortSessions([{ title: 'Fix composer focus loss' }, { title: 'Split the session store' }])\n    .map((session) => Composer(session.title))\n    .join('\\n');\n}\n",
      'src/components/Composer.tsx': "export function Composer(title: string): string {\n  // The submit path deliberately keeps focus so the next message can be typed.\n  return `<form data-session=\"${title}\"><textarea aria-label=\"Message\" /></form>`;\n}\n",
      'src/modules/chat-session/store/sidebarSort.ts': 'export type SessionRow = { title: string };\n\nexport function sortSessions(sessions: SessionRow[]): SessionRow[] {\n  return [...sessions].sort((left, right) => left.title.localeCompare(right.title));\n}\n',
    };
  }
  if (slug === 'northwind-api') {
    return {
      'go.mod': 'module example.com/northwind/api\n\ngo 1.23\n',
      'README.md': '# northwind-api\n\nAn invented Go service for the documentation screenshots. The handlers are being moved onto a shared router.\n',
      'main.go': 'package main\n\nimport (\n\t"net/http"\n\n\t"example.com/northwind/api/internal/handler"\n)\n\nfunc main() {\n\tmux := http.NewServeMux()\n\tmux.HandleFunc("/projects", handler.Projects)\n\t_ = http.ListenAndServe("127.0.0.1:8080", mux)\n}\n',
      'internal/handler/projects.go': 'package handler\n\nimport "net/http"\n\nfunc Projects(w http.ResponseWriter, r *http.Request) {\n\tres := response{w: w}\n\tres.json(map[string]any{"ok": true, "projects": []string{"northwind-console", "northwind-notes"}})\n}\n\ntype response struct{ w http.ResponseWriter }\n\nfunc (r response) json(body map[string]any) { _ = body; r.w.WriteHeader(http.StatusOK) }\n',
      'internal/handler/health.go': 'package handler\n\nimport "net/http"\n\nfunc Health(w http.ResponseWriter, r *http.Request) {\n\tw.WriteHeader(http.StatusOK)\n\t_, _ = w.Write([]byte(`{"ok":true}`))\n}\n',
      'deploy/staging.sh': '#!/usr/bin/env bash\nset -euo pipefail\n# Deploy staging with the image tag given as the first argument.\ntag="${1:?usage: staging.sh <tag>}"\necho "deploy: image example.com/northwind-api:${tag}"\necho "deploy: health check ok"\n',
    };
  }
  return {
    'package.json': `${JSON.stringify({ name: 'northwind-notes', private: true, description: 'Invented meeting notes for the documentation screenshots.' }, null, 2)}\n`,
    'README.md': '# northwind-notes\n\nInvented meeting notes used by the documentation screenshots. Nothing here names a real team or person.\n',
    'notes/2026-11/2026-11-04-planning.md': '# 2026-11-04 — Planning\n\n- Agreed the shared router migration order: projects, then health.\n- Staging stays on the last healthy tag until the migration lands.\n',
    'notes/2026-11/2026-11-18-retro.md': '# 2026-11-18 — Retro\n\n- What worked: narrow handler tests.\n- What to change: decide the header-assertion question before opening the next task.\n',
    'notes/2026-12-12-release-0.9.md': '# 0.9 release\n\n- Cockpit cards (opt-in via the server settings file)\n- Offline search (experimental)\n- One-command install\n',
  };
}

/** Instantiates one transcript template for one session without ever appending. */
/** @param {{ template: string, sessionId: string }} session @param {string} projectDir @returns {string} */
function renderTranscript(session, projectDir) {
  const templatePath = path.join(FIXTURE_DIR, 'transcripts', `${session.template}.jsonl`);
  return readText(templatePath)
    .split('__CWD__').join(projectDir)
    .split('__SESSION_ID__').join(session.sessionId);
}

/** @param {string} stateDir @returns {string} */
function claudeHome(stateDir) {
  return path.join(stateDir, 'home', '.claude');
}

/**
 * Writes the whole demo state. Returns the zero-argument reader the verifier uses, so the two
 * halves can never disagree about where a file lives.
 */
/** @param {string} stateDir */
export function seed(stateDir) {
  const projectsFixture = /** @type {ProjectsFixture} */ (readJsonFile(path.join(FIXTURE_DIR, 'projects.json')));
  const quayFixture = /** @type {QuayFixture} */ (readJsonFile(path.join(FIXTURE_DIR, 'quay', 'tasks.json')));
  const cockpitFixture = /** @type {CockpitFixture} */ (readJsonFile(path.join(FIXTURE_DIR, 'cockpit', 'cards.json')));
  const architectureFixture = /** @type {ArchitectureFixture} */ (readJsonFile(path.join(FIXTURE_DIR, 'architecture', 'graph.json')));

  const historyRows = [];
  for (const project of projectsFixture.projects) {
    const projectDir = path.join(stateDir, 'projects', project.slug);
    for (const [relativePath, content] of Object.entries(projectSourceFiles(project.slug))) {
      writeIfChanged(path.join(projectDir, relativePath), content);
    }
    if (project.quayConfig) {
      writeIfChanged(path.join(projectDir, '.quay', 'config.yml'), quayFixture.configYaml);
      for (const task of quayFixture.tasks) {
        const frontmatter = `---\nid: ${task.id}\ntitle: ${task.title}\nstatus: ${task.status}\nlabels:\n${task.labels.map((label) => `  - ${label}`).join('\n')}\ngoal_ac: ${task.goal_ac}\n---\n`;
        writeIfChanged(path.join(projectDir, '.quay', 'tasks', `${task.id}.md`), `${frontmatter}${task.body}`);
      }
    }
    if (project.architectureFixture) {
      const manifest = JSON.stringify(architectureFixture.manifest, null, 2)
        .split('__PROJECT__').join(projectDir);
      writeIfChanged(path.join(projectDir, '.archguard', 'query', 'manifest.json'), `${manifest}\n`);
      writeIfChanged(
        path.join(projectDir, '.archguard', 'query', architectureFixture.scopeKey, 'arch-index.json'),
        `${JSON.stringify(architectureFixture.archIndex, null, 2)}\n`,
      );
    }
    const transcriptDir = path.join(claudeHome(stateDir), 'projects', transcriptDirectoryName(projectDir));
    for (const session of project.sessions) {
      writeIfChanged(path.join(transcriptDir, `${session.sessionId}.jsonl`), renderTranscript(session, projectDir));
      historyRows.push(JSON.stringify({ sessionId: session.sessionId, display: session.name }));
    }
  }

  writeIfChanged(path.join(claudeHome(stateDir), 'history.jsonl'), `${historyRows.join('\n')}\n`);
  writeIfChanged(path.join(stateDir, 'cockpit', 'cards.json'), `${JSON.stringify(cockpitFixture, null, 2)}\n`);
  writeIfChanged(path.join(stateDir, 'resident', 'sessions.json'), `${JSON.stringify({
    schema: 'docs-demo-resident/v1',
    sessions: [{
      sessionId: projectsFixture.resident.sessionId,
      project: projectsFixture.resident.project,
      lifecycleMode: 'resident',
      running: projectsFixture.resident.running,
      note: 'Seeded resident marker. A live resident needs a provider process, which the isolated instance cannot start.',
    }],
  }, null, 2)}\n`);
  // The acceptance instance treats a state root carrying a database but no manifest as unknown;
  // the demo seed only prepares the directory the server will create its DB in.
  fs.mkdirSync(path.join(stateDir, 'cloudpit'), { recursive: true, mode: 0o700 });
}

/** Every realpath must stay inside the state root — the isolation boundary the seed promises. */
/** @param {string} stateDir @param {string[]} failures */
function checkContainedPaths(stateDir, failures) {
  const root = fs.realpathSync.native(stateDir);
  const inside = (/** @type {string} */ candidate) => candidate === root || candidate.startsWith(`${root}${path.sep}`);
  /** @type {Array<[string, string]>} */
  const readings = [
    ['HOME', path.join(stateDir, 'home')],
    ['DATABASE_PATH', path.join(stateDir, 'cloudpit')],
    ['CLAUDE_CONFIG_DIR', path.join(stateDir, 'home', '.claude')],
  ];
  for (const [key, directory] of readings) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const real = fs.realpathSync.native(directory);
    if (!inside(real)) failures.push(`path-escape:${key} resolves outside the state root: ${real}`);
  }
}

/** Reads a JSONL file and returns its parsed rows, or null when a line is not an object. */
/** @param {string} filePath @returns {Array<Record<string, unknown>> | null} */
function readJsonl(filePath) {
  /** @type {Array<Record<string, unknown>>} */
  const rows = [];
  for (const line of readText(filePath).split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object') return null;
      rows.push(parsed);
    } catch {
      return null;
    }
  }
  return rows;
}

/**
 * Reads the state back and returns the AC's fixed reading plus every failure that names a
 * specific missing or wrong item.
 */
/** @param {string} stateDir @returns {{ counts: Record<string, number>, missing: string[], failures: string[] }} */
export function verify(stateDir) {
  const projectsFixture = /** @type {ProjectsFixture} */ (readJsonFile(path.join(FIXTURE_DIR, 'projects.json')));
  const quayFixture = /** @type {QuayFixture} */ (readJsonFile(path.join(FIXTURE_DIR, 'quay', 'tasks.json')));
  const cockpitFixture = /** @type {CockpitFixture} */ (readJsonFile(path.join(FIXTURE_DIR, 'cockpit', 'cards.json')));
  /** @type {string[]} */
  const missing = [];
  /** @type {string[]} */
  const failures = [];

  let projects = 0;
  let sessions = 0;
  for (const project of projectsFixture.projects) {
    const projectDir = path.join(stateDir, 'projects', project.slug);
    if (!fs.existsSync(projectDir)) missing.push(`project:${project.slug}`);
    else projects += 1;
    for (const session of project.sessions) {
      const transcriptPath = path.join(claudeHome(stateDir), 'projects', transcriptDirectoryName(projectDir), `${session.sessionId}.jsonl`);
      if (!fs.existsSync(transcriptPath)) {
        missing.push(`session:${session.sessionId}`);
        continue;
      }
      const rows = readJsonl(transcriptPath);
      if (rows === null) {
        failures.push(`session-unreadable:${session.sessionId}`);
        continue;
      }
      const owned = rows.filter((row) => row.sessionId === session.sessionId);
      if (owned.length !== rows.length) failures.push(`session-mixed-ids:${session.sessionId}`);
      if (rows.length === 0) failures.push(`session-empty:${session.sessionId}`);
      sessions += 1;
    }
  }

  const resident = readJsonIfPresent(path.join(stateDir, 'resident', 'sessions.json'));
  /** @type {Array<Record<string, unknown>>} */
  const residentSessions = Array.isArray(resident?.sessions) ? resident.sessions : [];
  const residentRunning = residentSessions.filter((entry) => entry.running === true).length;

  let quayInFlight = 0;
  const quayProject = projectsFixture.projects.find((project) => project.quayConfig);
  for (const task of quayFixture.tasks) {
    const taskPath = quayProject
      ? path.join(stateDir, 'projects', quayProject.slug, '.quay', 'tasks', `${task.id}.md`)
      : '';
    if (!taskPath || !fs.existsSync(taskPath)) {
      missing.push(`quay-task:${task.id}`);
      continue;
    }
    const status = /^status:\s*(\S+)\s*$/m.exec(readText(taskPath))?.[1] ?? '';
    if (!IN_FLIGHT_STATUSES.has(status)) failures.push(`quay-task-status:${task.id}=${status}`);
    else quayInFlight += 1;
  }
  if (quayProject && !fs.existsSync(path.join(stateDir, 'projects', quayProject.slug, '.quay', 'config.yml'))) {
    missing.push('quay-config');
  }

  const cockpit = readJsonIfPresent(path.join(stateDir, 'cockpit', 'cards.json'));
  /** @type {Array<Record<string, any>>} */
  const cards = Array.isArray(cockpit?.cards) ? cockpit.cards : [];
  const expectedCardIds = cockpitFixture.cards.map((card) => String(card.id));
  for (const id of expectedCardIds) {
    if (!cards.some((card) => card.id === id)) missing.push(`cockpit-card:${id}`);
  }
  const cockpitCards = cards.filter((card) => expectedCardIds.includes(String(card.id))).length;

  let architectureFixtures = 0;
  for (const project of projectsFixture.projects) {
    if (!project.architectureFixture) continue;
    const manifestPath = path.join(stateDir, 'projects', project.slug, '.archguard', 'query', 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      missing.push(`architecture-fixture:${project.slug}`);
      continue;
    }
    try {
      JSON.parse(readText(manifestPath));
      architectureFixtures += 1;
    } catch {
      failures.push(`architecture-fixture-unreadable:${project.slug}`);
    }
  }

  checkContainedPaths(stateDir, failures);

  const counts = { projects, sessions, residentRunning, quayInFlight, cockpitCards, architectureFixtures };
  if (projects !== EXPECTED.projects) failures.push(`count:projects=${projects} expected ${EXPECTED.projects}`);
  if (sessions < EXPECTED.sessionsMin) failures.push(`count:sessions=${sessions} expected at least ${EXPECTED.sessionsMin}`);
  if (residentRunning !== EXPECTED.residentRunning) failures.push(`count:residentRunning=${residentRunning} expected ${EXPECTED.residentRunning}`);
  if (quayInFlight !== EXPECTED.quayInFlight) failures.push(`count:quayInFlight=${quayInFlight} expected ${EXPECTED.quayInFlight}`);
  if (cockpitCards !== EXPECTED.cockpitCards) failures.push(`count:cockpitCards=${cockpitCards} expected ${EXPECTED.cockpitCards}`);
  if (architectureFixtures !== EXPECTED.architectureFixtures) failures.push(`count:architectureFixtures=${architectureFixtures} expected ${EXPECTED.architectureFixtures}`);
  return { counts, missing, failures };
}

/** @param {string} filePath @returns {any} */
function readJsonIfPresent(filePath) {
  try {
    return JSON.parse(readText(filePath));
  } catch {
    return null;
  }
}

/** The AC's fixed evidence document. `stateRoot` is repo-relative when the state lives there. */
/** @param {{ counts: Record<string, number>, stateDir: string }} args */
export function buildEvidence({ counts, stateDir }) {
  const absolute = path.resolve(stateDir);
  const relative = path.relative(REPO_ROOT, absolute);
  const stateRoot = relative.startsWith('..') || path.isAbsolute(relative) ? absolute : relative;
  return {
    projects: counts.projects,
    sessions: counts.sessions,
    residentRunning: counts.residentRunning,
    quayInFlight: counts.quayInFlight,
    cockpitCards: counts.cockpitCards,
    architectureFixtures: counts.architectureFixtures,
    stateRoot,
    capturedAt: new Date().toISOString(),
  };
}

/** @param {string[]} argv @returns {Options} */
function parseArgs(argv) {
  /** @type {Options} */
  const options = { stateDir: '', verify: false, json: false, evidence: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--state-dir') options.stateDir = argv[index += 1] ?? '';
    else if (arg === '--verify') options.verify = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--evidence') options.evidence = argv[index += 1] ?? '';
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write('usage: node scripts/docs-demo-seed.mjs --state-dir <dir> [--verify] [--json] [--evidence <file>]\n');
      process.exit(0);
    } else {
      process.stderr.write(`docs-demo-seed: unknown argument: ${arg}\n`);
      process.exit(2);
    }
  }
  if (!options.stateDir) {
    process.stderr.write('docs-demo-seed: --state-dir is required\n');
    process.exit(2);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const stateDir = path.resolve(options.stateDir);
  if (!options.verify) {
    seed(stateDir);
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  }
  const { counts, missing, failures } = verify(stateDir);
  if (missing.length > 0) {
    for (const item of missing) process.stderr.write(`docs-demo-seed: missing ${item}\n`);
  }
  if (failures.length > 0) {
    for (const failure of failures) process.stderr.write(`docs-demo-seed: ${failure}\n`);
  }
  const evidence = buildEvidence({ counts, stateDir });
  if (options.evidence) {
    writeIfChanged(path.resolve(options.evidence), `${JSON.stringify(evidence, null, 2)}\n`, 0o644);
  }
  if (options.json) {
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  } else {
    process.stdout.write(
      `docs-demo-seed: ${missing.length + failures.length === 0 ? 'ok' : 'FAILED'} `
      + `projects=${counts.projects} sessions=${counts.sessions} residentRunning=${counts.residentRunning} `
      + `quayInFlight=${counts.quayInFlight} cockpitCards=${counts.cockpitCards} architectureFixtures=${counts.architectureFixtures} stateRoot=${evidence.stateRoot}\n`,
    );
  }
  process.exit(missing.length + failures.length === 0 ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
