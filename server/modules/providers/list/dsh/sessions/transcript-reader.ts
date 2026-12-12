import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { readObjectRecord } from '@/shared/utils.js';

/**
 * DSH `compression:none` session-journal reader (M3).
 *
 * The measured storage contract (M0 proposal §5) is
 * `<DSH_HOME>/sessions/<cwd-dir>/<session-id>/session[.vN].jsonl`:
 *
 *   • the first line is the session header (`{type:'session', version, id, …}`);
 *   • every later line is one logical event envelope
 *     `{type, seq, time, data, ignorable?}` (measured in
 *     `server/modules/providers/tests/fixtures/dsh-acp-session.jsonl`, and the
 *     published `@deepseek-ai/dsh-session@0.2.2-rc.5` types);
 *   • `seq` is contiguous from 0 inside one generation, `time` is epoch ms;
 *   • `session.jsonl` names generation 0, every later generation carries
 *     `.vN` before `.jsonl` (`@deepseek-ai/dsh-session-format` `filename.ts`);
 *   • a `.jsonl.zstd` file is a compressed generation this reader NEVER decodes.
 *
 * This module is deliberately a *physical* reader: it validates envelopes and
 * states generation boundaries, duplicate rows, torn tails and unsupported
 * compression, but it does not decide what any event means. The row vocabulary
 * belongs to `transcript-normalizer.ts`.
 *
 * Torn tail. The published persistence writer scans records by newline and
 * ignores "a final record without a newline as a torn tail" (its own
 * `SessionLogScanner.finish` doc). A crash between the last complete record and
 * the next one leaves exactly that shape. The reader therefore drops one
 * unparseable FINAL line only when the file has no terminating newline; any
 * other unparseable line is mid-file corruption and fails closed.
 *
 * Unknown events. The published reader refuses an unrecognized event type
 * unless the event carries `ignorable: true` (`SessionEvent.ignorable`). The
 * transcript reader keeps that rule instead of silently skipping: a required
 * event it cannot interpret is an explicit `unsupported` reading, never a
 * partially-guessed transcript.
 */

/** The only compression suffix this reader accepts as plaintext. */
export const DSH_TRANSCRIPT_COMPRESSION = 'none' as const;

/** The explicit outcome for a compressed journal. */
export const DSH_TRANSCRIPT_ZSTD_UNSUPPORTED_REASON =
  'DSH zstd journals are not decoded; only compression:none session[.vN].jsonl is readable';

/** Generation 0 keeps the original name (`@deepseek-ai/dsh-session-format`). */
export const DSH_TRANSCRIPT_ZERO_GENERATION_FILENAME = 'session.jsonl';

/** Every later generation carries a lowercase, non-zero, non-padded `.vN`. */
export const DSH_TRANSCRIPT_GENERATION_FILENAME = /^session\.v([1-9][0-9]*)\.jsonl$/;

/** The compression suffix that makes a generation unreadable here. */
export const DSH_TRANSCRIPT_ZSTD_SUFFIX = '.zstd';

/**
 * The event vocabulary of `@deepseek-ai/dsh-session@0.2.2-rc.5`
 * (`KNOWN_SESSION_EVENT_TYPES`, generated from its `SessionEventMap`).
 *
 * Copied verbatim rather than imported: this repo does not depend on the DSH
 * package, and CI must not require a real installation. A type outside this set
 * is "unknown" exactly as the published reader defines it.
 */
