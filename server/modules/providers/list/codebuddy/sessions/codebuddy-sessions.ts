import fsSync from 'node:fs';
import readline from 'node:readline';
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { projectSupersededTranscriptRows, sessionTurnSupersessionsDb, sessionsDb } from '@/modules/database/index.js';
import {
  isCodebuddyTeammateTranscript,
  parseCodebuddyTeammateMessage,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-team-protocol.js';
import {
  requestCodebuddyConversationRewind,
  truncateCodebuddyTranscriptAtUserMessage,
  type CodebuddyRewindLaunch,
  type CodebuddyRewindTransport,
} from '@/modules/providers/list/codebuddy/sessions/codebuddy-rewind.service.js';
import type { IProviderSessionSynchronizer, IProviderSessions } from '@/shared/interfaces.js';
import { prepareTranscriptMessages } from '@/shared/message-unification.js';
import type {
  AnyRecord,
  FetchHistoryOptions,
  FetchHistoryResult,
  NormalizedMessage,
  ProviderTranscriptMessage,
  TurnInterruptedReading,
} from '@/shared/types.js';
import {
  AppError,
  createNormalizedMessage,
  normalizeSessionName,
  readFileTimestamps,
  readObjectRecord,
  readOptionalString,
  sliceTailPage,
} from '@/shared/utils.js';
/**
 * CodeBuddy transcript + history, measured in proposal §4.
 *
 * Layout: `~/.codebuddy/projects/<slug>/<sessionId>.jsonl`, where
 * `<slug>` is the absolute cwd with `/` replaced by `-` **and the leading `-`
 * stripped** (`/tmp/cbperm` → `tmp-cbperm`). Each session may also own a
 * `<sessionId>/tool-results/` side directory, and the slug directory may hold
 * an auto-memory `memory/` tree (§4.3). Neither is a conversation row.
 *
 * The 11 measured row types are pinned below. `ai-title` is the ONLY session
 * title source; `memory/` and `tool-results/` must never be indexed as sessions.
 */
export const CODEBUDDY_TRANSCRIPT_ROW_TYPES = [
  'session-meta',
  'message',
  'file-history-snapshot',
  'ai-title',
  'reasoning',
  'model-usage',
  'summary',
  'function_call',
  'function_call_result',
  'context-usage',
  'turn-metrics',
] as const;

const ROW_TYPE_SET: readonly string[] = CODEBUDDY_TRANSCRIPT_ROW_TYPES;

/** Directories that hold agent artifacts, not session transcripts. */
export const CODEBUDDY_EXCLUDED_ARTIFACT_DIRECTORIES = ['memory', 'tool-results'] as const;

export const isCodebuddyArtifactDirectory = (name: string): boolean =>
  (CODEBUDDY_EXCLUDED_ARTIFACT_DIRECTORIES as readonly string[]).includes(name);

/** Absolute `projects/` root for a CodeBuddy home. */
export const resolveCodebuddyProjectsRoot = (homeDir: string = os.homedir()): string =>
  path.join(homeDir, '.codebuddy', 'projects');

/**
 * The measured slug rule: replace the path separator with `-`, then strip the
 * leading `-`. `/tmp/cbperm` → `tmp-cbperm`.
 */
export const codebuddyProjectSlug = (cwd: string): string =>
  cwd
    .trim()
    .replace(/\\/g, '/')
    .replace(/\//g, '-')
    .replace(/^-+/, '');

/**
 * Normalizes an already-slugged value (for example, a directory name read from
 * `projects/`), stripping the leading hyphen the path conversion leaves. This
 * is the same tail of {@link codebuddyProjectSlug}, applied without a cwd.
 */
export const normalizeCodebuddyProjectSlug = (slug: string): string =>
  slug.trim().replace(/^-+/, '');

export const resolveCodebuddyTranscriptPath = (
  projectsRoot: string,
  cwd: string,
  sessionId: string,
): string => path.join(projectsRoot, codebuddyProjectSlug(cwd), `${sessionId}.jsonl`);

export const isCodebuddyTranscriptRow = (row: AnyRecord): boolean =>
  typeof row.type === 'string' && ROW_TYPE_SET.includes(row.type);

const normalizeTimestamp = (value: unknown): string | null => {
  if (typeof value === 'string' && value.trim()) {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  return null;
};

/**
 * The prose of a `message` row's content blocks.
 *
 * Measured: a user message stores `content:[{type:"input_text",text}]` (the
 * user side is `input_text`, not `text`); an assistant message uses `text`
 * blocks. Both are read, and non-text blocks are ignored.
 */
const textFromContent = (content: unknown): string => {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }

  const parts: string[] = [];
  for (const block of content) {
    const record = readObjectRecord(block);
    if (!record) {
      continue;
    }
    const type = readOptionalString(record.type);
    const text = readOptionalString(record.text);
    if (text && (type === 'text' || type === 'input_text' || type === 'output_text' || !type)) {
      parts.push(text);
    }
  }
  return parts.join('\n');
};

/**
 * The single-row prose reader behind `IProviderSessions.readTranscriptMessage`.
 *
 * Only `message` rows carry conversation prose. Reasoning, tool calls/results,
 * metadata, usage and file snapshots are not prose.
 */
export const readCodebuddyTranscriptMessage = (row: unknown): ProviderTranscriptMessage | null => {
  const record = readObjectRecord(row);
  if (!record || record.type !== 'message') {
    return null;
  }
  const role = record.role === 'user' ? 'user' : record.role === 'assistant' ? 'assistant' : null;
  if (!role) {
    return null;
  }
  const text = textFromContent(record.content);
  if (!text.trim()) {
    return null;
  }
  return {
    role,
    text,
    timestamp: normalizeTimestamp(record.timestamp),
  };
};

/** The session title: `ai-title` first, then the initial `summary` as fallback. */
export const readCodebuddySessionTitle = (rows: AnyRecord[]): string | null => {
  for (const row of rows) {
    if (row.type === 'ai-title') {
      const title = readOptionalString(row.aiTitle);
      if (title) {
        return title.trim();
      }
    }
  }
  for (const row of rows) {
    if (row.type === 'summary') {
      const summary = readOptionalString(row.summary);
      if (summary) {
        return summary.trim();
      }
    }
  }
  return null;
};

/** The working directory a transcript row records, used to recover the project. */
export const readCodebuddySessionCwd = (rows: AnyRecord[]): string | null => {
  for (const row of rows) {
    const cwd = readOptionalString(row.cwd);
    if (cwd) {
      return cwd;
    }
  }
  return null;
};

/**
 * The durable shape of a turn CodeBuddy aborted without a tool call.
 *
 * Measured on a real transcript (2026-12-13): an aborted turn is NOT an
 * unpaired `function_call`; it is one `message` row with `role:"assistant"`,
 * `status:"incomplete"`, `providerData.skipRun:true` and
 * `providerData.error.message:"Interrupted by user"`. The row's text is that
 * sentence, so normalizing it as ordinary assistant prose paints an unfinished
 * turn as a normal answer — the reading hole this predicate closes.
 */
const isCodebuddyIncompleteAssistantTurn = (row: AnyRecord): boolean => {
  if (row.type !== 'message' || row.role !== 'assistant' || row.status !== 'incomplete') {
    return false;
  }
  const providerData = readObjectRecord(row.providerData) ?? {};
  if (providerData.skipRun === true) {
    return true;
  }
  const error = readObjectRecord(providerData.error) ?? {};
  return readOptionalString(error.message) === 'Interrupted by user';
};

const isCodebuddyUserMessageRow = (row: AnyRecord | undefined): boolean =>
  Boolean(row && row.type === 'message' && row.role === 'user');

/**
 * The assistant row each turn may be forked from: its LAST text answer.
 *
 * A turn is the rows between two user messages. A turn can hold several
 * assistant text rows — mid-turn narration before a tool call, then the final
 * reply — so only the last one is the branch point; anchoring narration would
 * offer "fork from here" beside a sentence the turn continued past. A turn that
 * ends in the measured `status:"incomplete"` abort marker produced no answer at
 * all, so it yields no anchor (the marker itself is a terminal reading, not
 * prose to branch from).
 *
 * While the session is `running` the final turn's answer is still arriving, so
 * its anchor is withheld — only that window; once idle it is written again.
 * Completed turns keep their anchors in both readings.
 */
export function collectCodebuddyForkAnchorIds(rows: AnyRecord[], running: boolean): Set<string> {
  const turnAnchors: Array<string | null> = [];
  let openTurn = false;
  let current: { id: string | null; incomplete: boolean } = { id: null, incomplete: false };

  const closeTurn = (): void => {
    if (openTurn) {
      turnAnchors.push(current.id && !current.incomplete ? current.id : null);
    }
  };

  for (const row of rows) {
    if (isCodebuddyUserMessageRow(row)) {
      closeTurn();
      openTurn = true;
      current = { id: null, incomplete: false };
      continue;
    }
    if (!openTurn || row.type !== 'message' || row.role !== 'assistant') {
      continue;
    }
    if (!readCodebuddyTranscriptMessage(row)) {
      continue;
    }
    current = {
      id: readOptionalString(row.id) ?? null,
      incomplete: isCodebuddyIncompleteAssistantTurn(row),
    };
  }
  closeTurn();

  const anchors = new Set<string>();
  const lastTurnIndex = turnAnchors.length - 1;
  turnAnchors.forEach((id, index) => {
    if (!id || (running && index === lastTurnIndex)) {
      return;
    }
    anchors.add(id);
  });
  return anchors;
}

type CodebuddyEditAnchor = { id: string; content: string };

/**
 * The user prompt an interrupted row should be edited from.
 *
 * Walks the row's `parentId` chain — the previous-row link the transcript
 * writes — to the nearest `role:"user"` message. The chain crosses reasoning
 * and tool rows, so only a user message stops the walk. A transcript without a
 * usable chain (an older file, a hand-written fixture) falls back to the
 * nearest user row before this one in file order, so the address still exists.
 */
export const resolveCodebuddyInterruptedEditAnchor = (
  row: AnyRecord,
  rows: readonly AnyRecord[] | undefined,
): CodebuddyEditAnchor | null => {
  const anchorFrom = (candidate: AnyRecord | undefined): CodebuddyEditAnchor | null => {
    const id = readOptionalString(candidate?.id);
    return id ? { id, content: textFromContent(candidate?.content) } : null;
  };
  if (!rows || rows.length === 0) {
    return null;
  }

  const byId = new Map<string, AnyRecord>();
  for (const candidate of rows) {
    const id = readOptionalString(candidate.id);
    if (id) {
      byId.set(id, candidate);
    }
  }

  let parentId = readOptionalString(row.parentId) ?? null;
  const visited = new Set<string>();
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) {
      break;
    }
    if (isCodebuddyUserMessageRow(parent)) {
      return anchorFrom(parent);
    }
    parentId = readOptionalString(parent.parentId) ?? null;
  }

  const index = rows.indexOf(row);
  const start = index >= 0 ? index : rows.length;
  for (let cursor = start - 1; cursor >= 0; cursor -= 1) {
    if (isCodebuddyUserMessageRow(rows[cursor])) {
      return anchorFrom(rows[cursor]);
    }
  }
  return null;
};

