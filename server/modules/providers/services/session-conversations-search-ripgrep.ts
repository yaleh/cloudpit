import path from 'node:path';

import { spawn } from 'cross-spawn';
import { rgPath } from '@vscode/ripgrep';

/**
 * Path spelling shared by the search service and the ripgrep runner: trim, normalize, resolve to a
 * long-path-prefix-free absolute path (case-folded on Windows) so a transcript path handed to
 * ripgrep compares equal to the one the session index stores.
 */
export function normalizeComparablePath(inputPath: string): string {
  if (!inputPath || typeof inputPath !== 'string') {
    return '';
  }

  const withoutLongPathPrefix = inputPath.startsWith('\\\\?\\')
    ? inputPath.slice(4)
    : inputPath;
  const normalized = path.normalize(withoutLongPathPrefix.trim());
  if (!normalized) {
    return '';
  }

  const resolved = path.resolve(normalized);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Executes ripgrep with the file list explicitly provided from sessionsDb jsonl paths.
 *
 * This avoids recursive directory walks and uses a fixed known candidate list.
 *
 * Exported so a criterion can drive it against a deliberately absent binary and read the named
 * error below; `rgBinaryPath` exists for that injection (production callers take the default).
 */
export async function runRipgrepFilesWithMatches(
  pattern: string,
  filePaths: string[],
  signal?: AbortSignal,
  rgBinaryPath: string = rgPath,
): Promise<Set<string>> {
  if (!pattern || filePaths.length === 0 || signal?.aborted) {
    return new Set();
  }

  return new Promise((resolve, reject) => {
    const args = [
      '--files-with-matches',
      '--no-messages',
      '--ignore-case',
      '--fixed-strings',
      '--',
      pattern,
      ...filePaths,
    ];
    const rg = spawn(rgBinaryPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let aborted = false;

    const abortListener = () => {
      aborted = true;
      rg.kill();
    };

    if (signal) {
      signal.addEventListener('abort', abortListener, { once: true });
    }

    rg.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });

    rg.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    rg.on('error', (error) => {
      if (signal) {
        signal.removeEventListener('abort', abortListener);
      }

      if (aborted || signal?.aborted) {
        resolve(new Set());
        return;
      }

      // A missing binary is a toolchain failure, not "this query matched nothing". Left as the raw
      // ENOENT it reaches the route's catch, which can only say "Search failed" — the sidebar then
      // renders "No results found", and AC-207 read exactly that for 30 seconds on 2026-11-27 while
      // the real fault was one missing file. Name the path and the repair so the log is attributable.
      const errno = error as NodeJS.ErrnoException;
      if (errno?.code === 'ENOENT') {
        const postinstallPath = path.join(path.dirname(rgBinaryPath), '..', 'lib', 'postinstall.js');
        reject(
          new Error(
            `ripgrep binary missing or not executable at ${rgBinaryPath} (spawn ENOENT). `
            + "@vscode/ripgrep's postinstall did not produce it; repair with "
            + '`npm rebuild @vscode/ripgrep` '
            + `or \`node ${postinstallPath}\`.`,
          ),
        );
        return;
      }

      reject(error);
    });

    rg.on('close', (code) => {
      if (signal) {
        signal.removeEventListener('abort', abortListener);
      }

      if (aborted || signal?.aborted) {
        resolve(new Set());
        return;
      }

      if (code !== 0 && code !== 1) {
        const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
        reject(new Error(`ripgrep failed with code ${String(code)}: ${stderr}`));
        return;
      }

      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const matchedPaths = new Set<string>();

      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) {
          continue;
        }

        matchedPaths.add(normalizeComparablePath(trimmed));
      }

      resolve(matchedPaths);
    });
  });
}
