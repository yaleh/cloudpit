/**
 * dsh provider M3 — the frontend capability surface.
 *
 * This criterion pins the closed set the UI renders DSH from and nothing else:
 *
 *   1. the backend capability row is the DSH matrix, field by field (the
 *      measured `reasoning_effort` select, `resident`-only, `multiplexedHost`,
 *      the three deliberately-false image/file/custom-model claims and the
 *      `session/load`-absent fork claim);
 *   2. the frontend tables that must carry DSH for the provider to be
 *      selectable really carry it — the `LLMProvider` union, `PROVIDER_ORDER`,
 *      the descriptor row, the logo table, the MCP scope/transport tables, the
 *      permission-preference key and the model/effort fallbacks;
 *   3. every one of the 12 locale packs carries the new strings;
 *   4. the unsupported ACP surfaces are ABSENT from the rendered controls and
 *      action surfaces: image/file upload resolves to `none`, the custom-model
 *      form is gated off, and message-editing/forking are read from the
 *      capability row rather than assumed.
 *
 * Static reading is deliberate for the frontend half: `src/shared/constants.ts`
 * imports React mark components and the project keeps server and client
 * compiler boundaries apart, so a server-side test may not import it. The
 * rendered behaviour is pinned separately by the vitest descriptors
 * (`src/shared/tests/codebuddy-descriptor.test.tsx` covers the shared harness);
 * this file is the provider-shaped cross-check that the pieces are wired to the
 * capability fields rather than to a DSH branch.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/dsh-frontend.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DSH_STATIC_EFFORT_VALUES,
  DSH_STATIC_MODEL_ID,
  DSH_STATIC_MODEL_LABEL,
} from '@/modules/providers/list/dsh/models.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';

import { type ReadyPromptChatPack, readReadyPrompt } from './helpers/ready-prompt-copy.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');

const read = (relative: string): string => fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8');

/** The 12 shipped locale packs. */
const LOCALES = ['de', 'en', 'es', 'fr', 'id', 'it', 'ja', 'ko', 'ru', 'tr', 'zh-CN', 'zh-TW'];

/** M0 measured no permission-mode vocabulary; the neutral default is the only mode. */
const DSH_PERMISSION_MODES = ['default'] as const;

/** The DSH matrix, transcribed. Any drift in either direction reds this. */
const EXPECTED_CAPABILITIES = {
  provider: 'dsh',
  permissionModes: [...DSH_PERMISSION_MODES],
  defaultPermissionMode: 'default',
  supportsImages: false,
  supportsFiles: false,
  supportsAbort: true,
  supportsPermissionRequests: true,
  supportsTokenUsage: false,
  supportsEffort: true,
  // The `reasoning_effort` select's measured values (proposal §3.1).
  effortLevels: ['off', 'low', 'high', 'max'],
  supportsMessageEditing: false,
  supportsSessionForking: false,
  supportsCustomModels: false,
  lifecycleModes: ['resident'],
  defaultLifecycleMode: 'resident',
  multiplexedHost: true,
  residentFeatures: {
    interruptKeepsProcess: true,
    liveReconfigure: ['model', 'effort'],
    unattendedTurns: true,
    addressable: false,
    inputWhileBusy: false,
    cancelQueuedInput: false,
    backgroundTasks: false,
    authoritativeLeases: false,
    remoteControl: false,
  },
};

/** Cuts one `export const NAME = { … };` object literal out of a source file. */
const recordBlock = (source: string, name: string): string => {
  const start = source.indexOf(`export const ${name}`);
  assert.notEqual(start, -1, `${name} must be declared`);
  const match = source.slice(start).match(/\{([\s\S]*?)\n\};/);
  assert.ok(match, `${name} must be an object literal`);
  return match[1];
};

/** Cuts the `dsh: { … },` row out of `PROVIDER_DESCRIPTORS`. */
const dshDescriptorRow = (source: string): string => {
  const table = source.slice(source.indexOf('export const PROVIDER_DESCRIPTORS'));
  const match = table.match(/\n {2}dsh: \{([\s\S]*?)\n {2}\},/);
  assert.ok(match, 'PROVIDER_DESCRIPTORS must carry a dsh row');
  return match[1];
};

test('(a) the capability row is the DSH matrix, field by field', () => {
  const capabilities = providerCapabilitiesService.getProviderCapabilities('dsh');
  assert.deepEqual(capabilities, EXPECTED_CAPABILITIES);

  // The traps stated again as their own assertions, so a future reader cannot
  // "fix" the snapshot by editing a value they did not read the reason for.
  // The three `false` claims are exactly the surfaces the UI must not draw.
  assert.equal(capabilities.supportsImages, false, 'initialize measured image:false');
  assert.equal(capabilities.supportsFiles, false, 'no embeddedContext/attachment block was measured');
  assert.equal(capabilities.supportsCustomModels, false, 'set_config_option selects only advertised values');
  assert.equal(capabilities.supportsSessionForking, false, 'ACP session/load was not registered');
  assert.equal(capabilities.supportsMessageEditing, false, 'no truncate-and-rerun path was measured');
  assert.equal(capabilities.supportsTokenUsage, false, 'no usage row was measured');
  // The measured positives.
  assert.equal(capabilities.supportsAbort, true, 'session/cancel is measured');
  assert.equal(capabilities.supportsPermissionRequests, true, 'M2b bridged permission requests (AC-496)');
  assert.equal(capabilities.supportsEffort, true, 'reasoning_effort is a measured select (proposal §3.1)');
  assert.equal(capabilities.multiplexedHost, true, 'one ACP process serves every conversation');
});

