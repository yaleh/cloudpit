/**
 * React binding for the transcript viewport owner.
 *
 * The ownership rules (intent judgement, DOM listeners, every `scrollTop`
 * write) live in `transcriptScrollController.ts`, React-free and testable on
 * its own; this hook only subscribes one component to its snapshot.
 */
import {
  createTranscriptScrollController,
  type TranscriptScrollController,
  type TranscriptScrollControllerArgs,
} from '@/modules/chat-session/scroll/transcriptScrollController';
import { useController } from '@/shared/hooks/useController';

export type { TranscriptScrollController, TranscriptScrollControllerArgs };

export function useTranscriptScrollController(
  args: TranscriptScrollControllerArgs,
): TranscriptScrollController {
  return useController(createTranscriptScrollController, args);
}
