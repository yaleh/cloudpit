#!/usr/bin/env node
/**
 * Retention sweep for machine-local state kept inside this checkout.
 *
 * SCOPE. Only paths the repository itself owns: `tmp/`, `.archguard/`, `.playwright-mcp/` and
 * `.deploy-backups/`. Sibling checkouts (`/data/home/yale/work/<clone>`), `.quay/` state and
 * `server.log` are deliberately out of scope: they are shared by hard links or written by live
 * drivers, and the runbook in docs/operations/disk-retention.md handles them by hand.
 *
 * DEFAULT IS DRY-RUN. `--apply` deletes only what the report marks DELETE, and refuses to run
 * while a quay driver for this checkout is alive. A `tmp/` entry cited by any task, evidence
 * record or doc is never deleted; the citation is the record's claim that the path mattered.
 *
 * USAGE
 *   node scripts/retention-sweep.mjs [--root <dir>] [--dry-run|--apply] [--json]
 *
 * EXIT CODES
 *   0  report written (dry-run), or every planned deletion applied
 *   2  usage error, or --apply refused because a driver is running
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY = 86_400_000;
/** Uncited tmp/ output is session scratch; two weeks is long enough to stop being useful. */
export const TMP_MAX_AGE_DAYS = 14;
/** Regenerable tool caches (ArchGuard, Playwright profiles). */
export const TOOL_MAX_AGE_DAYS = 7;
/** Deployment snapshots: keep the newest regardless of age. */
export const BACKUP_MAX_AGE_DAYS = 30;
const QUAY_DRIVER = /full-suite-runner|worker-driver|suite-load-sampler|driver-anchor|promotion-driver/;
const SELF = fileURLToPath(import.meta.url);
/** @typedef {{ kind: 'quay'|'playwright'|'archguard', pid: string, cmd: string }} RunningProcess */

/** @param {string} root @returns {RunningProcess[]} */
function runningProcesses(root) {
  if (process.platform !== 'linux') return [];
  /** @type {RunningProcess[]} */
  const hits = [];
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    let cmd = '';
    try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim(); } catch { continue; }
    if (!cmd) continue;
    if (QUAY_DRIVER.test(cmd) && (cmd.includes(root) || cmd.includes('claudecodeui'))) hits.push({ kind: 'quay', pid, cmd });
    else if (/playwright-mcp/.test(cmd)) hits.push({ kind: 'playwright', pid, cmd });
    else if (/archguard/i.test(cmd)) hits.push({ kind: 'archguard', pid, cmd });
  }
  return hits;
}

/** @param {string[]} paths @returns {Map<string, number>} apparent bytes per path, one du call */
function sizes(paths) {
  if (paths.length === 0) return new Map();
  let out = '';
  try {
    out = execFileSync('du', ['-sb', '--', ...paths], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024,
    });
  } catch (error) {
    out = /** @type {{ stdout?: string }} */ (error).stdout ?? '';
  }
  const map = new Map();
  for (const line of out.split('\n')) {
    const match = /^(\d+)\t(.+)$/.exec(line);
    if (match) map.set(match[2], Number(match[1]));
  }
  return map;
}

