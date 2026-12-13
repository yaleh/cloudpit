/**
 * The DSH update router: one `session/update` reaches the live turn's writer or,
 * when that turn's window already fired, the still-addressable late segment.
 *
 * WHY THIS IS ITS OWN FILE. A timed-out turn does not stop the agent: its
 * updates keep arriving with no `activeTurn`, and they must land in the distinct
 * late block `late-reply.ts` opened instead of being dropped. The routing rule
 * (live block, else current late block, else nothing) is the seam between the
 * turn watchdog and the late-reply registry, so it lives beside neither and
 * calls both; the facade keeps only the process/host hooks.
 *
 * The kind name is logged, never the frame body: an update can carry tool input,
 * which may hold secrets.
 */
import type { AnyRecord } from '@/shared/types.js';

import type { DshSessionState } from './session-state.js';
import type { DshLateTurnRegistry } from './late-reply.js';
import { normalizeDshAcpUpdate } from './normalizer.js';

/** What the update router needs from the driver that owns the maps. */
export type DshLateUpdateDeps = {
  state: DshSessionState;
  lateTurns: DshLateTurnRegistry;
  /** Quotes the host's sink activity, when the host is still live. */
  activity(hostId: string, appSessionId: string): void;
};

/** Streams one `session/update` through the normalizer into its live or late block. */
export function routeDshUpdate(
  deps: DshLateUpdateDeps,
  hostId: string,
  params: { sessionId?: string; update?: AnyRecord },
): void {
  if (!params.update) return;
  const session = deps.state.forProviderSessionId(params.sessionId);
  if (!session || session.hostId !== hostId) return;
  const turn = session.activeTurn;
  // A timed-out turn's agent may keep working: its updates go to the late block.
  const late = turn ? null : deps.lateTurns.current(session.appSessionId);
  const writer = turn?.writer ?? late?.writer ?? null;
  const blockKey = turn?.blockKey ?? late?.blockKey;
  if (!writer || !blockKey) return;

  const messages = normalizeDshAcpUpdate(params.update, {
    sessionId: session.appSessionId,
    blockKey,
    onDropped: (kind) => {
      // The kind name only; never the frame body.
      console.debug('[DshAcpNormalize] Dropping unmapped session/update', kind);
    },
  });
  for (const message of messages) {
    writer.send(message);
  }
  if (messages.length > 0) {
    deps.activity(hostId, session.appSessionId);
  }
}