/** The rows a single normalization pass may consult to resolve an edit anchor. */
export type CodebuddyTranscriptRowContext = {
  /**
   * The transcript's rows, in file order. An interrupted assistant row is
   * addressed for editing by walking its `parentId` chain to the nearest user
   * prompt; without the rows (a single-row `normalizeMessage` call) the marker
   * carries no `editAnchorId`.
   */
  rows?: readonly AnyRecord[];
};

/**
 * Parses one transcript into the normalized message list.
 *
 * `function_call.arguments` is a JSON STRING (measured), so it is parsed before
 * it becomes a `tool_use` input. A `function_call_result` becomes a
 * `tool_result`; the whole-file path attaches it to its call by `callId`.
 */
export const normalizeCodebuddyTranscriptRow = (
  row: AnyRecord,
  sessionId: string | null,
  context: CodebuddyTranscriptRowContext = {},
): NormalizedMessage[] => {
  const timestamp = normalizeTimestamp(row.timestamp) ?? new Date().toISOString();
  const provider = 'codebuddy' as const;

  if (row.type === 'message') {
    const prose = readCodebuddyTranscriptMessage(row);
    if (!prose) {
      return [];
    }
    // An aborted turn is a terminal marker, not an answer. The anchor is the
    // user prompt the aborted reply belonged to, resolved from the row's own
    // `parentId` chain so the client never has to guess it.
    if (isCodebuddyIncompleteAssistantTurn(row)) {
      const anchor = resolveCodebuddyInterruptedEditAnchor(row, context.rows);
      return [createNormalizedMessage({
        id: readOptionalString(row.id) ?? undefined,
        sessionId: sessionId ?? '',
        timestamp,
        provider,
        kind: 'text',
        role: 'assistant',
        content: prose.text,
        interrupted: true,
        interruptedBy: 'user',
        ...(anchor ? { editAnchorId: anchor.id, editAnchorContent: anchor.content } : {}),
      })];
    }
    // A user row's own id is the edit/fork address ("replace this message and
    // everything after it"). Assistant rows carry no anchor: an edit is always
    // addressed from the prompt that produced the turn.
    const anchorId = prose.role === 'user' ? readOptionalString(row.id) ?? undefined : undefined;
    // A teammate's message is persisted as a `user` row wrapping the same
    // `<teammate-message>` envelope the live frame carries. Parsing it here is
    // what keeps a reload from repainting the worker as the reader's own turn.
    const teammate = prose.role === 'user'
      ? parseCodebuddyTeammateMessage(prose.text)
      : null;
    return [createNormalizedMessage({
      id: readOptionalString(row.id) ?? undefined,
      ...(anchorId ? { transcriptAnchorId: anchorId } : {}),
      sessionId: sessionId ?? '',
      timestamp,
      provider,
      kind: 'text',
      role: prose.role,
      content: teammate?.content ?? prose.text,
      ...(teammate
        ? {
            origin: { trigger: 'cross-session', sender: teammate.from },
            teammateFrom: teammate.from,
            ...(teammate.summary ? { teammateSummary: teammate.summary } : {}),
          }
        : {}),
    })];
  }

  if (row.type === 'reasoning') {
    const rawContent = Array.isArray(row.rawContent) ? row.rawContent : [];
    const thinking = rawContent
      .map((block) => readOptionalString(readObjectRecord(block)?.text) ?? '')
      .filter(Boolean)
      .join('\n');
    if (!thinking.trim()) {
      return [];
    }
    return [createNormalizedMessage({
      sessionId: sessionId ?? '',
      timestamp,
      provider,
      kind: 'thinking',
      content: thinking,
    })];
  }

  if (row.type === 'function_call') {
    const callId = readOptionalString(row.callId);
    if (!callId) {
      return [];
    }
    let toolInput: unknown = undefined;
    const rawArguments = readOptionalString(row.arguments);
    if (rawArguments) {
      try {
        toolInput = JSON.parse(rawArguments);
      } catch {
        toolInput = rawArguments;
      }
    }
    // The transcript row carries the SAME `callId` the live ACP frame carries
    // (`toolCallId`), so the persisted row must be addressed by it verbatim:
    // `codebuddy-acp-normalize.ts` mints `id: toolCallId` for a live tool row,
    // and the client's merge drops a live row only when its id is exactly a
    // server row's id. A minted `tool_use_<uuid>` made the two never meet,
    // which is why one call drew twice between history fetches. `callId` is
    // written once per call in the JSONL, so this id is stable across pages and
    // fetches, and it cannot collide with prose rows (their ids are the
    // edit/fork anchors, e.g. `m-1`).
    return [createNormalizedMessage({
      id: callId,
      sessionId: sessionId ?? '',
      timestamp,
      provider,
      kind: 'tool_use',
      toolId: callId,
      toolName: readOptionalString(row.name) ?? 'unknown',
      toolInput,
    })];
  }

  if (row.type === 'function_call_result') {
    const callId = readOptionalString(row.callId);
    if (!callId) {
      return [];
    }
    const providerData = readObjectRecord(row.providerData) ?? {};
    const toolResult = readObjectRecord(providerData.toolResult) ?? {};
    const output = readObjectRecord(row.output) ?? {};
    const content = readOptionalString(toolResult.content)
      ?? readOptionalString(output.text)
      ?? '';
    const rawResponse = readObjectRecord(toolResult.rawResponse) ?? {};
    const isError = row.status === 'incomplete'
      || rawResponse.sandboxDenied === true
      || (typeof rawResponse.exitCode === 'number' && rawResponse.exitCode !== 0);
    // The result is derived from the same `callId` but MUST NOT take the call's
    // own id: the result row is the same tool call's terminal half, and giving
    // both halves one id folds them into one row and loses the `Output`
    // (the criterion's pairing). The `:result` suffix keeps the id a stable
    // function of `callId` — cross-page identical — while staying distinct from
    // the call row and outside the prose/anchor id namespace. The history pass
    // attaches this row onto the call by `toolId` and drops the standalone row,
    // so the suffix never reaches the transcript.
    return [createNormalizedMessage({
      id: `${callId}:result`,
      sessionId: sessionId ?? '',
      timestamp,
      provider,
      kind: 'tool_result',
      toolId: callId,
      toolName: readOptionalString(row.name) ?? undefined,
      content,
      isError,
    })];
  }

  return [];
};

