/**
 * The single `api` endpoint map: `apiCore` (auth … taskmaster) and `apiTail` (user … notices)
 * composed into the object every call site imports.
 *
 * WHY IT IS ITS OWN MODULE. `voiceConfig.ts` needs `api` for the settings document, and the
 * barrel `index.ts` value-imports `voiceConfig.ts` for the transcription path — so while `api`
 * lived in `index.ts` those two files formed a file-level value SCC that the directory-level
 * cycle ratchets cannot see. `voiceConfig.ts` now imports `./client`; nothing in that chain
 * points back at the barrel, so the SCC is gone while every consumer keeps its existing import
 * (`index.ts` re-exports `api` unchanged).
 */
import { apiCore } from '@/shared/api/clientCore';
import { apiTail } from '@/shared/api/clientTail';
import { get, post } from '@/shared/api/requests';

export const api = {
  ...apiCore,
  ...apiTail,
  /**
   * The Cockpit project view's task-history semantic report (THSR-004).
   *
   * WHY IT IS COMPOSED HERE: `clientCore.ts` is at its pinned oversize baseline and may not
   * grow. This module is the composition seam and is not in that census, so the one extra
   * endpoint keeps the pinned file's reading flat.
   *
   * Returned as the raw `Response`: the endpoint answers a successful reading and a
   * `{ok:false, state}` document from the same route, and the caller must draw "no report"
   * or "store unreadable" instead of treating both as a transport error.
   */
  quayTaskHistoryReport: (projectId: string) =>
    get(`/api/quay/${encodeURIComponent(projectId)}/task-history-report`),
  /**
   * THSR-005: the manual generation trigger and its polling reading.
   *
   * The POST answers 202 with `{runId, status:"running"}` before generation finishes, or 409
   * `generation-in-flight`; the GET answers the job's current state. Both are returned raw for
   * the same reason as the reading route — the caller decides from the status and body.
   */
  quayTaskHistoryReportRefresh: (projectId: string) =>
    post(`/api/quay/${encodeURIComponent(projectId)}/task-history-report/refresh`),
  quayTaskHistoryReportGeneration: (projectId: string) =>
    get(`/api/quay/${encodeURIComponent(projectId)}/task-history-report/generation`),
};
