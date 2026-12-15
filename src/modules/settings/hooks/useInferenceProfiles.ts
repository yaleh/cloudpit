import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  errorCode,
  fetchInferenceReading,
  failureText,
  postInferenceTest,
  postInitialDraft,
  putInferenceSettings,
} from '@/modules/settings/hooks/inferenceProfileApi';
import {
  blankDraft,
  draftFrom,
  draftsFrom,
  serverFieldProblem,
  validateDrafts,
} from '@/modules/settings/hooks/inferenceProfileDraft';
import { clearFocusProfile, readFocusProfile } from '@/modules/settings/hooks/inferenceProfileModel';
import type {
  InferenceProfilesError,
  InferenceProfilesResult,
  InferenceSettingsReading,
  InferenceTestReading,
} from '@/modules/settings/hooks/inferenceProfileModel';

/**
 * Settings → Inference: the shared inference document as the panel reads and writes it.
 *
 * ONE DOCUMENT, TWO SOURCES. `GET /api/settings/inference` answers the reading; a PUT replaces
 * the whole profile list and must echo the revision it was read at. The two initial drafts
 * (`defaults` / `legacy`) are reviews only — nothing is written until Save.
 *
 * SECRETS ARE WRITE-ONLY. A draft's `secret` starts blank, travels only in the PUT body when the
 * operator typed one, and is dropped again from the server's answer.
 *
 * Wire shapes live in `inferenceProfileModel.ts`, the draft projection and validation in
 * `inferenceProfileDraft.ts`, the four HTTP calls in `inferenceProfileApi.ts`; this file owns
 * effects and state only.
 */

export type {
  InferenceProfileDraft,
  InferenceProfileReading,
  InferenceProfilesError,
  InferenceProfilesResult,
  InferenceSettingsReading,
  InferenceTestReading,
} from '@/modules/settings/hooks/inferenceProfileModel';
export { validateDrafts } from '@/modules/settings/hooks/inferenceProfileDraft';
/**
 * The hook. A failed save keeps the drafts so the operator can fix them; a revision conflict
 * is reported as such AND reloads the latest reading (the stale editor never overwrites).
 */