/** Reads every transcript row in one file (non-row junk is skipped). */
export const readCodebuddyTranscriptRows = async (filePath: string): Promise<AnyRecord[]> => {
  const content = await readFile(filePath, 'utf8');
  const rows: AnyRecord[] = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as unknown;
      const record = readObjectRecord(parsed);
      if (record && isCodebuddyTranscriptRow(record)) {
        rows.push(record);
      }
    } catch {
      // A partially written line is skipped, not fatal.
    }
  }
  return rows;
};

export type CodebuddyDiscoveredTranscript = {
  slug: string;
  sessionId: string;
  filePath: string;
};

/**
 * Lists the session transcripts under a projects root.
 *
 * Only `<slug>/<sessionId>.jsonl` FILES are sessions. `memory/` and
 * `tool-results/` directories are excluded explicitly, and the scan is
 * single-level under each slug so a `<sessionId>/tool-results/*.jsonl` artifact
 * can never be mistaken for a conversation.
 */
export const listCodebuddyTranscripts = async (
  projectsRoot: string = resolveCodebuddyProjectsRoot(),
): Promise<CodebuddyDiscoveredTranscript[]> => {
  let slugEntries;
  try {
    slugEntries = await readdir(projectsRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }

  const transcripts: CodebuddyDiscoveredTranscript[] = [];
  for (const slugEntry of slugEntries) {
    if (!slugEntry.isDirectory() || isCodebuddyArtifactDirectory(slugEntry.name)) {
      continue;
    }
    const slugDirectory = path.join(projectsRoot, slugEntry.name);
    const entries = await readdir(slugDirectory, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) {
        continue;
      }
      transcripts.push({
        slug: normalizeCodebuddyProjectSlug(slugEntry.name),
        sessionId: entry.name.slice(0, -'.jsonl'.length),
        filePath: path.join(slugDirectory, entry.name),
      });
    }
  }

  return transcripts;
};

