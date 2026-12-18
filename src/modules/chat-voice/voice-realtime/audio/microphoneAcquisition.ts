/**
 * The slow half of microphone capture, collected once: the permissioned stream, its capture
 * `AudioContext`, and the worklet node built on that context.
 *
 * It is a separate value from `VoiceRealtimeAudioSource` because the work is identical whether it
 * happens inside `start()` (the pre-warm-less path) or ahead of it ({@link warmMicrophoneSource},
 * called on the Live Voice tap). Only the graph wiring and the frame callback belong to a start;
 * the permission prompt, the context construction and the worklet bundle load — the legs that make
 * the first "Connecting voice…" window long — are here.
 */
import { VOICE_FRAME_PROCESSOR_NAME } from '@/modules/chat-voice/audio/voiceFrameProcessor';
import { voiceFrameProcessorUrl } from '@/modules/chat-voice/audio/voiceFrameProcessorUrl';

export type MicrophoneAcquisition = {
  stream: MediaStream;
  context: AudioContext;
  worklet: AudioWorkletNode;
};

/** Releases everything {@link acquireMicrophone} opened. Safe on an acquisition that was never started. */
export function releaseMicrophoneAcquisition(acquisition: MicrophoneAcquisition): void {
  acquisition.worklet.port.onmessage = null;
  try {
    void acquisition.context.close();
  } catch {
    /* a context already closed */
  }
  for (const track of acquisition.stream.getTracks()) {
    track.stop();
  }
}

/**
 * `getUserMedia` → capture `AudioContext` → worklet module load → `AudioWorkletNode`.
 *
 * Any failure after the stream opened releases that stream and the context before throwing:
 * a denied or unloadable worklet must not leave the microphone indicator on behind an error.
 */
export async function acquireMicrophone(): Promise<MicrophoneAcquisition> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const context = new AudioContext();
  const processorUrl = voiceFrameProcessorUrl();
  if (!processorUrl) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    try {
      void context.close();
    } catch {
      /* a context already closed */
    }
    throw new Error('AudioWorklet is unavailable in this browser.');
  }
  try {
    await context.audioWorklet.addModule(processorUrl);
    const worklet = new AudioWorkletNode(context, VOICE_FRAME_PROCESSOR_NAME, {
      processorOptions: { sampleRate: context.sampleRate },
    });
    return { stream, context, worklet };
  } catch (failure) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    try {
      void context.close();
    } catch {
      /* a context already closed */
    }
    throw failure;
  }
}

/**
 * The acquisition {@link warmMicrophoneSource} prepared, waiting for the first `start()` to take
 * ownership of it. Owned by no source until then: nothing can deliver frames from it, because the
 * node has no graph wired until a start connects one.
 */
let warmAcquisition: MicrophoneAcquisition | null = null;

/**
 * The warm-up still in flight, with the epoch it began under. Two taps while permission is being
 * answered share this one promise rather than opening the microphone twice. {@link warmEpoch}
 * tells a late result whether the cache it was preparing for has been released meanwhile.
 */
let warmInFlight: { promise: Promise<MicrophoneAcquisition>; epoch: number } | null = null;

/** Bumped by {@link releaseWarmMicrophoneSource}; an acquisition landing after a release is let go. */
let warmEpoch = 0;

/**
 * Begins the slow legs of microphone capture NOW, so a Live Voice connection opened moments later
 * finds the microphone already permissioned and its worklet already loaded.
 *
 * This is the fix for the first `Connecting voice…` window: before it, the permission, context and
 * worklet work all started inside `start()`, which the pane only reaches after the session
 * allocation (and after the socket begins dialing), so speech from those first seconds had no
 * capture to enter the hook's pending-frame buffer. Warming on the tap puts that work in parallel
 * with the allocation; `start()` then adopts the result and only wires the graph.
 *
 * Best-effort: a failed warm rejects nothing here — `start()` runs the same acquisition again and
 * reports the failure to the person through the hook's normal error path. Safe to call repeatedly;
 * a warm already cached or in flight is reused.
 */
export function warmMicrophoneSource(): Promise<void> {
  if (warmAcquisition) {
    return Promise.resolve();
  }
  const inFlight = warmInFlight;
  if (inFlight) {
    return inFlight.promise.then(
      () => undefined,
      () => undefined,
    );
  }
  const epoch = warmEpoch;
  const promise = acquireMicrophone();
  warmInFlight = { promise, epoch };
  void promise
    .then(
      (acquisition) => {
        if (warmEpoch !== epoch) {
          // Released while the permission/worklet legs were still running: this acquisition has
          // no owner left to hand it to, so close it rather than leave the microphone on.
          releaseMicrophoneAcquisition(acquisition);
          return;
        }
        warmAcquisition = acquisition;
      },
      () => undefined,
    )
    .finally(() => {
      if (warmInFlight?.promise === promise) {
        warmInFlight = null;
      }
    });
  return promise.then(
    () => undefined,
    () => undefined,
  );
}

/**
 * Drops a warm-up the page will not use — the Live Voice allocation failed, or the pane unmounted
 * between the tap and the start. Releases a settled acquisition and makes sure one still in flight
 * is released when it lands. Never touches an acquisition a source has already taken.
 */
export function releaseWarmMicrophoneSource(): void {
  warmEpoch += 1;
  warmInFlight = null;
  const acquisition = warmAcquisition;
  warmAcquisition = null;
  if (acquisition) {
    releaseMicrophoneAcquisition(acquisition);
  }
}

/**
 * The acquisition a starting source should use: the warmed one if present, otherwise a fresh
 * acquisition on this call (the unchanged path for a caller that never warmed). Taking a warmed
 * acquisition removes it from the cache — each acquisition backs exactly one capture.
 */
export async function takeMicrophoneAcquisition(): Promise<MicrophoneAcquisition> {
  const inFlight = warmInFlight;
  if (inFlight) {
    try {
      const acquisition = await inFlight.promise;
      if (inFlight.epoch !== warmEpoch) {
        // Released while the warm-up was running: the acquisition was let go with the cache, so
        // this start performs its own rather than claiming a released stream.
        return acquireMicrophone();
      }
      if (warmAcquisition === acquisition) {
        warmAcquisition = null;
        return acquisition;
      }
      // Another taker already claimed the warmed acquisition; this one acquires its own.
      return acquireMicrophone();
    } catch {
      // The warm-up failed (permission denied, worklet unavailable). Retry here so the CALLER
      // receives the failure it reports to the person, instead of a stale prewarm rejection.
    }
  }
  const cached = warmAcquisition;
  if (cached) {
    warmAcquisition = null;
    return cached;
  }
  return acquireMicrophone();
}
