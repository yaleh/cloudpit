/**
 * The discussion lane's public surface (AC-480).
 *
 * Cross-module imports must go through a module's barrel (the boundaries ratchet),
 * so the consumers outside this module reach the lane through this file:
 *
 *   · `DiscussionLaneHost` — mounted by `WorkspaceMain` around the chat pane;
 *   · the three client calls — the sidebar's collection drives the same routes.
 *
 * The chat transcript's assistant bar is the exception, and deliberately so: it
 * reads the host's value through `@/shared/context/DiscussionLaneContext` (the
 * seam, re-exported from here for completeness). If it imported the hook from
 * this barrel while the switcher kept rendering with `@/modules/chat`, the two
 * features would form a `chat/transcript -> discussions -> chat` src DIRECTORY
 * cycle, which the committed frontend cycle ratchet pins at zero.
 */
export { DiscussionLaneHost } from '@/modules/discussions/DiscussionLaneHost';
export {
  createDiscussion,
  DISCUSSION_LANE_CHANGED_EVENT,
  DiscussionLaneContext,
  fetchDiscussionList,
  fetchDiscussionSession,
  notifyDiscussionsChanged,
  setDiscussionVisibility,
  useDiscussionLane,
} from '@/shared/context/DiscussionLaneContext';
export type {
  CreatedDiscussion,
  DiscussionLaneCollection,
  DiscussionLaneContextValue,
  DiscussionLaneItem,
  DiscussionLaneListView,
} from '@/shared/context/DiscussionLaneContext';
