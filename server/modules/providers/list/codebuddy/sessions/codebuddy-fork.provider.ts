import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  createProcessGroupControl,
  stopProcessGroup,
} from '@/modules/providers/shared/base/process-group-control.js';
import { copyCodebuddyToolResultsSidecar } from '@/modules/providers/list/codebuddy/sessions/codebuddy-tool-results-sidecar.js';
import { truncateCodebuddyTranscriptAfterRow } from '@/modules/providers/list/codebuddy/sessions/codebuddy-transcript-truncation.js';
import type { IProviderFork } from '@/shared/interfaces.js';
import type { AnyRecord } from '@/shared/types.js';
import { AppError, isRecord, readOptionalString } from '@/shared/utils.js';

/**
 * Branches a CodeBuddy conversation with its measured per-run fork verb.
 *
 * WHY NOT ACP `session/fork`. The resident surface answers -32601 for it (that
 * is why this facet stayed absent), but the CLI's per-run `--fork-session` is
 * real and was measured end to end (proposal §3, 2026-12-13): `codebuddy
 * -r <source> --fork-session --session-id <new>` with NO `-p` writes
 * `<new>.jsonl` beside the source, copies the full history, and appends one
 * `session-meta` naming `meta.forkedFrom`. It calls no model, needs no
 * credential, and leaves the source byte-identical.
 *
 * WHAT THE CLI DOES NOT DO, and this class therefore does:
 *   · cut the copy at the assistant row the person pressed "fork" on;
 *   · copy `<source>/tool-results/` (the CLI copies transcript bytes only, so
 *     large tool outputs would keep pointing into the source session).
 *
 * Evidence of success is the FILE, never the exit code and never a
 * `session/load` reply: a logged-out `-p` run also exits 0, and loading a
 * nonexistent id also "succeeds" by creating an empty transcript (§3).
 */

/** How long the one-shot fork CLI may take before its group is stopped. */
export const DEFAULT_CODEBUDDY_FORK_TIMEOUT_MS = 60_000;
/** How long the copied file is polled for after the CLI reports exit. */
const FORK_FILE_SETTLE_MS = 1_000;
const FORK_FILE_POLL_MS = 50;

export type CodebuddyForkProviderOptions = {
  /** Executable name or absolute path; defaults to `codebuddy`. */
  command?: string;
  /** Child environment; defaults to this process's. */
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  graceMs?: number;
  killMs?: number;
};

/** Reads the non-empty JSONL rows of a transcript file. */
async function readRows(filePath: string): Promise<AnyRecord[]> {
  const content = await readFile(filePath, 'utf8');
  const rows: AnyRecord[] = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (isRecord(parsed)) rows.push(parsed);
    } catch {
      // A partially written line is skipped, never fatal.
    }
  }
  return rows;
}

/**
 * Rows that carry the CONVERSATION, the only thing "the source history" means
 * here. The measured fork copy rewrites session metadata (`session-meta` rows
 * are replaced by the fork's own), so requiring every source `id` would reject
 * a correct copy. Prose, reasoning and tool rows are copied and must be present.
 */
const CONVERSATION_ROW_TYPES: readonly string[] = [
  'message',
  'reasoning',
  'function_call',
  'function_call_result',
];

const isConversationRow = (row: AnyRecord): boolean =>
  typeof row.type === 'string' && CONVERSATION_ROW_TYPES.includes(row.type);

export class CodebuddyForkProvider implements IProviderFork {
  private readonly command: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly timeoutMs: number;
  private readonly graceMs: number | undefined;
  private readonly killMs: number | undefined;

  constructor(options: CodebuddyForkProviderOptions = {}) {
    this.command = options.command ?? 'codebuddy';
    this.env = options.env ?? process.env;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_CODEBUDDY_FORK_TIMEOUT_MS;
    this.graceMs = options.graceMs;
    this.killMs = options.killMs;
  }