type CodebuddyTranscriptFile = {
  rows: AnyRecord[];
  title: string | null;
  cwd: string | null;
};

const readTranscriptFile = async (filePath: string): Promise<CodebuddyTranscriptFile> => {
  const rows = await readCodebuddyTranscriptRows(filePath);
  return {
    rows,
    title: readCodebuddySessionTitle(rows),
    cwd: readCodebuddySessionCwd(rows),
  };
};

/**
 * The durable marker a turn interrupted mid-tool-call leaves in its transcript.
 *
 * Same contract as the Claude reader, and for the same reason: the only trace
 * that survives the server process is the file — the assistant opened a
 * `function_call` whose `function_call_result` was never written. A *live*
 * turn has the same shape while its tool is running, so the session's own
 * running state decides; reporting a live call as interrupted would replace one
 * wrong spinner with another. Derived from the full transcript, never a page.
 *
 * Deliberately walks the WHOLE transcript, unlike the Claude reader's tail
 * check: a CodeBuddy reject/abort leaves no result row at all, and the turns
 * after it keep writing, so the abandoned call is usually not the last row. It
 * can never become paired later — a tool call's result is written by the agent
 * when the call returns — so an unpaired call anywhere is an abandoned one. The
 * newest such call is the one named.
 */
function readCodebuddyInterruptedTurn(
  messages: NormalizedMessage[],
  running: boolean,
): TurnInterruptedReading | null {
  if (running) {
    return null;
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.kind !== 'tool_use' || !message.toolId) {
      continue;
    }
    if (!message.toolResult) {
      return { toolUseId: message.toolId, reason: 'transcript-ended-mid-tool-call' };
    }
  }
  // A plain-text abort leaves no tool call at all: the marker is the
  // `status:"incomplete"` assistant row. Its `editAnchorId` is the user prompt
  // an explicit edit replaces, which is what makes the reading actionable
  // rather than merely descriptive.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.kind === 'text' && message.role === 'assistant' && message.interrupted) {
      return { editAnchorId: message.editAnchorId ?? null, reason: 'turn-ended-incomplete' };
    }
  }
  return null;
}

