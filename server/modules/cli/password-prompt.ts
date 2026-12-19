/**
 * Hidden password input for `cloudpit passwd`.
 *
 * The CLI must never accept a password on argv: the process list and shell
 * history would carry it. Interactive secrets are read straight from the TTY
 * with echo turned off (raw mode); automation uses `--reset --password-stdin`.
 *
 * Both readers are factories over injected streams, so the command criterion can
 * drive them with a fake TTY and assert that nothing is written back to the
 * output stream. No module-level mutable state lives here.
 */
import type { Readable, Writable } from 'node:stream';

/** The stdin surface the interactive reader needs; `isTTY` decides raw mode. */
export type SecretPromptInput = Readable & {
  isTTY?: boolean;
  setRawMode?(mode: boolean): void;
};

/** Raised when interactive input is requested but stdin is not a terminal. */
export class PasswordPromptRequiresTerminal extends Error {
  constructor() {
    super('interactive password input requires a terminal');
    this.name = 'PasswordPromptRequiresTerminal';
  }
}

/** Raised when the operator presses Ctrl-C while a secret is being read. */
export class PasswordPromptCancelled extends Error {
  constructor() {
    super('password prompt cancelled');
    this.name = 'PasswordPromptCancelled';
  }
}

export type SecretReader = (prompt: string) => Promise<string>;
export type StdinSecretReader = () => Promise<string>;

/**
 * Reads one line while suppressing echo. The prompt itself is written (it is not
 * a secret); every typed character, backspace and the terminating newline are
 * not. Raw mode is restored even when the read fails.
 */
export function createSecretReader(options: {
  input: SecretPromptInput;
  output: Pick<Writable, 'write'>;
}): SecretReader {
  return async (prompt: string): Promise<string> => {
    if (options.input.isTTY !== true) throw new PasswordPromptRequiresTerminal();
    options.output.write(prompt);
    try {
      options.input.setRawMode?.(true);
      const value = await readUntilNewline(options.input);
      options.output.write('\n');
      return value;
    } finally {
      options.input.setRawMode?.(false);
    }
  };
}

async function readUntilNewline(input: SecretPromptInput): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let value = '';
    const cleanup = (): void => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('error', onError);
    };
    const onData = (chunk: Buffer | string): void => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (const character of text) {
        if (character === '\u0003') {
          cleanup();
          reject(new PasswordPromptCancelled());
          return;
        }
        if (character === '\r' || character === '\n') {
          cleanup();
          resolve(value);
          return;
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += character;
      }
    };
    const onEnd = (): void => {
      cleanup();
      resolve(value);
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('error', onError);
    input.resume();
  });
}

/**
 * Reads the one secret a `--reset --password-stdin` invocation pipes in. Only a
 * single trailing line ending is stripped; the value is otherwise taken verbatim
 * so a pipe (not a TTY) never requires prompt decoding.
 */
export function createStdinSecretReader(input: Readable): StdinSecretReader {
  return async (): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of input) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  };
}
