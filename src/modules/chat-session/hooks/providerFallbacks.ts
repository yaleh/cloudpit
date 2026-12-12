import type { LLMProvider, ProviderModelOption } from '@/shared/types';

/**
 * The first-paint model/effort mirrors the composer uses before the backend
 * model catalog and capability matrix have loaded.
 *
 * The backend is the source of truth; these tables exist so the composer
 * renders sensibly on first paint and when a catalog request fails, and so a
 * stored model/effort selection is not reset during hydration. They live beside
 * `useChatProviderState` (rather than inside it) so the hook stays under the
 * oversize ratchet's frozen reading — the ratchet only falls, and a provider
 * addition must not raise it.
 */
export const FALLBACK_PROVIDER_EFFORT_VALUES: Partial<Record<LLMProvider, readonly string[]>> = {
  // Superset used only before the model catalog loads; `ultracode` belongs to the
  // xhigh-capable models alone, but listing it here keeps a stored ultracode
  // selection from being reset during catalog hydration.
  claude: ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
  // Superset used only before the model catalog loads. Per-model metadata
  // narrows this once available; including the GPT-6.2 tiers here prevents a
  // valid Max/Ultra selection from being reset during catalog hydration.
  codex: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  opencode: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
  // The measured `reasoning_effort` select values (proposal §3.1); listed before
  // the runtime catalog loads so a stored effort survives hydration.
  dsh: ['off', 'low', 'high', 'max'],
};

export const toProviderEffortOptions = (
  values: readonly string[],
): NonNullable<ProviderModelOption['effort']>['values'] => values.map((value) => ({ value }));

export const FALLBACK_DEFAULT_MODEL: Record<LLMProvider, string> = {
  claude: 'default',
  cursor: 'gpt-5.3-codex',
  codex: 'gpt-6.2-sol',
  opencode: 'anthropic/claude-sonnet-4-5',
  // NO first-paint id for agy. The server's static table (server/modules/providers/list/agy/host/
  // agy-builtin-models.ts) is GATEWAY-route scoped, and the official OAuth route answers its ids with
  // `-32602 Unknown model ID`. Until the live catalog names a model — and with it, the route the
  // selection runs under — the composer must not carry an unverified id into a session-creation or
  // turn request. The catalog reconciliation (`pickStoredOrCurrent`) fills this in from
  // `catalog.DEFAULT` as soon as the picker's model list arrives; until then an empty model means
  // "keep the session's current model".
  agy: '',
  // The measured `session/new` currentModelId (proposal §2.2).
  codebuddy: 'hy4std',
  // The pinned ACP profile's model (proposal §4: `deepseek-v4-flash`).
  dsh: 'deepseek-v4-flash',
};