/**
 * Injection seam for the edit path's short-lived control process.
 *
 * The history reader needs no constructor state; this exists so a criterion can
 * point the rewind at the committed fake executable (and a throwaway HOME) the
 * same way the resident driver's transport is injected.
 */
export type CodebuddySessionsProviderOptions = {
  rewind?: {
    createTransport?: CodebuddyRewindTransport;
    launch?: Omit<CodebuddyRewindLaunch, 'args'>;
    requestTimeoutMs?: number;
  };
};

/**
 * CodeBuddy's history reader.
 *
 * `jsonl_path` (the session row's transcript) is the source, so
 * `transcriptFileBacked` is true: the shared history cache may key on its stat.
 */
export class CodebuddySessionsProvider implements IProviderSessions {
  readonly transcriptFileBacked = true;

  private readonly rewindOptions: CodebuddySessionsProviderOptions['rewind'];

  constructor(options: CodebuddySessionsProviderOptions = {}) {
    this.rewindOptions = options.rewind;
  }

  normalizeMessage(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const row = readObjectRecord(rawMessage);
    if (!row || !isCodebuddyTranscriptRow(row)) {
      return [];
    }
    return normalizeCodebuddyTranscriptRow(row, sessionId);
  }

  readTranscriptMessage(row: unknown): ProviderTranscriptMessage | null {
    return readCodebuddyTranscriptMessage(row);
  }

