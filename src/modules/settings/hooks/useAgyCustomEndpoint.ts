import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { authenticatedFetch, readApiJson } from '@/shared/api';

/**
 * Settings → Agents → agy's Gemini-compatible custom endpoint.
 *
 * ONE HOOK, THREE ROUTES. The panel reads `GET /api/settings/agy/custom-endpoint`, replaces it
 * with a version-carrying `PUT`, and probes the saved endpoint with `POST .../test`. The
 * secret is write-only: the reading carries only `{ set, source, masked }`, and a blank
 * secret field on save omits `secret` so the stored key is kept.
 *
 * The endpoint route is named here rather than in `src/shared/api/index.ts` (an oversize file
 * whose ratchet may only fall); `authenticatedFetch` / `readApiJson` still carry auth and the
 * error envelope.
 */

const AGY_CUSTOM_ENDPOINT_ROUTE = '/api/settings/agy/custom-endpoint';

/** One custom-model entry as the panel edits it. */
export type AgyCustomModelDraft = {
  /** The object key in agy's `customModelsConfig.customModels`. */
  key: string;
  label: string;
  /** The model URL agy dials, e.g. `gemini-api://v4.1flash`. */
  modelName: string;
  thinkingLevel: string;
};

/** The editable form state; `secret` is write-only and starts blank. */
export type AgyCustomEndpointDraft = {
  id: string;
  enabled: boolean;
  modelProvider: string;
  baseUrl: string;
  modelName: string;
  secretFile: string;
  customModels: AgyCustomModelDraft[];
  secret: string;
};

export type AgyCustomEndpointReading = {
  endpoint: {
    id: string;
    enabled: boolean;
    modelProvider: string;
    baseUrl: string;
    modelName: string;
    secretFile: string;
    customModels: Record<string, { label?: unknown; modelName?: unknown; thinkingLevel?: unknown }>;
  };
  secret: { set: boolean; source: 'file' | 'none'; masked: string };
  warnings: string[];
  version: string;
  path: string;
  agySettingsPath: string;
};

export type AgyEndpointConnectionProbe = {
  ok: boolean;
  model: string;
  requestPath: string;
  status: number | null;
  latencyMs: number;
  responseText: string | null;
  error: string | null;
};

export type UseAgyCustomEndpointResult = {
  reading: AgyCustomEndpointReading | null;
  draft: AgyCustomEndpointDraft | null;
  status: 'idle' | 'loading' | 'saving' | 'testing';
  error: { kind: 'load' | 'save' | 'conflict' | 'draft'; message: string } | null;
  connection: AgyEndpointConnectionProbe | null;
  connectionError: string | null;
  load: () => Promise<void>;
  updateDraft: (patch: Partial<AgyCustomEndpointDraft>) => void;
  updateCustomModel: (index: number, patch: Partial<AgyCustomModelDraft>) => void;
  addCustomModel: () => void;
  removeCustomModel: (index: number) => void;
  save: () => Promise<void>;
  testConnection: () => Promise<void>;
};

function draftFromReading(reading: AgyCustomEndpointReading): AgyCustomEndpointDraft {
  const { endpoint } = reading;
  const customModels = Object.entries(endpoint.customModels).map(([key, entry]) => ({
    key,
    label: typeof entry.label === 'string' ? entry.label : key,
    modelName: typeof entry.modelName === 'string' ? entry.modelName : '',
    thinkingLevel: typeof entry.thinkingLevel === 'string' ? entry.thinkingLevel : '',
  }));
  return {
    id: endpoint.id,
    enabled: endpoint.enabled,
    modelProvider: endpoint.modelProvider,
    baseUrl: endpoint.baseUrl,
    modelName: endpoint.modelName,
    secretFile: endpoint.secretFile,
    customModels,
    secret: '',
  };
}

/** Converts the row editor back to the object agy expects, refusing duplicate/blank keys. */
function customModelsFromDraft(rows: AgyCustomModelDraft[]): Record<string, unknown> {
  const models: Record<string, unknown> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (key === '') {
      throw new Error('every custom model needs an id');
    }
    if (models[key] !== undefined) {
      throw new Error(`duplicate custom model id "${key}"`);
    }
    const entry: Record<string, unknown> = {
      label: row.label.trim() || key,
      modelName: row.modelName.trim(),
    };
    if (row.thinkingLevel.trim() !== '') entry.thinkingLevel = row.thinkingLevel.trim();
    models[key] = entry;
  }
  return models;
}

async function readAgyCustomEndpoint(): Promise<AgyCustomEndpointReading> {
  return readApiJson<AgyCustomEndpointReading>(await authenticatedFetch(AGY_CUSTOM_ENDPOINT_ROUTE));
}

