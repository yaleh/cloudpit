import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import { ChatComposer } from '@/modules/chat-composer';
import { buildSuggestionChips } from '@/modules/chat-support';
import enChat from '@/modules/i18n/locales/en/chat.json';
import zhChat from '@/modules/i18n/locales/zh-CN/chat.json';
import { resetChatDrafts } from '@/shared/api/chatDrafts';
import type { ComposerChipStrip } from '@/shared/types';

/**
 * A live transcript selection must no longer be drawn inside the composer.
 *
 * This file used to pin the inline quote-chip mode: the mirror layer became the
 * visible text layer and the box grew a line while a selection existed. That mode
 * is gone — the transcript's floating action owns the selection now — so the same
 * fixtures assert its absence instead: no chip, no placeholder, no transparent
 * textarea, and no empty-box strip switched on by the quoted chip alone.
 *
 * The quoted chip may still be PRESENT in `chipStrip.chips`; what matters is that
 * the composer does not draw it. That keeps the single acceptance entry available
 * to the transcript action without letting a selection resize the box.
 */

// The listen's state is read by the composer to decide whether a dictation owns
// the box; the mock keeps it mutable so a case can put a listen in progress.
const voiceMock = vi.hoisted(() => ({ state: 'idle' as string }));

vi.mock('@/shared/api', () => {
  const okJson = (data: unknown) => Promise.resolve({ ok: true, json: async () => data });
  return {
    api: {
      user: {
        drafts: () => okJson({ success: true, drafts: [] }),
        saveDraft: () => okJson({ success: true }),
        deleteDraft: () => okJson({ success: true }),
        preferences: () => okJson({ success: true, preferences: {} }),
        savePreferences: () => okJson({ success: true, preferences: {} }),
      },
      commands: { list: () => okJson({ success: true, commands: [] }) },
      files: { search: () => okJson({ success: true, files: [] }) },
      providers: {
        createSession: () => okJson({
          success: true,
          data: { sessionId: 'created-session', sessionName: 'created' },
        }),
        setSessionLifecycleMode: () => okJson({ success: true }),
        skills: () => okJson({ success: true, data: { skills: [] } }),
      },
    },
  };
});

vi.mock('@/modules/chat-support/hooks/useVoiceAvailable', () => ({ useVoiceAvailable: () => true }));

vi.mock('@/shared/voice/voiceDebug', () => ({
  isVoiceDebugEnabled: () => false,
  isVoiceTrimEnabled: () => false,
  isVoiceVadEnabled: () => true,
  voiceDebugFlushSilenceSec: () => undefined,
}));

vi.mock('@/modules/chat-voice/hooks/useVoiceInput', () => ({
  useVoiceInput: () => ({
    state: voiceMock.state,
    inFlight: false,
    toggle: () => undefined,
    stop: () => undefined,
    transcribeFile: () => undefined,
    clipSlot: null,
    clipPlayState: { original: 'idle', trimmed: 'idle' },
    toggleClipPlayback: () => undefined,
    writeSentLabels: () => undefined,
  }),
}));

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: enChat } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

const QUOTED = '选中的原文';

const composerBaseProps = (): Record<string, unknown> => ({
  pendingPermissionRequests: [],
  handlePermissionDecision: () => undefined,
  handleGrantToolPermission: () => ({ success: true }),
  activity: null,
  isLoading: false,
  onAbortSession: () => undefined,
  permissionMode: 'default',
  availablePermissionModes: ['default'],
  onSelectPermissionMode: () => undefined,
  providerLabel: 'Claude',
  effort: 'medium',
  availableEffortOptions: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
  onSelectEffort: () => undefined,
  model: 'test-model',
  availableModelOptions: [{ value: 'test-model', label: 'test-model' }],
  onSelectModel: () => undefined,
  modelsLoading: false,
  tokenBudget: null,
  onShowTokenUsage: vi.fn(),
  slashCommandsCount: 0,
  onToggleCommandMenu: vi.fn(),
  hasInput: false,
  onClearInput: () => undefined,
  onSubmit: vi.fn(),
  isDragActive: false,
  queuedDraft: null,
  isEditingSentMessage: false,
  onCancelEditMessage: () => undefined,
  scheduledMessages: [],
  onScheduleMessage: vi.fn(),
  onCancelScheduledMessage: () => undefined,
  onEditQueuedDraft: () => undefined,
  onDeleteQueuedDraft: () => undefined,
  attachedFiles: [],
  onRemoveAttachment: () => undefined,
  fileErrors: new Map<string, string>(),
  showFileDropdown: false,
  filteredFiles: [],
  selectedFileIndex: 0,
  onSelectFile: () => undefined,
  filteredCommands: [],
  selectedCommandIndex: 0,
  onCommandSelect: () => undefined,
  onCloseCommandMenu: () => undefined,
  isCommandMenuOpen: false,
  frequentCommands: [],
  getRootProps: () => ({}),
  getInputProps: () => ({}),
  openAttachmentPicker: () => undefined,
  inputHighlightRef: { current: null },
  renderInputWithMentions: (text: string) => text,
  textareaRef: { current: null },
  input: '',
  onVoiceTranscript: () => undefined,
  scope: 'session-a',
  projectId: null,
  isActive: true,
  onInputChange: () => undefined,
  onTextareaClick: () => undefined,
  onTextareaKeyDown: () => undefined,
  onTextareaPaste: () => undefined,
  onTextareaScrollSync: () => undefined,
  onTextareaInput: () => undefined,
  placeholder: 'Ask anything',
  isTextareaExpanded: false,
  chipStrip: baseChipStrip(),
});

