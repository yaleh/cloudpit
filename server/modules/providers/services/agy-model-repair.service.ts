/**
 * Repair a stale agy `(service_profile_id, model)` pair, and report one.
 *
 * THE INCIDENT. A session row can be left naming a model the bound service
 * profile no longer offers (a gateway catalog renamed or removed the row). The
 * turn-time guard keeps the turn alive by falling back to the model the live
 * ACP session already runs, but the row keeps the impossible pair, so every cold
 * load repeats the fallback. This module is the write side of the fix — record
 * the resolved model under the SAME profile, never move the profile — plus the
 * read side that lets `/active-model` state the problem instead of presenting
 * the pair as normal.
 *
 * WHY IT LIVES IN `services/`. `modules/providers/agy` already imports this
 * package, so it may not import that subpackage back (AC-394). The profile id
 * it needs is the leaf constant under `list/agy/host`, which imports nothing
 * from `services/` — the edge stays one-way.
 *
 * NON-FATAL BY CONTRACT. A repair that cannot be validated is not written and
 * is logged; it never throws into the turn that asked for it.
 */
import { sessionProfileBindingDb } from '@/modules/database/index.js';
import { AGY_GOOGLE_OFFICIAL_PROFILE_ID } from '@/modules/providers/list/agy/host/catalog/agy-profile-catalog.js';
import type { AgyResolvedModelFallback } from '@/modules/providers/list/agy/host/turn/agy-turn-model-resolution.js';
import { providerModelsService } from '@/modules/providers/services/provider-models.service.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type {
  LLMProvider,
  ProviderModelOption,
  ProviderModelsDefinition,
  ProviderSessionModel,
} from '@/shared/types.js';

/** The fallback facts one dispatched turn hands to the recorder. */
export type { AgyResolvedModelFallback };

/** The machine-readable reason `/active-model` reports for a stale agy pair. */
export type AgyModelSelectionProblem = {
  /** `invalid` is a measured mismatch; `unverified` means discovery failed. */
  status: 'invalid' | 'unverified';
  code: string;
  message: string;
  serviceProfileId: string;
  supportedModels: string[];
};

/** The live model facts the read side uses to prefer a suggestion. */
export type AgyLiveModelHint = {
  currentModelId: string | null;
  availableModels: ReadonlyArray<{ id: string }> | null;
};

/** The narrow store surface this module needs (`sessionProfileBindingDb` satisfies it). */
export type AgyModelRepairBindingStore = {
  read(sessionId: string): { model: string | null; service_profile_id: string | null } | null;
  write(sessionId: string, binding: { model: string; serviceProfileId: string }): boolean;
};

export type AgyModelRepairDependencies = {
  getProviderModels(provider: LLMProvider): Promise<ProviderModelsDefinition>;
  sessionProfileBinding: AgyModelRepairBindingStore;
  /** The live host's advertised facts; absent means no host is live. */
  readLiveModelHint?(sessionId: string): AgyLiveModelHint | null;
  log?(line: string): void;
};

/** The reading the active-model route merges over the resolved session model. */
export type AgySessionModelSelectionReading = Pick<
  ProviderSessionModel,
  'modelSelectionProblem' | 'suggestedModel'
> & { serviceProfileId?: string };

/** The profile an offer belongs to; official rows are the binding-less ones. */
function offerProfileId(option: ProviderModelOption): string {
  const bindingId = option.binding?.id?.trim();
  if (bindingId) {
    return bindingId;
  }
  return option.modelProviderId === undefined ? AGY_GOOGLE_OFFICIAL_PROFILE_ID : '';
}

/** Every model id the named profile offers, in catalog order. */
export function readAgyProfileOfferModels(
  catalog: ProviderModelsDefinition,
  profileId: string,
): string[] {
  return catalog.OPTIONS
    .filter((option) => offerProfileId(option) === profileId)
    .map((option) => option.value);
}

/** Whether `model` is an offer of `profileId` — the only pair the row may hold. */
function isProfileOffer(
  catalog: ProviderModelsDefinition,
  profileId: string,
  model: string,
): boolean {
  return readAgyProfileOfferModels(catalog, profileId).includes(model.trim());
}

/**
 * The model to show the composer as a replacement, never to write.
 *
 * A live host's current model is the best answer when the bound profile still
 * offers it (it is what the next turn will actually run). With no live host,
 * the profile's own default/first offer is the honest suggestion.
 */
function suggestModel(
  catalog: ProviderModelsDefinition,
  profileId: string,
  offers: readonly string[],
  live: AgyLiveModelHint | null,
): string | null {
  const liveModel = live?.currentModelId?.trim();
  if (liveModel && offers.includes(liveModel)) {
    return liveModel;
  }
  if (offers.length === 0) {
    return null;
  }
  if (profileId === AGY_GOOGLE_OFFICIAL_PROFILE_ID && offers.includes(catalog.DEFAULT)) {
    return catalog.DEFAULT;
  }
  return offers[0];
}

/**
 * The read-side helper: validate the ROW's pair against the served catalog.
 *
 * It never writes. A non-agy provider answers the neutral reading; an agy row
 * with no recorded model has nothing to be stale; a catalog read failure is
 * reported as `unverified` rather than guessed at.
 */
