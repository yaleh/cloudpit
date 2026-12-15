/**
 * agy's conversation-search strategy, mounted as
 * `AgyProvider.conversationSearch`.
 *
 * The prose reader already excludes tool output (`GENERIC`) and call-only
 * `PLANNER_RESPONSE` rows, so search sees only what the conversation said. The
 * row vocabulary belongs to this package's transcript format; the shared scan
 * decides which files to visit and renders the snippets.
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

import { isAgyTranscriptRow, readAgyTranscriptMessage } from './sessions/history-edit/agy-transcript-format.js';

type AnyRecord = Record<string, any>;

export class AgyConversationSearchProvider implements IProviderConversationSearch {
  readonly provider = 'agy';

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
        if (!isAgyTranscriptRow(entry)) {
          continue;
        }

        const prose = readAgyTranscriptMessage(entry);
        if (!prose) {
          continue;
        }

        if (prose.role === 'user') {
          latestUserMessageText = prose.text;
        }

        const fingerprint = `${prose.role}:${prose.text.trim().toLowerCase()}`;
        if (seenMessageFingerprints.has(fingerprint)) {
          continue;
        }
        seenMessageFingerprints.add(fingerprint);

        if (!runtime.matchesQuery(prose.text)) {
          continue;
        }

        const { snippet, highlights } = runtime.buildSnippet(prose.text);
        addProviderSessionMatch(runtime, matches, {
          role: prose.role,
          snippet,
          highlights,
          timestamp: prose.timestamp,
          provider: 'agy',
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
      provider: 'agy',
      sessionSummary: providerSessionSummaryText(session.custom_name ?? null, latestUserMessageText, 'Antigravity Session'),
      matches,
    };
  }
}
