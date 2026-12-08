import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { authenticatedFetch, readApiJson } from '@/shared/api';

/**
 * Settings → Agents → agy's named service profiles.
 *
 * ONE HOOK, TWO ROUTES. The panel reads `GET /api/settings/agy/service-profiles` and replaces
 * the list with a revision-carrying `PUT`. Google Official is IMPLICIT: it is always the
 * first entry of a reading and is never part of the draft or the save. The legacy
 * Gemini-compatible endpoint shows up as a `gemini-compatible` profile and is distinguishable
 * from an ACP gateway profile by its auth method, never by a secret value.
 *
 * SECRETS ARE WRITE-ONLY. A reading carries only `{ set, source, masked }`; every draft's
 * secret starts blank, and a blank field is omitted from the save so the stored key is kept.
 *
 * The route is named here rather than in `src/shared/api/index.ts` (an oversize file whose
 * ratchet may only fall); `authenticatedFetch` / `readApiJson` still carry auth and the error
 * envelope.
 */

const AGY_SERVICE_PROFILES_ROUTE = '/api/settings/agy/service-profiles';

/** The three routes a profile can use; the server is the authority on the value. */
export type AgyServiceProfileAuthMethod = 'google-native' | 'gemini-api-key' | 'gateway-acp';

export type AgyServiceProfileAuthState = 'native' | 'configured' | 'missing-secret' | 'unconfigured';

export type AgyServiceProfileKind = 'google-official' | 'gemini-compatible' | 'gateway';

/** The editable form state of one storable profile; `secret` is write-only and starts blank. */
export type AgyServiceProfileDraft = {
  /** React identity for an unsaved draft whose `id` may still be empty or duplicated. */
  draftKey: string;
  id: string;
  /**
   * The id this draft was loaded under, when it has one. A save sends it only when the id
   * changed: the server moves the stored key from `<previousId>.key` onto the new id, so a
   * rename does not orphan a secret the operator already entered. A row added in this pane
   * has no previous id and must not claim one.
   */
  previousId: string | null;
  label: string;
  kind: 'gemini-compatible' | 'gateway';
  enabled: boolean;
  baseUrl: string;
  wireProtocol: 'gemini' | 'openai';
  secretFile: string;
  /** Preserved legacy model-selection fields; only `gemini-compatible` carries them. */
  modelProvider: string;
  modelName: string;
  customModels: Record<string, unknown>;
  secret: string;
};

export type AgyServiceProfileReading = {
  id: string;
  kind: AgyServiceProfileKind;
  label: string;
  enabled: boolean;
  baseUrl: string | null;
  wireProtocol: 'gemini' | 'openai' | null;
  /** The explicit secret path; the empty string means the default `<id>.key`. */
  secretFile: string | null;
  auth: { method: AgyServiceProfileAuthMethod; state: AgyServiceProfileAuthState };
  secret: { set: boolean; source: 'file' | 'none'; masked: string };
  environment: {
    baseUrlEnvironment?: string;
    secretEnvironment?: string;
    wireProtocolEnvironment?: string;
  };
  /** Legacy model-selection fields; non-null only for a `gemini-compatible` profile. */
  modelProvider: string | null;
  modelName: string | null;
  customModels: Record<string, unknown> | null;
  legacy: boolean;
  warnings: string[];
};

export type AgyServiceProfilesReading = {
  serviceProfiles: AgyServiceProfileReading[];
  revision: string;
  path: string;
  legacyPath: string;
  warnings: string[];
};

export type UseAgyServiceProfilesResult = {
  reading: AgyServiceProfilesReading | null;
  drafts: AgyServiceProfileDraft[];
  status: 'idle' | 'loading' | 'saving';
  error: { kind: 'load' | 'save' | 'conflict'; message: string } | null;
  official: AgyServiceProfileReading | null;
  load: () => Promise<void>;
  addProfile: () => void;
  removeProfile: (draftKey: string) => void;
  updateDraft: (draftKey: string, patch: Partial<AgyServiceProfileDraft>) => void;
  save: () => Promise<void>;
};

function draftFromReading(profile: AgyServiceProfileReading): AgyServiceProfileDraft | null {
  if (profile.kind === 'google-official') return null;
  return {
    draftKey: profile.id,
    id: profile.id,
    previousId: profile.id,
    label: profile.label,
    kind: profile.kind,
    enabled: profile.enabled,
    baseUrl: profile.baseUrl ?? '',
    wireProtocol: profile.wireProtocol ?? (profile.kind === 'gateway' ? 'openai' : 'gemini'),
    secretFile: profile.secretFile ?? '',
    modelProvider: profile.modelProvider ?? '',
    modelName: profile.modelName ?? '',
    customModels: { ...(profile.customModels ?? {}) },
    secret: '',
  };
}

