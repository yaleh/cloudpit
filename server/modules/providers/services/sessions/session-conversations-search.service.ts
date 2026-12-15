import fsSync from 'node:fs';
import path from 'node:path';

import { projectsDb, sessionsDb } from '@/modules/database/index.js';
import { compileStoredSessionFilter } from '@/modules/projects/index.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import {
  addProviderSessionMatch,
  providerSessionKey,
  providerSessionSummaryText,
} from '@/shared/provider-conversation-search.js';
import type {
  IProviderConversationSearch,
  ProviderConversationSearchMatch,
  ProviderConversationSearchResult,
  ProviderConversationSearchRuntime,
} from '@/shared/types.js';
import {
  normalizeComparablePath,
  runRipgrepFilesWithMatches,
} from '@/modules/providers/services/sessions/session-conversations-search-ripgrep.js';

type AnyRecord = Record<string, any>;

type SearchSnippetHighlight = { start: number; end: number };

type SessionConversationMatch = ProviderConversationSearchMatch;

type SessionConversationResult = ProviderConversationSearchResult;

type ProjectConversationResult = {
  projectId: string | null;
  projectName: string;
  projectDisplayName: string;
  sessions: SessionConversationResult[];
};

type SessionTitleSearchResult = {
  sessionId: string;
  provider: string;
  projectId: string | null;
  projectDisplayName: string;
  sessionTitle: string;
  lastActivity: string | null;
  /** True when the session's project hides it via a session-name filter; search ignores the filter and flags it instead. */
  filtered: boolean;
  /**
   * App id of the session this one was branched from, or null when it started
   * on its own. A search spans every project, so a result's source is usually
   * absent from the same payload; the flag still lets the row mark a branch.
   */
  forkedFromSessionId: string | null;
};

export type SessionConversationSearchProgressUpdate = {
  projectResult: ProjectConversationResult | null;
  totalMatches: number;
  scannedProjects: number;
  totalProjects: number;
};

/**
 * A position in the deterministic scan order: a transcript file's newest
 * activity instant (epoch ms), then its normalized path. Activity alone is not
 * a total order — many sessions can share a millisecond — so the path is the
 * tie-break that makes the scan resumable without skipping or repeating a file.
 */
export type SessionScanFrontier = {
  atMs: number;
  path: string;
};

/**
 * Where a scan stopped, reported even when it found nothing.
 *
 * `hasMore` is true when the scan hit its file/wall-clock ceiling or files
 * remain beyond the slab it read; the caller then continues with `nextScanFrom`
 * as the next call's `resumeFrom` (a frontier it must place strictly after, so
 * the bytes already read are neither repeated nor skipped). `scannedThrough` is
 * the oldest activity instant actually read — a human-readable progress marker,
 * NOT the pagination key (that is `nextScanFrom`).
 */
export type SessionConversationSearchSummary = {
  hasMore: boolean;
  scannedThrough: string | null;
  nextScanFrom: SessionScanFrontier | null;
};

/** The ripgrep runner as an injected verb, so a criterion can record what was scanned. */
type ScanFilesFn = (pattern: string, filePaths: string[], signal?: AbortSignal) => Promise<Set<string>>;

/** The optional scan controls `searchConversations` accepts on top of its positional arguments. */
type SessionConversationSearchOptions = {
  /** Authenticated owner used to filter DSH titles and session rows. */
  dshOwnerUserId?: number;
  /** Inclusive lower bound on a session's `updated_at` (ISO 8601). Out-of-window sessions are never scanned. */
  since?: string;
  /** Inclusive upper bound on a session's `updated_at` (ISO 8601). */
  until?: string;
  /** The `nextScanFrom` a previous call returned; the scan resumes strictly after it. */
  resumeFrom?: SessionScanFrontier | null;
  /** Overrides {@link DEFAULT_MAX_SCANNED_FILES} — a test injects a small cap instead of planting 200 files. */
  maxScannedFiles?: number;
  /** Overrides {@link DEFAULT_MAX_SCAN_MS}; `Infinity` disables the wall-clock ceiling. */
  maxScanMs?: number;
  /** The ripgrep runner, defaulting to the real one; a criterion injects a recording scanner. */
  scanFiles?: ScanFilesFn;
  /** The clock the wall-clock ceiling is measured against, so a criterion can pin it. */
  now?: () => number;
};

