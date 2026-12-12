/** Session host leases, bindings and the occupied/state snapshot the chat surface reads. */
import type { LLMProvider } from '@/shared/types/providerModels';

//----------------- SESSION HOSTS ------------

/**
 * One reason a resident process is being kept alive.
 *
 * `since` is on the two held-work kinds and is required here because the
 * server's listing projection always fills it: it is the epoch-ms instant the
 * manager began holding the lease, and it is the manager's own record of the
 * hold — the work's internal progress is not observable from the listing and is
 * deliberately not claimed. `cron` has its own `expiresAt` instead; `turn` and
 * `resident-policy` carry no clock.
 */
export type SessionHostLease =
  | { kind: 'turn'; runId: string }
  | { kind: 'background-task'; id: string; since: number }
  | { kind: 'monitor'; id: string; since: number }
  | { kind: 'cron'; id: string; recurring: boolean; expiresAt: number }
  | { kind: 'resident-policy' };

/** The `kind` discriminator of {@link SessionHostLease}, as its own union. */
export type SessionHostLeaseKind = SessionHostLease['kind'];

/** The `kind` discriminator a unified session address carries. */
export type SessionAddressKind =
  | 'process-peer-name'
  | 'conversation-id'
  | 'queue-thread'
  | 'none';

/** How long an available address stays usable. */
export type SessionAddressLifetime = 'process' | 'conversation' | 'thread' | 'none';

/** The stable reason an address is unavailable. */
export type SessionAddressReason =
  | 'host-not-running'
  | 'no-provider-session'
  | 'process-peer-name-missing'
  | 'conversation-not-found'
  | 'thread-not-hosted'
  | 'thread-not-deliverable'
  | 'provider-has-no-address';

/**
 * One conversation's unified send address, mirroring the server's
 * `SessionAddress`. `available: false` always carries `value: null` and a
 * non-null `reason`; the copy control reads `value` and nothing else.
 */
export type SessionAddress = {
  value: string | null;
  available: boolean;
  reason: SessionAddressReason | null;
  kind: SessionAddressKind;
  lifetime: SessionAddressLifetime;
};

/** One conversation on a host, as `GET /api/session-hosts` reports it. */
export type SessionHostBindingView = {
  appSessionId: string;
  providerSessionId: string | null;
  state: string;
  leases: SessionHostLease[];
  lastActivityAt: number;
  /**
   * The address this conversation's process answers to, or null when it has
   * none. It is the one fact about a resident process the client cannot derive:
   * the name is registered inside the process.
   */
  peerName: string | null;
  /**
   * The unified address another independent session can send to.
   *
   * Optional in the type even though the server always sends it, for the same
   * reason `occupiedBy` is: hand-built snapshots in sibling tests mean "no
   * address published". The server's contract is the stronger one (the routes
   * criterion pins the key on every binding), so a client reads `undefined`
   * only from a hand-built snapshot, never from the wire.
   */
  address?: SessionAddress;
  /**
   * @deprecated The pre-unification string projection. New code reads
   * {@link address}; this stays while an older payload shape is still read by
   * one release of the client.
   */
  sendAddress?: string | null;
};

/**
 * A process serving one or more conversations.
 *
 * `closeReason` is null on a host that is still open, which is also the only
 * way to tell "still running" from "closed" without a second field: a closed
 * host always has a reason.
 */
export type SessionHostView = {
  hostId: string;
  provider: LLMProvider;
  mode: string;
  state: string;
  /** The child process id, or null for a host that was never given one. */
  pid: number | null;
  startedAt: number;
  closeReason: string | null;
  /**
   * The extra fact `closeReason` carries, or null when it carries none.
   *
   * It is what tells a process that exited on its own (`oom`, `signal`,
   * `error`) apart from one that was stopped, and it is the only source for the
   * exited banner's wording — the manager holds it on a field no other route
   * publishes.
   */
  closeDetail: string | null;
  bindings: SessionHostBindingView[];
};

/**
 * One session's host state — including the sessions no host is serving.
 *
 * `hosts` answers "what processes are there"; this answers "what should be
 * running, and isn't". The stored `lifecycleMode` is what survives the restart
 * that a live host does not.
 */
export type SessionHostStateView = {
  appSessionId: string;
  provider: LLMProvider;
  lifecycleMode: string;
  /**
   * The provider's own id for the conversation, or null. Optional in the type
   * because hand-built sibling snapshots predate it; the server always sends it.
   */
  providerSessionId?: string | null;
  running: boolean;
  /** Why a resident session has no process, or null when the question does not apply. */
  reason: string | null;
  /**
   * The Claude Code background job holding this conversation, or null.
   *
   * Optional in the type even though the server always sends it, for the reason
   * `transcript_name` is optional on a session row: existing literals — the
   * sibling tests that build a snapshot to double `useSessionHosts` — predate
   * the field and mean "nothing is holding this". The server's own contract is
   * the stronger one: `session-hosts-routes.test.ts` asserts the key is on every
   * row it sends, so a client reads `undefined` only from a hand-built snapshot,
   * never from the wire.
   */
  occupiedBy?: SessionOccupiedBy | null;
};

/**
 * The Claude Code background job occupying one conversation.
 *
 * What the composer needs to explain itself, and the whole of it: `jobId` is the
 * handle `claude stop` takes, and `pid` is the process behind it. Shape-for-shape
 * with the server's `SessionOccupiedBy` in `session-hosts.routes.ts`.
 *
 * Nothing here is the reason the session is read-only — that is the mere
 * presence of the value. A session the *user* is running elsewhere and one some
 * other agent left running are the same situation from this app's side: it
 * cannot resume the conversation, so it must not offer to.
 */
export type SessionOccupiedBy = {
  jobId: string;
  pid: number;
};

/** The `GET /api/session-hosts` payload: the hosts, and the state of every session. */
export type SessionHostsSnapshot = {
  hosts: SessionHostView[];
  sessions: SessionHostStateView[];
};

/**
 * The five things a resident process can be doing, as the UI names it.
 *
 * Named for what a reader can act on rather than for the host's own six-member
 * state, two of which (`starting`, `closing`) describe a transition no control
 * behaves differently on. It is the ONE vocabulary the sidebar mark and the
 * status bar both draw from — {@link readResidentProcessState} is the only place
 * the host's words are translated into these — so the mark beside a session's
 * name and the sentence in its status bar cannot describe one process
 * differently.
 *
 * `unknown` is not a host state: no listing ever reports it. It is what the one
 * translation returns when the *read itself* failed, so the last snapshot's word
 * is not repeated as if it were current. A dead endpoint must not let the UI go
 * on saying `busy` about a process nobody can see; the successful read that
 * follows restores the real word immediately.
 */
export type ResidentProcessState = 'unstarted' | 'idle' | 'busy' | 'exited' | 'unknown';
