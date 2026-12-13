import type {
  DshTranscriptDirectoryReading,
  DshTranscriptEvent,
  DshTranscriptGeneration,
} from '@/modules/providers/list/dsh/sessions/transcript-reader.js';
import type {
  AnyRecord,
  NormalizedMessage,
  ProviderTranscriptMessage,
} from '@/shared/types.js';
import { createNormalizedMessage, readObjectRecord } from '@/shared/utils.js';

/**
 * DSH transcript event vocabulary (M3).
 *
 * The reader (`transcript-reader.ts`) validates envelopes; this module decides
 * what the envelopes mean. It mirrors the published
 * `@deepseek-ai/dsh-session@0.2.2-rc.5` event payloads, which are the shapes the
 * session log actually carries:
 *
 *   `user/message`      `{id, role:'user', source, content:[{type:'text',text}|…]}`
 *   `assistant/message` `{turn, step, message:{content:[text|reasoning|tool-call…]},
 *                         stream, usage?: TokenUsage, interrupted?: true}`
 *   `tool/call`         `{turn, step, callId, name, arguments:<raw JSON string>}`
 *   `tool/result`       `{turn, step, message:{content, toolCallId, isError?}, error?}`
 *   `session/title`     `{title, messageSeqs, source:{kind:'user'|'fallback'|'provider'}}`
 *
 * Only those five carry conversation-visible facts. Every other known event is
 * lifecycle/bookkeeping and is skipped. Unknown event types never reach this
 * module: the reader already refuses a required unknown type and skips an
 * `ignorable` one.
 *
 * Two rules the milestone calls out explicitly live here:
 *
 *   • **Prose only.** A text entry comes from `text` content blocks. Tool
 *     output is a `tool_result` entry, thinking is a `thinking` entry, and raw
 *     command/lifecycle payloads are not entries at all. The narrow
 *     {@link readDshTranscriptMessage} path answers ONLY a human
 *     `user/message` (`source.kind === 'user'`) or an assistant message.
 *   • **No fabricated usage.** `usage` is present only when at least one
 *     `assistant/message` reported a valid `TokenUsage`. Absent usage stays
 *     absent (the property is not emitted), never zeros. An optional counter
 *     (`cacheReadTokens`, …) becomes an aggregate only when every contributing
 *     reading carries it; otherwise the aggregate omits it and names it in the
 *     diagnostics rather than under-reporting it.
 */

const PROVIDER = 'dsh';

type EntryCommon = {
  /** Stable identity inside this transcript. */
  id: string;
  generation: number;
  seq: number;
  timestamp: string;
};

export type DshTranscriptTextEntry = EntryCommon & {
  kind: 'text';
  role: 'user' | 'assistant';
  text: string;
  /** `source.kind` of the message (`user`, `model`, a plugin producer, …). */
  sourceKind: string | null;
};

export type DshTranscriptThinkingEntry = EntryCommon & {
  kind: 'thinking';
  text: string;
};

export type DshTranscriptToolUseEntry = EntryCommon & {
  kind: 'tool_use';
  toolId: string;
  toolName: string;
  /** The parsed `arguments` object/array, or the raw string when unparseable. */
  toolInput: unknown;
  rawArguments: string;
  argumentsParsed: boolean;
  /** True when the turn/generation ended before a matching `tool/result`. */
  pendingResult: boolean;
};

export type DshTranscriptToolResultEntry = EntryCommon & {
  kind: 'tool_result';
  toolId: string;
  content: string;
  isError: boolean;
  /** False when no `tool/call` in the same generation carried this `callId`. */
  paired: boolean;
};

export type DshTranscriptEntry =
  | DshTranscriptTextEntry
  | DshTranscriptThinkingEntry
  | DshTranscriptToolUseEntry
  | DshTranscriptToolResultEntry;

export type DshTranscriptTitle = {
  text: string;
  timestamp: string;
  /** `source.kind` of the latest `session/title` event. */
  sourceKind: string | null;
};

