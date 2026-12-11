import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { sessionsDb } from '@/modules/database/index.js';
import {
  listDshTranscriptGenerationFiles,
  readDshTranscriptDirectory,
  type DshTranscriptDirectoryReading,
  type DshTranscriptEvent,
} from '@/modules/providers/list/dsh/sessions/transcript-reader.js';
import {
  normalizeDshTranscript,
  normalizeDshTranscriptEvent,
  readDshTranscriptMessage,
  toNormalizedMessages,
  type DshTranscript,
} from '@/modules/providers/list/dsh/sessions/transcript-normalizer.js';
import type {
  IProviderSessionSynchronizer,
  IProviderSessions,
} from '@/shared/interfaces.js';
import type {
  FetchHistoryOptions,
  FetchHistoryResult,
  NormalizedMessage,
  ProviderTranscriptMessage,
} from '@/shared/types.js';
import {
  normalizeSessionName,
  readFileTimestamps,
  readObjectRecord,
} from '@/shared/utils.js';

/**
 * DSH transcript-history read surface (M3): the sessions provider and the
 * root-isolated session synchronizer.
 *
 * Both classes take the DSH_HOME root as data. A facet constructed for root A
 * resolves every journal under root A and refuses a file that resolves outside
 * it, so one process holding two per-user roots can never serve one root's
 * transcript through the other's facade.
 *
 * IMPORT LEAF RULE. This subpackage intentionally does NOT import
 * `dsh/config.ts` or `dsh/sessions.ts`: the provider directory is the parent of
 * this directory, so an edge back would close a directory cycle the AC-394
 * ratchet forbids. The measured DSH_HOME precedence (explicit > non-empty
 * `$DSH_HOME` > `<os home>/.dsh`) is therefore mirrored here in four lines
 * rather than re-imported. Keep the two copies in sync.
 */

const PROVIDER = 'dsh';
const DSH_HOME_ENV = 'DSH_HOME';
const DSH_DEFAULT_HOME_DIRECTORY = '.dsh';
const DSH_SESSIONS_DIRECTORY = 'sessions';

/** The untitled fallback, identical to the M1 read-facets name. */
export const DSH_TRANSCRIPT_UNTITLED_SESSION = 'Untitled DSH Session';

