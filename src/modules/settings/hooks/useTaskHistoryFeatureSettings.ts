import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { authenticatedFetch, readApiJson } from '@/shared/api';

/**
 * Settings → Inference: the server-level task-history feature block.
 *
 * The file is the one the generation run reads when the project has no `.quay` override (an
 * explicit `CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS` path still wins). The reading reports that
 * precedence and any project-local override, so the panel can name it without ever rewriting
 * the project file.
 *
 * The server owns validation: the save is parsed by the runtime's `readTaskHistoryFeatureSettings`
 * before it is written, and a stale save is a readable 409. The draft validation here is only to
 * keep obvious typing mistakes from making a round trip.
 */

export const TASK_HISTORY_FEATURE_ROUTE = '/api/settings/inference/task-history';

export type TaskHistoryFeatureSource = 'env' | 'project' | 'server' | 'defaults';

export type TaskHistoryFeatureOverrides = {
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
  budget?: { callsPerMinute?: number; callsPerDay?: number; maxOutputTokensPerRun?: number };
};
export type TaskHistoryFeatureSettings = {
  profileId: string;
  batchSize: number;
  maxSectionChars: number;
  overrides: TaskHistoryFeatureOverrides;
};
export type TaskHistoryProjectReading = {
  projectId: string;
  projectPath: string;
  overridePresent: boolean;
  effectiveSource: TaskHistoryFeatureSource;
  effective: TaskHistoryFeatureSettings | null;
  problem: string | null;
};
export type TaskHistoryFeatureReading = {
  revision: string;
  source: 'server' | 'defaults';
  settings: TaskHistoryFeatureSettings;
  envConfigured: boolean;
  problem: string | null;
  project: TaskHistoryProjectReading | null;
};
/** The editable projection: every numeric input is a string until Save turns it back. */
export type TaskHistoryFeatureDraft = {
  profile: string;
  model: string;
  maxOutputTokens: string;
  temperature: string;
  batchSize: string;
  maxSectionChars: string;
  callsPerMinute: string;
  callsPerDay: string;
  maxOutputTokensPerRun: string;
};
export type TaskHistoryFeatureError = {
  kind: 'load' | 'save' | 'conflict';
  code: string | null;
  message: string;
};
export type UseTaskHistoryFeatureSettingsResult = {
  reading: TaskHistoryFeatureReading | null;
  draft: TaskHistoryFeatureDraft;
  status: 'idle' | 'loading' | 'saving';
  error: TaskHistoryFeatureError | null;
  fieldErrors: Record<string, string>;
  dirty: boolean;
  load: () => Promise<void>;
  updateDraft: (patch: Partial<TaskHistoryFeatureDraft>) => void;
  validate: () => Record<string, string>;
  save: () => Promise<void>;
};
function draftOf(settings: TaskHistoryFeatureSettings): TaskHistoryFeatureDraft {
  return {
    profile: settings.profileId,
    model: settings.overrides.model ?? '',
    maxOutputTokens: settings.overrides.maxOutputTokens === undefined ? '' : String(settings.overrides.maxOutputTokens),
    temperature: settings.overrides.temperature === undefined ? '' : String(settings.overrides.temperature),
    batchSize: String(settings.batchSize),
    maxSectionChars: String(settings.maxSectionChars),
    callsPerMinute: settings.overrides.budget?.callsPerMinute === undefined ? '' : String(settings.overrides.budget.callsPerMinute),
    callsPerDay: settings.overrides.budget?.callsPerDay === undefined ? '' : String(settings.overrides.budget.callsPerDay),
    maxOutputTokensPerRun: settings.overrides.budget?.maxOutputTokensPerRun === undefined
      ? ''
      : String(settings.overrides.budget.maxOutputTokensPerRun),
  };
}

function positiveIntegerField(draft: TaskHistoryFeatureDraft, field: keyof TaskHistoryFeatureDraft, out: Record<string, string>): void {
  const raw = draft[field].trim();
  if (raw === '') {
    if (field === 'batchSize' || field === 'maxSectionChars') out[field] = 'required';
    return;
  }
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) out[field] = 'positive-integer';
}

/** Mirrors only the shape the runtime refuses; the server remains the authority. */
export function validateTaskHistoryFeatureDraft(draft: TaskHistoryFeatureDraft): Record<string, string> {
  const problems: Record<string, string> = {};
  if (draft.profile.trim() === '') problems.profile = 'required';
  for (const field of ['batchSize', 'maxSectionChars', 'callsPerMinute', 'callsPerDay', 'maxOutputTokensPerRun'] as const) {
    positiveIntegerField(draft, field, problems);
  }
  if (draft.model.trim() === '' && draft.model.length > 0) problems.model = 'invalid';
  return problems;
}
function routeFor(projectId: string | null): string {
  return projectId === null
    ? TASK_HISTORY_FEATURE_ROUTE
    : `${TASK_HISTORY_FEATURE_ROUTE}?projectId=${encodeURIComponent(projectId)}`;
}

function failureText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

function errorCode(failure: unknown): string | null {
  const code = (failure as { code?: unknown })?.code;
  return typeof code === 'string' ? code : null;
}

