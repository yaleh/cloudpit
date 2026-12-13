import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { sessionsDb, type DshDiscoveredSessionRecord } from '@/modules/database/index.js';
import { DSH_SESSIONS_DIRECTORY, resolveDshHome, resolveDshSessionsRoot } from '@/modules/providers/list/dsh/config.js';
import {
  DshTranscriptHistoryProvider,
  type DshTranscriptRootOptions,
} from '@/modules/providers/list/dsh/sessions/session-synchronizer.js';
import type { IProviderSessionSynchronizer, IProviderSessions } from '@/shared/interfaces.js';
import type {
  AnyRecord,
  FetchHistoryOptions,
  FetchHistoryResult,
  NormalizedMessage,
  ProviderTranscriptMessage,
} from '@/shared/types.js';
import {
  normalizeSessionName,
  readFileTimestamps,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

/**
 * DSH session journals, measured in M0 (proposal §5).
 *
 * Layout: `<DSH_HOME>/sessions/--<cwd-with-slashes-as-dashes>--/<session-id>/session.v<N>.jsonl`.
 * With the pinned `compression:none` patch the journal is plain NDJSON; WITHOUT
 * the patch the same file is `session.v<N>.jsonl.zstd`. M1 reads the former and
 * states the latter as UNSUPPORTED — no decompression, no guessed content.
 *
 * The measured journal rows are the session header
 * (`{type:'session',version,id,createdAt,cwd,...}`) followed by the
 * permission-preset / sandbox-mode / approval-policy rows. A real prompt turn
 * was not-evaluated in M0 (it needs a DeepSeek credential), so this milestone
 * deliberately does not invent a prose row shape: the journal reader is a
 * metadata reader, and `fetchHistory` answers an empty message list rather
 * than guessing which row a conversation might live in.
 */
export const DSH_SESSION_JOURNAL_PATTERN = /^session\.v(\d+)\.jsonl$/;
export const DSH_SESSION_JOURNAL_ZSTD_PATTERN = /^session\.v(\d+)\.jsonl\.zstd$/;

/** The only compression M1 can read (M0 §4). */
export const DSH_READABLE_COMPRESSION = 'none' as const;

/** The explicit outcome for a zstd journal. */
export const DSH_ZSTD_UNSUPPORTED_REASON =
  'DSH zstd journals are not decoded in M1; only compression:none session.vN.jsonl is readable';

export const DSH_UNTITLED_SESSION = 'Untitled DSH Session';

export type DshSessionHeader = {
  /** The session id the header declares, when it carries a string. */
  id: string | null;
  /** The workspace cwd the header declares, when it carries a string. */
  cwd: string | null;
  /** The header's createdAt as an ISO string, when it is a number or date string. */
  createdAt: string | null;
  /** The journal's own vN version. */
  version: number;
};

export type DshSessionJournalReading =
  | {
      status: 'ok';
      compression: typeof DSH_READABLE_COMPRESSION;
      version: number;
      filePath: string;
      header: DshSessionHeader;
      rows: AnyRecord[];
    }
  | {
      status: 'unsupported';
      compression: 'zstd';
      filePath: string;
      reason: string;
    }
  | {
      status: 'malformed';
      filePath: string;
      reason: string;
    };

const normalizeHeaderInstant = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  return null;
};

/**
 * Reads one journal and states, in its result, which compression it was.
 *
 * Fail-closed rules:
 *   • a `session.vN.jsonl.zstd` file is `unsupported` (never decompressed);
 *   • a file whose name is not a session journal is `malformed`;
 *   • a journal with no readable session header, or with any unparseable line,
 *     is `malformed` — a partially written transcript is not silently half-read.
 */
