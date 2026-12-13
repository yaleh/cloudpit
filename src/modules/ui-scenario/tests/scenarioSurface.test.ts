import assert from 'node:assert/strict';

import { render, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, test } from 'vitest';

import {
  attachScenarioSurface,
  detachScenarioSurface,
  isScenarioSurfaceRequested,
  scenarioWindow,
} from '@/modules/ui-scenario';
import { buildVoiceInputContextPack, readVoiceInputPackBuildCount } from '@/modules/chat';
import { QuayPanel } from '@/modules/quay';
import type { QuayPanelView } from '@/modules/quay';
import type { ScenarioSurface } from '@/modules/ui-scenario';
import type { QuayInFlightTask, QuaySnapshot } from '@/shared/types';

/**
 * The semantic surface's two criteria, read through the surface itself.
 *
 * AC1 reads the SAME declaration the In-flight tile draws: the view publishes its contract into
 * the surface's registry, and the test pins each `{uri,label,display}` triple literally — not by
 * calling the producer again, which would only prove the producer agrees with itself. The
 * utterance leg is the seam reading: `lastInputPack.text` must equal
 * `buildVoiceInputContextPack`'s output for the same inputs (byte for byte — that function is
 * what the real ASR upload calls with a recognised segment), and the builder's own counter must
 * advance by exactly one across the utterance, which is how 「the same seam」 is observed rather
 * than asserted by inspection.
 *
 * AC2 is the closed half of the two-lock gate: the runtime lock is the only lock this file can
 * flip (the other is `import.meta.env.DEV`, true under vitest and compiled out in production).
 */

const PROJECT_ID = 'project-1';
// The `quay://` project segment is the quay-fleet registry id the snapshot carries, not the
// Cloudpit id the panel is keyed by.
const FLEET_PROJECT_ID = 'claudecodeui';

const IN_FLIGHT: QuayInFlightTask[] = [
  {
    taskId: 'gap-wall-a',
    phase: 'implementing',
    startedAt: '2026-10-01T23:50:00.000Z',
    lastHeartbeat: '2026-10-02T00:00:00.000Z',
    workerPid: 1,
  },
  {
    taskId: 'gap-wall-b',
    phase: 'fan-in',
    startedAt: '2026-10-01T23:40:00.000Z',
    lastHeartbeat: '2026-10-02T00:00:00.000Z',
    workerPid: 1,
  },
];

const SNAPSHOT: QuaySnapshot = {
  projectId: PROJECT_ID,
  projectPath: '/workspace/project-1',
  fleetProjectId: FLEET_PROJECT_ID,
  generatedAt: '2026-10-02T00:00:00.000Z',
  cached: false,
  driver: { state: 'running', alive: true, running: true, lastRecordAt: '2026-10-01T23:59:00.000Z' },
  tasks: { total: 2, byStatus: { ready: 2 }, ready: 2, needsHuman: 0, done: 0, recent: [] },
  goals: { total: 0, achieved: 0, breakdown: { byStatus: {}, recent: [] } },
  adrs: { total: 0, recent: [] },
  configIssues: { total: 0, errors: 0 },
  tests: { current: null, recentRounds: [] },
  fanIn: { recent: [] },
  inFlight: IN_FLIGHT,
  dashboardUrl: null,
  warnings: [],
};

/**
 * The In-flight tile's declaration for {@link IN_FLIGHT}, written out rather than derived.
 *
 * The URIs are the project-segmented task form, the labels are the visible circled ordinals, and
 * `display` is what a spoken referent resolves against (「①」/「第二个」/「左上那个」). Pinning
 * these values is what lets the assertion below fail when the view starts declaring something
 * else — deriving them from `buildQuayInFlightContract` would follow the view wherever it went.
 */
const DECLARED_FOCUSABLES = [
  {
    uri: `quay://${FLEET_PROJECT_ID}/task/gap-wall-a`,
    label: '①',
    display: { status: 'implementing', color: 'blue', ordinal: 1, pos: { row: 1, column: 1 } },
  },
  {
    uri: `quay://${FLEET_PROJECT_ID}/task/gap-wall-b`,
    label: '②',
    display: { status: 'fan-in', color: 'violet', ordinal: 2, pos: { row: 2, column: 1 } },
  },
];

const LOADED_VIEW: QuayPanelView = { status: 'loaded', snapshot: SNAPSHOT };

/**
 * Renders the real panel — the product view that publishes the contract.
 *
 * `createElement` rather than JSX because this criterion's file is `.test.ts` (its path is fixed
 * by the task's read surface); the element it builds is the same one the app mounts.
 */
