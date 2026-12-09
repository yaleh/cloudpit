/**
 * Named agy service profiles — the source over the two documents.
 *
 * WHAT IT OWNS. One `read()` and one `write()` over the Cloudpit document, the per-profile
 * key files and the legacy endpoint:
 *   - read: implicit Google Official, the stored gateway profiles, and — only when the new
 *     document has not been written yet — the legacy single endpoint as a distinguishable
 *     `gemini-compatible` profile. Secrets are reported as `{ set, source, masked }`.
 *   - write: validates every profile, accepts each profile's `secret` as WRITE-ONLY
 *     (blank/omitted keeps the stored key), carries that key across a RENAME, migrates the
 *     legacy endpoint on the FIRST save, and proves `expectedRevision` before replacing the
 *     document (a stale one is a 409).
 *
 * HOW IT IS SPLIT. This file keeps the orchestration and the order of the write's steps —
 * validate first, prove the revision, then and only then touch a byte. The distinct
 * concerns live beside it: `agy-settings.schema.ts` (vocabulary and readings),
 * `agy-settings-validation.ts` (write-side validation), `agy-settings-store.ts` (paths and
 * documents), `agy-settings-secrets.ts` (key files), `agy-settings-legacy.ts` (the old
 * endpoint), `agy-settings-projection.ts` (how one profile becomes a reading/document row)
 * and `agy-settings-operations.ts` (the transport rules). The filesystem stays behind
 * `AgySettingsSource`, so the route layer never touches bytes.
 *
 * The three auth routes stay distinct end to end: Google Official is `google-native`, the
 * migrated legacy endpoint is `gemini-api-key`, and an ACP gateway profile is `gateway-acp`
 * with the one measured wire protocol `openai`.
 */
import { AppError, isRecord } from '@/shared/utils.js';

import {
  agyGoogleOfficialProfile,
  agyStoredProfileReading,
  type AgyServiceProfileReading,
  type AgyServiceProfilesReading,
  type AgyStoredServiceProfile,
} from './agy-settings.schema.js';
import { normalizeStoredAgyServiceProfiles, readAgyProfilePreviousId } from './agy-settings-validation.js';
import {
  agyProfileSecretFile,
  readAgySettingsDocument,
  resolveAgySettingsTargets,
  writeAgySettingsDocument,
} from './agy-settings-store.js';
import {
  deleteAgyProfileSecret,
  readAgyProfileSecret,
  writeAgyProfileSecret,
} from './agy-settings-secrets.js';
import { readLegacyAgyEndpoint } from './agy-settings-legacy.js';
import { legacyProfileFrom, observeSecret, storedDocument } from './agy-settings-projection.js';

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
      const inputs: Array<{
        raw: Record<string, unknown>;
        secret: string | null;
        previousId: string | null;
      }> = [];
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
          previousId: readAgyProfilePreviousId(raw),
        });
      }
      // One pass over an array so duplicate ids are refused, not silently last-wins.
      const profiles = normalizeStoredAgyServiceProfiles(inputs.map((entry) => entry.raw));
      const secretsById = new Map(inputs.map((entry, index) => [profiles[index].id, entry.secret]));
      // A rename is an edit of the SAME profile, so the key it already stored has to travel
      // with it; without this the new id's default file is empty and the reading flips to
      // `missing-secret` on a save that only changed a name.
      const previousIdById = new Map(
        inputs.map((entry, index) => [profiles[index].id, entry.previousId]),
      );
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
        const previousId = previousIdById.get(profile.id) ?? null;
        const renamed = previousId !== null && previousId !== profile.id;
        const secretFile = agyProfileSecretFile(targets, profile, homeDir);
        const previousSecretFile = renamed
          ? agyProfileSecretFile(targets, { id: previousId, secretFile: profile.secretFile }, homeDir)
          : null;

        if (secret !== null && secret !== undefined) {
          // WRITE-ONLY and SET-ONLY: a blank/omitted secret keeps the stored key; a non-blank
          // one replaces it. The value is never echoed in the response.
          writeAgyProfileSecret(secretFile, secret);
        } else if (previousSecretFile !== null) {
          // A blank secret on a rename carries the key over rather than clearing it: the
          // operator changed the id, not the credential.
          const carried = readAgyProfileSecret(previousSecretFile);
          if (carried !== null) {
            writeAgyProfileSecret(secretFile, carried);
          }
        }

        // The old default file is removed last, so an interrupted save leaves the key
        // readable under one id or the other rather than under neither.
        if (previousSecretFile !== null && previousSecretFile !== secretFile) {
          deleteAgyProfileSecret(previousSecretFile);
        }
      }
      writeAgySettingsDocument(targets.settingsPath, storedDocument(profiles), {
        expectedRevision: input.expectedRevision,
      });
      return readInternal();
    },
  };
}
