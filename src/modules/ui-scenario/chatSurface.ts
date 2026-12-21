/**
 * The transcript and composer readings a chat scenario asserts.
 *
 * A chat scenario is about what a person SEES after an edit — which turns are still in
 * the conversation and which one the composer is about to resend — so the reading is the
 * rendered transcript itself, not a second copy of the message list. The rows are found by
 * the attributes the transcript already draws (`data-message-style` on every row), the body
 * text is the node the bubble renders its Markdown into, and the composer is the product's
 * own textarea slot. Nothing here is a test-only mirror that could disagree with the page.
 *
 * Editing is driven the way a person does it: find the user row whose visible text names the
 * turn, press that row's edit control, and let the product's own `onEditMessage` fill the
 * composer. The scenario then reads `composerText` — the value the next send would submit.
 */

/** One rendered turn: the row's role and the text a reader can see. */
export type ScenarioChatMessage = {
  /** `user`, `assistant`, or the row type the transcript drew (e.g. `tool`). */
  role: string;
  /** The row's rendered body text, whitespace-normalised. */
  text: string;
  /**
   * The row's stable transcript anchor id (`data-message-anchor-id`), or `null`
   * when the row carries none. A scenario uses it to prove the SAME messages
   * survive a retry/reload instead of matching on rendered copy.
   */
  anchorId: string | null;
};

/** The transcript + composer reading, taken from the rendered page. */
export type ScenarioChatReading = {
  /** Non-empty message rows in the order the transcript draws them. */
  messages: ScenarioChatMessage[];
  /**
   * The composer textarea's current value.
   *
   * `''` both when the composer holds nothing and when no composer is mounted. A scenario that
   * has just asked the page to edit a turn asserts a non-empty value, so the two cannot be
   * confused where it matters.
   */
  composerText: string;
};

/** The composer's ✦ draft-rewrite surface, read from the attributes it draws. */
export type ScenarioDraftRewriteReading = {
  /** `absent` when nothing is mounted; otherwise the panel/chip state the component declares. */
  state: 'absent' | 'chip' | 'loading' | 'candidate' | 'error';
  /** The shared reply-suggestions feature is on AND the draft is non-blank. */
  available: boolean;
  /** The candidate body exactly as drawn (empty when there is none). */
  candidate: string;
};

/** The transcript pane the rows live in; the same selector the scroll criteria use. */
const PANE_SELECTOR = '.chat-messages-pane';
/** The composer's textarea, named by the product's own slot rather than a placeholder. */
const COMPOSER_SELECTOR = '[data-slot="prompt-input-textarea"]';
/** Every transcript row carries this; its value is `user` or the message type. */
const ROW_SELECTOR = '[data-message-style]';
/** The user bubble's Markdown root — the timestamp and controls sit outside it. */
const USER_BODY_SELECTOR = '[dir="auto"]';
/** The assistant bubble's Markdown root. */
const ASSISTANT_BODY_SELECTOR = '.prose';

