import { providerModelsDb, sessionsDb } from '@/modules/database/index.js';
import { isAllowedLaunchEnvKey } from '@/modules/providers/services/runtime/launch-spec.service.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type { IProvider, IProviderModels } from '@/shared/interfaces.js';
import type {
  CustomProviderModelEffort,
  CustomProviderModelInput,
  CustomProviderModelRecord,
  LLMProvider,
  ProviderCurrentActiveModel,
  ProviderModelConfig,
  ProviderModelOption,
  ProviderModelsDefinition,
  ProviderSessionModel,
  SessionPermissionModeSource,
} from '@/shared/types.js';
import {
  readCodexProviderRegistryPort,
  type CodexProviderRegistryReading,
} from '@/shared/ports/codex-provider-registry.port.js';
import { AppError } from '@/shared/utils.js';

import {
  mergeProviderModels,
  toCustomProviderModelOption,
} from './provider-model-merge.js';
import {
  createSessionModelResolver,
  type RecordedSessionSelection,
} from './runtime/session-model-resolver.js';
import {
  assertProviderAvailable,
  assertProviderSwitchAllowed,
  readRecordedProviderBinding,
  resolveModelProviderId,
  resolveRequestedProviderId,
} from './runtime/session-provider-binding.js';

/**
 * The provenance values a recorded permission mode may carry, as a runtime
 * list. A value outside it reads as `null` ("unknown") rather than being cast
 * into the union: a database written by an older or newer build must not make
 * this reader claim a provenance it does not understand.
 */
const PERMISSION_MODE_SOURCES: readonly SessionPermissionModeSource[] = [
  'explicit',
  'inherited',
  'legacy',
];

const readPermissionModeSource = (
  value: string | null | undefined,
): SessionPermissionModeSource | null => {
  const normalized = value?.trim();
  return PERMISSION_MODE_SOURCES.find((source) => source === normalized) ?? null;
};

/**
 * The permission mode a resident process is pinned to, or null when the
 * provider's driver does not pin one.
 *
 * The posture is a capability (each provider's row states it) rather than a
 * branch on the provider id: a driver that holds an unattended process on a
 * trusted mode says so, and a provider whose resident runtime keeps the stored
 * mode (agy) states nothing — so a launch never invents a mode for it. This is
 * the value an `inherited` row records, and the posture the legacy `default`
 * repair moves a resident row to.
 */
const residentPermissionMode = (provider: LLMProvider): string | null => {
  const capabilities = providerCapabilitiesService.getProviderCapabilities(provider);
  const pinned = capabilities?.residentPermissionMode?.trim();
  if (!pinned || !capabilities?.permissionModes.includes(pinned)) {
    return null;
  }
  return pinned;
};

/** Session-row access the service needs, narrowed so tests can stub it. */
type ProviderModelsSessionStore = {
  getSessionById(
    sessionId: string,
  ): {
    model: string | null;
    effort: string | null;
    permission_mode: string | null;
    mode_source?: SessionPermissionModeSource | null;
    lifecycle_mode?: string | null;
    model_provider_id?: string | null;
    user_id?: number | null;
  } | null;
  setSessionModel(sessionId: string, model: string): void;
  /** Returns false when the row already carries a binding (the column is write-once). */
  setSessionModelProviderId(sessionId: string, modelProviderId: string): boolean;
  setSessionEffort(sessionId: string, effort: string): void;
  /** Returns false when no session row matched. */
  setSessionPermissionMode(
    sessionId: string,
    permissionMode: string,
    source?: SessionPermissionModeSource,
  ): boolean;
  /**
   * Returns false when the row already recorded a mode (never overwrites a
   * choice). Optional so a unit fake written before the provenance write stays
   * a valid store; production (`sessionsDb`) always implements it.
   */
  inheritSessionPermissionMode?(sessionId: string, permissionMode: string): boolean;
  /** Returns false unless the row is a legacy resident `default` row. */
  promoteLegacyResidentPermissionMode?(sessionId: string, permissionMode: string): boolean;
};

/** SQLite catalog operations used by the Providers service and its unit fakes. */
type ProviderModelsCatalogStore = Pick<
  typeof providerModelsDb,
  | 'listCustomProviderModels'
  | 'getCustomProviderModel'
  | 'findCustomProviderModelByModelId'
  | 'createCustomProviderModel'
  | 'updateCustomProviderModel'
  | 'deleteCustomProviderModel'
>;

/**
 * The Codex provider registry reading a model write validates against.
 *
 * `null` means no registry is wired (a focused criterion that injected no fake);
 * the service then refuses a declared `codexProviderId` instead of guessing.
 */