const renderPanel = () =>
  render(React.createElement(QuayPanel, { projectId: PROJECT_ID, view: LOADED_VIEW, onRefresh: () => {} }));

beforeEach(() => {
  detachScenarioSurface();
  window.localStorage.setItem('ui-scenario', 'on');
});

afterEach(() => {
  detachScenarioSurface();
  window.localStorage.removeItem('ui-scenario');
});

/** Waits until the panel's effect has published its contract into the surface's registry. */
const waitForPublished = async (): Promise<ScenarioSurface> => {
  let surface: ScenarioSurface | null = null;
  await waitFor(() => {
    surface = scenarioWindow().__cloudpitScenario ?? null;
    assert.notEqual(surface, null, 'the surface must be attached once the runtime lock is open');
    assert.equal(
      surface!.read().focusables.length,
      IN_FLIGHT.length,
      'the In-flight tile must have published its contract',
    );
  });
  return surface!;
};

test('AC1: read/drive address the view contract, and utter builds the real ASR input pack', async () => {
  assert.equal(attachScenarioSurface(), true);
  renderPanel();
  const surface = await waitForPublished();

  // ── the registry is the view's declaration, item for item ────────────────────────────────
  assert.deepEqual(surface.read().focusables, DECLARED_FOCUSABLES);
  assert.deepEqual(surface.read().views, [`quay://${FLEET_PROJECT_ID}/board`]);
  assert.equal(surface.read().activeView, `quay://${FLEET_PROJECT_ID}/board`);

  // ── focus by the label a person says ────────────────────────────────────────────────────
  surface.drive({ focus: '②' });
  assert.equal(surface.read().focus, DECLARED_FOCUSABLES[1].uri);
  assert.equal(surface.read().focusLabel, '②');
  assert.deepEqual(surface.read().history, [DECLARED_FOCUSABLES[1].uri]);

  // ── move the focus by one spatial step (the two rows are one column, so up is backwards) ──
  surface.drive({ move: 'up' });
  assert.equal(surface.read().focus, DECLARED_FOCUSABLES[0].uri, 'moving up must reach ①');

  // ── pin the focused object into the tray ────────────────────────────────────────────────
  surface.drive({ pin: true });
  assert.deepEqual(surface.read().tray, [DECLARED_FOCUSABLES[0].uri]);

  // ── utter: the same builder the real ASR path uses, and the seam's counter proves it ────
  const buildsBefore = readVoiceInputPackBuildCount();
  surface.drive({ utter: '把这个的第三条 AC 改宽' });
  const buildsAfter = readVoiceInputPackBuildCount();

  const pack = surface.read().lastInputPack;
  assert.notEqual(pack, null);
  assert.equal(pack!.focus, DECLARED_FOCUSABLES[0].uri, 'the pack resolves the current focus');
  assert.equal(pack!.focusLabel, '①');
  assert.equal(pack!.utterance, '把这个的第三条 AC 改宽');
  assert.deepEqual(pack!.tray, [DECLARED_FOCUSABLES[0].uri]);
  assert.deepEqual(pack!.visible, DECLARED_FOCUSABLES);

  // Byte-for-byte equal to what the real ASR output path builds for the same (empty) context.
  const realPathText = buildVoiceInputContextPack({
    messages: [],
    draftBefore: '',
    draftAfter: '',
    voiceSoFar: '',
  }).text;
  assert.equal(pack!.text, realPathText, 'the utterance must use the product builder, byte for byte');

  // The injected counter: exactly one build, i.e. this utterance walked the seam itself rather
  // than assembling a lookalike pack beside it.
  assert.equal(buildsAfter - buildsBefore, 1);
  assert.equal(pack!.seamBuilds, 1);
});

test('AC2: the surface does not exist while the runtime lock is closed', () => {
  // Outside the runtime lock the surface is not attached even by an explicit attach request.
  window.localStorage.removeItem('ui-scenario');
  detachScenarioSurface();

  assert.equal(isScenarioSurfaceRequested(), false);
  assert.equal(attachScenarioSurface(), false);
  assert.equal(scenarioWindow().__cloudpitScenario, undefined);
});

/**
 * The draft-rewrite slice of the same surface.
 *
 * The reading is the component's OWN declaration (`data-draft-rewrite-*` on the composer surface)
 * and the verbs are real DOM presses on the controls the composer draws — so a card reading that
 * proved only "the attribute exists" would not pass these cases. The fixture below is the shape
 * ChatComposer renders: the textarea, the ✦ surface after it, and the panel's two icon buttons.
 */
