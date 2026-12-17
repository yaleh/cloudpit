/**
 * The instance-level saved Pitlane hub address (gap-remote-access-hub-url-config).
 *
 * The decision of 2026-12-18 keeps this knob OUT of `server.settings.json` and
 * out of per-user preferences: one instance talks to exactly one hub, so the
 * file is instance-level and deliberately tiny (`{ "hubUrl": "..." }`). It is
 * not a second source of truth for deployment-managed instances —
 * `PITLANE_BASE_URL` is the lock and wins over this file.
 *
 * Default location: `~/.config/cloudpit/remote-access.settings.json`, overridable
 * with `CLOUDPIT_REMOTE_ACCESS_SETTINGS_PATH` for tests and deployments.
 *
 * THE READING IS NEVER FATAL. A missing file is the ordinary "no saved value"
 * state; a malformed document or value is named in `problems` and reads as the
 * default, because a bad knob must never stop the server. Writes are atomic
 * (sibling temp + rename) and `0600`, through the shared settings-file helper.
 */
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  writeSettingsFileAtomically,
  type ValidationSink,
} from '@/shared/settings/settings-file.js';

import {
  DEFAULT_PITLANE_BASE_URL,
  PITLANE_BASE_URL_ENV,
  normalizePitlaneHubUrl,
  tryNormalizePitlaneHubUrl,
  type PitlaneHubUrl,
} from './hub-url.js';

export const CLOUDPIT_REMOTE_ACCESS_SETTINGS_ENV = 'CLOUDPIT_REMOTE_ACCESS_SETTINGS_PATH';
const SETTINGS_FILE_NAME = 'remote-access.settings.json';

export type RemoteAccessSettingsReading = {
  /** The file that was consulted (whether or not it existed). */
  path: string;
  /** The canonical saved connector base, or null when absent/unusable. */
  savedHubUrl: string | null;
  /** Every reason a saved value fell back, oldest first. Never thrown. */
  problems: ValidationSink;
};

export type RemoteAccessSettingsStore = {
  readonly path: string;
  read(): RemoteAccessSettingsReading;
  /** Persist the canonical form of `hubUrl` atomically, mode 0600. */
  save(hubUrl: string): void;
};

export function defaultRemoteAccessSettingsPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
  homeDir: string = os.homedir(),
): string {
  const explicit = env[CLOUDPIT_REMOTE_ACCESS_SETTINGS_ENV]?.trim();
  if (explicit) return path.resolve(explicit);
  return path.join(homeDir, '.config', 'cloudpit', SETTINGS_FILE_NAME);
}

function readSavedHubUrl(filePath: string, problems: ValidationSink): string | null {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    problems.push(`could not read ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    problems.push(`${filePath} is not valid JSON; using the default hub URL.`);
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    problems.push(`${filePath} must contain a JSON object; using the default hub URL.`);
    return null;
  }
  const raw = (parsed as Record<string, unknown>).hubUrl;
  if (typeof raw !== 'string' || raw.trim() === '') {
    problems.push(`${filePath} must carry a non-empty string "hubUrl"; using the default hub URL.`);
    return null;
  }
  return tryNormalizePitlaneHubUrl(raw, problems)?.hubUrl ?? null;
}

export function createRemoteAccessSettingsStore(options: {
  filePath?: string;
  env?: Readonly<Record<string, string | undefined>>;
  homeDir?: string;
} = {}): RemoteAccessSettingsStore {
  const filePath = options.filePath ?? defaultRemoteAccessSettingsPath(options.env, options.homeDir);

  return {
    path: filePath,
    read(): RemoteAccessSettingsReading {
      const problems: ValidationSink = [];
      const savedHubUrl = readSavedHubUrl(filePath, problems);
      return { path: filePath, savedHubUrl, problems };
    },
    save(hubUrl: string): void {
      const normalized = normalizePitlaneHubUrl(hubUrl);
      writeSettingsFileAtomically(
        filePath,
        `${JSON.stringify({ hubUrl: normalized.hubUrl }, null, 2)}\n`,
        { mode: 0o600 },
      );
    },
  };
}

/** Where the effective address came from; the UI renders this as a badge. */
export type RemoteAccessHubSource = 'env' | 'setting' | 'default';

/** The effective hub address plus everything the Settings tab needs to say why. */
export type ResolvedRemoteAccessHub = PitlaneHubUrl & {
  source: RemoteAccessHubSource;
  /** False only under the `PITLANE_BASE_URL` operator lock. */
  editable: boolean;
  defaultHubUrl: string;
  savedHubUrl: string | null;
  problems: ValidationSink;
};

/**
 * Server precedence: `PITLANE_BASE_URL` (locked) > saved `hubUrl` > default.
 *
 * An unusable env value does not crash the boot and does not silently masquerade
 * as the lock: it is named in `problems` and the saved/default value is used.
 */
export function resolveRemoteAccessHubConfig(options: {
  env?: Readonly<Record<string, string | undefined>>;
  savedHubUrl?: string | null;
  problems?: ValidationSink;
  defaultHubUrl?: string;
} = {}): ResolvedRemoteAccessHub {
  const env = options.env ?? process.env;
  const problems: ValidationSink = [...(options.problems ?? [])];
  const defaultHubUrl = normalizePitlaneHubUrl(options.defaultHubUrl ?? DEFAULT_PITLANE_BASE_URL).hubUrl;
  const storedHubUrl = typeof options.savedHubUrl === 'string' && options.savedHubUrl.trim() !== ''
    ? tryNormalizePitlaneHubUrl(options.savedHubUrl, problems)?.hubUrl ?? null
    : null;
  // Saving the production default restores the default reading: an identical
  // saved value is reported as `source=default` rather than a misleading
  // "Saved · <the same address>".
  const savedHubUrl = storedHubUrl === defaultHubUrl ? null : storedHubUrl;

  const locked = env[PITLANE_BASE_URL_ENV]?.trim();
  if (locked) {
    const hub = tryNormalizePitlaneHubUrl(locked, problems);
    if (hub) {
      return {
        ...hub,
        source: 'env',
        editable: false,
        defaultHubUrl,
        savedHubUrl,
        problems,
      };
    }
  }

  if (savedHubUrl) {
    const hub = normalizePitlaneHubUrl(savedHubUrl);
    return { ...hub, source: 'setting', editable: true, defaultHubUrl, savedHubUrl, problems };
  }

  return {
    ...normalizePitlaneHubUrl(defaultHubUrl),
    source: 'default',
    editable: true,
    defaultHubUrl,
    savedHubUrl: null,
    problems,
  };
}