type ProviderModelsCodexProviders = {
  read(): CodexProviderRegistryReading | null;
};

type ProviderModelsServiceDependencies = {
  resolveProvider?: (provider: LLMProvider) => Pick<IProvider, 'models'>;
  catalog?: ProviderModelsCatalogStore;
  sessions?: ProviderModelsSessionStore;
  codexProviders?: ProviderModelsCodexProviders;
};

/**
 * The optional refresh capability an adapter may carry.
 *
 * Memory caching belongs to the adapter (contract item 2), so forcing a
 * rediscovery is an adapter concern too. The models route reaches it through
 * this optional method rather than a provider-id branch: an adapter with no
 * cache (or no profile concept) simply omits it. agy implements it per service
 * profile, so `?refresh=1&profile=<id>` rediscovers only that profile.
 */
type RefreshableProviderModels = IProviderModels & {
  refreshCatalog?(profileId?: string, reason?: string): Promise<void>;
};

/** Options the models route may state for one catalog read. */
export type ProviderModelsReadOptions = {
  /** Authenticated owner for provider catalogs that are scoped per account (DSH). */
  ownerUserId?: number;
  /** Force a rediscovery instead of serving the adapter's cached list. */
  refresh?: boolean;
  /** The service profile to refresh, when the adapter caches per profile. */
  profileId?: string;
  /** Log-only reason (`user-refresh`, `focus`, `unknown-model`); never a secret. */
  reason?: string;
};

/**
 * Strips secret values at the service exit so no caller (route, command,
 * client) can receive one; secret rows become `{key, kind, isSet}`.
 */
const invalidConfig = (message: string): AppError => new AppError(message, {
  code: 'INVALID_MODEL_CONFIG',
  statusCode: 400,
});

/**
 * Applies write-only secret semantics against the stored config: a secret row
 * without `value` keeps the stored value, an empty string clears the row, and
 * a non-empty value replaces it. Error messages carry keys only, never values.
 */
const resolveSecretRows = (
  config: ProviderModelConfig,
  stored: ProviderModelConfig | null,
): ProviderModelConfig => {
  const env: ProviderModelConfig['env'] = [];
  for (const row of config.env) {
    if (row.kind !== 'secret') {
      env.push(row);
      continue;
    }
    if (row.value === '') {
      continue;
    }
    if (row.value !== undefined) {
      env.push(row);
      continue;
    }
    const kept = stored?.env.find((entry) => entry.key === row.key && entry.kind === 'secret');
    if (!kept?.value) {
      throw invalidConfig(`Environment variable ${row.key} has no stored secret to keep.`);
    }
    env.push({ key: row.key, kind: 'secret', value: kept.value });
  }
  return {
    ...(config.codexProviderId === undefined ? {} : { codexProviderId: config.codexProviderId }),
    env,
  };
};

/**
 * Reads the Codex provider registry once for the write that is about to happen.
 *
 * The thunk is only invoked when a config actually declares `codexProviderId`,
 * so an ordinary Claude/Codex row that inherits the Codex default never touches
 * the settings file.
 */
const readInstalledCodexProviders = (): CodexProviderRegistryReading | null =>
  readCodexProviderRegistryPort()?.read() ?? null;

/**
 * Semantic validation of a model's env rows and its upstream-provider binding.
 *
 * Env rows: allowlisted keys (the same function launch profiles use), one row
 * per key, and `value` present exactly when the kind carries one.
 *
 * `codexProviderId`: a declared id must name a provider the project registry
 * defines (or one Codex reserves for its built-ins). A missing registry, an
 * unknown id, or an id that was deleted since the entry was written is refused
 * with a readable 409 carrying the id; nothing is persisted. An undeclared id
 * is left out entirely, which is the "inherit the Codex global default" path
 * every pre-existing row takes.
 *
 * Rejected config is never persisted: every caller validates before it touches
 * the catalog.
 */
