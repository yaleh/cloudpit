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

/** One legacy custom-model entry as the reading reports it (never edited here). */
export type AgyCustomModelEntry = Record<string, unknown>;

/** The editable form state; `secret` is write-only and starts blank. */
export type AgyCustomEndpointDraft = {
  id: string;
  enabled: boolean;
  modelProvider: string;
  baseUrl: string;
  modelName: string;
  secretFile: string;
  /**
   * Round-tripped, not edited. agy is resident-only and its ACP server selects
   * built-in models only, so this panel no longer offers a custom-model editor;
   * a legacy object on disk is preserved so a save does not silently rewrite
   * the operator's file. The picker ignores its entries (see AgyProviderModels).
   */
  customModels: Record<string, AgyCustomModelEntry>;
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
  error: { kind: 'load' | 'save' | 'conflict'; message: string } | null;
  connection: AgyEndpointConnectionProbe | null;
  connectionError: string | null;
  load: () => Promise<void>;
  updateDraft: (patch: Partial<AgyCustomEndpointDraft>) => void;
  save: () => Promise<void>;
  testConnection: () => Promise<void>;
};

function draftFromReading(reading: AgyCustomEndpointReading): AgyCustomEndpointDraft {
  const { endpoint } = reading;
  return {
    id: endpoint.id,
    enabled: endpoint.enabled,
    modelProvider: endpoint.modelProvider,
    baseUrl: endpoint.baseUrl,
    modelName: endpoint.modelName,
    secretFile: endpoint.secretFile,
    // Preserved verbatim; there is no editor for it (A decision).
    customModels: { ...endpoint.customModels },
    secret: '',
  };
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

  const save = useCallback(async () => {
    if (reading === null || draft === null) return;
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
        // Round-tripped, not edited: the panel no longer offers a custom-model
        // editor, and silently dropping a legacy object would rewrite the file.
        customModels: draft.customModels,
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
    save,
    testConnection,
  ]);
}
