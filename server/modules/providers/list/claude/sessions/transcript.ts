import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import readline from 'node:readline';

import type {
  AnyRecord,
  MessageOrigin,
  NormalizedMessage,
  TurnInterruptedReading,
} from '@/shared/types.js';
import { isClaudeRequestCaptureRow, readObjectRecord } from '@/shared/utils.js';
import { takeHistoryLoadContext } from '@/modules/providers/services/sessions/session-history-cache.service.js';

import { isInternalContent } from '../lifecycle/claude-transcript-format.js';

export async function readTranscriptRows(jsonlPath: string, providerSessionId: string): Promise<AnyRecord[]> {
  const rows: AnyRecord[] = [];
  const fileStream = fs.createReadStream(jsonlPath);
  const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

  for await (const line of rl) {
    const entry = parseTranscriptLine(line, providerSessionId);
    if (entry) {
      rows.push(entry);
    }
  }

  return rows;
}

/**
 * Bytes at the parse boundary hashed so a rewrite under an append is caught.
 *
 * A transcript is append-only in normal use, so comparing the bytes just before
 * where the previous parse stopped against their recorded digest separates the
 * two: an append leaves them untouched, an edit or rewind replaces them.
 */
const PREFIX_CHECKSUM_WINDOW_BYTES = 4096;

/**
 * Everything a later Claude history read needs to resume from where an earlier
 * one stopped instead of re-reading and re-parsing the whole JSONL file.
 *
 * Held by the session history cache on the entry it belongs to and handed back
 * through that cache's per-load context. `rows` are the rows parsed for
 * `[0, offset)` before branch dropping, so the resuming read re-runs every
 * downstream step — superseded-branch pruning, tool-result folding, sorting —
 * over the complete row set and cannot drift from a full parse.
 */
type ClaudeTranscriptResume = {
  /** Path the offset and rows were read from; a different path invalidates it. */
  transcriptPath: string;
  /** Byte offset just past the last complete line consumed. */
  offset: number;
  /** Rows parsed for `[0, offset)`, in file order. */
  rows: AnyRecord[];
  /** Bytes of the boundary window those `rows` were validated against. */
  windowBytes: number;
  /** Digest of the boundary window, to detect a rewrite under an append. */
  prefixChecksum: string;
};

function isClaudeTranscriptResume(value: unknown): value is ClaudeTranscriptResume {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const resume = value as Partial<ClaudeTranscriptResume>;
  return typeof resume.transcriptPath === 'string'
    && typeof resume.offset === 'number'
    && Array.isArray(resume.rows)
    && typeof resume.windowBytes === 'number'
    && typeof resume.prefixChecksum === 'string';
}

/**
 * Bytes of the transcript file the most recent history read parsed, reset at
 * the start of each read.
 *
 * Exposed for `session-history-incremental-cache.test.ts`, which asserts an
 * append parses only the appended tail; production never reads it.
 */
const transcriptParseStats = { bytes: 0 };

/** Bytes parsed by the most recent Claude history read (see `transcriptParseBytes`). */
export function getClaudeTranscriptParseBytes(): number {
  return transcriptParseStats.bytes;
}

/**
 * Parses one JSONL line, keeping only rows this session owns that belong to
 * the conversation. Request-capture rows are dropped here, at the one parse
 * boundary both the full read and the incremental tail read go through.
 */
function parseTranscriptLine(line: string, providerSessionId: string): AnyRecord | null {
  const text = line.endsWith('\r') ? line.slice(0, -1) : line;
  if (!text.trim()) {
    return null;
  }
  try {
    const entry = JSON.parse(text) as AnyRecord;
    if (entry.sessionId !== providerSessionId) {
      return null;
    }
    return isClaudeRequestCaptureRow(entry) ? null : entry;
  } catch {
    // A row can be half-written while the CLI is streaming into the file.
    return null;
  }
}

function digestPrefixWindow(bytes: Buffer): string {
  return createHash('sha1').update(bytes).digest('hex');
}