test('(b) the permission picker cycles only the neutral default', () => {
  const capabilities = providerCapabilitiesService.getProviderCapabilities('dsh');

  assert.deepEqual(capabilities.permissionModes, [...DSH_PERMISSION_MODES]);
  assert.equal(capabilities.defaultPermissionMode, 'default');
  assert.ok(
    capabilities.permissionModes.includes(capabilities.defaultPermissionMode),
    'the default must be one of the modes the picker can cycle',
  );
  assert.equal(capabilities.permissionModes.length, 1, 'no second mode was measured');

  const state = read('src/modules/chat-session/hooks/useChatProviderState.ts');
  const permissionMatrix = state.slice(state.indexOf('const FALLBACK_PERMISSION_MODES'));
  const fallback = permissionMatrix.match(/^\s*dsh:\s*\[([^\]]*)\],/m)?.[1];
  assert.ok(fallback, 'FALLBACK_PERMISSION_MODES must declare a dsh row');
  const fallbackModes = [...fallback.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(fallbackModes, [...DSH_PERMISSION_MODES], 'the first-paint mirror matches the matrix');
});

test('(c) the union, order, descriptor, logo and permission-preference tables carry dsh', () => {
  const providerModels = read('src/shared/types/providerModels.ts');
  assert.match(
    providerModels,
    /export type LLMProvider = [^;]*'dsh'[^;]*;/,
    'the frontend LLMProvider union must include dsh',
  );

  const constants = read('src/shared/constants.ts');

  const order = constants.match(/export const PROVIDER_ORDER: readonly LLMProvider\[\] = \[([^\]]*)\];/)?.[1];
  assert.ok(order, 'PROVIDER_ORDER must be declared');
  const orderIds = [...order.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(orderIds, ['claude', 'codex', 'cursor', 'opencode', 'codebuddy', 'agy', 'dsh']);

  const descriptor = dshDescriptorRow(constants);
  assert.match(descriptor, /displayName: 'DeepSeek'/);
  assert.match(descriptor, /vendorLabel: 'DeepSeek'/);
  assert.match(descriptor, /messageLabelKey: 'messageTypes\.dsh'/);
  assert.match(descriptor, /residentUiPolicy: \{ shell: 'closed', notice: 'shown' \}/, 'the ACP process owns the conversation');
  assert.match(descriptor, /supportsCustomModels: false/);
  assert.match(descriptor, /modelConfigKind: 'none'/);

  const logos = read('src/shared/ui/logos/providerLogos.ts');
  assert.match(logos, /dsh: DshLogo/);
  assert.ok(
    fs.existsSync(path.join(REPO_ROOT, 'src/shared/ui/logos/DshLogo.tsx')),
    'the logo component the table imports must exist',
  );
  assert.match(read('src/shared/ui/logos/DshLogo.tsx'), /aria-label="DeepSeek"/);

  assert.match(recordBlock(constants, 'PROVIDER_PERMISSION_PREFERENCE_KEYS'), /dsh: 'dshPermissions'/);
  assert.match(read('src/shared/settings/userSettings.ts'), /dshPermissions: 'dsh-settings'/);
});

test('(d) the MCP table offers only DSH’s user scope and stdio/http transports', () => {
  const constants = read('src/shared/constants.ts');

  assert.match(recordBlock(constants, 'MCP_PROVIDER_NAMES'), /dsh: 'DeepSeek'/);
  assert.match(recordBlock(constants, 'MCP_SUPPORTED_SCOPES'), /dsh: \['user'\]/);
  assert.match(recordBlock(constants, 'MCP_SUPPORTED_TRANSPORTS'), /dsh: \['stdio', 'http'\]/);
  assert.match(recordBlock(constants, 'MCP_SUPPORTS_WORKING_DIRECTORY'), /dsh: false/);

  // The MCP table reads the provider name and the scope/transport allowlists
  // from the shared tables rather than branching on a provider id.
  const modal = read('src/modules/mcp/McpServerFormModal.tsx');
  assert.match(modal, /MCP_PROVIDER_NAMES\[provider\]/);
  assert.match(modal, /MCP_SUPPORTED_SCOPES\[provider\]/);
  assert.match(modal, /MCP_SUPPORTED_TRANSPORTS\[provider\]/);
  assert.match(modal, /MCP_SUPPORTS_WORKING_DIRECTORY\[provider\]/);
});

