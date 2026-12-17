import type { IProviderSessions } from '@/shared/interfaces.js';
import type {
  AnyRecord,
  CompactionInfo,
  FetchHistoryOptions,
  FetchHistoryResult,
  NormalizedMessage,
  ProviderTranscriptMessage,
} from '@/shared/types.js';
import { COMMAND_LIFECYCLE_ROW_TYPE } from '@/shared/types.js';
import { parseFilesInputTag } from '@/shared/image-attachments.js';
import { prepareTranscriptMessages } from '@/shared/message-unification.js';
import {
  createNormalizedMessage,
  generateMessageId,
  readObjectRecord,
  sliceTailPage,
  stripAnsiSequences,
} from '@/shared/utils.js';
import { sessionsDb } from '@/modules/database/index.js';

import {
  buildLocalCommandDisplayText,
  extractTaggedContent,
  isInternalContent,
  parseLocalCommandPayload,
  readClaudeTranscriptMessage,
} from '../lifecycle/claude-transcript-format.js';
import { ClaudeToolCallBlockKeys, readClaudeApiBlockIndex } from './claude-history-block-identity.js';
import { summarizeClaudeHistoryTokenUsage } from './claude-token-usage.provider.js';
import { PROVIDER, formatDuration, formatTokenCount, readCommandLifecycleState } from './constants.js';
import {
  type ClaudeHistoryResult,
  type ClaudeToolResult,
  getSessionMessages,
} from './history.js';
import {
  collectClaudeForkAnchorUuids,
  readClaudeNotificationOrigin,
  readTranscriptRows,
  readClaudeRowOrigin,
  readClaudeRowUuid,
  readInterruptedTurn,
  readQueuedCommandPrompt,
  unwrapCrossSessionMessage,
} from './transcript.js';

export class ClaudeSessionsProvider implements IProviderSessions {
  /** Claude's history reader parses the session row's JSONL transcript itself. */
  readonly transcriptFileBacked = true;

  /**
   * The block each tool call was normalized under, so its `tool_result` row can
   * carry the same identity (see {@link ClaudeToolCallBlockKeys}).
   */
  private readonly toolCallBlockKeys = new ClaudeToolCallBlockKeys();

  /**
   * The prose one transcript row carries, for prose consumers that read the same
   * JSONL without projecting history (Quay's session-mentions scan). The rules
   * live in `claude-transcript-format.ts` so this reader, the history projection
   * and search cannot drift on what counts as conversation.
   */
  readTranscriptMessage(row: unknown): ProviderTranscriptMessage | null {
    return readClaudeTranscriptMessage(row);
  }

  /**
   * Normalizes one Claude JSONL entry or live SDK stream event into the shared
   * message shape consumed by REST and WebSocket clients.
   *
   * Every user turn it produces is stamped with the transcript row's `uuid`,
   * which is the anchor "edit this message" and "fork from here" address. It is
   * applied here rather than at each `createNormalizedMessage` call because the
   * row-shape branches below have several exits, and an anchor missing from one
   * of them would show up as a message the user silently cannot edit.
   */
  normalizeMessage(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const messages = this.normalizeMessageRows(rawMessage, sessionId);
    // A synthesized id is useless as an anchor — it changes on every read — so
    // a row without its own uuid produces messages with no anchor at all.
    const raw = readObjectRecord(rawMessage);
    const anchorId = typeof raw?.uuid === 'string' && raw.uuid ? raw.uuid : null;
    if (anchorId) {
      for (const message of messages) {
        if (message.role === 'user') {
          message.transcriptAnchorId = anchorId;
        }
      }
    }

    return messages;
  }

