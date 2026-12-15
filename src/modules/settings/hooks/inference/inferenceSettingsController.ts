/**
 * Settings → Inference: the three cards' state machine, free of React.
 *
 * ONE DOCUMENT, ONE DRAFT. The reading arrives from `GET /api/settings/inference`; the draft is
 * that reading projected into editable strings. A save from ANY card PUTs the whole document
 * with the revision the reading carried, so the server can prove nothing changed underneath.
 * A stale save is reported as a conflict AND reloads the latest reading — the stale editor
 * never overwrites.
 *
 * THE CONTROLLER OWNS NO SECRET. A typed token lives in the draft, travels only in the save
 * body, and is dropped again from the server's answer (`tokenSet` is the only state kept).
 *
 * The surface subscribes through `createSnapshotStore`; `useInferenceSettings` is the thin
 * React binding. Every rule below is reachable from a criterion without rendering the tab.
 */
import { createSnapshotStore } from '@/shared/utils';
import {
  clearFocusCard,
  readFocusCard,
} from '@/modules/settings/hooks/inference/inferenceProfileModel';
import type {
  InferenceCardId,
  InferenceProfileId,
  InferenceSettingsError,
  InferenceSettingsReading,
  InferenceTestReading,
} from '@/modules/settings/hooks/inference/inferenceProfileModel';
import {
  draftFromReading,
  validateDraft,
  withProfilePatch,
  withProviderPatch,
} from '@/modules/settings/hooks/inference/inferenceProfileDraft';
import type { InferenceDraft, ProfileDraft } from '@/modules/settings/hooks/inference/inferenceProfileDraft';

export type InferenceSettingsSnapshot = {
  status: 'loading' | 'idle' | 'saving' | 'testing';
  reading: InferenceSettingsReading | null;
  draft: InferenceDraft | null;
  dirty: boolean;
  fieldErrors: Record<string, string>;
  error: InferenceSettingsError | null;
  /** The last `/test` answer; a typed failure is a reading, not an exception. */
  test: InferenceTestReading | null;
  /** The card the report panel's deep link asked for; one-shot. */
  focusedCard: InferenceCardId | null;
};

/** What the outside world hands the controller; the API module is the shipped binding. */
export type InferenceSettingsDeps = {
  read: () => Promise<InferenceSettingsReading>;
  save: (expectedRevision: string, draft: InferenceDraft) => Promise<InferenceSettingsReading>;
  test: (profileId: InferenceProfileId) => Promise<InferenceTestReading>;
  /** The deep-link channel; `readFocusCard` (sessionStorage) by default. */
  takeFocus?: () => InferenceCardId | null;
};

export type InferenceSettingsController = {
  getSnapshot: () => InferenceSettingsSnapshot;
  subscribe: (listener: () => void) => () => void;
  activate: () => void;
  dispose: () => void;
  load: () => Promise<void>;
  updateProvider: (patch: Partial<Pick<InferenceDraft, 'protocol' | 'baseUrl' | 'token'>>) => void;
  updateProfile: (id: InferenceProfileId, patch: Partial<ProfileDraft>) => void;
  /** Saves the WHOLE v2 document; any of the three cards may call it. */
  save: () => Promise<void>;
  /** One small completion through the `default` profile; never writes the document. */
  test: () => Promise<void>;
};

function failureText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

function failureCode(failure: unknown): string | null {
  const code = (failure as { code?: unknown })?.code;
  return typeof code === 'string' ? code : null;
}

function failureStatus(failure: unknown): number | null {
  const status = (failure as { status?: unknown })?.status;
  return typeof status === 'number' ? status : null;
}

/** Drops the errors a card's own edit makes obsolete. */
function withoutFieldPrefix(
  errors: Record<string, string>,
  prefix: string,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(errors)) {
    if (!key.startsWith(prefix)) next[key] = value;
  }
  return next;
}

