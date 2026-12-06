/**
 * Message-text projection: prose normalisation, diff and tool-payload transforms, streaming
 * markdown splitting, and the syntax-highlight theme. The transcript row model renders the
 * strings this leaf produces; it never reaches into the individual files.
 */
export * from '@/modules/chat-transcript/utils/transcript/formatting/chatFormatting';
export * from '@/modules/chat-transcript/utils/transcript/formatting/messageTransforms';
export * from '@/modules/chat-transcript/utils/transcript/formatting/streamingMarkdown';
export * from '@/modules/chat-transcript/utils/transcript/formatting/syntaxHighlightTheme';