test('draft rewrite: the surface reads the declaration and presses the real controls', () => {
  assert.equal(attachScenarioSurface(), true);
  const surface = scenarioWindow().__cloudpitScenario!;

  const container = document.createElement('div');
  container.innerHTML = `
    <div class="chat-messages-pane"></div>
    <textarea data-slot="prompt-input-textarea"></textarea>
    <div data-slot="draft-rewrite" data-draft-rewrite-state="chip"
         data-draft-rewrite-available="true" data-draft-rewrite-candidate="">
      <button type="button" data-slot="draft-rewrite-chip">✦ Polish</button>
    </div>
    <div data-slot="draft-rewrite-panel">
      <div data-slot="draft-rewrite-candidate">candidate body</div>
      <button type="button" data-slot="draft-rewrite-retry">retry</button>
      <button type="button" data-slot="draft-rewrite-apply">apply</button>
    </div>`;
  document.body.appendChild(container);

  // ── the reading is the component's own declaration ──────────────────────────────────────
  const chipReading = surface.read().draftRewrite;
  assert.deepEqual(chipReading, { state: 'chip', available: true, candidate: '' });

  const root = container.querySelector('[data-slot="draft-rewrite"]') as HTMLElement;
  root.setAttribute('data-draft-rewrite-state', 'candidate');
  root.setAttribute('data-draft-rewrite-candidate', 'polished text');
  assert.deepEqual(surface.read().draftRewrite, {
    state: 'candidate',
    available: true,
    candidate: 'polished text',
  });

  // ── typing goes through the real input event ───────────────────────────────────────────
  const textarea = container.querySelector('[data-slot="prompt-input-textarea"]') as HTMLTextAreaElement;
  let inputEvents = 0;
  textarea.addEventListener('input', () => {
    inputEvents += 1;
  });
  surface.drive({ 'chat.type': 'a typed draft' });
  assert.equal(textarea.value, 'a typed draft');
  assert.equal(inputEvents, 1, 'the product change handler must see a real input event');
  assert.equal(surface.read().chat.composerText, 'a typed draft');
  assert.equal(surface.read().composerDisabled, false);

  // ── each verb presses exactly its own control ──────────────────────────────────────────
  let opens = 0;
  let collapses = 0;
  let applies = 0;
  let retries = 0;
  // The chip lives in the chip-only root; the panel is its own node, as ChatComposer renders it.
  const chip = root.querySelector('[data-slot="draft-rewrite-chip"]') as HTMLButtonElement;
  chip.addEventListener('click', () => {
    opens += 1;
  });
  const panel = container.querySelector('[data-slot="draft-rewrite-panel"]') as HTMLElement;
  panel.addEventListener('click', () => {
    collapses += 1;
  });
  // The real buttons stop propagation; without that, their press would also fold the panel.
  (container.querySelector('[data-slot="draft-rewrite-apply"]') as HTMLButtonElement)
    .addEventListener('click', (event) => {
      event.stopPropagation();
      applies += 1;
    });
  (container.querySelector('[data-slot="draft-rewrite-retry"]') as HTMLButtonElement)
    .addEventListener('click', (event) => {
      event.stopPropagation();
      retries += 1;
    });

  surface.drive({ 'draftRewrite.open': true });
  surface.drive({ 'draftRewrite.collapse': true });
  surface.drive({ 'draftRewrite.apply': true });
  surface.drive({ 'draftRewrite.retry': true });
  assert.deepEqual({ opens, collapses, applies, retries }, { opens: 1, collapses: 1, applies: 1, retries: 1 });

  // ── an absent surface is `absent`, never a fabricated chip ────────────────────────────
  root.remove();
  assert.equal(surface.read().draftRewrite.state, 'absent');
  container.remove();
});

/**
 * The new-session provider picker slice.
 *
 * The reading is the picker's OWN declaration (`data-model-group-provider` on each group heading,
 * `data-model-value` / `data-model-selected` on each row) and the verbs are real DOM presses on
 * the card that opens the picker and the row that selects it. The fixture below is the shape
 * `ProviderSelectionEmptyState` + `ModelGroupList` render: a DialogTrigger card, and cmdk groups
 * whose headings and rows carry the catalog's declaration.
 */
