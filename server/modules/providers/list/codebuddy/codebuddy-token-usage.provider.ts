import {
  codebuddyProjectSlug,
  listCodebuddyTranscripts,
  resolveCodebuddyProjectsRoot,
  resolveCodebuddyTranscriptPath,
} from '@/modules/providers/list/codebuddy/sessions/codebuddy-sessions.js';
import { CODEBUDDY_DEFAULT_CONTEXT_WINDOW } from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js';
import type {
  IProviderTokenUsage,
  ProviderTokenUsageDependencies,
  ProviderTokenUsageReading,
  ProviderTokenUsageSession,
} from '@/shared/interfaces.js';
import type { AnyRecord } from '@/shared/types.js';
import { readObjectRecord, readOptionalString } from '@/shared/utils.js';

/**
 * The tail window this reader starts from. A session's whole-spend reading sums
 * every `model-usage` row, so a transcript larger than this window is read in
 * full instead (a tail-only sum would silently undercount earlier turns). The
 * tail is the fast path for the common small transcript.
 */
const TOKEN_USAGE_TAIL_BYTES = 4 * 1024 * 1024;

/** The answer for a transcript this build cannot read usage from. */
function unsupportedCodebuddyTokenUsage(message: string): ProviderTokenUsageReading {
  return {
    used: 0,
    inputTokens: 0,
    outputTokens: 0,
    breakdown: { input: 0, output: 0 },
    unsupported: true,
    message,
  };
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Parses a JSONL transcript, skipping malformed or partial lines. */
function parseTranscriptRows(content: string): AnyRecord[] {
  const rows: AnyRecord[] = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) {
      continue;
    }
    try {
      const record = readObjectRecord(JSON.parse(line) as unknown);
      if (record) {
        rows.push(record);
      }
    } catch {
      // A partially written line is skipped, not fatal.
    }
  }
  return rows;
}

/**
 * The session-spend quantities one `model-usage` row reports.
 *
 * CodeBuddy writes the per-request counters under `providerData.usage`
 * (`{requests,inputTokens,outputTokens,totalTokens}`). A row without that block
 * is not a usage reading and contributes nothing — it is not a zero.
 */
function readModelUsageRow(row: AnyRecord): { inputTokens: number; outputTokens: number; model: string | null } | null {
  if (row.type !== 'model-usage') {
    return null;
  }
  const providerData = readObjectRecord(row.providerData);
  const usage = providerData ? readObjectRecord(providerData.usage) : null;
  if (!usage) {
    return null;
  }
  const inputTokens = readNumber(usage.inputTokens);
  const outputTokens = readNumber(usage.outputTokens);
  if (inputTokens === null && outputTokens === null) {
    return null;
  }
  const rawUsage = providerData ? readObjectRecord(providerData.rawUsage) : null;
  const quota = rawUsage ? readObjectRecord(rawUsage.quota) : null;
  const modelCalls = providerData && Array.isArray(providerData.model_calls) ? providerData.model_calls : null;
  const lastCall = modelCalls && modelCalls.length > 0
    ? readObjectRecord(modelCalls[modelCalls.length - 1])
    : null;
  const model = readOptionalString(quota?.model)
    ?? readOptionalString(lastCall?.model)
    ?? readOptionalString(providerData?.model)
    ?? null;
  return { inputTokens: inputTokens ?? 0, outputTokens: outputTokens ?? 0, model };
}

/**
 * The last context snapshot a transcript recorded.
 *
 * `context-usage` carries the prompt occupancy the live `usage_update` frame
 * also reports (`contextTokens`) plus its per-category split. The window itself
 * is not on the row; it comes from the model catalog / default.
 */
function readContextUsageRow(row: AnyRecord): { contextTokens: number; usageByCategory: AnyRecord | null } | null {
  if (row.type !== 'context-usage') {
    return null;
  }
  const contextTokens = readNumber(row.contextTokens);
  if (contextTokens === null) {
    return null;
  }
  return {
    contextTokens,
    usageByCategory: readObjectRecord(row.usageByCategory),
  };
}

export type CodebuddyTokenUsageProviderOptions = {
  /**
   * The selected model's context window, read from the model catalog's
   * `_meta.maxInputTokens`. Returning nothing falls back to the measured
   * default (960,000), never to the occupancy itself.
   */
  resolveModelContextWindow?: (
    modelId: string | null,
  ) => number | null | undefined | Promise<number | null | undefined>;
};

/**
 * CodeBuddy's historical usage reader: the whole session's spend and the newest
 * context snapshot, aggregated from the session's transcript JSONL.
 *
 * CodeBuddy writes `model-usage` rows per request and `context-usage` rows per
 * turn (proposal §4.2), so no sidecar store exists to query. The session row
 * names the transcript; a row that has not indexed it yet is resolved from the
 * projects root (by project path first, then by scanning for the session id).
 *
 * An absent transcript, or one with no usage rows, answers `unsupported` — not
 * a zero-filled "spent nothing" snapshot.
 */
