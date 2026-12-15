import type { Express, RequestHandler } from 'express';

import type { HostMode, LLMProvider } from '@/shared/types.js';
import {
    installProviderHostComposition,
    providerRegistry,
    providerRuntimeService,
    readClaudeSessionOccupancy,
    sessionsService,
} from './modules/providers/index.js';
import { sessionHostManager, createProviderSessionAddressResolver, createSessionHostsRouter } from './modules/session-hosts/index.js';
import { createSessionHostsModule } from './modules/session-hosts/index.js';
import { sessionsDb } from './modules/database/index.js';

/**
 * The session-hosts router dependency bag, moved out of `server/index.ts`.
 *
 * Both reader seams live in this module's neighbours (the providers module
 * imports the hosts module, so the hosts module cannot import it back), which
 * makes the root the only place the edge can be drawn without a cycle. The
 * router and its mount stay in the session-hosts module.
 */
export function createSessionHostsComposition(input: {
    app: Express;
    authenticateToken: RequestHandler;
}) {
    const { app, authenticateToken } = input;
    // The composition root is the one place that sees both the provider registry
    // and the session-host manager. A resident provider driver takes the manager
    // as a CONSTRUCTOR INPUT from here rather than importing the process-wide
    // singleton while the providers module evaluates — the dependency is explicit
    // and a criterion can install its own manager and observe the driver it
    // reaches.
    installProviderHostComposition({ sessionHostManager });
    const routerDeps: Parameters<typeof createSessionHostsRouter>[0] = {
    sessionHostManager,
    readSession: (sessionId) => sessionsService.readSessionLifecycle(sessionId),
    resolveHostDriver: (provider) => providerRegistry.resolveProvider(provider).hostDriver ?? null,
    startResidentSession: (provider, sessionId) =>
      providerRuntimeService.startResidentSession(provider, sessionId),
    // The listing's second half: every visible session, so a resident one whose
    // process a restart dropped still appears — with `running: false` and the
    // derived reason — instead of vanishing with its host. The mode is read off
    // the row rather than through `readSessionLifecycle` because this is the
    // bulk path: one query for the whole list, and the column is never NULL on
    // a stored row (`DEFAULT 'per-run'`), so the fallback here matches the
    // single-row reader's normalization rather than inventing a second rule.
    listSessions: () =>
      sessionsDb.getAllSessions().map((session) => ({
        appSessionId: session.session_id,
        provider: session.provider as LLMProvider,
        mode: (session.lifecycle_mode ?? 'per-run') as HostMode,
        ownerUserId: session.user_id ?? null,
        // The provider's own id, which is the only key the CLI's registry knows
        // this conversation by — a background job is filed under it, never under
        // the app's session id. `null` for a session the provider has not named
        // yet, which simply has no occupancy to look up.
        providerSessionId: session.provider_session_id ?? null,
      })),
    // The single-row twin of the list above, for `GET /api/session-hosts/:id`:
    // one indexed lookup instead of the whole table. An archived row is absent
    // here for the reason it is absent from the list — the two reads must report
    // the same set of sessions, or a client would see a mode the list denies.
    readSessionState: (sessionId) => {
      const session = sessionsDb.getSessionById(sessionId);
      if (!session || session.isArchived) {
        return null;
      }
      return {
        appSessionId: session.session_id,
        provider: session.provider as LLMProvider,
        mode: (session.lifecycle_mode ?? 'per-run') as HostMode,
        ownerUserId: session.user_id ?? null,
        providerSessionId: session.provider_session_id ?? null,
      };
    },
    // The listing's third fact, and the one this server does not own: which of
    // these conversations a Claude Code background job is holding. Read whole,
    // once, per request — `readClaudeSessionOccupancy` scans the CLI's registry
    // directory a single time however many sessions the list above holds.
    readSessionOccupancy: () => readClaudeSessionOccupancy(),
    resolveSessionAddress: createProviderSessionAddressResolver(Object.fromEntries(
      providerRegistry.listProviders().flatMap((provider) => (
        provider.sessionAddress ? [[provider.id, provider.sessionAddress] as const] : []
      )),
    )),
};
    return createSessionHostsModule({ app, authenticateToken, routerDeps });
}