/** Reads and digests the `PREFIX_CHECKSUM_WINDOW_BYTES` before `offset`. */
async function readPrefixChecksum(
  jsonlPath: string,
  offset: number,
): Promise<{ windowBytes: number; checksum: string }> {
  const windowBytes = Math.min(offset, PREFIX_CHECKSUM_WINDOW_BYTES);
  if (windowBytes === 0) {
    return { windowBytes: 0, checksum: digestPrefixWindow(Buffer.alloc(0)) };
  }

  const handle = await fsp.open(jsonlPath, 'r');
  try {
    const window = Buffer.allocUnsafe(windowBytes);
    await handle.read(window, 0, windowBytes, offset - windowBytes);
    return { windowBytes, checksum: digestPrefixWindow(window) };
  } finally {
    await handle.close();
  }
}

/**
 * Reads the bytes after `fromOffset` and parses only the lines among them.
 *
 * Complete lines (ending in `\n`) are consumed and counted in
 * `transcriptParseBytes`. Bytes after the last newline are returned as
 * `trailingRows` when they already parse, but are deliberately left unconsumed,
 * so a row the CLI is still writing is re-read once complete rather than lost
 * or double-counted on the next append.
 */
async function readTranscriptRowsFrom(
  jsonlPath: string,
  providerSessionId: string,
  priorRows: AnyRecord[],
  fromOffset: number,
): Promise<{ rows: AnyRecord[]; offset: number; trailingRows: AnyRecord[] }> {
  const handle = await fsp.open(jsonlPath, 'r');
  let tail: Buffer;
  try {
    const stat = await handle.stat();
    const length = Math.max(0, stat.size - fromOffset);
    tail = Buffer.allocUnsafe(length);
    if (length > 0) {
      await handle.read(tail, 0, length, fromOffset);
    }
  } finally {
    await handle.close();
  }
  transcriptParseStats.bytes += tail.length;

  const rows = priorRows.slice();
  const lastNewline = tail.lastIndexOf(0x0a);
  if (lastNewline !== -1) {
    for (const line of tail.subarray(0, lastNewline).toString('utf8').split('\n')) {
      const entry = parseTranscriptLine(line, providerSessionId);
      if (entry) {
        rows.push(entry);
      }
    }
  }

  const trailingRows: AnyRecord[] = [];
  const trailing = (lastNewline === -1 ? tail : tail.subarray(lastNewline + 1)).toString('utf8');
  if (trailing.trim()) {
    const entry = parseTranscriptLine(trailing, providerSessionId);
    if (entry) {
      trailingRows.push(entry);
    }
  }

  const offset = lastNewline === -1 ? fromOffset : fromOffset + lastNewline + 1;
  return { rows, offset, trailingRows };
}

/**
 * Resumes a Claude history read from a cached parse state, or returns null when
 * the file is not a clean append and the caller must re-parse it whole.
 *
 * The append checks, in order: same path; the file did not shrink; its mtime
 * did not move backward; and the bytes just before the previous offset still
 * digest to the recorded checksum — an edit or rewind rewrites them, an append
 * does not.
 */