export const DSH_KNOWN_TRANSCRIPT_EVENT_TYPES: readonly string[] = [
  'agent-preset/selected',
  'agent/inbox/spliced',
  'approval/asked',
  'approval/decided',
  'approval/policy',
  'assistant/attempt',
  'assistant/message',
  'command/done',
  'command/run',
  'compaction/end',
  'compaction/prune',
  'compaction/start',
  'compaction/summary',
  'deliverables/presented',
  'developer/message',
  'feedback/message-delete',
  'feedback/message-put',
  'feedback/record',
  'goal/change',
  'hook/invoked',
  'hook/result',
  'image/offload',
  'job/registered',
  'job/settled',
  'llm/retry',
  'llm/retry-started',
  'model/selection',
  'permission/preset',
  'plan/mode',
  'request/context',
  'request/header',
  'sandbox/mode',
  'schedule/change',
  'session-log-deepseek/delivery-accepted',
  'session/end-seed',
  'session/title',
  'session/title-llm-request',
  'step/end',
  'step/start',
  'subagent/catalog',
  'subagent/descriptor',
  'subagent/model-selection-policy',
  'system/message',
  'team/member',
  'team/message/delivered',
  'team/message/queued',
  'team/mode',
  'team/task',
  'todo/write',
  'tool-workflow/agent-end',
  'tool-workflow/agent-start',
  'tool-workflow/run-end',
  'tool-workflow/run-start',
  'tool/call',
  'tool/ptc-dispatch',
  'tool/ptc-dispatch-start',
  'tool/result',
  'turn/end',
  'turn/start',
  'user/message',
  'web/deepseek-search-llm-request',
  'working-directory/change',
  'workspace/changes',
];

export type DshTranscriptCompression = typeof DSH_TRANSCRIPT_COMPRESSION | 'zstd';

/** Per-generation physical findings. Arrays are sorted and duplicate-free. */
export type DshTranscriptDiagnostics = {
  /** One unparseable final line with no terminating newline was dropped. */
  tornTail: boolean;
  /** `seq` values that appeared a second time with identical content. */
  duplicateSeqs: number[];
  /** `seq` values that appeared a second time with different content (first won). */
  conflictingDuplicateSeqs: number[];
  /** Missing `seq` positions between 0 and the highest observed seq. */
  sequenceGaps: number[];
  /** Parsed JSON rows whose envelope (type/seq/time) was unusable; skipped. */
  invalidEnvelopes: number;
  /** Unknown event types that carried `ignorable: true`; skipped. */
  ignoredUnknownTypes: string[];
  /** zstd generations skipped because a newer plaintext generation exists. */
  skippedZstdGenerations: number[];
};

export type DshTranscriptHeader = {
  version: number;
  id: string;
  /** Header `createdAt` (epoch ms) as an ISO instant. */
  createdAt: string;
  /** The workspace cwd the header declares, when it carries one. */
  cwd: string | null;
  isSeeded: boolean;
  delegationDepth: number;
};

export type DshTranscriptEvent = {
  type: string;
  seq: number;
  /** Envelope `time` (epoch ms) as an ISO instant. */
  time: string;
  /** The envelope's own instant before normalization, retained for arithmetic. */
  timeMs: number;
  data: unknown;
  ignorable: boolean;
  /** The generation (format version) this event belongs to. */
  generation: number;
  /** 1-based physical line number inside its generation file. */
  line: number;
};

export type DshTranscriptGeneration = {
  version: number;
  filePath: string;
  header: DshTranscriptHeader;
  events: DshTranscriptEvent[];
  diagnostics: DshTranscriptDiagnostics;
};

export type DshTranscriptFileReading =
  | {
      status: 'ok';
      compression: typeof DSH_TRANSCRIPT_COMPRESSION;
      generation: DshTranscriptGeneration;
    }
  | {
      status: 'unsupported';
      compression: DshTranscriptCompression;
      filePath: string;
      reason: string;
    }
  | {
      status: 'malformed';
      filePath: string;
      reason: string;
    };

export type DshTranscriptDirectoryReading =
  | {
      status: 'ok';
      compression: typeof DSH_TRANSCRIPT_COMPRESSION;
      directoryPath: string;
      /** Plaintext generations in ascending version order; the last one is current. */
      generations: DshTranscriptGeneration[];
      diagnostics: DshTranscriptDiagnostics;
    }
  | {
      status: 'unsupported';
      compression: DshTranscriptCompression;
      directoryPath: string;
      reason: string;
    }
  | {
      status: 'malformed';
      directoryPath: string;
      reason: string;
    };

/** One generation-looking file inside a session directory. */
export type DshTranscriptGenerationFile = {
  version: number;
  filePath: string;
  compression: typeof DSH_TRANSCRIPT_COMPRESSION | 'zstd';
};

