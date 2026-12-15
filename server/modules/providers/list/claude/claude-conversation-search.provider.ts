/**
 * Claude's conversation-search strategy, mounted as
 * `ClaudeProvider.conversationSearch`.
 *
 * One transcript file can back several app sessions, so this facet also
 * pre-indexes the file's rows (`indexSessionsForFile`): the shared scan decides
 * WHICH files to visit, the parser decides which sessions each row belongs to.
 * The parser owns Claude's row format — compact summaries, local-command
 * wrappers and request-capture rows are read by
 * {@link extractClaudeSearchableMessage}, not by the shared loop.
 */
import fsSync from 'node:fs';
import readline from 'node:readline';

import { addProviderSessionMatch, providerSessionKey, providerSessionSummaryText } from '@/shared/provider-conversation-search.js';
import type {
  IProviderConversationSearch,
  ProviderConversationSearchMatch,
  ProviderConversationSearchResult,
  ProviderConversationSearchRuntime,
  ProviderConversationSearchSession,
} from '@/shared/types.js';

import { extractClaudeSearchableMessage } from './claude-searchable-message.js';

type AnyRecord = Record<string, any>;

type ClaudeSessionSearchState = {
  matches: ProviderConversationSearchMatch[];
  pendingSummaries: Map<string, string>;
  fallbackUserText: string | null;
  fallbackAssistantText: string | null;
  resolvedSummary: string | null;
};

export class ClaudeConversationSearchProvider implements IProviderConversationSearch {
  readonly provider = 'claude';

  /**
   * Indexes every app session backed by one transcript file, so a parse of that
   * file can attribute each row to the session it belongs to.
   */
  indexSessionsForFile(
    provider: string,
    fileKey: string,
    sessions: ProviderConversationSearchSession[],
    runtime: ProviderConversationSearchRuntime,
  ): void {
    const providerSessions = sessions.filter((session) => session.provider === provider);
    if (providerSessions.length > 0) {
      runtime.claudeSessionsByFileKey.set(fileKey, providerSessions);
    }
  }

  async parse(
    session: ProviderConversationSearchSession,
    runtime: ProviderConversationSearchRuntime,
  ): Promise<ProviderConversationSearchResult | null> {
    const fileKey = runtime.normalizeComparablePath(session.jsonl_path);
    if (!fileKey) {
      return null;
    }

    if (!runtime.claudeFileResultsCache.has(fileKey)) {
      const sessionsForFile = runtime.claudeSessionsByFileKey.get(fileKey) || [];
      const matchedSessionsForFile = sessionsForFile.filter((candidate) =>
        runtime.matchedSessionKeys.has(providerSessionKey(candidate)),
      );

      const targetSessions = matchedSessionsForFile.length > 0
        ? matchedSessionsForFile
        : [session];

      // Transcript lines are tagged with the provider session id (e.g. Claude's
      // own conversation UUID), which is not necessarily the app-facing
      // `session_id`. Match and attribute by the provider id, but map results
      // back to the internal `session_id` the rest of the app uses.
      const providerToInternalId = new Map<string, string>();
      const customNameBySessionId = new Map<string, string | null>();
      for (const candidate of targetSessions) {
        const providerId = candidate.provider_session_id || candidate.session_id;
        providerToInternalId.set(providerId, candidate.session_id);
        customNameBySessionId.set(providerId, candidate.custom_name ?? null);
      }
      const targetSessionIds = new Set(providerToInternalId.keys());

      const sessionStateById = new Map<string, ClaudeSessionSearchState>();
      const getSessionState = (sessionId: string): ClaudeSessionSearchState => {
        if (!sessionStateById.has(sessionId)) {
          sessionStateById.set(sessionId, {
            matches: [],
            pendingSummaries: new Map<string, string>(),
            fallbackUserText: null,
            fallbackAssistantText: null,
            resolvedSummary: null,
          });
        }
        return sessionStateById.get(sessionId) as ClaudeSessionSearchState;
      };

      let currentSessionId: string | null = null;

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

          if (entry.sessionId) {
            currentSessionId = String(entry.sessionId);
          }
          const entrySessionId = entry.sessionId
            ? String(entry.sessionId)
            : currentSessionId;
          if (!entrySessionId || !targetSessionIds.has(entrySessionId)) {
            continue;
          }

          const state = getSessionState(entrySessionId);

          if (entry.type === 'summary' && entry.summary) {
            const summaryValue = String(entry.summary);
            if (entry.sessionId) {
              state.resolvedSummary = summaryValue;
            } else if (entry.leafUuid) {
              state.pendingSummaries.set(String(entry.leafUuid), summaryValue);
            }
          }

          if (!state.resolvedSummary && entry.parentUuid) {
            const pendingSummary = state.pendingSummaries.get(String(entry.parentUuid));
            if (pendingSummary) {
              state.resolvedSummary = pendingSummary;
            }
          }

          const searchableMessage = extractClaudeSearchableMessage(entry);
          if (!searchableMessage) {
            continue;
          }

          const { text, role } = searchableMessage;

          /**
           * Claude compact summaries are the most faithful session-summary
           * source after a `/compact` because they describe the post-compaction
           * state that the resumed session actually continues from. Prefer them
           * over generic fallback user text when present.
           */
          if (entry.isCompactSummary === true) {
            state.resolvedSummary = text;
          }

          if (role === 'user') {
            state.fallbackUserText = text;
          } else {
            state.fallbackAssistantText = text;
          }

          if (!runtime.matchesQuery(text)) {
            continue;
          }

          const { snippet, highlights } = runtime.buildSnippet(text);
          addProviderSessionMatch(runtime, state.matches, {
            role,
            snippet,
            highlights,
            timestamp: entry.timestamp ? String(entry.timestamp) : null,
            provider: 'claude',
            messageUuid: entry.uuid ? String(entry.uuid) : null,
          });
        }
      } catch {
        runtime.claudeFileResultsCache.set(fileKey, new Map());
        return null;
      }

      const fileResults = new Map<string, ProviderConversationSearchResult>();
      for (const [sessionId, state] of sessionStateById.entries()) {
        if (state.matches.length === 0) {
          continue;
        }

        const internalSessionId = providerToInternalId.get(sessionId) ?? sessionId;
        fileResults.set(internalSessionId, {
          sessionId: internalSessionId,
          provider: 'claude',
          sessionSummary: providerSessionSummaryText(
            customNameBySessionId.get(sessionId) ?? null,
            state.resolvedSummary || state.fallbackUserText || state.fallbackAssistantText,
            'New Session',
          ),
          matches: state.matches,
        });
      }

      runtime.claudeFileResultsCache.set(fileKey, fileResults);
    }

    return runtime.claudeFileResultsCache.get(fileKey)?.get(session.session_id) ?? null;
  }
}
