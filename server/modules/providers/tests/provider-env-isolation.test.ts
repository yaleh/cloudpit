import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const SCRIPT = path.join(process.cwd(), 'scripts/provider-env-isolation-preflight.mjs');

function runPreflight(root: string) {
  return spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
}

test('AC10: every provider-spawning entrypoint names an isolated HOME/CODEX_HOME/CLAUDE_CONFIG_DIR/XDG root', () => {
  const result = runPreflight(process.cwd());
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /provider-env-isolation: PASS/);
  assert.match(result.stdout, /file=scripts\/isolated-instance\.sh home=isolated codex=isolated claude=isolated xdg=isolated real-home=no/);
});

test('the preflight is not vacuous: a real-home assignment reds every entrypoint', async () => {
  const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'provider-env-negative-'));
  try {
    for (const relativePath of [
      'scripts/acceptance-instance.mjs',
      'scripts/mcp-smoke.mjs',
      'scripts/isolated-instance.sh',
      'playwright.config.ts',
    ]) {
      const target = path.join(fixtureRoot, relativePath);
      await import('node:fs/promises').then(({ mkdir }) => mkdir(path.dirname(target), { recursive: true }));
      await writeFile(target, 'HOME: os.homedir(),\n');
    }
    const result = runPreflight(fixtureRoot);
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, /is not isolated/);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});
