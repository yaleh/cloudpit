import assert from 'node:assert/strict';

import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import { ModelLibraryPanel } from '@/modules/model-library';
import type {
  CustomProviderModelInput,
  LLMProvider,
  ProviderModelActions,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/types';

/**
 * The copy entry of the model library: the form it pre-fills, the request it
 * submits, and what cancelling it leaves behind.
 *
 * The panel is rendered directly rather than through ModelsContent, because the
 * actions are a prop — so a submission is observable as the arguments of one
 * call, with no HTTP layer to stand in for. It is imported from this module's
 * barrel because chat, chat-support and settings all render it, and a feature
 * module imports another feature only through its `index.ts`.
 *
 * react-i18next is mocked with the shipped English copy instead of echoing keys,
 * so the pre-filled name is asserted as the user actually sees it and a key the
 * locale file is missing fails the test as a bare key rather than passing.
 */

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
    // `ns:path` overrides the namespace the hook was called with, and `{{name}}`
    // placeholders interpolate; anything unresolved stays the raw key on screen.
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

const SOURCE_CONFIG = {
  env: [
    { key: 'ANTHROPIC_BASE_URL', kind: 'value' as const, value: 'https://gw.example' },
    { key: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret' as const, isSet: true as const },
    { key: 'ANTHROPIC_API_KEY', kind: 'unset' as const },
  ],
};

const catalogWith = (options: ProviderModelsDefinition['OPTIONS']): ProviderModelsDefinition => ({
  OPTIONS: [{ value: 'builtin-one', label: 'Built-in One', isCustom: false }, ...options],
  DEFAULT: 'builtin-one',
});

const SOURCE: ProviderModelOption = {
  value: 'gw-model',
  label: 'Gateway Model',
  recordId: 7,
  isCustom: true,
  config: SOURCE_CONFIG,
};

type Actions = ProviderModelActions & {
  create: ReturnType<typeof vi.fn>;
  duplicate: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
};

const createActions = (): Actions => ({
  create: vi.fn(async () => {}),
  duplicate: vi.fn(async () => {}),
  update: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
} as unknown as Actions);

const renderPanel = (
  options: ProviderModelsDefinition['OPTIONS'],
  actions: Actions = createActions(),
  catalog: { provider?: LLMProvider; effortLevels?: string[] } = {},
) => {
  const provider = catalog.provider ?? 'claude';
  return {
    actions,
    ...render(
      <ModelLibraryPanel
        initialProvider={provider}
        providerModelCatalog={{
          [provider]: {
            ...catalogWith(options),
            EFFORT_LEVELS: catalog.effortLevels ?? [],
          },
        }}
        actions={actions}
        hideProviderTabs
      />,
    ),
  };
};

const duplicateSource = (view: ReturnType<typeof render>, label = SOURCE.label) => (
  fireEvent.click(view.getByLabelText(`Duplicate ${label}`))
);

// `queryAll`: the empty-env states below assert on zero rows, which `getAll` reports as a failure.
const envRows = (view: ReturnType<typeof render>) => view.queryAllByTestId('model-env-row');

beforeEach(() => {
  vi.clearAllMocks();
});

test('the copy state pre-fills the name, a free id and the source env rows', async () => {
  const view = renderPanel([SOURCE]);
  duplicateSource(view);

  assert.equal((view.getByLabelText('Model name') as HTMLInputElement).value, 'Gateway Model (copy)');
  assert.equal((view.getByLabelText('Model ID') as HTMLInputElement).value, 'gw-model-copy');
  assert.equal(view.getByText('Copy custom model').textContent, 'Copy custom model');

  // The same rows the source holds, in the same order — including the secret,
  // which reads back as "already set" rather than as a value.
  const rows = envRows(view);
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((row) => (row.querySelector('input') as HTMLInputElement).value),
    ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'],
  );
  assert.equal(view.getAllByTestId('secret-set-badge').length, 1);
  assert.equal((view.getByLabelText('Secret value') as HTMLInputElement).value, '');
});

test('submitting the copy sends the rows the form holds, the blank secret without a value', async () => {
  const view = renderPanel([SOURCE]);
  duplicateSource(view);
  fireEvent.change(view.getByLabelText('Model ID'), { target: { value: 'gw-model-alt' } });

  await act(async () => {
    fireEvent.click(view.getByText('Create copy'));
  });

  assert.equal(view.actions.create.mock.calls.length, 0);
  const [provider, source, body] = view.actions.duplicate.mock.calls[0] as [
    LLMProvider,
    ProviderModelOption,
    CustomProviderModelInput,
  ];
  assert.equal(provider, 'claude');
  assert.equal(source.recordId, 7);
  assert.deepEqual(body, {
    model: 'Gateway Model (copy)',
    id: 'gw-model-alt',
    config: { env: [
      { key: 'ANTHROPIC_BASE_URL', kind: 'value', value: 'https://gw.example' },
      { key: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret' },
      { key: 'ANTHROPIC_API_KEY', kind: 'unset' },
    ] },
  });
  // `isSet` is a read-side flag; a request that carried it would be rejected.
  assert.equal(JSON.stringify(body).includes('isSet'), false);
  assert.equal(view.getByText('Gateway Model was copied to Gateway Model (copy).').textContent,
    'Gateway Model was copied to Gateway Model (copy).');
});

test('cancelling the copy clears the copy state and everything it pre-filled', async () => {
  const view = renderPanel([SOURCE]);
  duplicateSource(view);
  assert.equal(envRows(view).length, 3);

  fireEvent.click(view.getByLabelText('Cancel editing'));

  assert.equal((view.getByLabelText('Model name') as HTMLInputElement).value, '');
  assert.equal((view.getByLabelText('Model ID') as HTMLInputElement).value, '');
  assert.equal(envRows(view).length, 0);
  assert.equal(view.getByText('Add a custom model').textContent, 'Add a custom model');
  assert.equal(view.getByText('Add model').textContent, 'Add model');
  assert.equal(view.queryByText('Copy custom model'), null);

  // Back to a plain add: the submit must not reach the duplicate action.
  fireEvent.change(view.getByLabelText('Model name'), { target: { value: 'Fresh' } });
  fireEvent.change(view.getByLabelText('Model ID'), { target: { value: 'fresh' } });
  await act(async () => {
    fireEvent.click(view.getByText('Add model'));
  });
  assert.equal(view.actions.duplicate.mock.calls.length, 0);
  assert.equal(view.actions.create.mock.calls.length, 1);
});

test('the suggested id steps past ids that are already taken and stays within the limit', () => {
  const taken = renderPanel([
    SOURCE,
    { value: 'gw-model-copy', label: 'First Copy', recordId: 8, isCustom: true },
  ]);
  duplicateSource(taken);
  assert.equal((taken.getByLabelText('Model ID') as HTMLInputElement).value, 'gw-model-copy-2');
  // The form fields are addressed by `id`, so a second mounted panel would
  // answer for the first one's inputs.
  taken.unmount();

  // A source id already at the server's 200-character limit still yields a
  // sendable suggestion: the base is truncated rather than the suffix dropped.
  const longest = 'g'.repeat(200);
  const long = renderPanel([{ value: longest, label: 'Longest', recordId: 9, isCustom: true }]);
  duplicateSource(long, 'Longest');
  const suggested = (long.getByLabelText('Model ID') as HTMLInputElement).value;
  assert.equal(suggested.endsWith('-copy'), true);
  assert.equal(suggested.length, 200);
});

test('an id the catalog already holds is refused before the request leaves the panel', async () => {
  const view = renderPanel([SOURCE]);
  duplicateSource(view);
  // 'builtin-one' comes from the provider catalog, not from `provider_models`,
  // so only a panel that checks both sets can refuse it here.
  fireEvent.change(view.getByLabelText('Model ID'), { target: { value: 'builtin-one' } });

  await act(async () => {
    fireEvent.click(view.getByText('Create copy'));
  });

  assert.equal(view.actions.duplicate.mock.calls.length, 0);
  assert.equal(
    view.getByRole('alert').textContent,
    'A model with the ID builtin-one already exists. Choose another ID.',
  );
});

// ------------- reasoning effort on a custom model -------------

/** Claude's vocabulary as the server publishes it in the merged catalog. */
const CLAUDE_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** A custom model declaring two levels, stored out of provider order on purpose. */
const EFFORT_SOURCE: ProviderModelOption = {
  value: 'gw-effort',
  label: 'Gateway Effort',
  recordId: 11,
  isCustom: true,
  effort: { default: 'high', values: [{ value: 'high' }, { value: 'low' }] },
};

const effortButtons = (view: ReturnType<typeof render>): HTMLElement[] => (
  Array.from(view.getByTestId('model-effort-levels').querySelectorAll('[data-effort-level]'))
);

const selectedEffortLevels = (view: ReturnType<typeof render>): string[] => (
  effortButtons(view)
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.dataset.effortLevel as string)
);

test('the effort fieldset renders the provider vocabulary in order, and only when it declares one', () => {
  const claude = renderPanel([EFFORT_SOURCE], createActions(), { effortLevels: CLAUDE_EFFORT_LEVELS });
  assert.equal(claude.getByText('Reasoning levels').textContent, 'Reasoning levels');
  assert.deepEqual(
    effortButtons(claude).map((button) => button.dataset.effortLevel),
    CLAUDE_EFFORT_LEVELS,
    'the buttons are the catalog order, not the model declaration order',
  );
  claude.unmount();

  // Cursor's capability row has no effort vocabulary, so the server sends an
  // empty EFFORT_LEVELS and the panel must not invent a fieldset or the
  // Claude-only shortcut.
  const cursor = renderPanel(
    [{ value: 'cursor-custom', label: 'Cursor Custom', recordId: 12, isCustom: true }],
    createActions(),
    { provider: 'cursor', effortLevels: [] },
  );
  assert.equal(cursor.queryByTestId('model-effort-levels'), null);
  assert.equal(cursor.queryByText('Use Claude levels'), null);
});

test('a create request carries the selected levels in provider order', async () => {
  const view = renderPanel([EFFORT_SOURCE], createActions(), { effortLevels: CLAUDE_EFFORT_LEVELS });
  fireEvent.change(view.getByLabelText('Model name'), { target: { value: 'Picked Effort' } });
  fireEvent.change(view.getByLabelText('Model ID'), { target: { value: 'picked-effort' } });
  // Click out of provider order; the request must still be ordered low, high.
  fireEvent.click(view.getByRole('button', { name: 'high' }));
  fireEvent.click(view.getByRole('button', { name: 'low' }));

  await act(async () => {
    fireEvent.click(view.getByText('Add model'));
  });

  const [provider, body] = view.actions.create.mock.calls[0] as [LLMProvider, CustomProviderModelInput];
  assert.equal(provider, 'claude');
  assert.deepEqual(body, {
    model: 'Picked Effort',
    id: 'picked-effort',
    effort: { values: ['low', 'high'] },
  });
});

test('“Use Claude levels” selects every level the catalog declares, and the request carries all five', async () => {
  const view = renderPanel([EFFORT_SOURCE], createActions(), { effortLevels: CLAUDE_EFFORT_LEVELS });
  fireEvent.change(view.getByLabelText('Model name'), { target: { value: 'All Effort' } });
  fireEvent.change(view.getByLabelText('Model ID'), { target: { value: 'all-effort' } });

  fireEvent.click(view.getByText('Use Claude levels'));
  assert.deepEqual(selectedEffortLevels(view), CLAUDE_EFFORT_LEVELS);

  await act(async () => {
    fireEvent.click(view.getByText('Add model'));
  });

  const body = view.actions.create.mock.calls[0]?.[1] as CustomProviderModelInput;
  assert.deepEqual(body.effort, { values: CLAUDE_EFFORT_LEVELS });
});

test('editing keeps the stored default only while it is still selected', async () => {
  const view = renderPanel([EFFORT_SOURCE], createActions(), { effortLevels: CLAUDE_EFFORT_LEVELS });
  fireEvent.click(view.getByLabelText('Edit Gateway Effort'));
  // The stored declaration pre-selects high and low; the buttons are read in
  // provider order regardless of the stored order.
  assert.deepEqual(selectedEffortLevels(view), ['low', 'high']);
  // Add a level; the stored default ('high') is still selected, so it survives.
  fireEvent.click(view.getByRole('button', { name: 'xhigh' }));

  await act(async () => {
    fireEvent.click(view.getByText('Save changes'));
  });

  const [, source, body] = view.actions.update.mock.calls[0] as [
    LLMProvider,
    ProviderModelOption,
    CustomProviderModelInput,
  ];
  assert.equal(source.recordId, 11);
  assert.deepEqual(body.effort, {
    values: ['low', 'high', 'xhigh'],
    default: 'high',
  });
});

test('deselecting every level sends null, so the stored declaration is cleared', async () => {
  const view = renderPanel([EFFORT_SOURCE], createActions(), { effortLevels: CLAUDE_EFFORT_LEVELS });
  fireEvent.click(view.getByLabelText('Edit Gateway Effort'));
  fireEvent.click(view.getByRole('button', { name: 'high' }));
  fireEvent.click(view.getByRole('button', { name: 'low' }));
  assert.deepEqual(selectedEffortLevels(view), []);

  await act(async () => {
    fireEvent.click(view.getByText('Save changes'));
  });

  const body = view.actions.update.mock.calls[0]?.[2] as CustomProviderModelInput;
  assert.equal('effort' in body, true, 'the field must be sent explicitly: omitted would keep the stored declaration');
  assert.equal(body.effort, null);
});

test('a duplicate pre-selects the source effort and copies it into the create request', async () => {
  const view = renderPanel([EFFORT_SOURCE], createActions(), { effortLevels: CLAUDE_EFFORT_LEVELS });
  duplicateSource(view, EFFORT_SOURCE.label);
  assert.deepEqual(selectedEffortLevels(view), ['low', 'high']);
  fireEvent.change(view.getByLabelText('Model ID'), { target: { value: 'gw-effort-copy' } });

  await act(async () => {
    fireEvent.click(view.getByText('Create copy'));
  });

  const [, source, body] = view.actions.duplicate.mock.calls[0] as [
    LLMProvider,
    ProviderModelOption,
    CustomProviderModelInput,
  ];
  assert.equal(source.recordId, 11);
  // The copy carries the pre-selected levels in provider order. A duplicate
  // sends `{ values }` without `default`: the copy is a fresh entry whose
  // default is not chosen yet (Phase 2's recorded payload is this shape).
  assert.deepEqual(body.effort, {
    values: ['low', 'high'],
  });
});

test('a custom model row summarises the levels it declares', () => {
  const view = renderPanel([SOURCE, EFFORT_SOURCE], createActions(), { effortLevels: CLAUDE_EFFORT_LEVELS });
  assert.equal(
    view.getByTestId('model-effort-summary').textContent,
    'Reasoning: high · low',
  );
  // A model that declares no effort renders no summary line.
  assert.equal(view.queryAllByTestId('model-effort-summary').length, 1);
});
