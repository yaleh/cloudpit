import { createSnapshotStore, errorMessage } from '@/shared/utils';

/**
 * One model as the GET reading reports it. A stored key is represented only by
 * `apiKeySet` (and `apiKeyRef` for an `${ENV}` reference); no secret value is ever
 * part of this shape.
 */
export type CodebuddyModelView = {
  id: string;
  name: string;
  vendor: string | null;
  url: string;
  apiKeySet: boolean;
  apiKeyRef: string | null;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  temperature?: number;
  supportsToolCall?: boolean;
  supportsImages?: boolean;
  supportsReasoning?: boolean;
};

/** The whole file reading: `GET /api/settings/codebuddy/models`. */
export type CodebuddyModelsReading = {
  path: string;
  exists: boolean;
  version: string;
  mode: string | null;
  models: CodebuddyModelView[];
  warnings: string[];
};

/**
 * One model a save sends. A blank `apiKey` is OMITTED by {@link draftToWrite}, which
 * is what tells the server to keep the stored key; `${ENV}` is sent verbatim.
 */
export type CodebuddyModelWrite = {
  id: string;
  name: string;
  vendor?: string | null;
  url: string;
  apiKey?: string;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  temperature?: number;
  supportsToolCall?: boolean;
  supportsImages?: boolean;
  supportsReasoning?: boolean;
};

/** One connection probe answer, mirroring the server's `CodebuddyModelProbe`. */
export type CodebuddyModelProbe = {
  outcome:
    | 'ok'
    | 'dns'
    | 'unauthorized'
    | 'not-found'
    | 'rejected'
    | 'server-error'
    | 'timeout'
    | 'unreachable';
  ok: boolean;
  url: string;
  status?: number;
  billable: true;
  billingNote: string;
  detail: string;
};

/**
 * The sentence the probe button shows BEFORE it is pressed; it is the server's
 * `CODEBUDDY_MODEL_BILLING_NOTE` verbatim. Duplicated rather than imported because
 * the frontend bundle cannot read server code, and kept here so panel and criterion
 * read one value.
 */
export const CODEBUDDY_MODEL_BILLING_NOTE =
  'This connection test sends one real Chat Completions request; your provider may bill it.';

/**
 * One editable row. Numbers and the temperature are strings so an empty box means
 * "unset" (the field is removed from the stored entry) rather than zero; `apiKey`
 * starts empty because a stored key is never drawn into the form.
 */
export type CodebuddyModelDraft = {
  id: string;
  name: string;
  vendor: string;
  url: string;
  apiKey: string;
  apiKeySet: boolean;
  apiKeyRef: string | null;
  maxInputTokens: string;
  maxOutputTokens: string;
  temperature: string;
  supportsToolCall: boolean;
  supportsImages: boolean;
  supportsReasoning: boolean;
};

/** Why the form could not read or save. */
export type CodebuddyModelsError = {
  kind: 'load' | 'save' | 'conflict';
  message: string;
};

/** The last probe, keyed by the SAVED model id it tested. */
export type CodebuddyModelTest = { modelId: string; probe: CodebuddyModelProbe };

export type CodebuddyModelsSnapshot = {
  status: 'loading' | 'ready' | 'saving' | 'failed';
  reading: CodebuddyModelsReading | null;
  drafts: CodebuddyModelDraft[];
  error: CodebuddyModelsError | null;
  test: CodebuddyModelTest | null;
  testStatus: 'idle' | 'testing';
  testError: string | null;
};

/** What the outside world hands the controller; the settings API is the shipped binding. */
export type CodebuddyModelsDeps = {
  read: () => Promise<CodebuddyModelsReading>;
  save: (input: {
    models: CodebuddyModelWrite[];
    expectedVersion: string;
  }) => Promise<CodebuddyModelsReading>;
  /** Probes one SAVED model; the server resolves its url and key itself. */
  testModel: (modelId: string) => Promise<CodebuddyModelProbe>;
};

export type CodebuddyModelsController = {
  getSnapshot: () => CodebuddyModelsSnapshot;
  subscribe: (listener: () => void) => () => void;
  load: () => Promise<void>;
  addDraft: () => void;
  updateDraft: (index: number, patch: Partial<CodebuddyModelDraft>) => void;
  removeDraft: (index: number) => void;
  save: () => Promise<void>;
  testModel: (modelId: string) => Promise<void>;
  activate: () => void;
  dispose: () => void;
};

/** `''` means "unset"; the server rejects a non-integer, so a typo stays visible. */
function numberFromText(text: string): number | undefined {
  const trimmed = text.trim();
  return trimmed === '' ? undefined : Number(trimmed);
}

function draftFromModel(model: CodebuddyModelView): CodebuddyModelDraft {
  return {
    id: model.id,
    name: model.name,
    vendor: model.vendor ?? '',
    url: model.url,
    apiKey: '',
    apiKeySet: model.apiKeySet,
    apiKeyRef: model.apiKeyRef,
    maxInputTokens: model.maxInputTokens === undefined ? '' : String(model.maxInputTokens),
    maxOutputTokens: model.maxOutputTokens === undefined ? '' : String(model.maxOutputTokens),
    temperature: model.temperature === undefined ? '' : String(model.temperature),
    supportsToolCall: model.supportsToolCall ?? false,
    supportsImages: model.supportsImages ?? false,
    supportsReasoning: model.supportsReasoning ?? false,
  };
}

