import { useCallback, useEffect, useState } from 'react';

import { api, readApiJson } from '@/shared/api';

export type CleanupSummary = {
  totalProjects: number;
  activeProjects: number;
  archivedProjects: number;
  hiddenProjects: number;
  temporaryProjects: number;
  missingOnDisk: number;
  totalSessions: number;
  temporarySessions: number;
};

export type CleanupPreview = {
  selectionToken: string;
  rules: string[];
  totals: { projects: number; sessions: number; transcripts: number; bytes: number };
  projects: Array<{ projectId: string; path: string; displayName: string; dirMissing: boolean; ephemeralKind: string | null }>;
  sessions: Array<{ sessionId: string; provider: string; projectPath: string | null }>;
  skipped: Array<{ kind: string; id: string; reason: string }>;
};

export type CleanupJob = {
  jobId: string;
  mode: 'hide' | 'delete';
  status: 'queued' | 'running' | 'completed' | 'cancelled';
  total: number;
  completed: number;
  items: Array<{ kind: string; id: string; action: string; reason?: string }>;
};

type Envelope<T> = { success: boolean; data: T };

async function readData<T>(response: Promise<Response>): Promise<T> {
  return (await readApiJson<Envelope<T>>(await response)).data;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The cleanup center's data face: a census, a frozen preview, and the job the
 * preview authorizes. A job is polled to a terminal status here so the panel
 * can show per-item results without a second event channel.
 */
export function useCleanupCandidates() {
  const [summary, setSummary] = useState<CleanupSummary | null>(null);
  const [preview, setPreview] = useState<CleanupPreview | null>(null);
  const [job, setJob] = useState<CleanupJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setSummary(await readData<CleanupSummary>(api.projectMaintenanceSummary()));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const runPreview = useCallback(async (rules: string[]) => {
    setBusy(true);
    setError(null);
    setJob(null);
    try {
      const payload = await readData<{ preview: CleanupPreview }>(api.previewProjectMaintenance(rules));
      setPreview(payload.preview);
      return payload.preview;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const runJob = useCallback(async (mode: 'hide' | 'delete') => {
    if (!preview) return null;
    setBusy(true);
    setError(null);
    try {
      const started = await readData<{ jobId: string }>(api.startProjectMaintenanceJob({
        selectionToken: preview.selectionToken,
        mode,
      }));
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const payload = await readData<{ job: CleanupJob }>(api.projectMaintenanceJob(started.jobId));
        setJob(payload.job);
        if (payload.job.status === 'completed' || payload.job.status === 'cancelled') break;
        await wait(100);
      }
      await refresh();
      return started.jobId;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      return null;
    } finally {
      setBusy(false);
    }
  }, [preview, refresh]);

  return { summary, preview, job, busy, error, refresh, runPreview, runJob };
}
