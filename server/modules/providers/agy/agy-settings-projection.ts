/**
 * The value shapes the agy service-profile source hands out.
 *
 * Two things live here and nowhere else: how one secret file is OBSERVED (a reading carries
 * `{ set, source, masked }` and never the value), and how the stored profiles are PROJECTED
 * — once into the API's reading, once back into the document that is written.
 *
 * The projection is deliberately a pure function of `(targets, profile, homeDir)`: it is
 * what makes "a rename only changed a name" testable without a filesystem, because both the
 * old and the new id resolve through the same `agyProfileSecretFile`.
 *
 * Consumers: `agy-settings-service.ts`.
 */
import {
  AGY_SECRET_MASK,
  agyStoredProfileReading,
  type AgyServiceProfileReading,
  type AgyStoredServiceProfile,
} from './agy-settings.schema.js';
import { agyProfileSecretFile, type AgySettingsTargets } from './agy-settings-store.js';
import { agyProfileSecretModeWarning, readAgyProfileSecret } from './agy-settings-secrets.js';
import { readLegacyAgyEndpoint, type LegacyAgyEndpointReading } from './agy-settings-legacy.js';

/** What one secret read contributes to a reading. */
export type SecretObservation = {
  reading: { set: boolean; source: 'file' | 'none'; masked: string };
  warnings: string[];
};

/** Reads one profile's key file and the mode warning it may carry; the value stays here. */
export function observeSecret(
  targets: AgySettingsTargets,
  profile: { id: string; secretFile: string },
  homeDir: string,
): SecretObservation {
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
export function legacyProfileFrom(
  endpoint: NonNullable<LegacyAgyEndpointReading['endpoint']>,
): AgyStoredServiceProfile {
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

/**
 * The document a save writes: only storable fields, in a fixed order, and never `previousId`
 * (that is a request-only hint the next read would otherwise try to migrate from again).
 */
export function storedDocument(profiles: AgyStoredServiceProfile[]): Record<string, unknown> {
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
