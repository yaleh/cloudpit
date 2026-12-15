import type { NormalizedMessage } from '@/shared/types';
import { isLiveRowId } from '@/modules/chat-transcript';

const LOCAL_USER_DEDUPE_WINDOW_MS = 5 * 60 * 1000;
const LOCAL_USER_DEDUPE_CLOCK_SKEW_MS = 10_000;
const LOCAL_ATTACHMENT_ONLY_DEDUPE_WINDOW_MS = 30_000;

type UserTurnFingerprint = {
  text: string;
  imageCount: number;
  fileCount: number;
};

function userTurnFingerprint(message: NormalizedMessage): UserTurnFingerprint | null {
  if (message.kind !== 'text' || message.role !== 'user') return null;

  const text = (message.content || '').trim();
  const imageCount = Array.isArray(message.images) ? message.images.length : 0;
  const fileCount = Array.isArray(message.files) ? message.files.length : 0;
  if (!text && imageCount === 0 && fileCount === 0) return null;

  return { text, imageCount, fileCount };
}

function userTurnFingerprintsMatch(
  local: UserTurnFingerprint,
  server: UserTurnFingerprint,
): boolean {
  return (
    local.text === server.text
    && local.imageCount === server.imageCount
    && local.fileCount === server.fileCount
  );
}

function readMessageTime(message: NormalizedMessage): number | null {
  const time = Date.parse(message.timestamp);
  return Number.isFinite(time) ? time : null;
}

/**
 * True for a row this client minted as an optimistic echo — the `local_…` id
 * `addMessage` hands back. A row with no string id is not one of them: it cannot
 * be this client's optimistic row, and reading `startsWith` off an absent id
 * would throw out of the merge.
 */
function isLocalOptimisticRow(message: NormalizedMessage): boolean {
  return typeof message.id === 'string' && message.id.startsWith('local_');
}

/**
 * True for a row the server wrote (a persisted turn), as opposed to one this
 * client minted optimistically (`local_…`) or streams live (`live:…`). Those are
 * the only rows that can retire an optimistic echo — one local row must never be
 * paired with another.
 */
function isPersistedRow(message: NormalizedMessage): boolean {
  return typeof message.id === 'string'
    && !message.id.startsWith('local_')
    && !isLiveRowId(message.id);
}

function findServerEchoForLocalUser(
  localMessage: NormalizedMessage,
  candidates: NormalizedMessage[],
  claimedServerIds: Set<string>,
  firstEligibleIndex: number,
): NormalizedMessage | null {
  const localFingerprint = userTurnFingerprint(localMessage);
  const localTime = readMessageTime(localMessage);
  if (!localFingerprint || localTime === null) {
    return null;
  }

  const dedupeWindow = localFingerprint.text
    ? LOCAL_USER_DEDUPE_WINDOW_MS
    : LOCAL_ATTACHMENT_ONLY_DEDUPE_WINDOW_MS;
  let closestMatch: NormalizedMessage | null = null;
  let closestTimeDifference = Number.POSITIVE_INFINITY;

  for (let index = firstEligibleIndex; index < candidates.length; index++) {
    const candidate = candidates[index];
    if (claimedServerIds.has(candidate.id)) {
      continue;
    }

    const candidateFingerprint = userTurnFingerprint(candidate);
    if (!candidateFingerprint || !userTurnFingerprintsMatch(localFingerprint, candidateFingerprint)) {
      continue;
    }

    const candidateTime = readMessageTime(candidate);
    if (
      candidateTime === null
      || candidateTime < localTime - LOCAL_USER_DEDUPE_CLOCK_SKEW_MS
      || candidateTime - localTime > dedupeWindow
    ) {
      continue;
    }

    const timeDifference = Math.abs(candidateTime - localTime);
    if (timeDifference < closestTimeDifference) {
      closestMatch = candidate;
      closestTimeDifference = timeDifference;
    }
  }

  return closestMatch;
}

/**
 * Removes local optimistic user rows once a corresponding persisted turn is
 * available. Matches are one-to-one so repeated sends cannot claim one row.
 *
 * The persisted copy can reach this client two ways, and either is enough. The
 * REST history page puts it in `serverMessages`; the server also pushes the
 * user's own persisted turn over the socket, where it lands in
 * `realtimeMessages` as a row the client did not mint. A send whose echo arrives
 * on the socket before the next history refresh would otherwise be drawn twice —
 * the optimistic row beside its own persisted copy — which is exactly the
 * duplicate a retried send must never produce.
 *
 * `serverWindowStart` is the absolute subscript of `serverMessages[0]` in the
 * full history. `replacesAfterRowCount` is absolute, so the page index it names
 * is `floor - serverWindowStart`; without the origin, a window that slid between
 * the cut and this read points the floor past the row it should retire.
 */