export const readDshSessionJournal = async (filePath: string): Promise<DshSessionJournalReading> => {
  const baseName = path.basename(filePath);

  if (DSH_SESSION_JOURNAL_ZSTD_PATTERN.test(baseName)) {
    return {
      status: 'unsupported',
      compression: 'zstd',
      filePath,
      reason: DSH_ZSTD_UNSUPPORTED_REASON,
    };
  }

  const journalMatch = DSH_SESSION_JOURNAL_PATTERN.exec(baseName);
  if (!journalMatch) {
    return { status: 'malformed', filePath, reason: 'not-a-session-journal' };
  }
  const version = Number(journalMatch[1]);

  let content: string;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (error) {
    return {
      status: 'malformed',
      filePath,
      reason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'journal-not-found' : 'journal-unreadable',
    };
  }

  const lines = content.split('\n').filter((line) => line.trim() !== '');
  if (lines.length === 0) {
    return { status: 'malformed', filePath, reason: 'empty-journal' };
  }

  const rows: AnyRecord[] = [];
  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      return { status: 'malformed', filePath, reason: 'malformed-jsonl-row' };
    }
    const record = readObjectRecord(parsed);
    if (!record) {
      return { status: 'malformed', filePath, reason: 'malformed-jsonl-row' };
    }
    rows.push(record);
  }

  const headerRow = rows[0];
  if (headerRow.type !== 'session') {
    return { status: 'malformed', filePath, reason: 'missing-session-header' };
  }

  const declaredVersion = headerRow.version;
  if (typeof declaredVersion === 'number' && Number.isFinite(declaredVersion) && declaredVersion !== version) {
    return { status: 'malformed', filePath, reason: 'header-version-mismatch' };
  }

  const id = readOptionalString(headerRow.id) ?? null;
  const cwd = readOptionalString(headerRow.cwd) ?? null;
  if (!id || !cwd) {
    return { status: 'malformed', filePath, reason: 'invalid-session-header' };
  }

  return {
    status: 'ok',
    compression: DSH_READABLE_COMPRESSION,
    version,
    filePath,
    header: {
      id,
      cwd,
      createdAt: normalizeHeaderInstant(headerRow.createdAt),
      version,
    },
    rows,
  };
};

export type DshDiscoveredSession = {
  /** Directory name under the cwd directory; the measured journal owner. */
  directorySessionId: string;
  filePath: string;
  version: number;
};

/**
 * Lists the `compression:none` journals under `<DSH_HOME>/sessions`.
 *
 * The scan is exactly two directory levels deep — cwd directory then session
 * directory — and only `session.vN.jsonl` files are returned. `session.lock`
 * and `session.vN.jsonl.zstd` are not journals this milestone can read, so they
 * are skipped here and stated as unsupported by the reader itself.
 */