const validateModelConfig = (
  config: ProviderModelConfig,
  readRegistry: () => CodexProviderRegistryReading | null,
): ProviderModelConfig => {
  const seen = new Set<string>();
  for (const row of config.env) {
    if (!isAllowedLaunchEnvKey(row.key)) {
      throw invalidConfig(`Environment variable ${row.key} is not allowed.`);
    }
    if (seen.has(row.key)) {
      throw invalidConfig(`Environment variable ${row.key} appears more than once.`);
    }
    seen.add(row.key);
    if (row.kind === 'unset' ? row.value !== undefined : !row.value) {
      throw invalidConfig(`Environment variable ${row.key} has an invalid value for kind ${row.kind}.`);
    }
  }

  if (config.codexProviderId === undefined) {
    return config;
  }

  const codexProviderId = config.codexProviderId.trim();
  if (!codexProviderId) {
    throw invalidConfig('codexProviderId must name a provider.');
  }
  const registry = readRegistry();
  const known = registry !== null && (
    registry.reservedIds.includes(codexProviderId)
    || registry.providers.some((provider) => provider.id === codexProviderId)
  );
  if (!known) {
    throw new AppError(
      `Codex provider "${codexProviderId}" does not exist; save it in the Codex provider settings or omit codexProviderId to inherit the Codex default.`,
      {
        code: 'CODEX_PROVIDER_UNKNOWN',
        statusCode: 409,
        details: { codexProviderId },
      },
    );
  }
  return { ...config, codexProviderId };
};

const normalizeCustomModelInput = (
  input: CustomProviderModelInput,
  stored: ProviderModelConfig | null = null,
  readRegistry: () => CodexProviderRegistryReading | null = () => null,
): CustomProviderModelInput => ({
  id: input.id.trim(),
  model: input.model.trim(),
  ...(input.config === undefined
    ? {}
    : {
      config: input.config === null
        ? null
        : validateModelConfig(resolveSecretRows(input.config, stored), readRegistry),
    }),
  ...(input.effort === undefined ? {} : { effort: input.effort }),
});

/** The effort vocabulary a provider's runtime accepts, from the capability matrix. */
const effortLevelsFor = (provider: LLMProvider): string[] => providerCapabilitiesService.getProviderCapabilities(provider)?.effortLevels ?? [];

/** Refuses effort levels the provider matrix does not accept (empty = no effort at all). */
const assertEffortLevelsSupported = (provider: LLMProvider, effort: CustomProviderModelEffort | null | undefined): void => {
  if (effort === undefined || effort === null) return;
  const supported = effortLevelsFor(provider);
  const invalid = effort.values.filter((value) => !supported.includes(value));
  if (invalid.length === 0) return;
  throw new AppError(
    supported.length === 0 ? `${provider} does not support reasoning effort.` : `${provider} does not accept effort level(s): ${invalid.join(', ')}.`,
    { code: supported.length === 0 ? 'MODEL_EFFORT_NOT_SUPPORTED' : 'INVALID_MODEL_EFFORT', statusCode: 400, details: { invalid, supported } },
  );
};

/**
 * Builds the input a duplicate request persists. Omitted `config` copies the source
 * whole (secret values stay in place, rows copied not aliased); a supplied `config` is
 * the form's rows unchanged, with only blank secret rows falling back to `stored`.
 */
const withSourceConfig = (
  input: CustomProviderModelInput,
  sourceConfig: ProviderModelConfig | null,
): CustomProviderModelInput => (
  input.config === undefined && sourceConfig !== null
    ? {
      ...input,
      config: {
        ...(sourceConfig.codexProviderId === undefined
          ? {}
          : { codexProviderId: sourceConfig.codexProviderId }),
        env: sourceConfig.env.map((row) => ({ ...row })),
      },
    }
    : input
);

const isUniqueConstraintError = (error: unknown): boolean => (
  error !== null
  && error !== undefined
  && typeof error === 'object'
  && 'code' in error
  && String(error.code).startsWith('SQLITE_CONSTRAINT')
);

/**
 * Creates the provider model application service used by Providers routes, Commands
 * and provider runtimes. Contract: adapters may discover provider-natively (Codex
 * reads the CLI's `model/list`); adapters own TTL caching, this service only merges
 * and validates; persistence is custom SQLite rows only; `CODEX_PREDEFINED_MODELS` is
 * an offline fallback. Tests inject a small custom-model store through the same boundary.
 */