export type DshTranscriptUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  /** How many `assistant/message` readings contributed. */
  calls: number;
};

export type DshTranscriptDiagnostics = {
  unpairedToolResults: number;
  pendingToolCalls: number;
  unparsedToolArguments: number;
  invalidUsageReadings: number;
  /** Optional usage counters omitted because only some readings carried them. */
  partialUsageFields: string[];
  /** Results that named a call from an earlier generation (never paired across it). */
  generationCrossingPairs: number;
};

export type DshTranscript = {
  sessionId: string;
  title: DshTranscriptTitle | null;
  /** Header `createdAt` of the first generation, ISO. */
  createdAt: string;
  /** Newest event instant (or `createdAt` when the log has no events), ISO. */
  updatedAt: string;
  /** Plaintext format generations in ascending order. */
  generations: number[];
  /** Number of boundaries between adjacent generations. */
  generationTransitions: number;
  entries: DshTranscriptEntry[];
  /** Absent when no assistant message carried usage. */
  usage?: DshTranscriptUsage;
  diagnostics: DshTranscriptDiagnostics;
};

type TextBlock = {
  type: 'text' | 'reasoning';
  text: string;
};

const readContentBlocks = (content: unknown): TextBlock[] => {
  if (!Array.isArray(content)) {
    return [];
  }
  const blocks: TextBlock[] = [];
  for (const candidate of content) {
    const record = readObjectRecord(candidate);
    if (!record) {
      continue;
    }
    if ((record.type === 'text' || record.type === 'reasoning')
      && typeof record.text === 'string'
      && record.text.trim() !== '') {
      blocks.push({ type: record.type, text: record.text });
    }
  }
  return blocks;
};

const joinBlocks = (
  content: unknown,
  type: TextBlock['type'],
): string => readContentBlocks(content)
  .filter((block) => block.type === type)
  .map((block) => block.text)
  .join('\n');

const sourceKindOf = (source: unknown): string | null => {
  const record = readObjectRecord(source);
  return record && typeof record.kind === 'string' ? record.kind : null;
};

const entryCommon = (
  generation: number,
  seq: number,
  timestamp: string,
  suffix?: string,
): EntryCommon => ({
  id: `dsh-${generation}-${seq}${suffix ? `-${suffix}` : ''}`,
  generation,
  seq,
  timestamp,
});

/**
 * Turns ONE physical event into transcript entries, without any file context.
 *
 * This is the row-level vocabulary shared by the whole-file normalizer and the
 * provider's `normalizeMessage`/`readTranscriptMessage` paths. A `tool/result`
 * read here can never be paired (there is no preceding row in view), so it
 * answers `paired: false`; a `tool/call` answers `pendingResult: true`. The
 * whole-file normalizer revisits both flags with the surrounding rows.
 */