const emptyDiagnostics = (): DshTranscriptDiagnostics => ({
  tornTail: false,
  duplicateSeqs: [],
  conflictingDuplicateSeqs: [],
  sequenceGaps: [],
  invalidEnvelopes: 0,
  ignoredUnknownTypes: [],
  skippedZstdGenerations: [],
});

/** Folds one generation's diagnostics into the directory reading (in place). */
const mergeDiagnostics = (
  target: DshTranscriptDiagnostics,
  source: DshTranscriptDiagnostics,
): DshTranscriptDiagnostics => {
  target.tornTail = target.tornTail || source.tornTail;
  target.duplicateSeqs = [...new Set([...target.duplicateSeqs, ...source.duplicateSeqs])]
    .sort((a, b) => a - b);
  target.conflictingDuplicateSeqs = [...new Set([
    ...target.conflictingDuplicateSeqs,
    ...source.conflictingDuplicateSeqs,
  ])].sort((a, b) => a - b);
  target.sequenceGaps = [...new Set([...target.sequenceGaps, ...source.sequenceGaps])]
    .sort((a, b) => a - b);
  target.invalidEnvelopes += source.invalidEnvelopes;
  target.ignoredUnknownTypes = [
    ...new Set([...target.ignoredUnknownTypes, ...source.ignoredUnknownTypes]),
  ].sort();
  target.skippedZstdGenerations = [...new Set([
    ...target.skippedZstdGenerations,
    ...source.skippedZstdGenerations,
  ])].sort((a, b) => a - b);
  return target;
};

/**
 * Classify one file name as a generation of the selected compression.
 *
 * Returns null for every name that is not a committed generation (temporary
 * names, uppercase, leading-zero forms, `session.lock`, …), which is the
 * published `parseSessionFormatLogFilename` rule.
 */
export const parseDshTranscriptGenerationFilename = (
  filename: string,
): { version: number; compression: typeof DSH_TRANSCRIPT_COMPRESSION | 'zstd' } | null => {
  if (filename.endsWith(`${DSH_TRANSCRIPT_ZSTD_SUFFIX}`)) {
    const withoutSuffix = filename.slice(0, -DSH_TRANSCRIPT_ZSTD_SUFFIX.length);
    const version = parsePlainGenerationVersion(withoutSuffix);
    return version === null ? null : { version, compression: 'zstd' };
  }
  const version = parsePlainGenerationVersion(filename);
  return version === null ? null : { version, compression: DSH_TRANSCRIPT_COMPRESSION };
};

const parsePlainGenerationVersion = (filename: string): number | null => {
  if (filename === DSH_TRANSCRIPT_ZERO_GENERATION_FILENAME) {
    return 0;
  }
  const match = DSH_TRANSCRIPT_GENERATION_FILENAME.exec(filename);
  if (!match) {
    return null;
  }
  const version = Number(match[1]);
  return Number.isSafeInteger(version) ? version : null;
};

/** Lists the generation-looking files of one session directory, ascending. */
export const listDshTranscriptGenerationFiles = async (
  directoryPath: string,
): Promise<DshTranscriptGenerationFile[]> => {
  let entries;
  try {
    entries = await readdir(directoryPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const files: DshTranscriptGenerationFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const parsed = parseDshTranscriptGenerationFilename(entry.name);
    if (!parsed) {
      continue;
    }
    files.push({
      version: parsed.version,
      filePath: path.join(directoryPath, entry.name),
      compression: parsed.compression,
    });
  }
  return files.sort((left, right) => left.version - right.version);
};

const readHeader = (row: unknown): DshTranscriptHeader | null => {
  const record = readObjectRecord(row);
  if (!record || record.type !== 'session') {
    return null;
  }
  const version = record.version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    return null;
  }
  const id = record.id;
  if (typeof id !== 'string' || id.trim() === '') {
    return null;
  }
  const createdAt = record.createdAt;
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt) || createdAt < 0) {
    return null;
  }

  return {
    version,
    id,
    createdAt: new Date(createdAt).toISOString(),
    cwd: typeof record.cwd === 'string' && record.cwd.trim() !== '' ? record.cwd : null,
    isSeeded: record.isSeeded === true,
    delegationDepth: typeof record.delegationDepth === 'number'
      && Number.isSafeInteger(record.delegationDepth)
      && record.delegationDepth >= 0
      ? record.delegationDepth
      : 0,
  };
};