  private normalizeMessageRows(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const raw = readObjectRecord(rawMessage);
    if (!raw) {
      return [];
    }

    // The SDK hands a partial assistant message over wrapped — the whole
    // Anthropic event sits under `event`, and the frame's own `type` is
    // `stream_event`. Unwrapping here is what puts the dispatch below back on
    // the event shape it was written for; reading `raw.delta` instead leaves
    // every partial frame unrecognized and the two streaming kinds unreachable.
    const streamEvent = raw.type === 'stream_event' ? readObjectRecord(raw.event) : raw;
    if (streamEvent?.type === 'content_block_delta' && streamEvent.delta?.text) {
      return [createNormalizedMessage({ kind: 'stream_delta', content: streamEvent.delta.text, sessionId, provider: PROVIDER })];
    }
    if (streamEvent?.type === 'content_block_stop') {
      return [createNormalizedMessage({ kind: 'stream_end', sessionId, provider: PROVIDER })];
    }

    const messages: NormalizedMessage[] = [];
    const ts = raw.timestamp || new Date().toISOString();
    const baseId = raw.uuid || generateMessageId('claude');

    // Where one queued user message is in the CLI's own queue. This is the only
    // place the dialect's `command_lifecycle` row becomes something a client can
    // see, and it is deliberately here rather than in whoever writes the row:
    // the row is the artifact and the wire shape is this function's business
    // (ADR-003 decision 7 — a producer that built the frame itself would be a
    // second implementation of the dialect, and the one that drifts).
    //
    // Both envelopes the CLI uses are accepted — a bare `command_lifecycle` row
    // and a `system` row carrying it as its subtype — because §9.2 records the
    // event's name but not which of the two carries it on any given build.
    const lifecycleState =
      raw.type === COMMAND_LIFECYCLE_ROW_TYPE ||
      (raw.type === 'system' && raw.subtype === COMMAND_LIFECYCLE_ROW_TYPE)
        ? readCommandLifecycleState(raw.state)
        : null;
    const commandUuid = typeof raw.command_uuid === 'string' && raw.command_uuid ? raw.command_uuid : null;
    if (lifecycleState && commandUuid) {
      // A row that names no command, or names a state this build has no word
      // for, normalizes to nothing: the client's whole reading of a withdrawal
      // is "which command, and where is it now", and a frame missing either
      // half would be a queue entry no client could place or settle.
      return [
        createNormalizedMessage({
          id: `${baseId}_lifecycle`,
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'command_lifecycle',
          commandUuid,
          commandState: lifecycleState,
        }),
      ];
    }

    // A compaction is the most expensive thing a long session does without
    // being asked, and neither record that describes it survives the branches
    // below: `system` events normalize to nothing. Both become one ordinary
    // assistant row, so a client that knows nothing of `compact` still reads
    // the sentence, while one that does can draw it as a row of its own.
    if (raw.type === 'system' && (raw.subtype === 'compact_boundary' || raw.subtype === 'status')) {
      const compactionRow = (content: string, compact: CompactionInfo): NormalizedMessage[] => [
        createNormalizedMessage({
          id: `${baseId}_compact`,
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'text',
          role: 'assistant',
          content,
          compact,
        }),
      ];

      if (raw.subtype === 'compact_boundary') {
        // `compact_metadata` live, `compactMetadata` on disk.
        const metadata = readObjectRecord(raw.compact_metadata ?? raw.compactMetadata) ?? {};
        const trigger = metadata.trigger === 'manual' ? 'manual' : 'auto';
        const preTokens = Number(metadata.pre_tokens ?? metadata.preTokens) || 0;
        const postTokens = Number(metadata.post_tokens ?? metadata.postTokens) || 0;
        const durationMs = Number(metadata.duration_ms ?? metadata.durationMs) || 0;
        const said = ['Compacted', trigger];
        if (preTokens) {
          said.push(postTokens
            ? `${formatTokenCount(preTokens)} → ${formatTokenCount(postTokens)} tokens`
            : `${formatTokenCount(preTokens)} tokens`);
        }
        if (durationMs) {
          said.push(formatDuration(durationMs));
        }

        return compactionRow(said.join(' · '), {
          phase: 'done',
          trigger,
          preTokens,
          postTokens,
          durationMs,
        });
      }

      // A status message reports several things, and compaction is the only one
      // with anything to say: every other turn sends `requesting` or nothing.
      if (raw.status === 'compacting') {
        return compactionRow('Compacting conversation…', { phase: 'running' });
      }
      if (raw.compact_result === 'failed') {
        const error = typeof raw.compact_error === 'string' ? raw.compact_error : null;
        return compactionRow(`Compaction failed${error ? `: ${error}` : ''}`, {
          phase: 'failed',
          error,
        });
      }

      return [];
    }

    // A message sent while the CLI was mid-turn: no `user` row exists for it, only
    // the attachment the CLI folded it in as. It keeps the attachment row's own
    // uuid, so a later read and a live push name it the same way.
    const queuedPrompt = readQueuedCommandPrompt(raw);
    if (queuedPrompt !== null) {
      return [
        createNormalizedMessage({
          id: baseId,
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'text',
          role: 'user',
          content: queuedPrompt,
        }),
      ];
    }

    // A message another session sent is persisted as a `user` row that is BOTH
    // `isMeta: true` — the marker the check below hides injected skill bodies
    // and caveats under — AND carries a first-class peer `origin`. The `isMeta`
    // test alone drops it whole, which is why the origin is read here and
    // exempted: the cause the CLI stated is what tells a real turn another
    // session wrote apart from the injected content the gate exists to hide.
    const rowOrigin = readClaudeRowOrigin(raw);
    const notificationOrigin = readClaudeNotificationOrigin(raw);
    if (
      raw.message?.role === 'user'
      && raw.message?.content
      && (raw.isMeta !== true || rowOrigin !== null || notificationOrigin !== null)
    ) {
      // The one `isMeta` row that is real content: post the sender's body, not
      // the transport envelope, and carry the cause the transcript draws its
      // own row style and divider from. Handled before the internal-prefix and
      // local-command paths because it is neither — the envelope only looks
      // command-shaped, and it is the reason the message arrived, not a command.
      if (rowOrigin) {
        const text = typeof raw.message.content === 'string'
          ? raw.message.content
          : (raw.message.content as AnyRecord[])
              .filter((part) => part?.type === 'text' && typeof part.text === 'string')
              .map((part) => part.text as string)
              .join('\n');
        messages.push(createNormalizedMessage({
          id: baseId,
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'text',
          role: 'user',
          content: unwrapCrossSessionMessage(text),
          origin: rowOrigin,
        }));
        return messages;
      }

      // A background task reporting back is persisted as an ordinary `user` row
      // with no `isMeta`, so the gate above never hid it — only the missing
      // cause did. The `<task-notification>` body is kept verbatim: the
      // transcript view parses it into a compact notification line, and it is
      // the origin, not the content, that tells the outline and the transcript
      // nobody typed this turn. Handled before the general user paths for the
      // same reason the peer row is: the reason it arrived is the fact, not a
      // shape for those paths to reparse.
      if (notificationOrigin) {
        const text = typeof raw.message.content === 'string'
          ? raw.message.content
          : (raw.message.content as AnyRecord[])
              .filter((part) => part?.type === 'text' && typeof part.text === 'string')
              .map((part) => part.text as string)
              .join('\n');
        messages.push(createNormalizedMessage({
          id: baseId,
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'text',
          role: 'user',
          content: text,
          origin: notificationOrigin,
        }));
        return messages;
      }

      if (Array.isArray(raw.message.content)) {
        // Image attachments sent through the SDK are persisted as base64
        // `image` blocks next to the prompt text. Collect them so the UI can
        // render them on the user bubble.
        const imageAttachments: Array<{ data: string }> = [];
        for (const part of raw.message.content) {
          if (part?.type === 'image' && part.source?.type === 'base64' && typeof part.source.data === 'string') {
            const mediaType = typeof part.source.media_type === 'string' ? part.source.media_type : 'image/png';
            imageAttachments.push({ data: `data:${mediaType};base64,${part.source.data}` });
          }
        }
        let imagesAttached = false;
        let filesAttached = false;

        for (let partIndex = 0; partIndex < raw.message.content.length; partIndex++) {
          const part = raw.message.content[partIndex];
          if (part.type === 'tool_result') {
            // The call this result answers was normalized first; sharing its
            // block key is what lets the pair join by identity. A result whose
            // call is not on this page keeps no key rather than inventing one.
            const toolId = typeof part.tool_use_id === 'string' ? part.tool_use_id : '';
            const blockKey = toolId ? this.toolCallBlockKeys.take(sessionId, toolId) : undefined;
            messages.push(createNormalizedMessage({
              id: `${baseId}_tr_${part.tool_use_id}`,
              sessionId,
              timestamp: ts,
              provider: PROVIDER,
              kind: 'tool_result',
              toolId: part.tool_use_id,
              content: typeof part.content === 'string' ? part.content : JSON.stringify(part.content),
              isError: Boolean(part.is_error),
              toolUseResult: raw.toolUseResult,
              ...(blockKey ? { blockKey } : {}),
            }));
          } else if (part.type === 'text') {
            const text = part.text || '';
            const parsedFiles = parseFilesInputTag(text);
            if (
              (parsedFiles.text || parsedFiles.attachments.length > 0)
              && !isInternalContent(parsedFiles.text)
            ) {
              messages.push(createNormalizedMessage({
                id: `${baseId}_text_${partIndex}`,
                sessionId,
                timestamp: ts,
                provider: PROVIDER,
                kind: 'text',
                role: 'user',
                content: parsedFiles.text,
                images: !imagesAttached && imageAttachments.length > 0 ? imageAttachments : undefined,
                files: !filesAttached && parsedFiles.attachments.length > 0
                  ? parsedFiles.attachments
                  : undefined,
              }));
              imagesAttached = true;
              filesAttached = filesAttached || parsedFiles.attachments.length > 0;
            }
          }
        }

        if (messages.length === 0) {
          const textParts = raw.message.content
            .filter((part: AnyRecord) => part.type === 'text')
            .map((part: AnyRecord) => part.text)
            .filter(Boolean)
            .join('\n');
          if (textParts && !isInternalContent(textParts)) {
            messages.push(createNormalizedMessage({
              id: `${baseId}_text`,
              sessionId,
              timestamp: ts,
              provider: PROVIDER,
              kind: 'text',
              role: 'user',
              content: textParts,
              images: imageAttachments.length > 0 ? imageAttachments : undefined,
            }));
            imagesAttached = true;
          }
        }

        // Image-only turns still deserve a user bubble even without text.
        if (!imagesAttached && imageAttachments.length > 0) {
          messages.push(createNormalizedMessage({
            id: `${baseId}_images`,
            sessionId,
            timestamp: ts,
            provider: PROVIDER,
            kind: 'text',
            role: 'user',
            content: '',
            images: imageAttachments,
          }));
        }
      } else if (typeof raw.message.content === 'string') {
        const text = raw.message.content;

        /**
         * Claude stores compact summaries as synthetic "user" rows so the CLI
         * can resume the next session turn with the summary in-context.
         *
         * For the web UI this is much more useful as assistant-authored summary
         * text; otherwise it is both filtered by the generic internal-prefix
         * check and visually mislabeled as a user message.
         */
        if (raw.isCompactSummary === true && text.trim()) {
          messages.push(createNormalizedMessage({
            id: baseId,
            sessionId,
            timestamp: ts,
            provider: PROVIDER,
            kind: 'text',
            role: 'assistant',
            content: text,
            isCompactSummary: true,
          }));
          return messages;
        }

        /**
         * Local slash commands are serialized as tagged text even though they
         * are semantically a user action. Expose the parsed fields to the
         * frontend and emit a plain user-visible command string so the command
         * no longer disappears from history.
         */
        const localCommandPayload = parseLocalCommandPayload(text);
        if (localCommandPayload) {
          const displayText = buildLocalCommandDisplayText(localCommandPayload);
          if (displayText) {
            messages.push(createNormalizedMessage({
              id: baseId,
              sessionId,
              timestamp: ts,
              provider: PROVIDER,
              kind: 'text',
              role: 'user',
              content: displayText,
              commandName: localCommandPayload.commandName,
              commandMessage: localCommandPayload.commandMessage,
              commandArgs: localCommandPayload.commandArgs,
              isLocalCommand: true,
            }));
          }
          return messages;
        }

        /**
         * Local command stdout is also written as a "user" row in Claude's
         * transcript, but it is terminal output produced in response to the
         * command. Re-label it as assistant text so the chat transcript matches
         * the actual conversational flow seen by the user.
         */
        const localCommandStdout = extractTaggedContent(text, 'local-command-stdout');
        if (localCommandStdout !== null) {
          const stdoutText = stripAnsiSequences(localCommandStdout).trim();
          if (stdoutText) {
            messages.push(createNormalizedMessage({
              id: baseId,
              sessionId,
              timestamp: ts,
              provider: PROVIDER,
              kind: 'text',
              role: 'assistant',
              content: stdoutText,
              isLocalCommandStdout: true,
            }));
          }
          return messages;
        }

        const parsedFiles = parseFilesInputTag(text);
        if (
          (parsedFiles.text || parsedFiles.attachments.length > 0)
          && !isInternalContent(parsedFiles.text)
        ) {
          messages.push(createNormalizedMessage({
            id: baseId,
            sessionId,
            timestamp: ts,
            provider: PROVIDER,
            kind: 'text',
            role: 'user',
            content: parsedFiles.text,
            files: parsedFiles.attachments.length > 0 ? parsedFiles.attachments : undefined,
          }));
        }
      }
      return messages;
    }

    if (raw.type === 'thinking' && raw.message?.content) {
      messages.push(createNormalizedMessage({
        id: baseId,
        sessionId,
        timestamp: ts,
        provider: PROVIDER,
        kind: 'thinking',
        content: raw.message.content,
      }));
      return messages;
    }

    if (raw.type === 'tool_use' && raw.toolName) {
      messages.push(createNormalizedMessage({
        id: baseId,
        sessionId,
        timestamp: ts,
        provider: PROVIDER,
        kind: 'tool_use',
        toolName: raw.toolName,
        toolInput: raw.toolInput,
        toolId: raw.toolCallId || baseId,
      }));
      return messages;
    }

    if (raw.type === 'tool_result') {
      messages.push(createNormalizedMessage({
        id: baseId,
        sessionId,
        timestamp: ts,
        provider: PROVIDER,
        kind: 'tool_result',
        toolId: raw.toolCallId || '',
        content: raw.output || '',
        isError: false,
      }));
      return messages;
    }

    if (raw.message?.role === 'assistant' && raw.message?.content) {
      // The block identity the live stream publishes for this content block.
      //
      // `apiBlockIndex` is the persisted row's own copy of the API content
      // block index — the same index `content_block_start` carries — so the
      // history row and its live frame name the block identically. A live
      // settled record carries no such index (the forwarder stamps the block it
      // has open), so it stays unkeyed here and the live path is unchanged.
      const blockMessageId = typeof raw.message.id === 'string' && raw.message.id ? raw.message.id : null;
      const apiBlockIndex = readClaudeApiBlockIndex(raw);
      const blockKeyAt = (partIndex: number): string | undefined => (
        blockMessageId && apiBlockIndex !== null ? `${blockMessageId}:${apiBlockIndex + partIndex}` : undefined
      );

      if (Array.isArray(raw.message.content)) {
        let partIndex = 0;
        for (const part of raw.message.content) {
          const blockKey = blockKeyAt(partIndex);
          if (part.type === 'text' && part.text) {
            messages.push(createNormalizedMessage({
              id: `${baseId}_${partIndex}`,
              sessionId,
              timestamp: ts,
              provider: PROVIDER,
              kind: 'text',
              role: 'assistant',
              content: part.text,
              ...(blockKey ? { blockKey } : {}),
            }));
          } else if (part.type === 'tool_use') {
            messages.push(createNormalizedMessage({
              id: `${baseId}_${partIndex}`,
              sessionId,
              timestamp: ts,
              provider: PROVIDER,
              kind: 'tool_use',
              toolName: part.name,
              toolInput: part.input,
              toolId: part.id,
              ...(blockKey ? { blockKey } : {}),
            }));
            // The result row names this call only by its id; remember the block
            // so the `tool_result` the same call produced can carry it too.
            if (blockKey && typeof part.id === 'string' && part.id) {
              this.toolCallBlockKeys.remember(sessionId, part.id, blockKey);
            }
          } else if (part.type === 'thinking' && part.thinking) {
            messages.push(createNormalizedMessage({
              id: `${baseId}_${partIndex}`,
              sessionId,
              timestamp: ts,
              provider: PROVIDER,
              kind: 'thinking',
              content: part.thinking,
              ...(blockKey ? { blockKey } : {}),
            }));
          }
          partIndex++;
        }
      } else if (typeof raw.message.content === 'string') {
        // String content is one block, so its index is 0 unless the row names
        // one (a single-block message's row always does).
        const blockKey = blockMessageId ? `${blockMessageId}:${apiBlockIndex ?? 0}` : undefined;
        messages.push(createNormalizedMessage({
          id: baseId,
          sessionId,
          timestamp: ts,
          provider: PROVIDER,
          kind: 'text',
          role: 'assistant',
          content: raw.message.content,
          ...(blockKey ? { blockKey } : {}),
        }));
      }
      return messages;
    }

    return messages;
  }

