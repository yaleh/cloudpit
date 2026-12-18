import { useEffect, useRef } from 'react';

import type { VoiceRealtimeSession } from '@/modules/chat-voice/voice-realtime/components/useVoiceRealtimeSession';
import { WAVE_BARS } from '@/modules/chat-voice/voice-realtime/components/voiceBarCopy';

/**
 * Fixed-width level meter. Heights come from `levelRef` on the bar's own animation frames and are
 * written straight to the DOM, so the pane is not re-rendered at the audio rate. While muted the
 * level is 0 and every column rests at its minimum — a static line.
 *
 * `suspended` greys the columns without touching the phase: a browser-forced microphone suspension
 * is shown by colour alone (the operator ruled out the red error line for it), and it is a
 * different state machine from Mute even though the grey tone is the same.
 */
export default function VoiceRealtimeBarWaveform({
  levelRef,
  active,
  suspended,
}: {
  levelRef: VoiceRealtimeSession['levelRef'];
  active: boolean;
  suspended: boolean;
}) {
  const columns = useRef<Array<HTMLSpanElement | null>>([]);
  useEffect(() => {
    if (!active) {
      columns.current.forEach((column) => column && (column.style.height = '3px'));
      return;
    }
    const history = new Array<number>(WAVE_BARS).fill(0);
    let frame = 0;
    let last = 0;
    const draw = (now: number) => {
      if (now - last >= 60) {
        last = now;
        history.shift();
        history.push(levelRef.current);
        columns.current.forEach((column, index) => {
          if (column) column.style.height = `${3 + Math.round(history[index] * 17)}px`;
        });
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [levelRef, active]);

  // The suspended tone is an existing muted-foreground shade, not a new accent: the bar's own
  // vocabulary has no dedicated "suspended" colour, and introducing one would read as a third state.
  const barClass = suspended ? 'w-[2px] rounded-full bg-muted-foreground/50' : 'w-[2px] rounded-full bg-primary/70';

  return (
    <span data-testid="voice-realtime-wave" aria-hidden className="flex h-5 w-[3.25rem] flex-shrink-0 items-center gap-[2px]">
      {Array.from({ length: WAVE_BARS }, (_, index) => (
        <span
          key={index}
          ref={(node) => {
            columns.current[index] = node;
          }}
          className={barClass}
          style={{ height: 3 }}
        />
      ))}
    </span>
  );
}
