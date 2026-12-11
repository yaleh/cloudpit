import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api, ApiRequestError } from '@/shared/api';
import type { PendingPermissionRequest, PermissionMode,
  ProjectSession,
  LLMProvider,
  Project,
  CustomProviderModelInput,
  ProviderModelActions,
  ProviderModelOption,
  ProviderModelsDefinition } from '@/shared/types';
import { DEFAULT_EFFORT_VALUE, PROVIDER_DESCRIPTORS } from '@/shared/constants';
import { readSelectedProvider, writeSelectedProvider } from '@/shared/settings/selectedProvider';
import { readModelOptionProviderId, readModelProviderId, resolveAttachmentMode } from '@/shared/utils';
import {
  FALLBACK_DEFAULT_MODEL,
  FALLBACK_PROVIDER_EFFORT_VALUES,
  toProviderEffortOptions,
} from '@/modules/chat-session/hooks/providerFallbacks';

/**
 * agy's implicit service profile: a catalog row with no binding id is Google
 * Official, and a session that never recorded one has been running it.
 */
const AGY_DEFAULT_SERVICE_PROFILE_ID = 'google-official';

/**
 * Minimum spacing between window-focus catalog re-reads. A focus burst (the
 * browser firing `focus` and `visibilitychange` together, or a fast tab dance)
 * must collapse to one read rather than one per event.
 */
const FOCUS_CATALOG_REFRESH_THROTTLE_MS = 5_000;

const PROVIDERS: LLMProvider[] = ['claude', 'cursor', 'codex', 'opencode', 'codebuddy', 'agy', 'dsh'];

/**
 * Which providers own a runtime-produced catalog, read from the descriptor
 * table rather than restated here. The focus re-read and the session-ready
 * refresh both consult these two predicates, so a provider is added by editing
 * its row — never by adding another `provider === '…'` chain to this hook.
 */
const hasRuntimeModelCatalog = (targetProvider: LLMProvider): boolean =>
  PROVIDER_DESCRIPTORS[targetProvider]?.runtimeModelCatalog === true;

const refreshesCatalogOnSessionReady = (targetProvider: LLMProvider): boolean =>
  PROVIDER_DESCRIPTORS[targetProvider]?.refreshCatalogOnSessionReady === true;

/** localStorage key holding the user's default model for one provider. */
const providerModelStorageKey = (provider: LLMProvider): string => `${provider}-model`;

/**
 * localStorage key holding the upstream provider id of that default model.
 *
 * Written beside the model rather than merged into it: `value` stays the model
 * id the provider runtime receives, and the pair — not the model alone — is the
 * composer's selection identity. Absent/empty means the bare choice, which
 * inherits the provider's own default.
 */
const providerModelProviderStorageKey = (provider: LLMProvider): string => `${provider}-model-provider`;

/**
 * One provider's remembered model choice: the model id plus the upstream
 * provider it runs under (`null` for the bare, inherit-the-default identity).
 * A built-in model is offered once per provider, so these two fields together
 * are what tells two rows with the same `value` apart.
 */
type ProviderModelSelection = {
  model: string;
  modelProviderId: string | null;
};

/**
 * Fallback permission-mode matrix used only until the backend capability
 * matrix (`GET /api/providers/capabilities`) has loaded. The backend is the
 * source of truth; this mirror exists so the composer renders sensibly on
 * first paint and when the capabilities request fails.
 */
