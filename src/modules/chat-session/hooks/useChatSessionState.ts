/**
 * React binding for the chat session owner.
 *
 * Store reads, the transcript window, pagination and the new-session reset all
 * live in `createChatSessionController` (React-free); this hook only subscribes
 * one chat pane to its snapshot.
 */
import {
  createChatSessionController,
  type ChatSessionState,
  type UseChatSessionStateArgs,
} from '@/modules/chat-session/hooks/chatSessionController';
import { useController } from '@/shared/hooks/useController';

export type { ChatSessionState, UseChatSessionStateArgs };

export function useChatSessionState(inputs: UseChatSessionStateArgs): ChatSessionState {
  return useController(createChatSessionController, inputs);
}