test('provider picker: the surface reads the drawn groups and presses the real card/row', async () => {
  assert.equal(attachScenarioSurface(), true);
  const surface = scenarioWindow().__cloudpitScenario!;

  // The card the product draws; pressing it mounts the picker (a portal in the app, a node here).
  const container = document.createElement('div');
  container.innerHTML = `
    <button type="button" data-testid="provider-selection-card">Claude · default</button>`;
  document.body.appendChild(container);
  const card = container.querySelector('[data-testid="provider-selection-card"]') as HTMLButtonElement;

  // The picker is absent until the card is pressed — the reading must not fabricate a group.
  assert.deepEqual(surface.read().providerGroups, []);
  assert.deepEqual(surface.read().providerGroupModels, {});
  assert.equal(surface.read().selectedProvider, null);
  assert.equal(surface.read().selectedModel, null);

  const picker = document.createElement('div');
  picker.innerHTML = `
    <div cmdk-group>
      <button type="button" data-model-group-provider="claude" aria-expanded="true">Claude</button>
      <div cmdk-group-items>
        <div data-model-value="default" data-model-selected="true">Default</div>
      </div>
    </div>
    <div cmdk-group>
      <button type="button" data-model-group-provider="codebuddy" aria-expanded="true">CodeBuddy</button>
      <div cmdk-group-items>
        <div data-model-value="hy4std" data-model-selected="false">Hy4</div>
        <div data-model-value="glm-5.4" data-model-selected="false">GLM-5.4</div>
      </div>
    </div>`;
  card.addEventListener('click', () => {
    document.body.appendChild(picker);
  });

  // ── opening presses the product's card, and `settle` waits for the drawn groups ─────────
  surface.drive({ 'providerPicker.open': true });
  await surface.settle();
  assert.deepEqual(surface.read().providerGroups, ['claude', 'codebuddy']);
  assert.deepEqual(surface.read().providerGroupModels.codebuddy, ['hy4std', 'glm-5.4']);
  assert.equal(surface.read().selectedProvider, 'claude');
  assert.equal(surface.read().selectedModel, 'default');

  // Selecting a row is the product's own close: the app unmounts the dialog on selection.
  const hy4std = picker.querySelector('[data-model-value="hy4std"]') as HTMLElement;
  hy4std.addEventListener('click', () => {
    for (const row of Array.from(picker.querySelectorAll('[data-model-selected]'))) {
      row.setAttribute('data-model-selected', row === hy4std ? 'true' : 'false');
    }
    picker.remove();
  });

  surface.drive({ 'providerPicker.select': { provider: 'codebuddy', model: 'hy4std' } });
  await surface.settle();
  // The dialog closed, so no groups are drawn; the read must say so rather than keep the old set.
  assert.deepEqual(surface.read().providerGroups, []);
  assert.equal(surface.read().selectedModel, null);

  // ── reopening reads the ticked row back from the picker's own marker ────────────────────
  surface.drive({ 'providerPicker.open': true });
  await surface.settle();
  assert.deepEqual(surface.read().providerGroups, ['claude', 'codebuddy']);
  assert.equal(surface.read().selectedProvider, 'codebuddy');
  assert.equal(surface.read().selectedModel, 'hy4std');

  picker.remove();
  container.remove();
});

/**
 * The new-session card's ready sentence.
 *
 * The reading is the sentence the component renders into `data-provider-ready-prompt`, and the
 * arms below are the two states that matter: a page in the new-session state (rendered, no
 * placeholder) and any other page (absent). A `present: true` on a plain page would be a
 * fabricated reading, which is why the fixture removes the marker rather than emptying its text.
 */
test('ready-prompt reading reports the rendered sentence, and absence on every other page', () => {
  assert.equal(attachScenarioSurface(), true);
  const surface = scenarioWindow().__cloudpitScenario!;

  // Nothing mounted: the reading is honestly absent rather than an empty sentence.
  assert.deepEqual(surface.read().readyPrompt, { present: false, text: '' });

  const paragraph = document.createElement('p');
  paragraph.setAttribute('data-provider-ready-prompt', 'true');
  paragraph.textContent = 'Ready to use CodeBuddy with hy4std. Start typing your message below.';
  document.body.appendChild(paragraph);

  assert.equal(surface.read().readyPrompt.present, true);
  assert.equal(
    surface.read().readyPrompt.text,
    'Ready to use CodeBuddy with hy4std. Start typing your message below.',
  );

  // The defect's own output: the template reached the reader because a variable was unsupplied.
  paragraph.textContent = 'Ready to use {{provider}} with v4.1flash. Start typing your message below.';
  assert.match(surface.read().readyPrompt.text, /\{\{provider\}\}/);

  paragraph.remove();
  assert.deepEqual(surface.read().readyPrompt, { present: false, text: '' });
});
