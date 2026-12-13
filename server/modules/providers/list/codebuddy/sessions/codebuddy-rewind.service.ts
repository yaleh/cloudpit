import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import readline from 'node:readline';
import type { Readable, Writable } from 'node:stream';

import {
  createProcessGroupControl,
  stopProcessGroup,
} from '@/modules/providers/shared/base/process-group-control.js';
import type { AnyRecord } from '@/shared/types.js';
import { AppError, isRecord, readOptionalString } from '@/shared/utils.js';

/**
 * CodeBuddy's conversation rewind, and the disk truncation that follows it.
 *
 * WHY THIS IS SEPARATE FROM THE ACP HOST. The resident `codebuddy --acp`
 * process is not the surface that owns `rewind`: the measured 2.190.0 control
 * plane is the stream-json one (`--input-format stream-json`), where a
 * `control_request { subtype: "rewind", user_message_id, scope }` answers
 * `{ canRewind, historyRewound, filesChanged }`. The resident ACP surface keeps
 * its conversation in memory and answers method-not-found to unknown verbs, so
 * the edit path closes the resident host first and runs this short-lived
 * control process against the same on-disk session.
 *
 * WHY THE FILE IS TRUNCATED HERE. The control plane reports success and leaves
 * the old rows on disk: it appends a `resend-fork-notice` and moves its
 * in-memory lane pointer, so its own replay honours the cut but a plain JSONL
 * reader (this app's history, the session indexer, the next `session/load`) still
 * sees the superseded turns. A control-plane `canRewind:true` is therefore not
 * evidence of truncation — the kept transcript is written here, and the write is
 * what the acceptance criterion reads.
 */

/** How long the prime turn and then the rewind request may take. */
export const DEFAULT_CODEBUDDY_REWIND_TIMEOUT_MS = 60_000;

/**
 * The one prompt the control process runs before it can rewind.
 *
 * The measured handler needs a *current* session, and a session becomes current
 * only when a prompt is dispatched — resuming alone leaves
 * `sessionManager.getCurrent()` empty, and rewind answers
 * `{ canRewind:false, error:"No active session" }`. The prompt is answered by the
 * model and its rows are discarded together with the rest of the truncated
 * tail, so it is deliberately inert: tools are disabled for this process
 * (`--tools ""`) and the wording asks for no work.
 */
export const CODEBUDDY_REWIND_PRIME_PROMPT = 'Reply with only the word OK. Do not use any tools.';

/** The scope the edit path asks for: conversation only, never the workspace files. */
export const CODEBUDDY_REWIND_SCOPE = 'Conversation';

const CONTROL_REQUEST_ID = 'codebuddy-rewind';
const PRIME_MESSAGE_TYPE = 'user';
const RESULT_TYPE = 'result';
const CONTROL_RESPONSE_TYPE = 'control_response';

export type CodebuddyRewindLaunch = {
  /** Executable name or absolute path; defaults to `codebuddy`. */
  command?: string;
  /** Arguments after the executable. The caller builds these. */
  args?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** SIGTERM grace before escalation; defaults to the shared process-group grace. */
  graceMs?: number;
  /** Post-SIGKILL wait; defaults to the shared process-group kill window. */
  killMs?: number;
};

/** The byte-level process this module owns; injectable for a criterion. */
export type CodebuddyRewindProcess = {
  readonly pid: number | undefined;
  /** Writes one newline-delimited stdout frame. */
  send(frame: Record<string, unknown>): void;
  /** Registers the handler for one complete inbound line. */
  onFrame(handler: (frame: AnyRecord) => void): void;
  /** Ends stdin and the whole process group; idempotent and bounded. */
  terminate(): Promise<void>;
};

export type CodebuddyRewindTransport = (launch: CodebuddyRewindLaunch) => CodebuddyRewindProcess;

type ControlChild = ChildProcessByStdio<Writable, Readable, Readable>;

/**
 * The production transport: one short-lived stream-json `codebuddy` process as
 * its own group leader, so a crashed control process cannot leave a child
 * behind.
 */
