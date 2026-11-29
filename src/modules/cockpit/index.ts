// The cockpit's public surface. `App` mounts `CockpitPage` at `/cockpit` and `CockpitRemote` at
// `/cockpit/remote`; the next cockpit task (push-to-talk + focus routing) reuses the same
// deterministic intent parser, so it is exported here rather than deep-imported from its file.
export { default as CockpitPage } from '@/modules/cockpit/workspace/CockpitPage';
export { default as CockpitRemote } from '@/modules/cockpit/workspace/CockpitRemote';
// The route gate `App` mounts for both cockpit addresses. It reads the server's boot-time
// switch through the shared store and redirects to the workspace when the feature is off.
export { default as CockpitRoute } from '@/modules/cockpit/workspace/CockpitRoute';
export { parseCockpitIntent } from '@/modules/cockpit/contract/cockpitIntent';
export type { CockpitIntent, CockpitIntentContext } from '@/modules/cockpit/contract/cockpitIntent';
// The cockpit's address grammar, exported so the sidebar's mode switch and its project rows
// mint the same deep link this module parses (`?view=board&project=…`) instead of each
// spelling `/cockpit` by hand. The storage helpers are the round trip: a session page records
// where it was before entering, and the cockpit's 「会话」 segment leads back to it.
export {
  COCKPIT_PATH,
  buildInitiativeContract,
  buildObservationWallContract,
  cockpitViewPath,
  readCockpitReturnPath,
  rememberCockpitReturnPath,
  resolveCockpitProject,
} from '@/modules/cockpit/contract/cockpitView';
// The one action every route into the cockpit surface goes through (the header's gauge here;
// the sidebar's mode switch reaches the same function through the leaf contract). Exported at
// the barrel so a criterion can exercise the entry points against one entry action.
export { enterCockpit } from '@/modules/cockpit/contract/cockpitEntry';
export type { CockpitEntryOptions } from '@/modules/cockpit/contract/cockpitEntry';
export type {
  CockpitProject,
  CockpitView,
  InitiativeAuditDecision,
  InitiativeCharterReading,
  InitiativeDecidePort,
  InitiativeDecisionOption,
  InitiativeDecisionOutcome,
  InitiativeDecisionRequest,
  InitiativeEdgeKind,
  InitiativeEdgeReading,
  InitiativeMemberReading,
  InitiativeQueueItem,
  InitiativeReading,
  InitiativeReadingAnswer,
  InitiativeReadingDocument,
  InitiativeReadingUnavailable,
} from '@/modules/cockpit/contract/cockpitView';
// The initiative view and the decision queue: the two surfaces `CockpitPage` mounts for
// `/cockpit?view=initiatives`. Exported so a scenario runner (and a sibling criterion) can
// render them without the whole page.
export { default as InitiativeView } from '@/modules/cockpit/workspace/InitiativeView';
export { default as DecisionQueue, sampleAuditDecisions } from '@/modules/cockpit/workspace/DecisionQueue';
// The deployment strip: `CockpitPage` mounts it persistently. `DeployConfirmDialog` is the one
// confirmation panel and confirmed write, reused by the notices module's slot so a deploy started
// from the chat page passes through the same human confirmation. Exported here so the notices
// module reaches it through this barrel rather than deep-importing the cockpit's files.
export { default as DeployReadiness, DeployConfirmDialog } from '@/modules/cockpit/workspace/DeployReadiness';
export type {
  DeployCommitReading,
  DeployConfirmDialogProps,
  DeployExecutePort,
  DeployFailureReading,
  DeployLastDeployReading,
  DeployReadinessPort,
  DeployReadinessReading,
  DeployStatus,
} from '@/modules/cockpit/workspace/DeployReadiness';
export {
  decideInitiative,
  fetchInitiativeReading,
  useInitiativeReading,
} from '@/modules/cockpit/hooks/useInitiatives';
export type {
  InitiativeReadingConnection,
  InitiativeReadingView,
} from '@/modules/cockpit/hooks/useInitiatives';
// The observation URI grammar, so the sidebar's 「钉到观察墙」 mints the same address the
// producers wrote and the wall reads — one spelling, both sides.
export {
  formatArchitectureUri,
  formatInitiativeUri,
  formatProjectUri,
  formatSessionUri,
  parseObservationUri,
} from '@/modules/cockpit/contract/observationUri';
// The observation wall itself, and the row action the sidebar shares with it. Exported here so
// the sidebar mints its pin toggle from the same module (and the same pin cache) the wall uses.
export { default as ObservationWall } from '@/modules/cockpit/workspace/ObservationWall';
export { default as ObservationPreview } from '@/modules/cockpit/workspace/ObservationPreview';
export {
  WatchPinToggle,
  observationLiveness,
  observationSummary,
} from '@/modules/cockpit/workspace/ObservationTile';
export {
  deriveSelfReading,
  fetchObservationWall,
  markObservationSeen,
  observationPinnedUris,
  setObservationWatch,
  useObservationPin,
  useObservationWall,
} from '@/modules/cockpit/hooks/useObservationWall';
export type {
  ObservationKind,
  ObservationWall as ObservationWallData,
  ObservationWallEntry,
  ObservationWallView,
  ObservedObject,
  ObservationProducerReading,
} from '@/modules/cockpit/hooks/useObservationWall';
// The cards view: one list over every provider's open cards, backed by a React-free controller.
// The reading type and `cockpitCardsReading` are exported for the scenario-runner task that
// consumes the list's `data-cockpit-cards` attribute; the controller factory is exported so a
// sibling criterion can drive the same rules without a browser.
export { default as CockpitCardList } from '@/modules/cockpit/cards/CockpitCardList';
export { default as CockpitCard } from '@/modules/cockpit/cards/CockpitCard';
// The card's small descriptor-driven reading, exported so a criterion can render one shape
// without mounting the whole card.
export { default as CockpitCardViz } from '@/modules/cockpit/cards/CockpitCardViz';
export { default as CockpitCardDetails } from '@/modules/cockpit/cards/CockpitCardDetails';
// The Details drawer's brief section. Exported for the same reason as the list: a sibling
// criterion (or a scenario surface) renders it without mounting the whole cards view.
export { default as CockpitBriefView } from '@/modules/cockpit/cards/CockpitBriefView';
export { CockpitBriefBlockView } from '@/modules/cockpit/cards/cockpitBriefBlocks';
export type { CockpitBriefBlockContext } from '@/modules/cockpit/cards/cockpitBriefBlocks';
export type { CockpitBriefState } from '@/modules/cockpit/contract/cockpitCardController';
export {
  cockpitCardDescriptor,
  DEFAULT_COCKPIT_CARD_DESCRIPTOR,
} from '@/modules/cockpit/contract/cockpitCardDescriptors';
export type {
  CockpitCardDescriptor,
  CockpitCardVizKind,
} from '@/modules/cockpit/contract/cockpitCardDescriptors';
export {
  CARD_DISMISSED_NOTICE,
  cockpitCardsReading,
  confirmTargetOf,
  createCockpitCardController,
  defaultShownOption,
  dismissTargetOf,
  isIrreversibleOption,
  shownOptionOf,
} from '@/modules/cockpit/contract/cockpitCardController';
export type {
  CockpitCardConfirmOutcome,
  CockpitCardConfirmRequest,
  CockpitCardConfirmTarget,
  CockpitCardController,
  CockpitCardControllerDeps,
  CockpitCardControllerSnapshot,
  CockpitCardDensity,
  CockpitCardDismissNotice,
  CockpitCardDismissRequest,
  CockpitCardDismissTarget,
  CockpitCardReading,
  CockpitCardShown,
  CockpitCardTypeFilter,
} from '@/modules/cockpit/contract/cockpitCardController';
export { useCockpitCards } from '@/modules/cockpit/hooks/useCockpitCards';
export type {
  CockpitCardsBinding,
  CockpitCardsDepsOverride,
} from '@/modules/cockpit/hooks/useCockpitCards';
// The PC right column: the frame controller, the column itself, the header's count button, and
// the one binding the three read. The workspace shell mounts the provider and the column; the
// header draws the button; the sidebar's mode switch asks the same binding whether the column is
// open. Exported through the barrel so none of them deep-imports the cockpit's files.
export {
  cockpitColumnFrameFor,
  createCockpitColumnController,
  COCKPIT_COLUMN_DEFAULT_WIDTH,
  COCKPIT_COLUMN_MAX_WIDTH,
  COCKPIT_COLUMN_MIN_SESSION_WIDTH,
  COCKPIT_COLUMN_MIN_WIDTH,
  COCKPIT_COLUMN_OVERLAY_MIN_WIDTH,
  COCKPIT_COLUMN_STORAGE_KEY,
} from '@/modules/cockpit/contract/cockpitColumnController';
export type {
  CockpitColumnController,
  CockpitColumnControllerDeps,
  CockpitColumnFrame,
  CockpitColumnLayout,
  CockpitColumnSnapshot,
  CockpitColumnStorage,
} from '@/modules/cockpit/contract/cockpitColumnController';
export {
  CockpitColumnContext,
  useCockpitColumn,
  useCockpitColumnContext,
} from '@/modules/cockpit/hooks/useCockpitColumn';
export type { CockpitColumnBinding } from '@/modules/cockpit/hooks/useCockpitColumn';
export {
  default as CockpitColumn,
  CockpitColumnProvider,
  CockpitColumnRegion,
} from '@/modules/cockpit/workspace/CockpitColumn';
export { default as CockpitHeaderButton } from '@/modules/cockpit/workspace/CockpitHeaderButton';
// The phone's cards layer and its router binding. `App` mounts the host as a sibling of its
// routes so the session page it covers is never unmounted by opening or closing it; the presentational
// layer is exported for a criterion that drives it without a router.
export { default as CockpitOverlay, CockpitOverlayHost } from '@/modules/cockpit/workspace/CockpitOverlay';
export type { CockpitOverlayProps } from '@/modules/cockpit/workspace/CockpitOverlay';