function draftsFrom(reading: AgyServiceProfilesReading): AgyServiceProfileDraft[] {
  return reading.serviceProfiles
    .map(draftFromReading)
    .filter((draft): draft is AgyServiceProfileDraft => draft !== null);
}

async function readAgyServiceProfiles(): Promise<AgyServiceProfilesReading> {
  return readApiJson<AgyServiceProfilesReading>(await authenticatedFetch(AGY_SERVICE_PROFILES_ROUTE));
}

/**
 * The hook. A failed save keeps the drafts (so the operator can fix them) and names whether
 * the failure was a revision conflict or another error.
 */
export function useAgyServiceProfiles(): UseAgyServiceProfilesResult {
  const [reading, setReading] = useState<AgyServiceProfilesReading | null>(null);
  const [drafts, setDrafts] = useState<AgyServiceProfileDraft[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'saving'>('idle');
  const [error, setError] = useState<UseAgyServiceProfilesResult['error']>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    setStatus('loading');
    setError(null);
    try {
      const next = await readAgyServiceProfiles();
      if (!mounted.current) return;
      setReading(next);
      setDrafts(draftsFrom(next));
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

  // The panel mounts only for agy's Models category; one load on mount keeps every render
  // from issuing a second request (React StrictMode's double effect is harmless).
  useEffect(() => {
    void loadRef.current();
  }, []);

  const draftCounter = useRef(0);

  const addProfile = useCallback(() => {
    draftCounter.current += 1;
    const draftKey = `new-${draftCounter.current}`;
    setDrafts((previous) => [
      ...previous,
      {
        draftKey,
        id: '',
        previousId: null,
        label: '',
        kind: 'gateway',
        enabled: true,
        baseUrl: '',
        wireProtocol: 'openai',
        secretFile: '',
        modelProvider: '',
        modelName: '',
        customModels: {},
        secret: '',
      },
    ]);
  }, []);

  const removeProfile = useCallback((draftKey: string) => {
    setDrafts((previous) => previous.filter((draft) => draft.draftKey !== draftKey));
  }, []);

  const updateDraft = useCallback((draftKey: string, patch: Partial<AgyServiceProfileDraft>) => {
    setDrafts((previous) => previous.map((draft) => (draft.draftKey === draftKey ? { ...draft, ...patch } : draft)));
  }, []);

  const save = useCallback(async () => {
    if (reading === null) return;
    setStatus('saving');
    setError(null);
    const body = {
      expectedRevision: reading.revision,
      serviceProfiles: drafts.map((draft) => {
        const profile: Record<string, unknown> = {
          id: draft.id,
          label: draft.label,
          kind: draft.kind,
          enabled: draft.enabled,
          baseUrl: draft.baseUrl,
          wireProtocol: draft.wireProtocol,
          secretFile: draft.secretFile,
        };
        // A rename, and only a rename: the server then carries the stored key across.
        // Sending the unchanged id would make every save a migration of `x.key` onto
        // itself, which is the same bytes twice and nothing to migrate.
        if (draft.previousId !== null && draft.previousId !== draft.id) {
          profile.previousId = draft.previousId;
        }
        if (draft.kind === 'gemini-compatible') {
          profile.modelProvider = draft.modelProvider;
          profile.modelName = draft.modelName;
          profile.customModels = draft.customModels;
        }
        // Write-only: a blank field keeps the stored key and never travels in the body.
        if (draft.secret.trim() !== '') profile.secret = draft.secret;
        return profile;
      }),
    };
    try {
      const next = await readApiJson<AgyServiceProfilesReading>(
        await authenticatedFetch(AGY_SERVICE_PROFILES_ROUTE, {
          method: 'PUT',
          body: JSON.stringify(body),
        }),
      );
      if (!mounted.current) return;
      setReading(next);
      setDrafts(draftsFrom(next));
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
  }, [drafts, reading]);

  const official = useMemo(
    () => reading?.serviceProfiles.find((profile) => profile.kind === 'google-official') ?? null,
    [reading],
  );

  return useMemo(() => ({
    reading,
    drafts,
    status,
    error,
    official,
    load,
    addProfile,
    removeProfile,
    updateDraft,
    save,
  }), [reading, drafts, status, error, official, load, addProfile, removeProfile, updateDraft, save]);
}