  async fetchHistory(
    sessionId: string,
    options: FetchHistoryOptions = {},
  ): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;

    const transcriptPath = sessionsDb.getSessionById(sessionId)?.jsonl_path;
    if (!transcriptPath) {
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }

    let rows: AnyRecord[];
    try {
      rows = (await readTranscriptFile(transcriptPath)).rows;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[CodebuddyProvider] Failed to load session ${sessionId}:`, message);
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }
    rows = projectSupersededTranscriptRows(rows, sessionTurnSupersessionsDb.listSupersededUserRowIds(sessionId));

    // The row the client's "fork from here" hands back. Only the turn's final
    // assistant text row carries it; user rows keep only their edit anchor.
    const forkAnchorIds = collectCodebuddyForkAnchorIds(rows, options.running === true);

    const messages: NormalizedMessage[] = [];
    for (const row of rows) {
      const rowMessages = normalizeCodebuddyTranscriptRow(row, sessionId, { rows });
      const anchorId = readOptionalString(row.id);
      if (anchorId && forkAnchorIds.has(anchorId)) {
        for (let index = rowMessages.length - 1; index >= 0; index -= 1) {
          const message = rowMessages[index];
          if (message.kind === 'text' && message.role === 'assistant') {
            message.forkAnchorId = anchorId;
            break;
          }
        }
      }
      messages.push(...rowMessages);
    }

    // Attach each result to its call by callId, so the shared transcript pass
    // renders it through the call instead of dropping a standalone row.
    const toolResults = new Map<string, NormalizedMessage>();
    for (const message of messages) {
      if (message.kind === 'tool_result' && message.toolId) {
        toolResults.set(message.toolId, message);
      }
    }
    for (const message of messages) {
      if (message.kind !== 'tool_use' || !message.toolId) {
        continue;
      }
      const toolResult = toolResults.get(message.toolId);
      if (toolResult) {
        message.toolResult = { content: toolResult.content, isError: toolResult.isError };
      }
    }

    const transcript = prepareTranscriptMessages(messages);
    const total = transcript.length;
    const normalizedOffset = Math.max(0, offset);
    const normalizedLimit = limit === null ? null : Math.max(0, limit);
    const { page, hasMore } = sliceTailPage(transcript, normalizedLimit, normalizedOffset);

    return {
      messages: page,
      total,
      hasMore,
      offset: normalizedOffset,
      limit: normalizedLimit,
      // The durable trace of a turn that ended mid-tool-call: a terminal page in
      // a session that is not running, whose tail opens a call with no result.
      turnInterrupted: readCodebuddyInterruptedTurn(transcript, options.running === true),
    };
  }

  /**
   * Resolves the edited user row to the rewind address.
   *
   * CodeBuddy's control plane names the row being replaced, not the row before
   * it: `{ subtype: "rewind", user_message_id }` drops that user message and
   * everything after it. `resumeThroughId` therefore carries the edited row's
   * own id, and the edit plan's `keepThroughId` is that id too.
   */
  async resolveEditAnchor(
    sessionId: string,
    anchorId: string,
  ): Promise<{ found: boolean; resumeThroughId: string | null }> {
    const transcriptPath = sessionsDb.getSessionById(sessionId)?.jsonl_path;
    if (!transcriptPath) {
      return { found: false, resumeThroughId: null };
    }

    let rows: AnyRecord[];
    try {
      rows = await readCodebuddyTranscriptRows(transcriptPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { found: false, resumeThroughId: null };
      }
      throw error;
    }

    const found = rows.some(
      (row) => row.type === 'message' && row.role === 'user' && row.id === anchorId,
    );
    return found
      ? { found: true, resumeThroughId: anchorId }
      : { found: false, resumeThroughId: null };
  }

  /**
   * Rewinds the conversation onto (and then truncates it at) `keepThroughId`.
   *
   * Two statements of the same edit are required, and both are checked:
   *
   *  1. the CodeBuddy control plane must answer `canRewind:true` AND
   *     `historyRewound:true` for `scope:"Conversation"` — a refusal is
   *     `EDIT_REWIND_FAILED` and nothing is truncated;
   *  2. the transcript file the app session actually reads must then be
   *     rewritten so the edited user message and every later row are gone.
   *
   * The control plane alone is not enough: measured 2.190.0 keeps every
   * superseded row in the JSONL and records the cut with a `resend-fork-notice`
   * plus an in-memory lane pointer, which a plain JSONL reader does not honour.
   * `truncateCodebuddyTranscriptAtUserMessage` is what makes `fetchHistory`,
   * the indexer and the next `session/load` all see the truncated history.
   */
  async rewindSession(sessionId: string, keepThroughId: string | null): Promise<void> {
    const session = sessionsDb.getSessionById(sessionId);
    const providerSessionId = session?.provider_session_id;
    const transcriptPath = session?.jsonl_path;
    if (!session || !providerSessionId || !transcriptPath) {
      throw new AppError('This session has not produced a CodeBuddy transcript yet.', {
        code: 'EDIT_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }

    // `null` means "keep nothing": for CodeBuddy that is the first user message
    // of the on-disk conversation, and truncating there empties the file.
    const userMessageId = keepThroughId ?? await this.readFirstUserMessageId(transcriptPath);

    await requestCodebuddyConversationRewind({
      sessionId: providerSessionId,
      userMessageId,
      ...(session.project_path ? { cwd: session.project_path } : {}),
      ...(this.rewindOptions?.createTransport
        ? { createTransport: this.rewindOptions.createTransport }
        : {}),
      ...(this.rewindOptions?.launch ? { launch: this.rewindOptions.launch } : {}),
      ...(this.rewindOptions?.requestTimeoutMs !== undefined
        ? { requestTimeoutMs: this.rewindOptions.requestTimeoutMs }
        : {}),
    });

    // The control process is gone by now (the request helper terminates it in a
    // finally), so this rewrite cannot be raced by a late append.
    await truncateCodebuddyTranscriptAtUserMessage(transcriptPath, userMessageId);
  }

  /** The first user row of one transcript; `null` when it holds no user turn. */
  private async readFirstUserMessageId(transcriptPath: string): Promise<string> {
    const rows = await readCodebuddyTranscriptRows(transcriptPath);
    const first = rows.find((row) => row.type === 'message' && row.role === 'user');
    const id = readOptionalString(first?.id);
    if (!id) {
      throw new AppError('This CodeBuddy conversation has no user message to rewind to.', {
        code: 'EDIT_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }
    return id;
  }
}

export type CodebuddySessionSynchronizerOptions = {
  homeDir?: () => string;
  projectsRoot?: string;
};

const UNTITLED = 'Untitled CodeBuddy Session';

/**
 * Session indexer for CodeBuddy.
 *
 * Walks `~/.codebuddy/projects/<slug>/<sessionId>.jsonl`, reads the title from
 * the `ai-title` row, the working directory from any row's `cwd`, and upserts
 * one app session per transcript. `memory/` and `tool-results/` are never
 * indexed (§4.3). Nothing under `~/.codebuddy/sessions/` (the live-process
 * registry) is read — the goal states that explicitly.
 */
export class CodebuddySessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly projectsRoot: string;

  constructor(options: CodebuddySessionSynchronizerOptions = {}) {
    this.projectsRoot = options.projectsRoot
      ?? resolveCodebuddyProjectsRoot((options.homeDir ?? os.homedir)());
  }

  async synchronize(since?: Date): Promise<number> {
    const sinceMs = since ? since.getTime() : null;
    let processed = 0;

    for (const transcript of await listCodebuddyTranscripts(this.projectsRoot)) {
      if (sinceMs !== null) {
        const timestamps = await readFileTimestamps(transcript.filePath).catch(() => null);
        const changedAt = timestamps?.updatedAt ? Date.parse(timestamps.updatedAt) : Number.NaN;
        if (Number.isNaN(changedAt) || changedAt < sinceMs) {
          continue;
        }
      }
      if (await this.indexTranscript(transcript.filePath, transcript.sessionId)) {
        processed += 1;
      }
    }

    return processed;
  }

  async synchronizeFile(filePath: string): Promise<string | null> {
    const baseName = path.basename(filePath);
    if (!baseName.endsWith('.jsonl')) {
      return null;
    }
    // A tool-results artifact is not a conversation; the parent-directory name
    // is the exclusion check the watched path would otherwise bypass.
    if (path.dirname(filePath).split(path.sep).some(isCodebuddyArtifactDirectory)) {
      return null;
    }
    const sessionId = baseName.slice(0, -'.jsonl'.length);
    return (await this.indexTranscript(filePath, sessionId)) ? sessionId : null;
  }

  private async indexTranscript(filePath: string, sessionId: string): Promise<boolean> {
    let transcript: CodebuddyTranscriptFile;
    try {
      transcript = await readTranscriptFile(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return false;
      }
      throw error;
    }

    // A teammate's transcript belongs to the lead's session, which forwards its
    // frames; indexing the file would add a worker conversation to the sidebar
    // that nobody opened. The member's own session-meta says so.
    if (isCodebuddyTeammateTranscript(transcript.rows)) {
      return false;
    }

    const projectPath = transcript.cwd ?? '';
    const timestamps = await readFileTimestamps(filePath);
    const rawName = transcript.title ?? '';

    sessionsDb.createSession(
      sessionId,
      'codebuddy',
      projectPath,
      normalizeSessionName(rawName, UNTITLED),
      timestamps.createdAt,
      timestamps.updatedAt,
      filePath,
    );
    return true;
  }
}

/** Re-exported for the criterion's read-only real-home count check. */
export { readTranscriptFile as readCodebuddyTranscriptFile };

/** Reads a whole transcript through the streaming reader (avoids loading big files twice). */
export const countCodebuddyTranscriptRows = async (filePath: string): Promise<number> => {
  let count = 0;
  const stream = fsSync.createReadStream(filePath);
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim()) {
      count += 1;
    }
  }
  return count;
};
