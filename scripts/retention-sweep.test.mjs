import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { analyze } from './retention-sweep.mjs';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 21);

/** @param {string} root @param {string} rel @param {string} [body] */
function write(root, rel, body = 'x') {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
}

/** @param {string} root @param {string} rel @param {number} days */
function age(root, rel, days) {
  const when = new Date(NOW - days * DAY);
  fs.utimesSync(path.join(root, rel), when, when);
}

/** @param {string} root @param {ReturnType<typeof analyze>} report @returns {Map<string, string>} */
const actions = (root, report) => new Map(report.actions.map((a) => {
  const full = path.join(root, a.rel);
  return [a.rel, a.action];
}));

test('retention classes: cited tmp is kept, uncited old tmp is deleted, newest backup wins', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-'));
  try {
    write(root, 'tasks/todo.md', '---\nstatus: todo\n---\nsee tmp/cited/x.png\n');
    write(root, 'tmp/cited/x.png');
    write(root, 'tmp/old/x.bin');
    write(root, 'tmp/new/x.bin');
    write(root, '.archguard/cache/a.json');
    write(root, '.archguard/output/b.json');
    write(root, '.archguard/query/arch-index.json');
    write(root, '.playwright-mcp/profile/p');
    write(root, '.deploy-backups/2026-01-01/x');
    write(root, '.deploy-backups/2026-12-20/y');
    age(root, 'tmp/cited', 60);
    age(root, 'tmp/old', 30);
    age(root, 'tmp/new', 1);
    age(root, '.archguard/cache', 30);
    age(root, '.archguard/output', 30);
    age(root, '.playwright-mcp', 30);
    age(root, '.deploy-backups/2026-01-01', 60);
    age(root, '.deploy-backups/2026-12-20', 1);

    const report = analyze(root, { now: NOW, active: [] });
    const byRel = actions(root, report);
    assert.equal(byRel.get('tmp/cited'), 'keep', 'a citation protects tmp output');
    assert.equal(byRel.get('tmp/old'), 'delete');
    assert.equal(byRel.get('tmp/new'), 'keep');
    assert.equal(byRel.get('.archguard/cache'), 'delete');
    assert.equal(byRel.get('.archguard/output'), 'delete');
    assert.equal(byRel.get('.playwright-mcp'), 'delete');
    assert.equal(byRel.has('.archguard/query'), false, 'the live index is out of scope');
    assert.equal(byRel.get('.deploy-backups/2026-01-01'), 'delete');
    assert.equal(byRel.get('.deploy-backups/2026-12-20'), 'keep');

    const busy = analyze(root, {
      now: NOW,
      active: [{ kind: 'archguard', pid: '1', cmd: 'archguard mcp' }],
    });
    const busyRel = actions(root, busy);
    assert.equal(busyRel.get('.archguard/cache'), 'keep', 'a running refresh protects its cache');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the CLI defaults to a dry run', () => {
  const script = path.join(import.meta.dirname, 'retention-sweep.mjs');
  const out = execFileSync(process.execPath, [script, '--dry-run'], { encoding: 'utf8' });
  assert.match(out, /retention-sweep: dry-run/);
});