/** Top-level tmp/ names cited anywhere in the task store, goals or docs. @param {string} root */
function collectTmpRefs(root) {
  /** @type {Set<string>} */
  const refs = new Set();
  /** @param {string} file */
  const read = (file) => {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/tmp\/([^\s`"'<>)\]]+)/g)) refs.add(match[1].split('/')[0]);
  };
  /** @param {string} dir */
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); }
      else if (/\.(md|json|jsonl|txt)$/.test(entry.name)) read(full);
    }
  };
  for (const dir of ['tasks', 'goals', 'docs']) walk(path.join(root, dir));
  return refs;
}

/**
 * @param {string} root
 * @param {{ now?: number, active?: RunningProcess[] }} [options]
 * @returns {{ root: string, actions: Array<{ path: string, rel: string, size: number, ageDays: number, action: 'delete'|'keep', reason: string }>, active: RunningProcess[] }}
 */
export function analyze(root, options = {}) {
  const now = options.now ?? Date.now();
  const active = options.active ?? runningProcesses(root);
  /** @type {Array<{ path: string, rel: string, size: number, ageDays: number, action: 'delete'|'keep', reason: string }>} */
  const actions = [];
  /** @param {string} full @param {'delete'|'keep'} action @param {string} reason */
  const add = (full, action, reason) => {
    const stat = fs.lstatSync(full);
    actions.push({
      path: full, rel: path.relative(root, full), size: 0,
      ageDays: Math.floor((now - stat.mtimeMs) / DAY), action, reason,
    });
  };
  const cited = collectTmpRefs(root);
  const toolBusy = active.some((p) => p.kind === 'archguard');
  const browserBusy = active.some((p) => p.kind === 'playwright');

  const tmpDir = path.join(root, 'tmp');
  if (fs.existsSync(tmpDir)) {
    for (const entry of fs.readdirSync(tmpDir, { withFileTypes: true })) {
      const full = path.join(tmpDir, entry.name);
      if (cited.has(entry.name)) add(full, 'keep', 'cited by a task/evidence/doc');
      else if ((now - fs.lstatSync(full).mtimeMs) / DAY > TMP_MAX_AGE_DAYS) add(full, 'delete', `uncited and older than ${TMP_MAX_AGE_DAYS}d`);
      else add(full, 'keep', `uncited but younger than ${TMP_MAX_AGE_DAYS}d`);
    }
  }

  const archguard = path.join(root, '.archguard');
  if (fs.existsSync(archguard)) {
    for (const entry of fs.readdirSync(archguard, { withFileTypes: true })) {
      const full = path.join(archguard, entry.name);
      if (!(entry.name === 'cache' || entry.name === 'output' || entry.name.startsWith('query.backup-'))) continue;
      if (toolBusy) add(full, 'keep', 'ArchGuard process is running');
      else if ((now - fs.lstatSync(full).mtimeMs) / DAY > TOOL_MAX_AGE_DAYS) add(full, 'delete', `regenerable cache older than ${TOOL_MAX_AGE_DAYS}d`);
      else add(full, 'keep', `regenerable cache younger than ${TOOL_MAX_AGE_DAYS}d`);
    }
  }

  const playwright = path.join(root, '.playwright-mcp');
  if (fs.existsSync(playwright)) {
    if (browserBusy) add(playwright, 'keep', 'playwright-mcp process is running');
    else if ((now - fs.lstatSync(playwright).mtimeMs) / DAY > TOOL_MAX_AGE_DAYS) add(playwright, 'delete', 'browser profile cache');
    else add(playwright, 'keep', `browser profile younger than ${TOOL_MAX_AGE_DAYS}d`);
  }

  const backups = path.join(root, '.deploy-backups');
  if (fs.existsSync(backups)) {
    const entries = fs.readdirSync(backups, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => ({ name: e.name, full: path.join(backups, e.name), mtime: fs.lstatSync(path.join(backups, e.name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    entries.forEach((entry, index) => {
      if (index === 0) add(entry.full, 'keep', 'newest deployment snapshot');
      else if ((now - entry.mtime) / DAY > BACKUP_MAX_AGE_DAYS) add(entry.full, 'delete', `older than ${BACKUP_MAX_AGE_DAYS}d and not newest`);
      else add(entry.full, 'keep', `younger than ${BACKUP_MAX_AGE_DAYS}d`);
    });
  }

  const measured = sizes(actions.map((a) => a.path));
  for (const action of actions) action.size = measured.get(action.path) ?? 0;
  return { root, actions, active };
}

/** @param {string[]} argv */
function main(argv) {
  const rootFlag = argv.indexOf('--root');
  const root = path.resolve(rootFlag === -1 ? process.cwd() : argv[rootFlag + 1] ?? '');
  if (rootFlag !== -1 && !argv[rootFlag + 1]) {
    console.error('usage: retention-sweep.mjs [--root <dir>] [--dry-run|--apply] [--json]');
    process.exit(2);
  }
  const apply = argv.includes('--apply');
  const report = analyze(root);

  if (apply) {
    const quay = report.active.filter((p) => p.kind === 'quay');
    if (quay.length > 0) {
      console.error('retention-sweep: refusing --apply while a quay driver is running:');
      for (const p of quay) console.error(`  ${p.pid} ${p.cmd.slice(0, 160)}`);
      process.exit(2);
    }
    let removed = 0;
    for (const item of report.actions) {
      if (item.action !== 'delete') continue;
      fs.rmSync(item.path, { recursive: true, force: true });
      removed += 1;
    }
    console.log(`retention-sweep: removed ${removed} path(s)`);
  }

  const rows = report.actions.slice().sort((a, b) => b.size - a.size || a.rel.localeCompare(b.rel));
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ ok: true, apply, root, active: report.active.map((p) => `${p.kind}:${p.pid}`), rows }, null, 2));
  } else {
    for (const row of rows) {
      console.log(`${row.action.toUpperCase().padEnd(6)} ${String(row.size).padStart(12)} ${String(row.ageDays).padStart(4)}d ${row.rel}\t${row.reason}`);
    }
    const deletes = rows.filter((r) => r.action === 'delete');
    const bytes = deletes.reduce((sum, r) => sum + r.size, 0);
    console.log(`retention-sweep: ${apply ? 'applied' : 'dry-run'}; ${deletes.length} delete candidate(s), ${(bytes / 2 ** 30).toFixed(2)} GiB`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) main(process.argv.slice(2));