export function useInferenceProfiles(): InferenceProfilesResult {
  const [reading, setReading] = useState<InferenceSettingsReading | null>(null);
  const [drafts, setDrafts] = useState<InferenceProfilesResult['drafts']>([]);
  const [status, setStatus] = useState<InferenceProfilesResult['status']>('idle');
  const [error, setError] = useState<InferenceProfilesError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<InferenceTestReading | null>(null);
  const mounted = useRef(true);
  const focusRef = useRef<string | null>(readFocusProfile());

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const applyReading = useCallback((next: InferenceSettingsReading) => {
    setReading(next);
    setDrafts(draftsFrom(next));
    setDirty(false);
    setFieldErrors({});
    setEditingId(null);
  }, []);

  const load = useCallback(async () => {
    setStatus('loading');
    setError(null);
    try {
      const next = await fetchInferenceReading();
      if (!mounted.current) return;
      applyReading(next);
      const focus = focusRef.current;
      focusRef.current = null;
      if (focus === null) return;
      clearFocusProfile();
      if (next.profiles.some((profile) => profile.id === focus)) {
        setEditingId(focus);
        return;
      }
      // The report panel asked for a profile that does not exist yet: open the default review
      // with that profile editable, or add a blank duplicate when the document already exists.
      if (next.source === 'file') {
        setDrafts((previous) => [...previous, { ...blankDraft(), id: focus }]);
        setDirty(true);
        setEditingId(focus);
      } else {
        const draft = await postInitialDraft('defaults');
        if (!mounted.current) return;
        setDrafts(draft.profiles.map(draftFrom));
        setDirty(true);
        setEditingId(focus);
      }
    } catch (failure) {
      if (!mounted.current) return;
      setError({ kind: 'load', code: errorCode(failure), message: failureText(failure) });
    } finally {
      if (mounted.current) setStatus('idle');
    }
  }, [applyReading]);

  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; }, [load]);
  useEffect(() => { void loadRef.current(); }, []);

  const startDraft = useCallback(async (source: 'defaults' | 'legacy') => {
    setStatus('drafting');
    setError(null);
    setFieldErrors({});
    try {
      const draft = await postInitialDraft(source);
      if (!mounted.current) return;
      setDrafts(draft.profiles.map(draftFrom));
      setDirty(true);
      setTestResult(null);
    } catch (failure) {
      if (!mounted.current) return;
      setError({ kind: 'draft', code: errorCode(failure), message: failureText(failure) });
    } finally {
      if (mounted.current) setStatus('idle');
    }
  }, []);

  const addProfile = useCallback(() => {
    // A stable, unique provisional id keeps two unsaved rows from editing each other; the
    // operator is expected to rename it before saving.
    const used = new Set(drafts.map((draft) => draft.id));
    let ordinal = drafts.length + 1;
    while (used.has(`profile-${ordinal}`)) ordinal += 1;
    const id = `profile-${ordinal}`;
    setDrafts((previous) => [...previous, { ...blankDraft(), id }]);
    setEditingId(id);
    setDirty(true);
  }, [drafts]);

  const updateDraft = useCallback((id: string, patch: Partial<InferenceProfilesResult['drafts'][number]>) => {
    setDrafts((previous) => previous.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)));
    setDirty(true);
    setFieldErrors((previous) => {
      const next: Record<string, string> = {};
      for (const [key, value] of Object.entries(previous)) if (!key.startsWith(`${id}.`)) next[key] = value;
      return next;
    });
  }, []);

  const removeDraft = useCallback((id: string) => {
    setDrafts((previous) => previous.filter((draft) => draft.id !== id));
    setDirty(true);
  }, []);

  const validate = useCallback((id?: string) => {
    const problems = validateDrafts(drafts);
    const scoped = id === undefined
      ? problems
      : Object.fromEntries(Object.entries(problems).filter(([key]) => key.startsWith(`${id}.`)));
    setFieldErrors((previous) => ({ ...previous, ...scoped }));
    return scoped;
  }, [drafts]);

  const save = useCallback(async () => {
    if (reading === null) return;
    const problems = validateDrafts(drafts);
    if (Object.keys(problems).length > 0) {
      setFieldErrors(problems);
      setError({ kind: 'save', code: 'profile-invalid', message: 'Fix the highlighted fields before saving.' });
      return;
    }
    setStatus('saving');
    setError(null);
    setFieldErrors({});
    try {
      const next = await putInferenceSettings(reading.revision, drafts);
      if (!mounted.current) return;
      applyReading(next);
      setTestResult(null);
    } catch (failure) {
      if (!mounted.current) return;
      const code = errorCode(failure);
      if (code === 'REVISION_CONFLICT' || (failure as { status?: unknown })?.status === 409) {
        setError({ kind: 'conflict', code, message: failureText(failure) });
        // Reload the latest reading instead of overwriting it; the stale draft is dropped.
        try {
          const latest = await fetchInferenceReading();
          if (mounted.current) applyReading(latest);
        } catch {
          // The conflict is already on screen; the next load retries the reading.
        }
        return;
      }
      const named = serverFieldProblem(failureText(failure));
      if (named.field !== null) {
        const id = named.id ?? drafts[0]?.id ?? '';
        setFieldErrors((previous) => ({ ...previous, [`${id}.${named.field}`]: code ?? 'profile-invalid' }));
      }
      setError({ kind: 'save', code, message: failureText(failure) });
    } finally {
      if (mounted.current) setStatus('idle');
    }
  }, [applyReading, drafts, reading]);

  const testProfile = useCallback(async (id: string) => {
    const draft = drafts.find((candidate) => candidate.id === id);
    if (draft === undefined) return;
    const problems = validateDrafts([draft]);
    if (Object.keys(problems).length > 0) {
      setFieldErrors((previous) => ({ ...previous, ...problems }));
      setError({ kind: 'test', code: 'profile-invalid', message: 'Fix the highlighted fields before testing.' });
      return;
    }
    setStatus('testing');
    setError(null);
    setTestResult(null);
    try {
      const result = await postInferenceTest(draft);
      if (mounted.current) setTestResult(result);
    } catch (failure) {
      if (mounted.current) {
        setError({ kind: 'test', code: errorCode(failure), message: failureText(failure) });
      }
    } finally {
      if (mounted.current) setStatus('idle');
    }
  }, [drafts]);

  return useMemo(() => ({
    reading,
    drafts,
    status,
    error,
    fieldErrors,
    dirty,
    editingId,
    testResult,
    load,
    setEditing: setEditingId,
    startDraft,
    addProfile,
    updateDraft,
    removeDraft,
    validate,
    save,
    testProfile,
  }), [
    reading, drafts, status, error, fieldErrors, dirty, editingId, testResult,
    load, startDraft, addProfile, updateDraft, removeDraft, validate, save, testProfile,
  ]);
}