async function resumeClaudeTranscript(
  jsonlPath: string,
  providerSessionId: string,
  previous: { resume: unknown; size: number; mtimeMs: number },
): Promise<{ rows: AnyRecord[]; resume: ClaudeTranscriptResume } | null> {
  const prior = previous.resume as ClaudeTranscriptResume;
  if (prior.transcriptPath !== jsonlPath) {
    return null;
  }

  let stat;
  try {
    stat = await fsp.stat(jsonlPath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size <= prior.offset || stat.mtimeMs < previous.mtimeMs) {
    return null;
  }

  const boundary = await readPrefixChecksum(jsonlPath, prior.offset);
  if (boundary.checksum !== prior.prefixChecksum) {
    return null;
  }

  const tail = await readTranscriptRowsFrom(jsonlPath, providerSessionId, prior.rows, prior.offset);
  const next = await readPrefixChecksum(jsonlPath, tail.offset);
  return {
    rows: [...tail.rows, ...tail.trailingRows],
    resume: {
      transcriptPath: jsonlPath,
      offset: tail.offset,
      rows: tail.rows,
      windowBytes: next.windowBytes,
      prefixChecksum: next.checksum,
    },
  };
}

/**
 * Reads a Claude transcript through the session history cache's per-load
 * context: parsing only the appended tail when the file grew by append, and
 * publishing the parse state the cache entry should carry.
 *
 * Returns the rows the history pipeline should normalize (consumed rows plus a
 * valid trailing line still being written) and the resume state for the next read.
 */
export async function readClaudeTranscriptRows(
  sessionId: string,
  jsonlPath: string,
  providerSessionId: string,
): Promise<{ rows: AnyRecord[]; resume: ClaudeTranscriptResume }> {
  transcriptParseStats.bytes = 0;
  const context = takeHistoryLoadContext(sessionId);

  if (context?.previous && isClaudeTranscriptResume(context.previous.resume)) {
    const resumed = await resumeClaudeTranscript(jsonlPath, providerSessionId, context.previous);
    if (resumed) {
      context.producedResume = resumed.resume;
      return resumed;
    }
  }

  const full = await readTranscriptRowsFrom(jsonlPath, providerSessionId, [], 0);
  const boundary = await readPrefixChecksum(jsonlPath, full.offset);
  const resume: ClaudeTranscriptResume = {
    transcriptPath: jsonlPath,
    offset: full.offset,
    rows: full.rows,
    windowBytes: boundary.windowBytes,
    prefixChecksum: boundary.checksum,
  };
  if (context) {
    context.producedResume = resume;
  }
  return { rows: [...full.rows, ...full.trailingRows], resume };
}

/** True for a row the user typed, as opposed to a tool result or an injected note. */
function isUserPromptRow(row: AnyRecord): boolean {
  if (row.type !== 'user' || row.isMeta === true || row.isCompactSummary === true) {
    return false;
  }

  const content = row.message?.content;
  if (Array.isArray(content)) {
    return content.some((part: AnyRecord) => part?.type === 'text' || part?.type === 'image');
  }

  return typeof content === 'string' && content.length > 0;
}

/**
 * Drops the rows belonging to prompts that were replaced by an edit.
 *
 * When a message is edited, Claude resumes the conversation partway and appends
 * the replacement, so the file holds both the abandoned attempt and the live
 * one. A flat read would show them stacked, which reads as the app having sent
 * the message twice.
 *
 * Two shapes mark a replaced prompt:
 *
 * 1. **Literal sibling** — two prompts parented onto the same row. This is the
 *    per-run edit, where the replacement is appended as a second child of the
 *    row the original came from.
 * 2. **Replaced across a turn-end block** — a resident session always writes
 *    `prompt_snapshot` / `stop_hook_summary` rows after a turn, so a prompt
 *    sent then abandoned parents onto that block instead of onto the assistant
 *    turn it followed. The replacement resumes at that assistant turn, so it is
 *    anchored directly on the abandoned prompt's nearest assistant ancestor
 *    (its branch point) — *there*, and not on any literal shared parent, is the
 *    supersede signal.
 *
 * Only sibling *prompts* are treated as a fork. Branch points made by parallel
 * tool calls are extremely common — one assistant turn writes several chained
 * rows and each tool result parents onto its own — and pruning those would
 * delete tool output from every transcript in the app.
 */
export function dropSupersededPromptBranches(rows: AnyRecord[]): AnyRecord[] {
  const rowsByUuid = new Map<string, AnyRecord>();
  for (const row of rows) {
    if (typeof row.uuid === 'string') {
      rowsByUuid.set(row.uuid, row);
    }
  }

  // A row's branch point is its nearest assistant ancestor: the turn a resume
  // partway to it keeps. Parents are written before children, so one forward
  // pass resolves every chain.
  const branchPointOf = new Map<string, string | null>();
  for (const row of rows) {
    if (typeof row.uuid !== 'string') {
      continue;
    }
    const parent = typeof row.parentUuid === 'string' ? rowsByUuid.get(row.parentUuid) : undefined;
    if (!parent) {
      branchPointOf.set(row.uuid, null);
    } else if (parent.type === 'assistant') {
      branchPointOf.set(row.uuid, row.parentUuid as string);
    } else {
      branchPointOf.set(row.uuid, typeof parent.uuid === 'string' ? branchPointOf.get(parent.uuid) ?? null : null);
    }
  }

  const promptSiblings = new Map<string, AnyRecord[]>();
  const promptIndex = new Map<string, number>();
  rows.forEach((row, index) => {
    if (typeof row.uuid === 'string') {
      promptIndex.set(row.uuid, index);
    }
    if (typeof row.parentUuid !== 'string' || !isUserPromptRow(row)) {
      return;
    }
    const siblings = promptSiblings.get(row.parentUuid);
    if (siblings) {
      siblings.push(row);
    } else {
      promptSiblings.set(row.parentUuid, [row]);
    }
  });

  const supersededRoots = new Set<string>();
  for (const siblings of promptSiblings.values()) {
    if (siblings.length < 2) {
      continue;
    }
    // The transcript is append-only, so the last prompt written under a parent
    // is the one that replaced the others.
    for (const row of siblings.slice(0, -1)) {
      if (typeof row.uuid === 'string') {
        supersededRoots.add(row.uuid);
      }
    }
  }

  // A prompt is also superseded when a *later* prompt is anchored directly on
  // its branch point: the replacement skipped this prompt's whole subtree,
  // turn-end block included. Requiring that direct anchor — rather than merely
  // sharing the branch point — keeps a prompt sent after an abort (which
  // parents onto the interrupt marker, not the branch point) alive.
  for (const siblings of promptSiblings.values()) {
    for (const row of siblings) {
      if (typeof row.uuid !== 'string') {
        continue;
      }
      const branchPoint = branchPointOf.get(row.uuid);
      const anchoredAtBranch = branchPoint ? promptSiblings.get(branchPoint) : undefined;
      const selfIndex = promptIndex.get(row.uuid);
      if (!anchoredAtBranch || selfIndex === undefined) {
        continue;
      }
      const replaced = anchoredAtBranch.some(
        (candidate) => candidate.uuid !== row.uuid
          && typeof candidate.uuid === 'string'
          && (promptIndex.get(candidate.uuid) ?? -1) > selfIndex,
      );
      if (replaced) {
        supersededRoots.add(row.uuid);
      }
    }
  }

  if (supersededRoots.size === 0) {
    return rows;
  }

  const abandoned = new Set(supersededRoots);
  // Rows are appended in order, so one forward pass propagates each superseded
  // root to its whole subtree.
  for (const row of rows) {
    if (typeof row.parentUuid === 'string' && abandoned.has(row.parentUuid) && typeof row.uuid === 'string') {
      abandoned.add(row.uuid);
    }
  }

  return rows.filter((row) => typeof row.uuid !== 'string' || !abandoned.has(row.uuid));
}

/**
 * The tag the CLI wraps a message another session sent in.
 *
 * A message delivered by a peer arrives on disk as a `user` row whose content is
 * `Another Claude session sent a message:` followed by this envelope; the
 * sender's actual words are what sits inside it.
 */
const CROSS_SESSION_ENVELOPE_TAG = 'cross-session-message';

/**
 * The sender's own message body, out of the transport envelope the CLI carried
 * it in, or the content unchanged when it names no envelope.
 *
 * A dedicated reader rather than {@link extractTaggedContent} because the
 * envelope tag carries attributes (`from-name`, `from-mode`) that that helper's
 * attribute-less pattern would not match — and unwrapping is what keeps the
 * transport's own `Another Claude session sent a message:` preamble out of the
 * transcript the reader sees.
 */
export function unwrapCrossSessionMessage(content: string): string {
  const match = new RegExp(`<${CROSS_SESSION_ENVELOPE_TAG}\\b[^>]*>([\\s\\S]*?)<\\/${CROSS_SESSION_ENVELOPE_TAG}>`).exec(content);
  return match ? match[1].trim() : content;
}

/**
 * The peer `origin` the CLI writes on a row another session sent, read into the
 * shared vocabulary — or `null` for a row that carries none.
 *
 * This is the field that tells a real cross-session turn apart from the injected
 * internal turns {@link isInternalContent} hides. The CLI marks BOTH with
 * `isMeta: true`, and only the real one carries a first-class `origin` with
 * `kind: 'peer'`; the live path states the same fact on the turn's `result`
 * (`claude-host-driver.provider.ts`'s `finishUnattendedTurn`), but history is
 * where it was never read — so the row was dropped whole and the message never
 * reached a transcript. A `kind` this build does not know reads as no origin,
 * exactly as an unknown trigger does elsewhere: absent and unreadable both mean
 * "not a cause this build can name".
 */
export function readClaudeRowOrigin(raw: AnyRecord): MessageOrigin | null {
  const origin = readObjectRecord(raw.origin);
  if (origin?.kind !== 'peer') {
    return null;
  }

  const name = origin.name;
  return {
    trigger: 'cross-session',
    sender: typeof name === 'string' && name.trim() ? name : null,
  };
}

/**
 * The `background-task` origin the CLI writes on a `<task-notification>` row —
 * the host layer's own turn reporting back — read into the shared vocabulary,
 * or `null` for a row that carries none.
 *
 * A second reader, not a widening of {@link readClaudeRowOrigin}. Both rows are
 * real content the `isMeta` gate must not hide, but a non-null return from that
 * reader routes its row into the cross-session branch, which unwraps an
 * envelope a notification does not carry — two facts, two readings. The cause
 * is read from the row's first-class `origin` rather than sniffed from its
 * `<task-notification>` body: the transcript states it, and every such row
 * carries it, so the cause is available without heuristics.
 */
export function readClaudeNotificationOrigin(raw: AnyRecord): MessageOrigin | null {
  const origin = readObjectRecord(raw.origin);
  if (origin?.kind !== 'task-notification') {
    return null;
  }

  return { trigger: 'background-task', sender: null };
}

/**
 * The words of a message the CLI absorbed into a turn that was already running,
 * or null when the row is not one.
 *
 * A message sent mid-turn is not persisted as a `user` row: the CLI folds it
 * into the running turn and records it as an `attachment` of type
 * `queued_command` (its queue-operation row says `absorbed_mid_turn`). Without
 * this reading it reaches the model and is never drawn as something the person
 * said — which is every Live Voice sentence spoken while Claude is busy.
 *
 * Only a prompt the person sent qualifies. A row naming an `origin` is another
 * party's message (a task notification, a peer session) and keeps whatever
 * rendering that cause already has; a non-`prompt` command mode is a shell
 * line, not a sentence.
 */
export function readQueuedCommandPrompt(raw: AnyRecord): string | null {
  if (raw.type !== 'attachment') {
    return null;
  }
  const attachment = readObjectRecord(raw.attachment);
  if (
    !attachment
    || attachment.type !== 'queued_command'
    || attachment.commandMode !== 'prompt'
    || attachment.origin != null
    || typeof attachment.prompt !== 'string'
  ) {
    return null;
  }
  const prompt = attachment.prompt.trim();
  return prompt && !isInternalContent(prompt) ? prompt : null;
}

/**
 * The transcript row's own identity, or null when it carries none.
 *
 * A synthesized id cannot serve as a fork anchor: it is minted per read, so the
 * row it named at render time would not be the row a later fork cut finds.
 */
export function readClaudeRowUuid(raw: AnyRecord): string | null {
  return typeof raw.uuid === 'string' && raw.uuid ? raw.uuid : null;
}

/**
 * Whether a row is a real user prompt — not a tool result and not a row the CLI
 * injected. Only these open a turn for fork-anchor purposes.
 */
function isClaudePromptRow(raw: AnyRecord): boolean {
  if (raw.type !== 'user' || raw.isMeta) {
    return false;
  }
  const content = raw.message?.content;
  if (typeof content === 'string') {
    return content.trim().length > 0;
  }
  if (Array.isArray(content)) {
    return content.some(
      (part: AnyRecord) => part?.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0,
    );
  }
  return false;
}

/** Whether an assistant row contributes text the user actually reads. */
function isClaudeAssistantTextRow(raw: AnyRecord): boolean {
  if (raw.type !== 'assistant' || raw.message?.role !== 'assistant') {
    return false;
  }
  const content = raw.message?.content;
  if (typeof content === 'string') {
    return content.trim().length > 0;
  }
  if (Array.isArray(content)) {
    return content.some(
      (part: AnyRecord) => part?.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0,
    );
  }
  return false;
}

/**
 * The uuid of the row each turn should be forked from.
 *
 * A turn runs from one real user prompt to the next. Its fork anchor is the
 * *last* assistant row in it that carried text, so a fork lands after the whole
 * answer — not beside the intermediate "let me check" that precedes a tool
 * call, which would cut the turn mid-flight. The last text row is also the one
 * the transcript draws as the turn's final reply.
 *
 * The final turn is skipped while `running`: its answer is still arriving, and
 * a fork cut at a half-written turn copies an incomplete exchange. It is
 * skipped only for that window — once the session is idle the anchor is
 * written again, so the button is withheld, never lost.
 */
export function collectClaudeForkAnchorUuids(rawMessages: AnyRecord[], running: boolean): Set<string> {
  const turns: string[][] = [];
  let currentTurnTextRowUuids: string[] = [];

  for (const raw of rawMessages) {
    if (isClaudePromptRow(raw)) {
      if (currentTurnTextRowUuids.length > 0) {
        turns.push(currentTurnTextRowUuids);
      }
      currentTurnTextRowUuids = [];
      continue;
    }
    if (isClaudeAssistantTextRow(raw)) {
      const uuid = readClaudeRowUuid(raw);
      if (uuid) {
        currentTurnTextRowUuids.push(uuid);
      }
    }
  }
  if (currentTurnTextRowUuids.length > 0) {
    turns.push(currentTurnTextRowUuids);
  }

  const anchors = new Set<string>();
  const lastTurnIndex = turns.length - 1;
  turns.forEach((rowUuids, index) => {
    // Nothing is skipped when idle, so a "never writes it" regression still
    // fails the idle half of the running/idle pair.
    if (running && index === lastTurnIndex) {
      return;
    }
    const anchor = rowUuids[rowUuids.length - 1];
    if (anchor) {
      anchors.add(anchor);
    }
  });
  return anchors;
}

/**
 * Reads the durable marker a crash-interrupted turn leaves in its transcript.
 *
 * The only evidence that survives the server process is the file: the final
 * assistant row carries a `tool_use` whose `tool_result` was never written, and
 * nothing follows it. That is exactly the shape a *live* turn has while its tool
 * is running, so the session's own running state decides — a live turn is not
 * interrupted, and reporting it as such would replace one wrong spinner with
 * another. Once the process is gone and the session is idle, a trailing
 * unresolved tool call can only mean the turn stopped there.
 *
 * Returns the provider's `tool_use.id` so a client can point at the exact row.
 */
export function readInterruptedTurn(
  messages: NormalizedMessage[],
  running: boolean,
): TurnInterruptedReading | null {
  if (running) {
    return null;
  }

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    // Non-rendered bookkeeping (thinking) can trail a turn; it says nothing
    // about whether the tool resolved, so keep walking past it.
    if (message.kind === 'thinking') {
      continue;
    }

    if (message.kind !== 'tool_use' || !message.toolId) {
      return null;
    }

    return message.toolResult
      ? null
      : { toolUseId: message.toolId, reason: 'transcript-ended-mid-tool-call' };
  }

  return null;
}
