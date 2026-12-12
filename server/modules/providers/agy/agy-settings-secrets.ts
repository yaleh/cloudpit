/**
 * Secret-file I/O for the named agy service profiles.
 *
 * Each profile's key is its own `0600` file under `<document dir>/agy.secrets/<id>.key` (an
 * explicit `secretFile` on the profile wins over that default). The JSON documents never
 * carry a key: the value only exists in these files, so every write here is atomic and mode
 * `0600`, and a read reports only the value or null.
 *
 * A rename moves bytes rather than the document: the id names the default file, so
 * `deleteAgyProfileSecret` removes the file the old id left behind after the new one holds
 * the carried key.
 *
 * Consumers: `agy-settings-service.ts` (the source and the write path).
 */
import { rmSync, statSync } from 'node:fs';

import { readSecretFile, writeSettingsFileAtomically } from '@/shared/settings-file.js';
import { AppError, errorMessage } from '@/shared/utils.js';

/**
 * What one profile secret-file read observed: the value, or null when none is stored.
 *
 * The try/catch body is the shared `readSecretFile`; only this surface's error
 * code is its own.
 */
export function readAgyProfileSecret(secretFile: string): string | null {
  return readSecretFile(secretFile, 'AGY_PROFILE_SECRET_READ_FAILED');
}

/**
 * Writes a secret into its own file, atomically and mode `0600`. Only called with a
 * non-blank write-only value; the value never enters the JSON document.
 */
export function writeAgyProfileSecret(secretFile: string, secret: string): void {
  try {
    writeSettingsFileAtomically(secretFile, secret, { mode: 0o600 });
  } catch (failure) {
    throw new AppError(`could not write secret file ${secretFile}: ${errorMessage(failure)}`, {
      code: 'AGY_PROFILE_SECRET_WRITE_FAILED',
      statusCode: 500,
    });
  }
}

/**
 * Removes a secret file a rename left behind. A missing file is the ordinary "nothing was
 * stored" state, not an error: the rename may be the first save of this id.
 */
export function deleteAgyProfileSecret(secretFile: string): void {
  try {
    rmSync(secretFile);
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return;
    }
    throw new AppError(`could not remove secret file ${secretFile}: ${errorMessage(failure)}`, {
      code: 'AGY_PROFILE_SECRET_DELETE_FAILED',
      statusCode: 500,
    });
  }
}

/**
 * Reports (never throws) whether a secret file is wider than `0600`. The runtime still
 * reads it; the reading names the problem so it can be fixed.
 */
export function agyProfileSecretModeWarning(secretFile: string): string | null {
  try {
    const mode = statSync(secretFile).mode & 0o777;
    if ((mode & 0o077) !== 0) {
      return `secret file ${secretFile} has mode ${mode.toString(8)}; 0600 is expected because it holds a write-only key`;
    }
  } catch {
    // A missing file is the ordinary "no secret yet" state, handled by the read.
  }
  return null;
}
