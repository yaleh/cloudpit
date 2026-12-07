import path from 'node:path';
import type { ChildProcess } from 'node:child_process';

import spawn from 'cross-spawn';

import { notifyRunFailed, notifyRunStopped } from '@/modules/notifications/index.js';
import { approvalRequests } from '@/modules/providers/shared/base/approval-requests.service.js';
import {
  agyCustomEndpointEnvironment,
  agyResidentCwd,
} from '@/modules/providers/list/agy/host/agy-resident-launch.js';
import {
  isAgySoftDenial,
  normalizeAgyHeadlessLine,
  type AgyHeadlessResultEvent,
} from '@/modules/providers/list/agy/host/agy-headless-normalize.js';
import { normalizeAttachmentDescriptors } from '@/shared/image-attachments.js';
import { createCompleteMessage, createNormalizedMessage, stripAnsiSequences } from '@/shared/utils.js';
import type { IProviderRuntime } from '@/shared/interfaces.js';
import type { AnyRecord, ProviderRuntimeContext, ProviderRuntimeWriter } from '@/shared/types.js';

const PROVIDER = 'agy';

/**
 * The notifications module is shipped as JavaScript (`checkJs: false`), so its
 * inferred parameter types cannot accept the nullable string ids this runtime
 * legitimately holds. These two aliases state only the fields the runtime sends.
 */
type AgyRunNotificationPayload = {
  userId: string | number | null;
  provider: typeof PROVIDER;
  sessionId?: string | null;
  sessionName?: string | null;
};
const notifyAgyRunStopped = notifyRunStopped as unknown as (
  payload: AgyRunNotificationPayload & { stopReason: 'completed' },
) => void;
const notifyAgyRunFailed = notifyRunFailed as unknown as (
  payload: AgyRunNotificationPayload & { error: string },
) => void;

/** The child process one per-run turn owns, plus the abort latch on it. */
type ActiveAgyRun = {
  child: ChildProcess;
  aborted: boolean;
  startedAt: number;
};

/**
 * Builds the headless argv for one turn.
 *
 * `--conversation` is the measured resume flag (`agy help`: "Resume a previous
 * conversation by ID"), so a per-run session keeps one conversation id across
 * its one-process-per-turn lifecycle. `--disable-slash-commands` keeps a typed
 * `/goal` from being expanded inside print mode, matching the measured
 * invocation in `docs/proposals/agy-provider-integration.md` §3.
 */
function buildAgyHeadlessArgs(
  prompt: string,
  model: string | null,
  providerSessionId: string | null,
): string[] {
  const args = ['--disable-slash-commands', '--output-format', 'stream-json'];
  if (providerSessionId) {
    args.push('--conversation', providerSessionId);
  }
  if (model) {
    args.push('--model', model);
  }
  args.push('--print', prompt);
  return args;
}

/**
 * Kills the whole process group, or just the child where groups do not exist.
 *
 * `agy` can fork helper processes (and the measured CLI does spawn its own
 * tool children); signalling only the direct child would leave those running
 * after an abort. POSIX turns the child into a group leader at spawn, so the
 * negative pid reaches all of it; Windows has no process-group signal and
 * falls back to the child itself.
 */
function signalAgyProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // The group may already be gone; the child signal below is the fallback.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Nothing left to signal.
  }
}

/**
 * The Antigravity (agy) PER-RUN runtime: one headless `agy --print` process per
 * turn.
 *
 * This is the explicit fallback the provider declares beside resident ACP mode
 * (`agy.provider.ts` mounts both; the session row decides which one runs).
 * What it owns:
 *
 *   · the argv, cwd and environment for one turn (the custom Gemini-compatible
 *     endpoint settings are read at spawn time, exactly like the resident launch);
 *   · the stream-json parse (`agy-headless-normalize.ts`) and the
 *     `NormalizedMessage` frames the gateway relays;
 *   · exactly one `complete` per run, and the process-group abort;
 *   · the honest soft-denial boundary: headless mode cannot prompt for a tool
 *     permission, so the CLI auto-denies and still exits 0. That turn is a
 *     visible failure here, never an empty "successful" answer.
 *
 * Attachments are refused before spawn: image/file transport in headless mode
 * was never measured, and silently dropping them would be the same lie as a
 * disguised soft denial.
 */
