import type { ProviderRuntimeWriter } from '@/shared/types.js';
import { createNormalizedMessage } from '@/shared/utils.js';

import type { DshAcpHost } from './host.js';
import { createDshAcpStreamEnd, dshLateBlockKey } from './normalizer.js';
import type { DshActiveTurn } from './session-state.js';

/**
 * The still-addressable tail of a turn whose client-side window already fired.
 *
 * The transcript's original block was settled by the timeout's `stream_end`;
 * this record carries the distinct block key its post-timeout content streams
 * into, plus the writer that must receive it. It exists only between the
 * timeout and the agent's terminal reply, and is keyed by the turn object so an
 * older turn's reply can never settle a newer turn's late segment.
 */
export type DshLateTurn = {
  appSessionId: string;
  turn: DshActiveTurn;
  writer: ProviderRuntimeWriter | null;
  blockKey: string;
};

/**
 * Tracks the timed-out turn of each conversation.
 *
 * ACP runs one prompt at a time, so a conversation has at most one outstanding
 * late segment; the turn identity is still checked on every lookup and settle
 * because a settle path may run after a newer turn has begun.
 */
export class DshLateTurnRegistry {
  private readonly bySession = new Map<string, DshLateTurn>();

  /** Opens the late segment for a turn whose window just fired. */
  begin(appSessionId: string, turn: DshActiveTurn): void {
    this.bySession.set(appSessionId, {
      appSessionId,
      turn,
      writer: turn.writer,
      blockKey: dshLateBlockKey(turn.blockKey),
    });
  }

  /** The late segment currently accepting updates for this conversation. */
  current(appSessionId: string): DshLateTurn | null {
    return this.bySession.get(appSessionId) ?? null;
  }

  /** Removes and returns the record only when it belongs to `turn`. */
  take(appSessionId: string, turn: DshActiveTurn): DshLateTurn | null {
    const late = this.bySession.get(appSessionId);
    if (!late || late.turn !== turn) return null;
    this.bySession.delete(appSessionId);
    return late;
  }

  /** Forgets a conversation's late segment (unbind, close, process exit). */
  clear(appSessionId: string): void {
    this.bySession.delete(appSessionId);
  }
}

/**
 * Sends the measured id-less `session/cancel` for the turn that timed out.
 *
 * A notification, not a request: there is no id and no reply to wait for.
 * Best-effort — a process that died with the timeout has nothing to cancel.
 */
export function cancelTimedOutPrompt(process: DshAcpHost, providerSessionId: string | null): void {
  if (!providerSessionId || !process.isAlive()) return;
  try {
    process.notify('session/cancel', { sessionId: providerSessionId });
  } catch {
    // The turn already settled locally; an unreachable wire changes nothing.
  }
}

/**
 * Closes a late segment with the agent's terminal reply.
 *
 * Post-timeout content was already forwarded under `late.blockKey`; the reply
 * is what settles that block. A late failure is stated as an `error` row (the
 * same informational kind a mid-run failure uses). The turn-level `error` and
 * `complete` frames the timeout already sent keep their meaning — this appends
 * the agent's finished answer, it does not re-open the run.
 */
export function settleDshLateTurn(
  late: DshLateTurn,
  settlement: { result?: unknown; error?: Error },
): void {
  const writer = late.writer;
  if (!writer) return;
  try {
    if (settlement.error) {
      const code = (settlement.error as { code?: unknown }).code;
      writer.send(createNormalizedMessage({
        provider: 'dsh',
        sessionId: late.appSessionId,
        kind: 'error',
        content: settlement.error.message,
        ...(typeof code === 'string' ? { code } : {}),
      }));
    }
    writer.send(createDshAcpStreamEnd({
      sessionId: late.appSessionId,
      blockKey: late.blockKey,
    }));
  } catch {
    // A writer that closed while the agent was finishing loses the tail; the
    // journal still holds the answer.
  }
}

/**
 * Settles the late segment when the agent's terminal reply lands.
 *
 * Only a reply that belongs to the timed-out turn opens the gate: that reply
 * IS the cancellation completing, so the bounded grace can be released early.
 */
export function settleLateReplyForTurn(
  registry: DshLateTurnRegistry,
  appSessionId: string,
  turn: DshActiveTurn,
  settlement: { result?: unknown; error?: Error },
  openGate: () => void,
): void {
  const late = registry.take(appSessionId, turn);
  if (!late) return;
  openGate();
  settleDshLateTurn(late, settlement);
}
