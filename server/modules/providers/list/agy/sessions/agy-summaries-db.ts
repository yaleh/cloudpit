import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

/**
 * Read side of agy's `conversation_summaries.db` (measured against agy 1.5.25,
 * `docs/proposals/agy-provider-integration.md` §5).
 *
 * The database is agy's own SQLite index: one `conversation_summaries` row per
 * conversation, with the title/preview/step count and timestamps the sidebar
 * sorts by. It is opened READ-ONLY, so a running agy owns the file exactly as
 * it did before this reader existed.
 *
 * Deliberately NOT read here: agy's per-conversation SQLite files. Those store
 * the step payload as protobuf, and the user's ruling for this integration is
 * that history text comes from `transcript_full.jsonl` alone. A reader that
 * opened a per-conversation database would be the out-of-scope read the
 * acceptance criterion forbids, so such a path is never constructed.
 */

/** The measured `conversation_summaries` columns this reader keeps. */
export type AgyConversationSummary = {
  conversationId: string;
  title: string;
  preview: string;
  stepCount: number;
  /** Normalized ISO 8601 instant of the conversation's last change. */
  lastModifiedTime: string | null;
  /** Normalized ISO 8601 instant of the last user input, when recorded. */
  lastUserInputTime: string | null;
  workspaceUris: string[];
  status: string;
  projectId: string;
  appDataDir: string;
};

/** Where agy keeps its session index and transcript tree. */
export type AgyDataRoots = {
  summariesDbPath: string;
  brainRoot: string;
};

/**
 * The absolute paths agy writes under the current user's home.
 *
 * A function rather than constants so a test can point `HOME` at a fixture and
 * read the same paths the production code would; the values are recomputed per
 * call, never captured at module load.
 */
export function resolveAgyDataRoots(homeDir: string = os.homedir()): AgyDataRoots {
  const cliRoot = path.join(homeDir, '.gemini', 'antigravity-cli');
  return {
    summariesDbPath: path.join(cliRoot, 'conversation_summaries.db'),
    brainRoot: path.join(cliRoot, 'brain'),
  };
}

/**
 * The transcript file one conversation's history lives in.
 *
 * The measured layout is
 * `brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl`. The
 * compact `transcript.jsonl` beside it is never the history source.
 */
export function resolveAgyTranscriptPath(brainRoot: string, conversationId: string): string {
  return path.join(
    brainRoot,
    conversationId,
    '.system_generated',
    'logs',
    'transcript_full.jsonl',
  );
}

/**
 * The conversation id a transcript path belongs to, or null when the path is
 * not the measured `<brain>/<id>/.system_generated/logs/transcript_full.jsonl`
 * shape.
 *
 * The synchronizer uses this to answer a watcher event without trusting the
 * event's directory nesting: only the full transcript is indexed, so a change
 * to the compact file resolves to no conversation.
 */
export function conversationIdFromTranscriptPath(filePath: string): string | null {
  if (path.basename(filePath) !== 'transcript_full.jsonl') {
    return null;
  }

  const logsDir = path.dirname(filePath);
  if (path.basename(logsDir) !== 'logs') {
    return null;
  }
  const systemGeneratedDir = path.dirname(logsDir);
  if (path.basename(systemGeneratedDir) !== '.system_generated') {
    return null;
  }

  const conversationId = path.basename(path.dirname(systemGeneratedDir));
  return conversationId && conversationId !== '.' && conversationId !== '..' ? conversationId : null;
}

const AGY_DATETIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * Normalizes agy's SQLite datetime text to ISO 8601.
 *
 * The measured value is `2026-12-04 01:38:28.326116404+00:00` — a space
 * separator and NANOSECOND precision, which `new Date()` does not parse. The
 * fractional part is truncated to milliseconds and the space becomes `T`, which
 * is a lossless change for a wall-clock instant at this precision.
 */
