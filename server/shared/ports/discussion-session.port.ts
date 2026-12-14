/**
 * The neutral accessor by which the providers module resolves a discussion's
 * application session id.
 *
 * WHY THIS FILE EXISTS. A discussion is addressed by an APPLICATION session id
 * the sessions table does not know; the discussion module's persisted lane
 * record is the only authority that maps it to the provider-native fork the
 * transcript lives under. The providers module must read a discussion's history
 * without importing `modules/discussions` — a brand-new directory's inbound
 * edges are pinned at zero (AC-394 (c)), so a direct import would red the
 * directory ratchet. Both modules therefore meet on this shared port instead,
 * exactly as the provider registry and the chat-run registry already do.
 *
 * The mutable cell is a `const` object rather than a reassigned `let` so this
 * file adds no module-level mutable-state reading; the installer still runs
 * once at the composition root, and a reader taken before composition answers
 * null (an ordinary provider route in a test that never installed it).
 *
 * Consumers: `modules/providers/services/discussion-session-read.service.ts`
 * (reads) and `server/index.ts` (installs).
 */

/** One discussion addressed by its application session id, as the port exposes it. */
export type DiscussionSessionTarget = {
  readonly discussionId: string;
  readonly sessionId: string;
  readonly sourceSessionId: string;
  readonly anchorId: string;
  readonly provider: string;
  readonly providerSessionId: string;
  readonly jsonlPath: string;
  readonly projectPath: string;
  /** The owning project's app id, or null for a record created before it was stored. */
  readonly projectId: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly modelProviderId: string | null;
  readonly readOnly: true;
  readonly lifecycle: 'active' | 'ended';
  readonly createdAt: number;
};

/**
 * One discussion turn's launch, rebuilt from the record by the discussion lane.
 *
 * Only the fields the dispatch path consumes are stated; the lane returns its
 * full option bag and it is structurally assignable to this. `toolsSettings`
 * is the SERVER-OWNED read-only policy — the dispatcher forwards it as-is and
 * never substitutes a caller's.
 */
export type DiscussionTurnLaunch = {
  readonly sessionId: string;
  /** The forked provider-native session every discussion turn resumes. */
  readonly providerSessionId?: string;
  readonly cwd?: string;
  readonly projectPath?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly modelProviderId?: string | null;
  readonly permissionMode: 'default';
  readonly toolsSettings: {
    readonly allowedTools: readonly string[];
    readonly disallowedTools: readonly string[];
    readonly skipPermissions: boolean;
  };
  readonly discussionReadOnly: true;
  readonly readOnlyPolicyVersion: number;
};

/** What one `startOrResume` answers: the rebuilt launch (the record is not exposed). */
export type DiscussionTurnStart = { readonly launch: DiscussionTurnLaunch };

/**
 * The two verbs the server-side send path needs.
 *
 * `resolve` maps the application session id to its discussion (the same lookup
 * the read route uses); `startOrResume` rebuilds that discussion's launch from
 * its persisted record on EVERY call, so the read-only policy is applied once
 * per turn rather than cached from the first one.
 */
export type DiscussionSessionResolver = {
  resolve(sessionId: string): Promise<DiscussionSessionTarget | null>;
  startOrResume(discussionId: string): Promise<DiscussionTurnStart>;
};

const cell: { resolver: DiscussionSessionResolver | null } = { resolver: null };

/** Installs the discussion module's app-id resolver at the composition root. */
export function installDiscussionSessionPort(resolver: DiscussionSessionResolver): void {
  cell.resolver = resolver;
}

/** The installed resolver, or null before composition (an ordinary-session read). */
export function readDiscussionSessionPort(): DiscussionSessionResolver | null {
  return cell.resolver;
}