type EventEnvelope = {
  type: string;
  seq: number;
  timeMs: number;
  data: unknown;
  ignorable: boolean;
};

const readEventEnvelope = (row: unknown): EventEnvelope | null => {
  const record = readObjectRecord(row);
  if (!record) {
    return null;
  }
  const type = record.type;
  if (typeof type !== 'string' || type.trim() === '') {
    return null;
  }
  const seq = record.seq;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) {
    return null;
  }
  const timeMs = record.time;
  if (typeof timeMs !== 'number' || !Number.isFinite(timeMs) || timeMs < 0) {
    return null;
  }
  return {
    type,
    seq,
    timeMs,
    data: record.data ?? null,
    ignorable: record.ignorable === true,
  };
};

/**
 * Reads ONE generation file.
 *
 * `expectedVersion` is the version the caller derived from the file name. It is
 * supplied when the name is canonical; a fixture read from a non-canonical path
 * omits it and takes the header's own version.
 */
export const readDshTranscriptFile = async (
  filePath: string,
  expectedVersion?: number,
): Promise<DshTranscriptFileReading> => {
  const baseName = path.basename(filePath);

  if (baseName.endsWith(DSH_TRANSCRIPT_ZSTD_SUFFIX)) {
    return {
      status: 'unsupported',
      compression: 'zstd',
      filePath,
      reason: DSH_TRANSCRIPT_ZSTD_UNSUPPORTED_REASON,
    };
  }

  let content: string;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (error) {
    return {
      status: 'malformed',
      filePath,
      reason: (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'journal-not-found'
        : 'journal-unreadable',
    };
  }

  if (content.trim() === '') {
    return { status: 'malformed', filePath, reason: 'empty-journal' };
  }

  const diagnostics = emptyDiagnostics();
  const hasTerminatingNewline = content.endsWith('\n');
  const lines = content.split('\n');
  if (hasTerminatingNewline) {
    lines.pop();
  } else {
    // The final physical record has no newline. A writer interrupted mid-line
    // leaves a fragment there; it is the one unparseable line this reader drops.
    const finalLine = lines[lines.length - 1] ?? '';
    if (!isJsonText(finalLine)) {
      diagnostics.tornTail = true;
      lines.pop();
    }
  }

  let header: DshTranscriptHeader | null = null;
  const events: DshTranscriptEvent[] = [];
  const seen = new Map<number, { parsed: unknown; line: number }>();

  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.trim() === '') {
      continue;
    }
    const lineNumber = index + 1;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      // Only the final line of a non-newline-terminated file may be torn; every
      // other unparseable record is corruption, not a tail.
      return { status: 'malformed', filePath, reason: 'malformed-jsonl-row' };
    }

    if (header === null) {
      header = readHeader(parsed);
      if (!header) {
        return { status: 'malformed', filePath, reason: 'missing-session-header' };
      }
      if (expectedVersion !== undefined && header.version !== expectedVersion) {
        return { status: 'malformed', filePath, reason: 'generation-version-mismatch' };
      }
      continue;
    }

    const envelope = readEventEnvelope(parsed);
    if (!envelope) {
      diagnostics.invalidEnvelopes += 1;
      continue;
    }

    if (!DSH_KNOWN_TRANSCRIPT_EVENT_TYPES.includes(envelope.type)) {
      if (!envelope.ignorable) {
        return {
          status: 'unsupported',
          compression: DSH_TRANSCRIPT_COMPRESSION,
          filePath,
          reason: `required-unknown-event:${envelope.type}`,
        };
      }
      diagnostics.ignoredUnknownTypes = [
        ...new Set([...diagnostics.ignoredUnknownTypes, envelope.type]),
      ].sort();
      continue;
    }

    const previous = seen.get(envelope.seq);
    if (previous) {
      if (isDeepStrictEqual(parsed, previous.parsed)) {
        diagnostics.duplicateSeqs = [...new Set([...diagnostics.duplicateSeqs, envelope.seq])]
          .sort((left, right) => left - right);
      } else {
        diagnostics.conflictingDuplicateSeqs = [
          ...new Set([...diagnostics.conflictingDuplicateSeqs, envelope.seq]),
        ].sort((left, right) => left - right);
      }
      continue;
    }
    seen.set(envelope.seq, { parsed, line: lineNumber });

    events.push({
      type: envelope.type,
      seq: envelope.seq,
      time: new Date(envelope.timeMs).toISOString(),
      timeMs: envelope.timeMs,
      data: envelope.data,
      ignorable: envelope.ignorable,
      generation: header.version,
      line: lineNumber,
    });
  }

  if (header === null) {
    return {
      status: 'malformed',
      filePath,
      reason: diagnostics.tornTail ? 'missing-session-header' : 'empty-journal',
    };
  }

  if (events.length > 0) {
    const highestSeq = Math.max(...events.map((event) => event.seq));
    const present = new Set(events.map((event) => event.seq));
    for (let seq = 0; seq <= highestSeq; seq += 1) {
      if (!present.has(seq)) {
        diagnostics.sequenceGaps.push(seq);
      }
    }
  }

  return {
    status: 'ok',
    compression: DSH_TRANSCRIPT_COMPRESSION,
    generation: {
      version: header.version,
      filePath,
      header,
      events,
      diagnostics,
    },
  };
};

