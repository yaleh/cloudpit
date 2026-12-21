/**
 * The transcript's history family: the older-history bar and its notice, the notice hook, and the
 * lazy-row layout latch that reads the intrinsic geometry leaf.
 *
 * The latch is grouped here with the other history-adjacent hooks; the only outbound edge is the
 * `content/` barrel, so nothing in this leaf points back at the parent directory.
 */
export { default as OlderHistoryBar } from '@/modules/chat/transcript/history/OlderHistoryBar';
export { OlderHistoryNotice, SourceAvailabilityNotice } from '@/modules/chat/transcript/history/OlderHistoryNotice';
export {
  EXPLICIT_LOAD_WINDOW_MS,
  NOTICE_VISIBLE_MS,
  useOlderHistoryNotice,
} from '@/modules/chat/transcript/history/useOlderHistoryNotice';
export type {
  OlderHistoryNoticeReading,
} from '@/modules/chat/transcript/history/useOlderHistoryNotice';
export { selectSourceAvailabilityNotice } from '@/modules/chat/transcript/history/sourceAvailabilityNotice';
export type { SourceAvailabilityNoticeReading } from '@/modules/chat/transcript/history/sourceAvailabilityNotice';
export {
  useLazyRowLayoutLatch,
} from '@/modules/chat/transcript/history/useLazyRowLayoutLatch';
export type {
  LazyRowLayoutLatchArgs,
} from '@/modules/chat/transcript/history/useLazyRowLayoutLatch';