/**
 * The hook. A failed save keeps the draft (so the operator can fix it) and names whether the
 * failure was a version conflict or another error; a failed probe never mutates the draft.
 */
export function useAgyCustomEndpoint(): UseAgyCustomEndpointResult {
  const [reading, setReading] = useState<AgyCustomEndpointReading | null>(null);
  const [draft, setDraft] = useState<AgyCustomEndpointDraft | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'saving' | 'testing'>('idle');
  const [error, setError] = useState<UseAgyCustomEndpointResult['error']>(null);
  const [connection, setConnection] = useState<AgyEndpointConnectionProbe | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    setStatus('loading');
    setError(null);
    try {
      const next = await readAgyCustomEndpoint();
      if (!mounted.current) return;
      setReading(next);
      setDraft(draftFromReading(next));
    } catch (failure) {
      if (!mounted.current) return;
      setError({ kind: 'load', message: failure instanceof Error ? failure.message : String(failure) });
    } finally {
      if (mounted.current) setStatus('idle');
    }
  }, []);

  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  // The panel is mounted only for agy's Models category; loading once on mount keeps every
  // render from issuing a second request (React StrictMode's double effect is harmless).
  useEffect(() => {
    void loadRef.current();
  }, []);

  const updateDraft = useCallback((patch: Partial<AgyCustomEndpointDraft>) => {
    setDraft((previous) => (previous === null ? previous : { ...previous, ...patch }));
  }, []);

  const updateCustomModel = useCallback((index: number, patch: Partial<AgyCustomModelDraft>) => {
    setDraft((previous) => (previous === null ? previous : {
      ...previous,
      customModels: previous.customModels.map((row, rowIndex) => (
        rowIndex === index ? { ...row, ...patch } : row
      )),
    }));
  }, []);

  const addCustomModel = useCallback(() => {
    setDraft((previous) => (previous === null ? previous : {
      ...previous,
      customModels: [...previous.customModels, { key: '', label: '', modelName: '', thinkingLevel: '' }],
    }));
  }, []);

  const removeCustomModel = useCallback((index: number) => {
    setDraft((previous) => (previous === null ? previous : {
      ...previous,
      customModels: previous.customModels.filter((_row, rowIndex) => rowIndex !== index),
    }));
  }, []);

  const save = useCallback(async () => {
    if (reading === null || draft === null) return;
    let customModels: Record<string, unknown>;
    try {
      customModels = customModelsFromDraft(draft.customModels);
    } catch (failure) {
      setError({ kind: 'draft', message: failure instanceof Error ? failure.message : String(failure) });
      return;
    }
    setStatus('saving');
    setError(null);
    const body: Record<string, unknown> = {
      expectedVersion: reading.version,
      endpoint: {
        id: draft.id,
        enabled: draft.enabled,
        modelProvider: draft.modelProvider,
        baseUrl: draft.baseUrl,
        modelName: draft.modelName,
        secretFile: draft.secretFile,
        customModels,
      },
    };
    if (draft.secret.trim() !== '') body.secret = draft.secret;
    try {
      const next = await readApiJson<AgyCustomEndpointReading>(
        await authenticatedFetch(AGY_CUSTOM_ENDPOINT_ROUTE, {
          method: 'PUT',
          body: JSON.stringify(body),
        }),
      );
      if (!mounted.current) return;
      setReading(next);
      setDraft(draftFromReading(next));
    } catch (failure) {
      if (!mounted.current) return;
      const statusCode = (failure as { status?: unknown })?.status;
      setError({
        kind: statusCode === 409 ? 'conflict' : 'save',
        message: failure instanceof Error ? failure.message : String(failure),
      });
    } finally {
      if (mounted.current) setStatus('idle');
    }
  }, [draft, reading]);

  const testConnection = useCallback(async () => {
    setStatus('testing');
    setConnectionError(null);
    setConnection(null);
    try {
      const probe = await readApiJson<AgyEndpointConnectionProbe>(
        await authenticatedFetch(`${AGY_CUSTOM_ENDPOINT_ROUTE}/test`, {
          method: 'POST',
          body: JSON.stringify({}),
        }),
      );
      if (mounted.current) setConnection(probe);
    } catch (failure) {
      if (mounted.current) {
        setConnectionError(failure instanceof Error ? failure.message : String(failure));
      }
    } finally {
      if (mounted.current) setStatus('idle');
    }
  }, []);

  return useMemo(() => ({
    reading,
    draft,
    status,
    error,
    connection,
    connectionError,
    load,
    updateDraft,
    updateCustomModel,
    addCustomModel,
    removeCustomModel,
    save,
    testConnection,
  }), [
    reading,
    draft,
    status,
    error,
    connection,
    connectionError,
    load,
    updateDraft,
    updateCustomModel,
    addCustomModel,
    removeCustomModel,
    save,
    testConnection,
  ]);
}
