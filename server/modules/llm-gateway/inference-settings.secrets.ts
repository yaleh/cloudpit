/**
 * The filesystem primitives behind Settings → Inference (v2).
 *
 * TWO FILES, ONE SECRET.
 *   · `~/.config/cloudpit/inference.settings.json` holds the provider and the two profiles.
 *   · `~/.config/cloudpit/inference.token` holds the write-only access token.
 * Both live in a directory created `0700`; the document and the token are written `0600`
 * through a sibling temp file and a rename, so a reader never observes half a document.
 *
 * THE TOKEN NEVER LEAVES THIS FILE. Nothing here returns it except `readInferenceToken`,
 * whose only caller is the profile reader that wraps it in the opaque `ApiCredential`.
 * `tokenSet` is a boolean; no reading, log line or error carries the value or a path.
 *
 * NO KEY FILE, NO ENVIRONMENT VARIABLE. The old per-profile `apiKeyFile`/`apiKeyVar`
 * selection is gone: one token authenticates every profile of the one provider.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveSettingsPath, writeSettingsFileAtomically } from '@/shared/settings-file.js';

import { inferenceError } from './inference-errors.js';

/** The only environment entry that names the shared inference document. */
export const INFERENCE_SETTINGS_PATH_ENV = 'INFERENCE_SETTINGS_PATH';

/** The schema tag every shared inference document must carry. */
export const INFERENCE_DOCUMENT_SCHEMA = 'inference-settings/v2';

/** The revision reported for a document that does not exist yet (a first save creates it). */
export const MISSING_INFERENCE_REVISION = 'missing';

/** The document has no directory of its own; this is the one shipped location. */
export function defaultInferenceSettingsPath(homeDir: string): string {
  return path.join(homeDir, '.config', 'cloudpit', 'inference.settings.json');
}

/** The fixed token location; v2 has no per-profile key file and no override. */
export function defaultInferenceTokenPath(homeDir: string): string {
  return path.join(homeDir, '.config', 'cloudpit', 'inference.token');
}

/** The document path and the token path, plus the home `~` expands against. */
export type InferenceSettingsPaths = {
  settingsPath: string;
  tokenPath: string;
  homeDir: string;
};

/** Resolves both files: an explicit option, then `INFERENCE_SETTINGS_PATH`, then the default. */
export function resolveInferenceSettingsPaths(options: {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  settingsPath?: string;
  tokenPath?: string;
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
    tokenPath: options.tokenPath === undefined
      ? defaultInferenceTokenPath(homeDir)
      : path.resolve(options.tokenPath.replace(/^~(?=\/|$)/, homeDir)),
    homeDir,
  };
}

/** The content hash a save must echo back; the same bytes always answer the same revision. */
export function contentRevision(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** The one serialized form; a save's revision is the hash of exactly these bytes. */
export function serializeInferenceDocument(document: Record<string, unknown>): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

/** One read of the document bytes: the text, its unvalidated parse and the revision. */
export type InferenceDocumentBytes = {
  text: string;
  parsed: unknown;
  revision: string;
};

/** Reads the document bytes. A missing file is the ordinary "not configured" state. */
export function readInferenceDocumentIfPresent(filePath: string): InferenceDocumentBytes | null {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw inferenceError('profile-invalid', 'the inference settings document could not be read');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  return { text, parsed, revision: contentRevision(text) };
}

/** The revision of the current bytes, without validating them (a save's stale proof). */
export function currentInferenceRevision(filePath: string): string {
  const document = readInferenceDocumentIfPresent(filePath);
  return document === null ? MISSING_INFERENCE_REVISION : document.revision;
}

/** Creates a directory and every missing parent `0700` (they hold credentials). */
function ensurePrivateDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
}

/** Replaces the document atomically: directory `0700`, file `0600`. */
export function writeInferenceDocumentAtomically(filePath: string, text: string): void {
  ensurePrivateDirectory(path.dirname(filePath));
  writeSettingsFileAtomically(filePath, text, { mode: 0o600 });
}

/** Reads the token, or the empty string when none is stored. A read failure reads as absent. */
export function readInferenceToken(filePath: string): string {
  try {
    return readFileSync(filePath, 'utf8').trim();
  } catch {
    return '';
  }
}

/** Reports only whether a non-blank token is stored; the value stays here. */
export function readInferenceTokenSet(filePath: string): boolean {
  return readInferenceToken(filePath) !== '';
}

/** Writes a non-blank token atomically: directory `0700`, file `0600`. */
export function writeInferenceToken(filePath: string, token: string): void {
  ensurePrivateDirectory(path.dirname(filePath));
  writeSettingsFileAtomically(filePath, token.trim(), { mode: 0o600 });
}