export const createProviderModelsService = (dependencies: ProviderModelsServiceDependencies = {}) => {
  // Read the registry lazily: the shared port is installed by `provider.registry.ts`
  // at module-evaluation time, which may run after this module when a criterion
  // imports the service directly. Capturing it here would freeze an uninstalled port.
  const resolveProvider = (provider: LLMProvider) =>
    (dependencies.resolveProvider ?? readProviderRegistryPort().resolveProvider)(provider);
  const catalog = dependencies.catalog ?? providerModelsDb;
  const sessions = dependencies.sessions ?? sessionsDb;
  // Read lazily: the registry port is installed by the settings module at boot, which may
  // evaluate after this module, so capturing its reading here would freeze a null.
  const codexProviders = dependencies.codexProviders ?? { read: readInstalledCodexProviders };
  const readCodexRegistry = (): CodexProviderRegistryReading | null => codexProviders.read();
  /** Registry id → display name; a provider without one falls back to its id. */
  const readProviderLabels = (): ReadonlyMap<string, string> => new Map(
    (readCodexRegistry()?.providers ?? []).map((provider) => [
      provider.id,
      provider.name?.trim() || provider.id,
    ]),
  );

  /**
   * Refuses a custom-model write when the matrix says the runtime cannot select one
   * (`supportsCustomModels`); a provider-id branch here would be a second statement.
   */
  const assertCustomModelsSupported = (provider: LLMProvider): void => {
    if (providerCapabilitiesService.getProviderCapabilities(provider)?.supportsCustomModels === false) {
      throw new AppError(
        `Custom models are not supported for ${provider}; its runtime selects only the models the provider's own catalog advertises.`,
        { code: 'MODEL_CUSTOM_UNSUPPORTED', statusCode: 409 },
      );
    }
  };

  /** The custom rows this provider's picker may merge; empty when the matrix says no. */
  const mergeableCustomRows = (provider: LLMProvider): CustomProviderModelRecord[] => (
    providerCapabilitiesService.getProviderCapabilities(provider)?.supportsCustomModels === false
      ? []
      : catalog.listCustomProviderModels(provider)
  );

  const getProviderModels = async (
    provider: LLMProvider,
    options: ProviderModelsReadOptions = {},
  ): Promise<ProviderModelsDefinition> => {
    const models = resolveProvider(provider).models as RefreshableProviderModels;
    // A refresh is forced discovery; a normal read keeps the adapter's TTL and
    // single-flight behaviour. A provider without the capability ignores it.
    if (options.refresh) {
      await models.refreshCatalog?.(options.profileId, options.reason);
    }
    const predefined = await models.getSupportedModels(options.ownerUserId);
    return mergeProviderModels(
      provider,
      predefined,
      mergeableCustomRows(provider),
      readProviderLabels(),
      effortLevelsFor(provider),
    );
  };

  const ownerIdForSession = (sessionId?: string): number | undefined => {
    if (!sessionId) return undefined;
    const userId = sessions.getSessionById(sessionId)?.user_id;
    return typeof userId === 'number' ? userId : undefined;
  };

  const getProviderModelsForSession = (provider: LLMProvider, sessionId?: string) =>
    getProviderModels(provider, { ownerUserId: ownerIdForSession(sessionId) });

  const getCurrentActiveModel = async (
    provider: LLMProvider,
    sessionId?: string,
  ): Promise<ProviderCurrentActiveModel> => resolveProvider(provider).models.getCurrentActiveModel(
    sessionId,
    ownerIdForSession(sessionId),
  );

  /**
   * Refuses a model the app cannot select, and answers the normalized id.
   *
   * The catalog this reads is the same one the picker lists and the launch-spec
   * compiler resolves against: the provider's predefined options merged with the
   * custom rows. A value in neither is a typo (or a model name invented for a
   * different CLI), and letting it through is the incident this guard exists for:
   * `resolveModelLaunchSpec` answers an unknown id with an EMPTY spec rather than
   * an error, so the child would silently keep the host env and launch with the
   * CLI's own default — a different endpoint AND a different account, with the
   * page still showing what the person picked.
   *
   * Consumed by the two gateway callers that state a session's launch selection
   * before its row exists: the providers session-gateway route and the MCP
   * `session_create` adapter. The row writers themselves record what they are
   * handed (see `sessionsService.createAppSession`), the same contract
   * `setSessionModel` has for a model chosen after the fact.
   */
  const assertSelectableModel = async (provider: LLMProvider, model: string, ownerUserId?: number): Promise<string> => {
    const normalizedModel = model.trim();
    if (!normalizedModel) {
      throw new AppError('model is required.', {
        code: 'MODEL_REQUIRED',
        statusCode: 400,
      });
    }

    const catalog = await getProviderModels(provider, { ownerUserId });
    const known = catalog.OPTIONS.some((option) => option.value === normalizedModel);
    if (!known) {
      const supported = catalog.OPTIONS.map((option) => option.value);
      throw new AppError(
        `Unknown ${provider} model "${normalizedModel}". Supported models: ${supported.join(', ')}.`,
        {
          code: 'MODEL_UNKNOWN',
          statusCode: 400,
          details: { supported },
        },
      );
    }

    return normalizedModel;
  };

  const readCustomModel = (
    provider: LLMProvider,
    recordId: number,
  ): CustomProviderModelRecord => {
    const existing = catalog.getCustomProviderModel(provider, recordId);
    if (!existing) {
      throw new AppError('Model not found.', {
        code: 'MODEL_NOT_FOUND',
        statusCode: 404,
      });
    }

    return existing;
  };

  const assertModelIdAvailable = (
    provider: LLMProvider,
    predefined: ProviderModelsDefinition,
    modelId: string,
    currentRecordId?: number,
  ): void => {
    if (predefined.OPTIONS.some((option) => option.value === modelId)) {
      throw new AppError(`A ${provider} model with this ID already exists.`, {
        code: 'MODEL_ID_ALREADY_EXISTS',
        statusCode: 409,
      });
    }

    const duplicate = catalog.findCustomProviderModelByModelId(provider, modelId);
    if (duplicate && duplicate.recordId !== currentRecordId) {
      throw new AppError(`A ${provider} model with this ID already exists.`, {
        code: 'MODEL_ID_ALREADY_EXISTS',
        statusCode: 409,
      });
    }
  };

  /**
   * Creates a custom model row.
   *
   * `stored` is the config a blank secret row in `input` keeps its value from.
   * It is null for a plain create (there is nothing stored yet, so such a row is
   * an error) and the source record's config for a duplicate; it is deliberately
   * not on the route contract.
   */
  const createCustomModel = async (
    provider: LLMProvider,
    input: CustomProviderModelInput,
    stored: ProviderModelConfig | null = null,
  ): Promise<{ model: ProviderModelOption; models: ProviderModelsDefinition }> => {
    assertCustomModelsSupported(provider);
    const predefined = await resolveProvider(provider).models.getSupportedModels();
    const providerLabels = readProviderLabels();
    const normalized = normalizeCustomModelInput(input, stored, readCodexRegistry);
    assertEffortLevelsSupported(provider, normalized.effort);
    assertModelIdAvailable(provider, predefined, normalized.id);

    try {
      const created = catalog.createCustomProviderModel(provider, normalized);
      return {
        model: toCustomProviderModelOption(created, providerLabels),
        models: mergeProviderModels(
          provider,
          predefined,
          mergeableCustomRows(provider),
          providerLabels,
          effortLevelsFor(provider),
        ),
      };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AppError(`A ${provider} model with this ID already exists.`, {
          code: 'MODEL_ID_ALREADY_EXISTS',
          statusCode: 409,
        });
      }
      throw error;
    }
  };

  /**
   * Copies a custom model into a new one, then returns the create envelope.
   *
   * Reading the source row is the entire mechanism, not bookkeeping: ADR-002
   * decision 2 keeps secret values out of every client-facing read, so the
   * client can only ever send back "keep the stored secret" — which has nothing
   * to keep on a row that does not exist yet. Handing the service the SOURCE
   * config as `stored` is what makes the copy carry the secret; passing the
   * target's (nonexistent) config, the way `updateCustomModel` does, would
   * answer 400 `has no stored secret to keep` and copy nothing at all.
   *
   * A built-in id has no row in `provider_models`, so it 404s like any unknown
   * id rather than being duplicated.
   */
  const duplicateCustomModel = async (
    provider: LLMProvider,
    recordId: number,
    input: CustomProviderModelInput,
  ): Promise<{ model: ProviderModelOption; models: ProviderModelsDefinition }> => {
    assertCustomModelsSupported(provider);
    const source = readCustomModel(provider, recordId);
    const inherited = input.effort === undefined && source.effort != null
      ? { ...input, effort: source.effort }
      : input;
    return createCustomModel(provider, withSourceConfig(inherited, source.config), source.config);
  };

  const updateCustomModel = async (
    provider: LLMProvider,
    recordId: number,
    input: CustomProviderModelInput,
  ): Promise<{ model: ProviderModelOption; models: ProviderModelsDefinition }> => {
    assertCustomModelsSupported(provider);
    const predefined = await resolveProvider(provider).models.getSupportedModels();
    const providerLabels = readProviderLabels();
    const existing = readCustomModel(provider, recordId);
    const normalized = normalizeCustomModelInput(input, existing.config, readCodexRegistry);
    assertEffortLevelsSupported(provider, normalized.effort);
    assertModelIdAvailable(provider, predefined, normalized.id, recordId);

    try {
      const updated = catalog.updateCustomProviderModel(provider, recordId, normalized);
      if (!updated) {
        throw new AppError('Model not found.', {
          code: 'MODEL_NOT_FOUND',
          statusCode: 404,
        });
      }

      return {
        model: toCustomProviderModelOption(updated, providerLabels),
        models: mergeProviderModels(
          provider,
          predefined,
          mergeableCustomRows(provider),
          providerLabels,
          effortLevelsFor(provider),
        ),
      };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AppError(`A ${provider} model with this ID already exists.`, {
          code: 'MODEL_ID_ALREADY_EXISTS',
          statusCode: 409,
        });
      }
      throw error;
    }
  };

  const deleteCustomModel = async (
    provider: LLMProvider,
    recordId: number,
  ): Promise<{ model: ProviderModelOption; models: ProviderModelsDefinition }> => {
    const predefined = await resolveProvider(provider).models.getSupportedModels();
    const providerLabels = readProviderLabels();
    readCustomModel(provider, recordId);
    const removed = catalog.deleteCustomProviderModel(provider, recordId, predefined.DEFAULT);
    if (!removed) {
      throw new AppError('Model not found.', {
        code: 'MODEL_NOT_FOUND',
        statusCode: 404,
      });
    }

    return {
      model: toCustomProviderModelOption(removed, providerLabels),
      models: mergeProviderModels(
        provider,
        predefined,
        mergeableCustomRows(provider),
        providerLabels,
      ),
    };
  };

  const readRecordedSessionSelection = (sessionId: string): RecordedSessionSelection | null => {
    const session = sessions.getSessionById(sessionId);
    if (!session) {
      return null;
    }

    return {
      model: session.model?.trim() || null,
      effort: session.effort?.trim() || null,
      permissionMode: session.permission_mode?.trim() || null,
      // NULL when no mode is recorded. Never inferred: a row that states no
      // provenance must read as "unknown", not as an explicit choice.
      modeSource: readPermissionModeSource(session.mode_source),
      modelProviderId: session.model_provider_id?.trim() || null,
    };
  };

  // The display/resume half of the service: which model a session is on, and
  // which model a resume should launch. Composed here because it reads the same
  // catalog and row access this service owns.
  const { resolveSessionModel, resolveResumeModel } = createSessionModelResolver({
    readRecordedSelection: readRecordedSessionSelection,
    readCodexRegistry,
    getProviderModels: getProviderModelsForSession,
    getCurrentActiveModel,
  });

  /**
   * Records the model one session runs with.
   *
   * Called from the active-model route when the user picks a model and from
   * `chat.send` on every turn, so the row always matches what the session last
   * ran with. Sessions the app has not created yet (no row) are ignored rather
   * than treated as an error: the client keeps its own pending selection and
   * the value lands on the row with the first send.
   *
   * The session's upstream provider is recorded here too, on the first write
   * that names one (`model_provider_id`). `modelProviderId` is the picker's
   * explicit choice for a built-in model: those rows share the bare `value` and
   * differ only by provider, so the id cannot be derived from the catalog entry
   * and must be handed in. An explicit id wins over a custom entry's declared
   * `codexProviderId` and is validated like any other binding. This is the send
   * funnel, so it is the one place every first turn passes through. A later
   * selection that would run under a DIFFERENT provider is refused — with the
   * fork/new-session action in the message — because the provider runtime
   * cannot switch it in place; the same selection on the same provider is an
   * ordinary model change.
   */
  const setSessionModel = (
    provider: LLMProvider,
    sessionId: string,
    model: string,
    modelProviderId?: string | null,
  ): ProviderSessionModel | null => {
    const normalizedSessionId = sessionId.trim();
    const normalizedModel = model.trim();
    if (!normalizedSessionId || !normalizedModel) {
      return null;
    }

    const recordedSelection = readRecordedSessionSelection(normalizedSessionId);
    if (!recordedSelection) {
      return null;
    }

    const registry = readCodexRegistry();
    const requestedProviderId = resolveRequestedProviderId(
      catalog,
      provider,
      normalizedModel,
      modelProviderId,
      resolveProvider(provider).models.bindsUpstreamProvider === true,
    );
    assertProviderSwitchAllowed(recordedSelection.modelProviderId, requestedProviderId, normalizedModel);
    assertProviderAvailable(registry, requestedProviderId, normalizedModel);

    sessions.setSessionModel(normalizedSessionId, normalizedModel);
    if (requestedProviderId && !recordedSelection.modelProviderId) {
      sessions.setSessionModelProviderId(normalizedSessionId, requestedProviderId);
    }
    return {
      provider,
      sessionId: normalizedSessionId,
      model: normalizedModel,
      effort: recordedSelection.effort,
      permissionMode: recordedSelection.permissionMode,
      ...readRecordedProviderBinding(registry, recordedSelection.modelProviderId ?? requestedProviderId),
      source: 'session',
    };
  };

  /**
   * Answers whether a send may name this model for this session, throwing the
   * same readable refusal the record path throws.
   *
   * `chat-websocket.service.ts` calls this BEFORE the session's run is admitted.
   * The record path (`setSessionModel`) would refuse the equal case, but it runs
   * after the run is reserved — and a throw there would leave a `running` run
   * with no process behind it. A missing row, or a session with no recorded
   * binding, is not a refusal: the first send of a session is exactly where a
   * binding is allowed to be established.
   */
  const assertSessionProviderSwitch = (
    provider: LLMProvider,
    sessionId: string,
    model: string,
    modelProviderId?: string | null,
  ): void => {
    const normalizedSessionId = sessionId.trim();
    const normalizedModel = model.trim();
    if (!normalizedSessionId || !normalizedModel) {
      return;
    }
    const recordedSelection = readRecordedSessionSelection(normalizedSessionId);
    if (!recordedSelection) {
      return;
    }
    // Same resolution as the record path: the send that follows this guard
    // must be judged against the provider it will actually be recorded under.
    const requestedProviderId = resolveRequestedProviderId(
      catalog,
      provider,
      normalizedModel,
      modelProviderId,
      resolveProvider(provider).models.bindsUpstreamProvider === true,
    );
    assertProviderSwitchAllowed(recordedSelection.modelProviderId, requestedProviderId, normalizedModel);
    assertProviderAvailable(readCodexRegistry(), requestedProviderId, normalizedModel);
  };

  /**
   * Records the reasoning effort one session runs with.
   *
   * Like `setSessionModel`, this ignores an id that has not been allocated by
   * the session gateway yet. The websocket send path records it once the row
   * exists, so a pre-session composer choice is not lost.
   */
  const setSessionEffort = (
    provider: LLMProvider,
    sessionId: string,
    effort: string,
  ): { provider: LLMProvider; sessionId: string; effort: string; source: 'session' } | null => {
    const normalizedSessionId = sessionId.trim();
    const normalizedEffort = effort.trim();
    if (!normalizedSessionId || !normalizedEffort) {
      return null;
    }

    if (!readRecordedSessionSelection(normalizedSessionId)) {
      return null;
    }

    sessions.setSessionEffort(normalizedSessionId, normalizedEffort);
    return {
      provider,
      sessionId: normalizedSessionId,
      effort: normalizedEffort,
      source: 'session',
    };
  };

  /**
   * Records the permission mode a sent message carried for its session.
   *
   * Called from `chat.send`/`chat.edit-send` only. A mode the provider's
   * capability matrix does not list is ignored (no write, no error): the
   * runtime would reject it, so persisting it would make reopening the session
   * show a mode it never actually ran with.
   *
   * A mode that arrives with no session row to record it on returns null and
   * changes nothing. That is not the silent loss it would be for a mode chosen
   * in a composer: the row is written by the session gateway before it hands
   * the client the id, so the first message of a brand-new chat already has a
   * row to write to (see `sessionsService.createAppSession`, which mints the id
   * and INSERTs in the same call).
   */
  const setSessionPermissionMode = (
    provider: LLMProvider,
    sessionId: string,
    permissionMode: string,
    source: SessionPermissionModeSource = 'explicit',
  ): { provider: LLMProvider; sessionId: string; permissionMode: string; source: 'session' } | null => {
    const normalizedSessionId = sessionId.trim();
    const normalizedMode = permissionMode.trim();
    if (!normalizedSessionId || !normalizedMode) {
      return null;
    }

    const supportedModes = providerCapabilitiesService.getProviderCapabilities(provider)?.permissionModes ?? [];
    if (!supportedModes.includes(normalizedMode)) {
      return null;
    }

    if (!sessions.setSessionPermissionMode(normalizedSessionId, normalizedMode, source)) {
      return null;
    }

    return {
      provider,
      sessionId: normalizedSessionId,
      permissionMode: normalizedMode,
      source: 'session',
    };
  };

  /**
   * Records the posture a resident session inherits when it has stated no mode.
   *
   * Called from the resident launch/restore assembly, not from a send: the
   * process is about to run under the resident posture, so the row should say
   * so — with the `inherited` provenance, because the user never picked it.
   *
   * Only writes when the row records no mode yet. A session that already holds
   * a mode (explicit or legacy) is left exactly as it is: the launch must never
   * turn a recorded `default` into something else, because that would break the
   * contract that an explicit Always Ask is obeyed.
   *
   * The posture is validated against the provider's capability matrix like any
   * other mode. A provider that does not list it records nothing, which keeps
   * this from inventing a mode the runtime would reject.
   */
  const recordInheritedPermissionMode = (
    provider: LLMProvider,
    sessionId: string,
  ): string | null => {
    const normalizedSessionId = sessionId.trim();
    const posture = residentPermissionMode(provider);
    if (!normalizedSessionId || !posture) {
      return null;
    }

    return sessions.inheritSessionPermissionMode?.(normalizedSessionId, posture)
      ? posture
      : null;
  };

  /**
   * The auditable repair for a resident session left in the pre-provenance
   * `default` posture.
   *
   * The row must match all three facts — resident lifecycle, `legacy` source,
   * `default` mode — before anything is written. That predicate is the whole
   * safety property: a per-run session, or one whose mode the user really did
   * choose, is not the row that reopens into per-tool approvals, and rewriting
   * it would silently change a behaviour the contract says to keep.
   *
   * Returns the before/after readings so the caller (an operator command or a
   * route) can report exactly what changed; `repaired: false` means the row did
   * not match and nothing was written. Reading is never a repair: this function
   * is the only writer, and the active-model route does not call it.
   */
  const repairLegacyResidentPermissionMode = (
    provider: LLMProvider,
    sessionId: string,
  ): {
    provider: LLMProvider;
    sessionId: string;
    repaired: boolean;
    posture: string;
    before: {
      permissionMode: string | null;
      modeSource: SessionPermissionModeSource | null;
      lifecycleMode: string | null;
    };
    after: {
      permissionMode: string | null;
      modeSource: SessionPermissionModeSource | null;
      lifecycleMode: string | null;
    };
  } | null => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return null;
    }

    const recorded = sessions.getSessionById(normalizedSessionId);
    if (!recorded) {
      return null;
    }

    const before = {
      permissionMode: recorded.permission_mode?.trim() || null,
      modeSource: readPermissionModeSource(recorded.mode_source),
      lifecycleMode: recorded.lifecycle_mode?.trim() || null,
    };

    // The resident posture is a capability, not the composer default: the
    // composer default is what a person would pick, and this row was never
    // picked. A provider that pins no posture repairs nothing.
    const posture = residentPermissionMode(provider) ?? '';
    const repaired = Boolean(posture)
      && (sessions.promoteLegacyResidentPermissionMode?.(normalizedSessionId, posture) ?? false);

    const afterRow = repaired ? sessions.getSessionById(normalizedSessionId) : recorded;
    return {
      provider,
      sessionId: normalizedSessionId,
      repaired,
      posture,
      before,
      after: {
        permissionMode: afterRow?.permission_mode?.trim() || null,
        modeSource: readPermissionModeSource(afterRow?.mode_source),
        lifecycleMode: afterRow?.lifecycle_mode?.trim() || null,
      },
    };
  };

  /**
   * SERVER-INTERNAL ONLY: returns the stored config including secret values
   * for the launch compiler. Never mount this on a route or return its result
   * to a client; every client-facing read goes through `getProviderModels`.
   */
  const getCustomModelConfigForRuntime = (
    provider: LLMProvider,
    modelId: string,
  ): ProviderModelConfig | null => catalog.findCustomProviderModelByModelId(provider, modelId)?.config ?? null;

  /**
   * Resolves one model's upstream provider id synchronously from the custom-model
   * catalog. Consumed by the runtime dispatch so a resident cold start carries
   * the binding in its launch options (a send's options name only the model).
   */
  const resolveModelProviderIdForModel = (
    provider: LLMProvider,
    modelId: string,
  ): string | null => resolveModelProviderId(catalog, provider, modelId.trim());

  return {
    getProviderModels,
    getCustomModelConfigForRuntime,
    resolveModelProviderId: resolveModelProviderIdForModel,
    createCustomModel,
    duplicateCustomModel,
    updateCustomModel,
    deleteCustomModel,
    setSessionModel,
    assertSessionProviderSwitch,
    setSessionEffort,
    setSessionPermissionMode,
    recordInheritedPermissionMode,
    repairLegacyResidentPermissionMode,
    resolveSessionModel,
    resolveResumeModel,
    assertSelectableModel,
  };
};

/** Shared Providers service used by routes, Commands, and provider runtimes. */
export const providerModelsService = createProviderModelsService();
