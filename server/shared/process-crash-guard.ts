/**
 * Process-level crash reporting for the server entrypoint.
 *
 * ## Why this exists
 *
 * The server had no `uncaughtException` / `unhandledRejection` handler at all.
 * A watcher/DB failure that escaped an `await` in an `async` callback therefore
 * reached Node's default handler, which printed the error through the process's
 * ASYNCHRONOUS stderr path and then exited. When the process exits mid-write,
 * the last console line is truncated (`…for provider "claud`) and the stack is
 * lost — the exact evidence the 2026-11-16 crashes were missing. Two crashes
 * (exit 1) tore down 16 resident session scopes and killed in-flight turns.
 *
 * ## What it guarantees
 *
 * Every report is written with `fs.writeSync(2, …)`, so the bytes are handed to
 * the OS before anything can exit. A report is always a whole number of
 * newline-terminated lines: a header naming the error's `name` and full
 * `message`, the complete `stack` (frames and all), and a completion line. A
 * reader can therefore never be left holding half a token.
 *
 * The fatal path is fail-closed: an error nobody handled is not a state to keep
 * serving from, so the guard records the report and exits with code 1. The
 * watcher-start path is different — a watcher/DB open failure is a capability
 * loss, not a reason to tear down every resident session — so it reports with
 * the `served-through` disposition instead. Both share {@link formatCrashReport}
 * so neither can drift into logging only `error.message`.
 */

import { writeSync } from 'node:fs';

/** What the process did after a report was written. */
export type CrashDisposition = 'exit-code=1' | 'served-through';

/** Reads the error's `name` without assuming the thrown value is an `Error`. */
function errorName(error: unknown): string {
  if (error instanceof Error && error.name) {
    return error.name;
  }
  return error === null ? 'null' : typeof error;
}

/** Reads the error's `message`, stringifying a non-`Error` throw. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The complete stack for `error`, or an explicit stand-in when the thrown value
 * carries none.
 *
 * A non-`Error` throw has no frames, and fabricating them would be worse than
 * saying so: the stand-in line keeps the report a complete, parseable record
 * while making it obvious that no stack existed. The two lines after the header
 * in the stand-in are the same shape as a real frame so a consumer that only
 * looks for `    at ` does not read a missing stack as a truncated one.
 */
function errorStack(error: unknown): string {
  if (error instanceof Error && typeof error.stack === 'string' && error.stack.length > 0) {
    return error.stack;
  }
  return `${errorName(error)}: ${errorMessage(error)}\n    at <no stack captured: non-Error value>`;
}

/**
 * Formats one crash record: a header naming the error, the full stack, and a
 * completion line.
 *
 * `label` names the channel (`uncaughtException`, `unhandledRejection`, or a
 * named guard such as `watcher-start-failure`). It is kept free-form because
 * the watcher guard is not a Node channel but must produce the same shape.
 */
export function formatCrashReport(label: string, error: unknown, disposition: CrashDisposition): string {
  const header = `[crash-guard] ${label} name=${errorName(error)} message=${errorMessage(error)}`;
  return `${header}\n${errorStack(error)}\n[crash-guard] ${label} ${disposition}\n`;
}

/**
 * Writes a crash report to stderr SYNCHRONOUSLY.
 *
 * `writeSync` is the whole point: `console.error` buffers on a pipe/socket and
 * a subsequent `process.exit` discards the tail, which is how the production
 * log line came to end mid-word. If stderr is itself gone (closed pipe), there
 * is nowhere left to report — the exit code is the only signal, so the write
 * failure is swallowed rather than replacing the real one.
 */
export function writeCrashReportSync(label: string, error: unknown, disposition: CrashDisposition): void {
  try {
    writeSync(2, formatCrashReport(label, error, disposition));
  } catch {
    // stderr is closed; the disposition/exit code is the remaining signal.
  }
}

export type ProcessCrashGuardOptions = {
  /** Exit code for the fatal path. Defaults to 1 (systemd `status=1/FAILURE`). */
  exitCode?: number;
};

/**
 * Installs the two top-level process error handlers and returns an uninstall.
 *
 * Both handlers report synchronously and then exit 1: an error that reached the
 * top of the process was not handled, and continuing would leave the server
 * serving from an unknown state. The uninstall is for tests, which must not
 * leave a handler behind on the shared test-runner process.
 */
export function installProcessCrashGuard(options: ProcessCrashGuardOptions = {}): () => void {
  const exitCode = options.exitCode ?? 1;

  const fatal = (label: string, error: unknown): void => {
    writeCrashReportSync(label, error, 'exit-code=1');
    process.exitCode = exitCode;
    process.exit(exitCode);
  };

  const onUncaught = (error: unknown): void => fatal('uncaughtException', error);
  const onUnhandled = (reason: unknown): void => fatal('unhandledRejection', reason);

  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onUnhandled);

  return () => {
    process.off('uncaughtException', onUncaught);
    process.off('unhandledRejection', onUnhandled);
  };
}
