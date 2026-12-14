/**
 * agy — the capability row and the login command the UI reads.
 *
 * M2 measured the resident ACP path and M3 measured the permission bridge in a
 * real browser, but the capability row still advertised one permission mode and
 * `supportsPermissionRequests: false`, and the descriptor's login command was
 * `agy install` — a PATH/shell setup subcommand, not a login. This file pins the
 * declarations the implementation actually honours:
 *
 *   1. the row advertises the app-level `bypassPermissions` resident default
 *      plus the three modes `session/new` advertises (`acceptEdits`, `default`,
 *      `plan`, in app vocabulary);
 *   2. `supportsPermissionRequests` is true: the resident ACP driver places the
 *      measured `session/request_permission` on the shared approval ledger;
 *   3. the frontend descriptor's login command is the ACP terminal auth
 *      (`agy acp --login`) — `agy install` only configures environment paths;
 *   4. the composer's first-paint fallback mirror carries the same four modes,
 *      so the picker does not shrink until the capability request lands.
 *
 * The behavioural half — allow/deny/unattended in resident mode, the bypass
 * auto-allow and the session grant — lives in `agy-permission-bridge.test.ts`
 * and `agy-permission-mode.test.ts`, which this row's values depend on.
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

test('(a) agy advertises the bypass resident default plus the three ACP modes', () => {
  const row = providerCapabilitiesService.getProviderCapabilities('agy');

  assert.deepEqual(
    row.permissionModes,
    ['bypassPermissions', 'acceptEdits', 'default', 'plan'],
    'the row must advertise the resident default first, then the three ACP modes',
  );
  assert.equal(
    row.defaultPermissionMode,
    'bypassPermissions',
    'a resident process has nobody guaranteed to answer a card; the broker auto-allows it',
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
  assert.ok(
    agy.includes("alwaysAllowMode: 'scope'"),
    'the card offers the app session grant and the bypass quick exit, never a provider-side always option',
  );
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

/**
 * AC-507: the branch capability is offered, and the old native ACP
 * `session/fork` entry is experiment-only, not a product path.
 *
 * The real acceptance (`agy-fork-real-app-acceptance.test.ts`) is the reading
 * behind the flip; this cheap arm keeps the declaration and the code structure
 * honest without a model call.
 */
test('(e) agy offers the private-store branch and the native session/fork entry is experiment-only', () => {
  assert.equal(
    providerCapabilitiesService.getProviderCapabilities('agy').supportsSessionForking,
    true,
    'the AC-507 real acceptance flipped the user-visible branch on',
  );

  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(target);
    return /\.(ts|tsx)$/.test(entry.name) ? [target] : [];
  });
  const productFiles = [...walk(path.join(REPO_ROOT, 'server')), ...walk(path.join(REPO_ROOT, 'src'))];
  const editForkFile = 'server/modules/providers/list/agy/host/agy-edit-fork.service.ts';
  const importers = productFiles
    .filter((file) => !file.endsWith(editForkFile) && !file.includes(`${path.sep}tests${path.sep}`))
    .filter((file) => /(?:from\s*|import\()\s*['"][^'"]*agy-edit-fork\.service/.test(fs.readFileSync(file, 'utf8')));
  assert.deepEqual(importers, [], 'no product module may import the experiment-only native fork service');

  const editForkSource = fs.readFileSync(path.join(REPO_ROOT, editForkFile), 'utf8');
  assert.ok(editForkSource.includes('@experiment-only'), 'the native fork service must be marked experiment-only');

  const clientSource = fs.readFileSync(
    path.join(REPO_ROOT, 'server/modules/providers/list/agy/acp/agy-acp-client.ts'),
    'utf8',
  );
  const forkDoc = /\/\*\*[\s\S]*?async forkSession\(/.exec(clientSource)?.[0] ?? '';
  assert.ok(forkDoc.includes('@experiment-only'), 'AgyAcpClient.forkSession must be marked experiment-only');

  // The product branch row is written by the private-store fork; it does not
  // write the legacy `session_edit_fork_sources` projection.
  const sessionsService = fs.readFileSync(
    path.join(REPO_ROOT, 'server/modules/providers/services/sessions/sessions.service.ts'),
    'utf8',
  );
  const forkMethod = /async forkSessionById\([\s\S]*?\n  \},/.exec(sessionsService)?.[0] ?? '';
  assert.ok(forkMethod.includes('createForkedSession'), 'the fork method creates the app row');
  assert.ok(
    !forkMethod.includes('writeSessionEditForkSource'),
    'the new branch row must not write the legacy session_edit_fork_sources projection',
  );
});
