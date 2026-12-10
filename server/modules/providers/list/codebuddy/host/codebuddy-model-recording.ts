import {
  readSessionResultId,
  type ResidentSession,
} from '@/modules/providers/list/codebuddy/host/codebuddy-host-session-state.js';
import { AppError, isRecord } from '@/shared/utils.js';

/** Records the `models` block a `session/new` or `session/load` reply carries. */
export type CodebuddyModelRecorder = (models: unknown) => void;

/**
 * Records what `session/new` or `session/load` said about the conversation.
 *
 * The reply carries the runtime model catalog in its `models` block; the
 * provider wires `recordAvailableModels` to its model facet so a live
 * `session/new` (or the load that restores a conversation) is what populates
 * the model picker. Both verbs answer the same shape, and the last reply wins.
 *
 * `session/load` omits the id; the replay envelope may already have taught us
 * the loaded conversation's id, which is what prompts must address.
 */
export function adoptCodebuddySessionResult(
  session: ResidentSession,
  result: unknown,
  recordAvailableModels: CodebuddyModelRecorder | null,
): string {
  const sessionId = readSessionResultId(result) ?? session.sessionId;
  if (!sessionId) {
    throw new AppError('codebuddy ACP returned no sessionId.', {
      code: 'CODEBUDDY_ACP_NO_SESSION_ID',
      statusCode: 502,
    });
  }
  session.sessionId = sessionId;
  session.loaded = true;
  const models = isRecord(result) ? result.models : undefined;
  if (models !== undefined) {
    recordAvailableModels?.(models);
  }
  return sessionId;
}
