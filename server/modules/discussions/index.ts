/**
 * The discussion module's server-side public surface.
 *
 * Other server modules (today the providers module's discussion transcript
 * reader) must cross this boundary through the barrel, not a deep path. The
 * router and its stores are still built by the composition root from the
 * concrete module; what a sibling needs is the app-id → discussion identity
 * lookup, which is the one fact no other module owns.
 */
export {
  createDiscussionsModule,
  resolveDiscussionSessionIdentity,
  type DiscussionSessionIdentity,
} from './discussion.routes.js';
export {
  authorizeDiscussionTool,
  createDiscussionLaneService,
  createFileDiscussionStore,
  type DiscussionSourceSession,
} from './discussion-lane.service.js';
export { createFileDiscussionRecordStore } from './discussion-records.js';
