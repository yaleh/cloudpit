/**
 * The `commandReceipts` block of the SERVER settings file
 * (gap-command-receipt-retention-observability).
 *
 * The durable receipt tables carry a bounded `retain_until`, but the bound had to come from
 * somewhere an operator can edit without a rebuild. It lives in the same SERVER settings file the
 * other deployment knobs use (`SERVER_SETTINGS_PATH` names the file and is the ONLY environment
 * entry — there is no per-key env variable here), read once at boot by the retention scheduler.
 *
 * WHY A FOCUSED READER AS WELL AS THE BOOT LOADER. `server-settings.ts` is the ONE boot reader that
 * reports every block in one reading; the retention scheduler, however, is composed below that
 * reading (it is built with the command-receipt repository) and must not import the settings
 * package's full reader. {@link resolveCommandReceiptRetentionMs} therefore reads exactly the one
 * block from the same resolved file, sharing {@link readCommandReceipts} with the boot loader so a
 * malformed value falls back the same way in both. A missing default-located file is the normal
 * "nothing configured" state, never a problem; an explicitly named unreadable file is reported.
 */
import { readFileSync } from 'node:fs';

import { errorMessage } from '@/shared/utils.js';

import { resolveServerSettingsFileTarget } from './server-settings-file.js';

/** The shipped retention bound: two weeks, matching the observation/audit retention horizon. */
export const DEFAULT_COMMAND_RECEIPT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

/** The `commandReceipts` block: how long an accepted receipt is retained before it may be swept. */
export type CommandReceiptsSettings = {
  retentionMs: number;
};

/** The shipped block, used when nothing is configured and as the fallback every bad value lands on. */
export function defaultCommandReceiptsSettings(): CommandReceiptsSettings {
  return { retentionMs: DEFAULT_COMMAND_RECEIPT_RETENTION_MS };
}

/**
 * Reads the `commandReceipts` block field by field over the shipped defaults. A malformed value
 * falls back and says why in `problems`; a value that is not an object cannot be read field by
 * field, so the whole block keeps its defaults and the reason is reported. Zero or a negative bound
 * is refused — it would sweep a receipt the instant it was accepted, which is the one reading this
 * knob must not be able to produce by typo.
 */
export function readCommandReceipts(raw: unknown, problems: string[]): CommandReceiptsSettings {
  const settings = defaultCommandReceiptsSettings();
  if (raw === undefined) {
    return settings;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    problems.push('`commandReceipts` must be a JSON object');
    return settings;
  }
  const record = raw as Record<string, unknown>;
  if (record.retentionMs !== undefined) {
    if (typeof record.retentionMs === 'number' && Number.isInteger(record.retentionMs) && record.retentionMs > 0) {
      settings.retentionMs = record.retentionMs;
    } else {
      problems.push('`commandReceipts.retentionMs` must be a positive integer');
    }
  }
  return settings;
}

/** Where the retention bound came from, plus any malformed-value problems the read surfaced. */
export type CommandReceiptRetentionReading = {
  retentionMs: number;
  source: 'default' | 'file';
  path: string;
  problems: string[];
};

/**
 * Reads just the retention bound from the SERVER settings file the boot loader uses.
 *
 * Resolution order matches `loadServerSettings`: `options.settingsPath` (a caller's/criterion's
 * override) > `SERVER_SETTINGS_PATH` > the shipped location. Never throws: a missing
 * default-located file is the shipped default with no problem, while an unreadable explicitly
 * named file, invalid JSON, or a malformed value come back as the default with the reason in
 * `problems`. The scheduler logs those problems and keeps booting.
 */
export function resolveCommandReceiptRetentionMs(
  options: {
    settingsPath?: string | undefined;
    env?: Record<string, string | undefined>;
    defaultPath?: string | undefined;
    homeDir?: string | undefined;
    exists?: ((filePath: string) => boolean) | undefined;
  } = {},
): CommandReceiptRetentionReading {
  const target = resolveServerSettingsFileTarget(options);
  const defaults = defaultCommandReceiptsSettings();

  let raw: string;
  try {
    raw = readFileSync(target.path, 'utf8');
  } catch (failure) {
    const missing = (failure as NodeJS.ErrnoException | null)?.code === 'ENOENT';
    if (!target.explicit && missing) {
      return { ...defaults, source: 'default', path: target.path, problems: [] };
    }
    return {
      ...defaults,
      source: 'default',
      path: target.path,
      problems: [`could not read ${target.path}: ${errorMessage(failure)}`],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (failure) {
    return {
      ...defaults,
      source: 'default',
      path: target.path,
      problems: [`${target.path} is not valid JSON: ${errorMessage(failure)}`],
    };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      ...defaults,
      source: 'default',
      path: target.path,
      problems: [`${target.path} must contain a JSON object`],
    };
  }

  const problems: string[] = [];
  const settings = readCommandReceipts((parsed as Record<string, unknown>).commandReceipts, problems);
  return { retentionMs: settings.retentionMs, source: 'file', path: target.path, problems };
}
