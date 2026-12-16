import { useCallback, useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { TaskHistoryReportAnswer } from '@/modules/quay/taskHistoryReportModel';

/** The report generation job's state (THSR-005), mirrored from the server's polling route. */
export type TaskHistoryGenerationStatus = 'idle' | 'running' | 'succeeded' | 'failed';

export type TaskHistoryGeneration = {
  status: TaskHistoryGenerationStatus;
  runId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  code: string | null;
  message: string | null;
};

export const IDLE_GENERATION: TaskHistoryGeneration = {
  status: 'idle',
  runId: null,
  startedAt: null,
  finishedAt: null,
  code: null,
  message: null,
};

/** The report reading's transport state, drawn by the project view. */
export type TaskHistoryReportView = {
  status: 'loading' | 'loaded' | 'error';
  reading: TaskHistoryReportAnswer | null;
  /** The server's/transport's stated reason when the reading is unavailable or failed. */
  reason: string | null;
  reload: () => void;
  /** Starts a background generation; a refusal leaves the in-flight state visible. */
  generate: () => void;
  generation: TaskHistoryGeneration;
};

type ReportState = Omit<TaskHistoryReportView, 'reload' | 'generate' | 'generation'>;

const EMPTY: ReportState = { status: 'loaded', reading: null, reason: null };
/** Poll cadence while a job runs; the HTTP request has already returned. */
const POLL_MS = 600;

/**
 * Reads one project's latest successful task-history report and drives its manual generation.
 *
 * The endpoint answers `{ok:true, …}` and `{ok:false, state:"none"|"error", reason}` from the
 * same route, so both are LOADED readings — only a transport failure is `error`. The previous
 * reading is kept while a reload is in flight, which is what lets the surface show a failed
 * refresh beside the last successful report instead of blanking it.
 *
 * GENERATION. `generate()` POSTs once and then polls `GET …/generation` while the job is
 * `running`; on a terminal state it reloads the reading automatically, so a successful run
 * appears and a failed one is reported beside the preserved success.
 */
export function useTaskHistoryReport(projectId: string | null): TaskHistoryReportView {
  const [state, setState] = useState<ReportState>(EMPTY);
  const [generation, setGeneration] = useState<TaskHistoryGeneration>(IDLE_GENERATION);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (projectId === null) {
      setState(EMPTY);
      return;
    }
    let cancelled = false;
    setState((previous) => ({ status: 'loading', reading: previous.reading, reason: null }));
    void (async () => {
      try {
        const response = await api.quayTaskHistoryReport(projectId);
        const body = (await response.json().catch(() => null)) as TaskHistoryReportAnswer | null;
        if (cancelled) return;
        if (body === null) {
          setState({ status: 'error', reading: null, reason: `http-${response.status}` });
          return;
        }
        setState({ status: 'loaded', reading: body, reason: body.ok ? null : body.reason });
      } catch (error) {
        if (!cancelled) {
          setState({
            status: 'error',
            reading: null,
            reason: error instanceof Error ? error.message : 'request-failed',
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, nonce]);

  // A reload of the project adopts whatever job the server already has (running, terminal or
  // idle). This is what keeps the button disabled after a page refresh mid-generation.
  useEffect(() => {
    if (projectId === null) {
      setGeneration(IDLE_GENERATION);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const response = await api.quayTaskHistoryReportGeneration(projectId);
        const body = (await response.json().catch(() => null)) as { generation?: TaskHistoryGeneration } | null;
        if (!cancelled && body?.generation !== undefined) setGeneration(body.generation);
      } catch {
        /* the reading route remains; a missing status is not a transport error of the report */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const generate = useCallback(() => {
    if (projectId === null || generation.status === 'running') return;
    setGeneration({ status: 'running', runId: null, startedAt: null, finishedAt: null, code: null, message: null });
    void (async () => {
      try {
        const response = await api.quayTaskHistoryReportRefresh(projectId);
        const body = (await response.json().catch(() => null)) as
          | { ok?: boolean; runId?: string; startedAt?: string; reason?: string }
          | null;
        if (response.status === 202) {
          setGeneration({
            status: 'running',
            runId: typeof body?.runId === 'string' ? body.runId : null,
            startedAt: typeof body?.startedAt === 'string' ? body.startedAt : null,
            finishedAt: null,
            code: null,
            message: null,
          });
          return;
        }
        if (response.status === 409) {
          // Another run owns the project; polling will pick its terminal state up.
          setGeneration({ status: 'running', runId: null, startedAt: null, finishedAt: null, code: null, message: null });
          return;
        }
        setGeneration({
          status: 'failed',
          runId: null,
          startedAt: null,
          finishedAt: null,
          code: typeof body?.reason === 'string' ? body.reason : `http-${response.status}`,
          message: 'the generation request was refused',
        });
      } catch (error) {
        setGeneration({
          status: 'failed',
          runId: null,
          startedAt: null,
          finishedAt: null,
          code: 'request-failed',
          message: error instanceof Error ? error.message : 'the generation request failed',
        });
      }
    })();
  }, [projectId, generation.status]);

  useEffect(() => {
    if (projectId === null || generation.status !== 'running') return;
    let cancelled = false;
    const tick = async (): Promise<void> => {
      try {
        const response = await api.quayTaskHistoryReportGeneration(projectId);
        const body = (await response.json().catch(() => null)) as { generation?: TaskHistoryGeneration } | null;
        if (cancelled || body?.generation === undefined) return;
        setGeneration(body.generation);
        if (body.generation.status !== 'running') reload();
      } catch {
        /* keep polling; a transient poll failure is not a job failure */
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [projectId, generation.status, reload]);

  return { ...state, reload, generate, generation };
}