export const discoverDshSessions = async (
  sessionsRoot: string = resolveDshSessionsRoot(resolveDshHome().home),
): Promise<DshDiscoveredSession[]> => {
  let cwdEntries;
  try {
    cwdEntries = await readdir(sessionsRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }

  const discovered: DshDiscoveredSession[] = [];
  for (const cwdEntry of cwdEntries) {
    if (!cwdEntry.isDirectory()) {
      continue;
    }
    const cwdDirectory = path.join(sessionsRoot, cwdEntry.name);
    let sessionEntries;
    try {
      sessionEntries = await readdir(cwdDirectory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const sessionEntry of sessionEntries) {
      if (!sessionEntry.isDirectory()) {
        continue;
      }
      const sessionDirectory = path.join(cwdDirectory, sessionEntry.name);
      let journalEntries;
      try {
        journalEntries = await readdir(sessionDirectory, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const journalEntry of journalEntries) {
        if (!journalEntry.isFile()) {
          continue;
        }
        const match = DSH_SESSION_JOURNAL_PATTERN.exec(journalEntry.name);
        if (!match) {
          continue;
        }
        discovered.push({
          directorySessionId: sessionEntry.name,
          filePath: path.join(sessionDirectory, journalEntry.name),
          version: Number(match[1]),
        });
      }
    }
  }

  return discovered.sort((left, right) => left.filePath.localeCompare(right.filePath));
};

const emptyHistory = (offset: number, limit: number | null): FetchHistoryResult => ({
  messages: [],
  total: 0,
  hasMore: false,
  offset,
  limit,
});

/**
 * DSH's M1 history reader.
 *
 * `jsonl_path` is the journal the synchronizer indexed, so
 * `transcriptFileBacked` is true. This metadata-only reader states the journal's
 * compression/malformed outcome but answers no chat messages: a real prompt
 * turn's persisted row shape was not-evaluated in M0, and guessing one would put
 * invented prose in the transcript.
 *
 * It is still exported as the explicit EMPTY control the transcript-history
 * read-face task names: mounting this class on the registry is the regression
 * whose refresh assertion must go red. Production mounts
 * {@link DshOwnerSessionsProvider} instead.
 */
export class DshSessionsProvider implements IProviderSessions {
  readonly transcriptFileBacked = true;

  normalizeMessage(_raw: unknown, _sessionId: string | null): NormalizedMessage[] {
    // No measured prose carrier exists in the journal, so no row normalizes.
    return [];
  }

  readTranscriptMessage(_row: unknown): ProviderTranscriptMessage | null {
    // Same reason as `normalizeMessage`: M1 has no measured prose row.
    return null;
  }

  async fetchHistory(
    sessionId: string,
    options: FetchHistoryOptions = {},
  ): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;
    const normalizedOffset = Math.max(0, offset);
    const normalizedLimit = limit === null ? null : Math.max(0, limit);

    const transcriptPath = sessionsDb.getSessionById(sessionId)?.jsonl_path;
    if (!transcriptPath) {
      return emptyHistory(normalizedOffset, normalizedLimit);
    }

    const reading = await readDshSessionJournal(transcriptPath);
    if (reading.status !== 'ok') {
      console.warn(
        `[DshSessionsProvider] Session ${sessionId} journal is ${reading.status}: ${reading.reason}`,
      );
      return emptyHistory(normalizedOffset, normalizedLimit);
    }

    return emptyHistory(normalizedOffset, normalizedLimit);
  }
}

/**
 * The per-owner Cloudpit DSH share home: `<home>/.local/share/cloudpit/dsh/users/<id>`.
 *
 * This is the exact layout `dsh-settings-service.ts` hands the resident driver
 * as that owner's DSH_HOME, so the journals a turn writes and the history read
 * face reads are the same tree — never the global `~/.dsh` and never another
 * owner's `users/<id>`.
 */
export const resolveDshOwnerShareHome = (
  ownerUserId: number,
  options: { homeDir?: () => string } = {},
): string => {
  const home = options.homeDir?.() ?? process.env.HOME ?? os.homedir();
  return path.join(home, '.local', 'share', 'cloudpit', 'dsh', 'users', String(ownerUserId));
};

export type DshOwnerSessionsProviderOptions = {
  /** The OS home the per-owner share home is built under; defaults to `$HOME`. */
  homeDir?: () => string;
  /** Explicit sessions root for every owner; wins over per-owner resolution (tests). */
  sessionsRoot?: string;
  /** Per-owner sessions-root resolver; wins over the measured share layout (tests). */
  sessionsRootForUser?: (ownerUserId: number) => string;
};

/**
 * DSH's production `IProviderSessions` facet: one transcript reader per owner.
 *
 * A DSH journal lives under the owning user's own DSH_HOME, so a single
 * root-less reader cannot serve it. `fetchHistory` reads the session row's
 * `user_id`, constructs (and caches) a {@link DshTranscriptHistoryProvider}
 * rooted at that owner's `sessions` directory, and delegates. The delegate's
 * own lexical containment check refuses a row whose `jsonl_path` lies outside
 * the owner's root, so a process holding two owners can never answer one
 * owner's history through the other's facade.
 *
 * A legacy row with no owner keeps the measured global `DSH_HOME` resolution
 * (`$DSH_HOME` or `~/.dsh`), which is the same root the M1 indexer used.
 */
export class DshOwnerSessionsProvider implements IProviderSessions {
  readonly transcriptFileBacked = true;

  private readonly options: DshOwnerSessionsProviderOptions;
  private readonly delegates = new Map<string, DshTranscriptHistoryProvider>();

  constructor(options: DshOwnerSessionsProviderOptions = {}) {
    this.options = options;
  }

  normalizeMessage(raw: unknown, sessionId: string | null): NormalizedMessage[] {
    // Row normalization is root-independent; the reader's { } construction only
    // resolves the default home, which `normalizeMessage` never reads.
    return this.rootlessDelegate().normalizeMessage(raw, sessionId);
  }

  readTranscriptMessage(row: unknown): ProviderTranscriptMessage | null {
    return this.rootlessDelegate().readTranscriptMessage(row);
  }

  async fetchHistory(
    sessionId: string,
    options: FetchHistoryOptions = {},
  ): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;
    const normalizedOffset = Math.max(0, offset);
    const normalizedLimit = limit === null ? null : Math.max(0, limit);

    const row = sessionsDb.getSessionById(sessionId);
    if (!row || row.provider !== 'dsh' || !row.jsonl_path) {
      return emptyHistory(normalizedOffset, normalizedLimit);
    }

    return this.delegateForOwner(row.user_id ?? null).fetchHistory(sessionId, options);
  }

  private rootlessDelegate(): DshTranscriptHistoryProvider {
    return this.delegateForRoot(this.sessionsRootForOwner(null));
  }

  private delegateForOwner(ownerUserId: number | null): DshTranscriptHistoryProvider {
    return this.delegateForRoot(this.sessionsRootForOwner(ownerUserId));
  }

  private delegateForRoot(sessionsRoot: string): DshTranscriptHistoryProvider {
    const key = path.resolve(sessionsRoot);
    let delegate = this.delegates.get(key);
    if (!delegate) {
      const rootOptions: DshTranscriptRootOptions = { sessionsRoot: key };
      delegate = new DshTranscriptHistoryProvider(rootOptions);
      this.delegates.set(key, delegate);
    }
    return delegate;
  }

  private sessionsRootForOwner(ownerUserId: number | null): string {
    if (this.options.sessionsRoot) {
      return path.resolve(this.options.sessionsRoot);
    }
    if (ownerUserId !== null && Number.isSafeInteger(ownerUserId) && ownerUserId > 0) {
      const root = this.options.sessionsRootForUser?.(ownerUserId)
        ?? path.join(resolveDshOwnerShareHome(ownerUserId, this.options), DSH_SESSIONS_DIRECTORY);
      return path.resolve(root);
    }
    // Legacy/global journal: the measured default DSH_HOME, exactly as M1 read it.
    return resolveDshSessionsRoot(resolveDshHome({ homeDir: this.options.homeDir?.() }).home);
  }
}

export type DshSessionSynchronizerOptions = {
  /** Persisted internal owner id. The global legacy synchronizer must omit this and does no scan. */
  ownerUserId?: number;
  /** An explicit DSH_HOME; defaults to the measured resolution. */
  dshHome?: string;
  /** The OS home used when the default DSH_HOME is built. */
  homeDir?: () => string;
  /** The sessions directory itself; wins over `dshHome`. */
  sessionsRoot?: string;
};

/**
 * Session indexer for DSH.
 *
 * Walks the measured `<DSH_HOME>/sessions/<cwd>/<session-id>/session.vN.jsonl`
 * layout, reads the header's id/cwd/createdAt, and upserts one app session per
 * readable journal. It never starts a DSH process, never touches
 * `.credentials.yaml`, and skips every journal this milestone cannot read
 * (zstd, malformed) rather than indexing a guessed identity.
 */
export class DshSessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly sessionsRoot: string;
  private readonly ownerUserId: number | null;

  constructor(options: DshSessionSynchronizerOptions = {}) {
    this.ownerUserId = typeof options.ownerUserId === 'number' && Number.isSafeInteger(options.ownerUserId) && options.ownerUserId > 0
      ? options.ownerUserId
      : null;
    if (options.sessionsRoot) {
      this.sessionsRoot = options.sessionsRoot;
    } else {
      const resolvedHome = options.dshHome
        ?? resolveDshHome({ homeDir: options.homeDir?.() }).home;
      this.sessionsRoot = path.join(resolvedHome, DSH_SESSIONS_DIRECTORY);
    }
  }

  async synchronize(since?: Date): Promise<number> {
    if (this.ownerUserId === null) return 0;
    const sinceMs = since ? since.getTime() : null;
    const staged: DshDiscoveredSessionRecord[] = [];

    for (const discovered of await discoverDshSessions(this.sessionsRoot)) {
      if (sinceMs !== null) {
        const timestamps = await readFileTimestamps(discovered.filePath).catch(() => null);
        const changedAt = timestamps?.updatedAt ? Date.parse(timestamps.updatedAt) : Number.NaN;
        if (Number.isNaN(changedAt) || changedAt < sinceMs) {
          continue;
        }
      }
      const reading = await this.readJournal(discovered.filePath, discovered.directorySessionId);
      if (reading) staged.push(reading);
    }

    return sessionsDb.createDshSessionBatch(this.ownerUserId, staged).length;
  }

  async synchronizeFile(filePath: string): Promise<string | null> {
    if (this.ownerUserId === null) return null;
    const baseName = path.basename(filePath);
    if (DSH_SESSION_JOURNAL_ZSTD_PATTERN.test(baseName)) {
      // Explicit unsupported outcome: the watcher fired for a journal M1
      // cannot decode, and indexing the directory name alone would be a guess.
      return null;
    }
    if (!DSH_SESSION_JOURNAL_PATTERN.test(baseName)) {
      return null;
    }

    const directorySessionId = path.basename(path.dirname(filePath));
    const staged = await this.readJournal(filePath, directorySessionId);
    if (!staged) return null;
    return sessionsDb.createDshSessionBatch(this.ownerUserId, [staged])[0] ?? null;
  }

  private async readJournal(filePath: string, directorySessionId: string): Promise<DshDiscoveredSessionRecord | null> {
    const reading = await readDshSessionJournal(filePath);
    if (reading.status !== 'ok' || !reading.header.cwd) return null;
    const timestamps = await readFileTimestamps(filePath);
    return {
      providerSessionId: reading.header.id ?? directorySessionId,
      projectPath: reading.header.cwd,
      customName: normalizeSessionName('', DSH_UNTITLED_SESSION),
      createdAt: reading.header.createdAt ?? timestamps.createdAt,
      updatedAt: timestamps.updatedAt,
      jsonlPath: filePath,
    };
  }
}
