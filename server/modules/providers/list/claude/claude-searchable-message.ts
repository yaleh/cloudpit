/**
 * The user-visible meaning of one Claude transcript row.
 *
 * Claude mixes visible chat, compact summaries, and local command wrappers into
 * the same transcript stream. Conversation search operates on the
 * user-visible meaning of those rows rather than the raw wrapper syntax, and
 * the rule lives here — beside the provider that owns the format — so the
 * search facet can be mounted without importing the shared scan service.
 */
import { isClaudeRequestCaptureRow, stripAnsiSequences } from '@/shared/utils.js';

import {
  buildLocalCommandDisplayText,
  extractTaggedContent,
  isInternalContent,
  parseLocalCommandPayload,
} from './lifecycle/claude-transcript-format.js';

type AnyRecord = Record<string, any>;

type ClaudeSearchableMessage = {
  text: string;
  role: 'user' | 'assistant';
};

function extractClaudeText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }

  if (!Array.isArray(content)) {
    return '';
  }

  return content
    .filter((part: AnyRecord) => part?.type === 'text' && typeof part?.text === 'string')
    .map((part: AnyRecord) => String(part.text))
    .join(' ');
}

export function extractClaudeSearchableMessage(entry: AnyRecord): ClaudeSearchableMessage | null {
  // Request-capture rows carry a wire `message` but are not the conversation.
  if (isClaudeRequestCaptureRow(entry) || !entry.message?.content || entry.isApiErrorMessage) {
    return null;
  }

  const rawRole = entry.message.role;
  if (rawRole !== 'user' && rawRole !== 'assistant') {
    return null;
  }

  if (typeof entry.message.content === 'string') {
    const content = String(entry.message.content);

    if (entry.isCompactSummary === true && content.trim()) {
      return {
        text: content,
        role: 'assistant',
      };
    }

    const localCommand = parseLocalCommandPayload(content);
    if (localCommand) {
      const displayText = buildLocalCommandDisplayText(localCommand);
      return displayText
        ? {
            text: displayText,
            role: 'user',
          }
        : null;
    }

    const localCommandStdout = extractTaggedContent(content, 'local-command-stdout');
    if (localCommandStdout !== null) {
      const stdoutText = stripAnsiSequences(localCommandStdout).trim();
      return stdoutText
        ? {
            text: stdoutText,
            role: 'assistant',
          }
        : null;
    }

    if (!content || isInternalContent(content)) {
      return null;
    }

    return {
      text: content,
      role: rawRole,
    };
  }

  const text = extractClaudeText(entry.message.content);
  if (!text) {
    return null;
  }

  if (entry.isCompactSummary === true) {
    return {
      text,
      role: 'assistant',
    };
  }

  if (isInternalContent(text)) {
    return null;
  }

  return {
    text,
    role: rawRole,
  };
}
