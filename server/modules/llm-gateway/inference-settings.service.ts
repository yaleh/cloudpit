/**
 * Settings → Inference: the operations behind `/api/settings/inference`.
 *
 * WHAT IT OWNS. The shared document THSR-006's runtime reads
 * (`~/.config/cloudpit/inference.settings.json`, or `INFERENCE_SETTINGS_PATH`): its reading with
 * a content-hash revision, a revision-proved atomic save, the two initial drafts and a one-call
 * connection test. No UI.
 *
 * THE VALIDATOR IS THE RUNTIME'S. A save is normalized by `buildDocument` and then PROVEN by
 * staging a temporary copy and handing it to `InferenceProfileRegistry`
 * (`assertValidInferenceDocument`), so a profile the runtime would refuse can never be stored.
 *
 * SECRETS ARE WRITE-ONLY. A draft may carry `secret`; a non-blank value is written to
 * `~/.config/cloudpit/inference-keys/<id>.key` (0600) and only its path is recorded. Every
 * response reports `{ set, masked }`, never the value.
 *
 * NO PATH IN A TEST FAILURE. `/test` answers the typed `InferenceError` code and its short,
 * path-free message; the settings file path and the key file path never travel back.
 */
import { existsSync } from 'node:fs';

import { readExpectedVersion } from '@/shared/settings-file.js';
import { AppError, isRecord } from '@/shared/utils.js';

