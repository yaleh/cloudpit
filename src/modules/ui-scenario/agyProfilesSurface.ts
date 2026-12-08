/**
 * Settings → Agents → agy → Models: the named service-profile panel's scenario reading and its
 * `agyProfile.*` drive verbs.
 *
 * WHY THIS IS A SIBLING FILE. The panel is one self-contained slice of the scenario surface: a
 * reading taken from the `data-agy-profile-*` attributes the panel already draws, and verbs that
 * press the same inputs and buttons a person presses. `scenarioSurface` imports it and nothing
 * else does — the same split as {@link ./codexProvidersSurface}.
 *
 * THE READING IS THE PANEL'S OWN DECLARATION. The root publishes its status and visible error
 * kind; every card publishes its id, kind, auth method, state and whether a secret is stored
 * (never the value); the settings path is the panel's own line. An absent attribute is `null`,
 * never a fabricated value.
 *
 * THE VERBS PRESS THE PRODUCT'S CONTROLS. A field is set through the prototype value setter and
 * its own `input`/`change` events (React's tracker would otherwise swallow a plain assignment),
 * and buttons through their own click. Nothing here writes an attribute.
 *
 * WHY A RENAME IS THE INTERESTING STEP. Editing a saved profile's id must not drop its "secret
 * stored" badge: the panel matches the stored row by the id the draft CAME from, so the badge
 * survives the edit that keeps that secret. That is a rendering rule, so it is asserted here
 * rather than in the backend criterion.
 */

/** One profile card's reading. Secret values never appear; only whether one is stored. */
export type ScenarioAgyProfileCard = {
  /** The id the card is showing (the draft's id, so an in-flight rename reads as typed). */
  id: string;
  /** `google-official`, `gateway` or `gemini-compatible`. */
  kind: string | null;
  /** `google-native`, `gemini-api-key` or `gateway-acp`. */
  auth: string | null;
  /** `native`, `configured`, `missing-secret` or `unconfigured`. */
  state: string | null;
  /** Whether a secret is stored for this profile. Never the secret itself. */
  secretSet: boolean;
  /** True for the migrated legacy Gemini-compatible endpoint (`false` otherwise). */
  legacy: boolean;
};

/** The service-profile panel's reading, projected for a scenario. */
export type ScenarioAgyProfilesReading = {
  /** True when the panel is mounted. */
  open: boolean;
  /** The panel's own status: `idle` / `loading` / `saving`, or `null` when unmounted. */
  status: string | null;
  /** The visible error kind (`load` / `save` / `conflict`), or `null`. */
  error: string | null;
  /** The settings file the panel names, or `null` before its first reading. */
  path: string | null;
  /** The implicit Google Official profile, or `null` when the reading has not arrived. */
  official: ScenarioAgyProfileCard | null;
  /** The editable (saved and new) profiles, in draw order. */
  rows: ScenarioAgyProfileCard[];
  /** True when the panel says it holds no editable profile at all. */
  empty: boolean;
};

const ROOT = '[data-agy-profiles]';
const CARD = '[data-agy-profile-id]';
const EMPTY = '[data-agy-profiles-empty]';
const OFFICIAL_KIND = 'google-official';

/** One attribute as a string, or `null` when the element/attribute is absent. */
function attribute(element: Element | null, name: string): string | null {
  return element?.getAttribute(name) ?? null;
}

/** `''` is the "not loaded yet" state; a scenario reads it as absent. */
function nonEmpty(value: string | null): string | null {
  return value === null || value === '' ? null : value;
}

/** One card's declared identity and secret indicator. */
function readCard(element: Element): ScenarioAgyProfileCard {
  return {
    id: attribute(element, 'data-agy-profile-id') ?? '',
    kind: nonEmpty(attribute(element, 'data-agy-profile-kind')),
    auth: nonEmpty(attribute(element, 'data-agy-profile-auth')),
    state: nonEmpty(attribute(element, 'data-agy-profile-state')),
    secretSet: attribute(element, 'data-agy-profile-secret-set') === 'true',
    legacy: attribute(element, 'data-agy-profile-legacy') === 'true',
  };
}

