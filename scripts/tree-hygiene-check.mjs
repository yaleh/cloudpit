#!/usr/bin/env node
/**
 * Tree hygiene checker: the mechanical half of the path-ownership rules.
 *
 * Every path in this repository has exactly one owner. A path is either source, a declared
 * record, declared evidence, or machine-local state; "tracked" and "ignored" are mutually
 * exclusive, and a generated-but-committed path has exactly one producer. These rules are
 * cheap to check, so they are checked here rather than remembered.
 *
 * CHECKS
 *   tracked-ignored    a tracked file also matches .gitignore / .git/info/exclude
 *   forbidden-tracked  tracked tmp/, __pycache__, *.pyc, or server.log
 *   root-untracked     an untracked, non-ignored entry directly under the repo root
 *   evidence-name      docs/evidence/<name> is neither tasks/<name>.md nor a frozen legacy name
 *   docs-category      a new top-level docs/ directory outside the closed set
 *   task-tmp-reference an active task (todo/ready/needs-human) cites machine-local tmp/
 *
 * The frozen lists live beside the records they describe (`docs/evidence/legacy-paths.txt`) or
 * in this file (docs categories). Adding a legacy name is a deliberate record decision, not a
 * way to silence the check.
 *
 * USAGE
 *   node scripts/tree-hygiene-check.mjs [--root <dir>] [--json] [--self-test]
 *
 * EXIT CODES
 *   0  no findings (or every self-test arm behaved)
 *   1  findings
 *   2  usage error or self-test failure
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Product documentation and the record groups that are still open for new entries. */
const CLOSED_DOCS = new Set([
  'admin', 'architecture', 'development', 'evidence', 'experiments', 'operations',
  'proposals', 'reference', 'screenshots', 'security', 'user',
]);
/**
 * Record categories frozen 2026-12-21. Their files are cited by task acceptance criteria and
 * evidence JSON, so they are never moved or renamed (docs/README.md, "Internal records").
 */
const LEGACY_DOCS = new Set(['analysis', 'plans', 'prototypes', 'releases']);
const EVIDENCE_META = new Set(['README.md', 'legacy-paths.txt']);
/**
 * Statuses whose task body is still a live instruction. Done/superseded records are historical
 * and keep whatever path they were written with; a live task may not point at tmp/ scratch.
 */
const ACTIVE_TASK_STATUSES = new Set(['todo', 'ready', 'needs-human']);
/** Parked before the rule landed; their tmp/ citations are part of the parked evidence. */
const FROZEN_TMP_TASKS = new Set([
  'gap-ac540-final-acceptance-docs-wip-typecheck',
  'gap-shared-instance-default-rollback-criterion',
]);
/** @type {Array<{ rule: string, matches: (path: string) => boolean }>} */
const FORBIDDEN_TRACKED = [
  { rule: 'forbidden-tracked', matches: (p) => p === 'tmp' || p.startsWith('tmp/') },
  { rule: 'forbidden-tracked', matches: (p) => /(^|\/)__pycache__(\/|$)/.test(p) },
  { rule: 'forbidden-tracked', matches: (p) => p.endsWith('.pyc') },
  { rule: 'forbidden-tracked', matches: (p) => p === 'server.log' },
];

/** @param {string} root @param {...string} args @returns {string} */
const git = (root, ...args) =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** @param {string} out @returns {string[]} */
const splitZ = (out) => out.split('\0').filter(Boolean);

