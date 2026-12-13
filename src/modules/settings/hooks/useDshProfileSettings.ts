import { useCallback, useEffect, useRef, useState } from 'react';

import { authenticatedFetch, readApiJson } from '@/shared/api';

const DSH_PROFILE_ROUTE = '/api/settings/dsh/profile';

export type DshProfileReading = {
  profile: {
    endpoint: { kind: 'official' | 'litellm'; baseURL: string; model: string };
    credentialRef: string | null;
  };
  revision: string;
  credential: { set: boolean; masked: string };
  path: string;
  warnings: string[];
};

export type DshProfileWrite = {
  expectedRevision: string;
  profile: Pick<DshProfileReading['profile'], 'endpoint'>;
  apiKey?: string;
  removeCredential?: boolean;
};

export type UseDshProfileSettings = {
  reading: DshProfileReading | null;
  kind: 'official' | 'litellm';
  baseURL: string;
  model: string;
  apiKey: string;
  status: 'loading' | 'saving' | 'ready';
  error: string | null;
  update: (patch: { kind?: 'official' | 'litellm'; baseURL?: string; model?: string; apiKey?: string }) => void;
  load: () => Promise<void>;
  save: (removeCredential?: boolean) => Promise<void>;
};

export function useDshProfileSettings(): UseDshProfileSettings {
  const [reading, setReading] = useState<DshProfileReading | null>(null);
  const [kind, setKind] = useState<'official' | 'litellm'>('official');
  const [baseURL, setBaseURL] = useState('');
  const [model, setModel] = useState('deepseek-v4-flash');
  const [apiKey, setApiKey] = useState('');
  const [status, setStatus] = useState<'loading' | 'saving' | 'ready'>('loading');
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    setStatus('loading');
    setError(null);
    try {
      const next = await readApiJson<DshProfileReading>(await authenticatedFetch(DSH_PROFILE_ROUTE));
      if (!mounted.current) return;
      setReading(next);
      setKind(next.profile.endpoint.kind);
      setBaseURL(next.profile.endpoint.kind === 'litellm' ? next.profile.endpoint.baseURL : '');
      setModel(next.profile.endpoint.model);
      setApiKey('');
      setStatus('ready');
    } catch (failure) {
      if (!mounted.current) return;
      setError(failure instanceof Error ? failure.message : String(failure));
      setStatus('ready');
    }
  }, []);

  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; }, [load]);
  useEffect(() => { void loadRef.current(); }, []);

  const update = useCallback((patch: { kind?: 'official' | 'litellm'; baseURL?: string; model?: string; apiKey?: string }) => {
    if (patch.kind !== undefined) setKind(patch.kind);
    if (patch.baseURL !== undefined) setBaseURL(patch.baseURL);
    if (patch.model !== undefined) setModel(patch.model);
    if (patch.apiKey !== undefined) setApiKey(patch.apiKey);
  }, []);

  const save = useCallback(async (removeCredential = false) => {
    if (reading === null) return;
    setStatus('saving');
    setError(null);
    const endpoint = {
      kind,
      baseURL: kind === 'official' ? 'https://api.deepseek.com/anthropic' : baseURL.trim(),
      model: model.trim(),
    } as const;
    const body: DshProfileWrite = {
      expectedRevision: reading.revision,
      profile: { endpoint },
      ...(apiKey.trim() === '' || removeCredential ? {} : { apiKey }),
      ...(removeCredential ? { removeCredential: true } : {}),
    };
    try {
      const next = await readApiJson<DshProfileReading>(await authenticatedFetch(DSH_PROFILE_ROUTE, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'if-match': `"${reading.revision}"` },
        body: JSON.stringify(body),
      }));
      if (!mounted.current) return;
      setReading(next);
      setApiKey('');
      setStatus('ready');
    } catch (failure) {
      if (!mounted.current) return;
      setError(failure instanceof Error ? failure.message : String(failure));
      setStatus('ready');
    }
  }, [apiKey, baseURL, kind, model, reading]);

  return { reading, kind, baseURL, model, apiKey, status, error, update, load, save };
}
