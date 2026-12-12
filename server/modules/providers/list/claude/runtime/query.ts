import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { query } from '@anthropic-ai/claude-agent-sdk';

import {
  createNotificationEvent,
  notifyBackgroundWorkCompleted,
  notifyRunFailed,
  notifyRunStopped,
  notifyUserIfEnabled,
} from '@/modules/notifications/index.js';
import { resolveModelContextWindowRow } from '@/modules/providers/services/runtime/model-launch-spec.service.js';
import {
  ClaudeSessionOccupiedError,
  createCompleteMessage,
  createNormalizedMessage,
  findBackgroundSessionOwner,
  resolveClaudeConfigDir,
} from '@/shared/utils.js';
import type { AnyRecord, ProviderRuntimeContext, ProviderRuntimeWriter } from '@/shared/types.js';

import {
  TOOLS_REQUIRING_INTERACTION,
  classifyMissingApproval,
  createRequestId,
  getPendingApprovalsForSession,
  matchesToolPermission,
  readApprovalDecision,
  requestClientToolDecision,
  resolveToolApproval,
} from './approvals.js';
import { forwardNormalizedFrames } from './activity.js';
import { buildPromptMessages, createHeldPromptStream, startsBackgroundWork } from './background-work.js';
import { CLAUDE_PREDEFINED_MODELS } from './claude-models.provider.js';
import { BG_WAIT_CEILING_MS, mapCliOptionsToSDK, resolveClaudeSessionTitle } from './query-options.js';
import {
  addSession,
  claudeQueryFactory,
  type ClaudeQuery,
  getAllSessions,
  getSession,
  isSupersededInstance,
  removeSession,
  runtimeState,
} from './state.js';
import { transformMessage } from './stream-blocks.js';
import { extractCumulativeTokenBudget, extractTokenBudget } from './token-budget.js';

/**
 * Loads MCP server configurations from ~/.claude.json
 * @param {string} cwd - Current working directory for project-specific configs
 * @returns {Object|null} MCP servers object or null if none found
 */
async function loadMcpConfig(cwd: string | null | undefined): Promise<AnyRecord | null> {
  try {
    const claudeConfigPath = path.join(os.homedir(), '.claude.json');

    // Check if config file exists
    try {
      await fs.access(claudeConfigPath);
    } catch (error) {
      // File doesn't exist, return null
      // No config file
      return null;
    }

    // Read and parse config file
    let claudeConfig;
    try {
      const configContent = await fs.readFile(claudeConfigPath, 'utf8');
      claudeConfig = JSON.parse(configContent);
    } catch (error) {
      console.error('Failed to parse ~/.claude.json:', (error as Error).message);
      return null;
    }

    // Extract MCP servers (merge global and project-specific)
    let mcpServers = {};

    // Add global MCP servers
    if (claudeConfig.mcpServers && typeof claudeConfig.mcpServers === 'object') {
      mcpServers = { ...claudeConfig.mcpServers };
      // Global MCP servers loaded
    }

    // Add/override with project-specific MCP servers
    if (claudeConfig.claudeProjects && cwd) {
      const projectConfig = claudeConfig.claudeProjects[cwd];
      if (projectConfig && projectConfig.mcpServers && typeof projectConfig.mcpServers === 'object') {
        mcpServers = { ...mcpServers, ...projectConfig.mcpServers };
        // Project MCP servers merged
      }
    }

    // Return null if no servers found
    if (Object.keys(mcpServers).length === 0) {
      return null;
    }
    return mcpServers;
  } catch (error) {
    console.error('Error loading MCP config:', (error as Error).message);
    return null;
  }
}

/**
 * Executes a Claude query using the SDK
 * @param {string} command - User prompt/command
 * @param {Object} options - Query options
 * @param {Object} ws - WebSocket connection
 * @param {Object} context - Provider-scoped model, session, and auth lookups
 * @returns {Promise<void>}
 */
