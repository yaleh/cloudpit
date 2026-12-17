/**
 * Settings → Inference: the operations behind `/api/settings/inference` (v2).
 *
 * WHAT IT OWNS. The one shared document (`~/.config/cloudpit/inference.settings.json`, or
 * `INFERENCE_SETTINGS_PATH`) and the one token file (`~/.config/cloudpit/inference.token`):
 * a reading with a content-hash revision, a revision-proved atomic save, and a one-call
 * connection test. No profile CRUD, no draft staging, no legacy import, no UI.
 *
 * THE VALIDATOR IS THE RUNTIME'S. A save is normalized by `buildInferenceDocument` and
 * validated by `parseInferenceDocument` — exactly the function the reader resolves through —
 * so a document the runtime would refuse can never be stored.
 *
 * THE TOKEN IS WRITE-ONLY. A save may carry `token`; a non-blank value is written to the
 * fixed `0600` file and never echoed. A blank or absent token keeps the stored value. Every
 * response reports `tokenSet`, never the value and never the token path.
 *
 * NO PATH IN A TEST FAILURE. `/test` answers the typed `InferenceError` code and its short,
 * path-free message; the settings path and the token path never travel back.
 */
import os from 'node:os';

import { readExpectedVersion } from '@/shared/settings-file.js';
import { AppError } from '@/shared/utils.js';

import { GatewayInferenceClient } from './inference-client.js';
import { isInferenceError } from './inference-errors.js';
import { InferenceSettingsReader } from './inference-profile-registry.js';
import type { InferenceSettingsReaderOptions } from './inference-profile-registry.js';
import {
  bodyRecord,
  buildInferenceDocument,
  rejectUnknownFields,
} from './inference-settings.profiles.js';
import {
  INFERENCE_DOCUMENT_SCHEMA,
  serializeInferenceDocument,
  writeInferenceDocumentAtomically,
  writeInferenceToken,
} from './inference-settings.secrets.js';
import { INFERENCE_TEST_REQUEST } from './inference-settings.types.js';
import type {
  InferenceSettingsReading,
  InferenceSettingsService,
  InferenceSettingsServiceOptions,
} from './inference-settings.types.js';

const WRITE_FIELDS = ['expectedRevision', 'schema', 'provider', 'profiles', 'token'] as const;

function asAppError(failure: unknown): AppError {
  if (failure instanceof AppError) return failure;
  if (isInferenceError(failure)) return new AppError(failure.message, { code: failure.code, statusCode: 400 });
  return new AppError('the inference settings request failed', { code: 'INFERENCE_SETTINGS_FAILED', statusCode: 500 });
}

/** Creates the service over one environment/home; every read resolves its paths at call time. */
export function createInferenceSettingsService(
  options: InferenceSettingsServiceOptions = {},
): InferenceSettingsService {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? process.env.HOME ?? os.homedir();
  const readerOptions = (): InferenceSettingsReaderOptions => ({
    env,
    homeDir,
    ...(options.settingsPath === undefined ? {} : { settingsPath: options.settingsPath }),
    ...(options.tokenPath === undefined ? {} : { tokenPath: options.tokenPath }),
  });
  const newReader = (): InferenceSettingsReader => new InferenceSettingsReader(readerOptions());
  const newClient = (reader: InferenceSettingsReader): GatewayInferenceClient =>
    new GatewayInferenceClient({
      reader,
      ...(options.complete === undefined ? {} : { complete: options.complete }),
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    });

  const read = (): InferenceSettingsReading => {
    const snapshot = newReader().readSettings();
    const warnings = snapshot.tokenSet ? [] : ['no access token is configured'];
    return {
      revision: snapshot.revision,
      provider: snapshot.provider,
      profiles: snapshot.profiles,
      tokenSet: snapshot.tokenSet,
      warnings,
    };
  };

  return {
    read,

    async write(input) {
      try {
        const body = bodyRecord(input.body);
        rejectUnknownFields(body, WRITE_FIELDS);
        if (body.schema !== undefined && body.schema !== INFERENCE_DOCUMENT_SCHEMA) {
          throw new AppError(`schema must be ${INFERENCE_DOCUMENT_SCHEMA}`, { code: 'profile-invalid', statusCode: 400 });
        }
        const expected = readExpectedVersion({ expectedVersion: body.expectedRevision }, input.headerRevision);
        const reader = newReader();
        const currentRevision = reader.currentRevision();
        if (expected !== currentRevision) {
          // Proved BEFORE any write: no token byte and no document byte is touched below this line.
          throw new AppError('the inference settings changed since they were read; reload and save again', {
            code: 'REVISION_CONFLICT',
            statusCode: 409,
            details: { expectedRevision: expected, currentRevision },
          });
        }
        if (body.token !== undefined && typeof body.token !== 'string') {
          throw new AppError('token must be a string', { code: 'profile-invalid', statusCode: 400 });
        }
        const document = buildInferenceDocument(body);
        const token = typeof body.token === 'string' ? body.token.trim() : '';
        // A blank token keeps the stored value; a non-blank one replaces it write-only.
        if (token !== '') writeInferenceToken(reader.tokenPath, token);
        writeInferenceDocumentAtomically(reader.settingsPath, serializeInferenceDocument(document));
        return read();
      } catch (failure) {
        throw asAppError(failure);
      }
    },

    async test(input) {
      const body = bodyRecord(input.body);
      rejectUnknownFields(body, ['profileId']);
      if (typeof body.profileId !== 'string' || body.profileId.trim() === '') {
        throw new AppError('profileId must be a non-empty string', { code: 'profile-invalid', statusCode: 400 });
      }
      const profileId = body.profileId.trim();
      const startedAt = Date.now();
      try {
        const completion = await newClient(newReader()).complete(profileId, INFERENCE_TEST_REQUEST);
        return {
          ok: true,
          profileId: completion.provenance.profileId,
          protocol: completion.provenance.protocol,
          model: completion.provenance.model,
          latencyMs: Date.now() - startedAt,
          stopReason: completion.stopReason,
          usage: { inputTokens: completion.inputTokens, outputTokens: completion.outputTokens },
          text: completion.text.slice(0, 200),
        };
      } catch (failure) {
        if (isInferenceError(failure)) {
          return { ok: false, profileId, latencyMs: Date.now() - startedAt, code: failure.code, message: failure.message };
        }
        return {
          ok: false,
          profileId,
          latencyMs: Date.now() - startedAt,
          code: 'upstream-network',
          message: 'the inference connection test failed',
        };
      }
    },
  };
}
