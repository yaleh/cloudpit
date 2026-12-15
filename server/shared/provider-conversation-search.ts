/**
 * The small state helpers every provider-owned conversation-search parser uses.
 *
 * WHY A SHARED MODULE. The scan loop and the parsers live in different
 * directories now (the parser is mounted by its provider package), so these
 * pure helpers cannot live beside the loop without making each provider import
 * `modules/providers/services` — the directory edge that would close the
 * `providers/list` ↔ `providers/services` cycle. They are shared vocabulary,
 * not provider state: the parser decides WHAT to add, this module decides how a
 * match is capped, keyed and summarised exactly once.
 */
import type {
  ProviderConversationSearchMatch,
  ProviderConversationSearchRuntime,
} from './types/provider-contract.js';

/** Matches kept per app session; the rest of a matching transcript is skipped. */
export const MAX_PROVIDER_SESSION_MATCHES = 2;

/** The `provider:session_id` key the scan visits sessions under. */
export function providerSessionKey(session: { provider: string; session_id: string }): string {
  return `${session.provider}:${session.session_id}`;
}

/**
 * The one-line title a search result shows: the recorded name when it has one,
 * then the parser's own fallback text, then the caller's empty-state label.
 */
export function providerSessionSummaryText(
  customName: string | null,
  fallback: string | null | undefined,
  emptyLabel: string,
): string {
  const trimmedCustomName = typeof customName === 'string' ? customName.trim() : '';
  if (trimmedCustomName) {
    return trimmedCustomName;
  }

  const trimmedFallback = typeof fallback === 'string' ? fallback.trim() : '';
  if (!trimmedFallback) {
    return emptyLabel;
  }

  return trimmedFallback.length > 50 ? `${trimmedFallback.slice(0, 50)}...` : trimmedFallback;
}

/**
 * Appends one hit unless the call's limit or the per-session cap is reached.
 *
 * Both ceilings are read here rather than in each parser so a provider cannot
 * report more hits than the scan budgeted for.
 */
export function addProviderSessionMatch(
  runtime: ProviderConversationSearchRuntime,
  matches: ProviderConversationSearchMatch[],
  match: ProviderConversationSearchMatch,
): void {
  if (runtime.totalMatches >= runtime.limit || matches.length >= MAX_PROVIDER_SESSION_MATCHES) {
    return;
  }

  matches.push(match);
  runtime.totalMatches += 1;
}
