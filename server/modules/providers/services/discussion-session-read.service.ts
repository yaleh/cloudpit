/**
 * Reading a discussion session through the providers module.
 *
 * A discussion has TWO identities: the APPLICATION session id the page
 * navigates to (`discussionSessionId`) and the provider-native fork id its
 * transcript lives under (`forkedProviderSessionId`). The sessions table knows
 * neither — the discussion module's persisted lane record is the only authority
 * — so the ordinary `sessionsService` reads cannot answer for it. This module is
 * the one place the providers side resolves the app id through that record and
 * hands the provider reader the fork id, keeping the two identities separate:
 * the route, the response and the URL keep the app id; only the reader sees the
 * fork id.
 *
 * `readDiscussionMessages` and `readDiscussionOutline` are pure adapters over
 * the provider's OWN `fetchHistory`; they do not re-implement a transcript
 * format. `discussionDetails` is the deep-link answer that keeps
 * `useProjectsState` from falling back to an app-less placeholder.
 */
import { readDiscussionSessionPort, type DiscussionSessionTarget } from '@/shared/ports/discussion-session.port.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type { FetchHistoryResult } from '@/shared/types.js';

/** The discussion whose APPLICATION session id is `sessionId` (not a row, not a fork id), or null. */
export async function discussionSessionFor(sessionId: string): Promise<DiscussionSessionTarget | null> {
  return (await readDiscussionSessionPort()?.resolve(sessionId)) ?? null;
}

/** A discussion's details under its APP id; the fork id stays internal. */
export function discussionDetails(identity: DiscussionSessionTarget) {
  const createdAt = identity.createdAt === 0 ? null : new Date(identity.createdAt).toISOString();
  const { discussionId, sessionId, sourceSessionId, anchorId, provider, projectPath, projectId } = identity;
  return {
    sessionId,
    provider,
    summary: 'Discussion',
    createdAt,
    updatedAt: createdAt,
    lastActivity: createdAt,
    isArchived: false,
    discussion: { id: discussionId, sourceSessionId, anchorId, readOnly: true },
    project: {
      // Null only for a discussion created before the project id was recorded;
      // the client then resolves the project by path instead.
      projectId: projectId ?? null,
      path: projectPath,
      fullPath: projectPath,
      displayName: projectPath.split('/').filter(Boolean).pop() ?? '',
    },
  };
}

function readerFor(identity: DiscussionSessionTarget) {
  return readProviderRegistryPort().resolveProvider(identity.provider).sessions;
}

/** One page of the discussion's forked transcript, addressed by the APP id. */
export async function readDiscussionMessages(
  identity: DiscussionSessionTarget,
  sessionId: string,
  limit: number | null,
  offset: number,
): Promise<FetchHistoryResult> {
  const page = await readerFor(identity).fetchHistory(sessionId, {
    limit,
    offset,
    projectPath: identity.projectPath,
    providerSessionId: identity.providerSessionId,
    jsonlPath: identity.jsonlPath,
  });
  const startIndex = Math.max(0, page.total - Math.max(0, offset) - page.messages.length);
  return { ...page, startIndex, messages: page.messages.map((message) => ({ ...message, sessionId })) };
}

/** The discussion's user-turn outline, read from the same forked transcript. */
export async function readDiscussionOutline(
  identity: DiscussionSessionTarget,
  sessionId: string,
): Promise<{ total: number; turns: Array<{ id: string; index: number; timestamp?: string; preview: string }> }> {
  const full = await readerFor(identity).fetchHistory(sessionId, {
    limit: null,
    offset: 0,
    projectPath: identity.projectPath,
    providerSessionId: identity.providerSessionId,
    jsonlPath: identity.jsonlPath,
  });
  const turns = full.messages.flatMap((message, index) => (
    message.kind === 'text' && message.role === 'user' && !message.origin
      ? [{ id: message.transcriptAnchorId ?? message.id, index, timestamp: message.timestamp, preview: (message.content ?? '').slice(0, 80) }]
      : []
  ));
  return { total: full.total, turns };
}
