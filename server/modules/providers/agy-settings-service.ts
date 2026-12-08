/**
 * Named agy service profiles — the source over the two documents, and the transport rules.
 *
 * WHY ONE FILE FOR BOTH. `modules/settings` splits "source" (`agy-custom-endpoint.settings.ts`)
 * from "transport operations" (`.service.ts`); the split exists there because the source is
 * also read by the resident launch. Here the launch reader is a separate, later task, so the
 * domain source and the transport validation are one cohesive settings deliverable. The
 * filesystem stays behind `AgySettingsSource`, so the service layer never touches bytes.
 *
 * WHAT IT OWNS.
 *   - read: implicit Google Official, the stored gateway profiles, and — only when the new
 *     document has not been written yet — the legacy single endpoint as a distinguishable
 *     `gemini-compatible` profile. Secrets are reported as `{ set, source, masked }`.
 *   - write: validates every profile (schema), accepts each profile's `secret` as WRITE-ONLY
 *     (blank/omitted keeps the stored key), migrates the legacy endpoint on the FIRST save,
 *     and proves `expectedRevision` before replacing the document (a stale one is a 409).
 *
 * The three auth routes stay distinct end to end: Google Official is `google-native`, the
 * migrated legacy endpoint is `gemini-api-key`, and an ACP gateway profile is `gateway-acp`
 * with the one measured wire protocol `openai`.
 */
import { AppError, isRecord } from '@/shared/utils.js';

import {
  AGY_SECRET_MASK,
  agyGoogleOfficialProfile,
  agyStoredProfileReading,
  normalizeStoredAgyServiceProfiles,
  type AgyServiceProfileReading,
  type AgyServiceProfilesReading,
  type AgyStoredServiceProfile,
} from './agy-settings.schema.js';
import {
  agyProfileSecretFile,
  agyProfileSecretModeWarning,
  readAgyProfileSecret,
  readAgySettingsDocument,
  readLegacyAgyEndpoint,
  resolveAgySettingsTargets,
  writeAgyProfileSecret,
  writeAgySettingsDocument,
  type AgySettingsTargets,
} from './agy-settings-store.js';

/** One save: the profiles (each may carry a write-only `secret`) and the revision proof. */
export type AgyServiceProfilesWriteInput = {
  serviceProfiles: unknown;
  expectedRevision: string;
};

/** The file seam behind the routes; supplied by `agy.module.ts` and faked by criteria. */
export type AgySettingsSource = {
  read(): AgyServiceProfilesReading;
  write(input: AgyServiceProfilesWriteInput): Promise<AgyServiceProfilesReading>;
};

export type AgySettingsSourceOptions = {
  settingsPath?: string | null;
  legacySettingsPath?: string | null;
  homeDir?: string | undefined;
  env?: Record<string, string | undefined>;
};

/** What one secret read contributes to a reading. */
type SecretObservation = {
  reading: { set: boolean; source: 'file' | 'none'; masked: string };
  warnings: string[];
};

function observeSecret(targets: AgySettingsTargets, profile: { id: string; secretFile: string }, homeDir: string): SecretObservation {
  const secretFile = agyProfileSecretFile(targets, profile, homeDir);
  const secret = readAgyProfileSecret(secretFile);
  const warnings: string[] = [];
  const modeWarning = agyProfileSecretModeWarning(secretFile);
  if (modeWarning !== null) warnings.push(modeWarning);
  return {
    reading: {
      set: secret !== null,
      source: secret !== null ? 'file' : 'none',
      masked: AGY_SECRET_MASK,
    },
    warnings,
  };
}

/** The legacy endpoint expressed as a storable profile, never as an ACP gateway. */
function legacyProfileFrom(endpoint: NonNullable<ReturnType<typeof readLegacyAgyEndpoint>['endpoint']>): AgyStoredServiceProfile {
  return {
    id: endpoint.id,
    label: endpoint.id,
    kind: 'gemini-compatible',
    enabled: endpoint.enabled,
    baseUrl: endpoint.baseUrl,
    wireProtocol: 'gemini',
    secretFile: endpoint.secretFile,
    modelProvider: endpoint.modelProvider,
    modelName: endpoint.modelName,
    customModels: endpoint.customModels,
  };
}