import { GatewayInferenceClient } from './inference-client.js';
import { isInferenceError } from './inference-errors.js';
import { InferenceProfileRegistry } from './inference-profile-registry.js';
import {
  bodyRecord,
  buildDocument,
  defaultDrafts,
  legacyReading,
  profileReading,
  rawString,
  rejectUnknownFields,
} from './inference-settings.profiles.js';
import {
  assertValidInferenceDocument,
  INFERENCE_DOCUMENT_SCHEMA,
  MISSING_INFERENCE_REVISION,
  readInferenceDocument,
  resolveInferenceSettingsPaths,
  serializeInferenceDocument,
  stageInferenceCandidate,
  writeInferenceDocument,
  writeInferenceSecret,
} from './inference-settings.secrets.js';
import type { InferenceSettingsPaths } from './inference-settings.secrets.js';
import { INFERENCE_TEST_REQUEST } from './inference-settings.types.js';
import type {
  InferenceSettingsReading,
  InferenceSettingsService,
  InferenceSettingsServiceOptions,
} from './inference-settings.types.js';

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
  const homeDir = options.homeDir ?? process.env.HOME ?? '';
  // The RUNTIME registry, over the caller's precedence (an absent default may fall back to the
  // legacy gateway; an explicitly named path may not).
  const registryOptions = {
    env,
    homeDir,
    settingsPath: options.settingsPath,
    legacySettingsPath: options.legacySettingsPath,
  };
  const clientOptions = {
    ...(options.complete === undefined ? {} : { complete: options.complete }),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  };
  const paths = (): InferenceSettingsPaths => resolveInferenceSettingsPaths({
    env,
    homeDir,
    ...(options.settingsPath === undefined ? {} : { settingsPath: options.settingsPath }),
  });
  const newClient = (registryOptionsForCall: typeof registryOptions): GatewayInferenceClient =>
    new GatewayInferenceClient({
      registry: new InferenceProfileRegistry(registryOptionsForCall),
      ...clientOptions,
    });

  const read = (): InferenceSettingsReading => {
    const target = paths();
    if (existsSync(target.settingsPath)) {
      const document = readInferenceDocument(target.settingsPath);
      const registry = new InferenceProfileRegistry({
        env, homeDir, settingsPath: target.settingsPath, legacySettingsPath: null,
      });
      const rawProfiles = isRecord(document.document.profiles) ? document.document.profiles : {};
      const profiles = registry.profileIds().map((id) => {
        const raw = isRecord(rawProfiles[id]) ? rawProfiles[id] as Record<string, unknown> : {};
        return profileReading(registry.resolve(id), rawString(raw, 'apiKeyFile'), rawString(raw, 'apiKeyVar'), homeDir);
      });
      return { source: 'file', revision: document.revision, profiles, warnings: [], legacy: null };
    }
    // An explicitly named but absent document is the runtime's fail-closed state; only the
    // default location may let the legacy gateway BE the source. The legacy reading is always
    // reported, so the panel can say what else is on disk.
    const legacy = legacyReading(options);
    const legacyInEffect = !target.explicit && legacy.complete;
    const warnings = [...legacy.problems];
    if (legacyInEffect) {
      warnings.push('the legacy reply-suggestions gateway is in effect; save an initial draft to move it into the shared document');
    }
    return {
      source: legacyInEffect ? 'legacy' : 'none',
      revision: MISSING_INFERENCE_REVISION,
      profiles: [],
      warnings,
      legacy,
    };
  };

  return {
    read,

    async write(input) {
      try {
        const body = bodyRecord(input.body);
        rejectUnknownFields(body, ['expectedRevision', 'schema', 'profiles']);
        if (body.schema !== undefined && body.schema !== INFERENCE_DOCUMENT_SCHEMA) {
          throw new AppError(`schema must be ${INFERENCE_DOCUMENT_SCHEMA}`, { code: 'profile-invalid', statusCode: 400 });
        }
        if (!Array.isArray(body.profiles)) {
          throw new AppError('profiles must be an array', { code: 'profile-invalid', statusCode: 400 });
        }
        const expected = readExpectedVersion({ expectedVersion: body.expectedRevision }, input.headerRevision);
        const target = paths();
        const current = existsSync(target.settingsPath) ? readInferenceDocument(target.settingsPath) : null;
        const currentRevision = current?.revision ?? MISSING_INFERENCE_REVISION;
        if (expected !== currentRevision) {
          // Proved BEFORE any write: no key file, no document byte is touched below this line.
          throw new AppError('the inference settings changed since they were read; reload and save again', {
            code: 'REVISION_CONFLICT',
            statusCode: 409,
            details: { expectedRevision: expected, currentRevision },
          });
        }
        const currentProfiles = current !== null && isRecord(current.document.profiles)
          ? current.document.profiles as Record<string, unknown>
          : {};
        const candidate = buildDocument(body.profiles, currentProfiles, homeDir);
        assertValidInferenceDocument(candidate.document, candidate.secrets, { env, homeDir });
        for (const secret of candidate.secrets) writeInferenceSecret(secret.filePath, secret.secret);
        writeInferenceDocument(target.settingsPath, serializeInferenceDocument(candidate.document));
        return read();
      } catch (failure) {
        throw asAppError(failure);
      }
    },

    initialDraft(input) {
      const body = bodyRecord(input.body);
      rejectUnknownFields(body, ['source']);
      if (body.source === 'defaults') return { source: 'defaults', profiles: defaultDrafts(), warnings: [] };
      if (body.source !== 'legacy') {
        throw new AppError('source must be "defaults" or "legacy"', { code: 'profile-invalid', statusCode: 400 });
      }
      const legacy = legacyReading(options);
      if (!legacy.complete || legacy.profile === null) {
        throw new AppError('the legacy reply-suggestions gateway is not configured', {
          code: 'LEGACY_GATEWAY_INCOMPLETE',
          statusCode: 400,
          details: { present: legacy.present, problems: legacy.problems },
        });
      }
      return { source: 'legacy', profiles: [legacy.profile], warnings: [] };
    },

    async test(input) {
      const body = bodyRecord(input.body);
      rejectUnknownFields(body, ['profileId', 'profile']);
      if ((body.profileId === undefined) === (body.profile === undefined)) {
        throw new AppError('send either profileId or a profile draft', { code: 'profile-invalid', statusCode: 400 });
      }
      const startedAt = Date.now();
      let profileId: string | null = null;
      let dispose: (() => void) | null = null;
      try {
        let client: GatewayInferenceClient;
        if (body.profileId !== undefined) {
          if (typeof body.profileId !== 'string' || body.profileId.trim() === '') {
            throw new AppError('profileId must be a non-empty string', { code: 'profile-invalid', statusCode: 400 });
          }
          profileId = body.profileId.trim();
          client = newClient(registryOptions);
        } else {
          const draft = bodyRecord(body.profile);
          const candidate = buildDocument([draft], {}, homeDir);
          profileId = rawString(draft, 'id').trim();
          // Probe the DRAFT through the same registry over a private staged document; no save
          // path and no key file under the real home is touched.
          const staged = stageInferenceCandidate(candidate.document, candidate.secrets);
          dispose = staged.dispose;
          client = newClient({ env, homeDir, settingsPath: staged.settingsPath, legacySettingsPath: null });
        }
        const completion = await client.complete(profileId, INFERENCE_TEST_REQUEST);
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
      } finally {
        dispose?.();
      }
    },
  };
}