export function spawnCodebuddyRewindProcess(
  launch: CodebuddyRewindLaunch = {},
): CodebuddyRewindProcess {
  const child: ControlChild = spawn(
    launch.command ?? 'codebuddy',
    [...(launch.args ?? [])],
    {
      env: launch.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
      ...(launch.cwd ? { cwd: launch.cwd } : {}),
    },
  );

  const pid = typeof child.pid === 'number' ? child.pid : undefined;
  const control = createProcessGroupControl(pid, child);
  const handlers = new Set<(frame: AnyRecord) => void>();
  let terminated: Promise<void> | null = null;

  const reader = readline.createInterface({ input: child.stdout });
  reader.on('line', (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    let frame: unknown;
    try {
      frame = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!isRecord(frame)) {
      return;
    }
    for (const handler of handlers) {
      handler(frame);
    }
  });
  // An unread stderr pipe can fill and stall the child; the control protocol is
  // stdout, so the diagnostic stream is drained.
  child.stderr.resume();
  // A spawn error is delivered as an `error` event, not an `exit`; without this
  // listener it would be an unhandled error that takes the server down.
  child.on('error', () => {
    reader.close();
  });
  child.stdin.on('error', () => {});

  return {
    pid,
    send(frame: Record<string, unknown>): void {
      try {
        child.stdin.write(`${JSON.stringify(frame)}\n`);
      } catch {
        // A write that lost the race with a dying process is reported by the
        // wait's timeout, not by this throw.
      }
    },
    onFrame(handler): void {
      handlers.add(handler);
    },
    terminate(): Promise<void> {
      terminated ??= (async () => {
        try {
          child.stdin.end();
        } catch {
          // Already closed.
        }
        await stopProcessGroup(control, { graceMs: launch.graceMs, killMs: launch.killMs });
        reader.close();
      })();
      return terminated;
    },
  };
}

/** What the measured control reply says about one rewind request. */
export type CodebuddyRewindReading = {
  canRewind: boolean;
  historyRewound: boolean;
  filesChanged: string[];
  error: string | null;
};

export type RequestCodebuddyRewindOptions = {
  /** The provider-native session id the control process resumes. */
  sessionId: string;
  /** The user message being replaced; everything from it onward is dropped. */
  userMessageId: string;
  cwd?: string;
  /** Extra launch facts (command/env/timeouts) the caller may override. */
  launch?: Omit<CodebuddyRewindLaunch, 'args'>;
  /** Injected transport; defaults to the real process. */
  createTransport?: CodebuddyRewindTransport;
  requestTimeoutMs?: number;
  primePrompt?: string;
};

/**
 * The argv the control process runs with.
 *
 * `--tools ""` is load-bearing: the prime prompt must not execute a tool in the
 * user's workspace. `--input-format stream-json` is what mounts the control
 * plane the rewind request is sent on.
 */
function controlArgs(sessionId: string): string[] {
  return [
    '-r', sessionId,
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--tools', '',
  ];
}

/** A bounded wait for one inbound frame. */
function waitForFrame(
  process: CodebuddyRewindProcess,
  predicate: (frame: AnyRecord) => boolean,
  label: string,
  timeoutMs: number,
): Promise<AnyRecord> {
  return new Promise<AnyRecord>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new AppError(
        `CodeBuddy rewind did not answer ${label} within ${timeoutMs}ms`,
        { code: 'EDIT_REWIND_FAILED', statusCode: 504 },
      ));
    }, timeoutMs);
    process.onFrame((frame) => {
      if (!predicate(frame)) {
        return;
      }
      clearTimeout(timer);
      resolve(frame);
    });
  });
}

/** Reads `response.response` of a measured control reply. */
function readRewindReading(frame: AnyRecord): CodebuddyRewindReading {
  const response = isRecord(frame.response) ? frame.response : {};
  if (response.subtype === 'error') {
    return {
      canRewind: false,
      historyRewound: false,
      filesChanged: [],
      error: readOptionalString(response.error) ?? 'the control request failed',
    };
  }
  const body = isRecord(response.response) ? response.response : {};
  const filesChanged = Array.isArray(body.filesChanged)
    ? body.filesChanged.filter((entry): entry is string => typeof entry === 'string')
    : [];
  return {
    canRewind: body.canRewind === true,
    historyRewound: body.historyRewound === true,
    filesChanged,
    error: readOptionalString(body.error) ?? null,
  };
}

/**
 * Asks CodeBuddy's own control plane to rewind a conversation to
 * `userMessageId`.
 *
 * Resolves only when the control plane said BOTH `canRewind:true` and
 * `historyRewound:true`. Any other answer — and a control process that never
 * answers — is `EDIT_REWIND_FAILED`, because an edit that cannot be rewound
 * must not silently append at the end of the conversation.
 *
 * This does NOT touch the transcript file: the measured control plane leaves
 * the superseded rows on disk. The caller must truncate afterwards, and that
 * truncation is what the edit's disk criterion reads.
 */