export type DshTranscriptRootOptions = {
  /** An explicit DSH_HOME; wins over `$DSH_HOME`. */
  dshHome?: string;
  /** The sessions directory itself; wins over `dshHome`. */
  sessionsRoot?: string;
  /** The OS home used when the default DSH_HOME is built. */
  homeDir?: () => string;
  /** The environment read for `$DSH_HOME`; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
};

/** The measured DSH_HOME precedence, mirrored (see the leaf rule above). */
export const resolveDshTranscriptHome = (options: DshTranscriptRootOptions = {}): string => {
  const explicit = options.dshHome?.trim();
  if (explicit) {
    return path.resolve(explicit);
  }
  const fromEnv = (options.env ?? process.env)[DSH_HOME_ENV]?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  return path.join(options.homeDir?.() ?? os.homedir(), DSH_DEFAULT_HOME_DIRECTORY);
};

/** The sessions root a facet reads; explicit `sessionsRoot` wins. */
export const resolveDshTranscriptSessionsRoot = (options: DshTranscriptRootOptions = {}): string =>
  options.sessionsRoot
    ? path.resolve(options.sessionsRoot)
    : path.join(resolveDshTranscriptHome(options), DSH_SESSIONS_DIRECTORY);

/** Lexical containment: `candidate` is inside (or equal to) `root`. */
const isInsideRoot = (root: string, candidate: string): boolean => {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

const emptyHistory = (offset: number, limit: number | null): FetchHistoryResult => ({
  messages: [],
  total: 0,
  hasMore: false,
  offset,
  limit,
});

/**
 * Projects one raw physical event row onto `DshTranscriptEvent`.
 *
 * The row-level provider paths (`normalizeMessage`) receive a row, not a file,
 * so the generation is unknown; 0 is the honest placeholder and the row's own
 * `seq` is retained.
 */
const asTranscriptEvent = (raw: unknown): DshTranscriptEvent | null => {
  const record = readObjectRecord(raw);
  if (!record || typeof record.type !== 'string' || record.type.trim() === '') {
    return null;
  }
  const seq = typeof record.seq === 'number' && Number.isSafeInteger(record.seq) && record.seq >= 0
    ? record.seq
    : 0;
  const timeMs = typeof record.time === 'number' && Number.isFinite(record.time) && record.time >= 0
    ? record.time
    : 0;
  return {
    type: record.type,
    seq,
    time: new Date(timeMs).toISOString(),
    timeMs,
    data: record.data ?? null,
    ignorable: record.ignorable === true,
    generation: 0,
    line: 0,
  };
};

/**
 * `IProviderSessions` for DSH's plaintext journals.
 *
 * `fetchHistory` reads the session row's `jsonl_path` (the current generation
 * an indexer recorded), reads its whole session directory so older format
 * generations are part of the transcript, and answers the paginated normalized
 * messages. A zstd or malformed journal answers an empty list — explicitly,
 * never as decompressed guesswork. A path outside this facet's own sessions
 * root is refused the same way; that is the cross-root isolation reading.
 */
export class DshTranscriptHistoryProvider implements IProviderSessions {
  readonly transcriptFileBacked = true;

  private readonly sessionsRoot: string;

  constructor(options: DshTranscriptRootOptions = {}) {
    this.sessionsRoot = resolveDshTranscriptSessionsRoot(options);
  }

  normalizeMessage(raw: unknown, sessionId: string | null): NormalizedMessage[] {
    const event = asTranscriptEvent(raw);
    if (!event) {
      return [];
    }
    const transcript: DshTranscript = {
      sessionId: sessionId ?? '',
      title: null,
      createdAt: new Date(0).toISOString(),
      updatedAt: event.time,
      generations: [0],
      generationTransitions: 0,
      entries: normalizeDshTranscriptEvent(event),
      diagnostics: {
        unpairedToolResults: 0,
        pendingToolCalls: 0,
        unparsedToolArguments: 0,
        invalidUsageReadings: 0,
        partialUsageFields: [],
        generationCrossingPairs: 0,
      },
    };
    return toNormalizedMessages(transcript, sessionId ?? '');
  }

  readTranscriptMessage(row: unknown): ProviderTranscriptMessage | null {
    return readDshTranscriptMessage(row);
  }

  /**
   * Reads the full normalized transcript for an indexed DSH session, or null
   * when the row is not DSH, has no journal, points outside this root, or the
   * journal is unsupported/malformed.
   */
  async readSessionTranscript(sessionId: string): Promise<DshTranscript | null> {
    const reading = await this.readDirectoryForSession(sessionId);
    if (!reading || reading.status !== 'ok') {
      return null;
    }
    return normalizeDshTranscript(reading, { sessionId });
  }

  async fetchHistory(
    sessionId: string,
    options: FetchHistoryOptions = {},
  ): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;
    const normalizedOffset = Math.max(0, offset);
    const normalizedLimit = limit === null ? null : Math.max(0, limit);

    const transcript = await this.readSessionTranscript(sessionId);
    if (!transcript) {
      return emptyHistory(normalizedOffset, normalizedLimit);
    }

    const messages = toNormalizedMessages(transcript, sessionId);
    const total = messages.length;
    const end = normalizedLimit === null ? total : normalizedOffset + normalizedLimit;
    const page = messages.slice(normalizedOffset, end);

    return {
      messages: page,
      startIndex: normalizedOffset,
      total,
      hasMore: end < total,
      offset: normalizedOffset,
      limit: normalizedLimit,
      ...(transcript.usage ? { tokenUsage: transcript.usage } : {}),
    };
  }

  private async readDirectoryForSession(
    sessionId: string,
  ): Promise<DshTranscriptDirectoryReading | null> {
    const row = sessionsDb.getSessionById(sessionId);
    if (!row || row.provider !== PROVIDER || !row.jsonl_path) {
      return null;
    }
    if (!isInsideRoot(this.sessionsRoot, row.jsonl_path)) {
      return null;
    }
    return readDshTranscriptDirectory(path.dirname(row.jsonl_path));
  }
}

export type DshTranscriptSessionSynchronizerOptions = DshTranscriptRootOptions & {
  /** Persisted owner for user-scoped Cloudpit DSH journals. */
  ownerUserId?: number;
};

/**
 * Session indexer for DSH's plaintext journals.
 *
 * For each session directory it indexes the CURRENT generation (the highest
 * plaintext version). The name comes from the latest `session/title` event:
 * a `source.kind === 'user'` title is a manual override, any other title is
 * generated (`ai`), and a transcript with no title keeps the untitled fallback
 * (`derived`) — the same precedence `sessions.db` documents.
 *
 * Everything is root-scoped: `synchronize()` walks only `<root>/sessions`, and
 * `synchronizeFile()` returns null for a path outside the root, for a zstd
 * generation, or for a file that is not a canonical generation name.
 */
export class DshTranscriptSessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly sessionsRoot: string;
  private readonly ownerUserId: number | null;

  constructor(options: DshTranscriptSessionSynchronizerOptions = {}) {
    this.sessionsRoot = resolveDshTranscriptSessionsRoot(options);
    this.ownerUserId = typeof options.ownerUserId === 'number'
      && Number.isSafeInteger(options.ownerUserId)
      && options.ownerUserId > 0
      ? options.ownerUserId
      : null;
  }

  async synchronize(since?: Date): Promise<number> {
    const sinceMs = since ? since.getTime() : null;
    let processed = 0;

    for (const directory of await this.discoverSessionDirectories()) {
      if (sinceMs !== null && !(await this.changedSince(directory, sinceMs))) {
        continue;
      }
      if ((await this.indexSessionDirectory(directory)) !== null) {
        processed += 1;
      }
    }
    return processed;
  }

  async synchronizeFile(filePath: string): Promise<string | null> {
    if (!isInsideRoot(this.sessionsRoot, filePath)) {
      return null;
    }
    const files = await listDshTranscriptGenerationFiles(path.dirname(filePath));
    if (files.length === 0) {
      return null;
    }
    const baseName = path.basename(filePath);
    const named = files.find((file) => path.basename(file.filePath) === baseName);
    if (!named) {
      // Not a canonical generation name (session.lock, temporary files, …).
      return null;
    }
    if (!files.some((file) => file.compression === 'none')) {
      // Only compressed generations exist; the journal is explicitly unsupported.
      return null;
    }
    return this.indexSessionDirectory(path.dirname(filePath));
  }

  private async indexSessionDirectory(directory: string): Promise<string | null> {
    const reading = await readDshTranscriptDirectory(directory);
    if (reading.status !== 'ok' || reading.generations.length === 0) {
      return null;
    }
    const current = reading.generations[reading.generations.length - 1];
    if (!current.header.cwd) {
      return null;
    }

    const transcript = normalizeDshTranscript(reading);
    const timestamps = await readFileTimestamps(current.filePath);
    const updatedAt = transcript.updatedAt || timestamps.updatedAt || current.header.createdAt;
    const title = transcript.title;
    const nameSource = title
      ? (title.sourceKind === 'user' ? 'manual' : 'ai')
      : 'derived';

    sessionsDb.createSession(
      current.header.id,
      PROVIDER,
      current.header.cwd,
      normalizeSessionName(title?.text ?? '', DSH_TRANSCRIPT_UNTITLED_SESSION),
      current.header.createdAt,
      updatedAt,
      current.filePath,
      nameSource,
      this.ownerUserId,
    );
    return current.header.id;
  }

  private async changedSince(directory: string, sinceMs: number): Promise<boolean> {
    for (const file of await listDshTranscriptGenerationFiles(directory)) {
      if (file.compression !== 'none') {
        continue;
      }
      const timestamps = await readFileTimestamps(file.filePath).catch(() => null);
      const changedAt = timestamps?.updatedAt ? Date.parse(timestamps.updatedAt) : Number.NaN;
      if (!Number.isNaN(changedAt) && changedAt >= sinceMs) {
        return true;
      }
    }
    return false;
  }

  /** Exactly two levels under `<root>/sessions`: cwd directory → session directory. */
  private async discoverSessionDirectories(): Promise<string[]> {
    let cwdEntries;
    try {
      cwdEntries = await readdir(this.sessionsRoot, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw error;
    }

    const directories: string[] = [];
    for (const cwdEntry of cwdEntries) {
      if (!cwdEntry.isDirectory()) {
        continue;
      }
      const cwdDirectory = path.join(this.sessionsRoot, cwdEntry.name);
      let sessionEntries;
      try {
        sessionEntries = await readdir(cwdDirectory, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const sessionEntry of sessionEntries) {
        if (sessionEntry.isDirectory()) {
          directories.push(path.join(cwdDirectory, sessionEntry.name));
        }
      }
    }
    return directories.sort((left, right) => left.localeCompare(right));
  }
}
