/** The bar's props, kept in the components package's leaf so the bar and its slots share one shape. */
import type { ReactNode } from 'react';

import type { VoiceRealtimeSession } from '@/modules/chat-voice/voice-realtime/components/useVoiceRealtimeSession';

export type VoiceRealtimeBarProps = {
  /**
   * The Live Voice connection, owned by `ChatInterface`.
   *
   * Lifted to the pane rather than created here because the pane also renders the transcript, and
   * AC-317 requires the model's transcription of the user's audio to appear THERE — as a user
   * message — not inside this bar. A hook owned by the bar could not reach it without a second copy
   * of the state.
   */
  voice: VoiceRealtimeSession;
  /** Leaves Live Voice mode, returning the composer area to `ChatComposer`. */
  onExit: () => void;
  /**
   * The composer's own model picker, drawn at the bar's trailing side. It chooses the model for
   * Claude Code's next run — the Realtime model is fixed for a connection — which is why it carries
   * no "switch voice model" meaning here.
   */
  modelMenu?: ReactNode;
  /**
   * Content drawn directly ABOVE the bar inside the same composer shell — the pending
   * permission/question surface `ChatInterface` keeps answerable while Live Voice is active.
   *
   * It is a slot rather than a permission-specific prop so the bar stays a bar: it owns no
   * knowledge of what a request is, only where such content goes. Because the composer is anchored
   * to the bottom of the pane, content here grows the shell UPWARD — the bar itself keeps its fixed
   * height and its position, so entering/exiting this surface never moves it.
   */
  banner?: ReactNode;
  /**
   * THE ONE read-only card for the message the relay is holding (ruling 2026-10-14), drawn directly
   * above the bar.
   *
   * A second slot rather than content folded into `banner`: this is not a request to answer, it is
   * the queue's own account of what the person has said since Claude went busy — and the ruling says
   * there is exactly ONE of it. It sits between the banner and the bar so the growing card pushes the
   * banner up, never the fixed-height bar down.
   */
  pendingMessage?: ReactNode;
  /**
   * Whether the session is busy — a turn is in flight, so the person's next words can only wait.
   *
   * Supplied by `ChatInterface` from the session's own activity reading rather than read off the
   * connection: the connection does not know whether Claude is mid-turn. The bar carries it as a
   * DIAGNOSTIC attribute only — a busy session is visible to a test through `data-busy` and to the
   * person through the transcript.
   */
  busy?: boolean;
};
