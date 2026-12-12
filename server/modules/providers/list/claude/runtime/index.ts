/**
 * Runtime subpackage barrel — the per-run Claude SDK runtime (approvals, option
 * mapping, stream-block tracking, activity read models, token budgets, held
 * prompt streams) and the CLI model catalog it maps efforts against.
 *
 * Dependency direction: `runtime/` imports the package's `lifecycle/` leaves and
 * the shared provider services; nothing here imports the package root back. The
 * root keeps compatibility barrels at the historical `claude-runtime.provider.ts`
 * and `claude-models.provider.ts` paths.
 */
export {
  TOOL_APPROVAL_TIMEOUT_MS,
  TOOLS_REQUIRING_INTERACTION,
  announceNormalizedPermission,
  announceNormalizedPermissionResolved,
  classifyMissingApproval,
  describeApprovalPolicy,
  getPendingApprovalsForSession,
  readApprovalDecision,
  requestClientToolDecision,
  resolveToolApproval,
} from './approvals.js';
export type { ApprovalPolicy } from './approvals.js';

export { mapCliOptionsToSDK, resolveClaudeSessionTitle } from './query-options.js';

export { countOpenStreamBlocks, isSubagentPromptEcho } from './stream-blocks.js';

export {
  forwardNormalizedFrames,
  notifyActivityChange,
  readSessionForegroundToolUseId,
  readSessionSchedules,
  readSessionTasks,
  readSessionTurn,
  reconcileSessionHeldWork,
  setActivityChangeNotifier,
} from './activity.js';

export {
  buildPromptMessages,
  createHeldPromptStream,
  startsBackgroundWork,
} from './background-work.js';

export { extractCumulativeTokenBudget, extractTokenBudget } from './token-budget.js';

export { claudeQueryFactory } from './state.js';

export {
  abortClaudeSDKSession,
  backgroundClaudeSDKTask,
  claudeRuntime,
  getActiveClaudeSDKSessions,
  isClaudeSDKSessionActive,
  queryClaudeSDK,
  reconnectSessionWriter,
  stopClaudeSDKTask,
} from './query.js';
