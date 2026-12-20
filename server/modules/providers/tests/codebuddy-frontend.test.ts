/**
 * codebuddy provider M4 — the frontend capability surface.
 *
 * This criterion pins the two halves the UI reads and nothing else:
 *
 *   1. the backend capability row is the proposal §6 matrix, field by field
 *      (the seven `session/new` modes, `supportsImages:true`, the measured
 *      file-attachment reading, the deliberate false claims
 *      `supportsCustomModels` / `supportsEffort`, and the measured fork), and
 *      the lifecycle M2's resident driver made real;
 *   2. the frontend tables that must carry codebuddy for the provider to be
 *      selectable really carry it — `PROVIDER_ORDER`, the descriptor row, the
 *      logo table, the first-paint permission mirror, and every one of the 12
 *      locale packs.
 *
 * Static reading is deliberate for the frontend half: `src/shared/constants.ts`
 * imports React mark components and the project keeps server and client
 * compiler boundaries apart, so a server-side test may not import it. The
 * rendered behaviour (the custom-model form is absent for codebuddy, the logo
 * resolves, the descriptor drives it) is pinned separately by
 * `src/shared/tests/codebuddy-descriptor.test.tsx`, run by vitest.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-frontend.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';

import { type ReadyPromptChatPack, readReadyPrompt } from './helpers/ready-prompt-copy.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');

const read = (relative: string): string => fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8');

/** The seven modes `session/new` advertises, in the order it advertised them. */
const CODEBUDDY_PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'dontAsk',
  'bypassPermissions',
  'fullAccess',
] as const;

/**
 * The first-paint mirror's order. `bypassPermissions` leads because the mode
 * resolver falls back to the list's first entry until the capability matrix
 * loads, and a codebuddy resident must not open on the asking mode.
 */
const CODEBUDDY_FALLBACK_MODES = [
  'bypassPermissions',
  ...CODEBUDDY_PERMISSION_MODES.filter((mode) => mode !== 'bypassPermissions'),
] as const;

/** The proposal §6 matrix, transcribed. Any drift in either direction reds this. */
const EXPECTED_CAPABILITIES = {
  provider: 'codebuddy',
  permissionModes: [...CODEBUDDY_PERMISSION_MODES],
  defaultPermissionMode: 'bypassPermissions',
  residentPermissionMode: 'bypassPermissions',
  supportsImages: true,
  // Measured 2026-12-11: a `resource` block carried a real file's text into the
  // model; the driver builds it from `files`.
  supportsFiles: true,
  supportsAbort: true,
  supportsPermissionRequests: true,
  supportsTokenUsage: true,
  supportsEffort: false,
  // Empty exactly because `supportsEffort` is false: custom-model effort is refused.
  effortLevels: [],
  // The edit path is mounted (anchor + rewind + on-disk truncation); the
  // capability was false until that file rewrite was proven.
  supportsMessageEditing: true,
  supportsSessionForking: true,
  supportsCustomModels: false,
  lifecycleModes: ['resident'],
  defaultLifecycleMode: 'resident',
  multiplexedHost: false,
  residentFeatures: {
    interruptKeepsProcess: true,
    liveReconfigure: ['model', 'permissionMode'],
    unattendedTurns: false,
    // CB-E2 (2026-12-12, real 2.190.0): a second pid's session/load of the same
    // ACP session id replayed the conversation; the id is a stable address.
    addressable: true,
    inputWhileBusy: false,
    cancelQueuedInput: false,
    backgroundTasks: false,
    authoritativeLeases: false,
    // CB-E6: session/stop_task and session/task/cancel answer -32601.
    stopTask: false,
    remoteControl: false,
    // Agent Teams Phase 1: the 2.190.0 team protocol is consumed (measured
    // from the shipped AcpTeamBridge and reproduced by the committed fake).
    teamObservation: true,
    // Phase 2 (2.191.3, 2026-12-20): a teammate delivery after the lead turn
    // resolves leaves agentPhase idle, and the route opens one unattended run.
    teamUnattendedWake: true,
  },
};

test('(a) the capability row is the proposal §6 matrix, field by field', () => {
  const capabilities = providerCapabilitiesService.getProviderCapabilities('codebuddy');
  assert.deepEqual(capabilities, EXPECTED_CAPABILITIES);

  // The traps stated again as their own assertions, so a future reader cannot
  // "fix" the snapshot by editing a value they did not read the reason for.
  // `set_model` echoing an id is not acceptance; `thought_level` is a
  // declaration, not a measured reasoning-spend effect. Forking is the measured
  // per-run CLI branch (`CodebuddyProvider.fork`), not the resident ACP verb.
  assert.equal(capabilities.supportsCustomModels, false, 'set_model echoes arbitrary ids — echo is not acceptance');
  assert.equal(capabilities.supportsSessionForking, true, 'the no-p `--fork-session` verb writes a real new transcript');
  assert.equal(capabilities.supportsEffort, false, 'thought_level is declared; the A/B found no reproducible spend delta');
  assert.equal(capabilities.supportsFiles, true, 'a session/prompt resource block carried a real file into the model');
  assert.equal(capabilities.supportsImages, true, 'three independent image readings (proposal §2.1, §2.2, §6)');
});

