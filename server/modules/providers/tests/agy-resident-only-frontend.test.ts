/**
 * agy resident-only — the frontend half.
 *
 * The backend can say `lifecycleModes: ['resident']`, but the UI only stops
 * offering the per-run switch if it reads the capability response rather than
 * assuming residency implies a toggle. This criterion pins the three frontend
 * statements that make the A decision visible, by reading the shipped source:
 *
 *   1. `ProviderLifecycleDefault` carries a `supportsPerRun` bit, and
 *      `useProviderCapabilities` derives it from `lifecycleModes` (never from a
 *      provider id);
 *   2. `newSessionLifecycleController` offers the switch only when BOTH modes are
 *      supported, so agy's switch is hidden and cannot state per-run;
 *   3. the agy descriptor closes the resident Shell tab, and the endpoint panel
 *      no longer draws a custom-model editor.
 *
 * Static reading is deliberate here: the behavior is pinned by the vitest
 * criteria named in the task's ACs (`newSessionLifecycleController.test.ts`,
 * `agyCustomEndpointUi.test.tsx`, `workspaceTabsResponsive.test.tsx`); this file
 * is the provider-shaped cross-check that those pieces are wired to the
 * capability fields rather than to an agy branch.
 *
 * Supersession chain (2026-12-09): the per-run half of criterion AC-486 was
 * superseded by the A decision (`gap-agy-a-decision-resident-only`, deletion
 * commit 5340060c4), which removed the per-run headless runtime together with
 * its test file `server/modules/providers/tests/agy-perrun-frontend.test.ts`.
 * That deletion was the decision, not a regression: per-run is gone, not merely
 * renamed. The still-valid parts of AC-486's expect are carried by the
 * resident-only criteria in this file and by `agy-contract.test.ts` (the
 * headless `event=user` multi-turn fixture). Do not resurrect the deleted
 * `agy-perrun-frontend.test.ts` name; it would only go green by reviving a
 * mechanism the A decision removed.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-resident-only-frontend.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');

const read = (relative: string): string => fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8');

test('the lifecycle default carries a per-run support bit derived from lifecycleModes', () => {
  const types = read('src/shared/types/projectsSessions.ts');
  assert.match(
    types,
    /export type ProviderLifecycleDefault = \{[\s\S]*?supportsResident: boolean;[\s\S]*?supportsPerRun: boolean;/,
    'ProviderLifecycleDefault must state both modes, so a resident-only provider is representable',
  );

  const hook = read('src/shared/hooks/useProviderCapabilities.ts');
  assert.match(
    hook,
    /supportsPerRun: row\.lifecycleModes\?\.includes\('per-run'\) === true/,
    'the per-run bit is read from the capability response, not from a provider id',
  );
});

test('the new-session switch needs BOTH modes, so agy cannot offer a per-run override', () => {
  const controller = read('src/modules/chat/utils/newSessionLifecycleController.ts');
  assert.match(
    controller,
    /canToggle: mode !== null[\s\S]*?supportsResident === true[\s\S]*?supportsPerRun === true/,
    'a resident-only provider has nothing to switch to, so canToggle must require both modes',
  );
});

test('the agy descriptor closes the resident Shell tab and refuses custom model rows', () => {
  const constants = read('src/shared/constants.ts');
  const agy = /agy:\s*\{([\s\S]*?)\n  \},/.exec(
    constants.slice(constants.indexOf('export const PROVIDER_DESCRIPTORS')),
  )?.[1] ?? '';
  assert.notEqual(agy, '', 'PROVIDER_DESCRIPTORS must carry an agy row');
  assert.match(
    agy,
    /residentUiPolicy: \{ shell: 'closed', notice: 'shown' \}/,
    'the resident ACP process owns the conversation, so Shell must be closed',
  );
  assert.match(
    agy,
    /supportsCustomModels: false/,
    'the model library must not draw a custom-model form the server would refuse',
  );

  const panel = read('src/modules/model-library/ModelLibraryPanel.tsx');
  assert.match(
    panel,
    /descriptor\.supportsCustomModels && \(/,
    'the model library form is drawn from the provider descriptor, never a provider id',
  );
});

test('the custom endpoint panel no longer draws a custom-model editor', () => {
  const panel = read(
    'src/modules/settings/tabs/agents-settings/sections/content/AgyCustomEndpointContent.tsx',
  );
  for (const marker of [
    'data-agy-endpoint-add-model',
    'data-agy-endpoint-model-index',
    'updateCustomModel',
    'addCustomModel',
    'removeCustomModel',
  ]) {
    assert.equal(
      panel.includes(marker),
      false,
      `the agy endpoint panel must not offer a custom-model editor (found ${marker})`,
    );
  }
  // The route fields stay: modelProvider, baseUrl, modelName and the secret.
  const routeFields = {
    modelProvider: 'data-agy-endpoint-field="modelProvider"',
    baseUrl: 'data-agy-endpoint-field="baseUrl"',
    modelName: 'data-agy-endpoint-field="modelName"',
    secret: 'data-testid="agy-endpoint-secret"',
  };
  for (const [field, marker] of Object.entries(routeFields)) {
    assert.ok(panel.includes(marker), `the endpoint route field ${field} must remain editable`);
  }
});
