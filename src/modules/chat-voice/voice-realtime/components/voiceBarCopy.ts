/**
 * The bar's copy and display-only constants: the ONE status word, the failure sentence's i18n key
 * and its English fallbacks, and the fixed icon/clock formatting shared by the bar and its waveform.
 */
import type { VoiceRealtimePhase } from '@/modules/chat-voice/voice-realtime/components/useVoiceRealtimeSession';

/**
 * The bar's single status word; the caption, once there is one, takes its place on screen.
 *
 * THE FOUR TRANSIENT PHASES SAY NOTHING. `idle`, `connecting`, `arming` and `listening` are windows
 * the person cannot act on — the microphone is either coming up or it is up — so they render as an
 * empty cell. WHAT REMAINS IS WHAT NEEDS THE PERSON: `Muted` (your words are being dropped), `Voice
 * disconnected` (nothing is being sent) and the failure sentence stay as words.
 *
 * A DISCONNECT OUTRANKS THE PHASE (AC-367). The voice connection can die while the page's own socket
 * stays open, and the phase alone then still reads `listening`, so gating this copy on the phase left
 * a silent cell over a microphone with nowhere to send. A `failed` session is the one exception: its
 * reason is the more important reading.
 */
export function phaseLabel(
  t: (key: string, options?: { defaultValue: string }) => string,
  phase: VoiceRealtimePhase,
  disconnected: boolean,
): string {
  if (disconnected && phase !== 'failed') {
    return t('voice.realtime.disconnected', { defaultValue: 'Voice disconnected' });
  }
  switch (phase) {
    case 'idle':
    case 'connecting':
    case 'arming':
    case 'listening':
      // Deliberately wordless: these are transient, and the enter/exit sounds carry them.
      return '';
    case 'muted':
      return t('voice.realtime.muted', { defaultValue: 'Muted' });
    case 'failed':
      return t('voice.realtime.failed', { defaultValue: 'Voice control stopped' });
  }
}

/**
 * The i18n key of the ONE sentence the caption line carries when the voice connection fails.
 *
 * The person is told what to do, not what broke (operator's ruling, 2026-10-14). The classification
 * reads the `code` the hook recorded off the error frame — the browser's own failures get a local
 * code there, because no frame ever carries one for them. An unrecognised code, and no code at all,
 * both fall to the generic copy: guessing a more specific reason would be worse than saying less.
 */
export function errorCopyKey(code: string | null): string {
  switch (code) {
    case 'CONNECTION_FAILED':
    case 'CONNECTION_LOST':
    case 'TRANSPORT':
    case 'SOCKET_ERROR':
      return 'voice.realtime.errors.connectionFailed';
    case 'SPEND_LIMIT':
      return 'voice.realtime.errors.spendLimit';
    case 'MISSING_API_KEY':
      return 'voice.realtime.errors.missingCredential';
    case 'MASKED_API_KEY':
      return 'voice.realtime.errors.invalidCredential';
    case 'MIC_UNAVAILABLE':
      return 'voice.realtime.errors.micUnavailable';
    default:
      return 'voice.realtime.errors.generic';
  }
}

/** English fallbacks for `errorCopyKey`'s keys, so a locale missing one still reads a sentence. */
export const ERROR_COPY_DEFAULTS: Record<string, string> = {
  'voice.realtime.errors.connectionFailed': 'Voice connection failed — exit and start Live Voice again.',
  'voice.realtime.errors.spendLimit': 'This voice session reached its spending limit — exit and start Live Voice again.',
  'voice.realtime.errors.missingCredential': 'The server has no voice service credentials configured.',
  'voice.realtime.errors.invalidCredential': 'The voice service is misconfigured — check the voice settings.',
  'voice.realtime.errors.micUnavailable': 'Cannot use the microphone.',
  'voice.realtime.errors.generic': 'Voice error — exit and start Live Voice again.',
};

/** The number of waveform columns; fixed so the bar's width never depends on the signal. */
export const WAVE_BARS = 12;

export const iconButtonClass =
  'inline-flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-border/60 text-foreground transition-colors hover:bg-accent disabled:opacity-50';

/** `mm:ss` for the connection's running time. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
