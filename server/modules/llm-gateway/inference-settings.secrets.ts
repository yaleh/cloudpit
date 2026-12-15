/**
 * The filesystem and credential primitives behind Settings → Inference.
 *
 * WHY A SIBLING FILE. `inference-profile-registry.ts` is the runtime READER: it fails closed,
 * never throws from import time and knows the resolution precedence. The settings surface also
 * has to READ the same document for display, PROVE a revision before replacing it, and WRITE it
 * (plus one write-only key file per profile) atomically. Those are byte-level concerns, so they
 * live here and the service above composes them.
 *
 * THE RUNTIME VALIDATOR IS REUSED, NEVER COPIED. `validateInferenceDocumentFile` builds an
 * `InferenceProfileRegistry` over the file and calls its `profileIds()`, so a candidate document
 * is parsed by exactly the code the runtime uses. `assertValidInferenceDocument` writes the
 * candidate to a temporary directory (keys included) so a refusal leaves the real document and
 * the real key directory untouched.
 *
 * NO SECRET LEAVES THIS FILE. `readCredentialState` answers only `{ set, masked }`; the mask is a
 * fixed string, never a prefix or suffix of the value.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  resolveApiKey,
  resolveSettingsPath,
  writeSettingsFileAtomically,
} from '@/shared/settings-file.js';
import { AppError, isRecord } from '@/shared/utils.js';

import {
  defaultInferenceSettingsPath,
  INFERENCE_SETTINGS_PATH_ENV,
  InferenceProfileRegistry,
} from './inference-profile-registry.js';

/** The version reported for a document that does not exist yet (a first save creates it). */
export const MISSING_INFERENCE_REVISION = 'missing';

/** The schema tag every shared inference document must carry. */
export const INFERENCE_DOCUMENT_SCHEMA = 'inference-settings/v1';

/** The fixed mask; deliberately not derived from the value. */
export const INFERENCE_SECRET_MASK = '••••••';

/** The document path, the directory key files live under, and the home `~` expands against. */
export type InferenceSettingsPaths = {
  settingsPath: string;
  keysDir: string;
  homeDir: string;
  /**
   * True when a path was NAMED (option or `INFERENCE_SETTINGS_PATH`). An explicitly named but
   * absent document is the runtime's fail-closed `profile-invalid`, so the legacy fallback must
   * NOT stand in for it; only the default location falls back.
   */
  explicit: boolean;
};

/** Resolves the shared document: an explicit path, then `INFERENCE_SETTINGS_PATH`, then default. */
export function resolveInferenceSettingsPaths(options: {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  settingsPath?: string;
} = {}): InferenceSettingsPaths {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const resolved = resolveSettingsPath({
    settingsPath: options.settingsPath,
    env,
    envVar: INFERENCE_SETTINGS_PATH_ENV,
    homeDir,
    defaultPath: defaultInferenceSettingsPath,
  });
  return {
    settingsPath: resolved.filePath ?? defaultInferenceSettingsPath(homeDir),
    keysDir: path.join(homeDir, '.config', 'cloudpit', 'inference-keys'),
    homeDir,
    explicit: resolved.explicit,
  };
}