  /**
   * Finds the row to resume *through* so that `anchorId`'s turn is replaced.
   *
   * Walks up the `parentUuid` chain to the nearest assistant row, because the
   * SDK's `resumeSessionAt` is documented against assistant message ids — the
   * user row's immediate parent can be an attachment or an injected note.
   * Returns `null` when nothing precedes the edited prompt, which means the
   * conversation should start over rather than resume.
   */
  async resolveEditAnchor(
    sessionId: string,
    anchorId: string,
  ): Promise<{ found: boolean; resumeThroughId: string | null }> {
    const session = sessionsDb.getSessionById(sessionId);
    const jsonlPath = session?.jsonl_path;
    const providerSessionId = session?.provider_session_id;
    if (!jsonlPath || !providerSessionId) {
      return { found: false, resumeThroughId: null };
    }

    const rows = await readTranscriptRows(jsonlPath, providerSessionId);
    const byUuid = new Map<string, AnyRecord>();
    for (const row of rows) {
      if (typeof row.uuid === 'string') {
        byUuid.set(row.uuid, row);
      }
    }

    const target = byUuid.get(anchorId);
    if (!target) {
      return { found: false, resumeThroughId: null };
    }

    const visited = new Set<string>([anchorId]);
    let parentUuid: unknown = target.parentUuid;
    while (typeof parentUuid === 'string' && !visited.has(parentUuid)) {
      visited.add(parentUuid);
      const parent = byUuid.get(parentUuid);
      if (!parent) {
        break;
      }
      if (parent.type === 'assistant') {
        return { found: true, resumeThroughId: parentUuid };
      }
      parentUuid = parent.parentUuid;
    }

    return { found: true, resumeThroughId: null };
  }

