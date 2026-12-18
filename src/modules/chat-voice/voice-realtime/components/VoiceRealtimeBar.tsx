import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AudioLines, Loader2, LogOut, Mic, MicOff } from 'lucide-react';

import VoiceRealtimeBarWaveform from '@/modules/chat-voice/voice-realtime/components/VoiceRealtimeBarWaveform';
import {
  errorCopyKey,
  ERROR_COPY_DEFAULTS,
  formatElapsed,
  iconButtonClass,
  phaseLabel,
} from '@/modules/chat-voice/voice-realtime/components/voiceBarCopy';
import type { VoiceRealtimeBarProps } from '@/modules/chat-voice/voice-realtime/components/voiceBarTypes';

/**
 * The fixed, compact Live Voice control bar (GOAL-033 / AC-316), rendered by `ChatInterface` in
 * place of `ChatComposer` while `composerMode === 'voice'`.
 *
 * It is drawn in the composer's own shell (same padding, width cap, rounded bordered container) at a
 * fixed height, so entering Live Voice changes the box's contents and nothing else:
 * `[status] [wave · mm:ss · live caption] [model] [Mute] │ [Exit]`. There is no draft-and-confirm
 * step: a model-proposed `session_send` executes the moment it is called, and its turn appears
 * through the ordinary transcript.
 *
 * LEAVING IS NOT STOPPING. The trailing `Exit` leaves the live mode; the running turn is the
 * transcript row's own Stop, and this bar carries none. So Exit is drawn apart from the controls to
 * its left — behind a divider, and as the same pure icon square the controls beside it are — never
 * the solid red square a Stop is.
 *
 * It owns no connection state (see `voice`); only the elapsed clock and the level meter, both
 * display-only, live here, and the copy/waveform are their own leaf components beside it.
 *
 * WHAT THE BAR SAYS IS ONLY WHERE THE CONNECTION IS (operator's ruling, 2026-10-14). The status cell
 * reads the phase and nothing else — queue accounting belongs to the queue's own rows above the bar;
 * the words the model did not pass on are the transcript's business. Failure is the one exception,
 * and it is not a status: it replaces the caption line for as long as it lasts, with a single
 * sentence saying what to do.
 */
