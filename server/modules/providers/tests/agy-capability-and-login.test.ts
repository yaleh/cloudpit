/**
 * agy — the capability row and the login command the UI reads.
 *
 * M2 measured the resident ACP path and M3 measured the permission bridge in a
 * real browser, but the capability row still advertised one permission mode and
 * `supportsPermissionRequests: false`, and the descriptor's login command was
 * `agy install` — a PATH/shell setup subcommand, not a login. This file pins the
 * declarations the implementation actually honours:
 *
 *   1. the row advertises exactly the three modes `session/new` advertises
 *      (`default`, `accept-edits`, `plan`, in app vocabulary), with `default`
 *      still the default mode;
 *   2. `supportsPermissionRequests` is true: the resident ACP driver places the
 *      measured `session/request_permission` on the shared approval ledger;
 *   3. the frontend descriptor's login command is the ACP terminal auth
 *      (`agy acp --login`) — `agy install` only configures environment paths;
 *   4. the composer's first-paint fallback mirror carries the same three modes,
 *      so the picker does not shrink until the capability request lands.
 *
 * The behavioural half — allow/deny/unattended in resident mode and "no request,
 * normal turn end" in per-run headless — lives in
 * `agy-permission-bridge.test.ts`, which this row's `true` depends on.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-capability-and-login.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../../..');

/** The `agy: { … }` block of a named table in a source file. */
function descriptorBlock(source: string, table: string): string {
  const tableStart = source.indexOf(table);
  assert.notEqual(tableStart, -1, `${table} must exist`);
  const rest = source.slice(tableStart);
  return /agy:\s*\{([\s\S]*?)\n  \},/.exec(rest)?.[1] ?? '';
}

test('(a) agy advertises exactly the three ACP permission modes', () => {
  const row = providerCapabilitiesService.getProviderCapabilities('agy');

  assert.deepEqual(
    row.permissionModes,
    ['acceptEdits', 'default', 'plan'],
    'the row must advertise the three modes session/new advertises, with the resident default first',
  );
  assert.equal(
    row.defaultPermissionMode,
    'acceptEdits',
    'the resident process no longer bypasses permissions, so its default is the permissive-but-visible mode',
  );
  assert.ok(
    row.permissionModes.includes(row.defaultPermissionMode),
    'the default mode must be one of the advertised modes',
  );
});

test('(b) agy supports interactive permission requests, on the shared ledger', () => {
  const row = providerCapabilitiesService.getProviderCapabilities('agy');

  assert.equal(
    row.supportsPermissionRequests,
    true,
    'the resident ACP driver bridges session/request_permission to the UI',
  );
  // The mode set and the bridge are separate declarations; this task aligned
  // both, and neither implies the other. agy is resident-only (A decision):
  // per-run was removed with its headless runtime.
  assert.deepEqual([...row.lifecycleModes], ['resident']);
  assert.equal(row.defaultLifecycleMode, 'resident');
});

test('(c) the frontend descriptor logs in through agy acp --login', () => {
  const constants = fs.readFileSync(path.join(REPO_ROOT, 'src/shared/constants.ts'), 'utf8');
  const agy = descriptorBlock(constants, 'export const PROVIDER_DESCRIPTORS');

  assert.notEqual(agy, '', 'PROVIDER_DESCRIPTORS must carry an agy row');
  assert.ok(
    agy.includes("loginCommand: 'agy acp --login'"),
    'the login action must open the ACP terminal auth, not the PATH installer',
  );
  assert.ok(agy.includes("loginTitle: 'Antigravity CLI Login'"));
});

test('(d) the composer fallback mirror matches the backend mode list', () => {
  const hook = fs.readFileSync(
    path.join(REPO_ROOT, 'src/modules/chat-session/hooks/useChatProviderState.ts'),
    'utf8',
  );
  const fallback = /const FALLBACK_PERMISSION_MODES[^=]*=\s*\{([\s\S]*?)\n\};/.exec(hook)?.[1] ?? '';
  const agyLine = /agy:\s*\[([^\]]*)\]/.exec(fallback)?.[1] ?? '';
  const modes = [...agyLine.matchAll(/'([^']+)'/g)].map((match) => match[1]);

  assert.deepEqual(
    modes,
    providerCapabilitiesService.getProviderCapabilities('agy').permissionModes,
    'first paint must show the same modes the capability API reports',
  );
});