export function createInferenceSettingsController(
  deps: InferenceSettingsDeps,
): InferenceSettingsController {
  const store = createSnapshotStore<InferenceSettingsSnapshot>({
    status: 'loading',
    reading: null,
    draft: null,
    dirty: false,
    fieldErrors: {},
    error: null,
    test: null,
    focusedCard: null,
  });
  const publish = (patch: Partial<InferenceSettingsSnapshot>): void => {
    store.publish({ ...store.getSnapshot(), ...patch });
  };

  const applyReading = (reading: InferenceSettingsReading): void => {
    publish({
      reading,
      draft: draftFromReading(reading),
      dirty: false,
      fieldErrors: {},
      error: null,
      test: null,
    });
  };

  const load = async (): Promise<void> => {
    publish({ status: 'loading', error: null });
    try {
      const reading = await deps.read();
      if (store.isDisposed()) return;
      const takeFocus = deps.takeFocus ?? readFocusCard;
      const focusedCard = takeFocus();
      if (focusedCard !== null) clearFocusCard();
      applyReading(reading);
      publish({ status: 'idle', focusedCard });
    } catch (failure) {
      publish({
        status: 'idle',
        error: { kind: 'load', code: failureCode(failure), message: failureText(failure) },
      });
    }
  };

  const updateProvider: InferenceSettingsController['updateProvider'] = (patch) => {
    const { draft, fieldErrors } = store.getSnapshot();
    if (draft === null) return;
    publish({
      draft: withProviderPatch(draft, patch),
      dirty: true,
      fieldErrors: withoutFieldPrefix(fieldErrors, 'baseUrl'),
      error: null,
      test: null,
    });
  };

  const updateProfile: InferenceSettingsController['updateProfile'] = (id, patch) => {
    const { draft, fieldErrors } = store.getSnapshot();
    if (draft === null) return;
    publish({
      draft: withProfilePatch(draft, id, patch),
      dirty: true,
      fieldErrors: withoutFieldPrefix(fieldErrors, `${id}.`),
      error: null,
      test: null,
    });
  };

  const save = async (): Promise<void> => {
    const { reading, draft } = store.getSnapshot();
    if (reading === null || draft === null) return;
    const problems = validateDraft(draft);
    if (Object.keys(problems).length > 0) {
      publish({
        fieldErrors: problems,
        error: { kind: 'save', code: 'profile-invalid', message: 'Fix the highlighted fields before saving.' },
      });
      return;
    }
    publish({ status: 'saving', error: null, fieldErrors: {} });
    try {
      const next = await deps.save(reading.revision, draft);
      if (store.isDisposed()) return;
      applyReading(next);
      publish({ status: 'idle' });
    } catch (failure) {
      if (store.isDisposed()) return;
      const code = failureCode(failure);
      if (code === 'REVISION_CONFLICT' || failureStatus(failure) === 409) {
        publish({
          status: 'idle',
          error: { kind: 'conflict', code, message: failureText(failure) },
        });
        // Reload the latest reading instead of overwriting it; the stale draft is dropped.
        try {
          const latest = await deps.read();
          if (!store.isDisposed()) {
            publish({
              reading: latest,
              draft: draftFromReading(latest),
              dirty: false,
              fieldErrors: {},
            });
          }
        } catch {
          // The conflict is already on screen; the next load retries the reading.
        }
        return;
      }
      publish({
        status: 'idle',
        error: { kind: 'save', code, message: failureText(failure) },
      });
    }
  };

  const test = async (): Promise<void> => {
    const { reading } = store.getSnapshot();
    if (reading === null) return;
    publish({ status: 'testing', error: null, test: null });
    try {
      const result = await deps.test('default');
      if (!store.isDisposed()) publish({ status: 'idle', test: result });
    } catch (failure) {
      if (!store.isDisposed()) {
        publish({
          status: 'idle',
          error: { kind: 'test', code: failureCode(failure), message: failureText(failure) },
        });
      }
    }
  };

  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    activate: store.activate,
    dispose: store.dispose,
    load,
    updateProvider,
    updateProfile,
    save,
    test,
  };
}