  /**
   * Loads Claude JSONL history for a project/session and returns normalized
   * messages, preserving the existing pagination behavior from projects.js.
   */
  async fetchHistory(
    sessionId: string,
    options: FetchHistoryOptions = {},
  ): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;
    const providerSessionId = options.providerSessionId ?? sessionId;

    let result: ClaudeHistoryResult;
    try {
      // Load full history first so `total` reflects frontend-normalized messages,
      // not raw JSONL records.
      result = await getSessionMessages(sessionId, providerSessionId, null, 0, options.jsonlPath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[ClaudeProvider] Failed to load session ${sessionId}:`, message);
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }

    const rawMessages = Array.isArray(result) ? result : (result.messages || []);

    const toolResultMap = new Map<string, ClaudeToolResult>();
    for (const raw of rawMessages) {
      if (raw.message?.role === 'user' && Array.isArray(raw.message?.content)) {
        for (const part of raw.message.content) {
          if (part.type === 'tool_result' && part.tool_use_id) {
            toolResultMap.set(part.tool_use_id, {
              content: part.content,
              isError: Boolean(part.is_error),
              subagentTools: raw.subagentTools,
              subagent: raw.subagent,
              toolUseResult: raw.toolUseResult,
            });
          }
        }
      }
    }

    const forkAnchorUuids = collectClaudeForkAnchorUuids(rawMessages, options.running === true);

    const normalized: NormalizedMessage[] = [];
    for (const raw of rawMessages) {
      const messages = this.normalizeMessage(raw, sessionId);
      const rowUuid = readClaudeRowUuid(raw);
      if (rowUuid && forkAnchorUuids.has(rowUuid)) {
        // The anchor belongs on the answer the user reads. A row can normalize
        // into several messages (text + tool_use + thinking), so stamp the last
        // text-bearing one: exactly one message per turn carries the anchor.
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index];
          if (message?.kind === 'text' && message.role === 'assistant') {
            message.forkAnchorId = rowUuid;
            break;
          }
        }
      }
      normalized.push(...messages);
    }

    for (const msg of normalized) {
      if (msg.kind === 'tool_use' && msg.toolId && toolResultMap.has(msg.toolId)) {
        const toolResult = toolResultMap.get(msg.toolId);
        if (!toolResult) {
          continue;
        }

        msg.toolResult = {
          content: typeof toolResult.content === 'string'
            ? toolResult.content
            : JSON.stringify(toolResult.content),
          isError: toolResult.isError,
          toolUseResult: toolResult.toolUseResult,
        };
        msg.subagentTools = toolResult.subagentTools;
        msg.subagent = toolResult.subagent;
      }
    }

    // Everything the transcript draws, and nothing else — so a page of N rows
    // is N rows the user sees, and `total` counts the same thing.
    const transcript = prepareTranscriptMessages(normalized);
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
      // Carried on every page, like the Codex and OpenCode readers do, so the
      // composer's counter tracks the conversation instead of being frozen at
      // whatever it was when the session was opened.
      tokenUsage: summarizeClaudeHistoryTokenUsage(rawMessages, sessionsDb.getSessionById(sessionId)?.model),
      // A crash-interrupted turn's only surviving trace. Derived from the full
      // transcript (not the page) and gated on the run being over, so a live
      // tool call is never reported as interrupted.
      turnInterrupted: readInterruptedTurn(transcript, options.running === true),
    };
  }
}