function storedDocument(profiles: AgyStoredServiceProfile[]): Record<string, unknown> {
  return {
    serviceProfiles: profiles.map((profile) => {
      const common = {
        id: profile.id,
        label: profile.label,
        kind: profile.kind,
        enabled: profile.enabled,
        baseUrl: profile.baseUrl,
        wireProtocol: profile.wireProtocol,
        secretFile: profile.secretFile,
      };
      // Only the legacy route owns model-selection fields; an ACP gateway's model catalog
      // belongs to its own downstream task, so it is not stored here.
      if (profile.kind === 'gemini-compatible') {
        return {
          ...common,
          modelProvider: profile.modelProvider,
          modelName: profile.modelName,
          customModels: profile.customModels,
        };
      }
      return common;
    }),
  };
}

/**
 * Creates the source over the two files. Reads are uncached, so a save reaches the very next
 * reader (and the next launch) without a restart.
 */
export function createAgySettingsSource(options: AgySettingsSourceOptions = {}): AgySettingsSource {
  const homeDir = options.homeDir ?? process.env.HOME ?? '';
  const targets = resolveAgySettingsTargets({
    settingsPath: options.settingsPath,
    legacySettingsPath: options.legacySettingsPath,
    homeDir,
    env: options.env,
  });

  const readInternal = (): AgyServiceProfilesReading => {
    const document = readAgySettingsDocument(targets.settingsPath);
    let storedProfiles: AgyStoredServiceProfile[];
    try {
      storedProfiles = normalizeStoredAgyServiceProfiles(document.document.serviceProfiles);
    } catch (failure) {
      throw new AppError(
        `invalid agy service profiles in ${targets.settingsPath}: ${failure instanceof Error ? failure.message : String(failure)}`,
        { code: 'AGY_PROFILES_SETTINGS_INVALID', statusCode: 500 },
      );
    }
    const legacy = readLegacyAgyEndpoint(targets.legacySettingsPath);
    const warnings: string[] = legacy.problem === null ? [] : [legacy.problem];
    const serviceProfiles: AgyServiceProfileReading[] = [agyGoogleOfficialProfile()];
    for (const profile of storedProfiles) {
      const observed = observeSecret(targets, profile, homeDir);
      serviceProfiles.push(agyStoredProfileReading(profile, observed.reading, {
        legacy: false,
        warnings: observed.warnings,
      }));
    }
    // The first save migrates the legacy endpoint into the new document; until then the
    // reading reports it as a legacy profile so the operator sees it.
    if (!document.exists && legacy.endpoint !== null) {
      const migrated = legacyProfileFrom(legacy.endpoint);
      const observed = observeSecret(targets, migrated, homeDir);
      serviceProfiles.push(agyStoredProfileReading(migrated, observed.reading, {
        legacy: true,
        warnings: observed.warnings,
      }));
    }
    return {
      serviceProfiles,
      revision: document.revision,
      path: targets.settingsPath,
      legacyPath: targets.legacySettingsPath,
      warnings,
    };
  };

  return {
    read(): AgyServiceProfilesReading {
      return readInternal();
    },

    async write(input: AgyServiceProfilesWriteInput): Promise<AgyServiceProfilesReading> {
      if (!Array.isArray(input.serviceProfiles)) {
        throw new AppError('serviceProfiles must be an array', {
          code: 'AGY_PROFILES_INVALID',
          statusCode: 400,
        });
      }
      // VALIDATE FIRST, MUTATE LAST. A stale revision must be rejected without touching any
      // file — including a secret file — so every profile is validated before the revision
      // proof, and a save's secrets are written only after that proof holds.
      const inputs: Array<{ raw: Record<string, unknown>; secret: string | null }> = [];
      for (const raw of input.serviceProfiles) {
        if (!isRecord(raw)) {
          throw new AppError('serviceProfiles[] must be an object', {
            code: 'AGY_PROFILE_INVALID',
            statusCode: 400,
          });
        }
        const { secret, ...withoutSecret } = raw;
        if (secret !== undefined && typeof secret !== 'string') {
          throw new AppError('serviceProfiles[].secret must be a string', {
            code: 'AGY_PROFILE_SECRET_INVALID',
            statusCode: 400,
          });
        }
        inputs.push({
          raw: withoutSecret,
          secret: typeof secret === 'string' && secret.trim() !== '' ? secret.trim() : null,
        });
      }
      // One pass over an array so duplicate ids are refused, not silently last-wins.
      const profiles = normalizeStoredAgyServiceProfiles(inputs.map((entry) => entry.raw));
      const secretsById = new Map(inputs.map((entry, index) => [profiles[index].id, entry.secret]));
      // One-time, explicit migration on the first save: the legacy endpoint is preserved as
      // a `gemini-compatible` profile unless the caller already named that id.
      const current = readAgySettingsDocument(targets.settingsPath);
      if (!current.exists) {
        const legacy = readLegacyAgyEndpoint(targets.legacySettingsPath);
        if (legacy.endpoint !== null && !profiles.some((profile) => profile.id === legacy.endpoint?.id)) {
          profiles.push(legacyProfileFrom(legacy.endpoint));
        }
      }
      // The revision proof runs BEFORE any secret write, then the document write repeats it
      // atomically (the second read closes the race between proof and replace).
      if (current.revision !== input.expectedRevision) {
        throw new AppError(
          'The agy service profiles changed since they were read; reload and save again.',
          {
            code: 'REVISION_CONFLICT',
            statusCode: 409,
            details: {
              expectedRevision: input.expectedRevision,
              currentRevision: current.revision,
            },
          },
        );
      }
      for (const profile of profiles) {
        const secret = secretsById.get(profile.id);
        // WRITE-ONLY and SET-ONLY: a blank/omitted secret keeps the stored key; a non-blank
        // one replaces it. The value is never echoed in the response.
        if (secret !== null && secret !== undefined) {
          writeAgyProfileSecret(agyProfileSecretFile(targets, profile, homeDir), secret);
        }
      }
      writeAgySettingsDocument(targets.settingsPath, storedDocument(profiles), {
        expectedRevision: input.expectedRevision,
      });
      return readInternal();
    },
  };
}