export class CodebuddyTokenUsageProvider implements IProviderTokenUsage {
  private readonly resolveModelContextWindow: CodebuddyTokenUsageProviderOptions['resolveModelContextWindow'];

  constructor(options: CodebuddyTokenUsageProviderOptions = {}) {
    this.resolveModelContextWindow = options.resolveModelContextWindow;
  }

  async readSessionUsage(
    session: ProviderTokenUsageSession,
    dependencies: ProviderTokenUsageDependencies,
  ): Promise<ProviderTokenUsageReading> {
    const transcriptPath = await this.resolveTranscriptPath(session, dependencies);
    if (!transcriptPath) {
      return unsupportedCodebuddyTokenUsage(
        'The CodeBuddy transcript for this session was not found; no token usage is recorded.',
      );
    }

    let content: string;
    try {
      const tail = await dependencies.readTextFileTail(transcriptPath, TOKEN_USAGE_TAIL_BYTES);
      content = tail.isComplete ? tail.content : await dependencies.readTextFile(transcriptPath);
    } catch {
      return unsupportedCodebuddyTokenUsage(
        'The CodeBuddy transcript for this session could not be read; no token usage is recorded.',
      );
    }

    const rows = parseTranscriptRows(content);

    let inputTokens = 0;
    let outputTokens = 0;
    let sawModelUsage = false;
    let newestModel: string | null = null;
    let observedAt: string | null = null;
    let lastContext: { contextTokens: number; usageByCategory: AnyRecord | null } | null = null;

    for (const row of rows) {
      const usage = readModelUsageRow(row);
      if (usage) {
        sawModelUsage = true;
        inputTokens += usage.inputTokens;
        outputTokens += usage.outputTokens;
        newestModel = usage.model ?? newestModel;
        observedAt = readOptionalString(row.timestamp) ?? observedAt;
        continue;
      }
      const context = readContextUsageRow(row);
      if (context) {
        // File order is chronological, so the last reading is the newest.
        lastContext = context;
        observedAt = readOptionalString(row.timestamp) ?? observedAt;
      }
    }

    if (!sawModelUsage && !lastContext) {
      return unsupportedCodebuddyTokenUsage(
        'The CodeBuddy transcript for this session records no token usage yet.',
      );
    }

    const model = newestModel ?? session.model ?? null;
    const modelWindow = model
      ? await this.resolveModelContextWindow?.(model)
      : await this.resolveModelContextWindow?.(null);
    const contextWindow = typeof modelWindow === 'number' && Number.isFinite(modelWindow) && modelWindow > 0
      ? modelWindow
      : CODEBUDDY_DEFAULT_CONTEXT_WINDOW;

    const sessionSpend = sawModelUsage
      ? { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens }
      : undefined;
    const occupancyUsed = lastContext?.contextTokens;
    const reading: ProviderTokenUsageReading = {
      // Legacy dual-meaning field: the newest context occupancy when there is
      // one, so older consumers read the same number the chip shows.
      used: occupancyUsed ?? 0,
      total: contextWindow,
      ...(sessionSpend
        ? { sessionSpend, cumulative: sessionSpend }
        : {}),
      contextOccupancy: occupancyUsed === undefined
        ? { total: contextWindow }
        : { used: occupancyUsed, total: contextWindow },
      inputTokens,
      outputTokens,
      breakdown: { input: inputTokens, output: outputTokens },
      ...(observedAt ? { observedAt } : {}),
    };
    return reading;
  }

  /**
   * The transcript the session row names, else the projects-root location its
   * project path/session id imply. `null` means no readable file was found.
   */
  private async resolveTranscriptPath(
    session: ProviderTokenUsageSession,
    dependencies: ProviderTokenUsageDependencies,
  ): Promise<string | null> {
    if (session.jsonl_path && dependencies.fileExists(session.jsonl_path)) {
      return session.jsonl_path;
    }

    const projectsRoot = resolveCodebuddyProjectsRoot(dependencies.getHomeDirectory());
    const providerSessionId = session.provider_session_id || session.session_id;
    if (session.project_path) {
      const candidate = resolveCodebuddyTranscriptPath(projectsRoot, session.project_path, providerSessionId);
      if (dependencies.fileExists(candidate)) {
        return candidate;
      }
    }

    try {
      const transcripts = await listCodebuddyTranscripts(projectsRoot);
      const match = transcripts.find((entry) => entry.sessionId === providerSessionId);
      if (match) {
        return match.filePath;
      }
      // Last resort: the project path's slug matched but the row carried none.
      if (session.project_path) {
        const slug = codebuddyProjectSlug(session.project_path);
        const bySlug = transcripts.find((entry) => entry.slug === slug && entry.sessionId === providerSessionId);
        return bySlug?.filePath ?? null;
      }
    } catch {
      return null;
    }
    return null;
  }
}
