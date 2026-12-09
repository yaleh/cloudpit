/**
 * The dependency seams the resident start/close services and the session-hosts
 * route share.
 *
 * These three types used to live in `session-hosts.routes.ts` and be imported
 * back by `resident-host.service.ts`. That made the service import the route
 * (for the seam types) while the route imported the service (for
 * `startResidentHost` / `closeResidentHost`) — a file-level import cycle of two
 * members, which is why this leaf module exists: the definitions move here and
 * both sides import them, so the only edge left between the two files points
 * one way (route → service) and the component disappears from
 * `scanFileImportGraph(server).nonTrivialSccs`.
 *
 * A leaf on purpose: this file imports only from the shared layer, never from
 * the module it serves, so neither the route nor the service can close a cycle
 * through it.
 */
import type { IProviderHostDriver } from '@/shared/interfaces.js';
import type { HostMode, HostResidentStartResult, LLMProvider } from '@/shared/types.js';

/**
 * What one route needs to know about a session, and nothing else.
 *
 * The `/start` route cannot answer its own question from the host layer — a
 * session that has never been started has no host to look up — so it asks the
 * module that owns session rows for the two facts that decide the request: the
 * provider whose driver would serve it, and the mode the user asked for. Narrow
 * on purpose: a route that received the whole row could be tempted to branch on
 * a field that is not its business, and the mode read has to come through
 * `getSessionLifecycleMode` (the reader that supplies `per-run` for a row that
 * has never been written) rather than off the raw column.
 */
export type SessionLifecycleReading = {
  provider: LLMProvider;
  mode: HostMode;
};

/**
 * Resolves the host driver a provider mounts, or null when it mounts none.
 *
 * A dependency rather than an import because the driving module
 * (`providers`) already imports this one: reaching back for
 * `providerRegistry` here would close an import cycle, which is the same reason
 * `provider.registry` keeps its own consumers at arm's length. `server/index.ts`
 * — the composition root, which imports both — supplies the real one.
 */
export type HostDriverResolver = (provider: LLMProvider) => IProviderHostDriver | null;

/**
 * Opens one session's own resident process, without a turn.
 *
 * A dependency for the same reason {@link HostDriverResolver} is one, one step
 * further along: starting a resident process needs a launch options bag and a
 * provider runtime context, and both are assembled from facts this module does
 * not own — the session row's project path and the model/effort/permission mode
 * the user last sent, read by the `providers` layer, which already imports this
 * module and so cannot be imported back. `server/index.ts` supplies the real one
 * over `providerRuntimeService.startResidentSession`.
 *
 * Only meaningful together with a driver that implements
 * `IProviderHostDriver.startResidentSession`; a caller that has the seam but a
 * driver without the verb must not call it (see the start route's branch), since
 * a driver that cannot be asked would otherwise have its options assembled and
 * thrown away.
 *
 * Rejects rather than answering a refusal value: every failure it can report is
 * one the route turns into its own named refusal with the sentence kept.
 */
export type ResidentSessionStarter = (
  provider: LLMProvider,
  appSessionId: string,
) => Promise<HostResidentStartResult>;
