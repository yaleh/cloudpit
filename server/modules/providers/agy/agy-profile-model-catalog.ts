/**
 * agy catalog offer identity — the public contract for profile-bound models.
 *
 * WHAT AN OFFER IS. An agy picker row is not a model id alone: the SAME model id
 * can be advertised by Google Official and by two different gateway profiles,
 * and those are three different execution routes. The identity is therefore the
 * pair `(serviceProfileId, model)`. This module reads that identity off the one
 * catalog the server already serves (`GET /api/providers/agy/models`) and
 * refuses a selection that is not an offer of the named profile.
 *
 * WHY A CATALOG READING, NOT A SECOND DISCOVERY. The model adapter
 * (`list/agy/agy-models.provider.ts`) merges each profile's discovered catalog
 * into the picker rows (see `list/agy/host/catalog/agy-profile-catalog.ts`). The
 * writers that validate a selection — the session gateway, the active-model
 * route, the profile rebind — read the merged catalog, so what they accept is
 * exactly what the picker showed. A gateway model id the profile's catalog does
 * not advertise has no row and is refused by
 * {@link assertAgyProfileModelOffer}; there is no freeform picker path.
 *
 * CODEX-SPECIFIC FIELDS ARE NOT PART OF THIS CONTRACT. The persisted binding is
 * its own session column (`service_profile_id`, read/written by
 * `agy-session-profile-binding.ts`), never the Codex provider-binding column or
 * a custom-model row. The generic picker `binding` is the only shared
 * vocabulary.
 *
 * AC-394: this file re-exports the leaf one-way and imports only
 * `server/shared` plus `agy-settings.schema.ts` beside it; it is never imported
 * back from `list/agy`.
 */
import type { ProviderModelOption, ProviderModelsDefinition } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import {
  AGY_GOOGLE_OFFICIAL_PROFILE_ID,
  AGY_GOOGLE_OFFICIAL_PROFILE_LABEL,
  AGY_SERVICE_PROFILES_SETTINGS_PATH_ENV as CATALOG_PROFILES_PATH_ENV,
} from '../list/agy/host/catalog/agy-profile-catalog.js';

import { AGY_GOOGLE_OFFICIAL_PROFILE_ID as SCHEMA_OFFICIAL_PROFILE_ID } from './agy-settings.schema.js';
import { AGY_SERVICE_PROFILES_SETTINGS_PATH_ENV as SETTINGS_STORE_PROFILES_PATH_ENV } from './agy-settings-store.js';

export {
  AGY_GOOGLE_OFFICIAL_PROFILE_ID,
  AGY_GOOGLE_OFFICIAL_PROFILE_LABEL,
  AGY_GATEWAY_ENABLE_AUTH_ENV,
  AGY_GATEWAY_URL_ENV,
  AGY_GATEWAY_API_KEY_ENV,
  AGY_GATEWAY_WIRE_PROTOCOL_ENV,
  AGY_GATEWAY_WIRE_PROTOCOL,
  createAgyGatewayCatalogSource,
  discoverAgyGatewayModels,
  readAgyGatewayProfiles,
  readAgyGatewayProfileSecret,
  toAgyGatewayModelOptions,
  type AgyDiscoveredModel,
  type AgyGatewayCatalogEntry,
  type AgyGatewayCatalogSource,
  type AgyGatewayCatalogSourceOptions,
  type AgyGatewayProfileDescriptor,
} from '../list/agy/host/catalog/agy-profile-catalog.js';

/**
 * The owners of the two literals must agree: the settings source writes the
 * document under this env name, and the catalog leaf reads it. There is no
 * compile-time link between two string constants, so the drift is made loud.
 */
if (SCHEMA_OFFICIAL_PROFILE_ID !== AGY_GOOGLE_OFFICIAL_PROFILE_ID) {
  throw new Error('agy official profile ids drifted between the schema and the catalog');
}
if (SETTINGS_STORE_PROFILES_PATH_ENV !== CATALOG_PROFILES_PATH_ENV) {
  throw new Error('agy service-profile document env names drifted');
}

/** One gateway offer read from the merged catalog. */
export type AgyGatewayProfileOffer = {
  profileId: string;
  profileLabel: string;
  model: string;
  label: string;
};