function baseChipStrip(overrides: Partial<ComposerChipStrip> = {}): ComposerChipStrip {
  return {
    visible: true,
    selectedIndex: null,
    listId: 'suggestion-list',
    chips: [],
    onAccept: () => undefined,
    suggestionsEnabled: true,
    suggestionsLoading: false,
    onRequestSuggestions: () => undefined,
    expansionChips: [],
    onAcceptExpansionChip: () => undefined,
    ...overrides,
  };
}

const quotedStrip = (overrides: Partial<ComposerChipStrip> = {}): ComposerChipStrip => baseChipStrip({
  chips: buildSuggestionChips({ quotedText: QUOTED }),
  ...overrides,
});

type Overrides = Record<string, unknown>;

const renderComposer = (overrides: Overrides = {}) => render(React.createElement(
  ChatComposer,
  { ...composerBaseProps(), ...overrides } as unknown as React.ComponentProps<typeof ChatComposer>,
));

const textareaOf = (view: ReturnType<typeof render>): HTMLTextAreaElement => {
  const textarea = view.container.querySelector<HTMLTextAreaElement>('textarea');
  assert.ok(textarea, 'the composer must render a textarea');
  return textarea;
};

beforeEach(() => {
  localStorage.clear();
  resetChatDrafts();
  voiceMock.state = 'idle';
});

afterEach(() => {
  vi.restoreAllMocks();
  voiceMock.state = 'idle';
});

// ---------------------------------------------------------------------------
// The retired inline mode leaves no trace in the composer
// ---------------------------------------------------------------------------