/** The content hash a save must echo back; the same bytes always answer the same revision. */
export function contentRevision(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** One read of the document: the exact bytes, the parsed object and their revision. */
export type InferenceDocument = {
  text: string;
  document: Record<string, unknown>;
  revision: string;
};

/** Reads the document. A missing file is the caller's ordinary "not configured" state. */
export function readInferenceDocument(filePath: string): InferenceDocument {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch {
    throw new AppError('the inference settings document could not be read', {
      code: 'profile-invalid',
      statusCode: 400,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (!isRecord(parsed)) {
    throw new AppError('the inference settings document must be a JSON object', {
      code: 'profile-invalid',
      statusCode: 400,
    });
  }
  return { text, document: parsed, revision: contentRevision(text) };
}

/** The one serialized form; a save's revision is the hash of exactly these bytes. */
export function serializeInferenceDocument(document: Record<string, unknown>): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

/** Creates a directory and every missing parent `0700` (they hold credentials). */
function ensurePrivateDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
}

/** Replaces the document atomically: directory `0700`, file `0600`. Returns the new revision. */
export function writeInferenceDocument(filePath: string, text: string): { revision: string } {
  ensurePrivateDirectory(path.dirname(filePath));
  writeSettingsFileAtomically(filePath, text, { mode: 0o600 });
  return { revision: contentRevision(text) };
}

/** Writes one write-only key file atomically, `0600`. */
export function writeInferenceSecret(filePath: string, secret: string): void {
  ensurePrivateDirectory(path.dirname(filePath));
  writeSettingsFileAtomically(filePath, secret, { mode: 0o600 });
}

/** The `{ set, masked }` credential reading; the value itself never leaves this call. */
export type InferenceCredentialState = { set: boolean; masked: string };

/** Resolves the credential through the same helper the runtime uses and reports only its state. */
export function readCredentialState(
  apiKeyFile: string,
  apiKeyVar: string,
  homeDir: string,
): InferenceCredentialState {
  const problems: string[] = [];
  const key = resolveApiKey(apiKeyFile, homeDir, problems, { apiKeyVar });
  return { set: key !== '', masked: INFERENCE_SECRET_MASK };
}

/** The path a save STORES for a secret it just wrote: the documented `~/.config/cloudpit` one. */
export function storedKeyFile(id: string): string {
  return `~/.config/cloudpit/inference-keys/${id}.key`;
}

/** The absolute path of that same key file against the effective home. */
export function resolvedKeyFile(homeDir: string, id: string): string {
  return path.join(homeDir, '.config', 'cloudpit', 'inference-keys', `${id}.key`);
}

/** True when the legacy reply-suggestions gateway file exists (the documented fallback source). */
export function legacyFileExists(filePath: string | null): filePath is string {
  return filePath !== null && existsSync(filePath);
}

/**
 * Validates a candidate document with the RUNTIME registry. Returns the profile ids; throws the
 * registry's own typed `InferenceError` (`profile-invalid`) when any profile is refused.
 */
export function validateInferenceDocumentFile(
  filePath: string,
  options: { env?: NodeJS.ProcessEnv; homeDir?: string },
): string[] {
  const registry = new InferenceProfileRegistry({
    env: options.env,
    homeDir: options.homeDir,
    settingsPath: filePath,
    legacySettingsPath: null,
  });
  return registry.profileIds();
}

/** One write-only secret a candidate save carries; `id` names the profile it belongs to. */
export type CandidateSecret = { id: string; secret: string };

/**
 * Stages a candidate document in a private temporary directory: each write-only secret becomes a
 * `0600` key file there and the candidate profile points at that temporary path. The caller owns
 * `dispose()`; nothing under the real home is touched.
 */
export function stageInferenceCandidate(
  document: Record<string, unknown>,
  secrets: readonly CandidateSecret[],
): { settingsPath: string; dispose: () => void } {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'inference-settings-'));
  const dispose = (): void => { rmSync(directory, { recursive: true, force: true }); };
  try {
    const candidate = JSON.parse(JSON.stringify(document)) as Record<string, unknown>;
    const profiles = isRecord(candidate.profiles)
      ? (candidate.profiles as Record<string, Record<string, unknown>>)
      : {};
    for (const entry of secrets) {
      const keyPath = path.join(directory, `${entry.id}.key`);
      writeFileSync(keyPath, entry.secret, { encoding: 'utf8', mode: 0o600 });
      const profile = profiles[entry.id];
      if (profile !== undefined) profile.apiKeyFile = keyPath;
    }
    const settingsPath = path.join(directory, 'inference.settings.json');
    writeFileSync(settingsPath, serializeInferenceDocument(candidate), { encoding: 'utf8', mode: 0o600 });
    return { settingsPath, dispose };
  } catch (failure) {
    dispose();
    throw failure;
  }
}

/**
 * Proves a candidate document through the runtime registry WITHOUT touching the real files.
 *
 * A refusal leaves both the real document and the real key directory unchanged; on success the
 * caller writes the real key files and the document.
 */
export function assertValidInferenceDocument(
  document: Record<string, unknown>,
  secrets: readonly CandidateSecret[],
  options: { env?: NodeJS.ProcessEnv; homeDir?: string },
): void {
  const staged = stageInferenceCandidate(document, secrets);
  try {
    validateInferenceDocumentFile(staged.settingsPath, options);
  } finally {
    staged.dispose();
  }
}
