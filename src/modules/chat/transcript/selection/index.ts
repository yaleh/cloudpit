/**
 * The transcript's selection family: the copied/selected-text action bar and the per-message copy
 * and speak controls. The leaf imports only `@/shared/**` and `@/modules/chat-transcript`; it has
 * no edge back into `chat/transcript`.
 */
export { default as MessageCopyControl } from '@/modules/chat/transcript/selection/MessageCopyControl';
export { default as MessageSpeakControl } from '@/modules/chat/transcript/selection/MessageSpeakControl';
export {
  TranscriptSelectionAction,
} from '@/modules/chat/transcript/selection/TranscriptSelectionAction';
export type {
  TranscriptSelectionActionProps,
} from '@/modules/chat/transcript/selection/TranscriptSelectionAction';
