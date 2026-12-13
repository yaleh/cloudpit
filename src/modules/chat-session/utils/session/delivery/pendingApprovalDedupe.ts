/**
 * Collapses a `chat_subscribed` snapshot to one entry per permission request.
 *
 * The server deduplicates its own fan-out, but an older server (and a frame a
 * reconnect can still carry) sends one record per provider that read the same
 * shared registry — the same `requestId` twice. The id is what the client
 * settles on, so keeping the FIRST record in its original position is what
 * makes the snapshot render one card and one submission settle the request.
 * Two requests that merely share a question/options but have distinct ids are
 * kept, because each one is answered separately.
 */
import type { PendingPermissionRequest } from '@/shared/types';

export const dedupePendingPermissionRequests = (
  requests: PendingPermissionRequest[],
): PendingPermissionRequest[] => {
  const seenRequestIds = new Set<string>();
  const deduped: PendingPermissionRequest[] = [];
  for (const request of requests) {
    const requestId = request?.requestId;
    if (typeof requestId === 'string') {
      if (seenRequestIds.has(requestId)) continue;
      seenRequestIds.add(requestId);
    }
    deduped.push(request);
  }
  return deduped;
};
