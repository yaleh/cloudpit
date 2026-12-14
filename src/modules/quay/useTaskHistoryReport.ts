import { useCallback, useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { TaskHistoryReportAnswer } from '@/modules/quay/taskHistoryReport';

/** The report reading's transport state, drawn by the project view. */
export type TaskHistoryReportView = {
  status: 'loading' | 'loaded' | 'error';
  reading: TaskHistoryReportAnswer | null;
  /** The server's/transport's stated reason when the reading is unavailable or failed. */
  reason: string | null;
  reload: () => void;
};

type ReportState = Omit<TaskHistoryReportView, 'reload'>;

const EMPTY: ReportState = { status: 'loaded', reading: null, reason: null };

/**
 * Reads one project's latest successful task-history report.
 *
 * The endpoint answers `{ok:true, …}` and `{ok:false, state:"none"|"error", reason}` from the
 * same route, so both are LOADED readings — only a transport failure is `error`. The previous
 * reading is kept while a reload is in flight, which is what lets the surface show a failed
 * refresh beside the last successful report instead of blanking it.
 */
export function useTaskHistoryReport(projectId: string | null): TaskHistoryReportView {
  const [state, setState] = useState<ReportState>(EMPTY);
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

  return { ...state, reload };
}