describe('a quoted selection draws nothing in the composer', () => {
  it('draws no inline chip and no placeholder over a non-empty box', () => {
    const view = renderComposer({ input: '前面后面', chipStrip: quotedStrip() });

    assert.equal(
      view.container.querySelector('[data-slot="inline-quote-chip"]') === null,
      true,
      'the inline quote chip path is retired',
    );
    assert.equal(
      view.container.querySelector('[data-slot="inline-quote-chip-spacer"]') === null,
      true,
      'the mirror carries no chip placeholder',
    );
    const textarea = textareaOf(view);
    assert.equal(textarea.getAttribute('data-inline-chip-mode'), null);
    assert.equal(textarea.style.getPropertyValue('color'), '', 'the textarea text is never hidden');

    const mirror = view.container.querySelector<HTMLElement>('div.chat-input-placeholder');
    assert.ok(mirror, 'the composer must render the mirror layer');
    assert.ok(mirror.className.includes('text-transparent'), 'the mirror stays invisible');
    assert.equal(mirror.className.includes('text-foreground'), false);
    assert.equal(mirror.closest('[aria-hidden="true"]') === null, false, 'the mirror stays aria-hidden');
  });

  it('does not switch an empty box into the shared-line strip for the quoted chip alone', () => {
    const view = renderComposer({ input: '', chipStrip: quotedStrip() });

    assert.equal(view.container.querySelector('[data-slot="inline-quote-chip"]') === null, true);
    // The quoted chip is still in the strip data (the acceptance entry reads it),
    // but it may not light up the drawn strip by itself: doing so changed the
    // textarea's rows and therefore its height. Before and after a selection the
    // box keeps the same default rows.
    assert.equal(view.queryByRole('listbox'), null, 'a selection alone draws no composer strip');
    const textarea = textareaOf(view);
    assert.equal(textarea.getAttribute('rows'), null, 'the default row count is untouched');
    assert.equal(textarea.getAttribute('data-inline-chip-mode'), null);
  });

  it('keeps the non-quoted suggestion sources on an empty box', () => {
    const view = renderComposer({
      input: '',
      chipStrip: quotedStrip({
        chips: buildSuggestionChips({ quotedText: QUOTED, habitChips: ['检查进展'] }),
      }),
    });

    const listbox = view.getByRole('listbox');
    assert.ok(listbox, 'the empty-box strip still serves the other sources');
    const sources = Array.from(view.container.querySelectorAll('[role="option"]'))
      .map((option) => option.getAttribute('data-chip-source'));
    assert.ok(sources.includes('habit'), `the habit chip still draws; sources read ${String(sources)}`);
    assert.equal(view.container.querySelector('[data-slot="inline-quote-chip"]') === null, true);
  });

  it('leaves no mode trace when the selection goes away', () => {
    const view = renderComposer({ input: '前面后面', chipStrip: quotedStrip() });
    assert.equal(view.container.querySelector('[data-slot="inline-quote-chip"]') === null, true);

    view.rerender(React.createElement(ChatComposer, {
      ...composerBaseProps(),
      input: '前面后面',
      chipStrip: baseChipStrip({ visible: false, chips: [] }),
    } as unknown as React.ComponentProps<typeof ChatComposer>));

    const textarea = textareaOf(view);
    assert.equal(textarea.getAttribute('data-inline-chip-mode'), null);
    assert.equal(textarea.style.getPropertyValue('color'), '');
    assert.equal(view.container.querySelector('[data-slot="inline-quote-chip-spacer"]') === null, true);
  });
});

// ---------------------------------------------------------------------------
// The retired path added no locale key, and must not grow one now
// ---------------------------------------------------------------------------

