/**
 * The settings transport: the two operations the routes expose, over one source.
 *
 * The request shape (`expectedRevision` in the body or `If-Match`) is checked HERE, before
 * the source sees anything, so a malformed save never reaches the filesystem. A missing
 * source is a visible 500 rather than an empty "not configured" reading that would look like
 * a saved document.
 *
 * Consumers: `agy.module.ts` (composition) and `agy-settings-routes.ts`.
 */
import { AppError, isRecord } from '@/shared/utils.js';

import type { AgyServiceProfilesReading } from './agy-settings.schema.js';
import type { AgySettingsSource } from './agy-settings-service.js';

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
