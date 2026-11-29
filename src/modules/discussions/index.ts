/**
 * The discussion lane's public surface (AC-480).
 *
 * Cross-module imports must go through a module's barrel (the boundaries ratchet),
 * so the two consumers outside this module — the chat transcript's assistant bar
 * and the sidebar's collection — reach the lane through this file:
 *
 *   · `DiscussionLaneHost` — mounted by `WorkspaceMain` around the chat pane;
 *   · `useDiscussionLane`  — the host's reading, or null outside a workspace;
 *   · the three client calls — the sidebar's collection drives the same routes.
 */
export { DiscussionLaneHost } from '@/modules/discussions/DiscussionLaneHost';
export {
  createDiscussion,
  DISCUSSION_LANE_CHANGED_EVENT,
  DiscussionLaneContext,
  fetchDiscussionList,
  notifyDiscussionsChanged,
  setDiscussionVisibility,
  useDiscussionLane,
} from '@/modules/discussions/DiscussionLaneContext';
export type {
  CreatedDiscussion,
  DiscussionLaneCollection,
  DiscussionLaneContextValue,
  DiscussionLaneItem,
  DiscussionLaneListView,
} from '@/modules/discussions/DiscussionLaneContext';