/** @param {string} root @returns {Array<{ rule: string, file: string, detail: string }>} */
function scan(root) {
  /** @type {Array<{ rule: string, file: string, detail: string }>} */
  const findings = [];
  /** @param {string} rule @param {string} file @param {string} detail */
  const add = (rule, file, detail) => findings.push({ rule, file, detail });

  // 1. A tracked path that also matches an ignore rule is a contract contradiction: delete and
  //    re-add would silently drop it, and a fresh clone and this checkout disagree.
  for (const file of splitZ(git(root, 'ls-files', '-ci', '--exclude-standard', '-z'))) {
    add('tracked-ignored', file, 'tracked file also matches an ignore rule');
  }

  // 2. Paths that are machine-local by contract must never be tracked.
  for (const file of splitZ(git(root, 'ls-files', '-z'))) {
    for (const check of FORBIDDEN_TRACKED) {
      if (check.matches(file)) add(check.rule, file, 'machine-local path is tracked');
    }
  }

  // 3. Session output belongs under tmp/ (ignored), never at the repository root.
  for (const line of git(root, 'status', '--porcelain=v1', '--untracked-files=normal').split('\n')) {
    if (!line.startsWith('?? ')) continue;
    const file = line.slice(3).replace(/^"|"$/g, '');
    if (!file.includes('/')) add('root-untracked', file, 'untracked entry at the repository root');
  }

  // 4. New evidence is keyed by the task that declares it; legacy names are frozen in a list.
  const evidenceDir = path.join(root, 'docs', 'evidence');
  if (fs.existsSync(evidenceDir)) {
    const legacyFile = path.join(evidenceDir, 'legacy-paths.txt');
    const legacy = new Set(
      (fs.existsSync(legacyFile) ? fs.readFileSync(legacyFile, 'utf8') : '')
        .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')),
    );
    for (const entry of fs.readdirSync(evidenceDir, { withFileTypes: true })) {
      if (EVIDENCE_META.has(entry.name)) continue;
      const name = entry.name;
      if (legacy.has(name)) continue;
      const stem = entry.isDirectory() ? name : name.replace(/\.[^.]+$/, '');
      if (fs.existsSync(path.join(root, 'tasks', `${stem}.md`))) continue;
      add('evidence-name', `docs/evidence/${name}`,
        `not keyed by tasks/${stem}.md and not listed in docs/evidence/legacy-paths.txt`);
    }
  }

  // 5. Docs categories are a closed set; a new category is a decision, not an accident.
  const docsDir = path.join(root, 'docs');
  if (fs.existsSync(docsDir)) {
    for (const entry of fs.readdirSync(docsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (CLOSED_DOCS.has(entry.name) || LEGACY_DOCS.has(entry.name)) continue;
      add('docs-category', `docs/${entry.name}`,
        'new docs/ category outside the closed set (add it deliberately in tree-hygiene-check.mjs)');
    }
  }

  // 6. A live task may not cite machine-local scratch: tmp/ is not a durable deliverable.
  const tasksDir = path.join(root, 'tasks');
  if (fs.existsSync(tasksDir)) {
    for (const entry of fs.readdirSync(tasksDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const id = entry.name.slice(0, -3);
      if (FROZEN_TMP_TASKS.has(id)) continue;
      const text = fs.readFileSync(path.join(tasksDir, entry.name), 'utf8');
      const status = /^status:\s*(\S+)/m.exec(text)?.[1] ?? '';
      if (!ACTIVE_TASK_STATUSES.has(status)) continue;
      if (/(^|[\s`("'])tmp\/[^\s`"'<>)\]]+/m.test(text)) {
        add('task-tmp-reference', `tasks/${entry.name}`, `status ${status} cites machine-local tmp/`);
      }
    }
  }

  return findings;
}

function selfTest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-hygiene-'));
  /** @param {string} rel @param {string} [body] */
  const write = (rel, body = '') => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  try {
    execFileSync('git', ['-C', root, 'init', '-q']);
    write('.gitignore', 'tmp/\n*.log\n');
    write('src/a.js', 'export const a = 1;\n');
    write('tmp/legacy.png', 'x');
    write('server.log', 'x');
    write('docs/analysis/old.md', 'x');
    write('docs/newcat/file.md', 'x');
    write('docs/evidence/demo/demo.json', '{}');
    write('docs/evidence/orphan/orphan.json', '{}');
    write('docs/evidence/legacy-paths.txt', '# frozen\nlegacy-demo\n');
    write('docs/evidence/README.md', '# evidence\n');
    write('tasks/demo.md', '# demo\n');
    write('tasks/todo-tmp.md', '---\nstatus: todo\n---\nsee tmp/probe.png\n');
    write('tasks/done-tmp.md', '---\nstatus: done\n---\nsee tmp/old.png\n');
    write('tasks/gap-shared-instance-default-rollback-criterion.md',
      '---\nstatus: needs-human\n---\nsee tmp/parked.png\n');
    write('tasks/prose-tmp.md',
      '---\nstatus: todo\n---\nthe harness lives under the gitignored `tmp/` and is not committed\n');
    execFileSync('git', ['-C', root, 'add', '-A']);
    execFileSync('git', ['-C', root, 'add', '-f', 'tmp/legacy.png', 'server.log']);
    write('stray.txt', 'x');

    const rules = scan(root).map((f) => `${f.rule}:${f.file}`).sort();
    const expected = [
      'docs-category:docs/newcat',
      'evidence-name:docs/evidence/orphan',
      'forbidden-tracked:server.log',
      'forbidden-tracked:tmp/legacy.png',
      'root-untracked:stray.txt',
      'task-tmp-reference:tasks/todo-tmp.md',
      'tracked-ignored:server.log',
      'tracked-ignored:tmp/legacy.png',
    ].sort();
    const missing = expected.filter((e) => !rules.includes(e));
    const unexpected = rules.filter((r) => !expected.includes(r));
    if (missing.length || unexpected.length) {
      console.error('self-test: missing:', missing, 'unexpected:', unexpected);
      return false;
    }
    return true;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** @param {string[]} argv */
function main(argv) {
  if (argv.includes('--self-test')) {
    if (!selfTest()) process.exit(2);
    console.log('tree-hygiene-check: self-test passed');
    return;
  }
  const rootFlag = argv.indexOf('--root');
  const root = path.resolve(rootFlag === -1 ? process.cwd() : argv[rootFlag + 1] ?? '');
  if (rootFlag !== -1 && !argv[rootFlag + 1]) {
    console.error('usage: tree-hygiene-check.mjs [--root <dir>] [--json] [--self-test]');
    process.exit(2);
  }
  const findings = scan(root);
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ ok: findings.length === 0, root, findings }, null, 2));
  } else if (findings.length === 0) {
    console.log(`tree-hygiene-check: clean (${root})`);
  } else {
    for (const f of findings) console.error(`${f.rule}\t${f.file}\t${f.detail}`);
    console.error(`tree-hygiene-check: ${findings.length} finding(s)`);
  }
  process.exit(findings.length === 0 ? 0 : 1);
}

main(process.argv.slice(2));
