/**
 * React binding for the Live Voice owner.
 *
 * The connection state machine lives in `voiceRealtimeController.ts`
 * (React-free); this hook supplies the auth token and subscribes one pane to
 * the controller's snapshot.
 */
import { useAuth } from '@/modules/auth';
import {
  createVoiceRealtimeController,
  type VoiceRealtimeControllerInputs,
  type VoiceRealtimeSession,
} from '@/modules/chat-voice/voice-realtime/controllers/voiceRealtimeController';
import { useController } from '@/shared/hooks/useController';

export type {
  VoiceRealtimePhase,
  VoiceRealtimeCaption,
  VoiceRealtimeDelivery,
  VoiceRealtimeRefusal,
  VoiceRealtimeStopped,
  VoiceRealtimeSession,
} from '@/modules/chat-voice/voice-realtime/controllers/voiceRealtimeController';

export function useVoiceRealtimeSession({
  sessionId,
  onSent,
  contextMessages,
}: Omit<VoiceRealtimeControllerInputs, 'token'>): VoiceRealtimeSession {
  const { token } = useAuth();
  return useController(createVoiceRealtimeController, { sessionId, token, onSent, contextMessages });
}