test('(b) the permission picker cycles the seven advertised modes and defaults to bypass', () => {
  const capabilities = providerCapabilitiesService.getProviderCapabilities('codebuddy');

  assert.deepEqual(capabilities.permissionModes, [...CODEBUDDY_PERMISSION_MODES]);
  // The resident posture (Claude/Codex/agy pin the same): nobody is attached to
  // answer an approval in a process that outlives the page.
  assert.equal(capabilities.defaultPermissionMode, 'bypassPermissions');
  assert.ok(
    capabilities.permissionModes.includes(capabilities.defaultPermissionMode),
    'the default must be one of the modes the picker can cycle',
  );
  // Removing `plan` (or any other entry) changes this array and reds the test;
  // adding a mode without a measured enum would red it too.
  assert.equal(new Set(capabilities.permissionModes).size, 7, 'seven distinct modes');
});

test('(c) the first-paint mirror and the mode vocabulary carry the same seven modes', () => {
  const state = read('src/modules/chat-session/hooks/useChatProviderState.ts');
  const fallbackLine = state.match(/^\s*codebuddy:\s*\[([^\]]*)\],/m)?.[1];
  assert.ok(fallbackLine, 'FALLBACK_PERMISSION_MODES must declare a codebuddy row');
  const fallbackModes = [...fallbackLine.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(fallbackModes, [...CODEBUDDY_FALLBACK_MODES]);

  const types = read('src/shared/types/chatMessages.ts');
  for (const mode of CODEBUDDY_PERMISSION_MODES) {
    assert.match(
      types,
      new RegExp(`PermissionMode[^\\n]*'${mode}'`),
      `PermissionMode must include ${mode}`,
    );
  }

  const menu = read('src/modules/chat-composer/composer/menus/ComposerPermissionMenu.tsx');
  for (const mode of CODEBUDDY_PERMISSION_MODES) {
    assert.match(menu, new RegExp(`^  ${mode}: \\{`, 'm'), `MODE_APPEARANCE must style ${mode}`);
  }
});

test('(d) PROVIDER_ORDER, the descriptor and the logo table carry codebuddy', () => {
  const constants = read('src/shared/constants.ts');

  const order = constants.match(/export const PROVIDER_ORDER: readonly LLMProvider\[\] = \[([^\]]*)\];/)?.[1];
  assert.ok(order, 'PROVIDER_ORDER must be declared');
  const orderIds = [...order.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(orderIds, ['claude', 'codex', 'cursor', 'opencode', 'codebuddy', 'agy', 'dsh']);

  const descriptor = constants.match(/\n  codebuddy: \{([\s\S]*?)\n  \},/)?.[1];
  assert.ok(descriptor, 'PROVIDER_DESCRIPTORS must declare a codebuddy row');
  assert.match(descriptor, /displayName: 'CodeBuddy'/);
  assert.match(descriptor, /messageLabelKey: 'messageTypes\.codebuddy'/);
  assert.match(descriptor, /residentUiPolicy: \{ shell: 'closed', notice: 'shown' \}/);
  // Mirrors the server matrix: no form whose submit could only 409.
  assert.match(descriptor, /supportsCustomModels: false/);

  const logos = read('src/shared/ui/logos/providerLogos.ts');
  assert.match(logos, /codebuddy: CodebuddyLogo/);
  assert.ok(
    fs.existsSync(path.join(REPO_ROOT, 'src/shared/ui/logos/CodebuddyLogo.tsx')),
    'the logo component the table imports must exist',
  );
});

test('(e) all 12 locale packs carry the display name and the seven mode labels', () => {
  const locales = ['de', 'en', 'es', 'fr', 'id', 'it', 'ja', 'ko', 'ru', 'tr', 'zh-CN', 'zh-TW'];

  for (const locale of locales) {
    const chat = JSON.parse(
      read(`src/modules/i18n/locales/${locale}/chat.json`),
    ) as {
      messageTypes?: Record<string, unknown>;
      codex?: { modes?: Record<string, unknown> };
    } & ReadyPromptChatPack;

    assert.equal(
      chat.messageTypes?.codebuddy,
      'CodeBuddy',
      `${locale}: messageTypes.codebuddy must name the provider`,
    );
    // The old `readyPrompt.codebuddy` entry was one of seven near-identical map entries that
    // hard-coded the provider name; the template interpolates it now, so the reading is the token
    // set the call site satisfies plus the rendered sentence. `CodeBuddy` is the word
    // `messageTypes.codebuddy` carries in every pack, and it is what the empty state passes.
    readReadyPrompt(locale, chat, { providerName: 'CodeBuddy', model: 'v4.1flash' });

    const modes = chat.codex?.modes ?? {};
    for (const mode of CODEBUDDY_PERMISSION_MODES) {
      assert.equal(
        typeof modes[mode],
        'string',
        `${locale}: codex.modes.${mode} must be a label, not a raw key`,
      );
      assert.ok(String(modes[mode]).trim().length > 0, `${locale}: codex.modes.${mode} must not be empty`);
    }
  }
});
