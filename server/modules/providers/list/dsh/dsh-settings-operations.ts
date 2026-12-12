import { AppError, isRecord } from '@/shared/utils.js';

import type { DshSettingsReading, DshSettingsSource } from './dsh-settings-service.js';

const WRITE_FIELDS = ['expectedRevision', 'profile', 'apiKey', 'removeCredential'] as const;

function revisionFromHeader(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.replace(/^W\//, '').replace(/^"|"$/g, '').trim();
}

export function createDshSettingsOperations(source: DshSettingsSource | undefined) {
  const requireSource = (): DshSettingsSource => {
    if (source === undefined) {
      throw new AppError('DSH profile settings are not configured', {
        code: 'DSH_SETTINGS_UNAVAILABLE', statusCode: 500,
      });
    }
    return source;
  };

  return {
    getDshProfile(): DshSettingsReading {
      return requireSource().read();
    },
    async updateDshProfile(input: { body: unknown; headerRevision?: string }): Promise<DshSettingsReading> {
      if (!isRecord(input.body)) throw new AppError('body must be a JSON object', { code: 'INVALID_BODY', statusCode: 400 });
      const unknownFields = Object.keys(input.body).filter((field) => !(WRITE_FIELDS as readonly string[]).includes(field));
      if (unknownFields.length > 0) {
        throw new AppError(`unknown field(s): ${unknownFields.join(', ')}`, {
          code: 'UNKNOWN_FIELD', statusCode: 400, details: { fields: unknownFields },
        });
      }
      if (input.body.profile === undefined) throw new AppError('profile is required', { code: 'DSH_PROFILE_REQUIRED', statusCode: 400 });
      if (input.body.expectedRevision !== undefined && typeof input.body.expectedRevision !== 'string') {
        throw new AppError('expectedRevision must be a string', { code: 'INVALID_REVISION', statusCode: 400 });
      }
      const expectedRevision = (typeof input.body.expectedRevision === 'string' ? input.body.expectedRevision.trim() : '')
        || revisionFromHeader(input.headerRevision)
        || '';
      if (expectedRevision === '') throw new AppError('expectedRevision is required to save', { code: 'REVISION_REQUIRED', statusCode: 400 });
      return requireSource().write({
        expectedRevision,
        profile: input.body.profile,
        ...(input.body.apiKey === undefined ? {} : { apiKey: input.body.apiKey as string }),
        ...(input.body.removeCredential === undefined ? {} : { removeCredential: input.body.removeCredential as boolean }),
      });
    },
  };
}
