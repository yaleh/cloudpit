/**
 * Settings → Account → GitHub OAuth configuration (Owner only).
 *
 * One reading, one version-checked save. The secret is write-only: the reading
 * carries only `{ set, masked }`, the draft starts blank, and an empty draft secret
 * is omitted from the PUT so the stored value survives an edit of the other fields.
 *
 * The hook is deliberately independent of the Link section: saving bumps a
 * `savedRevision` the tab passes back, so an Owner's save makes the Link block
 * re-read without a reload.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { fetchGithubConfig, saveGithubConfig } from '@/modules/auth';
import type { GithubOAuthConfigReading } from '@/modules/auth';

export type GithubOAuthConfigDraft = {
  clientId: string;
  publicOrigin: string;
  /** Write-only; blank keeps the stored secret. */
  clientSecret: string;
};

export type GithubOAuthConfigError = 'load' | 'save' | 'conflict' | 'forbidden' | null;

export type GithubOAuthConfigController = ReturnType<typeof useGithubOAuthConfig>;

function draftFromReading(reading: GithubOAuthConfigReading): GithubOAuthConfigDraft {
  const browserOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  return {
    clientId: reading.clientId ?? '',
    publicOrigin: reading.publicOrigin ?? browserOrigin,
    clientSecret: '',
  };
}

/** @returns the Owner configuration reading, an editable draft and a versioned save. */
export function useGithubOAuthConfig(csrfToken: string | null, enabled: boolean) {
  const [reading, setReading] = useState<GithubOAuthConfigReading | null>(null);
  const [draft, setDraft] = useState<GithubOAuthConfigDraft | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'saving'>('idle');
  const [error, setError] = useState<GithubOAuthConfigError>(null);
  const [savedRevision, setSavedRevision] = useState(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    if (!enabled) return;
    setStatus('loading');
    setError(null);
    const next = await fetchGithubConfig(csrfToken);
    if (!mounted.current) return;
    if (next === null) {
      setError('load');
    } else {
      setReading(next);
      setDraft(draftFromReading(next));
    }
    setStatus('idle');
  }, [csrfToken, enabled]);

  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    void loadRef.current();
  }, []);

  const updateDraft = useCallback((patch: Partial<GithubOAuthConfigDraft>) => {
    setDraft((previous) => (previous === null ? previous : { ...previous, ...patch }));
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if (draft === null || reading === null) return false;
    setStatus('saving');
    setError(null);
    const result = await saveGithubConfig(csrfToken, {
      clientId: draft.clientId.trim(),
      publicOrigin: draft.publicOrigin.trim(),
      clientSecret: draft.clientSecret,
      expectedVersion: reading.version,
    });
    if (!mounted.current) return false;
    setStatus('idle');
    if (!result.ok) {
      setError(result.status === 409 ? 'conflict' : result.status === 403 ? 'forbidden' : 'save');
      return false;
    }
    setReading(result.reading);
    setDraft(draftFromReading(result.reading));
    setSavedRevision((value) => value + 1);
    return true;
  }, [csrfToken, draft, reading]);

  return { reading, draft, status, error, savedRevision, load, updateDraft, save };
}