/** The field a server refusal names, so the message lands beside its input. */
function namedField(message: string): string | null {
  const match = /(batchSize|maxSectionChars|budget\.[a-zA-Z]+|temperature|maxOutputTokens|model|profile)/.exec(message);
  return match === null ? null : match[1] ?? null;
}

function optionalNumber(value: string): number | undefined {
  return value.trim() === '' ? undefined : Number(value);
}

function bodyOf(draft: TaskHistoryFeatureDraft, expectedRevision: string): Record<string, unknown> {
  const budget: Record<string, number> = {};
  const callsPerMinute = optionalNumber(draft.callsPerMinute);
  const callsPerDay = optionalNumber(draft.callsPerDay);
  const runTokens = optionalNumber(draft.maxOutputTokensPerRun);
  if (callsPerMinute !== undefined) budget.callsPerMinute = callsPerMinute;
  if (callsPerDay !== undefined) budget.callsPerDay = callsPerDay;
  if (runTokens !== undefined) budget.maxOutputTokensPerRun = runTokens;
  return {
    expectedRevision,
    profile: draft.profile.trim(),
    ...(draft.model.trim() === '' ? {} : { model: draft.model.trim() }),
    ...(optionalNumber(draft.maxOutputTokens) === undefined ? {} : { maxOutputTokens: Number(draft.maxOutputTokens) }),
    ...(optionalNumber(draft.temperature) === undefined ? {} : { temperature: Number(draft.temperature) }),
    ...(Object.keys(budget).length === 0 ? {} : { budget }),
    batchSize: Number(draft.batchSize),
    maxSectionChars: Number(draft.maxSectionChars),
  };
}

export function useTaskHistoryFeatureSettings(
  options: { projectId?: string | null } = {},
): UseTaskHistoryFeatureSettingsResult {
  const projectId = options.projectId ?? null;
  const [reading, setReading] = useState<TaskHistoryFeatureReading | null>(null);
  const [draft, setDraft] = useState<TaskHistoryFeatureDraft>(() => draftOf({
    profileId: 'task-history', batchSize: 4, maxSectionChars: 4000, overrides: {},
  }));
  const [status, setStatus] = useState<'idle' | 'loading' | 'saving'>('idle');
  const [error, setError] = useState<TaskHistoryFeatureError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const apply = useCallback((next: TaskHistoryFeatureReading) => {
    setReading(next);
    setDraft(draftOf(next.settings));
    setDirty(false);
    setFieldErrors({});
  }, []);

  const load = useCallback(async () => {
    setStatus('loading');
    setError(null);
    try {
      const next = await readApiJson<TaskHistoryFeatureReading>(await authenticatedFetch(routeFor(projectId)));
      if (mounted.current) apply(next);
    } catch (failure) {
      if (mounted.current) setError({ kind: 'load', code: errorCode(failure), message: failureText(failure) });
    } finally {
      if (mounted.current) setStatus('idle');
    }
  }, [apply, projectId]);

  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; }, [load]);
  useEffect(() => { void loadRef.current(); }, []);

  const updateDraft = useCallback((patch: Partial<TaskHistoryFeatureDraft>) => {
    setDraft((previous) => ({ ...previous, ...patch }));
    setDirty(true);
    setFieldErrors((previous) => {
      const next = { ...previous };
      for (const key of Object.keys(patch)) delete next[key];
      return next;
    });
  }, []);

  const validate = useCallback(() => {
    const problems = validateTaskHistoryFeatureDraft(draft);
    setFieldErrors(problems);
    return problems;
  }, [draft]);

  const save = useCallback(async () => {
    if (reading === null) return;
    const problems = validateTaskHistoryFeatureDraft(draft);
    if (Object.keys(problems).length > 0) {
      setFieldErrors(problems);
      setError({ kind: 'save', code: 'profile-invalid', message: 'Fix the highlighted fields before saving.' });
      return;
    }
    setStatus('saving');
    setError(null);
    setFieldErrors({});
    try {
      const next = await readApiJson<TaskHistoryFeatureReading>(await authenticatedFetch(routeFor(projectId), {
        method: 'PUT',
        body: JSON.stringify(bodyOf(draft, reading.revision)),
      }));
      if (!mounted.current) return;
      apply(next);
    } catch (failure) {
      if (!mounted.current) return;
      const code = errorCode(failure);
      if (code === 'REVISION_CONFLICT' || (failure as { status?: unknown })?.status === 409) {
        setError({ kind: 'conflict', code, message: failureText(failure) });
        try {
          const latest = await readApiJson<TaskHistoryFeatureReading>(await authenticatedFetch(routeFor(projectId)));
          if (mounted.current) apply(latest);
        } catch {
          // The conflict is on screen; the next load retries the reading.
        }
        return;
      }
      const field = namedField(failureText(failure));
      if (field !== null) setFieldErrors((previous) => ({ ...previous, [field]: code ?? 'profile-invalid' }));
      setError({ kind: 'save', code, message: failureText(failure) });
    } finally {
      if (mounted.current) setStatus('idle');
    }
  }, [apply, draft, projectId, reading]);

  return useMemo(() => ({
    reading, draft, status, error, fieldErrors, dirty, load, updateDraft, validate, save,
  }), [reading, draft, status, error, fieldErrors, dirty, load, updateDraft, validate, save]);
}