class AgyPerRunRuntime implements IProviderRuntime {
  /** The child each in-flight run owns, keyed by the app session id. */
  private readonly activeRuns = new Map<string, ActiveAgyRun>();

  async run(
    command: string,
    options: AnyRecord,
    writer: ProviderRuntimeWriter,
    context: ProviderRuntimeContext,
  ): Promise<unknown> {
    const appSessionId = typeof options.sessionId === 'string' && options.sessionId
      ? options.sessionId
      : null;
    const providerSessionId = context.resolveProviderSessionId(appSessionId);
    const requestedModel = typeof options.model === 'string' ? options.model : undefined;
    const resolvedModel = (await context.resolveResumeModel(appSessionId ?? undefined, requestedModel)) ?? null;
    const prompt = typeof command === 'string' ? command : '';

    const attachmentCount = normalizeAttachmentDescriptors(options.images).length
      + normalizeAttachmentDescriptors(options.files).length;
    if (attachmentCount > 0) {
      const message = 'Antigravity per-run mode cannot attach images or files yet. Remove the attachments or use a resident session.';
      this.sendError(writer, appSessionId, message);
      throw new Error(message);
    }
    if (prompt.trim() === '') {
      const message = 'Antigravity per-run mode needs a prompt; this turn carried none.';
      this.sendError(writer, appSessionId, message);
      throw new Error(message);
    }

    const cwd = path.resolve(agyResidentCwd(options));
    const args = buildAgyHeadlessArgs(prompt, resolvedModel, providerSessionId);
    const child = spawn(process.env.AGY_BIN || 'agy', args, {
      cwd,
      env: { ...process.env, ...agyCustomEndpointEnvironment() },
      // `--print` reads the prompt from argv; stdin is not part of the turn.
      stdio: ['ignore', 'pipe', 'pipe'],
      // A POSIX process group is what abort signals; see signalAgyProcessTree.
      detached: process.platform !== 'win32',
    });

    const runKey = appSessionId ?? providerSessionId ?? `agy-${Date.now()}`;
    const active: ActiveAgyRun = { child, aborted: false, startedAt: Date.now() };
    this.activeRuns.set(runKey, active);
    if (providerSessionId) {
      writer.setSessionId?.(providerSessionId);
    }

    return new Promise<unknown>((resolve, reject) => {
      let conversationId = providerSessionId;
      let sessionAnnounced = Boolean(providerSessionId);
      let lineBuffer = '';
      let stderrBuffer = '';
      let settled = false;
      let completeSent = false;
      let emittedAssistantText = false;
      let sawResult = false;
      let softDenialMessage: string | null = null;
      const assistantByStep = new Map<number, string>();
      const seenTools = new Set<string>();

      const frameSessionId = (): string | null => conversationId ?? appSessionId;
      const toolIdFor = (stepIndex: number): string =>
        `agy-tool-${conversationId ?? providerSessionId ?? 'run'}-${stepIndex}`;

      const settle = (failure: Error | null, value?: unknown): void => {
        if (settled) return;
        settled = true;
        this.activeRuns.delete(runKey);
        if (failure) reject(failure);
        else resolve(value);
      };

      const complete = (exitCode: number, aborted = false): void => {
        if (completeSent) return;
        completeSent = true;
        writer.send(createCompleteMessage({
          provider: PROVIDER,
          sessionId: frameSessionId(),
          exitCode,
          aborted,
        }));
      };

      const flushAssistant = (stepIndex: number): void => {
        const text = assistantByStep.get(stepIndex) ?? '';
        assistantByStep.delete(stepIndex);
        if (!text.trim()) return;
        emittedAssistantText = true;
        writer.send(createNormalizedMessage({
          id: `agy-assistant-${conversationId ?? 'new'}-${stepIndex}`,
          kind: 'text',
          role: 'assistant',
          content: text,
          sessionId: frameSessionId(),
          provider: PROVIDER,
        }));
      };

      const sendToolUse = (stepIndex: number, toolName: string, toolInput: unknown): void => {
        const toolId = toolIdFor(stepIndex);
        if (seenTools.has(toolId)) return;
        seenTools.add(toolId);
        writer.send(createNormalizedMessage({
          id: toolId,
          kind: 'tool_use',
          toolId,
          toolName,
          toolInput,
          sessionId: frameSessionId(),
          provider: PROVIDER,
        }));
      };

      const fail = (message: string, cause = message): void => {
        if (settled) return;
        this.sendError(writer, frameSessionId(), message);
        complete(1);
        notifyAgyRunFailed({
          userId: writer.userId ?? null,
          provider: PROVIDER,
          sessionId: appSessionId ?? conversationId,
          error: message,
          sessionName: typeof options.sessionSummary === 'string' ? options.sessionSummary : null,
        });
        settle(new Error(cause));
      };

      const finishSuccess = (result: AgyHeadlessResultEvent): void => {
        for (const stepIndex of [...assistantByStep.keys()]) {
          flushAssistant(stepIndex);
        }
        if (!emittedAssistantText && result.response.trim()) {
          writer.send(createNormalizedMessage({
            id: `agy-assistant-${conversationId ?? 'new'}-result`,
            kind: 'text',
            role: 'assistant',
            content: result.response,
            sessionId: frameSessionId(),
            provider: PROVIDER,
          }));
        }
        complete(0);
        this.notify(writer, options, conversationId);
        settle(null, result);
      };

      const handleResult = (result: AgyHeadlessResultEvent): void => {
        sawResult = true;
        if (result.conversationId) {
          conversationId = result.conversationId;
          writer.setSessionId?.(result.conversationId);
        }
        if (result.status === 'ERROR') {
          fail(
            `Antigravity headless mode reported an error: ${result.error ?? 'no error text was provided'}`,
          );
          return;
        }
        if (isAgySoftDenial(result)) {
          const denied = result.deniedActions.join(', ') || 'a tool';
          // Deliberately NOT settled here: the real CLI prints its one-line
          // explanation ("jetski: no output produced — … auto-denied") on
          // stderr and exits immediately after the result. Waiting for `close`
          // is what lets that text reach the visible error instead of a race.
          softDenialMessage = `Antigravity headless mode auto-denied ${denied} because it cannot prompt for tool permission.`;
          return;
        }
        finishSuccess(result);
      };

      const handleLine = (line: string): void => {
        for (const event of normalizeAgyHeadlessLine(line)) {
          if (settled) return;
          switch (event.type) {
            case 'session':
              conversationId = event.conversationId;
              writer.setSessionId?.(event.conversationId);
              if (!sessionAnnounced) {
                sessionAnnounced = true;
                writer.send(createNormalizedMessage({
                  kind: 'session_created',
                  newSessionId: event.conversationId,
                  sessionId: event.conversationId,
                  provider: PROVIDER,
                }));
              }
              break;
            case 'assistant-delta':
              assistantByStep.set(
                event.stepIndex,
                `${assistantByStep.get(event.stepIndex) ?? ''}${event.text}`,
              );
              break;
            case 'assistant-done':
              flushAssistant(event.stepIndex);
              break;
            case 'tool-use':
              sendToolUse(event.stepIndex, event.toolName, event.toolInput);
              break;
            case 'tool-result': {
              sendToolUse(event.stepIndex, event.toolName, {});
              writer.send(createNormalizedMessage({
                id: toolIdFor(event.stepIndex),
                kind: 'tool_result',
                toolId: toolIdFor(event.stepIndex),
                content: event.content,
                isError: event.isError,
                sessionId: frameSessionId(),
                provider: PROVIDER,
              }));
              break;
            }
            case 'error':
              fail(event.message);
              break;
            case 'result':
              handleResult(event);
              break;
          }
        }
      };

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        lineBuffer += chunk;
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() ?? '';
        for (const line of lines) handleLine(line);
      });

      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        // Buffered, not sent: a clean run's stderr carries warnings, and the
        // text is only useful when the turn itself fails (a soft denial's
        // explanation is printed here by the real CLI).
        stderrBuffer = `${stderrBuffer}${stripAnsiSequences(chunk)}`.slice(-8_000);
      });

      child.on('error', (error: Error) => {
        fail(`Antigravity CLI (agy) could not be started: ${error.message}`);
      });

      child.on('close', (code) => {
        this.activeRuns.delete(runKey);
        if (active.aborted) {
          // The abort caller emits the terminal `aborted` complete on the
          // run's behalf; emitting a second one here would double-complete.
          settle(null, undefined);
          return;
        }
        if (settled) return;
        if (lineBuffer.trim()) {
          handleLine(lineBuffer.trim());
          lineBuffer = '';
        }
        if (settled) return;
        if (sawResult) {
          if (softDenialMessage) {
            const stderr = stderrBuffer.trim();
            fail(`${softDenialMessage}${stderr ? ` ${stderr}` : ''}`);
            return;
          }
          // A result seen but not settled means its handler chose no terminal
          // path; resolve rather than invent a second failure.
          settle(null, undefined);
          return;
        }
        const stderr = stderrBuffer.trim();
        fail(
          `Antigravity headless mode exited ${code === null ? 'without a terminal result' : `with code ${code}`}`
          + `${stderr ? `: ${stderr}` : '.'}`,
        );
      });
    });
  }

  /**
   * Stops one in-flight per-run turn.
   *
   * Returns false when no run is held for the id. The websocket abort handler
   * sends the rejected turn's terminal `complete`; this method only stops the
   * process group.
   */
  abort(sessionId: string): boolean {
    const active = this.activeRuns.get(sessionId);
    if (!active) {
      return false;
    }
    active.aborted = true;
    signalAgyProcessTree(active.child, 'SIGTERM');
    // A process that ignores SIGTERM must not outlive the abort indefinitely.
    const escalation = setTimeout(() => signalAgyProcessTree(active.child, 'SIGKILL'), 2_000);
    escalation.unref?.();
    this.activeRuns.delete(sessionId);
    return true;
  }

  /**
   * The shared approval registry, exposed for the dispatch's uniform read.
   *
   * Headless turns emit no permission requests, so nothing will ever settle
   * through this facet here — but the registry is the SAME one the resident ACP
   * driver uses, and the dispatch reads one gateway per provider regardless of
   * which mode served the turn.
   */
  readonly permissions = {
    resolve: approvalRequests.resolveToolApproval,
    listPending: approvalRequests.getPendingApprovalsForSession,
    classifyMissingApproval: approvalRequests.classifyMissingApproval,
    readApprovalDecision: approvalRequests.readApprovalDecision,
  };

  /** Sends one app-level error frame, labeled with whatever id is known. */
  private sendError(
    writer: ProviderRuntimeWriter,
    sessionId: string | null,
    message: string,
  ): void {
    writer.send(createNormalizedMessage({
      kind: 'error',
      content: message,
      sessionId,
      provider: PROVIDER,
    }));
  }

  /** One terminal notification per run, app-facing (never the provider id). */
  private notify(
    writer: ProviderRuntimeWriter,
    options: AnyRecord,
    providerSessionId: string | null,
  ): void {
    const sessionId = typeof options.sessionId === 'string' && options.sessionId
      ? options.sessionId
      : providerSessionId;
    const sessionName = typeof options.sessionSummary === 'string' ? options.sessionSummary : null;
    notifyAgyRunStopped({
      userId: writer.userId ?? null,
      provider: PROVIDER,
      sessionId,
      sessionName,
      stopReason: 'completed',
    });
  }
}

/** The provider's one per-run runtime instance; mounted by `agy.provider.ts`. */
export const agyPerRunRuntime = new AgyPerRunRuntime();
