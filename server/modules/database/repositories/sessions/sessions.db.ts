import { randomUUID } from 'node:crypto';

import { getConnection } from '@/modules/database/core/index.js';
import {
  assertDshDiscoveryCreate, assertDshProviderBinding, resolveDshCreateLifecycleMode,
} from '@/modules/database/repositories/sessions/dsh-session-hygiene.js';
import { projectsDb } from '@/modules/database/repositories/sessions/projects.db.js';
import {
  providerSessionBindingDb,
  type ProviderSessionBindingOutcome,
} from '@/modules/database/repositories/sessions/session-binding.db.js';
import { isOwnerScopedProvider, type HostMode, type SessionLaunchSelection, type SessionPermissionModeSource } from '@/shared/types.js';
import {
  isEphemeralProjectPath,
  normalizeProjectPath,
  shouldIgnoreEphemeralSessionIndex,
} from '@/shared/utils.js';

/**
 * Every provenance a recorded `permission_mode` can have, as a runtime value.
 * The union in `@/shared/types.js` is the definition; the `satisfies` makes a
 * member that is not a `SessionPermissionModeSource` a compile error, so a
 * write gate can reject an unknown provenance instead of storing a typo.
 */
const SESSION_PERMISSION_MODE_SOURCES: readonly string[] = [
  'explicit',
  'inherited',
  'legacy',
] satisfies readonly SessionPermissionModeSource[];

/** Every lifecycle mode as a runtime value; the `HostMode` union is the definition. */
const SESSION_LIFECYCLE_MODES: readonly string[] = ['per-run', 'resident'] satisfies readonly HostMode[];

/**
 * The window in which a synchronization scan excludes ephemeral projects.
 *
 * The exclusion must apply to the scan and NOT to every `createSession` caller:
 * a fixture (or a repair tool) that deliberately writes a session under `/tmp`
 * is not the live index, and the scan is the only writer whose output the
 * sidebar's project census reads. A class instance rather than a module-level
 * `let` so the architecture ratchet does not see new mutable state.
 */
class EphemeralIndexExclusionWindow {
  private depth = 0;

  enter(): void {
    this.depth += 1;
  }

  exit(): void {
    this.depth = Math.max(0, this.depth - 1);
  }

  isActive(): boolean {
    return this.depth > 0;
  }
}

const ephemeralIndexWindow = new EphemeralIndexExclusionWindow();

/**
 * Where a session's name came from, ordered lowest to highest.
 *
 * `derived` is a name the app or an indexer inferred — the first visible
 * message of an app-created session, a transcript's first prompt, or the
 * history lookup; `ai` is the title Claude itself wrote into the transcript;
 * `manual` is the user's own word — a rename through this app, or a CLI
 * `/rename` recorded as the transcript's `custom-title`; `agent` is the
 * `agent-name` entry a Claude session carries for the agent that owns it, the
 * head of the CLI's own title ladder, which outranks even the user's rename
 * because that is the order the CLI itself displays.
 *
 * The order *is* the precedence every upsert respects (see `createSession`):
 * a name never moves down it, so nothing a provider rescans can undo a rename.
 * It orders the two kinds of name the same way: the `transcript_name_source`
 * of a reading and the `name_source` of an override are drawn from this same
 * scale, so `agent` on a reading outranks `ai` on another reading, and a
 * reading never displaces an override — see `writeTranscriptName`.
 *
 * `self-assigned` sits *between* `ai` and `derived`: it is the address this app
 * itself handed the CLI as a launch flag, which the CLI writes back as the
 * session's `agent-name` and `custom-title`. It is a name the app invented, not
 * one the session earned, so it never outranks a real title — see
 * {@link isSelfAssignedSessionName} for how one is told apart from an
 * `agent-name` an *agent* chose.
 */
export type SessionNameSource = 'derived' | 'self-assigned' | 'ai' | 'manual' | 'agent';

export type DshDiscoveredSessionRecord = {
  providerSessionId: string;
  projectPath: string;
  customName: string;
  createdAt?: string;
  updatedAt?: string;
  jsonlPath: string;
};

type SessionRow = {
  session_id: string;
  provider: string;
  provider_session_id: string | null;
  user_id?: number | null;
  project_path: string | null;
  jsonl_path: string | null;
  /**
   * The name this session is displayed under: the user's override when there
   * is one, the transcript's reading otherwise. Every reader gets the same
   * answer because {@link SESSION_ROW_COLUMNS} projects it, so no consumer has
   * to know the two live in separate columns.
   */
  custom_name: string | null;
  /** Where `custom_name` came from; see `SessionNameSource`. */
  name_source: string | null;
  /**
   * The name the session's own transcript gives it, or NULL if it has none.
   *
   * Optional only because a caller may hand-build a row — a test stub or a
   * lookup that answers from memory — and such a row predates the split. Every
   * row read out of the database carries both fields.
   */
  transcript_name?: string | null;
  /** Which rung of the provider's title ladder `transcript_name` came from. */
  transcript_name_source?: string | null;
  /** Model this session runs with; NULL until the app records one for it. */
  model: string | null;
  /** Reasoning effort this session runs with; NULL until the app records one. */
  effort: string | null;
  /**
   * The upstream provider the session's model is bound to; NULL when no binding
   * has been recorded. Written once, by the session's first send.
   *
   * Optional in the type the way `transcript_name` is — a hand-built row (a
   * test stub or an in-memory lookup) written before the column existed stays a
   * valid `SessionRow` — but never absent from one this repository read out of
   * the database.
   */
  model_provider_id?: string | null;
  /**
   * Permission mode the session last sent a message with; NULL until a send
   * records one. NULL is a real answer, not "unknown": it means no message has
   * carried a mode for this session yet.
   */
  permission_mode: string | null;
  /**
   * Where {@link permission_mode} came from; NULL exactly when no mode is
   * recorded. See `SessionPermissionModeSource`.
   *
   * Optional in the type the way `transcript_name` is — a hand-built row (a
   * test stub or an in-memory lookup) written before the column existed stays a
   * valid `SessionRow` — but never absent from one this repository read out of
   * the database.
   */
  mode_source?: SessionPermissionModeSource | null;
  /**
   * How long this session's process is meant to live; see `HostMode`.
   *
   * Never NULL on a row read from the database: the column carries
   * `DEFAULT 'per-run'`, so a row that predates it reads back as the mode it has
   * in fact been running, and there is no "unset" state to fall back from.
   *
   * Optional in the type the way `transcript_name` is — a shape written against
   * this row before the column existed stays a valid `SessionRow` — but never
   * absent from one this repository produced. Readers that need the mode rather
   * than the row go through `getSessionLifecycleMode`, which is where the
   * database value is checked against the modes the app knows.
   */
  lifecycle_mode?: string;
  /** The app session this one was branched from; NULL unless it is a fork. */
  forked_from_session_id: string | null;
  isArchived: number;
  created_at: string;
  updated_at: string;
};

type RecentSessionsPage = {
  sessions: SessionRow[];
  total: number;
};

/**
 * One session a start-up restore pass may bring back, as the store reports it.
 *
 * The facts the pass decides on and nothing else: which application session,
 * which provider would launch it, the provider's own id for the conversation
 * (never NULL — the query excludes rows without one), the last activity
 * instant as epoch milliseconds, and the project directory the launch runs in
 * (a missing one is the pass's skip, not a spawn's `ENOENT`). Left unexported
 * because the shape is the contract: `server/index.ts` maps it structurally
 * onto `RestorableResidentSession`; a named export would invite a second spelling.
 */
type RestorableResidentSessionRow = {
  appSessionId: string;
  provider: string;
  providerSessionId: string;
  lastActiveAt: number;
  projectPath: string | null; // the stored `sessions.project_path`; NULL when unset
};

/**
 * Formats an instant as SQLite's own UTC timestamp form, to the second.
 *
 * `CURRENT_TIMESTAMP` writes `YYYY-MM-DD HH:MM:SS`, and every date function in
 * the restore query reads a value in that form as UTC; an ISO string with a `T`
 * and a `Z` would parse too on modern SQLite but only because of a lenient
 * accepted-format list, so the cutoff is written in the same shape the column
 * already holds rather than in one the comparison merely tolerates.
 */