test('(e) the model and effort pickers are sourced from the provider contract', () => {
  const state = read('src/modules/chat-session/hooks/useChatProviderState.ts');
  const fallbacks = read('src/modules/chat-session/hooks/providerFallbacks.ts');

  // The default model is the pinned ACP profile's model, and the effort values
  // are the measured `reasoning_effort` select — cross-checked against the
  // server facet so the mirror cannot drift from the runtime.
  assert.equal(DSH_STATIC_MODEL_ID, 'deepseek-v4-flash');
  assert.equal(DSH_STATIC_MODEL_LABEL, 'DeepSeek V4 Flash');
  assert.deepEqual([...DSH_STATIC_EFFORT_VALUES], ['off', 'low', 'high', 'max']);

  assert.match(fallbacks, /dsh: 'deepseek-v4-flash'/, 'FALLBACK_DEFAULT_MODEL.dsh is the pinned profile model');
  assert.match(
    fallbacks,
    /dsh: \['off', 'low', 'high', 'max'\]/,
    'FALLBACK_PROVIDER_EFFORT_VALUES.dsh is the measured reasoning_effort select',
  );
  assert.match(
    state,
    /const capabilitySupport = providerCapabilities\?\.\[targetProvider\]\?\.supportsEffort/,
    'effort visibility is read from the capability row, never a provider id',
  );
});

test('(f) unsupported ACP surfaces stay absent from the rendered controls and actions', () => {
  const state = read('src/modules/chat-session/hooks/useChatProviderState.ts');

  // Image/file upload is capability-driven; DSH's two `false` flags resolve to
  // `none`, so the composer draws no attachment affordance for it.
  assert.match(
    read('src/shared/utils/attachmentPolicy.ts'),
    /if \(capability\.supportsFiles\) \{\s*return 'all';\s*\}\s*return capability\.supportsImages \? 'images' : 'none';/,
  );
  assert.match(
    state,
    /const attachmentMode = resolveAttachmentMode\(providerCapabilities\?\.\[provider\]\);/,
    'the attachment mode is derived from the capability row',
  );

  // Message editing and forking are read from the capability row.
  assert.match(
    state,
    /const supportsMessageEditing = Boolean\(providerCapabilities\?\.\[provider\]\?\.supportsMessageEditing\);/,
  );
  assert.match(
    state,
    /const supportsSessionForking = Boolean\(providerCapabilities\?\.\[provider\]\?\.supportsSessionForking\);/,
  );

  // The model library draws its custom-model form only when the descriptor
  // permits custom rows (DSH says false).
  assert.match(
    read('src/modules/model-library/ModelLibraryPanel.tsx'),
    /descriptor\.supportsCustomModels && \(/,
    'the custom-model form is gated on the descriptor, never a provider id',
  );

  // No rendered surface branches on the DSH provider id.
  for (const file of [
    'src/modules/chat-composer/composer/menus/ComposerPermissionMenu.tsx',
    'src/modules/chat/transcript/ProviderSelectionEmptyState.tsx',
    'src/modules/model-library/ModelLibraryPanel.tsx',
    'src/modules/mcp/McpServerFormModal.tsx',
  ]) {
    assert.equal(
      read(file).includes("'dsh'"),
      false,
      `${file} must not branch on the dsh provider id`,
    );
  }
});

test('(g) all 12 locale packs carry the new DSH strings', () => {
  for (const locale of LOCALES) {
    const chat = JSON.parse(read(`src/modules/i18n/locales/${locale}/chat.json`)) as {
      messageTypes?: Record<string, unknown>;
    } & ReadyPromptChatPack;
    assert.equal(chat.messageTypes?.dsh, 'DeepSeek', `${locale}: messageTypes.dsh must name the provider`);
    // The old `readyPrompt.dsh` entry hard-coded the provider name into 12 translation files. The
    // template now interpolates it, so this reads the token set the call site must satisfy and
    // renders the sentence: both names appear and no `{{…}}` survives. `DeepSeek` is the word
    // `messageTypes.dsh` carries in every pack, and it is what the empty state passes.
    readReadyPrompt(locale, chat, { providerName: 'DeepSeek', model: 'deepseek-chat' });

    const settings = JSON.parse(read(`src/modules/i18n/locales/${locale}/settings.json`)) as {
      agents?: { account?: Record<string, { description?: unknown }> };
      mcpServers?: { description?: Record<string, unknown> };
    };
    const description = settings.agents?.account?.dsh?.description;
    assert.equal(typeof description, 'string', `${locale}: agents.account.dsh.description must be a label`);
    assert.ok(String(description).trim().length > 0, `${locale}: the account description must not be empty`);

    const mcpDescription = settings.mcpServers?.description?.dsh;
    assert.equal(typeof mcpDescription, 'string', `${locale}: mcpServers.description.dsh must be a label`);
    assert.ok(String(mcpDescription).trim().length > 0, `${locale}: the MCP description must not be empty`);
    assert.match(String(mcpDescription), /DeepSeek/, `${locale}: the MCP description must name DeepSeek`);
  }
});