async function queryClaudeSDK(
  command: string,
  options: AnyRecord = {},
  ws: ProviderRuntimeWriter,
  context: ProviderRuntimeContext,
): Promise<void> {
  const { sessionId, sessionSummary } = options;
  // Callers pass the stable app session id; the SDK only understands the
  // provider-native id recorded on the session row.
  const providerSessionId = context.resolveProviderSessionId(sessionId);
  // Provider-native id as the SDK reports it (starts as the resume id, or is
  // captured from the stream for brand-new sessions).
  let capturedSessionId = providerSessionId;
  let sessionCreatedSent = false;
  // Process-map key: the app session id when the caller supplied one, else
  // the provider-native id once captured (legacy/direct API callers).
  const sessionKey = () => sessionId || capturedSessionId || null;

  const emitNotification = (event: AnyRecord) => {
    notifyUserIfEnabled({
      userId: ws?.userId || null,
      writer: ws,
      event
    } as unknown as Parameters<typeof notifyUserIfEnabled>[0]);
  };

  // Closes the held stdin stream so the CLI can wind down. Replaced once the
  // stream exists; the finally block calls it no matter how the run ends.
  let releasePromptStream = () => {};
  let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  // The client is told the turn is over as soon as `result` lands, even though
  // the process lingers, so the UI never waits out the idle hold.
  let turnCompleteSent = false;
  // Set when a turn starts background work, cleared when the next `result`
  // arrives — only turns with work still outstanding hold their process open.
  let backgroundWorkPending = false;
  // True while the process is being held open for background work, so a later
  // `result` can be recognised as that work reporting back.
  let heldForBackgroundWork = false;
  // Set once a turn publishes a budget read from an assistant message, so the
  // turn-ending `result` is only mined for usage when nothing better arrived.
  let assistantBudgetSent = false;
  const modelContextWindow = resolveModelContextWindowRow('claude', options.model);

  // A new turn supersedes any earlier one still holding this session's process
  // open, so held runs cannot stack up across a conversation.
  if (sessionKey()) {
    getSession(sessionKey())?.releaseInput?.();
  }

  // Arms (or re-arms) the idle countdown that eventually closes stdin.
  const scheduleRelease = () => {
    if (idleReleaseTimer) {
      clearTimeout(idleReleaseTimer);
      idleReleaseTimer = null;
    }
    idleReleaseTimer = setTimeout(() => {
      idleReleaseTimer = null;
      releasePromptStream();
    }, BG_WAIT_CEILING_MS);
    // Never let the hold keep the server process alive on its own.
    idleReleaseTimer.unref?.();
  };

  // Hoisted above the try so the catch's cleanup can tell whether this run
  // still owns the activeSessions entry (or was superseded by a newer run).
  let queryInstance: ClaudeQuery | null = null;

  try {
    // The occupancy gate: a conversation a Claude Code background job is running
    // cannot be resumed — the CLI exits 1 and says so only on stderr, which this
    // path drops — so the run is refused here, before the option bag is built or
    // a query is created. It is the same reader and the same refusal the resident
    // launch uses (see `findBackgroundSessionOwner`), so both server paths answer
    // "occupied" with one sentence. The throw stays inside this `try` on purpose:
    // the `catch` below turns it into the run's own error frame plus terminal
    // complete, which is the exit every other launch failure already takes, so
    // the user reads the refusal rather than an opaque `exited with code 1`.
    //
    // Asked only when this turn would really resume. A brand-new conversation
    // (no provider session id) and a turn explicitly starting over
    // (`resumeFromScratch`) share no session with any background job, so neither
    // can be about one.
    if (providerSessionId && !options.resumeFromScratch) {
      const occupant = findBackgroundSessionOwner(resolveClaudeConfigDir(), providerSessionId);
      if (occupant) {
        throw new ClaudeSessionOccupiedError(occupant);
      }
    }

    const resolvedModel = await context.resolveResumeModel(sessionId, options.model);
    let effortModels = CLAUDE_PREDEFINED_MODELS;
    try {
      effortModels = await context.getProviderModels();
    } catch (error) {
      console.warn('[Claude SDK] Unable to load provider models for effort validation:', error);
    }

    // Read before the option bag is built, because the SDK takes the title as a
    // launch option rather than after the process is up. A brand-new session has
    // no provider id at this point, so this returns without a disk read and the
    // round that creates the session is left to generate its own title.
    const sessionTitle = await resolveClaudeSessionTitle(providerSessionId, options.cwd);

    const sdkOptions = mapCliOptionsToSDK({
      ...options,
      providerSessionId,
      sessionTitle,
      model: resolvedModel || options.model,
      effortModels,
    });

    const mcpServers = await loadMcpConfig(options.cwd);
    if (mcpServers) {
      sdkOptions.mcpServers = mcpServers;
    }

    // Every turn uses streaming input so stdin stays open past the turn's
    // `result`. The message list is reusable, but each query attempt needs its
    // own stream because an async generator cannot be replayed once consumed.
    const promptMessages = await buildPromptMessages(command, options.images, options.files, options.cwd);

    sdkOptions.hooks = {
      Notification: [{
        matcher: '',
        hooks: [async (input: AnyRecord) => {
          const message = typeof input?.message === 'string' ? input.message : 'Claude requires your attention.';
          // Notifications are app-facing, so they carry the app session id.
          emitNotification(createNotificationEvent({
            provider: 'claude',
            sessionId: sessionId || capturedSessionId || null,
            kind: 'action_required',
            code: 'agent.notification',
            meta: { message, sessionName: sessionSummary },
            severity: 'warning',
            requiresUserAction: true,
            dedupeKey: `claude:hook:notification:${sessionId || capturedSessionId || 'none'}:${message}`
          } as unknown as Parameters<typeof createNotificationEvent>[0]));
          return {};
        }]
      }]
    };

    // In 'bypassPermissions' the mode's own answer for an ordinary tool is
    // `allow` — but this callback is asked anyway, and it is asked about
    // human-facing tools too. E8 measured that: under `permissionMode:
    // bypassPermissions` an `AskUserQuestion` still reached `canUseTool` (called
    // once, with `AskUserQuestion` as the tool name), so an interactive tool is
    // interceptable here rather than resolved away before the callback runs. An
    // earlier comment at this spot claimed the opposite — that the SDK resolves
    // approval at the permission-mode step and skips the callback for interactive
    // tools — and E8 falsifies it (`docs/proposals/claude-resident-sessions-experiments.md`
    // §E8). The order below is what that reading buys: `requiresInteraction` is
    // checked *first*, so the bypass branch never short-circuits a tool that
    // needs a person.
    sdkOptions.canUseTool = async (toolName: string, input: unknown, context: AnyRecord) => {
      const requiresInteraction = TOOLS_REQUIRING_INTERACTION.has(toolName);

      if (!requiresInteraction) {
        if (sdkOptions.permissionMode === 'bypassPermissions') {
          return { behavior: 'allow', updatedInput: input };
        }

        const isDisallowed = (sdkOptions.disallowedTools || []).some((entry: string) =>
          matchesToolPermission(entry, toolName, input)
        );
        if (isDisallowed) {
          return { behavior: 'deny', message: 'Tool disallowed by settings' };
        }

        const isAllowed = (sdkOptions.allowedTools || []).some((entry: string) =>
          matchesToolPermission(entry, toolName, input)
        );
        if (isAllowed) {
          return { behavior: 'allow', updatedInput: input };
        }
      }

      const requestId = createRequestId();
      const decision = await requestClientToolDecision({
        toolName,
        input,
        requiresInteraction,
        requestId,
        ws,
        emitNotification,
        sessionId: sessionId || capturedSessionId || null,
        sessionSummary,
        signal: context?.signal,
      });
      if (!decision) {
        return { behavior: 'deny', message: 'Permission request timed out' };
      }

      if (decision.cancelled) {
        return { behavior: 'deny', message: 'Permission request cancelled' };
      }

      if (decision.allow) {
        if (decision.rememberEntry && typeof decision.rememberEntry === 'string') {
          if (!sdkOptions.allowedTools.includes(decision.rememberEntry)) {
            sdkOptions.allowedTools.push(decision.rememberEntry);
          }
          if (Array.isArray(sdkOptions.disallowedTools)) {
            sdkOptions.disallowedTools = sdkOptions.disallowedTools.filter(entry => entry !== decision.rememberEntry);
          }
        }
        return { behavior: 'allow', updatedInput: decision.updatedInput ?? input };
      }

      return { behavior: 'deny', message: decision.message ?? 'User denied tool use' };
    };

    let heldPrompt = createHeldPromptStream(promptMessages);
    releasePromptStream = heldPrompt.release;
    try {
      queryInstance = claudeQueryFactory.current({
        prompt: heldPrompt.stream,
        options: sdkOptions
      } as unknown as Parameters<typeof query>[0]);
    } catch (hookError) {
      // Older/newer SDK versions may not accept hook shapes yet.
      // Keep notification behavior operational via runtime events even if hook registration fails.
      console.warn('Failed to initialize Claude query with hooks, retrying without hooks:', (hookError as Error)?.message || hookError);
      delete sdkOptions.hooks;
      // Discard the abandoned stream and build a fresh one for the retry.
      heldPrompt.release();
      heldPrompt = createHeldPromptStream(promptMessages);
      releasePromptStream = heldPrompt.release;
      queryInstance = claudeQueryFactory.current({
        prompt: heldPrompt.stream,
        options: sdkOptions
      } as unknown as Parameters<typeof query>[0]);
    }

    // Track the query instance for abort capability
    if (sessionKey()) {
      addSession(sessionKey(), queryInstance, ws, releasePromptStream);
    }

    // Process streaming messages
    console.log('Starting async generator loop for session:', capturedSessionId || 'NEW');
    for await (const message of queryInstance as AsyncIterable<AnyRecord>) {
      // Capture session ID from first message
      if (message.session_id && !capturedSessionId) {

        capturedSessionId = message.session_id;
        addSession(sessionKey(), queryInstance, ws, releasePromptStream);

        // Set session ID on writer
        if (ws.setSessionId && typeof ws.setSessionId === 'function') {
          ws.setSessionId(capturedSessionId as string);
        }

        // Send session-created event only once for sessions with nothing to resume
        if (!providerSessionId && !sessionCreatedSent) {
          sessionCreatedSent = true;
          ws.send(createNormalizedMessage({ kind: 'session_created', newSessionId: capturedSessionId, sessionId: capturedSessionId, provider: 'claude' }));
        }
      } else {
        // session_id already captured
      }

      // Transform and normalize message via adapter
      const transformedMessage = transformMessage(message);
      // Id the frames are routed by: the provider-native id once the SDK has
      // revealed it, so a `session_created` event and the frames that follow it
      // agree.
      const sid = capturedSessionId || sessionId || null;
      // Id the turn phase is keyed by: the *app session id* the activity
      // heartbeat reads back with. `sessionId` is that id (callers pass the
      // stable app session id); a legacy/direct API caller with none falls back
      // to the provider id, which is all it has.
      const turnSessionId = sessionId || capturedSessionId || null;

      // Normalize this SDK event and hand each resulting frame to the writer.
      // The loop is extracted so the seam itself is covered by a fake-writer test.
      forwardNormalizedFrames({
        transformedMessage,
        sessionId: sid,
        turnSessionId,
        normalizeMessage: context.normalizeMessage,
        writer: ws
      });

      // Extract and send token budget updates from assistant usage payloads,
      // falling back to the turn's cumulative bill only for SDK builds that
      // report no per-assistant usage at all.
      // The selected model entry's CLAUDE_CODE_MAX_CONTEXT_TOKENS row is the only per-model window source.
      const tokenBudgetData = extractTokenBudget(message, modelContextWindow)
        || (assistantBudgetSent ? null : extractCumulativeTokenBudget(message, modelContextWindow));
      if (tokenBudgetData) {
        if (message.type === 'assistant') {
          assistantBudgetSent = true;
        }
        ws.send(createNormalizedMessage({ kind: 'status', text: 'token_budget', tokenBudget: tokenBudgetData, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
      }

      if (startsBackgroundWork(message)) {
        backgroundWorkPending = true;
      }

      if (message.type === 'result') {
        // The turn is done as far as the client is concerned.
        const abortPending = sessionKey() ? runtimeState.isSessionAborted(sessionKey()) : false;
        if (!turnCompleteSent && !abortPending) {
          turnCompleteSent = true;
          ws.send(createCompleteMessage({ provider: 'claude', sessionId: capturedSessionId || sessionId || null, exitCode: 0 }));
          notifyRunStopped({
            userId: ws?.userId || null,
            provider: 'claude',
            sessionId: sessionId || capturedSessionId || null,
            sessionName: sessionSummary,
            stopReason: 'completed'
          });
        } else if (heldForBackgroundWork && !abortPending) {
          // A result after the turn already reported complete means the work we
          // held the process open for has finished and pushed a follow-up turn.
          notifyBackgroundWorkCompleted({
            userId: ws?.userId || null,
            provider: 'claude',
            sessionId: sessionId || capturedSessionId || null,
            sessionName: sessionSummary
          });
        }
        if (backgroundWorkPending) {
          // Work started during this turn is still running. Hold the process
          // open so it can finish and report back in a follow-up turn; the
          // ceiling is only a backstop for work that never reports.
          backgroundWorkPending = false;
          heldForBackgroundWork = true;
          scheduleRelease();
        } else {
          // Either nothing was backgrounded, or the background work just
          // reported in — let the CLI exit now, as it always has.
          heldForBackgroundWork = false;
          releasePromptStream();
        }
      } else if (idleReleaseTimer) {
        // Background activity after the turn — push the countdown back out.
        scheduleRelease();
      }
    }

    // Clean up session on completion — only while this run still owns the map
    // entry. A superseding run may have replaced it, and deleting here would
    // strand that run.
    if (sessionKey() && getSession(sessionKey())?.instance === queryInstance) {
      removeSession(sessionKey());
    }

    // A superseded run winds down silently: the map entry, the abort flag,
    // and all client-facing events belong to the run that replaced it.
    const superseded = isSupersededInstance(queryInstance!);

    // Send the terminal completion event — skipped for aborted runs, whose
    // terminal `complete` (aborted: true) was already sent by abort-session, and
    // for runs that already reported completion when their `result` arrived.
    const wasAborted = !superseded && sessionKey() ? runtimeState.consumeSessionAborted(sessionKey()) : false;
    if (!turnCompleteSent && !superseded) {
      turnCompleteSent = true;
      if (!wasAborted) {
        ws.send(createCompleteMessage({ provider: 'claude', sessionId: capturedSessionId || sessionId || null, exitCode: 0 }));
      }
      notifyRunStopped({
        userId: ws?.userId || null,
        provider: 'claude',
        sessionId: sessionId || capturedSessionId || null,
        sessionName: sessionSummary,
        stopReason: wasAborted ? 'aborted' : 'completed'
      });
    }
    // Complete

  } catch (error) {
    console.error('SDK query error:', error);

    // Clean up session on error — only while this run still owns the map entry
    // (a superseding run may have replaced it).
    if (sessionKey() && getSession(sessionKey())?.instance === queryInstance) {
      removeSession(sessionKey());
    }

    if (isSupersededInstance(queryInstance!)) {
      // Interrupted because a newer run took over this session id; that run
      // owns the abort flag and all further client-facing events.
      return;
    }

    const wasAborted = sessionKey() ? runtimeState.consumeSessionAborted(sessionKey()) : false;
    if (wasAborted) {
      // The abort already produced the terminal complete; a generator throw
      // caused by interrupt() is expected noise, not a user-facing error.
      return;
    }

    // Check if Claude CLI is installed for a clearer error message
    const installed = await context.isProviderInstalled();
    const errorContent = !installed
      ? 'Claude Code is not installed. Please install it first: https://docs.anthropic.com/en/docs/claude-code'
      : (error as Error).message;

    // Send error to WebSocket, then the terminal complete. A run that already
    // reported completion and then failed during its post-turn hold still
    // surfaces the error, but must not emit a second terminal complete.
    ws.send(createNormalizedMessage({ kind: 'error', content: errorContent, sessionId: capturedSessionId || sessionId || null, provider: 'claude' }));
    if (!turnCompleteSent) {
      ws.send(createCompleteMessage({ provider: 'claude', sessionId: capturedSessionId || sessionId || null, exitCode: 1 }));
    }
    notifyRunFailed({
      userId: ws?.userId || null,
      provider: 'claude',
      sessionId: sessionId || capturedSessionId || null,
      sessionName: sessionSummary,
      error
    });
  } finally {
    // Always close stdin — otherwise an aborted or failed run leaves the CLI
    // process (and its MCP servers) alive until the server exits.
    if (idleReleaseTimer) {
      clearTimeout(idleReleaseTimer);
      idleReleaseTimer = null;
    }
    releasePromptStream();
  }
}

/**
 * Aborts an active SDK session
 * @param {string} sessionId - Session identifier
 * @returns {boolean} True if session was aborted, false if not found
 */
async function abortClaudeSDKSession(sessionId: string): Promise<boolean> {
  const session = getSession(sessionId);

  if (!session) {
    console.log(`Session ${sessionId} not found`);
    return false;
  }

  try {
    console.log(`Aborting SDK session: ${sessionId}`);

    // Mark before interrupting so the run loop knows not to emit its own
    // terminal complete (the abort handler sends the aborted one).
    runtimeState.markSessionAborted(sessionId);

    // Call interrupt() on the query instance
    await session.instance.interrupt();

    // Release the held stdin stream; without this the CLI stays up for the rest
    // of the post-turn hold even though the user cancelled.
    session.releaseInput?.();

    // Update session status
    session.status = 'aborted';

    // Clean up session
    removeSession(sessionId);

    return true;
  } catch (error) {
    console.error(`Error aborting session ${sessionId}:`, error);
    // The run keeps going; let it emit its own terminal complete.
    runtimeState.clearSessionAborted(sessionId);
    return false;
  }
}

/**
 * Stops one named background task a per-run Claude process is running.
 *
 * The per-run twin of the resident driver's `stopTask`, and deliberately *not*
 * `abortClaudeSDKSession`: a stop asks the SDK to end the named task and leaves
 * the turn, the run and the held stdin alone, while aborting ends all of them.
 * The held input is therefore never released and the session is never removed —
 * the run keeps going, and only the task is asked to end.
 *
 * Returns `true` when a live per-run session's query was really asked, and
 * `false` when there is no such session or its query exposes no stop verb. As in
 * the resident path, a `true` is only "the request landed": whether the task
 * really stopped is read from the task table's `stopped`, which the
 * `task_notification(stopped)` frame drives.
 *
 * @param {string} sessionId - App session identifier
 * @param {string} taskId - The background task the SDK named
 * @returns {Promise<boolean>} Whether the request was placed on a live process
 */
async function stopClaudeSDKTask(sessionId: string, taskId: string): Promise<boolean> {
  const session = getSession(sessionId);
  const stop = session?.instance?.stopTask;
  if (!session || typeof stop !== 'function') {
    return false;
  }
  await stop.call(session.instance, taskId);
  return true;
}

/**
 * Turns one named *foreground* tool of a per-run Claude process into a background
 * task.
 *
 * The per-run twin of the resident driver's `background`, and deliberately *not*
 * `abortClaudeSDKSession`: backgrounding asks the SDK to promote the named
 * foreground `tool_use` to a background task and leaves the turn, the run and the
 * held stdin in place — the turn keeps running and the tool keeps running, only
 * now detached. The held input is therefore never released and the session is
 * never removed; the run keeps going.
 *
 * The SDK's own boolean is the whole answer and it is consumed as-is: `true` when
 * the process agrees the named `toolUseId` was a foreground tool it has now
 * backgrounded, `false` when it does not (or the session has no live query, or
 * the query exposes no `backgroundTasks` verb). The caller — the runtime
 * gateway — maps `false` to `no-foreground-match`, so a `false` here is read as
 * "there was no matching foreground tool", never as a placed request. Whether the
 * task then *appears* in the task table is the reducer's business: it is written
 * from the `task_started` + `task_updated{is_backgrounded:true}` frames the CLI
 * emits, never from this call's return.
 *
 * @param {string} sessionId - App session identifier
 * @param {string} toolUseId - The foreground tool's `tool_use.id`
 * @returns {Promise<boolean>} Whether the SDK reported a matching foreground tool
 */
async function backgroundClaudeSDKTask(sessionId: string, toolUseId: string): Promise<boolean> {
  const session = getSession(sessionId);
  const background = session?.instance?.backgroundTasks;
  if (!session || typeof background !== 'function') {
    return false;
  }
  return (await background.call(session.instance, toolUseId)) === true;
}

/**
 * Checks if an SDK session is currently active
 * @param {string} sessionId - Session identifier
 * @returns {boolean} True if session is active
 */
function isClaudeSDKSessionActive(sessionId: string): boolean | undefined {
  const session = getSession(sessionId);
  return session && session.status === 'active';
}

/**
 * Gets all active SDK session IDs
 * @returns {Array<string>} Array of active session IDs
 */
function getActiveClaudeSDKSessions(): string[] {
  return getAllSessions();
}

/**
 * Reconnect a session's WebSocketWriter to a new raw WebSocket.
 * Called when client reconnects (e.g. page refresh) while SDK is still running.
 * @param {string} sessionId - The session ID
 * @param {Object} newRawWs - The new raw WebSocket connection
 * @returns {boolean} True if writer was successfully reconnected
 */
function reconnectSessionWriter(sessionId: string, newRawWs: unknown): boolean {
  const session = getSession(sessionId);
  if (!session?.writer?.updateWebSocket) return false;
  session.writer.updateWebSocket(newRawWs);
  console.log(`[RECONNECT] Writer swapped for session ${sessionId}`);
  return true;
}

export const claudeRuntime = {
  run: queryClaudeSDK,
  abort: abortClaudeSDKSession,
  // The per-run control-plane verbs `provider-runtime.service` reaches through
  // `IProvider.runtime`; they are read structurally (as optional methods) so the
  // shared runtime interface is not widened for one provider's capabilities.
  stopTask: stopClaudeSDKTask,
  backgroundTask: backgroundClaudeSDKTask,
  permissions: {
    resolve: resolveToolApproval,
    listPending: getPendingApprovalsForSession,
    classifyMissingApproval,
    // Lets `chat-control.service.ts` tell a request another caller already
    // decided (its id is in the ledger) from one that was never here at all.
    readApprovalDecision,
  },
};

// Export public API
export {
  queryClaudeSDK,
  abortClaudeSDKSession,
  stopClaudeSDKTask,
  backgroundClaudeSDKTask,
  isClaudeSDKSessionActive,
  getActiveClaudeSDKSessions,
  reconnectSessionWriter,
  extractTokenBudget,
  extractCumulativeTokenBudget,
  // Consumed by the passthrough-parity test to capture sdkOptions.env.
  mapCliOptionsToSDK
};