export function normalizeAgyTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) {
    return null;
  }

  const match = AGY_DATETIME.exec(value.trim());
  if (!match) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  const [, date, time, fraction = '', offset = 'Z'] = match;
  const milliseconds = fraction.padEnd(3, '0').slice(0, 3);
  const parsed = new Date(`${date}T${time}.${milliseconds}${offset}`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/**
 * Decodes agy's `workspace_uris` JSON array of `file://` URIs into paths.
 *
 * A malformed value answers an empty list rather than throwing: the row is
 * still a real conversation, and a missing project path is a presentation
 * detail the sidebar already handles for a session with no workspace.
 */
export function decodeAgyWorkspaceUris(value: unknown): string[] {
  if (typeof value !== 'string' || !value.trim()) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  return parsed
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => decodeFileUri(entry))
    .filter((entry): entry is string => entry !== null);
}

function decodeFileUri(uri: string): string | null {
  if (!uri.startsWith('file://')) {
    return uri;
  }

  try {
    return decodeURIComponent(uri.slice('file://'.length));
  } catch {
    return uri.slice('file://'.length);
  }
}

type RawSummaryRow = {
  conversation_id: string;
  title: string | null;
  preview: string | null;
  step_count: number | null;
  last_modified_time: string | null;
  workspace_uris: string | null;
  status: string | null;
  project_id: string | null;
  app_data_dir: string | null;
  last_user_input_time: string | null;
};

const toSummary = (row: RawSummaryRow): AgyConversationSummary => ({
  conversationId: row.conversation_id,
  title: row.title ?? '',
  preview: row.preview ?? '',
  stepCount: typeof row.step_count === 'number' ? row.step_count : 0,
  lastModifiedTime: normalizeAgyTimestamp(row.last_modified_time),
  lastUserInputTime: normalizeAgyTimestamp(row.last_user_input_time),
  workspaceUris: decodeAgyWorkspaceUris(row.workspace_uris),
  status: row.status ?? '',
  projectId: row.project_id ?? '',
  appDataDir: row.app_data_dir ?? '',
});

const SUMMARY_COLUMNS = `
  conversation_id,
  title,
  preview,
  step_count,
  last_modified_time,
  workspace_uris,
  status,
  project_id,
  app_data_dir,
  last_user_input_time
`;

/**
 * Opens the summaries database read-only.
 *
 * The caller owns the handle and must close it. `fileMustExist` keeps a
 * missing agy install from silently creating an empty database under HOME.
 */
export function openAgySummariesDatabase(summariesDbPath: string): Database.Database | null {
  if (!existsSync(summariesDbPath)) {
    return null;
  }

  try {
    return new Database(summariesDbPath, { readonly: true, fileMustExist: true });
  } catch {
    // A locked or unreadable index is "no rows this pass", not an error that
    // stops the other providers' synchronizers.
    return null;
  }
}

/** Reads every conversation summary, newest change first. */
export function readAgyConversationSummaries(summariesDbPath: string): AgyConversationSummary[] {
  const db = openAgySummariesDatabase(summariesDbPath);
  if (!db) {
    return [];
  }

  try {
    const rows = db
      .prepare(`SELECT ${SUMMARY_COLUMNS} FROM conversation_summaries ORDER BY last_modified_time DESC`)
      .all() as RawSummaryRow[];
    return rows.map(toSummary);
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/** Reads one conversation's summary by id, or null when the row is absent. */
export function readAgyConversationSummary(
  summariesDbPath: string,
  conversationId: string,
): AgyConversationSummary | null {
  const db = openAgySummariesDatabase(summariesDbPath);
  if (!db) {
    return null;
  }

  try {
    const row = db
      .prepare(`SELECT ${SUMMARY_COLUMNS} FROM conversation_summaries WHERE conversation_id = ?`)
      .get(conversationId) as RawSummaryRow | undefined;
    return row ? toSummary(row) : null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}