/** The write one draft sends: trimmed, with a blank key omitted so the file keeps it. */
export function draftToWrite(draft: CodebuddyModelDraft): CodebuddyModelWrite {
  const apiKey = draft.apiKey.trim();
  const vendor = draft.vendor.trim();
  const maxInputTokens = numberFromText(draft.maxInputTokens);
  const maxOutputTokens = numberFromText(draft.maxOutputTokens);
  const temperature = numberFromText(draft.temperature);
  return {
    id: draft.id.trim(),
    name: draft.name.trim(),
    ...(vendor === '' ? { vendor: null } : { vendor }),
    url: draft.url.trim(),
    ...(apiKey === '' ? {} : { apiKey }),
    ...(maxInputTokens === undefined ? {} : { maxInputTokens }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(temperature === undefined ? {} : { temperature }),
    supportsToolCall: draft.supportsToolCall,
    supportsImages: draft.supportsImages,
    supportsReasoning: draft.supportsReasoning,
  };
}

/** A stale write is the server's 409; duck-typed so this module needs no fetch implementation. */
function isVersionConflict(error: unknown): boolean {
  return (
    typeof error === 'object'
    && error !== null
    && (error as { status?: unknown }).status === 409
  );
}

const INITIAL: CodebuddyModelsSnapshot = {
  status: 'loading',
  reading: null,
  drafts: [],
  error: null,
  test: null,
  testStatus: 'idle',
  testError: null,
};

const EMPTY_DRAFT: CodebuddyModelDraft = {
  id: '',
  name: '',
  vendor: '',
  url: '',
  apiKey: '',
  apiKeySet: false,
  apiKeyRef: null,
  maxInputTokens: '',
  maxOutputTokens: '',
  temperature: '',
  supportsToolCall: true,
  supportsImages: false,
  supportsReasoning: false,
};

/**
 * Creates the controller for the CodeBuddy models.json panel. All rules live here:
 * rows start from the SERVER reading, a save is a full replacement carrying the
 * exact version the reading arrived with, and a stale version is a visible conflict
 * that keeps the draft instead of overwriting a second editor.
 */
export function createCodebuddyModelsController(
  deps: CodebuddyModelsDeps,
): CodebuddyModelsController {
  const store = createSnapshotStore<CodebuddyModelsSnapshot>(INITIAL);
  const snapshot = store.getSnapshot;
  const publish = store.publish;
  let saving = false;
  let testing = false;

  const applyReading = (
    reading: CodebuddyModelsReading,
    status: CodebuddyModelsSnapshot['status'],
  ): void => {
    publish({
      ...snapshot(),
      status,
      reading,
      drafts: reading.models.map(draftFromModel),
      error: null,
    });
  };

  const load = async (): Promise<void> => {
    publish({ ...snapshot(), status: 'loading', error: null });
    try {
      applyReading(await deps.read(), 'ready');
    } catch (error) {
      publish({
        ...snapshot(),
        status: 'failed',
        error: { kind: 'load', message: errorMessage(error, 'unknown error') },
      });
    }
  };

  const addDraft = (): void => {
    publish({ ...snapshot(), drafts: [...snapshot().drafts, { ...EMPTY_DRAFT }] });
  };

  const updateDraft = (index: number, patch: Partial<CodebuddyModelDraft>): void => {
    if (index < 0 || index >= snapshot().drafts.length) return;
    publish({
      ...snapshot(),
      drafts: snapshot().drafts.map((draft, current) => (
        current === index ? { ...draft, ...patch } : draft
      )),
    });
  };

  const removeDraft = (index: number): void => {
    if (index < 0 || index >= snapshot().drafts.length) return;
    publish({
      ...snapshot(),
      drafts: snapshot().drafts.filter((_, current) => current !== index),
    });
  };

  const save = async (): Promise<void> => {
    const reading = snapshot().reading;
    if (saving || reading === null) return;
    saving = true;
    publish({ ...snapshot(), status: 'saving', error: null });
    try {
      const saved = await deps.save({
        models: snapshot().drafts.map(draftToWrite),
        expectedVersion: reading.version,
      });
      applyReading(saved, 'ready');
    } catch (error) {
      // A conflict keeps the DRAFT and the OLD reading: the person can reload to see
      // the file that won and save again. A plain failure stays retryable.
      const conflict = isVersionConflict(error);
      publish({
        ...snapshot(),
        status: conflict ? 'ready' : 'failed',
        error: {
          kind: conflict ? 'conflict' : 'save',
          message: errorMessage(error, 'unknown error'),
        },
      });
    } finally {
      saving = false;
    }
  };

  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    load,
    addDraft,
    updateDraft,
    removeDraft,
    save,
    /**
     * Probes one SAVED model. Unsaved edits are deliberately not sent: the server
     * tests the entry it can resolve from the file, key included.
     */
    testModel: async (modelId: string): Promise<void> => {
      const id = modelId.trim();
      if (testing || id === '') return;
      testing = true;
      publish({ ...snapshot(), test: null, testStatus: 'testing', testError: null });
      try {
        const probe = await deps.testModel(id);
        publish({ ...snapshot(), test: { modelId: id, probe }, testStatus: 'idle', testError: null });
      } catch (error) {
        publish({
          ...snapshot(),
          testStatus: 'idle',
          testError: errorMessage(error, 'unknown error'),
        });
      } finally {
        testing = false;
      }
    },
    activate: store.activate,
    dispose: store.dispose,
  };
}
