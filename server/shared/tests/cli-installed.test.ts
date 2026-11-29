import assert from 'node:assert/strict';
import test from 'node:test';

import { checkCliInstalled } from '@/shared/utils.js';

// `checkCliInstalled` is the one probe the Codex and Cursor auth providers now
// share. These cases pin its two readings without depending on either provider
// CLI being present on the host.

test('checkCliInstalled reports a runnable CLI as installed', () => {
  // The test runner's own node binary answers `--version` with exit 0, so it is
  // always present and always runnable — a stable positive control.
  assert.equal(checkCliInstalled(process.execPath), true);
});

test('checkCliInstalled reports a missing executable as not installed and does not throw', () => {
  // cross-spawn's `.sync` answers ENOENT with `{ status: null, error }` instead of
  // throwing. The helper must read that result, not rely on a `try/catch`.
  let installed: boolean | undefined;
  assert.doesNotThrow(() => {
    installed = checkCliInstalled('cloudpit-no-such-cli-foundation-probe');
  });
  assert.equal(installed, false);
});