/** Collapses the whitespace Markdown rendering introduces, so a scenario matches one sentence. */
function normalise(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

/** The node whose text is the row's body, or the row itself when the shape is unknown. */
function bodyNode(row: Element, role: string): Element | null {
  if (role === 'user') {
    return row.querySelector(USER_BODY_SELECTOR) ?? row;
  }
  if (role === 'assistant') {
    return row.querySelector(ASSISTANT_BODY_SELECTOR) ?? row;
  }
  return row;
}

/**
 * Reads the transcript and composer as they are drawn now.
 *
 * Only non-empty rows are reported: a pending placeholder or a divider is not a turn, and a
 * count assertion over them would say less than it appears to. A page with no transcript pane
 * answers an empty reading rather than throwing, which is what lets a scenario assert the
 * conversation after navigating back to it.
 */
export function readChatReading(): ScenarioChatReading {
  if (typeof document === 'undefined') {
    return { messages: [], composerText: '' };
  }

  const pane = document.querySelector(PANE_SELECTOR);
  const messages: ScenarioChatMessage[] = [];
  if (pane instanceof HTMLElement) {
    for (const row of Array.from(pane.querySelectorAll(ROW_SELECTOR))) {
      const role = row.getAttribute('data-message-style') ?? '';
      const text = normalise(bodyNode(row, role)?.textContent);
      if (text !== '') {
        const anchor = row.closest('[data-message-anchor-id]');
        messages.push({
          role,
          text,
          anchorId: anchor?.getAttribute('data-message-anchor-id') ?? null,
        });
      }
    }
  }

  const composer = document.querySelector(COMPOSER_SELECTOR);
  const composerText = composer instanceof HTMLTextAreaElement ? composer.value : '';

  return { messages, composerText };
}

/** True when the composer textarea is present and disabled (a background job owns the session). */
export function readComposerDisabled(): boolean {
  if (typeof document === 'undefined') return false;
  const composer = document.querySelector(COMPOSER_SELECTOR);
  return composer instanceof HTMLTextAreaElement ? composer.disabled : false;
}

/** The reading when the surface is not mounted. */
const ABSENT_DRAFT_REWRITE: ScenarioDraftRewriteReading = {
  state: 'absent',
  available: false,
  candidate: '',
};

const DRAFT_REWRITE_SLOT = '[data-slot="draft-rewrite"]';
const DRAFT_REWRITE_CHIP = '[data-slot="draft-rewrite-chip"]';
const DRAFT_REWRITE_PANEL = '[data-slot="draft-rewrite-panel"]';
const DRAFT_REWRITE_APPLY = '[data-slot="draft-rewrite-apply"]';
const DRAFT_REWRITE_RETRY = '[data-slot="draft-rewrite-retry"]';

/**
 * Reads the draft-rewrite surface from the attributes the component itself declares.
 *
 * `state` is the component's own word for what it drew; `candidate` is the text in its body.
 * A page without the surface answers `absent` rather than a fabricated chip.
 */
export function readDraftRewriteReading(): ScenarioDraftRewriteReading {
  if (typeof document === 'undefined') {
    return ABSENT_DRAFT_REWRITE;
  }
  const root = document.querySelector(DRAFT_REWRITE_SLOT);
  if (!(root instanceof HTMLElement)) {
    return ABSENT_DRAFT_REWRITE;
  }
  const rawState = root.getAttribute('data-draft-rewrite-state');
  const state: ScenarioDraftRewriteReading['state'] = rawState === 'chip'
    || rawState === 'loading'
    || rawState === 'candidate'
    || rawState === 'error'
    ? rawState
    : 'absent';
  return {
    state,
    available: root.getAttribute('data-draft-rewrite-available') === 'true',
    candidate: root.getAttribute('data-draft-rewrite-candidate') ?? '',
  };
}

/** Presses the collapsed ✦ chip. */
export function openDraftRewrite(): boolean {
  if (typeof document === 'undefined') return false;
  const chip = document.querySelector(DRAFT_REWRITE_CHIP);
  if (!(chip instanceof HTMLButtonElement)) return false;
  chip.click();
  return true;
}

/**
 * Presses the panel's non-button area, which is the product's own "keep the original" gesture.
 * A selection is cleared first so the press reads as a dismissal rather than a text selection.
 */
export function collapseDraftRewrite(): boolean {
  if (typeof document === 'undefined') return false;
  const panel = document.querySelector(DRAFT_REWRITE_PANEL);
  if (!(panel instanceof HTMLElement)) return false;
  window.getSelection()?.removeAllRanges();
  panel.click();
  return true;
}

/** Presses the ✓ apply icon. */
export function applyDraftRewrite(): boolean {
  if (typeof document === 'undefined') return false;
  const button = document.querySelector(DRAFT_REWRITE_APPLY);
  if (!(button instanceof HTMLButtonElement) || button.disabled) return false;
  button.click();
  return true;
}

/** Presses the ↻ retry icon. */
export function retryDraftRewrite(): boolean {
  if (typeof document === 'undefined') return false;
  const button = document.querySelector(DRAFT_REWRITE_RETRY);
  if (!(button instanceof HTMLButtonElement) || button.disabled) return false;
  button.click();
  return true;
}

/**
 * Types a draft into the real textarea the way a person does: the native value setter plus an
 * `input` event, which is what React's controlled textarea listens to.
 */
export function typeDraft(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const textarea = document.querySelector(COMPOSER_SELECTOR);
  if (!(textarea instanceof HTMLTextAreaElement)) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  if (setter === undefined) return false;
  setter.call(textarea, text);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/**
 * Presses the edit control of the first user row whose visible text contains `text`.
 *
 * The control is the row's first button: the transcript renders "edit and resend" before the
 * copy affordance, and selecting by position keeps the verb working under any UI language —
 * the product's own `aria-label` is localised, the row's structure is not. A row without an
 * edit control is one the app does not offer to edit (no transcript anchor), which is an
 * honest `false` rather than a simulated edit the product never performed.
 */
export function startEditingMessage(text: string): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  const pane = document.querySelector(PANE_SELECTOR);
  if (!(pane instanceof HTMLElement)) {
    return false;
  }
  const wanted = normalise(text);
  for (const row of Array.from(pane.querySelectorAll(`${ROW_SELECTOR}[data-message-style="user"]`))) {
    if (!normalise(bodyNode(row, 'user')?.textContent).includes(wanted)) {
      continue;
    }
    const button = row.querySelector('button');
    if (!(button instanceof HTMLButtonElement)) {
      return false;
    }
    button.click();
    return true;
  }
  return false;
}

/** The composer's own readings: the textarea's disabled state and the ✦ draft-rewrite surface. */
export type ScenarioComposerReading = {
  composerDisabled: boolean;
  draftRewrite: ScenarioDraftRewriteReading;
};

/** Both composer readings in one pass, so the scenario reading cannot drift from the surface. */
export function readComposerReading(): ScenarioComposerReading {
  return { composerDisabled: readComposerDisabled(), draftRewrite: readDraftRewriteReading() };
}

/**
 * The new-session provider picker's reading, taken from the attributes the picker already draws.
 *
 * WHY THESE ATTRIBUTES. The picker (`ProviderSelectionEmptyState` → `ModelGroupList`) renders one
 * group per assistant and marks the chosen row; the model catalog's own declaration is on those
 * nodes (`data-model-group-provider`, `data-model-value`, `data-model-selected`). Reading them is
 * what lets a scenario assert 「CodeBuddy 分组可见、hy4std 被选中」 without a test-only mirror: the
 * rows the assertion names are the rows a person clicks, and an empty catalog reads as an empty
 * list rather than a fabricated model.
 */
export type ScenarioProviderPickerReading = {
  /** The provider of every group the picker draws, in draw order. */
  providerGroups: string[];
  /** Each group's model ids, in draw order, keyed by provider. */
  providerGroupModels: Record<string, string[]>;
  /** The selected row's group provider, or `null` when nothing is ticked (or no picker is open). */
  selectedProvider: string | null;
  /** The selected row's model id, or `null`. */
  selectedModel: string | null;
};

/** The new-session card that opens the picker (the product's own DialogTrigger). */
const PROVIDER_PICKER_CARD = '[data-testid="provider-selection-card"]';
/** A group heading button; its value is the assistant's `LLMProvider`. */
const MODEL_GROUP_PROVIDER = '[data-model-group-provider]';
/** Every model row the picker draws; its value is the model id. */
const MODEL_ROW = '[data-model-value]';
/** The ticked row (the picker's own `data-model-selected` marker). */
const MODEL_SELECTED_ROW = '[data-model-value][data-model-selected="true"]';

/** The reading when no picker is open: every field is honestly empty. */
const EMPTY_PROVIDER_PICKER: ScenarioProviderPickerReading = {
  providerGroups: [],
  providerGroupModels: {},
  selectedProvider: null,
  selectedModel: null,
};

/** The picker's group container for one of its nodes, or `null` when it is not inside one. */
function pickerGroupOf(node: Element): Element | null {
  return node.closest('[cmdk-group]') ?? node.parentElement;
}

/**
 * Reads the picker's groups, their models, and the ticked row.
 *
 * A page with no picker open answers the empty reading; a group with no offers answers an empty
 * list, which is the honest "the catalog has not supplied this assistant" — never a fabricated
 * model id. `selectedProvider`/`selectedModel` come from the SAME row the picker marks selected,
 * so they describe what the picker actually shows rather than a value the runner remembered.
 */
export function readProviderPickerReading(): ScenarioProviderPickerReading {
  if (typeof document === 'undefined') {
    return { ...EMPTY_PROVIDER_PICKER, providerGroupModels: {} };
  }
  const headings = [...document.querySelectorAll(MODEL_GROUP_PROVIDER)];
  if (headings.length === 0) {
    return { ...EMPTY_PROVIDER_PICKER, providerGroupModels: {} };
  }
  const providerGroups: string[] = [];
  const providerGroupModels: Record<string, string[]> = {};
  for (const heading of headings) {
    const provider = heading.getAttribute('data-model-group-provider') ?? '';
    if (provider === '') {
      continue;
    }
    providerGroups.push(provider);
    const group = pickerGroupOf(heading);
    const models = group === null
      ? []
      : [...group.querySelectorAll(MODEL_ROW)].map(
        (row) => row.getAttribute('data-model-value') ?? '',
      );
    providerGroupModels[provider] = [...(providerGroupModels[provider] ?? []), ...models];
  }
  const selected = document.querySelector(MODEL_SELECTED_ROW);
  let selectedProvider: string | null = null;
  let selectedModel: string | null = null;
  if (selected !== null) {
    selectedModel = selected.getAttribute('data-model-value');
    const group = pickerGroupOf(selected);
    const heading = group === null ? null : group.querySelector(MODEL_GROUP_PROVIDER);
    selectedProvider = heading?.getAttribute('data-model-group-provider') ?? null;
  }
  return { providerGroups, providerGroupModels, selectedProvider, selectedModel };
}

/**
 * The new-session card's "ready to use" sentence, as the page actually renders it.
 *
 * WHY A SEPARATE READING. The sentence is the page's only interpolation of BOTH the provider's
 * name and its model, and i18next is configured with `escapeValue: false` — so a template whose
 * `{{provider}}` no call site supplies is rendered VERBATIM, not emptied. `text` is therefore
 * what a person reads: a run that asserts "no `{{` and both names present" fails on exactly that
 * defect, which a scenario reading only the picker's rows cannot see.
 */
export type ScenarioReadyPromptReading = {
  /** `true` when the new-session card drew the sentence (the page is in that state). */
  present: boolean;
  /** The sentence's rendered text, whitespace-normalised; `''` when it is not drawn. */
  text: string;
};

/** The new-session card's sentence, marked by the paragraph the component renders it into. */
const READY_PROMPT = '[data-provider-ready-prompt="true"]';

/**
 * Reads the ready sentence from the page.
 *
 * `present: false` is the honest answer for every other page (a session, the cockpit, settings), so
 * a scenario cannot mistake "the card is not drawn" for "the sentence is correctly interpolated".
 */
export function readReadyPromptReading(): ScenarioReadyPromptReading {
  if (typeof document === 'undefined') {
    return { present: false, text: '' };
  }
  const node = document.querySelector(READY_PROMPT);
  if (!(node instanceof HTMLElement)) {
    return { present: false, text: '' };
  }
  return { present: true, text: (node.textContent ?? '').replace(/\s+/g, ' ').trim() };
}

/**
 * Presses the new-session card, which is the product's own entry into the model picker.
 *
 * Returns `false` when the card is absent (the page is not on the new-session state), so a
 * scenario fails on a missing opener rather than pressing nothing and reading a stale page.
 */
export function openProviderPicker(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  const card = document.querySelector(PROVIDER_PICKER_CARD);
  if (!(card instanceof HTMLElement)) {
    return false;
  }
  card.click();
  return true;
}

/** The picker step a `drive` left for `settle` to finish (the dialog and the click are async). */
export type ProviderPickerPending =
  | { action: 'open' }
  | { action: 'select'; provider: string; model: string };

/** Escapes a value for an attribute selector; `CSS.escape` when the page has it. */
function escapeAttributeValue(value: string): string {
  const css = (globalThis as { CSS?: { escape?: (input: string) => string } }).CSS;
  return css?.escape !== undefined ? css.escape(value) : value.replace(/["\\]/g, '\\$&');
}

/** One task-boundary crossing, so a React commit the previous press scheduled can land. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Polls `predicate` until it is true or the budget runs out (a scenario failure, not a hang). */
async function waitForCondition(predicate: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return predicate();
}

/**
 * Completes the picker step a `drive` started.
 *
 * `providerPicker.open` presses the card synchronously; the dialog mounts in a portal a commit
 * later, so `settle` waits until the group headings are drawn. `providerPicker.select` waits for
 * the target row (the catalog may still be arriving, and a collapsed group has to be opened
 * first), presses it, and waits for the dialog to close — which is what makes the NEXT read see
 * the committed selection rather than a closing dialog.
 */
export async function settleProviderPickerStep(
  pending: ProviderPickerPending | null,
): Promise<void> {
  if (pending === null || typeof document === 'undefined') {
    return;
  }
  if (pending.action === 'open') {
    if (await waitForCondition(() => document.querySelector(MODEL_GROUP_PROVIDER) !== null)) {
      // The catalog is fetched after the page mounts and can still be in flight when the dialog
      // opens; the picker then draws its groups with a loading row. Waiting for the first model
      // row is what makes a read after `open` describe the drawn catalog rather than the spinner
      // — the catalog is set for every assistant in one commit, so one row means they all landed.
      await waitForCondition(() => document.querySelector(MODEL_ROW) !== null);
      // Bring the current selection into view, the scroll a person makes to see their choice
      // again. A checkpoint taken right after a reopen then shows the selected row's own group
      // (the list is long and otherwise starts at the first assistant).
      const selected = document.querySelector(MODEL_SELECTED_ROW);
      if (selected instanceof HTMLElement && typeof selected.scrollIntoView === 'function') {
        selected.scrollIntoView({ block: 'center' });
      }
      await nextTask();
    }
    return;
  }

  const providerValue = escapeAttributeValue(pending.provider);
  const modelValue = escapeAttributeValue(pending.model);
  let row: Element | null = null;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const heading = document.querySelector(`[data-model-group-provider="${providerValue}"]`);
    if (heading instanceof HTMLElement && heading.getAttribute('aria-expanded') === 'false') {
      heading.click();
      await nextTask();
    }
    const group = heading instanceof Element ? pickerGroupOf(heading) : null;
    const scope: ParentNode = group ?? document;
    row = scope.querySelector(`[data-model-value="${modelValue}"]`);
    if (row !== null) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (!(row instanceof HTMLElement)) {
    return;
  }
  row.click();
  // The selection closes the picker; wait for its groups to leave the DOM so the caller's read
  // reports the committed selection instead of the dialog mid-close.
  await waitForCondition(() => document.querySelector(MODEL_GROUP_PROVIDER) === null);
  await nextTask();
}

/** The steps that drive the composer's own DOM: the textarea and the ✦ surface. */
export type ComposerDriveStep =
  | { 'chat.type': string }
  | { 'draftRewrite.open': true }
  | { 'draftRewrite.collapse': true }
  | { 'draftRewrite.apply': true }
  | { 'draftRewrite.retry': true };

/** True when a scenario step belongs to the composer slice. */
export function isComposerStep(step: object): step is ComposerDriveStep {
  return 'chat.type' in step || 'draftRewrite.open' in step || 'draftRewrite.collapse' in step
    || 'draftRewrite.apply' in step || 'draftRewrite.retry' in step;
}

/**
 * Drives one composer step and returns the action name the timing record reports.
 *
 * Typing goes through the real textarea's React input path so the composer's own change handler
 * (voice-range remap, candidate invalidation) runs; the ✦ verbs press the product's own controls.
 */
export function driveComposerStep(step: ComposerDriveStep): string {
  if ('chat.type' in step) {
    typeDraft(step['chat.type']);
    return 'chat.type';
  }
  if ('draftRewrite.open' in step) {
    openDraftRewrite();
    return 'draftRewrite.open';
  }
  if ('draftRewrite.collapse' in step) {
    collapseDraftRewrite();
    return 'draftRewrite.collapse';
  }
  if ('draftRewrite.apply' in step) {
    applyDraftRewrite();
    return 'draftRewrite.apply';
  }
  retryDraftRewrite();
  return 'draftRewrite.retry';
}