const FALLBACK_PERMISSION_MODES: Record<LLMProvider, PermissionMode[]> = {
  claude: ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan'],
  cursor: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
  codex: ['default', 'acceptEdits', 'bypassPermissions'],
  opencode: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
  // Mirrors PROVIDER_CAPABILITIES.agy. `acceptEdits` is FIRST for the same
  // reason codebuddy's is: until the matrix loads, `getDefaultPermissionMode` is
  // this list's first entry, and agy's resident process must open permissive
  // (it no longer launches with `--dangerously-skip-permissions`, so `default`
  // would really ask on the first unattended turn). The runtime's own advertised
  // order puts `default` first, so the remaining entries keep that order.
  agy: ['acceptEdits', 'default', 'plan'],
  // Mirrors PROVIDER_CAPABILITIES.codebuddy. `bypassPermissions` is FIRST on
  // purpose: before the capability matrix loads, `getDefaultPermissionMode` is
  // this list's first entry, and a codebuddy resident process must not open on
  // the asking mode. The remaining six keep the runtime's advertised order.
  codebuddy: ['bypassPermissions', 'default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'fullAccess'],
  // M0 measured no permission-mode vocabulary; ACP permission requests are
  // inferred but the approval bridge is M2b, so the neutral default is the only
  // mode the runtime advertises.
  dsh: ['default'],
};

type ProviderCapabilities = {
  provider: LLMProvider;
  permissionModes: string[];
  defaultPermissionMode: string;
  supportsImages: boolean;
  supportsFiles: boolean;
  supportsAbort: boolean;
  supportsPermissionRequests: boolean;
  supportsTokenUsage: boolean;
  supportsEffort?: boolean;
  supportsMessageEditing?: boolean;
  supportsSessionForking?: boolean;
};

type ProviderCapabilitiesApiResponse = {
  success?: boolean;
  data?: {
    providers?: ProviderCapabilities[];
  };
};

type UseChatProviderStateArgs = {
  selectedSession: ProjectSession | null;
  selectedProject: Project | null; currentSessionId?: string | null;
};

type ProviderModelsApiResponse = {
  success?: boolean;
  data?: {
    models?: ProviderModelsDefinition;
  };
};

type ProviderModelMutationApiResponse = {
  success?: boolean;
  data?: {
    model?: ProviderModelOption;
    models?: ProviderModelsDefinition;
  };
  error?: {
    message?: string;
  };
};
type SessionSelectionApiResponse = {
  success?: boolean;
  data?: {
    provider?: LLMProvider;
    sessionId?: string | null;
    model?: string | null;
    effort?: string | null;
    /**
     * The permission mode the session last sent a message with, or null when
     * no message has carried one yet. Unlike the model there is no client-side
     * fallback: a null here means "provider default", not "the user's pick".
     */
    permissionMode?: string | null;
    /**
     * The upstream provider the session's model is bound to (a Codex
     * `model_providers.<id>` id, recorded by the session's first send). Absent or
     * null means no binding was recorded — the run inherits the provider's own
     * default — which is not the same answer as "the default provider".
     */
    modelProviderId?: string | null;
    /** The agy service profile the model was selected under (never the Codex provider column). */
    serviceProfileId?: string | null;
    /** The label of that profile, so the composer can move its selection without a reload. */
    profileLabel?: string | null;
    /**
     * `session` and `provider` are real answers for this session; `default`
     * means the backend had nothing recorded and returned the catalog default,
     * which the composer replaces with the user's per-provider selection.
     */
    source?: 'session' | 'provider' | 'default';
  };
  error?: {
    code?: string;
    message?: string;
  };
};
type SessionProviderSelection = {
  provider: LLMProvider;
  sessionId: string;
  model: string | null;
  effort: string | null;
  permissionMode: PermissionMode | null;
  /** The upstream provider the open session's model runs under, or null when none was recorded. */
  modelProviderId: string | null;
};

/**
 * What a send learns from a model write it had to wait for.
 *
 * `result` is the committed selection the write landed on (`null` when the
 * write selected nothing — a session-less default pick or a rebind that needs
 * confirmation, the latter reported as `ok: false` because a send must not use
 * a model the server has not recorded). `ok: false` means the write failed and
 * the send must not go out with the model it was rendered with.
 */
type ModelSelectionOutcome =
  | { ok: true; result: { model: string; modelProviderId: string | null } | null }
  | { ok: false; error: unknown };

/** Reads the committed half of a model-write answer, or null when it committed none. */
const readCommittedModelSelection = (
  result: unknown,
): { model: string; modelProviderId: string | null } | null => {
  if (!result || typeof result !== 'object') {
    return null;
  }
  const record = result as Record<string, unknown>;
  if (record.scope === 'rebind-required' || typeof record.model !== 'string' || !record.model.trim()) {
    return null;
  }
  const providerId = typeof record.modelProviderId === 'string' && record.modelProviderId.trim()
    ? record.modelProviderId.trim()
    : typeof record.serviceProfileId === 'string' && record.serviceProfileId.trim()
      ? record.serviceProfileId.trim()
      : null;
  return { model: record.model.trim(), modelProviderId: providerId };
};

/** Reads a recorded mode out of an API answer, rejecting anything unusable. */
const readRecordedPermissionMode = (value: unknown): PermissionMode | null => (
  typeof value === 'string' && value.trim() ? value.trim() as PermissionMode : null
);

const getSessionSelectionKey = (provider: LLMProvider, sessionId: string): string => (
  `${provider}:${sessionId}`
);

export function useChatProviderState({ selectedSession, selectedProject: _selectedProject, currentSessionId }: UseChatProviderStateArgs) {
  const [permissionMode, setPermissionMode] = useState<PermissionMode>('default');
  const [pendingPermissionRequests, setPendingPermissionRequests] = useState<PendingPermissionRequest[]>([]);
  // The provider the composer sends under. Held here rather than read from
  // storage per render because switching it has to reset the model menu, the
  // permission mode and the session in one commit.
  const [provider, setProvider] = useState<LLMProvider>(readSelectedProvider);
  // Every provider's chosen model, not just the active one: switching provider
  // must restore the model that provider was last used with, and the catalogue
  // that validates them arrives asynchronously per provider. The stored value is
  // the full selection — model plus upstream provider id — because a built-in
  // model is offered once per provider and the bare model id alone cannot say
  // which row was picked.
  const [providerModelSelections, setProviderModelSelections] = useState<
    Record<LLMProvider, ProviderModelSelection>
  >(() => {
    return PROVIDERS.reduce<Record<LLMProvider, ProviderModelSelection>>((acc, targetProvider) => {
      acc[targetProvider] = {
        model: localStorage.getItem(providerModelStorageKey(targetProvider))
          || FALLBACK_DEFAULT_MODEL[targetProvider],
        modelProviderId: readModelProviderId(
          localStorage.getItem(providerModelProviderStorageKey(targetProvider)),
        ),
      };
      return acc;
    }, {} as Record<LLMProvider, ProviderModelSelection>);
  });
  /** The bare model ids, the shape every consumer that only needs the model already takes. */
  const providerModels = useMemo(
    () => PROVIDERS.reduce<Record<LLMProvider, string>>((acc, targetProvider) => {
      acc[targetProvider] = providerModelSelections[targetProvider].model;
      return acc;
    }, {} as Record<LLMProvider, string>),
    [providerModelSelections],
  );
  const [providerEfforts, setProviderEfforts] = useState<Partial<Record<LLMProvider, string>>>(() => {
    return PROVIDERS.reduce<Partial<Record<LLMProvider, string>>>((acc, targetProvider) => {
      acc[targetProvider] = localStorage.getItem(`${targetProvider}-effort`) || DEFAULT_EFFORT_VALUE;
      return acc;
    }, {});
  });

  /**
   * Backend-owned capability matrix keyed by provider. Drives the permission
   * mode picker (and is the extension point for future per-provider UI
   * differences) so the frontend stays free of hardcoded provider branching.
   * Null until `/api/providers/capabilities` resolves; the static fallback
   * map covers that window.
   */
  const [providerCapabilities, setProviderCapabilities] = useState<
    Partial<Record<LLMProvider, ProviderCapabilities>> | null
  >(null);

  const [providerModelCatalog, setProviderModelCatalog] = useState<
    Partial<Record<LLMProvider, ProviderModelsDefinition>>
  >({});
  const [providerModelsLoading, setProviderModelsLoading] = useState(true);

  const providerModelsRequestIdRef = useRef(0);
  const sessionSelectionLoadRequestIdRef = useRef(0);
  /**
   * Re-runs the open session's selection load on demand — a catalog refresh (the
   * fallback notice's action) or a window focus re-read — so a repair made in
   * another tab becomes visible without a reload. The loader is registered by the
   * selection effect, which is what gives a re-read the same cancellation guards
   * as the initial load. `lastFocusAt` throttles a focus burst.
   */
  const sessionSelectionReloadRef = useRef<{ reload: (() => void) | null; lastFocusAt: number }>({
    reload: null,
    lastFocusAt: 0,
  });
  const sessionModelMutationIdRef = useRef(0);
  const sessionEffortMutationIdRef = useRef(0);
  /**
   * The model write a send may have to wait for.
   *
   * Choosing a model is an asynchronous `POST /active-model`, while the send
   * path reads the committed session selection. A send issued while that write
   * is in flight used to carry the previous model — the 2026-12-09 incident
   * sent `gemini-4-hydrogen-high` at 13:39:31 while the write for `v4.1flash`
   * landed at 13:39:32. The promise is held until it settles so the submit can
   * await the committed answer instead of the render-time one.
   */
  const pendingModelSelectionRef = useRef<Promise<ModelSelectionOutcome> | null>(null);
  /** Orders overlapping writes; only the latest one clears the pending slot. */
  const modelSelectionSeqRef = useRef(0);
  const [modelSelectionPending, setModelSelectionPending] = useState(false);

  const setStoredProviderModel = useCallback((
    targetProvider: LLMProvider,
    model: string,
    modelProviderId: string | null = null,
  ) => {
    const nextProviderId = readModelProviderId(modelProviderId);
    setProviderModelSelections((previous) => {
      const current = previous[targetProvider];
      if (current.model === model && current.modelProviderId === nextProviderId) {
        return previous;
      }
      return { ...previous, [targetProvider]: { model, modelProviderId: nextProviderId } };
    });
    localStorage.setItem(providerModelStorageKey(targetProvider), model);
    // The pair is stored together: a stale provider id beside a newly chosen
    // model would resurrect a variant that model may not even offer.
    if (nextProviderId === null) {
      localStorage.removeItem(providerModelProviderStorageKey(targetProvider));
    } else {
      localStorage.setItem(providerModelProviderStorageKey(targetProvider), nextProviderId);
    }
  }, []);

  const setStoredProviderEffort = useCallback((targetProvider: LLMProvider, effort: string) => {
    setProviderEfforts((previous) => (
      previous[targetProvider] === effort
        ? previous
        : { ...previous, [targetProvider]: effort }
    ));
    localStorage.setItem(`${targetProvider}-effort`, effort);
  }, []);

  const loadProviderModels = useCallback(async () => {
    const requestId = providerModelsRequestIdRef.current + 1;
    providerModelsRequestIdRef.current = requestId;
    setProviderModelsLoading(true);

    try {
      const results = await Promise.all(
        PROVIDERS.map(async (p) => {
          const response = await api.providers.models(p);
          const body = (await response.json()) as ProviderModelsApiResponse;
          if (!body.success || !body.data?.models) {
            return null;
          }

          return body.data.models;
        }),
      );

      if (providerModelsRequestIdRef.current !== requestId) {
        return;
      }

      const nextCatalog: Partial<Record<LLMProvider, ProviderModelsDefinition>> = {};

      PROVIDERS.forEach((p, i) => {
        const entry = results[i];
        if (!entry) {
          return;
        }

        nextCatalog[p] = entry;
      });

      setProviderModelCatalog((previous) => ({ ...nextCatalog, ...previous })); // hydration must not clobber an in-flight mutation
    } catch (error) {
      console.error('Error loading provider models:', error);
    } finally {
      if (providerModelsRequestIdRef.current === requestId) {
        setProviderModelsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadProviderModels();
  }, [loadProviderModels]);

  useEffect(() => {
    let cancelled = false;

    const loadCapabilities = async () => {
      try {
        const response = await api.providers.capabilities();
        const body = (await response.json()) as ProviderCapabilitiesApiResponse;
        if (cancelled || !body.success || !Array.isArray(body.data?.providers)) {
          return;
        }

        const byProvider: Partial<Record<LLMProvider, ProviderCapabilities>> = {};
        for (const capabilities of body.data.providers) {
          byProvider[capabilities.provider] = capabilities;
        }
        setProviderCapabilities(byProvider);
      } catch (error) {
        console.error('Error loading provider capabilities:', error);
      }
    };

    void loadCapabilities();
    return () => {
      cancelled = true;
    };
  }, []);

  const getPermissionModesForProvider = useCallback((targetProvider: LLMProvider): PermissionMode[] => {
    const capabilityModes = providerCapabilities?.[targetProvider]?.permissionModes;
    if (capabilityModes && capabilityModes.length > 0) {
      return capabilityModes as PermissionMode[];
    }
    return FALLBACK_PERMISSION_MODES[targetProvider] ?? ['default'];
  }, [providerCapabilities]);

  const getDefaultPermissionModeForProvider = useCallback((targetProvider: LLMProvider): PermissionMode => {
    const modes = getPermissionModesForProvider(targetProvider);
    const capabilityDefault = providerCapabilities?.[targetProvider]?.defaultPermissionMode as PermissionMode | undefined;
    if (capabilityDefault && modes.includes(capabilityDefault)) {
      return capabilityDefault;
    }
    return modes[0] ?? 'default';
  }, [getPermissionModesForProvider, providerCapabilities]);

  const getSupportsEffortForProvider = useCallback((targetProvider: LLMProvider): boolean => {
    const capabilitySupport = providerCapabilities?.[targetProvider]?.supportsEffort;
    if (typeof capabilitySupport === 'boolean') {
      return capabilitySupport;
    }
    return Boolean(FALLBACK_PROVIDER_EFFORT_VALUES[targetProvider]?.length);
  }, [providerCapabilities]);

  const pickStoredOrCurrent = (
    storageKey: string,
    current: string,
    def: ProviderModelsDefinition,
  ): string => {
    const stored = localStorage.getItem(storageKey);
    if (stored && def.OPTIONS.some((o) => o.value === stored)) {
      return stored;
    }
    if (current && def.OPTIONS.some((o) => o.value === current)) {
      return current;
    }
    return def.DEFAULT;
  };

  const getModelOption = useCallback((
    targetProvider: LLMProvider,
    model: string,
  ): ProviderModelOption | null => {
    const definition = providerModelCatalog[targetProvider];
    if (!definition) {
      return null;
    }

    return definition.OPTIONS.find((option) => option.value === model) ?? null;
  }, [providerModelCatalog]);

  const getEffortOptionsForModel = useCallback((
    targetProvider: LLMProvider,
    model: string,
  ): NonNullable<ProviderModelOption['effort']>['values'] => {
    if (!getSupportsEffortForProvider(targetProvider)) {
      return [];
    }

    const option = getModelOption(targetProvider, model);
    if (option) {
      return option.effort?.values ?? [];
    }

    return toProviderEffortOptions(FALLBACK_PROVIDER_EFFORT_VALUES[targetProvider] ?? []);
  }, [getModelOption, getSupportsEffortForProvider]);

  const getAllowedEffortValues = useCallback((
    targetProvider: LLMProvider,
    model: string,
  ): string[] => (
    getEffortOptionsForModel(targetProvider, model).map((value) => value.value)
  ), [getEffortOptionsForModel]);

  const reconcileStoredEffort = useCallback((
    targetProvider: LLMProvider,
    model: string,
    currentEffort: string,
  ): string => {
    const allowedValues = getAllowedEffortValues(targetProvider, model);
    if (allowedValues.length === 0) {
      return DEFAULT_EFFORT_VALUE;
    }

    if (currentEffort === DEFAULT_EFFORT_VALUE || !currentEffort) {
      return DEFAULT_EFFORT_VALUE;
    }

    if (allowedValues.includes(currentEffort)) {
      return currentEffort;
    }

    return DEFAULT_EFFORT_VALUE;
  }, [getAllowedEffortValues]);

  // One reconciliation pass over every provider, mirroring the effort effect
  // below. This was four copy-pasted eleven-line effects, one per provider.
  useEffect(() => {
    const reconciledSelections: Partial<Record<LLMProvider, ProviderModelSelection>> = {};

    for (const targetProvider of PROVIDERS) {
      const catalog = providerModelCatalog[targetProvider];
      if (!catalog) {
        continue;
      }

      const storageKey = providerModelStorageKey(targetProvider);
      const currentSelection = providerModelSelections[targetProvider];
      const currentModel = currentSelection.model;
      const nextModel = pickStoredOrCurrent(storageKey, currentModel, catalog);

      // The provider half of the identity is checked against the catalog, not a
      // provider list: a variant exists only while the catalogue still offers
      // that (model, provider) row. A model that fell back to another id cannot
      // keep a provider id that was chosen for the old one.
      let nextProviderId = readModelProviderId(currentSelection.modelProviderId);
      if (nextModel !== currentModel) {
        nextProviderId = null;
      } else if (
        nextProviderId !== null
        && !catalog.OPTIONS.some((option) => (
          option.value === nextModel && readModelOptionProviderId(option) === nextProviderId
        ))
      ) {
        nextProviderId = null;
      }

      if (nextModel !== currentModel || nextProviderId !== currentSelection.modelProviderId) {
        reconciledSelections[targetProvider] = {
          model: nextModel,
          modelProviderId: nextProviderId,
        };
      }
      if (localStorage.getItem(storageKey) !== nextModel) {
        localStorage.setItem(storageKey, nextModel);
      }
      const providerStorageKey = providerModelProviderStorageKey(targetProvider);
      if (nextProviderId === null) {
        localStorage.removeItem(providerStorageKey);
      } else if (localStorage.getItem(providerStorageKey) !== nextProviderId) {
        localStorage.setItem(providerStorageKey, nextProviderId);
      }
    }

    if (Object.keys(reconciledSelections).length > 0) {
      setProviderModelSelections((previous) => ({ ...previous, ...reconciledSelections }));
    }
  }, [providerModelCatalog, providerModelSelections]);

  useEffect(() => {
    const nextEfforts: Partial<Record<LLMProvider, string>> = {};
    let hasUpdates = false;

    for (const targetProvider of PROVIDERS) {
      const currentEffort = providerEfforts[targetProvider] ?? DEFAULT_EFFORT_VALUE;
      const nextEffort = reconcileStoredEffort(targetProvider, providerModels[targetProvider], currentEffort);
      if (nextEffort === currentEffort) {
        continue;
      }

      nextEfforts[targetProvider] = nextEffort;
      localStorage.setItem(`${targetProvider}-effort`, nextEffort);
      hasUpdates = true;
    }

    if (hasUpdates) {
      setProviderEfforts((previous) => ({ ...previous, ...nextEfforts }));
    }
  }, [providerEfforts, providerModels, reconcileStoredEffort]);

  // The permission mode used to live in two localStorage keys. Nothing is
  // migrated out of them — the session row is the only source now, and a
  // leftover local value would be a second, unaccountable answer — but they are
  // removed, so a stale mode cannot mislead the next person reading a profile.
  useEffect(() => {
    Object.keys(localStorage).filter((key) => key.startsWith('permissionMode-')).forEach((key) => localStorage.removeItem(key));
  }, []);

  useEffect(() => {
    if (!selectedSession?.__provider || selectedSession.__provider === provider) {
      return;
    }

    // A session's runtime identity is not always a chat provider: debug
    // sessions carry `__provider: 'debug'`, which has no row in the capability
    // matrix. Adopting it here would leave the composer without capabilities
    // (hiding the new-session affordances) and would persist an id the matrix
    // cannot honour into the user's stored preference. Only ids the matrix
    // knows are adopted; anything else leaves the validated preference alone.
    if (!PROVIDERS.includes(selectedSession.__provider)) {
      return;
    }

    setProvider(selectedSession.__provider);
    writeSelectedProvider(selectedSession.__provider);
  }, [provider, selectedSession]);

  // Permission prompts belong to a session, not to the transient provider
  // selection that is synchronized after navigation.
  useEffect(() => {
    setPendingPermissionRequests((previous) =>
      previous.filter((request) => !request.sessionId || request.sessionId === selectedSession?.id),
    );
  }, [selectedSession?.id]);

  /**
   * Applies a mode choice to the composer, and nothing else.
   *
   * Switching mode is not a write: it sends no request and stores nothing. The
   * mode becomes a session attribute only when a message carries it to the
   * server (see the send path), which is also what a reload or another device
   * reads back.
   */
  const selectPermissionMode = useCallback((nextMode: PermissionMode) => {
    setPermissionMode(nextMode);
  }, []);

  const cyclePermissionMode = useCallback(() => {
    const modes = getPermissionModesForProvider(provider);

    const currentIndex = modes.indexOf(permissionMode);
    const nextIndex = (currentIndex + 1) % modes.length;
    selectPermissionMode(modes[nextIndex]);
  }, [permissionMode, provider, getPermissionModesForProvider, selectPermissionMode]);

  const availablePermissionModes = useMemo(
    () => getPermissionModesForProvider(provider),
    [getPermissionModesForProvider, provider],
  );

  /**
   * Both default to false until the matrix loads, so an affordance is never
   * offered and then withdrawn — and never offered at all for a provider whose
   * runtime would reject it.
   */
  const supportsMessageEditing = Boolean(providerCapabilities?.[provider]?.supportsMessageEditing);
  const supportsSessionForking = Boolean(providerCapabilities?.[provider]?.supportsSessionForking);

  const attachmentMode = resolveAttachmentMode(providerCapabilities?.[provider]);

  const resolvePermissionModeForProvider = useCallback((
    targetProvider: LLMProvider,
    requestedMode: PermissionMode | string,
  ): PermissionMode => {
    const validModes = getPermissionModesForProvider(targetProvider);
    return validModes.includes(requestedMode as PermissionMode)
      ? requestedMode as PermissionMode
      : getDefaultPermissionModeForProvider(targetProvider);
  }, [getDefaultPermissionModeForProvider, getPermissionModesForProvider]);

  /** Model and reasoning effort recorded for the open session by the backend. */
  const [sessionSelection, setSessionSelection] = useState<SessionProviderSelection | null>(null);
  const selectedSessionId = selectedSession?.id?.trim() || currentSessionId?.trim() || null;
  const selectedSessionProvider = selectedSession?.__provider ?? provider;
  const selectedSessionKey = selectedSessionId
    ? getSessionSelectionKey(selectedSessionProvider, selectedSessionId)
    : null;
  const selectedSessionKeyRef = useRef<string | null>(selectedSessionKey);
  selectedSessionKeyRef.current = selectedSessionKey;

  const activeSessionSelection = sessionSelection
    && selectedSessionId
    && sessionSelection.sessionId === selectedSessionId
    && sessionSelection.provider === selectedSessionProvider
    ? sessionSelection
    : null;
  const sessionModel = activeSessionSelection?.model ?? null;

  useEffect(() => {
    if (!selectedSessionId) {
      setSessionSelection(null);
      sessionSelectionReloadRef.current.reload = null;
      return;
    }

    let cancelled = false;
    const targetProvider = selectedSessionProvider;
    const targetSessionKey = getSessionSelectionKey(targetProvider, selectedSessionId);

    // The request id is claimed at CALL time, not effect time: a catalog refresh
    // or focus re-read re-invokes this loader after the effect already ran, and
    // it must supersede any GET still in flight (the same rule
    // `applyResolvedSessionModel` follows).
    const loadSessionSelection = async () => {
      const requestId = sessionSelectionLoadRequestIdRef.current + 1;
      sessionSelectionLoadRequestIdRef.current = requestId;
      try {
        const response = await api.providers.sessionActiveModel(targetProvider, selectedSessionId);
        const body = (await response.json()) as SessionSelectionApiResponse;
        if (
          cancelled
          || sessionSelectionLoadRequestIdRef.current !== requestId
          || selectedSessionKeyRef.current !== targetSessionKey
        ) {
          return;
        }

        const resolvedModel = body.data?.model?.trim();
        const resolvedEffort = body.data?.effort?.trim() || null;
        const recordedModel = body.success && resolvedModel && body.data?.source !== 'default'
          ? resolvedModel
          : null;
        setSessionSelection({
          provider: targetProvider,
          sessionId: selectedSessionId,
          model: recordedModel,
          effort: body.success ? resolvedEffort : null,
          permissionMode: body.success ? readRecordedPermissionMode(body.data?.permissionMode) : null,
          // The binding is part of the session's identity, and the server keeps
          // reporting it even after the provider is deleted — so it is read
          // verbatim, never re-derived from the catalog, and never paired with a
          // fallback model the session did not actually run.
          modelProviderId: recordedModel !== null && body.success
            ? readModelProviderId(body.data?.serviceProfileId ?? body.data?.modelProviderId)
            : null,
        });
      } catch (error) {
        if (
          !cancelled
          && sessionSelectionLoadRequestIdRef.current === requestId
          && selectedSessionKeyRef.current === targetSessionKey
        ) {
          console.error('Error loading the session model and reasoning effort:', error);
          setSessionSelection({
            provider: targetProvider,
            sessionId: selectedSessionId,
            model: null,
            effort: null,
            permissionMode: null,
            modelProviderId: null,
          });
        }
      }
    };

    sessionSelectionReloadRef.current.reload = () => { void loadSessionSelection(); };
    void loadSessionSelection();
    return () => {
      cancelled = true;
      sessionSelectionReloadRef.current.reload = null;
    };
  }, [selectedSessionId, selectedSessionProvider]);

  const recordedPermissionMode = activeSessionSelection?.permissionMode ?? null;
  const hasSessionSelection = Boolean(activeSessionSelection);
  // The session id of the previous render, so the one transition where keeping
  // the in-memory mode is the *correct* answer — a brand-new chat receiving its
  // id, which is also what carried the mode to the server a moment ago — can be
  // told apart from an ordinary session switch.
  const previousSelectedSessionIdRef = useRef<string | null>(selectedSessionId);

  /**
   * Chooses the mode the composer shows.
   *
   * The answer is the session's recorded mode, or the provider default when the
   * session has never sent one. Only the server knows it, so a session whose
   * answer is still in flight keeps the current mode instead of flickering
   * through the default — except when the user has just switched to a different
   * session, where showing (and sending) the previous session's mode would be
   * wrong.
   *
   * This effect deliberately does not depend on the chosen mode: picking a mode
   * is not a write, so the pick has to survive here until a send carries it.
   */
  useEffect(() => {
    const previousSessionId = previousSelectedSessionIdRef.current;
    previousSelectedSessionIdRef.current = selectedSessionId;

    const validModes = getPermissionModesForProvider(provider);
    if (recordedPermissionMode && validModes.includes(recordedPermissionMode)) {
      setPermissionMode(recordedPermissionMode);
      return;
    }

    // No recorded mode: either the session never sent one (provider default),
    // or its answer has not arrived yet. The latter is answered with the mode
    // already in memory only for the session this composer just created.
    if (selectedSessionId && !hasSessionSelection && previousSessionId === null) {
      return;
    }

    setPermissionMode(getDefaultPermissionModeForProvider(provider));
  }, [
    getDefaultPermissionModeForProvider,
    getPermissionModesForProvider,
    hasSessionSelection,
    provider,
    recordedPermissionMode,
    selectedSessionId,
  ]);

  /**
   * Applies a model choice.
   *
   * A session-less pick is the per-provider default and is stored at once. With
   * an open session the choice is recorded first and the default is committed
   * only after the server accepted it — a refused switch must not move the next
   * new chat onto a model this session could not use.
   *
   * For agy the picked row's binding id is its service profile. A row from a
   * DIFFERENT profile is not a model switch: it answers `rebind-required` and a
   * caller must confirm it (`rebindProviderServiceProfile`), which closes the
   * old host before the profile is written.
   */
  const performSelectProviderModel = useCallback(async (
    targetProvider: LLMProvider,
    model: string,
    sessionId?: string | null,
    modelProviderId?: string | null,
  ) => {
    const normalizedProviderId = readModelProviderId(modelProviderId);
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!normalizedSessionId) {
      setStoredProviderModel(targetProvider, model, normalizedProviderId);
      return { scope: 'default' as const, model, modelProviderId: normalizedProviderId };
    }

    // The binding id IS the profile for agy; a binding-less row is Google
    // Official. Only a recorded profile can say whether this is a profile change.
    const requestedProfileId = targetProvider === 'agy'
      ? normalizedProviderId ?? AGY_DEFAULT_SERVICE_PROFILE_ID
      : null;
    const recordedProfileId = activeSessionSelection?.modelProviderId ?? null;
    if (requestedProfileId !== null && recordedProfileId !== null && recordedProfileId !== requestedProfileId) {
      return { scope: 'rebind-required' as const, model, serviceProfileId: requestedProfileId };
    }

    // A pending GET represents the state before this click and must not win
    // if it resolves after the mutation.
    sessionSelectionLoadRequestIdRef.current += 1;
    const mutationId = sessionModelMutationIdRef.current + 1;
    sessionModelMutationIdRef.current = mutationId;
    const targetSessionKey = getSessionSelectionKey(targetProvider, normalizedSessionId);

    const response = await api.providers.setSessionActiveModel(
      targetProvider,
      normalizedSessionId,
      model,
      normalizedProviderId,
    );

    const body = (await response.json()) as SessionSelectionApiResponse;
    if (!response.ok || !body.success) {
      // The server's 409 is the same instruction the branch above answers: this
      // is a profile change that needs confirmation, not an ordinary failure.
      if (
        targetProvider === 'agy'
        && requestedProfileId !== null
        && body.error?.code === 'AGY_PROFILE_REBIND_REQUIRED'
      ) {
        return { scope: 'rebind-required' as const, model, serviceProfileId: requestedProfileId };
      }
      throw new ApiRequestError(
        body.error?.message || 'Unable to change the active model for this session.',
        { code: body.error?.code, status: response.status },
      );
    }

    const storedModel = body.data?.model?.trim() || model;
    // The server echoes the binding it recorded; a null answer means the
    // session's row has not been created yet, where the click is still the
    // best answer and the first send writes it.
    const storedProviderId = (body.data?.serviceProfileId ?? body.data?.modelProviderId) === null
      ? normalizedProviderId
      : readModelProviderId(body.data?.serviceProfileId ?? body.data?.modelProviderId) ?? normalizedProviderId;
    if (
      sessionModelMutationIdRef.current === mutationId
      && selectedSessionKeyRef.current === targetSessionKey
    ) {
      setSessionSelection((current) => ({
        provider: targetProvider,
        sessionId: normalizedSessionId,
        model: storedModel,
        effort: current?.provider === targetProvider && current.sessionId === normalizedSessionId
          ? current.effort
          : body.data?.effort?.trim() || null,
        // Changing the model is not an occasion to change the mode, so the
        // recorded one is carried over rather than re-read.
        permissionMode: current?.provider === targetProvider && current.sessionId === normalizedSessionId
          ? current.permissionMode
          : readRecordedPermissionMode(body.data?.permissionMode),
        modelProviderId: storedProviderId,
      }));
    }
    // Committed only now: a failed session write never reaches this line.
    setStoredProviderModel(targetProvider, storedModel, storedProviderId);
    return { scope: 'session' as const, model: storedModel, modelProviderId: storedProviderId };
  }, [activeSessionSelection?.modelProviderId, setStoredProviderModel]);

  /**
   * Watches one model mutation so a send can wait for it.
   *
   * The tracked promise never rejects: a rejected write is reported as
   * `{ ok: false }` to whoever awaits the selection, while the ORIGINAL promise
   * is still returned to the picker so its own error handling is unchanged. The
   * pending slot is cleared by the latest mutation only, so an earlier write
   * landing after a later pick cannot claim the composer is still waiting.
   */
  const trackPendingModelSelection = useCallback(<T,>(work: Promise<T>): Promise<T> => {
    const seq = modelSelectionSeqRef.current + 1;
    modelSelectionSeqRef.current = seq;
    setModelSelectionPending(true);
    const settle = () => {
      if (modelSelectionSeqRef.current === seq) {
        pendingModelSelectionRef.current = null;
        setModelSelectionPending(false);
      }
    };
    const outcome: Promise<ModelSelectionOutcome> = work.then(
      (result) => {
        settle();
        const committed = readCommittedModelSelection(result);
        if (!committed) {
          // A rebind-required answer wrote nothing: a send must not treat the
          // requested model as the session's committed selection.
          return {
            ok: false,
            error: new ApiRequestError(
              'The model change needs a service-profile confirmation.',
              { code: 'AGY_PROFILE_REBIND_REQUIRED', status: 409 },
            ),
          };
        }
        return { ok: true, result: committed };
      },
      (error) => {
        settle();
        return { ok: false, error };
      },
    );
    pendingModelSelectionRef.current = outcome;
    return work;
  }, []);

  /**
   * Waits for the latest model write, if one is in flight.
   *
   * Returns the committed selection the send should use, `null` when nothing
   * was pending, or `{ ok: false }` when the write failed (the caller aborts the
   * send rather than sending the model the page rendered a moment ago). The
   * loop re-reads the slot so a newer pick made while an older write settles is
   * waited for too.
   */
  const awaitPendingModelSelection = useCallback(async (): Promise<ModelSelectionOutcome> => {
    let latest: { model: string; modelProviderId: string | null } | null = null;
    let pending = pendingModelSelectionRef.current;
    while (pending) {
      const outcome = await pending;
      if (!outcome.ok) {
        return outcome;
      }
      if (outcome.result) {
        latest = outcome.result;
      }
      pending = pendingModelSelectionRef.current;
    }
    return { ok: true, result: latest };
  }, []);

  /**
   * Moves the open session's selection to a model the server resolved on its
   * own — the `model_fallback` status frame.
   *
   * Deliberately session-scoped: a substitution this session had to make says
   * nothing about what a NEW chat should start on, so the per-provider default
   * is left untouched.
   */
  const applyResolvedSessionModel = useCallback((
    targetProvider: LLMProvider,
    sessionId: string,
    model: string,
    modelProviderId?: string | null,
  ) => {
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    const normalizedModel = typeof model === 'string' ? model.trim() : '';
    if (!normalizedSessionId || !normalizedModel) {
      return;
    }
    if (selectedSessionKeyRef.current !== getSessionSelectionKey(targetProvider, normalizedSessionId)) {
      return;
    }
    // A fallback frame is authoritative about the running session, so any GET
    // still in flight describes an older answer and must not win.
    sessionSelectionLoadRequestIdRef.current += 1;
    setSessionSelection((current) => ({
      provider: targetProvider,
      sessionId: normalizedSessionId,
      model: normalizedModel,
      effort: current?.provider === targetProvider && current.sessionId === normalizedSessionId
        ? current.effort
        : null,
      permissionMode: current?.provider === targetProvider && current.sessionId === normalizedSessionId
        ? current.permissionMode
        : null,
      modelProviderId: readModelProviderId(modelProviderId),
    }));
  }, []);

  /** A model pick, tracked so a concurrent send can await its committed answer. */
  const selectProviderModel = useCallback((
    targetProvider: LLMProvider,
    model: string,
    sessionId?: string | null,
    modelProviderId?: string | null,
  ) => trackPendingModelSelection(
    performSelectProviderModel(targetProvider, model, sessionId, modelProviderId),
  ), [performSelectProviderModel, trackPendingModelSelection]);

  /**
   * Confirms and performs the explicit agy service-profile change.
   *
   * The order is the point: close the resident host first (non-force; a host that
   * is busy is refused by the server), then ask for the atomic rebind, then move
   * the composer's selection to the pair the server stored. Nothing is written to
   * the per-provider defaults until the rebind succeeded, so a refused change
   * leaves the next new chat where it was.
   */
  const performRebindProviderServiceProfile = useCallback(async (
    targetProvider: LLMProvider,
    sessionId: string,
    input: { model: string; serviceProfileId: string; closeHost?: boolean },
  ) => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      throw new ApiRequestError('A session is required to change its service profile.', { status: 400 });
    }
    try {
      await api.sessionHosts.close(normalizedSessionId);
    } catch (error) {
      // "Nothing resident to close" is not a failure: the atomic route below
      // still writes the pair, and a session between hosts is a normal state.
      const code = (error as { code?: string }).code;
      if (code !== 'SESSION_HOST_NOT_FOUND' && code !== 'LIFECYCLE_MODE_NOT_RESIDENT') {
        throw error;
      }
    }

    const response = await api.providers.setSessionServiceProfile(
      targetProvider,
      normalizedSessionId,
      { ...input, closeHost: input.closeHost ?? true },
    );
    const body = (await response.json()) as SessionSelectionApiResponse;
    if (!response.ok || !body.success) {
      throw new ApiRequestError(
        body.error?.message || 'Unable to switch this session\'s service profile.',
        { code: body.error?.code, status: response.status },
      );
    }

    sessionSelectionLoadRequestIdRef.current += 1;
    const mutationId = sessionModelMutationIdRef.current + 1;
    sessionModelMutationIdRef.current = mutationId;
    const targetSessionKey = getSessionSelectionKey(targetProvider, normalizedSessionId);
    const storedModel = body.data?.model?.trim() || input.model;
    const storedProfileId = readModelProviderId(body.data?.serviceProfileId) ?? input.serviceProfileId;
    if (
      sessionModelMutationIdRef.current === mutationId
      && selectedSessionKeyRef.current === targetSessionKey
    ) {
      setSessionSelection((current) => ({
        provider: targetProvider,
        sessionId: normalizedSessionId,
        model: storedModel,
        effort: current?.provider === targetProvider && current.sessionId === normalizedSessionId
          ? current.effort
          : body.data?.effort?.trim() || null,
        permissionMode: current?.provider === targetProvider && current.sessionId === normalizedSessionId
          ? current.permissionMode
          : readRecordedPermissionMode(body.data?.permissionMode),
        modelProviderId: storedProfileId,
      }));
    }
    setStoredProviderModel(targetProvider, storedModel, storedProfileId);
    return {
      scope: 'rebound' as const,
      model: storedModel,
      serviceProfileId: storedProfileId,
      profileLabel: body.data?.profileLabel?.trim() || storedProfileId,
    };
  }, [setStoredProviderModel]);

  /** The confirmed rebind is a model write too: a concurrent send waits for it. */
  const rebindProviderServiceProfile = useCallback((
    targetProvider: LLMProvider,
    sessionId: string,
    input: { model: string; serviceProfileId: string; closeHost?: boolean },
  ) => trackPendingModelSelection(
    performRebindProviderServiceProfile(targetProvider, sessionId, input),
  ), [performRebindProviderServiceProfile, trackPendingModelSelection]);

  /**
   * Applies an effort choice optimistically and persists it for the open
   * session. Mutation counters keep slower earlier requests from overwriting
   * the latest click.
   */
  const selectProviderEffort = useCallback(async (
    targetProvider: LLMProvider,
    effort: string,
    sessionId?: string | null,
  ) => {
    setStoredProviderEffort(targetProvider, effort);

    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!normalizedSessionId) {
      return { scope: 'default' as const, effort };
    }

    sessionSelectionLoadRequestIdRef.current += 1;
    const mutationId = sessionEffortMutationIdRef.current + 1;
    sessionEffortMutationIdRef.current = mutationId;
    const targetSessionKey = getSessionSelectionKey(targetProvider, normalizedSessionId);
    const previousSelection = sessionSelection?.provider === targetProvider
      && sessionSelection.sessionId === normalizedSessionId
      ? sessionSelection
      : null;

    setSessionSelection({
      provider: targetProvider,
      sessionId: normalizedSessionId,
      model: previousSelection?.model ?? null,
      effort,
      permissionMode: previousSelection?.permissionMode ?? null,
      modelProviderId: previousSelection?.modelProviderId ?? null,
    });

    try {
      const response = await api.providers.setSessionActiveEffort(
        targetProvider,
        normalizedSessionId,
        effort,
      );
      const body = (await response.json()) as SessionSelectionApiResponse;
      if (!response.ok || !body.success) {
        throw new Error('Unable to change the reasoning effort for this session.');
      }

      const storedEffort = body.data?.effort?.trim() || effort;
      if (
        sessionEffortMutationIdRef.current === mutationId
        && selectedSessionKeyRef.current === targetSessionKey
      ) {
        setSessionSelection((current) => ({
          provider: targetProvider,
          sessionId: normalizedSessionId,
          model: current?.provider === targetProvider && current.sessionId === normalizedSessionId
            ? current.model
            : previousSelection?.model ?? null,
          effort: storedEffort,
          permissionMode: current?.provider === targetProvider
            && current.sessionId === normalizedSessionId
            ? current.permissionMode
            : previousSelection?.permissionMode ?? null,
          // Choosing an effort is not an occasion to change the model's
          // upstream provider, so that half of the identity rides along.
          modelProviderId: current?.provider === targetProvider
            && current.sessionId === normalizedSessionId
            ? current.modelProviderId
            : previousSelection?.modelProviderId ?? null,
        }));
      }

      return { scope: 'session' as const, effort: storedEffort };
    } catch (error) {
      if (
        sessionEffortMutationIdRef.current === mutationId
        && selectedSessionKeyRef.current === targetSessionKey
      ) {
        setSessionSelection((current) => (
          current?.provider === targetProvider
          && current.sessionId === normalizedSessionId
          && current.effort === effort
            ? previousSelection
            : current
        ));
      }
      throw error;
    }
  }, [sessionSelection, setStoredProviderEffort]);

  // The open session's model wins over the per-provider default, so switching
  // sessions shows (and sends) what each session actually runs with.
  const currentProviderModel = sessionModel ?? providerModels[provider];
  // The other half of that identity. The session's recorded binding is the
  // answer whenever the session itself named a model — including after its
  // provider was deleted, which is exactly when re-deriving it from the catalog
  // would lie. A session that has not recorded a model yet falls back to the
  // per-provider default as a PAIR, so model and provider id never come from
  // different answers.
  const currentProviderModelProviderId = sessionModel !== null
    ? activeSessionSelection?.modelProviderId ?? null
    : providerModelSelections[provider].modelProviderId;
  const currentProviderEffortOptions = useMemo(() => {
    return getEffortOptionsForModel(provider, currentProviderModel);
  }, [currentProviderModel, getEffortOptionsForModel, provider]);
  const currentProviderEffort = useMemo(() => {
    return reconcileStoredEffort(
      provider,
      currentProviderModel,
      activeSessionSelection?.effort
        ?? providerEfforts[provider]
        ?? DEFAULT_EFFORT_VALUE,
    );
  }, [activeSessionSelection?.effort, currentProviderModel, provider, providerEfforts, reconcileStoredEffort]);
  const currentProviderModelOptions = useMemo(
    () => providerModelCatalog[provider]?.OPTIONS ?? [],
    [provider, providerModelCatalog],
  );

  const applyProviderCatalog = useCallback((
    targetProvider: LLMProvider,
    models: ProviderModelsDefinition,
  ) => {
    setProviderModelCatalog((previous) => ({
      ...previous,
      [targetProvider]: models,
    }));
  }, []);

  /**
   * Forces the server to rediscover one provider's catalog and applies the
   * answer, then re-reads the open session's selection.
   *
   * The refresh does not change the selected model by itself: it only replaces
   * the catalog rows, so the picker drops an id the gateway renamed or removed
   * and shows the new one. Re-reading the session selection (through the loader
   * the selection effect registers) is what picks up a repair another tab made.
   */
  const refreshProviderModelCatalog = useCallback(async (
    targetProvider: LLMProvider,
    options: { profileId?: string; reason?: string } = {},
  ) => {
    try {
      const response = await api.providers.models(targetProvider, {
        refresh: true,
        profileId: options.profileId,
        reason: options.reason,
      });
      const body = (await response.json()) as ProviderModelsApiResponse;
      if (body.success && body.data?.models) {
        applyProviderCatalog(targetProvider, body.data.models);
      }
    } catch (error) {
      console.error('Error refreshing the provider model catalog:', error);
    } finally {
      // Re-read the active-model answer whether or not the catalog read changed,
      // so a repair made elsewhere becomes visible without a reload.
      sessionSelectionReloadRef.current.reload?.();
    }
  }, [applyProviderCatalog]);

  /**
   * A session's establishment is when a runtime catalog becomes readable: the
   * provider records its advertised list only when `session/new`/`session/load`
   * answers, and that can land after this page mounted — which is the cold start
   * this refresh fixes. Ask the server once per established session.
   *
   * The ref makes a second read impossible (React double-invokes effects in
   * development, and the refresh itself re-reads the session selection in its
   * `finally`); no dependency below changes on that re-read, so it cannot loop.
   * Clearing the key when no session is open is what lets returning to a session
   * establish it again.
   */
  const catalogReadyRefreshedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedSessionKey) {
      catalogReadyRefreshedKeyRef.current = null;
      return;
    }
    if (!refreshesCatalogOnSessionReady(selectedSessionProvider)) {
      return;
    }
    if (catalogReadyRefreshedKeyRef.current === selectedSessionKey) {
      return;
    }
    catalogReadyRefreshedKeyRef.current = selectedSessionKey;
    void refreshProviderModelCatalog(selectedSessionProvider, { reason: 'catalog-ready' });
  }, [refreshProviderModelCatalog, selectedSessionKey, selectedSessionProvider]);

  // A tab that regains focus re-reads what may have changed while it was hidden:
  // the open session's active model always, and every runtime-produced catalog
  // (another tab or another client may have repaired a stale row). Which
  // providers those are is the descriptor table's answer, not a list kept here.
  // Throttled so a focus burst collapses to one read, and the effect's deps are
  // stable so it never loops.
  useEffect(() => {
    const reread = (): void => {
      const currentTime = Date.now();
      if (currentTime - sessionSelectionReloadRef.current.lastFocusAt < FOCUS_CATALOG_REFRESH_THROTTLE_MS) {
        return;
      }
      sessionSelectionReloadRef.current.lastFocusAt = currentTime;
      sessionSelectionReloadRef.current.reload?.();
      if (hasRuntimeModelCatalog(selectedSessionProvider)) {
        void refreshProviderModelCatalog(selectedSessionProvider, { reason: 'focus' });
      }
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') {
        reread();
      }
    };
    window.addEventListener('focus', reread);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', reread);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshProviderModelCatalog, selectedSessionProvider]);

  const readModelMutationResponse = useCallback(async (
    response: Response,
  ): Promise<Required<Pick<NonNullable<ProviderModelMutationApiResponse['data']>, 'model' | 'models'>>> => {
    const body = (await response.json()) as ProviderModelMutationApiResponse;
    if (!response.ok || !body.success || !body.data?.model || !body.data.models) {
      throw new Error(body.error?.message || 'Unable to save this model.');
    }

    return {
      model: body.data.model,
      models: body.data.models,
    };
  }, []);

  const createCustomModel = useCallback(async (
    targetProvider: LLMProvider,
    input: CustomProviderModelInput,
  ) => {
    const response = await api.providers.createModel(targetProvider, input);
    const result = await readModelMutationResponse(response);
    applyProviderCatalog(targetProvider, result.models);
  }, [applyProviderCatalog, readModelMutationResponse]);

  const duplicateCustomModel = useCallback(async (
    targetProvider: LLMProvider,
    existing: ProviderModelOption,
    input: CustomProviderModelInput,
  ) => {
    if (!existing.recordId) {
      throw new Error('This model cannot be duplicated.');
    }

    const response = await api.providers.duplicateModel(targetProvider, existing.recordId, input);
    const result = await readModelMutationResponse(response);
    applyProviderCatalog(targetProvider, result.models);
  }, [applyProviderCatalog, readModelMutationResponse]);

  const updateCustomModel = useCallback(async (
    targetProvider: LLMProvider,
    existing: ProviderModelOption,
    input: CustomProviderModelInput,
  ) => {
    if (!existing.recordId) {
      throw new Error('This model cannot be edited.');
    }

    const response = await api.providers.updateModel(targetProvider, existing.recordId, input);
    const result = await readModelMutationResponse(response);
    applyProviderCatalog(targetProvider, result.models);

    if (providerModels[targetProvider] === existing.value) {
      setStoredProviderModel(targetProvider, result.model.value, result.model.modelProviderId ?? null);
    }
    if (provider === targetProvider && sessionModel === existing.value) {
      setSessionSelection((current) => current ? {
        ...current,
        model: result.model.value,
        modelProviderId: readModelProviderId(result.model.modelProviderId),
      } : current);
    }
  }, [
    applyProviderCatalog,
    provider,
    providerModels,
    readModelMutationResponse,
    sessionModel,
    setStoredProviderModel,
  ]);

  const removeCustomModel = useCallback(async (
    targetProvider: LLMProvider,
    existing: ProviderModelOption,
  ) => {
    if (!existing.recordId) {
      throw new Error('This model cannot be deleted.');
    }

    const response = await api.providers.deleteModel(targetProvider, existing.recordId);
    const result = await readModelMutationResponse(response);
    applyProviderCatalog(targetProvider, result.models);

    if (providerModels[targetProvider] === existing.value) {
      setStoredProviderModel(targetProvider, result.models.DEFAULT);
    }
    if (provider === targetProvider && sessionModel === existing.value) {
      setSessionSelection((current) => current ? {
        ...current,
        model: result.models.DEFAULT,
        modelProviderId: null,
      } : current);
    }
  }, [
    applyProviderCatalog,
    provider,
    providerModels,
    readModelMutationResponse,
    sessionModel,
    setStoredProviderModel,
  ]);

  const providerModelActions = useMemo<ProviderModelActions>(() => ({
    create: createCustomModel,
    duplicate: duplicateCustomModel,
    update: updateCustomModel,
    remove: removeCustomModel,
  }), [createCustomModel, duplicateCustomModel, removeCustomModel, updateCustomModel]);

  return {
    provider,
    setProvider,
    providerModels,
    setStoredProviderModel,
    currentProviderEffort,
    currentProviderEffortOptions,
    currentProviderModel,
    currentProviderModelProviderId,
    currentProviderModelOptions,
    permissionMode,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    availablePermissionModes,
    selectPermissionMode,
    cyclePermissionMode,
    providerModelCatalog,
    providerModelsLoading,
    providerModelActions,
    selectProviderModel,
    rebindProviderServiceProfile,
    selectProviderEffort,
    /**
     * True from the moment a model write is issued until the latest one
     * settles. The composer reports it while a send waits for the selection.
     */
    modelSelectionPending,
    /** Waits for any in-flight model write and reports its committed selection. */
    awaitPendingModelSelection,
    /** Applies a model the server resolved itself (`model_fallback`), session-scoped. */
    applyResolvedSessionModel,
    /** Forces a catalog rediscovery and re-reads the open session's selection. */
    refreshProviderModelCatalog,
    resolvePermissionModeForProvider,
    supportsMessageEditing,
    supportsSessionForking,
    attachmentMode,
  };
}
