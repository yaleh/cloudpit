#!/usr/bin/env node
/**
 * GitHub repository metadata and security-surface checker for the Cloudpit fork.
 *
 * WHY A CHECKER INSTEAD OF A ONE-OFF `gh` COMMAND. The About panel (description, homepage,
 * topics), the vulnerability-alert flag, `SECURITY.md`, `.github/dependabot.yml` and the social
 * preview are seven independent surfaces that can each silently keep an upstream value. The
 * goal is judged by READ-BACK state, not by "the command ran", so every surface is compared
 * against one expected value table here and the result is a finding that names the surface.
 *
 * TWO MODES.
 *   LOCAL  (default, `--root <dir>`) reads `SECURITY.md`, `.github/dependabot.yml` and
 *          `docs/screenshots/social-preview.png` from the working tree. The PNG is read through
 *          its IHDR chunk only: a social preview is useful exactly when it is the 1280x640
 *          Open Graph size, so the dimensions are the contract, not the file's existence.
 *   LIVE   (`--repo <owner/name>`) runs `gh api` and compares the About fields with the same
 *          table. Vulnerability alerts have no body, so their state is the HTTP status line of
 *          `gh api -i repos/<repo>/vulnerability-alerts` (204 = enabled, 404 = disabled).
 *
 * The expected values are exported so the false-form test proves each comparison can go red:
 * a missing SECURITY.md, a Dependabot file without `github-actions`, a 1200x630 PNG and the old
 * upstream description must each name their own surface.
 *
 * Usage:
 *   node scripts/github-repo-metadata-check.mjs [--root <dir>] [--repo <owner/name>] [--check] [--json]
 *
 * Exit:
 *   0 = every requested surface matches.
 *   1 = at least one finding (printed, one per line).
 *   2 = usage error, or `gh` could not be executed for a live check.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(CLI_PATH);
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

/** The About description this fork publishes (also what Open Graph cards derive from). */
export const EXPECTED_DESCRIPTION =
  'Cloudpit — a self-hosted web UI for seven AI coding agents: Claude Code, Codex, Cursor, ' +
  'OpenCode, CodeBuddy, DeepSeek and Antigravity. A fork of CloudCLI UI (siteboon/claudecodeui).';

/** The npm package README is the public home page; upstream's commercial site is not. */
export const EXPECTED_HOMEPAGE = 'https://www.npmjs.com/package/@yalehwang/cloudpit';

/** The 18 topic slugs, in the order they are added, measured as a set. */
export const EXPECTED_TOPICS = [
  'claude-code',
  'codex',
  'cursor-cli',
  'opencode',
  'codebuddy',
  'deepseek',
  'antigravity',
  'ai-coding-agents',
  'coding-agent',
  'self-hosted',
  'web-ui',
  'mobile-ide',
  'resident-sessions',
  'electron',
  'react',
  'typescript',
  'nodejs',
  'agpl',
];

/** Topics that would mean the upstream brand survived, even though the current set is empty. */
export const LEGACY_TOPICS = ['cloudcli', 'cloud-cli', 'claudecodeui', 'claude-code-ui'];

/** Surfaces and their repo-relative locations. */
export const SECURITY_FILE = 'SECURITY.md';
export const DEPENDABOT_FILE = '.github/dependabot.yml';
export const SOCIAL_PREVIEW_FILE = 'docs/screenshots/social-preview.png';

/** Social previews must be the Open Graph size GitHub renders (2:1). */
export const EXPECTED_PREVIEW = { width: 1280, height: 640 };

/** Both ecosystems the proposal declares, each at the repository root, on a weekly cadence. */
export const EXPECTED_ECOSYSTEMS = ['npm', 'github-actions'];

/** `SECURITY.md` must say all of these; the label is what a finding names. */
const SECURITY_REQUIRED_PHRASES = [
  { label: 'supported-version-3.x', text: '3.x' },
  { label: 'private-vulnerability-reporting', text: 'private vulnerability reporting' },
  { label: 'no-public-issue', text: 'public issue' },
  { label: 'no-secrets', text: 'secret' },
];

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** @typedef {{ width: number, height: number }} PngSize */
/** @typedef {{ ecosystem: string, directory: string | null, interval: string | null }} DependabotEntry */
/** @typedef {{ status: number, stdout: string, stderr: string, error?: Error | null }} GhResult */
/** @typedef {{ security_md: boolean, dependabot_ecosystems: number, social_preview: string }} LocalReadings */
/** @typedef {{ description: string, homepage: string, topics: number, vulnerability_alerts: string }} LiveReadings */

/** Reads a PNG's IHDR dimensions, or null when the bytes are not a PNG with a readable IHDR. */
/** @param {Buffer} bytes @returns {PngSize | null} */
export function readPngSize(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24) return null;
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** @param {string} root @param {string} relative @returns {string | null} */
function readText(root, relative) {
  try {
    return fs.readFileSync(path.join(root, relative), 'utf8');
  } catch {
    return null;
  }
}

