/**
 * agy session ⇄ service-profile binding — persistence, restore and rebind.
 *
 * THE BINDING BELONGS TO THE SESSION ROW. A session's model was selected under
 * ONE service profile (Google Official or a configured gateway). Restoring it
 * must resolve that profile from the ROW, never from whatever the Settings page
 * currently has selected — otherwise re-ordering the profiles would silently
 * move an existing conversation onto another endpoint. The row column is agy's
 * own `service_profile_id`; this module never reads or writes the Codex
 * provider-binding column or a custom-model row.
 *
 * SAME PROFILE, LIVE. Switching to another model advertised by the SAME profile
 * is an ordinary model change (`assertAgyModelSwitchAllowed` answers silently).
 * Switching PROFILE — including Google Official -> a gateway and gateway A ->
 * gateway B — is a rebind: it needs a separate explicit operation
 * (`createAgySessionProfileBindingService().rebind`) and is refused while a
 * resident host is live, because a running ACP process cannot change the
 * endpoint/account its conversation was opened under. The person closes the
 * host first; this module never closes it for them.
 *
 * AC-394: imports `server/shared` and the catalog contract beside it only.
 */
import type {
  LLMProvider,
  ProviderModelsDefinition,
  ProviderSessionModel,
  SessionLaunchSelection,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import {
  AGY_GOOGLE_OFFICIAL_PROFILE_ID,
  AGY_GOOGLE_OFFICIAL_PROFILE_LABEL,
  assertAgyProfileModelOffer,
  type AgyGatewayProfileOffer,
} from './agy-profile-model-catalog.js';

/** The session-row fields a profile binding reads. */
export type AgySessionProfileBindingRow = {
  provider: string;
  model: string | null;
  service_profile_id?: string | null;
};

/** One persisted binding as the readers see it. */
export type AgySessionProfileBinding = {
  serviceProfileId: string;
  model: string | null;
  /** False when the row never recorded a profile and this is the implicit official route. */
  explicit: boolean;
};

/**
 * The profile a session actually runs under. An agy row that never recorded
 * one has been running the Google Official route, so that is the honest answer;
 * a non-agy row has no agy profile at all.
 */
export function effectiveAgyServiceProfileId(
  row: Pick<AgySessionProfileBindingRow, 'provider' | 'service_profile_id'>,
): string | null {
  if (row.provider !== 'agy') return null;
  const recorded = row.service_profile_id?.trim();
  return recorded ? recorded : AGY_GOOGLE_OFFICIAL_PROFILE_ID;
}

/**
 * Reads the persisted binding. The profile comes from the row and nothing else:
 * settings order, the current picker value or the profile's label are not
 * inputs, so a restore is deterministic even if Settings was edited meanwhile.
 */
export function resolveAgySessionProfileBinding(
  row: AgySessionProfileBindingRow,
): AgySessionProfileBinding | null {
  if (row.provider !== 'agy') return null;
  const recorded = row.service_profile_id?.trim();
  return {
    serviceProfileId: recorded ? recorded : AGY_GOOGLE_OFFICIAL_PROFILE_ID,
    model: row.model?.trim() || null,
    explicit: Boolean(recorded),
  };
}

/**
 * Refuses a model change that would also change the session's profile.
 *
 * `recordedProfileId` is the effective profile (implicit official included);
 * `requestedProfileId` is the profile of the offer the caller clicked. Equal
 * values are a live model switch; different values need the explicit rebind
 * operation and a closed host.
 */
export function assertAgyModelSwitchAllowed(
  recordedProfileId: string | null,
  requestedProfileId: string,
): void {
  if (!recordedProfileId || recordedProfileId === requestedProfileId) {
    return;
  }
  throw new AppError(
    `This session is bound to the "${recordedProfileId}" service profile; "${requestedProfileId}" `
      + 'is a different profile. Close the resident host and use the explicit service-profile '
      + 'rebind action instead of changing the model.',
    {
      code: 'AGY_PROFILE_REBIND_REQUIRED',
      statusCode: 409,
      details: {
        recordedServiceProfileId: recordedProfileId,
        requestedServiceProfileId: requestedProfileId,
      },
    },
  );
}

/** The validation seams the launch/model writers use; `providerModelsService` satisfies them. */
export type AgySelectionValidationDeps = {
  assertSelectableModel(provider: LLMProvider, model: string): Promise<string>;
  getProviderModels(provider: LLMProvider): Promise<ProviderModelsDefinition>;
};

/** The profile of a selection: explicit service profile, else the picker's generic binding. */
export function resolveRequestedAgyServiceProfileId(input: {
  serviceProfileId?: string | null;
  modelProviderId?: string | null;
  model?: string | null;
}): string {
  const explicit = input.serviceProfileId?.trim() || input.modelProviderId?.trim();
  if (explicit) return explicit;
  return AGY_GOOGLE_OFFICIAL_PROFILE_ID;
}

/**
 * Validates a session-creation selection and records the profile identity on it.
 *
 * Non-agy providers keep the existing contract verbatim. For agy the model is
 * checked against the offer of the NAMED profile (not merely "a value that
 * appears somewhere in the catalog"), the resolved profile id is written onto
 * the selection, and the generic picker binding is cleared so the Codex
 * provider-binding column is never used as agy profile storage.
 */
export async function prepareSessionLaunchSelection(
  provider: LLMProvider,
  selection: SessionLaunchSelection,
  deps: AgySelectionValidationDeps,
): Promise<void> {
  if (!selection.model) {
    return;
  }
  if (provider !== 'agy') {
    selection.model = await deps.assertSelectableModel(provider, selection.model);
    return;
  }
  const profileId = resolveRequestedAgyServiceProfileId(selection);
  const offer = assertAgyProfileModelOffer(
    await deps.getProviderModels('agy'),
    profileId,
    selection.model,
  );
  selection.model = 'value' in offer ? offer.value : offer.model;
  selection.serviceProfileId = profileId;
  delete selection.modelProviderId;
}

/** The row store the binding operations speak to (`sessionProfileBindingDb` satisfies it). */
export type AgyProfileBindingStore = {
  read(sessionId: string): { model: string | null; service_profile_id: string | null } | null;
  write(sessionId: string, binding: { model: string; serviceProfileId: string }): boolean;
};

/** The persisted profile binding access the model writer needs. */
export type AgyModelSelectionDeps = AgySelectionValidationDeps & {
  setSessionModel(
    provider: LLMProvider,
    sessionId: string,
    model: string,
    modelProviderId?: string | null,
  ): ProviderSessionModel | null;
  sessionProfileBinding: AgyProfileBindingStore;
};

/**
 * Records one active-model choice, returning the stored selection and the
 * profile the client should hold.
 *
 * A session that already recorded a profile may change its model only within
 * that profile; any profile change is the same 409 the composer shows for a
 * Codex provider switch. A pre-row session (the model was clicked before the
 * session gateway allocated an id) is not a refusal: the answer carries the
 * profile, and the first row write persists it.
 */
export async function recordSessionModelSelection(
  provider: LLMProvider,
  sessionId: string,
  payload: { model: string; modelProviderId?: string; serviceProfileId?: string },
  deps: AgyModelSelectionDeps,
): Promise<{ stored: ProviderSessionModel | null; serviceProfileId: string | null }> {
  if (provider !== 'agy') {
    return {
      stored: deps.setSessionModel(provider, sessionId, payload.model, payload.modelProviderId),
      serviceProfileId: null,
    };
  }
  const requestedProfileId = resolveRequestedAgyServiceProfileId(payload);
  const offer = assertAgyProfileModelOffer(
    await deps.getProviderModels('agy'),
    requestedProfileId,
    payload.model,
  );
  const model = 'value' in offer ? offer.value : offer.model;
  const recorded = deps.sessionProfileBinding.read(sessionId);
  if (recorded) {
    assertAgyModelSwitchAllowed(
      recorded.service_profile_id?.trim() || AGY_GOOGLE_OFFICIAL_PROFILE_ID,
      requestedProfileId,
    );
  }
  // agy does not use the Codex provider-binding column: the profile id is
  // written to its own column, and the model record below stays profile-neutral.
  const stored = deps.setSessionModel(provider, sessionId, model);
  if (recorded) {
    deps.sessionProfileBinding.write(sessionId, { model, serviceProfileId: requestedProfileId });
  }
  return { stored, serviceProfileId: requestedProfileId };
}

/** The profile an open session reports for its active model. */
export function readActiveAgyServiceProfileId(
  provider: LLMProvider,
  sessionId: string,
  deps: { sessionProfileBinding: Pick<AgyProfileBindingStore, 'read'> },
): string | null {
  if (provider !== 'agy') return null;
  const recorded = deps.sessionProfileBinding.read(sessionId);
  if (!recorded) return null;
  return recorded.service_profile_id?.trim() || AGY_GOOGLE_OFFICIAL_PROFILE_ID;
}

export type AgyProfileRebindInput = {
  sessionId: string;
  serviceProfileId: string;
  model: string;
  /** The catalog the offer must come from (the same one the picker serves). */
  catalog: ProviderModelsDefinition;
};

export type AgyProfileRebindResult = {
  provider: 'agy';
  sessionId: string;
  serviceProfileId: string;
  profileLabel: string;
  model: string;
  changed: boolean;
};

/** The seam behind the rebind route; the production wiring lives in the route module. */
export type AgySessionProfileBindingServiceDeps = {
  readRow(sessionId: string): AgySessionProfileBindingRow | null;
  writeBinding(
    sessionId: string,
    binding: { model: string; serviceProfileId: string },
  ): boolean;
  isResidentHostLive(sessionId: string): boolean;
};

/**
 * The explicit profile rebind operation.
 *
 * Order matters: the session must exist, the requested pair must be a real
 * offer, and a live resident host must be gone. Validation before the closed
 * check keeps a typo a 400 rather than a confusing "close the host" answer.
 */
export function createAgySessionProfileBindingService(
  deps: AgySessionProfileBindingServiceDeps,
) {
  return {
    rebind(input: AgyProfileRebindInput): AgyProfileRebindResult {
      const row = deps.readRow(input.sessionId);
      if (!row) {
        throw new AppError(`Session "${input.sessionId}" was not found.`, {
          code: 'SESSION_NOT_FOUND',
          statusCode: 404,
        });
      }
      if (row.provider !== 'agy') {
        throw new AppError('Service profiles are only supported for agy sessions.', {
          code: 'AGY_SERVICE_PROFILE_UNSUPPORTED',
          statusCode: 400,
        });
      }
      const offer = assertAgyProfileModelOffer(
        input.catalog,
        input.serviceProfileId,
        input.model,
      );
      if (deps.isResidentHostLive(input.sessionId)) {
        throw new AppError(
          'Close this session\'s resident host before changing its service profile.',
          {
            code: 'AGY_PROFILE_REBIND_REQUIRES_CLOSED_HOST',
            statusCode: 409,
            details: { sessionId: input.sessionId },
          },
        );
      }
      const profileId = input.serviceProfileId.trim();
      const model = 'value' in offer ? offer.value : offer.model;
      if (!deps.writeBinding(input.sessionId, { model, serviceProfileId: profileId })) {
        throw new AppError(`Session "${input.sessionId}" was not found.`, {
          code: 'SESSION_NOT_FOUND',
          statusCode: 404,
        });
      }
      const profileLabel = 'profileId' in offer
        ? (offer as AgyGatewayProfileOffer).profileLabel
        : AGY_GOOGLE_OFFICIAL_PROFILE_LABEL;
      return {
        provider: 'agy',
        sessionId: input.sessionId,
        serviceProfileId: profileId,
        profileLabel,
        model,
        changed: effectiveAgyServiceProfileId(row) !== profileId || row.model !== model,
      };
    },
  };
}