type SearchSessionConversationsInput = {
  query: string;
  limit: number;
  dshOwnerUserId?: number;
  signal?: AbortSignal;
  onTitleResults?: (results: SessionTitleSearchResult[]) => void;
  onProgress?: (update: SessionConversationSearchProgressUpdate) => void;
} & SessionConversationSearchOptions;

type SessionRepositoryRow = ReturnType<typeof sessionsDb.getAllSessions>[number];
type SearchableSessionRow = SessionRepositoryRow & {
  provider: string;
  jsonl_path: string;
};

type SearchRuntime = ProviderConversationSearchRuntime;

/**
 * One candidate transcript file and its place in the scan order.
 *
 * `atMs` is the NEWEST activity instant among the sessions backed by this file
 * (several app sessions can share one transcript), so the file sorts by when it
 * was last touched. The scan walks these newest-first and never splits one
 * across a page boundary.
 */
type ScanPathEntry = ScanPathEntryShape & { atMs: number };

/** The path half of a {@link ScanPathEntry}, kept separately for the scan outcome's bookkeeping. */
type ScanPathEntryShape = {
  normalizedPath: string;
  absolutePath: string;
};

/** What one capped scan pass covered, so the caller can report it and resume a frontier. */
type SlabScanOutcome = {
  /** Paths (normalized) that matched every query word. */
  matchedPaths: Set<string>;
  /** The files ripgrep was actually run against, in scan order — a prefix of the slab. */
  scannedEntries: ScanPathEntry[];
  /** True when a further slab entry was left unscanned because the wall-clock ceiling was reached. */
  truncated: boolean;
};

type ProjectBucket = {
  key: string;
  projectId: string | null;
  projectName: string;
  projectDisplayName: string;
  sessions: SearchableSessionRow[];
};

const RIPGREP_FILE_CHUNK_SIZE = 40;
const UNKNOWN_PROJECT_KEY = '__unknown_project__';

/**
 * The two ceilings one conversation-search call respects when the caller names
 * no window: at most this many transcript FILES are scanned, or this many
 * milliseconds of wall clock, whichever is reached first. Hitting either one
 * returns `hasMore` (never an error), so an unbounded corpus is walked in
 * bounded pages rather than in one 24-second scan. The numbers are shipped in
 * the `session_search` tool description; tuning them later is not a breaking
 * change — it only makes a response faster or slower, never reads differently.
 */
const DEFAULT_MAX_SCANNED_FILES = 200;
const DEFAULT_MAX_SCAN_MS = 3_000;

function chunkArray<TItem>(items: TItem[], size: number): TItem[][] {
  if (size <= 0) {
    return [items];
  }

  const chunks: TItem[][] = [];
  for (let idx = 0; idx < items.length; idx += size) {
    chunks.push(items.slice(idx, idx + size));
  }
  return chunks;
}

/**
 * Reads one scan ceiling from an injected override, falling back to the shipped
 * default. `Infinity` is honored (it disables that ceiling); a missing,
 * non-positive or non-finite value falls back rather than disabling the cap —
 * an accidental `0` must not silently turn the scan back into an unbounded one.
 */
function normalizeScanCap(value: number | undefined, fallback: number): number {
  if (value === Number.POSITIVE_INFINITY) {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // A fractional override floors to at least 1, never to 0: a zero-file slab
    // would report `hasMore` with nothing scanned and no frontier to resume from.
    return Math.max(1, Math.floor(value));
  }
  return fallback;
}