export const normalizeDshTranscriptEvent = (event: DshTranscriptEvent): DshTranscriptEntry[] => {
  const data = readObjectRecord(event.data);
  if (!data) {
    return [];
  }
  const common = entryCommon(event.generation, event.seq, event.time);

  if (event.type === 'user/message') {
    const text = joinBlocks(data.content, 'text');
    if (!text) {
      return [];
    }
    return [{
      ...common,
      kind: 'text',
      role: 'user',
      text,
      sourceKind: sourceKindOf(data.source),
    }];
  }

  if (event.type === 'assistant/message') {
    const message = readObjectRecord(data.message);
    if (!message) {
      return [];
    }
    const entries: DshTranscriptEntry[] = [];
    const reasoning = joinBlocks(message.content, 'reasoning');
    if (reasoning) {
      entries.push({ ...common, id: `${common.id}-thinking`, kind: 'thinking', text: reasoning });
    }
    const text = joinBlocks(message.content, 'text');
    if (text) {
      entries.push({
        ...common,
        id: `${common.id}-text`,
        kind: 'text',
        role: 'assistant',
        text,
        sourceKind: sourceKindOf(message.source),
      });
    }
    // Tool-call blocks inside `message.content` duplicate the dedicated
    // `tool/call` events; the event stream is authoritative for pairing.
    return entries;
  }

  if (event.type === 'tool/call') {
    const toolId = typeof data.callId === 'string' && data.callId.trim() !== ''
      ? data.callId
      : `dsh-call-${event.generation}-${event.seq}`;
    const toolName = typeof data.name === 'string' && data.name.trim() !== ''
      ? data.name
      : 'unknown-tool';
    const rawArguments = typeof data.arguments === 'string' ? data.arguments : '';
    const parsed = parseToolArguments(rawArguments);
    return [{
      ...common,
      kind: 'tool_use',
      toolId,
      toolName,
      toolInput: parsed.parsed ? parsed.value : rawArguments,
      rawArguments,
      argumentsParsed: parsed.parsed,
      pendingResult: true,
    }];
  }

  if (event.type === 'tool/result') {
    const message = readObjectRecord(data.message);
    if (!message) {
      return [];
    }
    const toolId = typeof message.toolCallId === 'string' && message.toolCallId.trim() !== ''
      ? message.toolCallId
      : `dsh-result-${event.generation}-${event.seq}`;
    const error = readObjectRecord(data.error);
    const errorReason = error && typeof error.reason === 'string' ? error.reason : '';
    const content = joinBlocks(message.content, 'text') || errorReason;
    return [{
      ...common,
      kind: 'tool_result',
      toolId,
      content,
      isError: message.isError === true || error !== null,
      paired: false,
    }];
  }

  return [];
};