  async forkSession(input: {
    providerSessionId: string;
    jsonlPath: string;
    projectPath: string;
    upToAnchorId?: string;
    title?: string;
    modelProviderId?: string | null;
  }): Promise<{ providerSessionId: string; jsonlPath: string }> {
    const newId = randomUUID();
    // The measured argv carries NO `-p`: with a prompt the CLI would run a
    // model turn; without one it only writes the fork and exits.
    await this.runForkCli([
      '-r', input.providerSessionId,
      '--fork-session',
      '--session-id', newId,
    ], input.projectPath || process.cwd());

    const forkedPath = path.join(path.dirname(input.jsonlPath), `${newId}.jsonl`);
    const forkRows = await this.waitForForkFile(forkedPath);
    await this.assertCopiedHistory(input, forkRows);

    if (input.upToAnchorId) {
      await truncateCodebuddyTranscriptAfterRow(forkedPath, input.upToAnchorId);
    }

    await copyCodebuddyToolResultsSidecar(
      path.join(path.dirname(input.jsonlPath), input.providerSessionId, 'tool-results'),
      path.join(path.dirname(forkedPath), newId, 'tool-results'),
      forkedPath,
    );

    return { providerSessionId: newId, jsonlPath: forkedPath };
  }

  /**
   * Polls for the copied file, then reads it. A missing or empty copy is
   * `FORK_FAILED` — an exit-0-no-file run is the measured logged-out shape, and
   * a database row written for it would claim a session that cannot open.
   */
  private async waitForForkFile(forkedPath: string): Promise<AnyRecord[]> {
    const deadline = Date.now() + FORK_FILE_SETTLE_MS;
    for (;;) {
      try {
        const rows = await readRows(forkedPath);
        if (rows.length > 0) return rows;
      } catch {
        // Not written yet (or unreadable); keep polling until the deadline.
      }
      if (Date.now() >= deadline) {
        throw new AppError(
          `CodeBuddy reported a fork but wrote no transcript at ${forkedPath}`,
          { code: 'FORK_FAILED', statusCode: 502 },
        );
      }
      await new Promise((resolve) => setTimeout(resolve, FORK_FILE_POLL_MS));
    }
  }

  /**
   * The copy must contain the source CONVERSATION through the cut point. Exit
   * code and `session/load` are explicitly not evidence (see the class comment).
   */
  private async assertCopiedHistory(
    input: { jsonlPath: string; upToAnchorId?: string },
    forkRows: readonly AnyRecord[],
  ): Promise<void> {
    const sourceRows = await readRows(input.jsonlPath);
    let required: AnyRecord[];
    if (input.upToAnchorId) {
      const anchorIndex = sourceRows.findIndex((row) => row.id === input.upToAnchorId);
      if (anchorIndex < 0) {
        throw new AppError(
          `CodeBuddy's source transcript does not contain the anchor row ${input.upToAnchorId}`,
          { code: 'FORK_FAILED', statusCode: 502 },
        );
      }
      required = sourceRows.slice(0, anchorIndex + 1);
    } else {
      required = sourceRows;
    }
    required = required.filter(isConversationRow);

    const forkIds = new Set(
      forkRows.map((row) => readOptionalString(row.id)).filter((id): id is string => Boolean(id)),
    );
    const missing = required
      .map((row) => readOptionalString(row.id))
      .filter((id): id is string => Boolean(id))
      .filter((id) => !forkIds.has(id));
    if (missing.length > 0) {
      throw new AppError(
        `CodeBuddy's fork copy is missing ${missing.length} source row(s) (e.g. ${missing[0]})`,
        { code: 'FORK_FAILED', statusCode: 502 },
      );
    }
  }

  /** Runs the one-shot fork CLI, draining both pipes and bounding the group. */
  private runForkCli(args: readonly string[], cwd: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const child = spawn(this.command, [...args], {
        cwd,
        env: this.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      });
      const control = createProcessGroupControl(
        typeof child.pid === 'number' ? child.pid : undefined,
        child,
      );
      let stderr = '';
      let settled = false;
      let timedOut = false;
      const finish = (error?: AppError): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      child.stdout?.resume();
      child.stderr?.on('data', (chunk: Buffer | string) => {
        if (stderr.length < 4_000) stderr += String(chunk);
      });
      child.on('error', (error: Error) => {
        finish(new AppError(`CodeBuddy fork could not start: ${error.message}`, {
          code: 'FORK_FAILED', statusCode: 502,
        }));
      });
      // A timeout already decided the outcome; the TERM that follows makes the
      // child exit, and that exit must not turn the timeout into a success.
      child.on('exit', () => {
        if (!timedOut) finish();
      });
      const timer = setTimeout(() => {
        timedOut = true;
        void stopProcessGroup(control, { graceMs: this.graceMs, killMs: this.killMs }).finally(() => {
          finish(new AppError(
            `CodeBuddy fork did not finish within ${this.timeoutMs}ms${stderr ? `: ${stderr.trim()}` : ''}`,
            { code: 'FORK_FAILED', statusCode: 504 },
          ));
        });
      }, this.timeoutMs);
    });
  }
}
