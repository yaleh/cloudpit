/**
 * Discussion lane — the SERVER-OWNED read-only tool policy.
 *
 * A discussion is a branch of an existing conversation that may keep reading the
 * work but must never write it. "Read-only" here is a tool-level denial:
 *
 *   · `allowedTools` is only the AUTO-APPROVE list. A tool outside it still
 *     reaches `canUseTool` and a person can approve it, so on its own it cannot
 *     state "never".
 *   · `permissionMode` alone is a coarse preset — and `bypassPermissions` is the
 *     opposite of read-only — so it cannot state "only these tools" either.
 *   · `disallowedTools` is the option the runtime consults BEFORE it asks
 *     anybody: `claude-runtime.provider.ts`'s `canUseTool` answers
 *     `{behavior: 'deny'}` for every non-interactive tool that matches this list,
 *     whatever the permission mode is, and the same list travels to the CLI as an
 *     SDK launch option. The denial is therefore at the tool layer, not in the
 *     prompt.
 *
 * So the policy is stated in the two server-owned channels that survive a
 * resume (`toolsSettings.allowedTools` / `toolsSettings.disallowedTools`), and
 * `permissionMode` is pinned to `default`. There is deliberately NO branch here
 * that accepts a caller's mode, a `readOnly: false`, or a `skipPermissions`
 * flag: `applyDiscussionReadOnlyPolicy` has exactly one outcome, so there is
 * nothing to flip to get write access back.
 *
 * The allowlist is a closed set — `Read`/`Glob`/`Grep` plus explicitly named
 * read-only MCP tools. Every other mounted tool is denied when the caller hands
 * the server-side inventory over (`mountedToolNames`), which is what covers a
 * writable MCP tool whose alias cannot be known ahead of time; a static deny
 * list would miss it. `discussionToolVerdict` is the single reading both the
 * deny list and a future `canUseTool` hook can share.
 */

/** One `toolsSettings` shape the provider runtime reads (the subset this policy owns). */
export type DiscussionToolsSettings = {
  allowedTools: string[];
  disallowedTools: string[];
  skipPermissions: boolean;
};

/**
 * The options bag a discussion turn launches with.
 *
 * These are the server-owned fields a provider start/resume consumes; the
 * policy never trusts a caller to have set the tool fields itself, because the
 * lane rebuilds them from this bag on every turn.
 */
export type DiscussionTurnOptions = {
  sessionId: string;
  /** Provider-native session id — present when the turn resumes the forked transcript. */
  providerSessionId?: string;
  cwd?: string;
  projectPath?: string;
  model?: string;
  effort?: string;
  modelProviderId?: string | null;
  permissionMode?: string;
  toolsSettings?: Partial<DiscussionToolsSettings>;
  /**
   * The server-side inventory of tools mounted for this turn (`mcp__alias__tool`
   * spellings included). Supplying it can only ADD denials: anything outside the
   * read-only allowlist is named in `disallowedTools`. Omitting it falls back to
   * the static deny list of built-in write/exec tools.
   */
  mountedToolNames?: readonly string[];
};

/** The policy's one output shape. */
export type DiscussionReadOnlyTurnOptions = DiscussionTurnOptions & {
  permissionMode: 'default';
  toolsSettings: DiscussionToolsSettings;
  discussionReadOnly: true;
  readOnlyPolicyVersion: number;
};

/** The policy contract version, carried on every launch so a resume can be audited. */
export const DISCUSSION_READ_ONLY_POLICY_VERSION = 1;

/** The ONLY built-in tools a discussion turn may use. */
export const DISCUSSION_READ_ONLY_TOOLS: readonly string[] = Object.freeze([
  'Read',
  'Glob',
  'Grep',
]);

/**
 * Built-in tools that write the workspace, execute a process/agent, or change
 * the conversation's mode. Named explicitly so the denial is readable evidence
 * even when no mounted inventory is supplied.
 */
export const DISCUSSION_DENIED_BUILTIN_TOOLS: readonly string[] = Object.freeze([
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Bash',
  'BashOutput',
  'KillShell',
  'KillBash',
  'Agent',
  'Task',
  'Workflow',
  'Skill',
  'SlashCommand',
  'TodoWrite',
  'ExitPlanMode',
  'WebFetch',
  'WebSearch',
]);

