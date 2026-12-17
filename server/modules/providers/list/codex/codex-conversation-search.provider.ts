/**
 * Codex's conversation-search strategy, mounted as
 * `CodexProvider.conversationSearch`.
 *
 * The parser owns the Codex rollout row format (`event_msg` user/agent-reasoning
 * rows and `response_item` message/reasoning rows) through the transcript
 * helpers in this package; the shared scan decides which files to visit and
 * renders the snippets.
 */
import fsSync from 'node:fs';
import readline from 'node:readline';

import { addProviderSessionMatch, providerSessionSummaryText } from '@/shared/provider-conversation-search.js';
import type {
  IProviderConversationSearch,
  ProviderConversationSearchMatch,
  ProviderConversationSearchResult,
  ProviderConversationSearchRuntime,
  ProviderConversationSearchSession,
} from '@/shared/types.js';

import {
  extractCodexText,
  isInternalCodexContent,
  isVisibleCodexUserMessage,
} from './sessions/codex-transcript-format.js';

type AnyRecord = Record<string, any>;

export class CodexConversationSearchProvider implements IProviderConversationSearch {
  readonly provider = 'codex';

  async parse(
    session: ProviderConversationSearchSession,
    runtime: ProviderConversationSearchRuntime,
  ): Promise<ProviderConversationSearchResult | null> {
    const matches: ProviderConversationSearchMatch[] = [];
    let latestUserMessageText: string | null = null;
    const seenMessageFingerprints = new Set<string>();

    try {
      const fileStream = fsSync.createReadStream(session.jsonl_path);
      const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

      for await (const line of rl) {
        if (runtime.totalMatches >= runtime.limit || runtime.isAborted()) {
          break;
        }
        if (!line.trim()) {
          continue;
        }

        let entry: AnyRecord;
        try {
          entry = JSON.parse(line) as AnyRecord;
        } catch {
          continue;
        }

        let text: string | null = null;
        let role: 'user' | 'assistant' | null = null;

        if (entry.type === 'event_msg' && isVisibleCodexUserMessage(entry.payload as AnyRecord)) {
          text = String(entry.payload.message);
          role = 'user';
        } else if (
          entry.type === 'event_msg'
          && entry.payload?.type === 'agent_reasoning'
          && typeof entry.payload?.text === 'string'
        ) {
          text = String(entry.payload.text);
          role = 'assistant';
        } else if (entry.type === 'response_item' && entry.payload?.type === 'message') {
          const payload = entry.payload as AnyRecord;
          if (payload.role === 'user') {
            text = extractCodexText(payload.content, ' ');
            role = 'user';
          } else if (payload.role === 'assistant') {
            text = extractCodexText(payload.content, ' ');
            role = 'assistant';
          }
        } else if (entry.type === 'response_item' && entry.payload?.type === 'reasoning') {
          const summaryText = Array.isArray(entry.payload.summary)
            ? entry.payload.summary
              .map((item: AnyRecord) => (typeof item?.text === 'string' ? item.text : ''))
              .filter(Boolean)
              .join('\n')
            : '';

          if (summaryText.trim()) {
            text = summaryText;
            role = 'assistant';
          }
        }

        if (!text || !role) {
          continue;
        }
        if (isInternalCodexContent(text)) {
          continue;
        }
        if (role === 'user') {
          latestUserMessageText = text;
        }

        const fingerprint = `${role}:${text.trim().toLowerCase()}`;
        if (seenMessageFingerprints.has(fingerprint)) {
          continue;
        }
        seenMessageFingerprints.add(fingerprint);

        if (!runtime.matchesQuery(text)) {
          continue;
        }

        const { snippet, highlights } = runtime.buildSnippet(text);
        addProviderSessionMatch(runtime, matches, {
          role,
          snippet,
          highlights,
          timestamp: entry.timestamp ? String(entry.timestamp) : null,
          provider: 'codex',
        });
      }
    } catch {
      return null;
    }

    if (matches.length === 0) {
      return null;
    }

    return {
      sessionId: session.session_id,
      provider: 'codex',
      sessionSummary: providerSessionSummaryText(session.custom_name ?? null, latestUserMessageText, 'Codex Session'),
      matches,
    };
  }
}
