import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { runRipgrepFilesWithMatches } from '@/modules/providers/services/sessions/session-conversations-search-ripgrep.js';

/**
 * The named error that turns "the toolchain lost its binary" into an attributable failure.
 *
 * `@vscode/ripgrep`'s npm tarball has no `bin/rg`; its postinstall downloads it. When a shared
 * `node_modules` was installed without lifecycle scripts, `rgPath` still resolves, so the search
 * spawns a path that does not exist. Before this guard the raw `ENOENT` reached the route's catch,
 * which could only emit `event: error {"error":"Search failed"}` — the sidebar rendered "No results
 * found", and AC-207 read that as a timeout on a result button (2026-11-27). A reader of the server
 * log now sees the binary path and the command that restores it.
 *
 * The binary path is injected rather than deleted from the shared `node_modules`: the criterion must
 * not depend on (or damage) the machine-wide install, and the ENOENT branch is the same one a real
 * lost binary takes.
 */

const NEEDLE = 'enas-ripgrep-missing';

test('a missing ripgrep binary fails with the path and the repair command', async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'search-rg-enoent-'));
  const transcriptPath = path.join(tempDirectory, 'transcript.jsonl');
  const missingRgPath = path.join(tempDirectory, 'no-such-bin', 'rg');
  try {
    await writeFile(
      transcriptPath,
      `${JSON.stringify({
        type: 'user',
        message: { role: 'user', content: `please find the ${NEEDLE} sample` },
        uuid: 'prompt-1',
        timestamp: '2026-10-15T14:30:05.049Z',
        sessionId: 'rg-enoent-fixture',
      })}\n`,
      'utf8',
    );

    await assert.rejects(
      runRipgrepFilesWithMatches(NEEDLE, [transcriptPath], undefined, missingRgPath),
      (error) => {
        assert.ok(error instanceof Error);
        assert.ok(
          error.message.includes(missingRgPath),
          `the error names the binary it tried to spawn: ${error.message}`,
        );
        assert.ok(
          error.message.includes('npm rebuild @vscode/ripgrep'),
          `the error carries the repair command: ${error.message}`,
        );
        assert.ok(
          /spawn ENOENT/.test(error.message),
          `the error keeps the ENOENT provenance: ${error.message}`,
        );
        return true;
      },
    );
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
