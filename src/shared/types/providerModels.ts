/** The provider model catalog: which coding-agent CLI backs a session and the models it offers. */
//----------------- LLM PROVIDER MODEL CATALOG ------------

/** Identifies which coding-agent CLI backs a session, project selection or model list. */
export type LLMProvider = 'claude' | 'cursor' | 'codex' | 'opencode' | 'agy' | 'codebuddy' | 'dsh';

/** One selectable model in a provider's model menu, including its optional reasoning-effort choices. */
export type ProviderModelOption = {
  value: string;
  label: string;
  description?: string;
  recordId?: number;
  isCustom?: boolean;
  /** Env config of a custom model as the server returns it; secret rows carry only `isSet`, never a value. */
  config?: ProviderModelPublicConfig | null;
  /**
   * The upstream provider this row runs under, when the provider binds a session to one
   * (a Codex `model_providers.<id>` id). Absent means the row inherits the provider's own
   * default; a built-in model is offered once bare and once per registered provider, so
   * those rows share `value` and differ only by this field. Mirrors the server's
   * `ProviderModelOption`.
   */
  modelProviderId?: string | null;
  /** Normalized upstream route; absent/null is the assistant's default route. */
  binding?: { id: string; label: string; isDefault?: boolean } | null;
  effort?: {
    default?: string;
    values: {
      value: string;
      description?: string;
    }[];
  };
  /**
   * The context window a catalog entry declares for this model, in tokens.
   * When present it is the fact source a Codex launch passes as
   * `model_context_window`, the same tier a Claude profile's window occupies.
   */
  contextWindow?: number;
  /** The catalog entry's auto-compaction threshold (`model_auto_compact_token_limit`). */
  autoCompactTokenLimit?: number;
};

/** The full model catalog for one provider: every option plus the value used when the user has not chosen one. */
export type ProviderModelsDefinition = {
  OPTIONS: ProviderModelOption[];
  DEFAULT: string;
  /** The assistant (runtime) this catalog belongs to, labelled by the server. */
  ASSISTANT?: { id: LLMProvider; productLabel: string; vendorLabel?: string };
  /**
   * The reasoning-effort levels the provider runtime accepts, in its own
   * vocabulary. Only the merged catalog carries it; the Model Library renders
   * the choices for a new custom model from here. Empty when the provider
   * cannot select effort. Mirrors the server's `ProviderModelsDefinition`.
   */
  EFFORT_LEVELS?: string[];
};

/** Reasoning-effort levels a custom model declares; `default` must be one of `values`. */
export type CustomProviderModelEffort = {
  values: string[];
  default?: string;
};

/** One env row a client submits for a custom model: `value` a literal, `secret` a write-only literal (omit `value` to keep the stored one), `envref` the name of a server env variable in `value`, `unset` removes the variable. */
export type ProviderModelEnvRowInput = {
  key: string;
  kind: 'value' | 'secret' | 'envref' | 'unset';
  value?: string;
};

/** One env row of a custom model as read back from the server; a secret row has `isSet` and never a value. */
export type ProviderModelPublicEnvRow =
  | { key: string; kind: 'value' | 'envref'; value?: string }
  | { key: string; kind: 'secret'; isSet: true }
  | { key: string; kind: 'unset' };

/**
 * The config of a custom model as read back from the server, listing its env rows in order.
 *
 * `codexProviderId` is the project Codex upstream provider the entry runs against (Codex
 * models only). Absent means the Codex global default. Mirrors the server's
 * `ProviderModelConfig`; `wireContractTypeSync` reads both declarations.
 */
export type ProviderModelPublicConfig = {
  codexProviderId?: string;
  env: ProviderModelPublicEnvRow[];
};

/** Which server-process env variables are set, keyed by variable name; carries booleans only so the UI can show envref rows as set or unset. */
export type ModelEnvStatus = Record<string, boolean>;

/** User-supplied fields for creating or editing a custom provider model entry; omit `config` to leave the stored config untouched. */
export type CustomProviderModelInput = {
  model: string;
  id: string;
  /** `codexProviderId` binds a Codex entry to a project provider; omit it to inherit the Codex default. */
  config?: { env: ProviderModelEnvRowInput[]; codexProviderId?: string } | null;
  /** Omit to keep the stored effort declaration; `null` clears it. */
  effort?: CustomProviderModelEffort | null;
};

/** Mutation callbacks a model menu calls to persist custom provider models. */
export type ProviderModelActions = {
  create(provider: LLMProvider, input: CustomProviderModelInput): Promise<void>;
  /**
   * Copies `existing` into a new model. The copy is server-side on purpose: a
   * secret value never leaves the server, so only the stored row can hand it on.
   */
  duplicate(
    provider: LLMProvider,
    existing: ProviderModelOption,
    input: CustomProviderModelInput,
  ): Promise<void>;
  update(
    provider: LLMProvider,
    existing: ProviderModelOption,
    input: CustomProviderModelInput,
  ): Promise<void>;
  remove(provider: LLMProvider, existing: ProviderModelOption): Promise<void>;
};