/** @param {string} root @param {string} relative @returns {Buffer | null} */
function readBytes(root, relative) {
  try {
    return fs.readFileSync(path.join(root, relative));
  } catch {
    return null;
  }
}

/**
 * Parses the Dependabot entries. No YAML dependency: the file is a flat `updates:` list whose
 * entries the proposal fixes to three keys, so a line scan is the exact reader and cannot
 * silently accept an entry that only mentions an ecosystem in a comment.
 * @param {string} text
 * @returns {DependabotEntry[]}
 */
export function parseDependabot(text) {
  const entries = [];
  for (const chunk of text.split(/^\s*-\s*package-ecosystem:/m).slice(1)) {
    const ecosystem = chunk.match(/^\s*["']?([A-Za-z0-9@/_-]+)["']?/)?.[1] ?? '';
    const directory = chunk.match(/^\s*directory:\s*["']?([^"'\n]+)["']?\s*$/m)?.[1] ?? null;
    const interval = chunk.match(/^\s*interval:\s*["']?([A-Za-z]+)["']?\s*$/m)?.[1] ?? null;
    entries.push({ ecosystem, directory, interval });
  }
  return entries;
}

/** Reads the three local surfaces. Absent files are `null`, never an exception. */
/** @param {string} root @returns {{ securityText: string | null, dependabotText: string | null, dependabot: DependabotEntry[], preview: PngSize | null }} */
export function readLocalMetadata(root) {
  const securityText = readText(root, SECURITY_FILE);
  const dependabotText = readText(root, DEPENDABOT_FILE);
  const previewBytes = readBytes(root, SOCIAL_PREVIEW_FILE);
  return {
    securityText,
    dependabotText,
    dependabot: dependabotText === null ? [] : parseDependabot(dependabotText),
    preview: previewBytes === null ? null : readPngSize(previewBytes),
  };
}

/** @param {string} root @returns {{ ok: boolean, findings: string[], readings: LocalReadings, line: string }} */
export function checkLocalMetadata(root) {
  const findings = [];
  const metadata = readLocalMetadata(root);

  if (metadata.securityText === null) {
    findings.push(`security-md-missing-file: ${SECURITY_FILE}`);
  } else {
    const lowered = metadata.securityText.toLowerCase();
    for (const { label, text } of SECURITY_REQUIRED_PHRASES) {
      if (!lowered.includes(text)) findings.push(`security-md-missing-phrase: ${label}`);
    }
  }

  for (const ecosystem of EXPECTED_ECOSYSTEMS) {
    const entry = metadata.dependabot.find((candidate) => candidate.ecosystem === ecosystem) ?? null;
    if (metadata.dependabotText === null) {
      findings.push(`dependabot-missing-file: ${DEPENDABOT_FILE}`);
      break;
    }
    if (entry === null) {
      findings.push(`dependabot-missing-ecosystem: ${ecosystem}`);
      continue;
    }
    if (entry.directory !== '/') findings.push(`dependabot-directory: ${ecosystem} ${entry.directory}`);
    if (entry.interval !== 'weekly') findings.push(`dependabot-interval: ${ecosystem} ${entry.interval}`);
  }

  let socialPreview = 'none';
  if (metadata.preview === null) {
    findings.push(`social-preview-missing-or-not-png: ${SOCIAL_PREVIEW_FILE}`);
  } else {
    const { width, height } = metadata.preview;
    socialPreview = `${width}x${height}`;
    if (width !== EXPECTED_PREVIEW.width || height !== EXPECTED_PREVIEW.height) {
      findings.push(
        `social-preview-dimensions: ${width}x${height}, expected ${EXPECTED_PREVIEW.width}x${EXPECTED_PREVIEW.height}`,
      );
    }
  }

  const dependabotEcosystems = metadata.dependabot.filter((entry) =>
    EXPECTED_ECOSYSTEMS.includes(entry.ecosystem),
  ).length;
  const readings = {
    security_md: metadata.securityText !== null,
    dependabot_ecosystems: dependabotEcosystems,
    social_preview: socialPreview,
  };
  return {
    ok: findings.length === 0,
    findings,
    readings,
    line: `security_md=${readings.security_md} dependabot_ecosystems=${readings.dependabot_ecosystems} social_preview=${readings.social_preview}`,
  };
}

/** The default runner: `gh` as a child process, output captured as text. */
/** @param {string[]} args @returns {GhResult} */
function defaultRunGh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8' });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error ?? null };
}

/** HTTP status code from `gh api -i` output, or null when no status line was printed. */
/** @param {string} stdout @returns {number | null} */
export function readHttpStatus(stdout) {
  const status = stdout.match(/^HTTP\/[\d.]+\s+(\d{3})/m)?.[1];
  return status === undefined ? null : Number(status);
}

/**
 * Compares the live repository with the expected About panel and the vulnerability-alert flag.
 * `runGh` is injected so the false-form test can hand back the old upstream state without a
 * network or an authenticated account.
 */
/** @param {string} repo @param {(args: string[]) => GhResult} [runGh] @returns {{ ok: boolean, findings: string[], readings: LiveReadings | null, line: string | null }} */
export function checkLiveMetadata(repo, runGh = defaultRunGh) {
  const findings = [];
  const about = runGh(['api', `repos/${repo}`]);
  if (about.error || about.status !== 0) {
    const reason = about.error?.message ?? (about.stderr.trim() || `exit ${about.status}`);
    return { ok: false, findings: [`gh-unavailable: ${reason}`], readings: null, line: null };
  }
  let payload;
  try {
    payload = JSON.parse(about.stdout);
  } catch {
    return { ok: false, findings: [`repo-read-unparseable: repos/${repo}`], readings: null, line: null };
  }

  const description = typeof payload?.description === 'string' ? payload.description : null;
  const homepage = typeof payload?.homepage === 'string' ? payload.homepage : null;
  /** @type {string[]} */
  const topics = Array.isArray(payload?.topics) ? payload.topics.map(String) : [];
  if (description !== EXPECTED_DESCRIPTION) findings.push('description-mismatch');
  if (homepage !== EXPECTED_HOMEPAGE) findings.push('homepage-mismatch');
  for (const topic of EXPECTED_TOPICS) {
    if (!topics.includes(topic)) findings.push(`topic-missing: ${topic}`);
  }
  for (const topic of LEGACY_TOPICS) {
    if (topics.includes(topic)) findings.push(`topic-legacy: ${topic}`);
  }

  const alerts = runGh(['api', '-i', `repos/${repo}/vulnerability-alerts`]);
  const alertsStatus = readHttpStatus(alerts.stdout);
  if (alertsStatus !== 204) findings.push(`vulnerability-alerts-not-enabled: HTTP ${alertsStatus ?? 'unknown'}`);

  const readings = {
    description: description === EXPECTED_DESCRIPTION ? 'exact' : 'mismatch',
    homepage: homepage === EXPECTED_HOMEPAGE ? 'exact' : 'mismatch',
    topics: topics.filter((topic) => EXPECTED_TOPICS.includes(topic)).length,
    vulnerability_alerts: alertsStatus === 204 ? 'enabled' : 'disabled',
  };
  return {
    ok: findings.length === 0,
    findings,
    readings,
    line: `description=${readings.description} homepage=${readings.homepage} topics=${readings.topics} vulnerability_alerts=${readings.vulnerability_alerts}`,
  };
}

/** Runs the requested modes and merges them. */
/** @param {{ root?: string | null, repo?: string | null, runGh?: (args: string[]) => GhResult }} [input] */
export function run({ root = REPO_ROOT, repo = null, runGh = defaultRunGh } = {}) {
  const results = [];
  if (root !== null) results.push(checkLocalMetadata(root));
  if (repo !== null) results.push(checkLiveMetadata(repo, runGh));
  return {
    ok: results.every((result) => result.ok),
    findings: results.flatMap((result) => result.findings),
    lines: results.map((result) => result.line).filter(Boolean),
    results,
  };
}

/** @param {string[]} argv @returns {{ root: string | null, repo: string | null, json: boolean }} */
function parseArgs(argv) {
  /** @type {{ root: string | null, repo: string | null, json: boolean }} */
  const options = { root: REPO_ROOT, repo: null, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--root') options.root = path.resolve(argv[(index += 1)] ?? '');
    else if (arg === '--repo') options.repo = argv[(index += 1)] ?? '';
    else if (arg === '--check') continue;
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write('usage: node scripts/github-repo-metadata-check.mjs [--root <dir>] [--repo <owner/name>] [--check] [--json]\n');
      process.exit(0);
    } else {
      process.stderr.write(`github-repo-metadata-check: unknown argument: ${arg}\n`);
      process.exit(2);
    }
  }
  // `--repo` selects the live mode alone; a bare invocation checks this checkout.
  if (options.repo !== null && argv.includes('--repo')) options.root = null;
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.root !== null && !fs.existsSync(options.root)) {
    process.stderr.write(`github-repo-metadata-check: root is not a directory: ${options.root}\n`);
    process.exit(2);
  }
  const result = run(options);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    for (const line of result.lines) process.stdout.write(`${line}\n`);
    for (const finding of result.findings) process.stderr.write(`${finding}\n`);
    if (!result.ok && result.findings.some((finding) => finding.startsWith('gh-unavailable'))) {
      process.exit(2);
    }
  }
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === CLI_PATH) main();