/**
 * The MCP tool BASE names (the last `__` segment of `mcp__<alias>__<name>`) that
 * are read-only. Only these may appear in a discussion turn's allowlist; every
 * other mounted `mcp__…` tool is denied by {@link applyDiscussionReadOnlyPolicy}.
 */
export const DISCUSSION_READ_ONLY_MCP_TOOLS: readonly string[] = Object.freeze([
  'task_get',
  'task_list',
  'task_check',
  'goal_get',
  'goal_list',
  'adr_get',
  'adr_list',
  'meta_get',
  'meta_list',
  'gate_list',
  'gate_log',
  'action_list',
  'driver_log',
  'projects_list',
  'sessions_list',
  'session_get',
  'session_read',
  'session_search',
  'run_get',
  'approvals_list',
  'cockpit_card',
  'cockpit_card_brief',
  'cockpit_cards',
  'overview',
  'quay_snapshot',
  'ui_clients_list',
  'ui_last_opened_session',
  'ui_selected_text',
  'ui_visible_context',
]);

const MCP_TOOL_PREFIX = 'mcp__';

/** The base name of an MCP tool (`mcp__plugin_quay_quay__task_write` → `task_write`). */
function mcpToolBaseName(toolName: string): string | null {
  if (!toolName.startsWith(MCP_TOOL_PREFIX)) return null;
  const separator = toolName.lastIndexOf('__');
  // `mcp__x` (no second separator) has no readable tool name; treat it as not read-only.
  if (separator <= MCP_TOOL_PREFIX.length - 1) return null;
  const base = toolName.slice(separator + 2);
  return base === '' ? null : base;
}

/** Whether an MCP tool name is one of the explicitly declared read-only tools. */
export function isReadOnlyMcpTool(toolName: string): boolean {
  const base = mcpToolBaseName(toolName);
  return base !== null && DISCUSSION_READ_ONLY_MCP_TOOLS.includes(base);
}

/**
 * The single allow/deny reading for a tool in a discussion lane.
 *
 * Closed-world: only the declared read-only built-ins and read-only MCP tools
 * are allowed; everything else — including a tool this build has never heard of
 * — is denied. That is what makes the lane read-only by construction rather
 * than by enumerating today's dangerous tools.
 */
export function discussionToolVerdict(toolName: string): 'allow' | 'deny' {
  if (DISCUSSION_READ_ONLY_TOOLS.includes(toolName)) return 'allow';
  if (isReadOnlyMcpTool(toolName)) return 'allow';
  return 'deny';
}

/**
 * Applies the discussion read-only policy to a turn's launch options.
 *
 * Called on a discussion's FIRST launch AND on every resume, because a resumed
 * process is a new `query()` call that reads its options from scratch — a
 * policy applied only at creation would be absent exactly when a cold start
 * reopens the lane. Pure and idempotent: applying it twice yields the same bag,
 * so a caller cannot weaken it by passing a previously-policied bag back in.
 */
export function applyDiscussionReadOnlyPolicy(
  options: DiscussionTurnOptions,
): DiscussionReadOnlyTurnOptions {
  const mounted = options.mountedToolNames ?? [];
  const disallowed = new Set<string>(DISCUSSION_DENIED_BUILTIN_TOOLS);

  for (const toolName of mounted) {
    if (discussionToolVerdict(toolName) === 'deny') disallowed.add(toolName);
  }

  // Inherited denials are kept (tightening is always safe); inherited allows are
  // NOT kept — the allowlist is the policy's, never the caller's.
  for (const inherited of options.toolsSettings?.disallowedTools ?? []) {
    disallowed.add(inherited);
  }

  return {
    ...options,
    permissionMode: 'default',
    toolsSettings: {
      allowedTools: [...DISCUSSION_READ_ONLY_TOOLS],
      disallowedTools: [...disallowed],
      skipPermissions: false,
    },
    discussionReadOnly: true,
    readOnlyPolicyVersion: DISCUSSION_READ_ONLY_POLICY_VERSION,
  };
}