function toSqliteUtcTimestamp(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Name-based visibility rule for a project's session list. `isHidden` is the
 * compiled matcher from the projects module; sessions listed in
 * `keepSessionIds` (running / attention / selected) are never excluded.
 */
export type SessionNameVisibility = {
  isHidden: (sessionName: string) => boolean;
  keepSessionIds: string[];
};

/** Per-project matcher for aggregate lists: receives the session name and the project's raw filter JSON. */
export type SessionNameHiddenByFilterJson = (sessionName: string, filterJson: string) => boolean;

/**
 * Builds the SQL fragment + params that exclude name-filtered sessions, and
 * registers the `session_name_hidden` SQL function backing it. better-sqlite3
 * is synchronous, so re-registering per call cannot race with other queries.
 */
function buildNameVisibilityClause(
  db: ReturnType<typeof getConnection>,
  visibility: SessionNameVisibility | undefined,
  invert = false,
): { clause: string; params: string[] } {
  if (!visibility) {
    return { clause: invert ? 'AND 0' : '', params: [] };
  }

  db.function('session_name_hidden', { deterministic: true }, (name: unknown) =>
    visibility.isHidden(typeof name === 'string' ? name : '') ? 1 : 0,
  );
  const hiddenExpression = `(session_name_hidden(COALESCE(custom_name, transcript_name, '')) = 1
      AND session_id NOT IN (SELECT value FROM json_each(?)))`;
  return {
    clause: invert ? `AND ${hiddenExpression}` : `AND NOT ${hiddenExpression}`,
    params: [JSON.stringify(visibility.keepSessionIds)],
  };
}

/**
 * The columns of one session row, with `custom_name` and `name_source`
 * projected to the session's *displayed* name and that name's provenance.
 *
 * A session's name lives in two columns — `custom_name` is the user's override
 * and `transcript_name` the transcript's reading — and every consumer wants
 * "what is this session called", not "which of the two is set". Projecting the
 * answer here rather than in each of them keeps the two-column split invisible:
 * a reader that asked for `custom_name` before the split still gets the name it
 * would have got, whichever column now holds it.
 */
/**
 * SQL expression for the name a session is shown under: the user's override if
 * they made one, the transcript's reading otherwise.
 *
 * The precedence that decides which *claim* wins (see `incomingNameWinsSql`) has
 * to compare against the same expression, or it compares against a column that
 * is empty on every row that has no override and hands the row to an incoming
 * name it should have kept.
 */
function displayNameSql(prefix = ''): string {
  return `COALESCE(${prefix}custom_name, ${prefix}transcript_name)`;
}

/**
 * SQL expression for where the displayed name came from.
 *
 * An override carries its own provenance, a reading carries its own, and a row
 * from before the split may have nothing but the single old column — hence the
 * last fallback.
 */
function displayNameSourceSql(prefix = ''): string {
  return `COALESCE(
    CASE WHEN ${prefix}custom_name IS NOT NULL THEN ${prefix}name_source END,
    ${prefix}transcript_name_source,
    ${prefix}name_source
  )`;
}

function sessionRowColumns(prefix = ''): string {
  return `
  ${prefix}session_id, ${prefix}provider, ${prefix}provider_session_id, ${prefix}user_id, ${prefix}project_path, ${prefix}jsonl_path,
  ${displayNameSql(prefix)} AS custom_name,
  ${displayNameSourceSql(prefix)} AS name_source,
  ${prefix}transcript_name, ${prefix}transcript_name_source,
  ${prefix}model, ${prefix}effort, ${prefix}model_provider_id, ${prefix}permission_mode,
  ${prefix}mode_source,
  ${prefix}lifecycle_mode,
  ${prefix}forked_from_session_id, ${prefix}isArchived, ${prefix}created_at, ${prefix}updated_at`;
}

const SESSION_ROW_COLUMNS = sessionRowColumns();
/** The same projection over a `sessions` alias, for queries that join. */
const SESSION_ROW_COLUMNS_QUALIFIED = sessionRowColumns('sessions.');

/**
 * The same columns *without* the display projection.
 *
 * Needed by the one caller that merges two rows into one: it has to move the
 * columns as they are stored, and a projected name would be adopted as an
 * override, freezing the other row's reading into `custom_name`.
 */
const SESSION_ROW_RAW_COLUMNS =
  'session_id, provider, provider_session_id, user_id, project_path, jsonl_path, custom_name, name_source, transcript_name, transcript_name_source, model, effort, permission_mode, mode_source, lifecycle_mode, forked_from_session_id, isArchived, created_at, updated_at';

/**
 * Whether `name` is one of the addresses this app assigned to a session.
 *
 * History: the resident host driver used to build a launch address as
 * `slug(title) + '-' + appSessionId.slice(0, 6)` and hand it to the CLI as
 * `--name`. The app no longer names anything — the CLI derives the name of the
 * process itself and the app only reads it — but the shape is still on disk in
 * every transcript an older build wrote, and the CLI wrote it back twice: as
 * the session's `agent-name` *and* as its `custom-title`. The title it slugged
 * was the session's own display name, so a relaunch folded the previous address
 * into the next one and a transcript can hold the same `-<id6>` two, three or
 * four times over.
 *
 * Two readings, strongest first:
 *
 * - With the app session id in hand (the steady state — the row exists and the
 *   transcript is already linked to it) the test is exact: the name ends in the
 *   id of the very row it is stored on. An `agent-name` a real agent picked
 *   cannot end in that id, so it is never mistaken for one of ours.
 * - Without it (a transcript that has not been linked to an app row yet) the
 *   fallback is the minted shape: a trailing `-` and exactly six lowercase hex
 *   characters. App session ids are UUIDs, so every address this app ever minted
 *   has that shape, and the cost of the fallback being wrong is bounded — a
 *   genuine `agent-name` that happens to end that way ranks below an `ai-title`
 *   instead of above it, which is the same side of the line the guard wants.
 *
 * Consumers: the Claude session synchronizer uses it to keep such a reading off
 * the top rung of the title ladder, and the session-name migration uses it to
 * reclassify rows an older build polluted. Both import it through
 * `@/modules/database/index.js`.
 */
export function isSelfAssignedSessionName(
  name: string | null | undefined,
  appSessionId?: string | null
): boolean {
  if (!name) {
    return false;
  }
  const lowered = name.toLowerCase();
  if (appSessionId) {
    const suffix = `-${appSessionId.slice(0, 6)}`.toLowerCase();
    if (suffix.length > 1 && lowered.endsWith(suffix)) {
      return true;
    }
  }
  return /-[0-9a-f]{6}$/.test(lowered);
}

/**
 * `name` with any trailing copies of this app's address suffix removed.
 *
 * A display name that went through the old launch-address builder more than once
 * carries the session's `-<id6>` two, three or four times over
 * (`a-b-edb5ea-edb5ea`). Peeling them is what lets the session-name migration
 * recover the name a row had before an older build wrote its address over it. A
 * name that does not end in *this* session's own suffix is returned unchanged,
 * so a title that merely ends in six hex-looking letters (`facade`, `decade`) is
 * left alone.
 *
 * Consumers: the session-name migration (`reclassifySelfAssignedSessionNames`).
 * It imports this through `@/modules/database/index.js`.
 */
export function stripSelfAssignedSuffix(name: string, appSessionId: string): string {
  const suffix = `-${appSessionId.slice(0, 6)}`;
  let base = name;
  while (base.length > suffix.length && base.toLowerCase().endsWith(suffix.toLowerCase())) {
    base = base.slice(0, -suffix.length);
  }
  return base;
}

/**
 * SQL expression ranking one name-source expression, for the precedence CASE.
 *
 * Anything unrecognized — including the NULL a row can still carry — ranks as
 * `derived`: a name with no recorded provenance has no better claim than one an
 * indexer inferred.
 */
function nameSourceRankSql(sourceSql: string): string {
  return `(CASE ${sourceSql} WHEN 'agent' THEN 4 WHEN 'manual' THEN 3 WHEN 'ai' THEN 2 WHEN 'self-assigned' THEN 1 ELSE 0 END)`;
}

/**
 * SQL predicate: the incoming name wins over the name already on the row.
 *
 * This is the one place the precedence `manual` > `ai` > `derived` is written
 * down; both upsert branches of `createSession` splice it into their
 * `custom_name` *and* `name_source` assignments, so a row can never take one
 * without the other (the name and its provenance are only meaningful together).
 * It is emitted as an expression rather than as a CASE returning the name
 * because the caller needs to know *that* the incoming name won, not just what
 * it is.
 *
 * Ties go to the incoming name — a later `ai` title or a later rename replaces
 * an earlier one — with a single exception: two `derived` names on an
 * app-created row keep the name the app derived from the first visible
 * message. The indexer's re-derivation (a `last-prompt`, or the history
 * fallback) is never a better name for an app session than the message the
 * user actually typed, and that is what the sidebar has always shown.
 */
function incomingNameWinsSql(parts: {
  existingNameSql: string;
  existingSourceSql: string;
  incomingNameSql: string;
  incomingSourceSql: string;
  /** `1` when the row's id was minted by the app rather than by the provider. */
  appOwnedRowSql: string;
}): string {
  const sameRank = `${nameSourceRankSql(parts.incomingSourceSql)} = ${nameSourceRankSql(parts.existingSourceSql)}`;
  return `(
    ${parts.incomingNameSql} IS NOT NULL
    AND (
      ${parts.existingNameSql} IS NULL
      OR ${nameSourceRankSql(parts.incomingSourceSql)} > ${nameSourceRankSql(parts.existingSourceSql)}
      OR (${sameRank} AND NOT (${parts.incomingSourceSql} = 'derived' AND ${parts.appOwnedRowSql}))
    )
  )`;
}

const SQLITE_UTC_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function normalizeTimestamp(value?: string): string | null {
  if (!value) return null;

  // SQLite CURRENT_TIMESTAMP is stored as UTC without a timezone suffix.
  // Normalize it here so every session reader returns canonical ISO strings
  // and the sidebar never interprets fresh rows as local-time "hours old".
  const normalizedValue = SQLITE_UTC_TIMESTAMP_REGEX.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value;

  const parsed = new Date(normalizedValue);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toISOString();
}

function normalizeSessionRow<T extends SessionRow | null | undefined>(row: T): T {
  if (!row) {
    return row;
  }

  return {
    ...row,
    created_at: normalizeTimestamp(row.created_at) ?? row.created_at,
    updated_at: normalizeTimestamp(row.updated_at) ?? row.updated_at,
  };
}

function normalizeSessionRows(rows: SessionRow[]): SessionRow[] {
  return rows.map((row) => normalizeSessionRow(row) as SessionRow);
}

function normalizeProjectPathForProvider(provider: string, projectPath: string): string {
  void provider;
  return normalizeProjectPath(projectPath);
}

/**
 * Shared body of the two project-path session reads. The archived predicate is
 * the only difference between them, so callers pass whether archived rows are
 * part of the result scope instead of repeating the query.
 */
function queryByProjectPath(projectPath: string, includeArchived: boolean, dshOwnerUserId?: number): SessionRow[] {
  const rows = getConnection()
    .prepare(
      `SELECT ${SESSION_ROW_COLUMNS}
       FROM sessions
       WHERE project_path = ?
         ${includeArchived ? '' : 'AND isArchived = 0'}
         ${dshOwnerUserId === undefined ? '' : "AND (provider != 'dsh' OR user_id = ?)"}`
    )
    .all(normalizeProjectPath(projectPath), ...(dshOwnerUserId === undefined ? [] : [dshOwnerUserId])) as SessionRow[];

  return normalizeSessionRows(rows);
}

export const sessionsDb = {
  /**
   * Runs one synchronization scan with ephemeral-project exclusion armed.
   *
   * Scoped to the scan (not to the process) so a fixture that writes a session
   * under `/tmp` directly still gets a row; only the live index's writes are
   * filtered. Nested calls share the window through a depth counter.
   */
  async runSessionIndexExclusion<T>(run: () => Promise<T> | T): Promise<T> {
    ephemeralIndexWindow.enter();
    try {
      return await run();
    } finally {
      ephemeralIndexWindow.exit();
    }
  },

  /**
   * Upserts one session row discovered on disk by a provider synchronizer.
   *
   * The given id is the provider-native session id. Rows are keyed by
   * `provider_session_id` so a session that was first created by the app
   * (with an app-allocated `session_id`) is updated in place once its
   * transcript shows up on disk, instead of producing a duplicate row.
   *
   * A name only ever moves *up* the `SessionNameSource` order here: the
   * incoming name replaces the stored one when its source outranks it (or
   * ties, outside the app-session case below), and a `manual` name is never
   * replaced by an `ai` or `derived` one. So an indexer can upgrade a session
   * from the first message to the transcript's own `ai-title`, while a name
   * the user chose survives every later rescan.
   */
  createSession(
    providerSessionId: string,
    provider: string,
    projectPath: string,
    customName?: string,
    createdAt?: string,
    updatedAt?: string,
    jsonlPath?: string | null,
    nameSource: SessionNameSource = 'derived',
    ownerUserId?: number | null,
  ): string {
    const db = getConnection();
    const createdAtValue = normalizeTimestamp(createdAt);
    const updatedAtValue = normalizeTimestamp(updatedAt);
    const normalizedProjectPath = normalizeProjectPathForProvider(provider, projectPath);

    // DSH discovery has no app-facing gateway to validate it: a row without an
    // owner would key itself by the provider id, so it must at least carry its
    // journal (an ownerless, journalless row is the ghost the clean-up deletes).
    assertDshDiscoveryCreate({ provider, providerSessionId, ownerUserId, jsonlPath });

    // A throw-away transcript (a test harness's `/tmp` or `/var/tmp` project,
    // or a `.baseline-*` worktree) must not become a project row or a sidebar
    // entry. This is the single choke point every provider's discovery scan
    // funnels through, so the exclusion cannot drift per provider. The default
    // is ON; an isolated/e2e instance opts out with
    // SESSION_INDEX_IGNORE_EPHEMERAL_PATHS=false. Returning the empty id is the
    // "nothing was indexed" answer `synchronizeFile` already types as null-ish.
    if (ephemeralIndexWindow.isActive()
      && shouldIgnoreEphemeralSessionIndex(normalizedProjectPath)) {
      return '';
    }

    // First, ensure the project path is recorded in the projects table,
    // since it's a foreign key in the sessions table.
    projectsDb.createProjectPath(normalizedProjectPath);

    const existing = db
      .prepare(
        `SELECT session_id FROM sessions
         WHERE provider_session_id = ? AND provider = ?
           ${isOwnerScopedProvider(provider) && ownerUserId !== undefined ? 'AND user_id = ?' : ''}
         LIMIT 1`
      )
      .get(...(isOwnerScopedProvider(provider) && ownerUserId !== undefined
        ? [providerSessionId, provider, ownerUserId]
        : [providerSessionId, provider])) as { session_id: string } | undefined;

    if (existing) {
      // `session_id <> provider_session_id` is NULL for a row whose provider
      // id is not recorded yet; COALESCE keeps that meaning "not app-owned",
      // which is how this branch has always read it.
      const nameWins = incomingNameWinsSql({
        existingNameSql: displayNameSql(),
        existingSourceSql: displayNameSourceSql(),
        incomingNameSql: '@incomingName',
        incomingSourceSql: '@incomingSource',
        appOwnedRowSql: 'COALESCE(session_id <> provider_session_id, 0)',
      });

      db.prepare(
        `UPDATE sessions SET
           provider = @provider,
           updated_at = COALESCE(@updatedAt, CURRENT_TIMESTAMP),
           project_path = @projectPath,
           jsonl_path = @jsonlPath,
           isArchived = CASE WHEN @updatedAt IS NULL OR julianday(@updatedAt) > julianday(updated_at) THEN 0 ELSE isArchived END,
           custom_name = CASE WHEN ${nameWins} THEN @incomingName ELSE custom_name END,
           name_source = CASE WHEN ${nameWins} THEN @incomingSource ELSE name_source END
         WHERE session_id = @sessionId`
      ).run({
        provider,
        updatedAt: updatedAtValue,
        projectPath: normalizedProjectPath,
        jsonlPath: jsonlPath ?? null,
        incomingName: customName ?? null,
        incomingSource: nameSource,
        sessionId: existing.session_id,
      });

      return existing.session_id;
    }

    // Sessions created outside the app (directly via the provider CLI) are
    // keyed by the provider-native id for both columns. The ON CONFLICT path
    // covers legacy rows that predate the provider_session_id mapping.
    // COALESCE restores the column default an explicit INSERT would overwrite with NULL.
    const conflictNameWins = incomingNameWinsSql({
      existingNameSql: displayNameSql('sessions.'),
      existingSourceSql: displayNameSourceSql('sessions.'),
      incomingNameSql: 'excluded.custom_name',
      incomingSourceSql: 'excluded.name_source',
      appOwnedRowSql: 'COALESCE(sessions.session_id <> sessions.provider_session_id, 0)',
    });

    const appSessionId = isOwnerScopedProvider(provider) && ownerUserId !== undefined && ownerUserId !== null
      ? randomUUID()
      : providerSessionId;
    db.prepare(
      `INSERT INTO sessions (session_id, provider, provider_session_id, user_id, custom_name, name_source, project_path, jsonl_path, lifecycle_mode, isArchived, created_at, updated_at)
       VALUES (@sessionId, @provider, @providerSessionId, @userId, @incomingName, @incomingSource, @projectPath, @jsonlPath, COALESCE(@lifecycleMode, 'per-run'), 0, COALESCE(@createdAt, CURRENT_TIMESTAMP), COALESCE(@updatedAt, CURRENT_TIMESTAMP))
       ON CONFLICT(session_id) DO UPDATE SET
         provider = excluded.provider,
         provider_session_id = excluded.provider_session_id,
         user_id = excluded.user_id,
         updated_at = excluded.updated_at,
         project_path = excluded.project_path,
         jsonl_path = excluded.jsonl_path,
         lifecycle_mode = CASE WHEN excluded.provider = 'dsh' THEN 'resident' ELSE sessions.lifecycle_mode END,
         isArchived = CASE WHEN @updatedAt IS NULL OR julianday(excluded.updated_at) > julianday(sessions.updated_at) THEN 0 ELSE sessions.isArchived END,
         custom_name = CASE WHEN ${conflictNameWins} THEN excluded.custom_name ELSE sessions.custom_name END,
         name_source = CASE WHEN ${conflictNameWins} THEN excluded.name_source ELSE sessions.name_source END`
    ).run({
      sessionId: appSessionId,
      provider,
      providerSessionId,
      userId: ownerUserId ?? null,
      incomingName: customName ?? null,
      incomingSource: nameSource,
      projectPath: normalizedProjectPath,
      jsonlPath: jsonlPath ?? null,
      lifecycleMode: resolveDshCreateLifecycleMode(provider, undefined),
      createdAt: createdAtValue,
      updatedAt: updatedAtValue,
    });

    return appSessionId;
  },

  /** Commits one owner's staged DSH scan atomically; every write keeps owner scope. */
  createDshSessionBatch(ownerUserId: number, discovered: readonly DshDiscoveredSessionRecord[]): string[] {
    const db = getConnection();
    return db.transaction(() => discovered.map((entry) => this.createSession(
      entry.providerSessionId,
      'dsh',
      entry.projectPath,
      entry.customName,
      entry.createdAt,
      entry.updatedAt,
      entry.jsonlPath,
      'derived',
      ownerUserId,
    )))();
  },

  /**
   * Inserts one app-allocated session row before any provider run happens.
   *
   * The session gateway uses this when the frontend starts a brand-new chat:
   * `session_id` is the stable app-facing id, while `provider_session_id`
   * stays NULL until the provider runtime announces its own id and
   * `assignProviderSessionId` records the mapping. `customName` is derived
   * from the first visible Cloudpit message by the sessions service.
   *
   * `selection` is the model/effort/permission-mode the session is being created
   * WITH, written in the same statement that mints the row. It is a parameter
   * rather than a later `setSessionModel` call because the window between the two
   * is reachable: the Live Voice entry opens a voice connection on the returned id
   * immediately, and the relayed first utterance — which carries no model of its
   * own — would then run before the selection landed. Absent fields stay NULL,
   * which is what a session with nothing stated has always been.
   *
   * `customName` — the first message the user typed — is recorded as a
   * *reading*, not as an override: it is the app's guess at what the session is
   * about, so the transcript's own title has to be able to replace it as soon
   * as the session has one. Written into `custom_name` it could not: from here
   * on that column means the user typed the name, and a sync would have to
   * treat it as a rename and leave the first message in place forever.
   */
  createAppSession(
    sessionId: string,
    provider: string,
    projectPath: string,
    customName?: string,
    selection?: SessionLaunchSelection,
    ownerUserId?: number | null,
  ): string {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPathForProvider(provider, projectPath);

    projectsDb.createProjectPath(normalizedProjectPath);

    // Every selection field defaults to NULL: a caller that states nothing leaves its reader as before.
    db.prepare(
      `INSERT INTO sessions (session_id, provider, provider_session_id, user_id, transcript_name, transcript_name_source, project_path, jsonl_path, model, model_provider_id, effort, permission_mode, mode_source, lifecycle_mode, isArchived, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, 'derived', ?, NULL, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    ).run(
      sessionId,
      provider,
      ownerUserId ?? null,
      customName ?? null,
      normalizedProjectPath,
      selection?.model ?? null,
      selection?.modelProviderId ?? null,
      selection?.effort ?? null,
      selection?.permissionMode ?? null,
      // A creation selection is a stated choice: the caller (composer or MCP
      // gateway) handed the mode in, so it is `explicit` rather than inherited.
      selection?.permissionMode ? 'explicit' : null,
      // NULL keeps the column's DB default for a caller that stated nothing.
      resolveDshCreateLifecycleMode(provider, selection?.lifecycleMode),
    );

    return sessionId;
  },

  /**
   * Inserts a session that already has its provider artifact on disk.
   *
   * Unlike `createAppSession` this writes `provider_session_id` and
   * `jsonl_path` immediately, because a fork's transcript file exists before
   * the row does — and the filesystem watcher would otherwise index it as an
   * unrelated session under its own id.
   *
   * `lifecycleMode` is copied from the source by the caller. It is a stored
   * *preference*, not a running process: this row is written with no host, and
   * the process (if the mode is `resident`) is started by the first send, not
   * here. That is why writing the column never has to consult the host manager
   * and why a fork cannot leave a process behind.
   */
  createForkedSession(input: {
    sessionId: string;
    provider: string;
    projectPath: string;
    customName: string | null;
    providerSessionId: string;
    jsonlPath: string;
    forkedFromSessionId: string;
    model: string | null;
    effort: string | null;
    /** The source's upstream-provider binding; copied so the branch resumes it. */
    modelProviderId?: string | null;
    /**
     * The agy service profile the source session was selected under. Written
     * with the row so the branch's first turn uses the same gateway route the
     * conversation it copied was running on.
     */
    serviceProfileId?: string | null;
    permissionMode: string | null;
    /**
     * Where the copied permission mode came from. A fork did not choose it for
     * itself — it branches from a conversation that was being run in that mode —
     * so the caller passes the source row's provenance, and an older caller that
     * states none gets `inherited`.
     */
    modeSource?: SessionPermissionModeSource | null;
    lifecycleMode: HostMode;
  }): string {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPathForProvider(input.provider, input.projectPath);

    assertDshProviderBinding(input);
    projectsDb.createProjectPath(normalizedProjectPath);

    // The watcher may already have created a row for the new transcript. Its
    // id is the provider-native one, which is what this row claims, so replace
    // it rather than leaving two sidebar entries for one conversation.
    db.transaction(() => {
      db.prepare('DELETE FROM sessions WHERE session_id = ? AND session_id <> ?')
        .run(input.providerSessionId, input.sessionId);
      db.prepare(
        `INSERT INTO sessions (session_id, provider, provider_session_id, custom_name, project_path, jsonl_path, model, effort, model_provider_id, service_profile_id, permission_mode, mode_source, lifecycle_mode, forked_from_session_id, isArchived, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
      ).run(
        input.sessionId,
        input.provider,
        input.providerSessionId,
        input.customName,
        normalizedProjectPath,
        input.jsonlPath,
        input.model,
        input.effort,
        input.modelProviderId ?? null,
        input.serviceProfileId ?? null,
        input.permissionMode,
        input.permissionMode ? (input.modeSource ?? 'inherited') : null,
        resolveDshCreateLifecycleMode(input.provider, input.lifecycleMode),
        input.forkedFromSessionId,
      );
    })();

    return input.sessionId;
  },

  /**
   * Records the provider-native session id for one app-allocated session.
   *
   * Kept on this surface because the watchers and synchronizers already call
   * it; the write itself — including the transaction that merges a
   * watcher-created duplicate row — lives in the sibling
   * `session-binding.db.ts`, which owns every provider-binding write. It is not
   * a blind write: it is ordinary discovery with no admitting run, so a retired
   * id or an id that would displace an existing binding is rejected.
   */
  assignProviderSessionId(sessionId: string, providerSessionId: string): ProviderSessionBindingOutcome {
    return providerSessionBindingDb.assignProviderSessionId(sessionId, providerSessionId);
  },

  /**
   * Records that a session has left a provider session behind for good.
   *
   * The transcript stays on disk, which is deliberate — the abandoned attempt
   * is recoverable — but the indexer must not offer it back, and on a session
   * discovered from disk (whose app id *is* the provider id) rediscovering it
   * would repoint the row at the conversation the user edited away from.
   *
   * It refuses to retire the thread the session currently claims: a retirement
   * record and a current binding must never coexist (that is the shape this
   * guard exists to keep out). Detach or replace the binding first; the edit
   * paths do both in one transaction through `sessionBindingService`.
   */
  markProviderSessionSuperseded(input: {
    providerSessionId: string;
    provider: string;
    sessionId: string;
    jsonlPath: string | null;
  }): void {
    const db = getConnection();
    db.transaction(() => {
      const row = db
        .prepare('SELECT provider_session_id, user_id FROM sessions WHERE session_id = ? LIMIT 1')
        .get(input.sessionId) as { provider_session_id: string | null; user_id: number | null } | undefined;

      if (row?.provider_session_id && row.provider_session_id === input.providerSessionId) {
        throw new Error(
          `Refusing to retire provider session "${input.providerSessionId}" while session `
          + `"${input.sessionId}" still claims it; detach or replace the binding first.`
        );
      }

      db.prepare(
        `INSERT INTO superseded_provider_sessions (provider_session_id, provider, session_id, jsonl_path, owner_user_id)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET
           session_id = excluded.session_id,
           jsonl_path = excluded.jsonl_path,
           created_at = CURRENT_TIMESTAMP`
      ).run(input.providerSessionId, input.provider, input.sessionId, input.jsonlPath, row?.user_id ?? null);
    })();
  },

  isProviderSessionSuperseded(providerSessionId: string, provider: string, ownerUserId?: number | null): boolean {
    const db = getConnection();
    const ownerClause = isOwnerScopedProvider(provider) ? 'AND owner_user_id = ?' : 'AND owner_user_id IS NULL';
    const row = db
      .prepare(
        `SELECT 1 AS found FROM superseded_provider_sessions
         WHERE provider_session_id = ? AND provider = ? ${ownerClause}
         LIMIT 1`
      )
      .get(...(isOwnerScopedProvider(provider)
        ? [providerSessionId, provider, ownerUserId ?? -1]
        : [providerSessionId, provider])) as { found: number } | undefined;

    return Boolean(row);
  },

  /**
   * Transcripts one session has left behind, for the caller that deletes a
   * conversation from disk.
   *
   * A conversation edited more than once has lived in more than one file, and
   * the session row only ever points at the newest.
   */
  getSupersededTranscriptPaths(sessionId: string): string[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT jsonl_path FROM superseded_provider_sessions
         WHERE session_id = ? AND jsonl_path IS NOT NULL`
      )
      .all(sessionId) as Array<{ jsonl_path: string }>;

    return rows.map((row) => row.jsonl_path);
  },

  /**
   * Forgets what a session left behind, once the session itself is gone.
   *
   * Without this the record outlives the row it was written for and keeps the
   * indexer refusing a transcript that no longer belongs to anything — a
   * conversation invisible to the app and impossible to delete through it.
   */
  clearSupersededProviderSessions(sessionId: string): void {
    const db = getConnection();
    db.prepare('DELETE FROM superseded_provider_sessions WHERE session_id = ?').run(sessionId);
  },

  /**
   * Records the model one session runs with.
   *
   * Called both when the user picks a model for the session and on every send,
   * so the row always reflects what the session last ran with and reopening it
   * restores that model instead of a catalog default.
   */
  setSessionModel(sessionId: string, model: string): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET model = ?
       WHERE session_id = ?`
    ).run(model, sessionId);
  },

  /**
   * Records the upstream provider a session's model is bound to.
   *
   * Write-once by construction, not by convention: the UPDATE only matches a
   * row whose binding is still NULL or blank, so a second call cannot move a
   * conversation to another provider behind the switch guard's back. Returns
   * whether the binding was actually written.
   *
   * The service is the one that decides WHEN a binding exists
   * (`providerModelsService.setSessionModel`), so this stays an ordinary row
   * write with no provider knowledge of its own.
   */
  setSessionModelProviderId(sessionId: string, modelProviderId: string): boolean {
    const db = getConnection();
    const result = db.prepare(
      `UPDATE sessions
       SET model_provider_id = ?
       WHERE session_id = ?
         AND (model_provider_id IS NULL OR trim(model_provider_id) = '')`
    ).run(modelProviderId, sessionId);
    return result.changes > 0;
  },

  /**
   * Records the reasoning effort one session runs with.
   *
   * `default` is stored as an explicit choice rather than NULL so reopening
   * the session does not inherit a later per-provider effort preference.
   */
  setSessionEffort(sessionId: string, effort: string): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET effort = ?
       WHERE session_id = ?`
    ).run(effort, sessionId);
  },

  /**
   * Records the permission mode one session last sent a message with, and where
   * that mode came from.
   *
   * A send is the only writer that records a mode the user picked, so the
   * default source is `explicit`. The column and the source are written
   * together because a mode without its provenance is exactly the ambiguity
   * this column exists to remove — a reader must never see one without the
   * other.
   *
   * `source` is checked against {@link SESSION_PERMISSION_MODE_SOURCES} before
   * the write, for the same reason `setSessionLifecycleMode` checks its mode:
   * the column is `TEXT`, and a typo no reader matches would silently read as
   * "no provenance stated". A source outside the vocabulary is a caller bug, so
   * it throws.
   *
   * Returns whether a row was actually updated. The send path resolves the
   * session row before it writes, so `false` means the row is not there
   * (yet), which the caller has to handle rather than lose the mode to a
   * silent no-op UPDATE.
   */
  setSessionPermissionMode(
    sessionId: string,
    permissionMode: string,
    source: SessionPermissionModeSource = 'explicit',
  ): boolean {
    if (!SESSION_PERMISSION_MODE_SOURCES.includes(source)) {
      throw new Error(
        `Unknown session permission-mode source "${source}"; expected one of ${SESSION_PERMISSION_MODE_SOURCES.join(', ')}.`,
      );
    }
    const db = getConnection();
    return db.prepare(
      `UPDATE sessions
       SET permission_mode = ?, mode_source = ?
       WHERE session_id = ?`
    ).run(permissionMode, source, sessionId).changes > 0;
  },

  /**
   * Records the resident posture a session inherits, without ever replacing a
   * mode the row already recorded.
   *
   * Called from the resident launch/restore assembly: a process opened by the
   * [Start] control or a cold restore runs under the posture every resident
   * driver pins, and a row that has never stated a mode would otherwise say
   * nothing about the mode it is actually running. `WHERE permission_mode IS
   * NULL` is what keeps this from overwriting a genuine choice — an explicit
   * `default` must stay `explicit` and keep asking.
   *
   * Returns whether the row was actually written (`false` when it already had a
   * mode, or when no row matched).
   */
  inheritSessionPermissionMode(sessionId: string, permissionMode: string): boolean {
    const db = getConnection();
    return db.prepare(
      `UPDATE sessions
       SET permission_mode = ?, mode_source = 'inherited'
       WHERE session_id = ? AND permission_mode IS NULL`
    ).run(permissionMode, sessionId).changes > 0;
  },

  /**
   * Repairs a session left in the pre-provenance `default` posture, but only
   * when the row matches every part of that description.
   *
   * A resident row whose mode was recorded before this column existed
   * (`mode_source = 'legacy'`) and that asks (`permission_mode = 'default'`) is
   * the row that reopens into per-tool approval prompts nobody chose. This is
   * the one auditable write that moves it to the resident posture; the read
   * path deliberately does not, because silently rewriting every recorded
   * `default` would break the contract that an explicit Always Ask is obeyed.
   *
   * Writing `explicit` is the honest provenance: the repair is an operator
   * decision, not an inheritance. Rows that do not match (a per-run session, an
   * `explicit`/`inherited` source, another mode) are left untouched, which is
   * what makes the call safe to repeat.
   *
   * Returns whether a row was repaired.
   */
  promoteLegacyResidentPermissionMode(sessionId: string, permissionMode: string): boolean {
    const db = getConnection();
    return db.prepare(
      `UPDATE sessions
       SET permission_mode = ?, mode_source = 'explicit'
       WHERE session_id = ?
         AND lifecycle_mode = 'resident'
         AND mode_source = 'legacy'
         AND permission_mode = 'default'`
    ).run(permissionMode, sessionId).changes > 0;
  },

  /**
   * Records the lifecycle mode one session runs under.
   *
   * `mode` is checked against {@link SESSION_LIFECYCLE_MODES} before the write,
   * because the column is `TEXT` and SQLite would happily store a typo that no
   * reader would ever match — a session silently falling back to `per-run`
   * while the app believes the user chose `resident`. A mode outside the
   * vocabulary is a caller bug, so it throws; that is a different failure from
   * "the row is not there", which is the boolean.
   *
   * The capability check — whether the session's *provider* offers this mode at
   * all — is deliberately not here. The capability matrix belongs to the
   * providers module and this repository may not import it; the caller that
   * knows the provider narrows the value first, and this is the last gate.
   *
   * Returns whether a row was actually updated, mirroring
   * {@link setSessionPermissionMode}: the caller has already resolved the
   * session, so `false` means the row went away rather than that the mode was
   * rejected.
   */
  setSessionLifecycleMode(sessionId: string, mode: string): boolean {
    if (!SESSION_LIFECYCLE_MODES.includes(mode)) {
      throw new Error(
        `Unknown session lifecycle mode "${mode}"; expected one of ${SESSION_LIFECYCLE_MODES.join(', ')}.`,
      );
    }

    const db = getConnection();
    return db.prepare(
      `UPDATE sessions
       SET lifecycle_mode = ?
       WHERE session_id = ?`
    ).run(mode, sessionId).changes > 0;
  },

  /**
   * Reads the lifecycle mode one session runs under.
   *
   * The read side of {@link setSessionLifecycleMode}, and the reason callers do
   * not have to remember that `lifecycle_mode` is optional on `SessionRow`: the
   * answer is always a mode, never a string. A row that is not there, and a
   * stored value this build does not recognize (a database written by a newer
   * one), both read as `per-run` — the behavior every session had before the
   * column existed, and the mode whose process lifetime the app can always
   * honour. Reporting an unknown mode as a distinct value would only move the
   * fallback decision to every caller.
   */
  getSessionLifecycleMode(sessionId: string): HostMode {
    const row = getConnection()
      .prepare(`SELECT lifecycle_mode FROM sessions WHERE session_id = ?`)
      .get(sessionId) as { lifecycle_mode?: string | null } | undefined;

    const mode = row?.lifecycle_mode;
    return mode && SESSION_LIFECYCLE_MODES.includes(mode) ? (mode as HostMode) : 'per-run';
  },

  /**
   * Records a name the user typed for one session.
   *
   * The row is marked `manual` in the same statement: that is what tells every
   * later provider rescan the name is not its to replace, so the two writes
   * must stay together — a name without its source is a name that can be
   * silently re-derived away.
   */
  updateSessionCustomName(sessionId: string, customName: string): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET custom_name = ?, name_source = 'manual'
       WHERE session_id = ?`
    ).run(customName, sessionId);
  },

  /**
   * Records the name a session's transcript gives it, and which rung of the
   * provider's title ladder that name came from.
   *
   * Rewritten on every sync rather than guarded by precedence, because a
   * reading is not a claim to defend but an observation: Claude revises the
   * `ai-title` as a conversation goes on and appends a `custom-title` when the
   * user renames in the CLI, so the newest reading is the only correct one —
   * even when it sits *lower* on the ladder than the one already stored. An
   * `ai-title` replaced by a `custom-title` is exactly that case, and keeping
   * the earlier, higher-ranked name would ignore the rename.
   *
   * The user's override is never touched: `custom_name` is their word, taken in
   * this app, and no transcript can revise it. A row that has one also keeps its
   * own `name_source`, so "what the user called it" and "where that came from"
   * stay a pair. The pair is written together in the other direction too: where
   * this statement clears a non-override `custom_name` it clears `name_source`
   * with it, so a provenance is never left describing a name that is no longer
   * on the row. The reading's own provenance is `transcript_name_source`, and
   * that is where the displayed name's source comes from when there is no
   * override to read.
   *
   * A name in `custom_name` whose provenance is *not* `manual` is not an
   * override, and it is cleared rather than left to shadow the reading. Such a
   * name is one an indexer wrote — the placeholder an early scan fell back to,
   * or a name written before the two columns were split — and it sits in the
   * override column only because that is where indexer-supplied names used to
   * go. Leaving it there would freeze it: the projection reads the override
   * first, so a session discovered before it had a title would show the
   * placeholder for as long as it existed, with the transcript's own name
   * sitting unread beside it. Clearing it here is not a loss — the reading
   * taking its place is the newer name for the same thing, and the row's own
   * provenance column records where that one came from.
   *
   * Returns whether a row was there to write. The caller has already created or
   * updated it, so `false` means it was removed underneath the scan.
   */
  writeTranscriptName(sessionId: string, transcriptName: string, source: SessionNameSource): boolean {
    const db = getConnection();
    // Both CASEs read the row as it was before this statement: SQLite evaluates
    // every assignment against the pre-update values, so `custom_name` below is
    // the one the previous scan left, not the one this statement is writing.
    return db.prepare(
      `UPDATE sessions SET
         transcript_name = @transcriptName,
         transcript_name_source = @source,
         custom_name = CASE
           WHEN custom_name IS NOT NULL AND COALESCE(name_source, 'derived') <> 'manual' THEN NULL
           ELSE custom_name
         END,
         name_source = CASE
           WHEN custom_name IS NOT NULL AND COALESCE(name_source, 'derived') = 'manual' THEN name_source
           ELSE NULL
         END
       WHERE session_id = @sessionId`
    ).run({ transcriptName, source, sessionId }).changes > 0;
  },

  getSessionById(sessionId: string): SessionRow | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE session_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`
      )
      .get(sessionId) as SessionRow | undefined;

    return normalizeSessionRow(row) ?? null;
  },

  /**
   * Resolves one session row through the provider-native id.
   *
   * The filesystem watcher only knows provider ids (they come from transcript
   * file names), so it uses this lookup to translate disk artifacts back to
   * the app-facing session row before broadcasting sidebar updates.
   */
  getSessionByProviderSessionId(providerSessionId: string, provider?: string, ownerUserId?: number): SessionRow | null {
    const db = getConnection();
    const filters = ['provider_session_id = ?'];
    const params: Array<string | number> = [providerSessionId];
    if (provider === undefined) filters.push("(provider != 'dsh' OR user_id IS NULL)");
    if (provider !== undefined) {
      filters.push('provider = ?');
      params.push(provider);
    }
    if (provider !== undefined && isOwnerScopedProvider(provider)) {
      filters.push('user_id = ?');
      params.push(ownerUserId ?? -1);
    }
    const row = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE ${filters.join(' AND ')}
         ORDER BY updated_at DESC
         LIMIT 1`
      )
      .get(...params) as SessionRow | undefined;

    return normalizeSessionRow(row) ?? null;
  },

  /**
   * Finds the newest app-created session for a project that is still waiting
   * for its provider-native id to be recorded.
   *
   * Primary intention: OpenCode can expose a new session in its shared
   * `opencode.db` before the websocket runtime reports that same provider id
   * back to our app. At that moment the sidebar already has an optimistic
   * app-owned session row, but the watcher only knows the provider-native id.
   *
   * Without this lookup, the synchronizer would insert a second row keyed by
   * the provider id, then `assignProviderSessionId()` would merge it a moment
   * later. That eventually self-heals, but on slow networks the user can still
   * briefly see two sidebar sessions for the same conversation.
   *
   * This helper lets the synchronizer claim the pending app row first, so the
   * provider id is attached before any watcher-created row exists. The result
   * is simpler than frontend dedupe and keeps the race resolved at the source.
   */
  findLatestPendingAppSession(provider: string, projectPath: string): SessionRow | null {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPathForProvider(provider, projectPath);
    const row = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE provider = ?
           AND project_path = ?
           AND provider_session_id IS NULL
           AND isArchived = 0
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC
         LIMIT 1`
      )
      .get(provider, normalizedProjectPath) as SessionRow | undefined;

    return normalizeSessionRow(row) ?? null;
  },

  getAllSessions(): SessionRow[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE isArchived = 0`
      )
      .all() as SessionRow[];

    return normalizeSessionRows(rows);
  },

  /**
   * The stored sessions a start-up restore pass may bring back, real projects first.
   *
   * A session is restorable when it is visible (`isArchived = 0`), was stored as
   * resident (`lifecycle_mode = 'resident'` — the only persisted statement that
   * the session is meant to sit between turns), carries the provider's own id
   * for the conversation (a process cannot be launched without one), and last
   * carried activity inside the caller's window. The window and the ceiling are
   * pushed down rather than filtered by the caller so one ordered query answers
   * the whole question; `lastActiveAt` travels back as epoch milliseconds, which
   * the SQLite `julianday` arithmetic makes a plain number rather than a
   * timestamp format the caller would have to parse.
   *
   * Ordering puts a real project before an ephemeral one — `/tmp`/`os.tmpdir()`
   * test projects and `.baseline-*` worktrees (`isEphemeralProjectPath`) — then
   * `COALESCE(updated_at, created_at)` descending, `session_id` descending, as
   * the page query orders. The store applies that preference before `LIMIT`:
   * recent throw-away rows would otherwise fill the window and crowd a live
   * project's session out. Archived project rows are still not excluded here:
   * the mode belongs to the session, and the user asked to keep it.
   *
   * Consumed by `server/index.ts`'s restore wiring and by the session-hosts
   * module's restore criterion, which drives it on a temporary database.
   */
  listRestorableResidentSessions(options: { maxAgeMs: number; limit: number }): RestorableResidentSessionRow[] {
    const db = getConnection();
    db.function('resident_restore_ephemeral_path', { deterministic: true }, (value: unknown) =>
      typeof value === 'string' && isEphemeralProjectPath(value) ? 1 : 0,
    );
    const rows = db
      .prepare(
        `SELECT session_id, provider, provider_session_id, project_path,
                CAST((julianday(COALESCE(updated_at, created_at)) - 2440587.5) * 86400000.0 AS INTEGER) AS last_active_ms
         FROM sessions
         WHERE isArchived = 0
           AND lifecycle_mode = 'resident'
           AND provider_session_id IS NOT NULL
           AND julianday(COALESCE(updated_at, created_at)) >= julianday(?)
         ORDER BY resident_restore_ephemeral_path(project_path) ASC,
                  julianday(COALESCE(updated_at, created_at)) DESC,
                  session_id DESC
         LIMIT ?`
      )
      .all(toSqliteUtcTimestamp(Date.now() - options.maxAgeMs), options.limit) as {
        session_id: string;
        provider: string;
        provider_session_id: string;
        project_path: string | null;
        last_active_ms: number;
      }[];

    return rows.map((row) => ({
      appSessionId: row.session_id,
      provider: row.provider,
      providerSessionId: row.provider_session_id,
      lastActiveAt: Number(row.last_active_ms),
      projectPath: row.project_path,
    }));
  },

  /**
   * Returns one globally ordered page of visible conversations.
   *
   * Pagination happens after archived sessions and sessions belonging to an
   * archived project have been excluded. This keeps the sidebar feed complete
   * and correctly ordered across projects instead of flattening only the
   * per-project slices already loaded by the client.
   */
  getRecentSessionsPage(
    limit: number,
    offset: number,
    isHiddenByProjectFilter?: SessionNameHiddenByFilterJson,
    dshOwnerUserId?: number,
  ): RecentSessionsPage {
    const db = getConnection();
    if (isHiddenByProjectFilter) {
      db.function('session_hidden_by_project_filter', { deterministic: true }, (name: unknown, filterJson: unknown) =>
        typeof filterJson === 'string' && isHiddenByProjectFilter(typeof name === 'string' ? name : '', filterJson) ? 1 : 0,
      );
    }
    // Sessions matching their own project's hide rules are excluded, so total stays consistent with the page.
    const visibilityClause = `
      sessions.isArchived = 0
      AND (projects.isArchived IS NULL OR projects.isArchived = 0)
      AND COALESCE(projects.hidden_by_user, 0) = 0
      ${isHiddenByProjectFilter
        ? "AND session_hidden_by_project_filter(COALESCE(sessions.custom_name, sessions.transcript_name, ''), projects.session_filter) = 0"
        : ''}
      ${dshOwnerUserId === undefined ? '' : "AND (sessions.provider != 'dsh' OR sessions.user_id = ?)"}
    `;
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS_QUALIFIED}
         FROM sessions
         LEFT JOIN projects ON projects.project_path = sessions.project_path
         WHERE ${visibilityClause}
         ORDER BY julianday(COALESCE(sessions.updated_at, sessions.created_at)) DESC,
                  sessions.session_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...(dshOwnerUserId === undefined ? [limit, offset] : [dshOwnerUserId, limit, offset])) as SessionRow[];
    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sessions
         LEFT JOIN projects ON projects.project_path = sessions.project_path
         WHERE ${visibilityClause}`
      )
      .get(...(dshOwnerUserId === undefined ? [] : [dshOwnerUserId])) as { count: number } | undefined;

    return {
      sessions: normalizeSessionRows(rows),
      total: Number(countRow?.count ?? 0),
    };
  },

  /**
   * Session-row census per project path, including archived rows.
   *
   * The cleanup summary asks "how many sessions does each of 1,285 projects
   * hold"; one GROUP BY answers it without a query per project.
   */
  countSessionsGroupedByProjectPath(): Record<string, number> {
    const rows = getConnection()
      .prepare('SELECT project_path, COUNT(*) AS count FROM sessions GROUP BY project_path')
      .all() as Array<{ project_path: string | null; count: number }>;
    const counts: Record<string, number> = {};
    for (const row of rows) {
      if (typeof row.project_path === 'string') counts[row.project_path] = Number(row.count);
    }
    return counts;
  },

  /**
   * Every active session id matching the Conversations facets, in feed order.
   *
   * The cleanup center's "select all matching" must not mean "the 40 rows the
   * browser already loaded": the selection token is built from this query, so
   * the action covers the whole facet. The same hidden-project rule as the
   * feed applies — a user-hidden project contributes no conversations.
   */
  listSessionIdsForFacets(
    filters: {
      untitled?: boolean;
      ephemeralProjects?: boolean;
      olderThanDays?: number;
      provider?: string | null;
      projectId?: string | null;
    },
    dshOwnerUserId?: number,
  ): string[] {
    const db = getConnection();
    db.function('session_project_is_ephemeral', { deterministic: true }, (value: unknown) =>
      typeof value === 'string' && isEphemeralProjectPath(value) ? 1 : 0,
    );
    const conditions = [
      'sessions.isArchived = 0',
      '(projects.isArchived IS NULL OR projects.isArchived = 0)',
      'COALESCE(projects.hidden_by_user, 0) = 0',
    ];
    const params: Array<string | number> = [];
    if (filters.untitled) {
      conditions.push("TRIM(COALESCE(sessions.custom_name, sessions.transcript_name, '')) = ''");
    }
    if (filters.ephemeralProjects) {
      conditions.push('session_project_is_ephemeral(sessions.project_path) = 1');
    }
    if (typeof filters.olderThanDays === 'number' && Number.isFinite(filters.olderThanDays)) {
      conditions.push('julianday(COALESCE(sessions.updated_at, sessions.created_at)) < julianday(?)');
      params.push(new Date(Date.now() - filters.olderThanDays * 86_400_000).toISOString());
    }
    if (typeof filters.provider === 'string' && filters.provider.trim() !== '') {
      conditions.push('sessions.provider = ?');
      params.push(filters.provider);
    }
    if (typeof filters.projectId === 'string' && filters.projectId.trim() !== '') {
      conditions.push('projects.project_id = ?');
      params.push(filters.projectId);
    }
    if (dshOwnerUserId !== undefined) {
      conditions.push("(sessions.provider != 'dsh' OR sessions.user_id = ?)");
      params.push(dshOwnerUserId);
    }

    const rows = db.prepare(
      `SELECT sessions.session_id
       FROM sessions
       LEFT JOIN projects ON projects.project_path = sessions.project_path
       WHERE ${conditions.join(' AND ')}
       ORDER BY julianday(COALESCE(sessions.updated_at, sessions.created_at)) DESC,
                sessions.session_id DESC`,
    ).all(...params) as Array<{ session_id: string }>;

    return rows.map((row) => row.session_id);
  },

  /**
   * Archived rows are intentionally queried separately so the caller can render
   * them in a dedicated view without reintroducing them into active session lists.
   */
  getArchivedSessions(dshOwnerUserId?: number): SessionRow[] {
    const db = getConnection();
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE isArchived = 1
         ${dshOwnerUserId === undefined ? '' : "AND (provider != 'dsh' OR user_id = ?)"}
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC`
      )
      .all(...(dshOwnerUserId === undefined ? [] : [dshOwnerUserId])) as SessionRow[];

    return normalizeSessionRows(rows);
  },

  /**
   * One ascending keyset page of sessions whose last activity is newer than
   * `after`, oldest first, plus whether the source has more rows past the page.
   *
   * The incremental reader the MCP `changes` tool (AC-335 / AC-347) pulls from:
   * instead of re-listing the whole feed between two calls, it asks only for the
   * rows the watcher has touched since the position a previous call returned.
   *
   * This is a KEYSET page, not a `DESC … LIMIT` page. The old shape returned the
   * NEWEST `limit` rows, so a window holding more than `limit` rows silently
   * dropped its OLDEST ones — and when the window held exactly `limit` rows the
   * caller could not even tell it had been cut. Ascending order plus the
   * `(instant, session_id)` tie-break makes the position a total order the next
   * call can resume from, so no row is unreachable:
   *
   *  - `after.sessionId === null` — every row strictly newer than `after.atIso`
   *    (the shape a cursor that carries only a watermark, i.e. a v1 cursor, or a
   *    plain `since`, expresses).
   *  - `after.sessionId !== null` — every row strictly after the pair
   *    `(after.atIso, after.sessionId)` in ascending order, so rows sharing one
   *    `updated_at` continue across the boundary by id instead of by time.
   *
   * `hasMore` is read from the row past the page (the query asks for `limit + 1`
   * and reports whether it came back), so "the source has more" is a fact about
   * the database, never a guess from `rows.length === limit`.
   *
   * `projectPaths` is applied in the SQL `WHERE` (or `null` for the whole
   * workspace), never after the LIMIT: a single project's page must be built
   * from that project's rows, not from whatever rows happened to be newest.
   *
   * `updated_at` is written in two shapes — SQLite's `CURRENT_TIMESTAMP` (a
   * space separator, UTC) and an explicit ISO string — so a plain string compare
   * would order and filter them wrongly. Both the predicate and the ORDER BY go
   * through `julianday`, exactly as the previous reader and `getRecentSessionsPage`
   * do, so the two formats are compared as instants. Rows come back through
   * {@link normalizeSessionRows}, so a caller that needs epoch milliseconds
   * parses the canonical ISO it gets.
   */
  getSessionsUpdatedSinceKeyset(
    after: { atIso: string; sessionId: string | null },
    projectPaths: string[] | null,
    limit: number,
    dshOwnerUserId?: number,
  ): { rows: SessionRow[]; hasMore: boolean } {
    const db = getConnection();
    const instant = 'julianday(COALESCE(updated_at, created_at))';
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (projectPaths !== null) {
      // A scope that names no project matches no row; `IN ()` is not valid SQL.
      if (projectPaths.length === 0) {
        return { rows: [], hasMore: false };
      }
      conditions.push(`project_path IN (${projectPaths.map(() => '?').join(', ')})`);
      params.push(...projectPaths);
    }

    if (dshOwnerUserId !== undefined) {
      conditions.push("(provider != 'dsh' OR user_id = ?)");
      params.push(dshOwnerUserId);
    }

    if (after.sessionId === null) {
      conditions.push(`${instant} > julianday(?)`);
      params.push(after.atIso);
    } else {
      conditions.push(`(${instant} > julianday(?) OR (${instant} = julianday(?) AND session_id > ?))`);
      params.push(after.atIso, after.atIso, after.sessionId);
    }

    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE ${conditions.join(' AND ')}
         ORDER BY ${instant} ASC, session_id ASC
         LIMIT ?`
      )
      .all(...params, limit + 1) as SessionRow[];

    const hasMore = rows.length > limit;
    return { rows: normalizeSessionRows(hasMore ? rows.slice(0, limit) : rows), hasMore };
  },

  getSessionsByProjectPath(projectPath: string): SessionRow[] {
    return queryByProjectPath(projectPath, false);
  },

  /**
   * Permanent project deletion must see every session row for the path,
   * including archived ones, so their transcript files can be cleaned up.
   */
  getSessionsByProjectPathIncludingArchived(projectPath: string, dshOwnerUserId?: number): SessionRow[] {
    return queryByProjectPath(projectPath, true, dshOwnerUserId);
  },

  getSessionsByProjectPathPage(
    projectPath: string,
    limit: number,
    offset: number,
    visibility?: SessionNameVisibility,
    dshOwnerUserId?: number,
  ): SessionRow[] {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const nameClause = buildNameVisibilityClause(db, visibility);
    const ownerClause = dshOwnerUserId === undefined ? '' : "AND (provider != 'dsh' OR user_id = ?)";
    const rows = db
      .prepare(
        `SELECT ${SESSION_ROW_COLUMNS}
         FROM sessions
         WHERE project_path = ?
           AND isArchived = 0
           ${nameClause.clause}
           ${ownerClause}
         ORDER BY datetime(COALESCE(updated_at, created_at)) DESC, session_id DESC
         LIMIT ? OFFSET ?`
      )
      .all(normalizedProjectPath, ...nameClause.params, ...(dshOwnerUserId === undefined ? [] : [dshOwnerUserId]), limit, offset) as SessionRow[];

    return normalizeSessionRows(rows);
  },

  countSessionsByProjectPath(projectPath: string, visibility?: SessionNameVisibility, dshOwnerUserId?: number): number {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const nameClause = buildNameVisibilityClause(db, visibility);
    const ownerClause = dshOwnerUserId === undefined ? '' : "AND (provider != 'dsh' OR user_id = ?)";
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sessions
         WHERE project_path = ?
           AND isArchived = 0
           ${nameClause.clause}
           ${ownerClause}`
      )
      .get(normalizedProjectPath, ...nameClause.params, ...(dshOwnerUserId === undefined ? [] : [dshOwnerUserId])) as { count: number } | undefined;

    return Number(row?.count ?? 0);
  },

  /** Counts the non-archived sessions the given visibility rule actually excludes (matched and not kept). */
  countHiddenSessionsByProjectPath(projectPath: string, visibility: SessionNameVisibility, dshOwnerUserId?: number): number {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    const nameClause = buildNameVisibilityClause(db, visibility, true);
    const ownerClause = dshOwnerUserId === undefined ? '' : "AND (provider != 'dsh' OR user_id = ?)";
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sessions
         WHERE project_path = ?
           AND isArchived = 0
           ${nameClause.clause}
           ${ownerClause}`
      )
      .get(normalizedProjectPath, ...nameClause.params, ...(dshOwnerUserId === undefined ? [] : [dshOwnerUserId])) as { count: number } | undefined;

    return Number(row?.count ?? 0);
  },

  deleteSessionsByProjectPath(projectPath: string): void {
    const db = getConnection();
    const normalizedProjectPath = normalizeProjectPath(projectPath);
    db.prepare(`DELETE FROM sessions WHERE project_path = ?`).run(normalizedProjectPath);
  },

  getSessionName(sessionId: string, provider: string): string | null {
    const db = getConnection();
    const row = db
      .prepare(
        `SELECT custom_name
         FROM sessions
         WHERE session_id = ? AND provider = ?`
      )
      .get(sessionId, provider) as { custom_name: string | null } | undefined;

    return row?.custom_name ?? null;
  },

  /**
   * Soft-delete and restore both use the same flag update so callers keep the
   * row, metadata, and file path intact while toggling visibility.
   */
  updateSessionIsArchived(sessionId: string, isArchived: boolean): void {
    const db = getConnection();
    db.prepare(
      `UPDATE sessions
       SET isArchived = ?
       WHERE session_id = ?`
    ).run(isArchived ? 1 : 0, sessionId);
  },

  deleteSessionById(sessionId: string): boolean {
    const db = getConnection();
    return db.prepare('DELETE FROM sessions WHERE session_id = ?').run(sessionId).changes > 0;
  },

  /** Used by the OpenCode synchronizer to remove indexed child sessions by their native id. */
  deleteSessionByProviderSessionId(providerSessionId: string, provider: string): boolean {
    const db = getConnection();
    return db
      .prepare('DELETE FROM sessions WHERE provider_session_id = ? AND provider = ?')
      .run(providerSessionId, provider).changes > 0;
  },

  /**
   * Lists every indexed session that claims a transcript file on disk.
   *
   * Only rows with a `jsonl_path` are returned, which deliberately excludes
   * app-created sessions still waiting for their first provider write and
   * OpenCode rows (whose transcripts all live inside one shared sqlite file).
   * Used by the session synchronizer to find rows whose transcript has been
   * deleted underneath the index, and by a provider's one-time activity
   * backfill to find the rows it must re-derive. Pass `provider` to restrict
   * the result to one provider's transcripts.
   */
  getSessionsWithTranscriptPath(provider?: string): Array<{ session_id: string; jsonl_path: string; provider: string }> {
    const db = getConnection();
    return db
      .prepare(
        `SELECT session_id, jsonl_path, provider
         FROM sessions
         WHERE jsonl_path IS NOT NULL AND jsonl_path <> ''
           AND (@provider IS NULL OR provider = @provider)`
      )
      .all({ provider: provider ?? null }) as Array<{ session_id: string; jsonl_path: string; provider: string }>;
  },

  /**
   * Rewrites one session's `updated_at`, leaving every other column alone.
   *
   * `createSession` is the wrong tool for a correction that changes only the
   * timestamp: it re-runs project registration and the name-precedence rules,
   * which is work — and risk — a timestamp fix does not need. Callers that
   * re-derive activity from a transcript's content use this so a stale
   * `updated_at` can be repaired without touching the row's name, archive flag,
   * or transcript path.
   *
   * Returns true only when a row was actually changed, so a caller reporting
   * how many rows it repaired reports real corrections rather than rows
   * visited. Returns false without writing when the value is not a parseable
   * timestamp: a NULL `updated_at` would silently reorder the sidebar, which is
   * worse than leaving the stale reading in place.
   */
  updateSessionUpdatedAt(sessionId: string, updatedAt: string): boolean {
    const normalized = normalizeTimestamp(updatedAt);
    if (!normalized) {
      return false;
    }

    const db = getConnection();
    return db.prepare(
      `UPDATE sessions
       SET updated_at = @updatedAt
       WHERE session_id = @sessionId AND updated_at IS NOT @updatedAt`
    ).run({ updatedAt: normalized, sessionId }).changes > 0;
  },
};