export function removeOptimisticUserEchoes(
  serverMessages: NormalizedMessage[],
  realtimeMessages: NormalizedMessage[],
  serverWindowStart = 0,
): NormalizedMessage[] {
  const claimedServerIds = new Set<string>();

  // Persisted rows that are already in the realtime list are echo candidates
  // too. Only persisted rows qualify: an optimistic (`local_…`) row must never
  // retire another, or two real sends of the same words would collapse.
  const realtimeEchoCandidates = realtimeMessages.filter(isPersistedRow);

  return realtimeMessages.filter((message) => {
    // A row that is not one of this client's optimistic echoes is passed through
    // untouched. The guard is also what keeps a malformed realtime row (a control
    // frame that reached the store, a partial frame) from aborting the whole
    // merge: `id.startsWith` on an absent id throws, and the throw escapes
    // `computeMerged`, so one bad row would freeze every later refresh.
    if (!isLocalOptimisticRow(message)) {
      return true;
    }

    // The echo of an edited message may only be retired by a row that was not in
    // the transcript when the cut was made. Text and a time window are not enough
    // for it: a rewind that branches re-stamps every surviving turn to the moment
    // of the copy, so an earlier turn with the same words — "yes", "continue",
    // the typo being corrected — lands inside the window and would retire the
    // message the user just sent. The floor is an absolute history subscript, so
    // it is translated into this page's coordinates before it becomes a lower
    // bound; a window that starts after the floor simply has no eligible row.
    const firstEligibleIndex = Math.max(
      0,
      (message.replacesAfterRowCount ?? 0) - serverWindowStart,
    );
    const serverEcho = findServerEchoForLocalUser(
      message,
      serverMessages,
      claimedServerIds,
      firstEligibleIndex,
    );
    if (serverEcho) {
      claimedServerIds.add(serverEcho.id);
      return false;
    }

    const realtimeEcho = findServerEchoForLocalUser(
      message,
      realtimeEchoCandidates,
      claimedServerIds,
      0,
    );
    if (realtimeEcho) {
      claimedServerIds.add(realtimeEcho.id);
      return false;
    }

    return true;
  });
}

function isToolRow(message: NormalizedMessage): boolean {
  return message.kind === 'tool_use' || message.kind === 'tool_result';
}

function isAssistantTextRow(message: NormalizedMessage): boolean {
  return message.kind === 'text' && message.role === 'assistant';
}

/**
 * Folds a client-streamed assistant row into the persisted echo of the SAME
 * reply when an intervening tool row made them non-adjacent.
 *
 * Providers that publish no `blockKey` (codex / cursor / opencode, and any
 * older server) leave "one reply, two rows" as the only identity: a live row
 * this client minted and a persisted row of the same turn with the same text.
 * The pairing is scoped to one turn (between its opening user row and the next)
 * and is one-to-one, so a turn that genuinely says the same thing twice keeps
 * both rows. Both rows must be unkeyed (a block-keyed live row is settled by
 * its own path), only a settled live row is foldable (an in-flight
 * `stream_delta` must keep streaming), and nothing but tool rows may sit
 * between the pair. The survivor keeps the client row's id — the transcript's
 * React key, which handing to the echo would re-key — and takes the echo's
 * position and fields, the server's ordering being the record.
 */
export function foldUnkeyedAssistantEchoesAcrossToolRows(rows: NormalizedMessage[]): NormalizedMessage[] {
  const turnOf: number[] = [];
  let turn = 0;
  for (const row of rows) {
    turnOf.push(turn);
    if (row.role === 'user') turn += 1;
  }

  const claimed = new Set<number>();
  const dropped = new Set<number>();
  const survivors = new Map<number, NormalizedMessage>();

  for (let liveIndex = 0; liveIndex < rows.length; liveIndex++) {
    const live = rows[liveIndex];
    if (!isAssistantTextRow(live) || !isLiveRowId(live.id) || live.blockKey) continue;
    const text = (live.content || '').trim();
    if (!text) continue;

    for (let echoIndex = 0; echoIndex < liveIndex; echoIndex++) {
      const echo = rows[echoIndex];
      if (
        claimed.has(echoIndex)
        || turnOf[echoIndex] !== turnOf[liveIndex]
        || !isAssistantTextRow(echo)
        || !isPersistedRow(echo)
        || echo.blockKey
        || (echo.content || '').trim() !== text
      ) continue;

      let toolRowsOnly = true;
      for (let between = echoIndex + 1; between < liveIndex; between++) {
        if (!isToolRow(rows[between])) {
          toolRowsOnly = false;
          break;
        }
      }
      if (!toolRowsOnly) continue;

      claimed.add(echoIndex);
      dropped.add(liveIndex);
      survivors.set(echoIndex, { ...echo, id: live.id });
      break;
    }
  }

  return dropped.size === 0
    ? rows
    : rows.flatMap((row, index) => (dropped.has(index) ? [] : [survivors.get(index) ?? row]));
}