export async function readAgySessionModelSelection(
  provider: LLMProvider,
  sessionId: string,
  deps: Pick<AgyModelRepairDependencies, 'getProviderModels' | 'sessionProfileBinding' | 'readLiveModelHint'>,
): Promise<AgySessionModelSelectionReading> {
  if (provider !== 'agy') {
    return { modelSelectionProblem: null, suggestedModel: null };
  }
  const recorded = deps.sessionProfileBinding.read(sessionId);
  if (!recorded?.model) {
    return { modelSelectionProblem: null, suggestedModel: null };
  }
  const serviceProfileId = recorded.service_profile_id?.trim() || AGY_GOOGLE_OFFICIAL_PROFILE_ID;
  let catalog: ProviderModelsDefinition;
  try {
    catalog = await deps.getProviderModels('agy');
  } catch {
    return {
      serviceProfileId,
      modelSelectionProblem: {
        status: 'unverified',
        code: 'AGY_MODEL_CATALOG_UNAVAILABLE',
        message: 'The agy model catalog could not be read, so this session\'s model cannot be verified.',
        serviceProfileId,
        supportedModels: [],
      },
      suggestedModel: null,
    };
  }
  const offers = readAgyProfileOfferModels(catalog, serviceProfileId);
  if (offers.includes(recorded.model)) {
    return { serviceProfileId, modelSelectionProblem: null, suggestedModel: null };
  }
  return {
    serviceProfileId,
    modelSelectionProblem: {
      status: 'invalid',
      code: 'AGY_MODEL_NOT_ADVERTISED',
      message: `Model "${recorded.model}" is not offered by agy service profile "${serviceProfileId}".`,
      serviceProfileId,
      supportedModels: offers,
    },
    suggestedModel: suggestModel(catalog, serviceProfileId, offers, deps.readLiveModelHint?.(sessionId) ?? null),
  };
}

/** Reads the live host's model facts through the registry port, or null. */
export function readAgyLiveModelHint(sessionId: string): AgyLiveModelHint | null {
  try {
    const driver = readProviderRegistryPort().resolveProvider('agy').hostDriver as unknown as {
      readModelSelectionHint?(id: string): { modelId: string | null; availableModels: ReadonlyArray<{ id: string }> | null } | null;
    } | undefined;
    const hint = driver?.readModelSelectionHint?.(sessionId);
    if (!hint) {
      return null;
    }
    return { currentModelId: hint.modelId, availableModels: hint.availableModels };
  } catch {
    return null;
  }
}

export function createAgyModelRepairService(dependencies: AgyModelRepairDependencies) {
  const log = dependencies.log ?? ((line: string) => console.warn(line));

  /**
   * Records the model a fallback turn actually ran on, under the same profile.
   *
   * The row is the only thing rewritten; the profile id is read from the row and
   * must equal the one the turn ran under, so this can never move a session to
   * another endpoint. Idempotent: a row already naming the resolved model is a
   * no-op. Any validation failure, catalog failure or write failure is logged and
   * answered `rejected` — the turn keeps its resolved model in memory regardless.
   */
  const recordResolvedModel = async (
    input: AgyResolvedModelFallback,
  ): Promise<'repaired' | 'unchanged' | 'rejected'> => {
    try {
      const recorded = dependencies.sessionProfileBinding.read(input.appSessionId);
      if (!recorded) {
        return 'rejected';
      }
      const recordedProfile = recorded.service_profile_id?.trim() || AGY_GOOGLE_OFFICIAL_PROFILE_ID;
      const profileId = input.serviceProfileId?.trim() || recordedProfile;
      // Never change the profile: a fallback is a model repair, not a rebind.
      if (profileId !== recordedProfile) {
        return 'rejected';
      }
      if (recorded.model === input.resolvedModel) {
        return 'unchanged';
      }
      const catalog = await dependencies.getProviderModels('agy');
      if (!isProfileOffer(catalog, profileId, input.resolvedModel)) {
        return 'rejected';
      }
      const written = dependencies.sessionProfileBinding.write(input.appSessionId, {
        model: input.resolvedModel,
        serviceProfileId: profileId,
      });
      if (!written) {
        return 'rejected';
      }
      log(`[agy] model repair session=${input.appSessionId} requested=${input.requestedModel} resolved=${input.resolvedModel} profile=${profileId} reason=${input.reason}`);
      return 'repaired';
    } catch (error) {
      log(`[agy] model repair failed session=${input.appSessionId} reason=${input.reason} error=${error instanceof Error ? error.message : 'unknown error'}`);
      return 'rejected';
    }
  };

  return {
    recordResolvedModel,
    readModelSelection: (provider: LLMProvider, sessionId: string) =>
      readAgySessionModelSelection(provider, sessionId, dependencies),
  };
}

/** Production wiring: the caller-supplied catalog, the session row, the live host port. */
export const agyModelRepairService = createAgyModelRepairService({
  getProviderModels: (provider) => providerModelsService.getProviderModels(provider),
  sessionProfileBinding: sessionProfileBindingDb,
  readLiveModelHint: readAgyLiveModelHint,
});
