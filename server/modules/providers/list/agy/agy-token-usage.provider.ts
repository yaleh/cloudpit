import path from 'node:path';

import { resolveAgyTranscriptPath } from '@/modules/providers/list/agy/sessions/agy-summaries-db.js';
import { readAgySessionTranscript, readAgyTranscriptPrefixSource } from '@/modules/providers/list/agy/sessions/agy-transcript-reader.js';
import type {
  IProviderTokenUsage,
  ProviderTokenUsageDependencies,
  ProviderTokenUsageReading,
  ProviderTokenUsageSession,
} from '@/shared/interfaces.js';

/**
 * The answer for a transcript this build cannot read usage from.
 *
 * Two cases reach it and both mean "no snapshot", not "the session spent
 * zero": the session row has no readable transcript yet, or the transcript
 * contains no `PLANNER_RESPONSE` row that reported usage. A zero-filled
 * snapshot would tell `/cost` and the composer counter that the conversation
 * really spent nothing, which is exactly the fabricated reading this reader
 * replaces — `unsupported` is the honest answer the capability row now backs.
 */
function unsupportedAgyTokenUsage(message: string): ProviderTokenUsageReading {
  return {
    used: 0,
    inputTokens: 0,
    outputTokens: 0,
    breakdown: { input: 0, output: 0 },
    unsupported: true,
    message,
  };
}

/**
 * agy's historical usage reader: the whole session's spend and the newest
 * request's occupancy, aggregated from the session's `transcript_full.jsonl`.
 *
 * agy writes one `PLANNER_RESPONSE` per model step and puts the step's token
 * counters on that same row (`input_tokens`, `cache_read_tokens`,
 * `output_tokens`), so no sidecar store exists to query. The transcript is
 * already streamed row-by-row by the history reader; this facet reuses that
 * one forward pass instead of opening the file a second time or re-deriving
 * the counts from an already-normalized message list.
 *
 * The window comes from the newest step's model (`gemini-4-*` reports
 * 1,048,576, the gateway `v4.*`/`gpt-6-sol` family 200,000) and only falls
 * back to the shared default when the model is outside the measured table:
 * the window is per-model, and a constant under-reports one family by 5.24x.
 */
export class AgyTokenUsageProvider implements IProviderTokenUsage {
  async readSessionUsage(
    session: ProviderTokenUsageSession,
    dependencies: ProviderTokenUsageDependencies,
  ): Promise<ProviderTokenUsageReading> {
    const providerSessionId = session.provider_session_id || session.session_id;
    const sessionFilePath = session.jsonl_path
      ?? resolveAgyTranscriptPath(
        path.join(dependencies.getHomeDirectory(), '.gemini', 'antigravity-cli', 'brain'),
        providerSessionId,
      );

    let read: Awaited<ReturnType<typeof readAgySessionTranscript>>;
    try {
      // The explicit path is the session row's own record; the reader's
      // database fallback is only for callers that pass none. A forked session
      // also replays the retained parent prefix, so the reading counts the
      // spend of the conversation the edit kept, not just the suffix.
      read = await readAgySessionTranscript(session.session_id, sessionFilePath, {
        prefixSource: readAgyTranscriptPrefixSource(session.session_id),
      });
    } catch {
      return unsupportedAgyTokenUsage(
        'The Antigravity transcript for this session could not be read; no token usage is recorded.',
      );
    }

    return read.tokenUsage ?? unsupportedAgyTokenUsage(
      'The Antigravity transcript for this session records no token usage yet.',
    );
  }
}