/** The body keys a save may carry; everything else is refused rather than ignored. */
const WRITE_FIELDS: readonly string[] = ['expectedRevision', 'serviceProfiles'];

function stripRevisionVerifier(headerRevision: string | undefined): string | undefined {
  if (headerRevision === undefined) return undefined;
  return headerRevision.replace(/^W\//, '').replace(/^"|"$/g, '');
}

/**
 * Creates the profiles operations over one source. A missing source is a visible 500, never
 * an empty "not configured" reading that would look like a saved document.
 *
 * Consumers: `agy.module.ts` and `agy-settings-routes.ts`.
 */
export function createAgySettingsOperations(source: AgySettingsSource | undefined) {
  const requireSource = (): AgySettingsSource => {
    if (source === undefined) {
      throw new AppError('agy service profile settings are not configured', {
        code: 'AGY_SETTINGS_UNAVAILABLE',
        statusCode: 500,
      });
    }
    return source;
  };

  return {
    /** The profiles (Google Official first), their masked secret state and the revision. */
    getAgyServiceProfiles(): AgyServiceProfilesReading {
      return requireSource().read();
    },
    /**
     * Saves the profiles. `expectedRevision` (or `If-Match`) proves the editor read the
     * revision it is replacing; a stale value is the source's readable 409.
     */
    async updateAgyServiceProfiles(input: {
      body: unknown;
      headerRevision?: string | undefined;
    }): Promise<AgyServiceProfilesReading> {
      const settingsSource = requireSource();
      if (!isRecord(input.body)) {
        throw new AppError('body must be a JSON object', {
          code: 'INVALID_BODY',
          statusCode: 400,
        });
      }
      const unknownFields = Object.keys(input.body).filter((field) => !WRITE_FIELDS.includes(field));
      if (unknownFields.length > 0) {
        throw new AppError(`unknown field(s): ${unknownFields.join(', ')}`, {
          code: 'UNKNOWN_FIELD',
          statusCode: 400,
          details: { fields: unknownFields },
        });
      }
      if (input.body.serviceProfiles === undefined) {
        throw new AppError('serviceProfiles is required', {
          code: 'AGY_PROFILES_REQUIRED',
          statusCode: 400,
        });
      }
      const fromBody = typeof input.body.expectedRevision === 'string'
        ? input.body.expectedRevision.trim()
        : '';
      if (input.body.expectedRevision !== undefined && typeof input.body.expectedRevision !== 'string') {
        throw new AppError('expectedRevision must be a string', {
          code: 'INVALID_REVISION',
          statusCode: 400,
        });
      }
      const expectedRevision = fromBody || (stripRevisionVerifier(input.headerRevision) ?? '').trim();
      if (expectedRevision === '') {
        throw new AppError('expectedRevision is required to save', {
          code: 'REVISION_REQUIRED',
          statusCode: 400,
        });
      }
      return settingsSource.write({
        serviceProfiles: input.body.serviceProfiles,
        expectedRevision,
      });
    },
  };
}