const parseToolArguments = (raw: string): { parsed: boolean; value: unknown } => {
  if (raw.trim() === '') {
    return { parsed: true, value: null };
  }
  try {
    return { parsed: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { parsed: false, value: null };
  }
};

type UsageReading = {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
};

const readUsage = (usage: unknown): UsageReading | null => {
  const record = readObjectRecord(usage);
  if (!record) {
    return null;
  }
  const inputTokens = record.inputTokens;
  const outputTokens = record.outputTokens;
  if (typeof inputTokens !== 'number' || !Number.isFinite(inputTokens) || inputTokens < 0
    || typeof outputTokens !== 'number' || !Number.isFinite(outputTokens) || outputTokens < 0) {
    return null;
  }
  const optional = (key: 'totalTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'reasoningTokens') =>
    (typeof record[key] === 'number' && Number.isFinite(record[key]) ? record[key] as number : undefined);
  return {
    inputTokens,
    outputTokens,
    totalTokens: optional('totalTokens'),
    cacheReadTokens: optional('cacheReadTokens'),
    cacheWriteTokens: optional('cacheWriteTokens'),
    reasoningTokens: optional('reasoningTokens'),
  };
};

const OPTIONAL_USAGE_FIELDS = [
  'totalTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'reasoningTokens',
] as const;

/**
 * Normalizes a whole plaintext transcript (all generations, ascending).
 */
export const normalizeDshTranscript = (
  reading: Extract<DshTranscriptDirectoryReading, { status: 'ok' }>,
  options: { sessionId?: string | null } = {},
): DshTranscript => {
  const generations = reading.generations;
  const firstGeneration = generations[0];
  const entries: DshTranscriptEntry[] = [];
  const diagnostics: DshTranscriptDiagnostics = {
    unpairedToolResults: 0,
    pendingToolCalls: 0,
    unparsedToolArguments: 0,
    invalidUsageReadings: 0,
    partialUsageFields: [],
    generationCrossingPairs: 0,
  };

  const pendingCalls = new Map<string, DshTranscriptToolUseEntry>();
  let previousGenerationCallIds = new Set<string>();
  let currentGeneration: number | null = null;
  let latestEventMs = 0;
  let title: DshTranscriptTitle | null = null;
  const usageReadings: UsageReading[] = [];

  const closeGeneration = (): void => {
    for (const call of pendingCalls.values()) {
      call.pendingResult = true;
    }
    previousGenerationCallIds = new Set(pendingCalls.keys());
    pendingCalls.clear();
  };

  for (const generation of generations) {
    if (currentGeneration !== null && generation.version !== currentGeneration) {
      closeGeneration();
    }
    currentGeneration = generation.version;

    for (const event of generation.events) {
      if (event.timeMs > latestEventMs) {
        latestEventMs = event.timeMs;
      }

      if (event.type === 'session/title') {
        const data = readObjectRecord(event.data);
        const text = data && typeof data.title === 'string' ? data.title.trim() : '';
        if (text) {
          const source = readObjectRecord(data?.source);
          title = {
            text,
            timestamp: event.time,
            sourceKind: source && typeof source.kind === 'string' ? source.kind : null,
          };
        }
        continue;
      }

      if (event.type === 'assistant/message') {
        const data = readObjectRecord(event.data);
        const usage = data ? readUsage(data.usage) : null;
        if (data && data.usage !== undefined && data.usage !== null) {
          if (usage) {
            usageReadings.push(usage);
          } else {
            diagnostics.invalidUsageReadings += 1;
          }
        }
      }

      const normalized = normalizeDshTranscriptEvent(event);

      for (const entry of normalized) {
        if (entry.kind === 'tool_use') {
          if (!entry.argumentsParsed) {
            diagnostics.unparsedToolArguments += 1;
          }
          pendingCalls.set(entry.toolId, entry);
          entries.push(entry);
          continue;
        }

        if (entry.kind === 'tool_result') {
          const call = pendingCalls.get(entry.toolId);
          if (call) {
            entry.paired = true;
            call.pendingResult = false;
            pendingCalls.delete(entry.toolId);
          } else {
            if (previousGenerationCallIds.has(entry.toolId)) {
              diagnostics.generationCrossingPairs += 1;
            }
            diagnostics.unpairedToolResults += 1;
          }
          entries.push(entry);
          continue;
        }

        entries.push(entry);
      }
    }
  }
  closeGeneration();
  for (const call of entries) {
    if (call.kind === 'tool_use' && call.pendingResult) {
      diagnostics.pendingToolCalls += 1;
    }
  }

  const usage = aggregateUsage(usageReadings, diagnostics);

  return {
    sessionId: options.sessionId ?? firstGeneration?.header.id ?? '',
    title,
    createdAt: firstGeneration?.header.createdAt ?? new Date(0).toISOString(),
    updatedAt: latestEventMs > 0 ? new Date(latestEventMs).toISOString() : firstGeneration?.header.createdAt ?? new Date(0).toISOString(),
    generations: generations.map((generation) => generation.version),
    generationTransitions: Math.max(0, generations.length - 1),
    entries,
    ...(usage ? { usage } : {}),
    diagnostics,
  };
};

const aggregateUsage = (
  readings: UsageReading[],
  diagnostics: DshTranscriptDiagnostics,
): DshTranscriptUsage | undefined => {
  if (readings.length === 0) {
    return undefined;
  }
  const sum = (key: 'inputTokens' | 'outputTokens' | (typeof OPTIONAL_USAGE_FIELDS)[number]): number =>
    readings.reduce((total, reading) => total + (reading[key] ?? 0), 0);

  const usage: DshTranscriptUsage = {
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    calls: readings.length,
  };

  const partial: string[] = [];
  for (const key of OPTIONAL_USAGE_FIELDS) {
    const carried = readings.filter((reading) => reading[key] !== undefined).length;
    if (carried === readings.length) {
      usage[key] = sum(key);
    } else if (carried > 0) {
      partial.push(key);
    }
  }
  diagnostics.partialUsageFields = partial;
  return usage;
};

/**
 * The prose entries of a normalized transcript — text only, no tool blocks,
 * thinking, lifecycle payloads or raw JSON.
 */
export const proseEntriesOf = (
  transcript: DshTranscript,
): Array<{ role: 'user' | 'assistant'; text: string; timestamp: string }> =>
  transcript.entries.flatMap((entry) => entry.kind === 'text'
    ? [{ role: entry.role, text: entry.text, timestamp: entry.timestamp }]
    : []);

/**
 * Projects normalized entries onto the shared transcript message shape.
 */
export const toNormalizedMessages = (
  transcript: DshTranscript,
  sessionId: string,
): NormalizedMessage[] => transcript.entries.map((entry) => {
  if (entry.kind === 'text') {
    return createNormalizedMessage({
      id: entry.id,
      sessionId,
      timestamp: entry.timestamp,
      provider: PROVIDER,
      kind: 'text',
      role: entry.role,
      content: entry.text,
    });
  }
  if (entry.kind === 'thinking') {
    return createNormalizedMessage({
      id: entry.id,
      sessionId,
      timestamp: entry.timestamp,
      provider: PROVIDER,
      kind: 'thinking',
      role: 'assistant',
      content: entry.text,
    });
  }
  if (entry.kind === 'tool_use') {
    return createNormalizedMessage({
      id: entry.id,
      sessionId,
      timestamp: entry.timestamp,
      provider: PROVIDER,
      kind: 'tool_use',
      toolId: entry.toolId,
      toolName: entry.toolName,
      toolInput: entry.toolInput,
    });
  }
  return createNormalizedMessage({
    id: entry.id,
    sessionId,
    timestamp: entry.timestamp,
    provider: PROVIDER,
    kind: 'tool_result',
    // The top-level `content` is the carrier the shared chat projection reads
    // (it pairs a tool_result row onto its tool_use by `toolId` and renders
    // `tr.content`); the nested `toolResult` keeps the typed reading. Every
    // sibling provider's normalizer sets both, so a nested-only row would reach
    // the client as an undefined string and break the transcript projection.
    content: entry.content,
    toolId: entry.toolId,
    toolResult: { content: entry.content, isError: entry.isError },
    isError: entry.isError,
  });
});

/**
 * The narrow prose reading behind `IProviderSessions.readTranscriptMessage`.
 *
 * Returns prose only for a human `user/message` (`source.kind === 'user'`) or an
 * `assistant/message`; every other row — synthetic injections, tool traffic,
 * thinking, titles, lifecycle — answers `null`.
 */
export const readDshTranscriptMessage = (row: unknown): ProviderTranscriptMessage | null => {
  const record = readObjectRecord(row);
  if (!record || typeof record.type !== 'string' || !readObjectRecord(record.data)) {
    return null;
  }
  const data = readObjectRecord(record.data) as AnyRecord;
  const timestamp = typeof record.time === 'number' && Number.isFinite(record.time) && record.time >= 0
    ? new Date(record.time).toISOString()
    : null;

  if (record.type === 'user/message') {
    if (sourceKindOf(data.source) !== 'user') {
      return null;
    }
    const text = joinBlocks(data.content, 'text');
    return text ? { role: 'user', text, timestamp } : null;
  }

  if (record.type === 'assistant/message') {
    const message = readObjectRecord(data.message);
    const text = message ? joinBlocks(message.content, 'text') : '';
    return text ? { role: 'assistant', text, timestamp } : null;
  }

  return null;
};

/** Reads the current (last) generation's title without normalizing the body. */
export const readDshTranscriptTitle = (
  generation: DshTranscriptGeneration,
): DshTranscriptTitle | null => {
  let title: DshTranscriptTitle | null = null;
  for (const event of generation.events) {
    if (event.type !== 'session/title') {
      continue;
    }
    const data = readObjectRecord(event.data);
    const text = data && typeof data.title === 'string' ? data.title.trim() : '';
    if (text) {
      const source = readObjectRecord(data?.source);
      title = {
        text,
        timestamp: event.time,
        sourceKind: source && typeof source.kind === 'string' ? source.kind : null,
      };
    }
  }
  return title;
};