/** Reads the panel's own published state. */
export function readAgyProfilesReading(): ScenarioAgyProfilesReading {
  const root = document.querySelector(ROOT);
  if (root === null) {
    return { open: false, status: null, error: null, path: null, official: null, rows: [], empty: false };
  }
  const cards = [...document.querySelectorAll(CARD)].map(readCard);
  const official = cards.find((card) => card.kind === OFFICIAL_KIND) ?? null;
  return {
    open: true,
    status: attribute(root, 'data-agy-profiles'),
    error: nonEmpty(attribute(root, 'data-agy-profiles-error')),
    path: nonEmpty(attribute(root, 'data-agy-profiles-path')),
    official,
    rows: cards.filter((card) => card.kind !== OFFICIAL_KIND),
    empty: document.querySelector(EMPTY) !== null,
  };
}

/** One step this slice can drive. Each carries exactly one action. */
export type AgyProfileDriveStep =
  | { 'agyProfile.add': true }
  | {
    'agyProfile.fill': {
      /** Position among the editable cards, in draw order (0 is the first saved profile). */
      index: number;
      field: 'id' | 'label' | 'baseUrl' | 'secretFile' | 'secret';
      value: string;
    };
  }
  | { 'agyProfile.remove': number }
  | { 'agyProfile.save': true }
  | { 'agyProfile.reload': true };

/** True when the step carries one of this slice's commands. */
export function isAgyProfileStep(step: object): step is AgyProfileDriveStep {
  return Object.keys(step).some((key) => key.startsWith('agyProfile.'));
}

/** Dispatches one step's real presses and answers the action name for the timing report. */
export function dispatchAgyProfileStep(step: AgyProfileDriveStep): string {
  if ('agyProfile.add' in step) {
    press('[data-agy-profiles-add]');
    return 'agyProfile.add';
  }
  if ('agyProfile.fill' in step) {
    const fill = step['agyProfile.fill'];
    fillAgyProfileField(fill.index, fill.field, fill.value);
    return 'agyProfile.fill';
  }
  if ('agyProfile.remove' in step) {
    const button = document.querySelectorAll('[data-agy-profile-remove]')[step['agyProfile.remove']];
    if (button instanceof HTMLButtonElement && !button.disabled) button.click();
    return 'agyProfile.remove';
  }
  if ('agyProfile.save' in step) {
    press('[data-agy-profiles-save]');
    return 'agyProfile.save';
  }
  press('[data-agy-profiles-reload]');
  return 'agyProfile.reload';
}

/**
 * Sets one controlled field of the editable card at `index` and fires the events React listens to.
 *
 * THE NATIVE SETTER IS THE MECHANISM. React installs a value tracker on each controlled input;
 * writing `input.value` directly updates that tracker, so the following `input` event looks
 * unchanged and `onChange` never runs. Calling the prototype setter bypasses the tracker exactly
 * as a real keypress does — the same technique Playwright's `fill` and the Codex slice use.
 */
export function fillAgyProfileField(
  index: number,
  field: 'id' | 'label' | 'baseUrl' | 'secretFile' | 'secret',
  value: string,
): void {
  const fields = document.querySelectorAll(`[data-agy-profile-field="${field}"]`);
  const input = fields[index];
  if (!(input instanceof HTMLInputElement) || input.disabled) {
    return;
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (setter !== undefined) {
    setter.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Presses one button by selector, ignoring a control that is absent or disabled. */
function press(selector: string): void {
  const button = document.querySelector(selector);
  if (button instanceof HTMLButtonElement && !button.disabled) button.click();
}

/**
 * Crosses the task boundary the panel's own updates need, and waits out an in-flight save.
 *
 * The save answers over the network; polling the panel's published status keeps a scenario's next
 * `read()` from catching a request mid-flight. A panel that is not mounted is a no-op, and the
 * timeout is a scenario failure rather than a hang.
 */
export async function settleAgyProfilesStep(): Promise<void> {
  if (document.querySelector(ROOT) === null) {
    return;
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const status = attribute(document.querySelector(ROOT), 'data-agy-profiles');
    if (status !== 'loading' && status !== 'saving') {
      // One more boundary so the commit that left those states is what the next read sees.
      await new Promise((resolve) => setTimeout(resolve, 0));
      return;
    }
  }
}
