/**
 * The Settings → Agents → agy custom-endpoint endpoints, as service operations.
 *
 * WHY A SIBLING FILE. `settings.service.ts` is the assembled application service; this
 * endpoint's transport contract (a version-proved save, a write-only secret, a real
 * connection probe) is a distinct concern with its own criterion, so it lives here and is
 * composed into the assembled service. The files stay behind
 * {@link AgyCustomEndpointSource}, so this file never touches the filesystem.
 *
 * WHAT IT OWNS. Transport validation only: the body must be an object, it may carry only the
 * declared fields, and the version the editor based its save on must be present (body or
 * `If-Match`). Field validation is the source schema's job, because the same rules have to
 * hold when the file is read at spawn time.
 */
import { readExpectedVersion } from '@/shared/settings-file.js';
import { AppError, isRecord } from '@/shared/utils.js';

import type {
  AgyCustomEndpointReading,
  AgyCustomEndpointSource,
  AgyEndpointConnectionProbe,
} from './agy-custom-endpoint.settings.js';

/** The body keys a save may carry; everything else is refused rather than ignored. */
const WRITE_FIELDS: readonly string[] = ['expectedVersion', 'endpoint', 'secret'];

/** The body keys a probe may carry (none today); an unknown field is a caller mistake. */
const TEST_FIELDS: readonly string[] = [];

/**
 * Creates the endpoint operations over one source. A missing source is a visible 500, never
 * an empty "not configured" reading that would look like a saved disabled endpoint.
 *
 * Consumers: `settings.service.ts`, which spreads these methods into the assembled service.
 */
export function createAgyCustomEndpointOperations(source: AgyCustomEndpointSource | undefined) {
  const requireSource = (): AgyCustomEndpointSource => {
    if (!source) {
      throw new AppError('agy custom endpoint settings are not configured', {
        code: 'AGY_CUSTOM_ENDPOINT_UNAVAILABLE',
        statusCode: 500,
      });
    }
    return source;
  };

  return {
    /** The saved endpoint, its secret's state (never the value) and the version to echo. */
    getAgyCustomEndpoint(): AgyCustomEndpointReading {
      return requireSource().read();
    },
    /**
     * Saves the endpoint. `expectedVersion` (or `If-Match`) proves the editor read the file it
     * is replacing; a stale value is the source's readable 409, not an overwrite.
     */
    async updateAgyCustomEndpoint(input: {
      body: unknown;
      headerVersion?: string | undefined;
    }): Promise<AgyCustomEndpointReading> {
      const endpointSource = requireSource();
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
      if (input.body.endpoint === undefined) {
        throw new AppError('endpoint is required', {
          code: 'AGY_ENDPOINT_REQUIRED',
          statusCode: 400,
        });
      }
      const expectedVersion = readExpectedVersion(input.body, input.headerVersion);
      return endpointSource.write({
        endpoint: input.body.endpoint,
        secret: input.body.secret,
        expectedVersion,
      });
    },
    /**
     * Probes the SAVED endpoint with the real Gemini-compatible request agy would make. The
     * browser names no URL and no secret; the source resolves both.
     */
    async testAgyCustomEndpointConnection(input: { body: unknown }): Promise<AgyEndpointConnectionProbe> {
      const endpointSource = requireSource();
      if (!isRecord(input.body)) {
        throw new AppError('body must be a JSON object', {
          code: 'INVALID_BODY',
          statusCode: 400,
        });
      }
      const unknownFields = Object.keys(input.body).filter((field) => !TEST_FIELDS.includes(field));
      if (unknownFields.length > 0) {
        throw new AppError(`unknown field(s): ${unknownFields.join(', ')}`, {
          code: 'UNKNOWN_FIELD',
          statusCode: 400,
          details: { fields: unknownFields },
        });
      }
      return endpointSource.testConnection();
    },
  };
}
