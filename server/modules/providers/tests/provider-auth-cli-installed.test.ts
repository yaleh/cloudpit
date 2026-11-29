import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CodexProviderAuth } from '@/modules/providers/list/codex/codex-auth.provider.js';
import { CursorProviderAuth } from '@/modules/providers/list/cursor/cursor-auth.provider.js';

// The Codex and Cursor auth providers now share `checkCliInstalled` from
// `@/shared/utils.js`. These cases drive both providers' `getStatus()` against a
// controlled PATH/home so the installation reading is host-independent: a fake
// CLI in a temp bin directory must read `installed: true`, and an empty PATH must
// read `installed: false` (the shared probe answers ENOENT, which the old private
// copies' `try/catch` missed).

type FakeCli = { name: string; body: string };

async function withCliPath(clis: readonly FakeCli[], run: () => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'provider-auth-probe-'));
  const binDir = path.join(root, 'bin');
  const homeDir = path.join(root, 'home');
  await mkdir(binDir, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  for (const cli of clis) {
    await writeFile(path.join(binDir, cli.name), cli.body, { mode: 0o755 });
  }

  const originalPath = process.env.PATH;
  const originalHome = process.env.HOME;
  process.env.PATH = binDir;
  process.env.HOME = homeDir;
  try {
    await run();
  } finally {
    if (originalPath === undefined) {
      delete process.env.PATH;
    } else {
      process.env.PATH = originalPath;
    }
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
    await rm(root, { recursive: true, force: true });
  }
}

const CODEX_CLI: FakeCli = { name: 'codex', body: '#!/bin/sh\nexit 0\n' };
const CURSOR_CLI: FakeCli = {
  name: 'cursor-agent',
  body: '#!/bin/sh\nif [ "$1" = "status" ]; then echo "Not logged in"; exit 1; fi\nexit 0\n',
};

test('CodexProviderAuth reads installed=true when codex --version exits 0', async () => {
  await withCliPath([CODEX_CLI], async () => {
    const status = await new CodexProviderAuth().getStatus();
    assert.equal(status.installed, true);
    // The controlled HOME has no ~/.codex/auth.json, so it is installed-but-not-authenticated.
    assert.equal(status.authenticated, false);
  });
});

test('CodexProviderAuth reads installed=false when codex is not on PATH', async () => {
  await withCliPath([], async () => {
    const status = await new CodexProviderAuth().getStatus();
    assert.equal(status.installed, false);
  });
});

test('CursorProviderAuth reads installed=true when cursor-agent --version exits 0', async () => {
  await withCliPath([CURSOR_CLI], async () => {
    const status = await new CursorProviderAuth().getStatus();
    assert.equal(status.installed, true);
    assert.equal(status.authenticated, false);
  });
});

test('CursorProviderAuth reads installed=false when cursor-agent is not on PATH', async () => {
  await withCliPath([], async () => {
    const status = await new CursorProviderAuth().getStatus();
    assert.equal(status.installed, false);
    assert.equal(status.error, 'Cursor CLI is not installed');
  });
});