export async function requestCodebuddyConversationRewind(
  options: RequestCodebuddyRewindOptions,
): Promise<CodebuddyRewindReading> {
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_CODEBUDDY_REWIND_TIMEOUT_MS;
  const createTransport = options.createTransport ?? spawnCodebuddyRewindProcess;
  const controlProcess = createTransport({
    ...(options.launch ?? {}),
    args: controlArgs(options.sessionId),
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });

  try {
    // The measured handler needs a current session. The prompt is what makes
    // one; its answer is ignored and its rows are dropped by the truncation.
    controlProcess.send({
      type: PRIME_MESSAGE_TYPE,
      message: {
        role: 'user',
        content: [{ type: 'text', text: options.primePrompt ?? CODEBUDDY_REWIND_PRIME_PROMPT }],
      },
    });
    await waitForFrame(
      controlProcess,
      (frame) => frame.type === RESULT_TYPE || frame.type === CONTROL_RESPONSE_TYPE,
      'the prime turn',
      timeoutMs,
    );

    controlProcess.send({
      type: 'control_request',
      request_id: CONTROL_REQUEST_ID,
      request: {
        subtype: 'rewind',
        user_message_id: options.userMessageId,
        scope: CODEBUDDY_REWIND_SCOPE,
      },
    });
    const reply = await waitForFrame(
      controlProcess,
      (frame) => {
        if (frame.type !== CONTROL_RESPONSE_TYPE || !isRecord(frame.response)) {
          return false;
        }
        return frame.response.request_id === CONTROL_REQUEST_ID;
      },
      'the rewind request',
      timeoutMs,
    );

    const reading = readRewindReading(reply);
    if (!reading.canRewind || !reading.historyRewound) {
      throw new AppError(
        `CodeBuddy could not rewind this conversation: ${reading.error ?? 'the conversation checkpoint is unavailable'}`,
        { code: 'EDIT_REWIND_FAILED', statusCode: 409 },
      );
    }
    return reading;
  } finally {
    // The process is stopped before the caller truncates the file: a control
    // process that is still alive could append its tail after the rewrite.
    await controlProcess.terminate();
  }
}

/** What one on-disk truncation did. */
export type CodebuddyTranscriptTruncation = {
  /** Rows before the edited user message that were kept. */
  keptRows: number;
  /** The edited user message and every row after it. */
  removedRows: number;
  /**
   * Whether the kept prefix still holds conversation material. `false` means
   * the edited message was the first prompt and the file is now empty.
   */
  keptConversationRows: boolean;
};

const CONVERSATION_ROW_TYPES: readonly string[] = [
  'message',
  'reasoning',
  'function_call',
  'function_call_result',
];

const isConversationRow = (row: AnyRecord): boolean =>
  typeof row.type === 'string' && CONVERSATION_ROW_TYPES.includes(row.type);

/**
 * Truncates one CodeBuddy transcript so `userMessageId` and everything after it
 * are gone.
 *
 * The rewrite is atomic (a sibling temp file then `rename`), so a crash cannot
 * leave a half-written transcript. A file that does not contain the edited user
 * message is an explicit failure: the control plane reported success, and a
 * "success" whose disk state does not match is exactly the shape the criterion
 * refuses.
 */
export async function truncateCodebuddyTranscriptAtUserMessage(
  filePath: string,
  userMessageId: string,
): Promise<CodebuddyTranscriptTruncation> {
  const raw = await readFile(filePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    throw new AppError(
      `CodeBuddy rewind could not read the transcript at ${filePath}: ${error.message}`,
      { code: 'EDIT_REWIND_FAILED', statusCode: 409 },
    );
  });

  const lines = raw.split('\n').filter((line) => line.trim() !== '');
  const parsed = lines.map((line) => {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      return null;
    }
  });

  const anchorIndex = parsed.findIndex((row) => {
    if (!isRecord(row)) {
      return false;
    }
    return row.type === 'message' && row.role === 'user' && row.id === userMessageId;
  });
  if (anchorIndex < 0) {
    throw new AppError(
      `CodeBuddy reported a conversation rewind but its transcript does not contain user message ${userMessageId}`,
      { code: 'EDIT_REWIND_FAILED', statusCode: 409 },
    );
  }

  const kept = lines.slice(0, anchorIndex);
  const keptRecords = parsed.slice(0, anchorIndex).filter(isRecord);
  const temporaryPath = `${filePath}.rewind-${process.pid}-${Date.now()}.tmp`;
  await writeFile(temporaryPath, kept.length > 0 ? `${kept.join('\n')}\n` : '', 'utf8');
  await rename(temporaryPath, filePath);

  return {
    keptRows: kept.length,
    removedRows: lines.length - kept.length,
    keptConversationRows: keptRecords.some(isConversationRow),
  };
}

/** Re-exported for criteria that assert the exact scope the request carries. */
export { CONTROL_REQUEST_ID as CODEBUDDY_REWIND_REQUEST_ID };
