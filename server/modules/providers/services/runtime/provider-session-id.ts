import { sessionsDb } from '@/modules/database/index.js';

/**
 * Resolves the provider-native session id a runtime needs for resume.
 *
 * Callers hand provider runtimes the stable app session id; the provider
 * CLIs/SDKs only understand their own native id, which lives on the session
 * row. Ids without a row are assumed to be provider-native already (direct API
 * callers that reference sessions the watcher has not indexed yet).
 *
 * This is a `runtime/` leaf rather than a `sessions/` export so both the
 * sessions service facade and the provider runtime can read it without the
 * package root importing `services/sessions/` back — that edge would close a
 * directory SCC between the runtime, the sessions subpackage and the package
 * root (AC-394). It imports only `modules/database`, so `runtime/` stays a sink.
 */
export function resolveProviderSessionId(sessionId: string | null | undefined): string | null {
  if (!sessionId) {
    return null;
  }

  const session = sessionsDb.getSessionById(sessionId);
  return session ? session.provider_session_id : sessionId;
}
