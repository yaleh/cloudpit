/**
 * The transcript-source status surface, as a scenario reads and drives it.
 *
 * A source notice is a claim about the CONVERSATION, so the scenario reads the
 * notice the product drew (`data-source-availability*`) rather than a mirror
 * list, and drives the product's own controls (the bar's Load earlier, the
 * notice's Retry). The phase switch a runner uses to pick the next mocked
 * history page is a scenario switch, never a product control.
 */

/** The transcript-source status the pane draws, or an all-absent reading. */
export type ScenarioSourceAvailabilityReading = {
  /** The phase the notice declares, or `null` when no notice is drawn. */
  phase: string | null;
  /** The stable error categories published on the notice. */
  errorCategories: string[];
  /** Whether the notice offers an explicit Retry. */
  canRetry: boolean;
};

const EMPTY_SOURCE_AVAILABILITY: ScenarioSourceAvailabilityReading = {
  phase: null,
  errorCategories: [],
  canRetry: false,
};

/**
 * Reads the transcript-source status surface from the declaration it draws.
 *
 * The NOTICE, not the older-history bar (which publishes the same phase on its
 * marker): the error categories and the Retry belong to the notice. `phase:
 * null` is the honest reading for an available (or never-reported) source.
 */
export function readSourceAvailabilityReading(): ScenarioSourceAvailabilityReading {
  if (typeof document === 'undefined') {
    return { ...EMPTY_SOURCE_AVAILABILITY };
  }
  const copy = document.querySelector('[data-source-availability-copy]');
  const root = copy?.closest('[data-source-availability]');
  if (!(root instanceof HTMLElement)) {
    return { ...EMPTY_SOURCE_AVAILABILITY };
  }
  const rawErrors = root.getAttribute('data-source-availability-errors') ?? '';
  return {
    phase: root.getAttribute('data-source-availability'),
    errorCategories: rawErrors === '' ? [] : rawErrors.split(','),
    canRetry: document.querySelector('[data-source-availability-retry]') !== null,
  };
}

/** The source phase currently drawn (`null` when no notice is mounted). */
export function readSourcePhase(): string | null {
  return readSourceAvailabilityReading().phase;
}

/** Presses the older-history bar's primary control ("Load earlier messages"). */
export function pressLoadEarlier(): boolean {
  if (typeof document === 'undefined') return false;
  const button = document.querySelector('[data-older-history] button');
  if (!(button instanceof HTMLButtonElement)) return false;
  button.click();
  return true;
}

/** Presses the source notice's explicit Retry (a new request chain). */
export function pressSourceRetry(): boolean {
  if (typeof document === 'undefined') return false;
  const button = document.querySelector('[data-source-availability-retry]');
  if (!(button instanceof HTMLButtonElement)) return false;
  button.click();
  return true;
}

/** The steps that drive the source surface. */
export type SourceAvailabilityDriveStep =
  | { 'olderHistory.loadEarlier': true }
  | { 'source.retry': true }
  | { 'source.phase': string };

/** True when a scenario step belongs to the source-availability slice. */
export function isSourceAvailabilityStep(step: object): step is SourceAvailabilityDriveStep {
  return 'olderHistory.loadEarlier' in step || 'source.retry' in step || 'source.phase' in step;
}

/** The source read a step left for `settle` (the re-read is asynchronous). */
export type SourceAvailabilityPending = { before: string | null };

/** One task-boundary crossing, so a React commit the press scheduled can land. */
const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Dispatches one source step and returns the action name plus the read `settle`
 * must await. `source.phase` only records which mocked page the runner should
 * answer with next; it presses nothing.
 */
export function dispatchSourceAvailabilityStep(
  step: SourceAvailabilityDriveStep,
): { action: string; pending: SourceAvailabilityPending | null } {
  if ('source.phase' in step) {
    (globalThis as { __scenarioSourcePhase?: string }).__scenarioSourcePhase = step['source.phase'];
    return { action: 'source.phase', pending: null };
  }
  const before = readSourcePhase();
  if ('olderHistory.loadEarlier' in step) {
    pressLoadEarlier();
    return { action: 'olderHistory.loadEarlier', pending: { before } };
  }
  pressSourceRetry();
  return { action: 'source.retry', pending: { before } };
}

/**
 * Waits for a source read the drive just started to land.
 *
 * The press is synchronous; the page's history request is not. Waiting for the
 * notice's phase to leave the value it had before the press is what makes the
 * caller's next `read()` describe the settled source state.
 */
export async function settleSourceStep(pending: SourceAvailabilityPending | null): Promise<void> {
  if (pending === null || typeof document === 'undefined') return;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (readSourcePhase() !== pending.before) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await nextTask();
}
