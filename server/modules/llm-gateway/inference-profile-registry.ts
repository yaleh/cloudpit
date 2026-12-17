/**
 * The v2 inference settings reader: one provider, exactly two fixed profiles, one token.
 *
 * ONE PRECEDENCE RULE. An explicit `INFERENCE_SETTINGS_PATH` (or a path handed in by a
 * criterion) wins; otherwise the shipped `~/.config/cloudpit/inference.settings.json` is
 * read. There is NO legacy source and no second file: an absent document is
 * `profile-unconfigured`, never a fallback to reply-suggestions' old flat gateway fields.
 *
 * THE TOKEN GATES A PROFILE. A document with no stored token resolves to
 * `profile-unconfigured`: a completion without a credential would only fail upstream.
 * `readSettings()` still reports the profiles and `tokenSet`, so the panel can show what is
 * saved while telling the operator what is missing.
 *
 * NO PATH AND NO KEY IN AN ERROR. A validation message names the field, never the file; the
 * token is read here and immediately wrapped in the opaque `ApiCredential`.
 */
import os from 'node:os';

import { ApiCredential } from './llm-credential.js';
import { inferenceError } from './inference-errors.js';
import { InferenceProfile } from './inference-profile.js';
import { defaultProfiles, defaultProvider, parseInferenceDocument } from './inference-settings.profiles.js';
import type { ParsedInferenceDocument } from './inference-settings.profiles.js';
import {
  INFERENCE_PROFILE_IDS,
  type InferenceProfileId,
  type InferenceProfileSettings,
  type InferenceProvider,
} from './inference-settings.types.js';
import {
  INFERENCE_SETTINGS_PATH_ENV,
  MISSING_INFERENCE_REVISION,
  readInferenceDocumentIfPresent,
  readInferenceToken,
  readInferenceTokenSet,
  resolveInferenceSettingsPaths,
} from './inference-settings.secrets.js';

/** Where the reader looks; every collaborator is injectable for a criterion. */
export type InferenceSettingsReaderOptions = {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  /** An explicitly named document; `undefined` = env-or-default. */
  settingsPath?: string;
  /** An explicitly named token file; `undefined` = the fixed `~/.config/cloudpit` one. */
  tokenPath?: string;
};

/** One settings reading, before the service adds its own warnings. */
export type InferenceSettingsSnapshot = {
  configured: boolean;
  revision: string;
  provider: InferenceProvider;
  profiles: Record<InferenceProfileId, InferenceProfileSettings>;
  tokenSet: boolean;
};

/** True for exactly the two fixed ids. */
export function isInferenceProfileId(value: string): value is InferenceProfileId {
  return (INFERENCE_PROFILE_IDS as readonly string[]).includes(value);
}

export class InferenceSettingsReader {
  readonly settingsPath: string;
  readonly tokenPath: string;

  constructor(options: InferenceSettingsReaderOptions = {}) {
    const paths = resolveInferenceSettingsPaths(options);
    this.settingsPath = paths.settingsPath;
    this.tokenPath = paths.tokenPath;
  }

  /** Whether a non-blank access token is stored. */
  readTokenSet(): boolean {
    return readInferenceTokenSet(this.tokenPath);
  }

  /** The two fixed ids, in presentation order. */
  profileIds(): InferenceProfileId[] {
    return [...INFERENCE_PROFILE_IDS];
  }

  /** The document reading; a missing document answers the shipped defaults with `missing`. */
  readSettings(): InferenceSettingsSnapshot {
    const document = readInferenceDocumentIfPresent(this.settingsPath);
    const tokenSet = this.readTokenSet();
    if (document === null) {
      return {
        configured: false,
        revision: MISSING_INFERENCE_REVISION,
        provider: defaultProvider(),
        profiles: defaultProfiles(),
        tokenSet,
      };
    }
    const parsed: ParsedInferenceDocument = parseInferenceDocument(document.parsed);
    return { configured: true, revision: document.revision, provider: parsed.provider, profiles: parsed.profiles, tokenSet };
  }

  /** The current document bytes' revision, without validating them (a save's stale proof). */
  currentRevision(): string {
    const document = readInferenceDocumentIfPresent(this.settingsPath);
    return document === null ? MISSING_INFERENCE_REVISION : document.revision;
  }

  /** Resolve one of the two fixed profiles, or fail with a stable typed code. */
  resolve(id: string): InferenceProfile {
    if (!isInferenceProfileId(id)) {
      throw inferenceError('profile-not-found', `no inference profile named ${id} is configured`);
    }
    const document = readInferenceDocumentIfPresent(this.settingsPath);
    if (document === null) {
      throw inferenceError('profile-unconfigured', 'no shared inference profile is configured for this feature');
    }
    const parsed = parseInferenceDocument(document.parsed);
    const token = readInferenceToken(this.tokenPath);
    if (token === '') {
      throw inferenceError('profile-unconfigured', 'the inference provider has no access token configured');
    }
    const settings = parsed.profiles[id];
    return new InferenceProfile(
      {
        id,
        protocol: parsed.provider.protocol,
        baseUrl: parsed.provider.baseUrl,
        model: settings.model,
        authScheme: '',
        timeoutMs: settings.timeoutMs,
        maxOutputTokens: settings.maxOutputTokens,
        temperature: settings.temperature,
        budget: settings.budget,
        ...(settings.batchSize === undefined ? {} : { batchSize: settings.batchSize }),
        ...(settings.maxSectionChars === undefined ? {} : { maxSectionChars: settings.maxSectionChars }),
      },
      new ApiCredential(token),
    );
  }
}

/** The home a caller uses when none was injected (one place to name it). */
export function inferenceHomeDir(homeDir: string | undefined): string {
  return homeDir ?? os.homedir();
}

/** Re-exported so a consumer needs neither the secrets module nor a second constant. */
export { INFERENCE_SETTINGS_PATH_ENV };