/** Reads a session row's activity instant (epoch ms), or 0 when there is none to read. */
function readActivityMs(value: unknown): number {
  const raw = value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : '';
  if (raw.length === 0) {
    return 0;
  }
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Parses an ISO 8601 bound to epoch ms, or null when absent or unreadable. */
function parseInstantBound(value: string | undefined): number | null {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Whether a session's last activity falls inside an optional window.
 *
 * With no bounds every session is in scope (the pre-existing reading). With a
 * bound, a session whose stamp is unreadable is EXCLUDED rather than guessed
 * into range — an unprovable session must not appear in a range the caller
 * explicitly narrowed. Both bounds are inclusive.
 */
function isWithinWindow(
  session: Pick<SessionRepositoryRow, 'updated_at' | 'created_at'>,
  sinceMs: number | null,
  untilMs: number | null,
): boolean {
  if (sinceMs === null && untilMs === null) {
    return true;
  }
  const stamp = session.updated_at || session.created_at || '';
  const ms = Date.parse(String(stamp));
  if (Number.isNaN(ms)) {
    return false;
  }
  if (sinceMs !== null && ms < sinceMs) {
    return false;
  }
  if (untilMs !== null && ms > untilMs) {
    return false;
  }
  return true;
}

/**
 * Whether a scan entry comes strictly after a resume frontier in the
 * (activity desc, path asc) order — the comparison the resumed scan keys on, so
 * a file already read is neither repeated nor skipped.
 */
function isStrictlyAfter(entry: ScanPathEntry, frontier: SessionScanFrontier): boolean {
  if (entry.atMs !== frontier.atMs) {
    return entry.atMs < frontier.atMs;
  }
  return entry.normalizedPath > frontier.path;
}

function makeProjectKey(projectPath: string | null): string {
  const normalized = typeof projectPath === 'string' ? projectPath.trim() : '';
  return normalized.length > 0 ? normalized : UNKNOWN_PROJECT_KEY;
}

/**
 * Finds visible sessions whose displayed title contains the query. Title
 * matches are resolved from the database before transcript scanning so the UI
 * can always present them first, including sessions without a transcript yet.
 */
function findSessionTitleResults(
  sessions: SessionRepositoryRow[],
  query: string,
  limit: number,
): SessionTitleSearchResult[] {
  const normalizedQuery = query.toLocaleLowerCase().replace(/\s+/g, ' ');
  const projectCache = new Map<string, ReturnType<typeof projectsDb.getProjectPath>>();

  return sessions
    .flatMap((session) => {
      const sessionTitle = providerSessionSummaryText(session.custom_name, session.session_id, session.session_id);
      const normalizedTitle = sessionTitle.toLocaleLowerCase().replace(/\s+/g, ' ');
      const matchIndex = normalizedTitle.indexOf(normalizedQuery);
      if (matchIndex === -1) {
        return [];
      }

      const projectPath = typeof session.project_path === 'string' && session.project_path.trim()
        ? session.project_path.trim()
        : null;
      const projectKey = projectPath ?? UNKNOWN_PROJECT_KEY;
      if (!projectCache.has(projectKey)) {
        projectCache.set(
          projectKey,
          projectPath ? projectsDb.getProjectPath(projectPath) : null,
        );
      }

      const project = projectCache.get(projectKey) ?? null;
      if (project?.isArchived) {
        return [];
      }

      return [{
        sessionId: session.session_id,
        provider: session.provider,
        projectId: project?.project_id ?? null,
        projectDisplayName: projectPath
          ? (project?.custom_project_name?.trim() || path.basename(projectPath) || projectPath)
          : 'Unknown Project',
        sessionTitle,
        lastActivity: session.updated_at || session.created_at || null,
        filtered: compileStoredSessionFilter(project?.session_filter)(session.custom_name ?? ''),
        forkedFromSessionId: session.forked_from_session_id ?? null,
        matchIndex,
      }];
    })
    .sort((left, right) => {
      if (left.matchIndex !== right.matchIndex) {
        return left.matchIndex - right.matchIndex;
      }

      return new Date(right.lastActivity ?? 0).getTime() - new Date(left.lastActivity ?? 0).getTime();
    })
    .slice(0, limit)
    .map(({ matchIndex: _matchIndex, ...result }) => result);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function createWordMatcher(
  rawQuery: string,
  words: string[],
): Pick<SearchRuntime, 'matchesQuery' | 'buildSnippet'> {
  const normalizedQuery = rawQuery.trim().replace(/\s+/g, ' ');
  const requireExactPhrase = words.length > 1 && normalizedQuery.length > 0;
  const wordPatterns = words.map((word) => new RegExp(`(?<!\\p{L})${escapeRegex(word)}(?!\\p{L})`, 'u'));
  const phrasePattern = words.map((word) => escapeRegex(word)).join('\\s+');
  const phraseRegex = new RegExp(phrasePattern, 'iu');

  const allWordsMatch = (textLower: string): boolean =>
    wordPatterns.every((pattern) => pattern.test(textLower));

  const matchesQuery = (text: string): boolean => {
    if (typeof text !== 'string' || text.length === 0) {
      return false;
    }

    if (requireExactPhrase) {
      return phraseRegex.test(text);
    }

    if (phraseRegex.test(text)) {
      return true;
    }

    if (words.length === 1) {
      return allWordsMatch(text.toLowerCase());
    }

    return allWordsMatch(text.toLowerCase());
  };

  const buildSnippet = (
    text: string,
    snippetLen = 150,
  ): { snippet: string; highlights: SearchSnippetHighlight[] } => {
    const textLower = text.toLowerCase();
    let firstIndex = -1;
    let firstWordLen = 0;
    let phraseStart = -1;
    let phraseLength = 0;

    const phraseMatch = phraseRegex.exec(text);
    if (phraseMatch) {
      phraseStart = phraseMatch.index;
      phraseLength = phraseMatch[0].length;
      firstIndex = phraseStart;
      firstWordLen = phraseLength;
    }

    if (firstIndex === -1) {
      for (const word of words) {
        const regex = new RegExp(`(?<!\\p{L})${escapeRegex(word)}(?!\\p{L})`, 'u');
        const match = regex.exec(textLower);
        if (match && (firstIndex === -1 || match.index < firstIndex)) {
          firstIndex = match.index;
          firstWordLen = word.length;
        }
      }
    }

    if (firstIndex === -1) {
      firstIndex = 0;
    }

    const halfLen = Math.floor(snippetLen / 2);
    const start = Math.max(0, firstIndex - halfLen);
    const end = Math.min(text.length, firstIndex + halfLen + firstWordLen);
    const prefix = start > 0 ? '...' : '';
    const suffix = end < text.length ? '...' : '';
    const snippetBody = text.slice(start, end).replace(/\n/g, ' ');
    const snippet = `${prefix}${snippetBody}${suffix}`;

    const snippetLower = snippet.toLowerCase();
    const highlights: SearchSnippetHighlight[] = [];

    if (phraseStart >= start && phraseStart + phraseLength <= end) {
      const phraseOffset = prefix.length + (phraseStart - start);
      highlights.push({
        start: phraseOffset,
        end: phraseOffset + phraseLength,
      });
    }

    if (!requireExactPhrase) {
      for (const word of words) {
        const regex = new RegExp(`(?<!\\p{L})${escapeRegex(word)}(?!\\p{L})`, 'gu');
        let match = regex.exec(snippetLower);
        while (match) {
          highlights.push({ start: match.index, end: match.index + word.length });
          match = regex.exec(snippetLower);
        }
      }
    }

    highlights.sort((left, right) => left.start - right.start);
    const merged: SearchSnippetHighlight[] = [];
    for (const highlight of highlights) {
      const previous = merged[merged.length - 1];
      if (previous && highlight.start <= previous.end) {
        previous.end = Math.max(previous.end, highlight.end);
      } else {
        merged.push({ ...highlight });
      }
    }

    return { snippet, highlights: merged };
  };

  return { matchesQuery, buildSnippet };
}


function normalizeSearchableSessions(rows: SessionRepositoryRow[]): SearchableSessionRow[] {
  const normalizedRows: SearchableSessionRow[] = [];
  const projectArchiveStateByPath = new Map<string, boolean>();

  for (const row of rows) {
    if (!isSearchableProvider(row.provider)) {
      continue;
    }
    const provider = row.provider;

    const rawJsonlPath = typeof row.jsonl_path === 'string' ? row.jsonl_path.trim() : '';
    if (!rawJsonlPath) {
      continue;
    }

    const absoluteJsonlPath = path.resolve(rawJsonlPath);
    if (!fsSync.existsSync(absoluteJsonlPath)) {
      continue;
    }

    /**
     * Active session rows can still belong to an archived project because
     * project archiving intentionally preserves the underlying session data.
     * Global conversation search should follow the visible workspace model,
     * which means excluding any session whose owning project is archived.
     *
     * Cache the archive lookup per normalized project path so one search pass
     * does not re-query the same project row for every session in that folder.
     */
    const normalizedProjectPath = typeof row.project_path === 'string' ? row.project_path.trim() : '';
    if (normalizedProjectPath) {
      if (!projectArchiveStateByPath.has(normalizedProjectPath)) {
        const projectRow = projectsDb.getProjectPath(normalizedProjectPath);
        projectArchiveStateByPath.set(normalizedProjectPath, Boolean(projectRow?.isArchived));
      }

      if (projectArchiveStateByPath.get(normalizedProjectPath) === true) {
        continue;
      }
    }

    normalizedRows.push({
      ...row,
      provider,
      jsonl_path: absoluteJsonlPath,
    });
  }

  return normalizedRows;
}

function buildProjectBuckets(searchableSessions: SearchableSessionRow[]): ProjectBucket[] {
  const projectBuckets = new Map<string, ProjectBucket>();
  const projectMetadataCache = new Map<string, { projectId: string | null; projectDisplayName: string }>();

  for (const session of searchableSessions) {
    const key = makeProjectKey(session.project_path);
    if (!projectBuckets.has(key)) {
      if (!projectMetadataCache.has(key)) {
        if (key === UNKNOWN_PROJECT_KEY) {
          projectMetadataCache.set(key, {
            projectId: null,
            projectDisplayName: 'Unknown Project',
          });
        } else {
          const projectRow = projectsDb.getProjectPath(key);
          const customProjectName = typeof projectRow?.custom_project_name === 'string'
            ? projectRow.custom_project_name.trim()
            : '';
          const displayName = customProjectName || path.basename(key) || key;

          projectMetadataCache.set(key, {
            projectId: projectRow?.project_id ?? null,
            projectDisplayName: displayName,
          });
        }
      }

      const metadata = projectMetadataCache.get(key) as { projectId: string | null; projectDisplayName: string };
      projectBuckets.set(key, {
        key,
        projectId: metadata.projectId,
        projectName: key,
        projectDisplayName: metadata.projectDisplayName,
        sessions: [],
      });
    }

    const bucket = projectBuckets.get(key) as ProjectBucket;
    bucket.sessions.push(session);
  }

  const buckets = Array.from(projectBuckets.values());
  for (const bucket of buckets) {
    bucket.sessions.sort((left, right) => {
      const leftTs = new Date(left.updated_at || left.created_at || 0).getTime();
      const rightTs = new Date(right.updated_at || right.created_at || 0).getTime();
      return rightTs - leftTs;
    });
  }

  return buckets;
}

/**
 * Scans one slab of candidate files for the query, inside both ceilings.
 *
 * The slab is walked CHUNK by CHUNK in scan order (newest activity first), and
 * within a chunk one ripgrep pass runs per query word, intersecting down to the
 * files that carry every word — the same "every word somewhere in the file"
 * over-approximation the matcher has always used, with strict phrase validation
 * left to the in-memory matcher. Two properties the caller depends on:
 *
 *  - The wall-clock ceiling is checked BEFORE each chunk but after the first, so
 *    the scan always advances at least one chunk — a resumed scan can never
 *    stall on a zero-length prefix. Once the ceiling is reached the scan stops
 *    and reports itself `truncated`; `scannedEntries` is then a strict PREFIX of
 *    the slab, which is what lets the caller resume from its last entry without
 *    skipping the files it never read.
 *  - `scannedEntries` records the files ripgrep was actually handed, so a caller
 *    (or a criterion's recording scanner) can assert exactly which files a call
 *    touched — the reading that proves an out-of-window session was never read.
 *
 * Consumers: {@link searchConversations} (the only call site).
 */
async function scanEntriesWithCap(params: {
  entries: ScanPathEntry[];
  words: string[];
  scanFiles: ScanFilesFn;
  deadlineAt: number;
  now: () => number;
  signal?: AbortSignal;
}): Promise<SlabScanOutcome> {
  const { entries, words, scanFiles, deadlineAt, now, signal } = params;
  const matchedPaths = new Set<string>();
  const scannedEntries: ScanPathEntry[] = [];
  let truncated = false;

  for (const chunk of chunkArray(entries, RIPGREP_FILE_CHUNK_SIZE)) {
    if (scannedEntries.length > 0 && now() >= deadlineAt) {
      truncated = true;
      break;
    }
    if (signal?.aborted) {
      break;
    }

    scannedEntries.push(...chunk);

    let candidates = chunk;
    for (const word of words) {
      if (signal?.aborted) {
        break;
      }
      const matchedForWord = await scanFiles(word, candidates.map((entry) => entry.absolutePath), signal);
      candidates = candidates.filter((entry) => matchedForWord.has(entry.normalizedPath));
      if (candidates.length === 0) {
        break;
      }
    }

    for (const entry of candidates) {
      matchedPaths.add(entry.normalizedPath);
    }
  }

  return { matchedPaths, scannedEntries, truncated };
}

/**
 * The conversation-search facet a provider object mounts, or undefined when it
 * states none.
 *
 * Best-effort like the artifact-strategy door: a read-only caller without an
 * assembled registry still gets the explicit fail-closed answer (no provider
 * is searchable), never a neighboring provider's parser.
 */
export function resolveProviderConversationSearch(
  provider: string,
): IProviderConversationSearch | undefined {
  try {
    return readProviderRegistryPort().resolveProvider(provider).conversationSearch;
  } catch {
    return undefined;
  }
}

/** Whether a session row's provider mounts a native transcript parser. */
export function isSearchableProvider(provider: string): boolean {
  return resolveProviderConversationSearch(provider) !== undefined;
}

/** Every registered provider's search facet, for the scan's pre-index pass. */
function listProviderConversationSearch(): IProviderConversationSearch[] {
  try {
    return readProviderRegistryPort()
      .listProviders()
      .flatMap((provider) => (provider.conversationSearch === undefined ? [] : [provider.conversationSearch]));
  } catch {
    return [];
  }
}

async function parseSessionMatches(
  session: SearchableSessionRow,
  runtime: SearchRuntime,
): Promise<SessionConversationResult | null> {
  const capability = resolveProviderConversationSearch(session.provider);
  return capability === undefined ? null : capability.parse(session, runtime);
}

/**
 * Searches session titles and provider transcripts for the provider search
 * service and its route-level integration tests.
 */
export async function searchConversations(
  query: string,
  limit = 50,
  onProjectResult: ((update: SessionConversationSearchProgressUpdate) => void) | null = null,
  signal: AbortSignal | null = null,
  onTitleResults: ((results: SessionTitleSearchResult[]) => void) | null = null,
  options: SessionConversationSearchOptions = {},
): Promise<{
  results: ProjectConversationResult[];
  titleResults: SessionTitleSearchResult[];
  totalMatches: number;
  query: string;
  summary: SessionConversationSearchSummary;
}> {
  const idleSummary: SessionConversationSearchSummary = { hasMore: false, scannedThrough: null, nextScanFrom: null };
  const safeQuery = typeof query === 'string' ? query.trim() : '';
  const safeLimit = Math.max(1, Math.min(Number.isFinite(limit) ? limit : 50, 200));
  const words = safeQuery.toLowerCase().split(/\s+/).filter((word) => word.length > 0);

  if (words.length === 0) {
    return { results: [], titleResults: [], totalMatches: 0, query: safeQuery, summary: idleSummary };
  }

  const isAborted = () => signal?.aborted === true;
  if (isAborted()) {
    return { results: [], titleResults: [], totalMatches: 0, query: safeQuery, summary: idleSummary };
  }

  const clock = options.now ?? Date.now;
  const scanFiles: ScanFilesFn = options.scanFiles ?? runRipgrepFilesWithMatches;
  const sinceMs = parseInstantBound(options.since);
  const untilMs = parseInstantBound(options.until);
  const maxScannedFiles = normalizeScanCap(options.maxScannedFiles, DEFAULT_MAX_SCANNED_FILES);
  const maxScanMs = normalizeScanCap(options.maxScanMs, DEFAULT_MAX_SCAN_MS);

  const activeSessions = sessionsDb.getAllSessions().filter((session) => (
    session.provider !== 'dsh'
    || (typeof options.dshOwnerUserId === 'number' && session.user_id === options.dshOwnerUserId)
  ));
  // The window prunes BEFORE any bucket is built, so an out-of-range session is
  // not merely filtered out of the answer — its transcript is never handed to
  // ripgrep at all. With no bounds this is the identity read.
  const inWindowSessions = sinceMs === null && untilMs === null
    ? activeSessions
    : activeSessions.filter((session) => isWithinWindow(session, sinceMs, untilMs));

  const titleResults = findSessionTitleResults(inWindowSessions, safeQuery, safeLimit);
  onTitleResults?.(titleResults);

  const searchableSessions = normalizeSearchableSessions(inWindowSessions);
  if (searchableSessions.length === 0) {
    return { results: [], titleResults, totalMatches: 0, query: safeQuery, summary: idleSummary };
  }

  const sessionsByPathKey = new Map<string, SearchableSessionRow[]>();
  const entriesByPathKey = new Map<string, ScanPathEntry>();

  for (const session of searchableSessions) {
    const normalizedPath = normalizeComparablePath(session.jsonl_path);
    if (!normalizedPath) {
      continue;
    }

    const atMs = Math.max(readActivityMs(session.updated_at), readActivityMs(session.created_at));
    const existingEntry = entriesByPathKey.get(normalizedPath);
    if (existingEntry === undefined) {
      entriesByPathKey.set(normalizedPath, {
        normalizedPath,
        absolutePath: session.jsonl_path,
        atMs,
      });
      sessionsByPathKey.set(normalizedPath, []);
    } else if (atMs > existingEntry.atMs) {
      // One transcript can back several app sessions; the file sorts by its
      // NEWEST touch, which is the newest activity among its sessions.
      existingEntry.atMs = atMs;
    }

    const pathSessions = sessionsByPathKey.get(normalizedPath) as SearchableSessionRow[];
    pathSessions.push(session);
  }

  // Scan order: newest activity first, path as the tie-break that makes the order
  // strict and therefore resumable. A resumed call drops everything at or before
  // the frontier, so the bytes already read are neither repeated nor skipped.
  let orderedEntries = [...entriesByPathKey.values()].sort(
    (left, right) => right.atMs - left.atMs || left.normalizedPath.localeCompare(right.normalizedPath),
  );
  const resumeFrom = options.resumeFrom ?? null;
  if (resumeFrom !== null) {
    orderedEntries = orderedEntries.filter((entry) => isStrictlyAfter(entry, resumeFrom));
  }

  const slab = Number.isFinite(maxScannedFiles) ? orderedEntries.slice(0, maxScannedFiles) : orderedEntries;
  const filesBeyondSlab = orderedEntries.length > slab.length;
  const deadlineAt = clock() + maxScanMs;
  const outcome: SlabScanOutcome = slab.length === 0
    ? { matchedPaths: new Set<string>(), scannedEntries: [], truncated: false }
    : await scanEntriesWithCap({
        entries: slab,
        words,
        scanFiles,
        deadlineAt,
        now: clock,
        signal: signal ?? undefined,
      });

  const lastScanned = outcome.scannedEntries.length > 0
    ? (outcome.scannedEntries[outcome.scannedEntries.length - 1] as ScanPathEntry)
    : null;
  const hasMore = outcome.truncated || filesBeyondSlab;
  const summary: SessionConversationSearchSummary = {
    hasMore,
    // A progress marker, not the pagination key: the OLDEST activity instant the
    // scan actually read (the slab's last file, which is its oldest).
    scannedThrough: lastScanned !== null ? new Date(lastScanned.atMs).toISOString() : null,
    nextScanFrom: hasMore && lastScanned !== null
      ? { atMs: lastScanned.atMs, path: lastScanned.normalizedPath }
      : null,
  };

  if (isAborted() || outcome.matchedPaths.size === 0) {
    return { results: [], titleResults, totalMatches: 0, query: safeQuery, summary };
  }

  const matchedSessionKeys = new Set<string>();
  for (const fileKey of outcome.matchedPaths) {
    const sessions = sessionsByPathKey.get(fileKey);
    if (!sessions) {
      continue;
    }

    for (const session of sessions) {
      matchedSessionKeys.add(providerSessionKey(session));
    }
  }

  const projectBuckets = buildProjectBuckets(searchableSessions);
  const totalProjects = projectBuckets.length;
  const results: ProjectConversationResult[] = [];
  let scannedProjects = 0;

  const runtime: SearchRuntime = {
    ...createWordMatcher(safeQuery, words),
    normalizeComparablePath,
    limit: safeLimit,
    totalMatches: 0,
    isAborted,
    matchedSessionKeys,
    claudeSessionsByFileKey: new Map<string, SearchableSessionRow[]>(),
    claudeFileResultsCache: new Map<string, Map<string, SessionConversationResult>>(),
  };

  const capabilities = listProviderConversationSearch();
  for (const [fileKey, sessions] of sessionsByPathKey.entries()) {
    for (const capability of capabilities) {
      capability.indexSessionsForFile?.(capability.provider, fileKey, sessions, runtime);
    }
  }

  for (const bucket of projectBuckets) {
    if (runtime.totalMatches >= runtime.limit || runtime.isAborted()) {
      break;
    }

    const projectResult: ProjectConversationResult = {
      projectId: bucket.projectId,
      projectName: bucket.projectName,
      projectDisplayName: bucket.projectDisplayName,
      sessions: [],
    };

    for (const session of bucket.sessions) {
      if (runtime.totalMatches >= runtime.limit || runtime.isAborted()) {
        break;
      }
      if (!matchedSessionKeys.has(providerSessionKey(session))) {
        continue;
      }

      const sessionResult = await parseSessionMatches(session, runtime);
      if (sessionResult) {
        projectResult.sessions.push(sessionResult);
      }
    }

    scannedProjects += 1;
    if (projectResult.sessions.length > 0) {
      results.push(projectResult);
      onProjectResult?.({
        projectResult,
        totalMatches: runtime.totalMatches,
        scannedProjects,
        totalProjects,
      });
    } else if (onProjectResult && scannedProjects % 10 === 0) {
      onProjectResult({
        projectResult: null,
        totalMatches: runtime.totalMatches,
        scannedProjects,
        totalProjects,
      });
    }
  }

  return {
    results,
    titleResults,
    totalMatches: runtime.totalMatches,
    query: safeQuery,
    summary,
  };
}

/**
 * Application service for session-conversation search.
 *
 * Provider routes call this service so route handlers stay focused on
 * request parsing/response formatting, while search execution remains
 * centralized in one place.
 */
export const sessionConversationsSearchService = {
  /**
   * Streams progress updates while the search scans provider session logs, then
   * returns where the scan stopped ({@link SessionConversationSearchSummary}) so
   * a caller can page a capped scan. The route ignores the return; the MCP
   * gateway's `session_search` reads it to build its cursor.
   */
  async search(input: SearchSessionConversationsInput): Promise<SessionConversationSearchSummary> {
    const { summary } = await searchConversations(
      input.query,
      input.limit,
      input.onProgress ?? null,
      input.signal ?? null,
      input.onTitleResults ?? null,
      {
        since: input.since,
        until: input.until,
        resumeFrom: input.resumeFrom ?? null,
        maxScannedFiles: input.maxScannedFiles,
        maxScanMs: input.maxScanMs,
        scanFiles: input.scanFiles,
        now: input.now,
      },
    );
    return summary;
  },
};
