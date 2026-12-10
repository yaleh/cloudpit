/**
 * codebuddy — the frontend provider surface.
 *
 * Three statements this criterion pins, all through the shipped exports the
 * app itself renders (no local copies):
 *
 *   1. the descriptor row exists, resolves by id, and names the provider;
 *   2. the shared logo table resolves codebuddy to a mark with the CodeBuddy
 *      accessible name;
 *   3. the model library draws NO custom-model form for a provider whose
 *      descriptor says `supportsCustomModels:false` — with a positive control
 *      (claude, `true`) in the same harness, so the assertion cannot pass by
 *      the form never rendering at all.
 *
 * The locale key enumeration lives in the server criterion
 * (`server/modules/providers/tests/codebuddy-frontend.test.ts`), which reads
 * all 12 packs without needing the client transform.
 */
import assert from 'node:assert/strict';

import { cleanup, render } from '@testing-library/react';
import React from 'react';
import { afterEach, test, vi } from 'vitest';

import { ModelLibraryPanel } from '@/modules/model-library';
import { PROVIDER_DESCRIPTORS, PROVIDER_ORDER, resolveProviderDescriptor } from '@/shared/constants';
import { LLMProviderLogo } from '@/shared/ui';
import { resolveProviderLogo } from '@/shared/ui/logos/providerLogos';
import type {
  LLMProvider,
  ProviderModelActions,
  ProviderModelsDefinition,
} from '@/shared/types';

vi.mock('react-i18next', async (importOriginal) => {
  const [enCommon, enSettings, enChat] = await Promise.all([
    import('@/modules/i18n/locales/en/common.json'),
    import('@/modules/i18n/locales/en/settings.json'),
    import('@/modules/i18n/locales/en/chat.json'),
  ]);
  const tables: Record<string, unknown> = {
    common: enCommon.default,
    settings: enSettings.default,
    chat: enChat.default,
  };
  const resolve = (namespace: string, key: string, options?: Record<string, unknown>): string => {
    const [head, ...rest] = key.split(':');
    const scoped = rest.length > 0 ? head : namespace;
    const path = (rest.length > 0 ? rest.join(':') : key).split('.');
    let value: unknown = tables[scoped];
    for (const segment of path) {
      value = (value as Record<string, unknown> | undefined)?.[segment];
    }
    return typeof value === 'string'
      ? value.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? ''))
      : key;
  };
  return {
    ...(await importOriginal() as object),
    useTranslation: (namespace = 'common') => ({
      t: (key: string, options?: Record<string, unknown>) => resolve(namespace, key, options),
    }),
  };
});

const CATALOG: ProviderModelsDefinition = {
  OPTIONS: [
    { value: 'hy4std', label: 'Hy4', isCustom: false },
    { value: 'glm-5.4', label: 'GLM-5.4', isCustom: false },
  ],
  DEFAULT: 'hy4std',
};

const actions = {
  create: vi.fn(async () => {}),
  duplicate: vi.fn(async () => {}),
  update: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
} as unknown as ProviderModelActions;

afterEach(() => {
  cleanup();
});

test('(a) PROVIDER_ORDER and the descriptor table carry codebuddy', () => {
  assert.deepEqual([...PROVIDER_ORDER], ['claude', 'codex', 'cursor', 'opencode', 'codebuddy', 'agy', 'dsh']);

  const descriptor = PROVIDER_DESCRIPTORS.codebuddy;
  assert.equal(descriptor.displayName, 'CodeBuddy');
  assert.equal(descriptor.messageLabelKey, 'messageTypes.codebuddy');
  assert.equal(descriptor.residentShellClosed, true);
  assert.equal(descriptor.supportsCustomModels, false);
  assert.equal(descriptor.modelConfigKind, 'none');

  assert.equal(resolveProviderDescriptor('codebuddy'), descriptor, 'one row, no second copy');
  assert.equal(resolveProviderDescriptor('__unknown__'), undefined);
});

test('(b) the shared logo table resolves codebuddy to the CodeBuddy mark', () => {
  assert.ok(resolveProviderLogo('codebuddy'), 'codebuddy must have a logo row');

  const view = render(React.createElement(LLMProviderLogo, { provider: 'codebuddy' }));
  const image = view.getByRole('img', { name: 'CodeBuddy' });
  assert.ok(image instanceof SVGElement, 'the mark is an inline SVG');
  assert.equal(view.container.querySelectorAll('[role="img"]').length, 1, 'exactly one named mark');
});

test('(c) no custom-model form is drawn for a provider that declares none', () => {
  const coded = render(
    React.createElement(ModelLibraryPanel, {
      initialProvider: 'codebuddy' as LLMProvider,
      providerModelCatalog: { codebuddy: CATALOG },
      actions,
      hideProviderTabs: true,
    }),
  );

  // The measured runtime catalog is still listed — this is not a blank panel.
  assert.ok(coded.getByText('Hy4'), 'the built-in model from the runtime catalog is listed');
  assert.ok(coded.getByText('GLM-5.4'));
  // …but the form whose submit the server would answer 409 is absent.
  assert.equal(coded.queryByLabelText('Model ID'), null);
  assert.equal(coded.queryByText('Add a custom model'), null);

  cleanup();

  // Positive control: the same harness with a provider that DOES accept custom
  // rows draws the form, so the negative assertion above is not vacuous.
  const claude = render(
    React.createElement(ModelLibraryPanel, {
      initialProvider: 'claude' as LLMProvider,
      providerModelCatalog: { claude: CATALOG },
      actions,
      hideProviderTabs: true,
    }),
  );
  assert.ok(claude.getByLabelText('Model ID'), 'claude renders the custom-model form');
  assert.ok(claude.getByText('Add a custom model'));
});