describe('locale key sets', () => {
  /** Every leaf path in a locale object, sorted — one locale's complete key set. */
  const keyPaths = (value: unknown, prefix = ''): string[] => {
    if (value === null || typeof value !== 'object') {
      return [prefix];
    }
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => (
      keyPaths(child, prefix ? `${prefix}.${key}` : key)
    ));
  };
  const digestOf = (value: unknown): string => createHash('sha256')
    .update(keyPaths(value).sort().join('\n'))
    .digest('hex');
  // Digests taken from the locale files after the selection-aware suggest
  // highlight added `input.suggestions.suggestForSelection` to every locale. The
  // transcript action REUSES that key; retiring the inline chip must not add a
  // key either. Re-measured 2026-11-18 when the failure notice deliberately added
  // the `input.suggestions.failure` block to every locale (task
  // gap-reply-suggestions-failure-reading-and-inline-notice). Re-measured again
  // 2026-11-21 for the composer's `input.draftRewrite` block (task
  // gap-composer-draft-rewrite-shared-suggestion-runtime). Re-measured again
  // 2026-11-22 when the silent-failure follow-up added the formal
  // `input.suggestions.suggestFailed` key (task
  // gap-reply-suggestions-composer-failure-silent-degrade): the pin still catches
  // any later accidental add.
  // Re-measured again on 2026-12-08 when the agy (Antigravity) provider
  // registered its `messageTypes.agy` label in every locale (task
  // agy-provider-m1-read-facets); the pin still catches any later accidental add.
  // Re-measured again on 2026-12-09 when the agy composer cross-profile rebind
  // added the `composer.serviceProfileRebind` block to every locale (task
  // gap-agy-composer-service-profile-rebind); the pin still catches any later
  // accidental add.
  // Re-measured again on 2026-12-09 when the composer model-selection gate and
  // failed-send row added their keys to every locale (task
  // gap-composer-model-selection-send-race-and-error-visibility).
  // Re-measured again on 2026-12-09 when the resident send-address copy strings
  // were added to English and Simplified Chinese (task gap-agy-resident-address-copy).
  // Re-measured again on 2026-12-10 when the input-outline readiness lifecycle
  // added the `inputOutline.loading/error/retry/indexing/pending` block to every
  // locale (task gap-input-outline-readiness-address-lifecycle).
  // Re-measured again on 2026-12-10 when the codebuddy provider registered its
  // `messageTypes.codebuddy`, permission-mode labels and ready prompt in every
  // locale (task codebuddy-provider-m4-frontend-capabilities).
  // Re-measured again on 2026-12-10 when the dsh provider registered its
  // `messageTypes.dsh` and ready prompt in every locale (task
  // dsh-provider-m3-frontend-capabilities).
  // Re-measured again on 2026-12-12 when the no-rewind fallback added
  // `message.editAsNew` and the `composer.editAsNew` block to English and both
  // Chinese locales (task chat-edit-as-new-fallback).
  // Re-measured again on 2026-12-12 when the agy permission-bypass task added
  // the provider-specific `agy.modes.*` / `agy.descriptions.*` block to all 12
  // locales (task agy-permission-bypass-session-grant): the composer's
  // permission menu now prefers the provider's own copy, and the exact key set
  // is still pinned here so a later accidental add reds this criterion.
  // Re-measured again on 2026-12-12 when the unified session-address surface added
  // the shared `resident.statusBar.address*` copy/unavailable strings and the
  // `resident.diagnostics.*` identifiers block to every locale (task
  // gap-unified-session-address-surface); the pin still catches any later
  // accidental add.
  // Re-measured again on 2026-12-12 when the older-history bar replaced the
  // legacy last-N / scroll-to-load copy with `showEarlier` / `showAll` in every
  // locale (task gap-older-history-bar-unification); the pin still catches any
  // later accidental add.
  // Re-measured again on 2026-12-12 for develop commit 21dfd2e31 (fix(i18n):
  // stop the ready sentence leaking {{provider}}), which collapsed the
  // `providerSelection.readyPrompt` provider map into one leaf template in all
  // 12 locales; that commit pinned the token contract but did not re-measure
  // this key-set digest, so develop itself redded here. The value changes only
  // because the map's eight sub-keys became one leaf — no new block was added.
  // These two changes were merged on the older-history branch, so the digests
  // below are re-measured against the merged locale files (the union of both
  // key-set changes), not either side's pre-merge reading.
  // Re-measured again on 2026-12-15 when the Model Library effort-declaration UI
  // added the `modelLibrary.effortLevels/effortLevelsHint/effortSummary/
  // useClaudeLevels` block to every locale (task
  // custom-claude-model-effort-phase2-model-library); the pin still catches any
  // later accidental add.
  // Re-measured again on 2026-12-15 when the older-page retry/error state added
  // the bar's `olderPageError` / `olderPageErrorNoProgress` / `retry` copy to
  // every locale (task gap-older-page-retry-and-error-state); the pin still
  // catches any later accidental add.
  // Re-measured again on 2026-12-15 when the older-history progress reading moved
  // from the folded drawn-row count to the raw persisted-row count: every locale
  // added `session.messages.loadedOf` for the bar, while the completed-read notice
  // keeps the drawn-row `showingOf` copy (task
  // gap-older-history-progress-raw-row-units). The pin still catches an accidental add.
  // Re-measured again on 2026-12-18 when the running Bash row's expand gate was
  // decoupled from output: the expanded empty-output body added `misc.noOutput`
  // and `misc.waitingForOutput` to English and Simplified Chinese (task
  // gap-bash-running-row-expand-gated-on-output); the pin still catches any
  // later accidental add.
  // Re-measured again on 2026-12-19 when the pane-level older-history status
  // surface added `session.messages.olderPageErrorAll`, `showingHeld` and
  // `allShown` so a failure or a local reveal cannot reuse the network copy
  // (task gap-transcript-offscreen-history-status); the pin still catches any
  // later accidental add.
  // Re-measured again on 2026-12-21 when the transcript-source availability UI
  // added the `session.messages.sourceLoading/sourceMissing/sourceUnavailable/
  // sourceStale/sourcePartial` block to every locale (task
  // gap-transcript-source-availability-ui); the pin still catches any later
  // accidental add.
  const EN_KEY_SET_DIGEST = '5aaf12c72b893f8f6e69e644f2ca6cdb21baa105aedeaa63919719d90dd6fe38';
  const ZH_KEY_SET_DIGEST = 'daa70d6714e5d14f25ff6221fc2ca4ffe18c53183692abd6193656e1c5b98be0';
  it('keeps the en and zh-CN key sets unchanged', () => {
    assert.equal(digestOf(enChat), EN_KEY_SET_DIGEST, 'en key set unchanged');
    assert.equal(digestOf(zhChat), ZH_KEY_SET_DIGEST, 'zh-CN key set unchanged');
  });
});