/** The merged catalog split by route identity: official rows are binding-less. */
export type AgyCatalogOfferReading = {
  official: ProviderModelOption[];
  gateway: AgyGatewayProfileOffer[];
};

/**
 * Splits the served catalog into the official route and each gateway profile.
 *
 * Official rows stay binding-less on purpose: there is exactly one default
 * route, and the composer's own route taxonomy treats "no binding" as it. A
 * bound row always names the profile it runs under, which is what keeps two
 * profiles advertising the same model id apart.
 */
export function readAgyCatalogOffers(
  catalog: ProviderModelsDefinition,
): AgyCatalogOfferReading {
  const official: ProviderModelOption[] = [];
  const gateway: AgyGatewayProfileOffer[] = [];
  for (const option of catalog.OPTIONS) {
    const binding = option.binding;
    if (binding && typeof binding.id === 'string' && binding.id.trim() !== '') {
      gateway.push({
        profileId: binding.id.trim(),
        profileLabel: binding.label?.trim() || binding.id.trim(),
        model: option.value,
        label: option.label || option.value,
      });
    } else if (option.modelProviderId === undefined) {
      official.push(option);
    }
  }
  return { official, gateway };
}

/** The gateway offer `(profileId, model)`, or null when that profile does not advertise it. */
export function findAgyGatewayProfileOffer(
  reading: AgyCatalogOfferReading,
  profileId: string,
  model: string,
): AgyGatewayProfileOffer | null {
  return reading.gateway.find((offer) => offer.profileId === profileId && offer.model === model) ?? null;
}

/**
 * Refuses anything that is not the exact offer of the named profile.
 *
 * A model id advertised by ANOTHER profile is not selectable under this one —
 * that is the whole point of profile-bound offers. Google Official is a real
 * profile id (`google-official`); a blank/unknown profile is refused rather
 * than silently defaulted.
 */
export function assertAgyProfileModelOffer(
  catalog: ProviderModelsDefinition,
  profileId: string,
  model: string,
): AgyGatewayProfileOffer | ProviderModelOption {
  const normalizedProfile = profileId.trim();
  const normalizedModel = model.trim();
  if (!normalizedProfile) {
    throw new AppError('serviceProfileId is required for an agy model selection.', {
      code: 'AGY_SERVICE_PROFILE_REQUIRED',
      statusCode: 400,
    });
  }
  if (!normalizedModel) {
    throw new AppError('model is required.', {
      code: 'MODEL_REQUIRED',
      statusCode: 400,
    });
  }
  const reading = readAgyCatalogOffers(catalog);
  if (normalizedProfile === AGY_GOOGLE_OFFICIAL_PROFILE_ID) {
    const offer = reading.official.find((option) => option.value === normalizedModel);
    if (offer) {
      return offer;
    }
    throw new AppError(
      `"${normalizedModel}" is not offered by Google Official. `
        + `Supported models: ${reading.official.map((option) => option.value).join(', ')}.`,
      {
        code: 'AGY_PROFILE_MODEL_UNKNOWN',
        statusCode: 400,
        details: {
          serviceProfileId: normalizedProfile,
          model: normalizedModel,
          supported: reading.official.map((option) => option.value),
        },
      },
    );
  }
  const offer = findAgyGatewayProfileOffer(reading, normalizedProfile, normalizedModel);
  if (offer) {
    return offer;
  }
  const profileOffers = reading.gateway.filter((entry) => entry.profileId === normalizedProfile);
  if (profileOffers.length === 0) {
    throw new AppError(
      `Unknown agy service profile "${normalizedProfile}". Configured gateway profiles: `
        + `${[...new Set(reading.gateway.map((entry) => entry.profileId))].join(', ') || '(none)'}.`,
      {
        code: 'AGY_SERVICE_PROFILE_UNKNOWN',
        statusCode: 400,
        details: { serviceProfileId: normalizedProfile },
      },
    );
  }
  throw new AppError(
    `"${normalizedModel}" is not offered by agy service profile "${normalizedProfile}". `
      + `Supported models: ${profileOffers.map((entry) => entry.model).join(', ')}.`,
    {
      code: 'AGY_PROFILE_MODEL_UNKNOWN',
      statusCode: 400,
      details: {
        serviceProfileId: normalizedProfile,
        model: normalizedModel,
        supported: profileOffers.map((entry) => entry.model),
      },
    },
  );
}