const isJsonText = (text: string): boolean => {
  const trimmed = text.trim();
  if (trimmed === '') {
    return false;
  }
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
};

/**
 * Reads every plaintext generation of one session directory.
 *
 * Generation semantics mirror the published backend: the files are immutable
 * generations of the same session, `session.jsonl` is v0, higher versions are
 * later format generations, and the highest version is the current one. A
 * compressed CURRENT generation is `unsupported` (the authoritative tail is
 * unreadable); a compressed HISTORICAL generation is skipped and named in the
 * diagnostics, because a newer plaintext generation already carries the state.
 *
 * All plaintext generations must declare the same session id; anything else is
 * a directory that does not describe one session and fails closed.
 */
export const readDshTranscriptDirectory = async (
  directoryPath: string,
): Promise<DshTranscriptDirectoryReading> => {
  const files = await listDshTranscriptGenerationFiles(directoryPath);
  const plaintext = files.filter((file) => file.compression === DSH_TRANSCRIPT_COMPRESSION);
  const compressed = files.filter((file) => file.compression === 'zstd');

  if (plaintext.length === 0) {
    if (compressed.length > 0) {
      return {
        status: 'unsupported',
        compression: 'zstd',
        directoryPath,
        reason: DSH_TRANSCRIPT_ZSTD_UNSUPPORTED_REASON,
      };
    }
    return { status: 'malformed', directoryPath, reason: 'no-generation-files' };
  }

  const currentPlaintext = plaintext[plaintext.length - 1];
  const higherCompressed = compressed.filter((file) => file.version > currentPlaintext.version);
  if (higherCompressed.length > 0) {
    return {
      status: 'unsupported',
      compression: 'zstd',
      directoryPath,
      reason: DSH_TRANSCRIPT_ZSTD_UNSUPPORTED_REASON,
    };
  }

  const diagnostics = emptyDiagnostics();
  diagnostics.skippedZstdGenerations = compressed.map((file) => file.version).sort((a, b) => a - b);

  const generations: DshTranscriptGeneration[] = [];
  for (const file of plaintext) {
    const reading = await readDshTranscriptFile(file.filePath, file.version);
    if (reading.status === 'unsupported') {
      return {
        status: 'unsupported',
        compression: reading.compression,
        directoryPath,
        reason: reading.reason,
      };
    }
    if (reading.status === 'malformed') {
      return { status: 'malformed', directoryPath, reason: reading.reason };
    }
    generations.push(reading.generation);
    mergeDiagnostics(diagnostics, reading.generation.diagnostics);
  }

  const sessionIds = new Set(generations.map((generation) => generation.header.id));
  if (sessionIds.size !== 1) {
    return { status: 'malformed', directoryPath, reason: 'generation-id-mismatch' };
  }

  return {
    status: 'ok',
    compression: DSH_TRANSCRIPT_COMPRESSION,
    directoryPath,
    generations,
    diagnostics,
  };
};