export default function VoiceRealtimeBar({ voice, onExit, modelMenu, banner, pendingMessage, busy = false }: VoiceRealtimeBarProps) {
  const { t } = useTranslation('chat');
  const { phase, captureReady, error, errorCode, captions, levelRef, connectedAt, disconnected, reconnecting, micSuspended, startWithFile, mute, unmute, end, refusal, queuedDepth, queuedBytes } = voice;
  // The hidden file input is the AC-315/AC-316 test-injection seam: no visible
  // button opens it. A real user never sees or reaches it; a Playwright spec
  // drives it directly via `setInputFiles` on its testid.
  const uploadInputRef = useRef<HTMLInputElement>(null);
  // Re-renders the bar once a second so the clock advances; the connection start is the source of truth.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (connectedAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [connectedAt]);

  const muted = phase === 'muted';
  const connecting = (phase === 'connecting' || phase === 'idle') && !disconnected;
  // The microphone is still starting: same spinner as connecting, but the phase's own word. The
  // waveform stays inactive in this phase — there is no capture to draw yet.
  const arming = phase === 'arming' && !disconnected;
  // Mute is offered while arming too: the person may want the microphone off before it ever comes
  // up, and pressing it then is the same choice it is while listening.
  const canToggleMute = phase === 'listening' || phase === 'muted' || phase === 'arming';

  const lastCaption = captions.length > 0 ? captions[captions.length - 1].text : '';
  const status = phaseLabel(t, phase, disconnected);
  // The observed delivery depth and byte budget, carried as diagnostics on the status cell. They are
  // no longer rendered as copy, but they stay the readings a test needs without depending on wording.
  const depth = String(queuedDepth);
  const muteLabel = muted ? t('voice.realtime.unmute', { defaultValue: 'Unmute' }) : t('voice.realtime.mute', { defaultValue: 'Mute' });

  const handleEnd = () => {
    end();
    onExit();
  };

  return (
    <div className="chat-composer-shell relative flex-shrink-0 px-2 pb-2 sm:px-4 sm:pb-4 md:pb-6">
      <div className="relative mx-auto max-w-[54.25rem]">
        {banner}
        {pendingMessage}
        {/*
          A dropped voice connection is announced above the bar, not only in the status word: live
          (2026-10-15) the small "Voice disconnected" went unnoticed and the person kept talking into
          nothing. While a reconnect is under way the banner counts the attempts; once they run out it
          says what is said now is not heard.
        */}
        {(reconnecting !== null || (disconnected && phase !== 'failed')) && (
          <div
            role="alert"
            data-testid="voice-realtime-connection-alert"
            data-state={reconnecting !== null ? 'reconnecting' : 'disconnected'}
            className="mb-2 rounded-lg border border-amber-500/50 bg-amber-500/15 px-3 py-2 text-sm font-medium text-amber-800 dark:text-amber-200"
          >
            {reconnecting !== null
              ? t('voice.realtime.reconnecting', {
                  defaultValue: 'Voice connection lost — reconnecting ({{attempt}}/{{of}})…',
                  attempt: reconnecting.attempt,
                  of: reconnecting.of,
                })
              : t('voice.realtime.disconnectedAlert', {
                  defaultValue: 'Voice disconnected — what you say now is not heard. Exit and start Live Voice again.',
                })}
          </div>
        )}
        <div
          data-testid="voice-realtime-bar"
          data-slot="live-voice-bar"
          className="relative flex h-16 items-center gap-2 overflow-hidden rounded-xl border border-border/50 bg-card/80 px-2 shadow-sm backdrop-blur-sm sm:px-3"
        >
          {/* The raw phase, so a test can read the state without depending on copy. */}
          <span data-testid="voice-realtime-phase" className="sr-only">
            {phase}
          </span>

          <span
            data-testid="voice-realtime-state-icon"
            className={`flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full ${
              muted ? 'bg-muted text-muted-foreground' : 'bg-primary text-primary-foreground'
            }`}
          >
            {connecting || arming ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <AudioLines className="h-4 w-4" aria-hidden />
            )}
          </span>

          <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 text-xs">
            <div className="flex items-center gap-2 text-muted-foreground">
              {/* A disconnected connection has nowhere to send, so the meter rests: a live-looking
                  waveform beside "Voice disconnected" would be the same lie this bar exists to stop. */}
              <VoiceRealtimeBarWaveform levelRef={levelRef} active={phase === 'listening' && !disconnected} suspended={micSuspended} />
              <span data-testid="voice-realtime-elapsed" className="flex-shrink-0 tabular-nums">
                {formatElapsed(connectedAt === null ? 0 : now - connectedAt)}
              </span>
              {/*
                The connection phase, and nothing else. The readings that used to outrank it here
                (a stop's queue count, a refusal, the busy backlog in bytes, an unanswered turn, an
                utterance the model did not forward) are gone from the cell — what is left is the one
                word that answers "is the microphone still going?", with those readings kept as
                `data-*` below so they stay observable without being copy.
              */}
              <span
                data-testid="voice-realtime-status"
                data-refusal={refusal ? refusal.reason : undefined}
                data-queued-depth={depth}
                data-queued-bytes={String(queuedBytes)}
                // The capture reading, independent of the copy: `starting` until the first captured
                // frame arrives, `live` from then on. Same fact as the `arming` phase, exposed as a
                // stable attribute so e2e need not read the status sentence.
                data-capture={captureReady ? 'live' : 'starting'}
                data-busy={busy ? 'true' : undefined}
                className="min-w-0 truncate"
              >
                {status}
              </span>
            </div>
            {/*
              The caption line, and the ONE place a failure is explained. On error it carries a
              single readable sentence naming what to do — never the upstream's raw technical text,
              which is not something a person can act on. That raw message is not thrown away: it
              becomes this element's `title`, so the exact text stays one hover away.
            */}
            <span
              data-testid="voice-realtime-caption"
              className="block truncate text-sm text-foreground"
              title={error ? error : lastCaption || undefined}
            >
              {error ? (
                <span data-testid="voice-realtime-error" className="text-destructive">
                  {t(errorCopyKey(errorCode), { defaultValue: ERROR_COPY_DEFAULTS[errorCopyKey(errorCode)] })}
                </span>
              ) : refusal ? (
                /*
                  The over-cap sentence (ruling 2026-10-14). A piece the relay will not hold because
                  it would push the person's waiting text past the byte budget is NOT added, and the
                  refusal takes the caption line for as long as it lasts, in the one sentence the
                  person can act on, exactly as a failure does. There is deliberately NO new element
                  for it: the notice belongs on the line the bar already has. The next caption
                  replaces it, and the next delivery clears the refusal outright.
                */
                <span data-testid="voice-realtime-refusal" className="text-amber-600 dark:text-amber-400">
                  {t('voice.realtime.queueFull', {
                    defaultValue: 'Claude is still busy — this sentence was not added.',
                  })}
                </span>
              ) : (
                lastCaption || ' '
              )}
            </span>
          </div>

          {modelMenu && <div className="flex flex-shrink-0 items-center">{modelMenu}</div>}

          <input
            ref={uploadInputRef}
            type="file"
            accept="audio/*"
            data-testid="voice-realtime-upload-input"
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) {
                startWithFile(file);
              }
            }}
          />
          {/*
            No reconnect control. A network drop reconnects on its own and says so in the banner above
            (person's ruling, 2026-10-15, overturning the earlier no-reconnect ruling); once its attempts
            run out the person is told to leave and come back.
          */}
          <button
            type="button"
            data-testid="voice-realtime-mute"
            onClick={muted ? unmute : mute}
            disabled={!canToggleMute}
            aria-pressed={muted}
            aria-label={muteLabel}
            title={muteLabel}
            className={iconButtonClass}
          >
            {muted ? <MicOff className="h-4 w-4" aria-hidden /> : <Mic className="h-4 w-4" aria-hidden />}
          </button>
          {/*
            Leaving the mode, told apart from stopping the turn. The trailing group is fenced off
            from the controls beside it by a divider — separated by position, not by a different
            shape — so "leave the microphone" cannot be read as "cancel what Claude is doing". Exit
            itself is the same pure icon square as the control to its left (Mute): it shares
            `iconButtonClass`, draws the leaving glyph `LogOut`, and carries no visible text. It is
            never the solid red square a Stop is. One wrapper (not a bare divider plus a button) so
            the fence costs a single gap, not two.
          */}
          <span className="flex flex-shrink-0 items-center border-l border-border/60 pl-1.5 sm:pl-2">
            <button
              type="button"
              data-testid="voice-realtime-end"
              onClick={handleEnd}
              aria-label={t('voice.realtime.exit', { defaultValue: 'Exit Live Voice' })}
              title={t('voice.realtime.exit', { defaultValue: 'Exit Live Voice' })}
              className={iconButtonClass}
            >
              <LogOut className="h-4 w-4" aria-hidden />
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
