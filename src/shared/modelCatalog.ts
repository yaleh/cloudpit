import { PROVIDER_DESCRIPTORS, PROVIDER_ORDER } from '@/shared/constants';
import type {
  LLMProvider,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/types';
import {
  modelOptionDisplayName,
  readModelOptionProviderId,
  readModelProviderId,
} from '@/shared/utils';

/**
 * The identity a picker row stands for: the assistant, the model id its runtime
 * accepts, and the upstream route that will run it (`null` = the assistant's
 * default route).
 *
 * This is the value the UI selects, persists and sends. Two catalog rows may
 * share `model` and differ only by `bindingId`, so neither half alone names a
 * row.
 */
export type LaunchTarget = {
  provider: LLMProvider;
  model: string;
  bindingId: string | null;
};

/** One upstream execution route, with the label a person reads. */
export type ModelBinding = {
  id: string;
  label: string;
  isDefault?: boolean;
};

/** One selectable catalog row, normalized once for every surface that renders it. */
export type ModelOffer = {
  target: LaunchTarget;
  option: ProviderModelOption;
  /** The model's own name, without the server's ` · provider` display suffix. */
  modelLabel: string;
  binding: ModelBinding | null;
};

/**
 * One route's offers, kept in catalog order.
 *
 * A route is a view over the catalog, never a grouping key derived from how many
 * rows happen to carry a binding: the default route exists even when the catalog
 * is empty, so a failed provider read cannot re-shape the taxonomy.
 */
export type ModelRoute = {
  key: string;
  binding: ModelBinding | null;
  offers: ModelOffer[];
};

/** One assistant section: the stable top-level axis the picker asks the user to choose. */
export type AssistantCatalog = {
  key: LLMProvider;
  provider: LLMProvider;
  productLabel: string;
  vendorLabel: string | null;
  routes: ModelRoute[];
  offers: ModelOffer[];
  hasMultipleRoutes: boolean;
};

const EMPTY_DEFINITION: ProviderModelsDefinition = { OPTIONS: [], DEFAULT: '' };

/**
 * Reads one row's upstream route, adapting the pre-`binding` wire once.
 *
 * `binding` is the normalized field the server publishes now. `modelProviderId`
 * (and a custom entry's `config.codexProviderId`) is the legacy encoding of the
 * same fact; it is read here, and only here, so no renderer parses labels or
 * infers a route from a provider id.
 */
function readOptionBinding(option: ProviderModelOption): ModelBinding | null {
  const published = option.binding;
  if (published && typeof published.id === 'string' && published.id.trim()) {
    const id = published.id.trim();
    return {
      id,
      label: readModelProviderId(published.label) ?? id,
      ...(published.isDefault === true ? { isDefault: true } : {}),
    };
  }

  const legacyId = readModelOptionProviderId(option);
  return legacyId === null ? null : { id: legacyId, label: legacyId };
}

/** The route key a model resolve/render uses; stable across catalog reads. */
export function modelRouteKey(provider: LLMProvider, bindingId: string | null): string {
  return `${provider}:route:${bindingId ?? 'default'}`;
}

/**
 * Normalizes catalog rows into offers, one per `(model, binding)` identity.
 *
 * Duplicate rows for the same identity collapse to the first, exactly as the
 * server's merge does. Order is the catalog's: the server already puts bare rows
 * first, then provider variants.
 */
export function normalizeModelOffers(
  options: ProviderModelOption[],
  provider: LLMProvider,
): ModelOffer[] {
  const seen = new Set<string>();
  const offers: ModelOffer[] = [];

  for (const option of options) {
    const binding = readOptionBinding(option);
    const bindingId = binding?.id ?? null;
    const identity = `${option.value}\u0000${bindingId ?? ''}`;
    if (seen.has(identity)) {
      continue;
    }
    seen.add(identity);
    offers.push({
      target: { provider, model: option.value, bindingId },
      option,
      modelLabel: modelOptionDisplayName(option, bindingId),
      binding,
    });
  }

  return offers;
}

/**
 * Groups offers by route: the default route first, then each binding in first
 * appearance order. The default route is always present, empty or not.
 */
export function normalizeModelRoutes(
  options: ProviderModelOption[],
  provider: LLMProvider,
): ModelRoute[] {
  const offers = normalizeModelOffers(options, provider);
  const routes = new Map<string, ModelRoute>();

  const defaultRoute: ModelRoute = {
    key: modelRouteKey(provider, null),
    binding: null,
    offers: [],
  };
  routes.set(defaultRoute.key, defaultRoute);

  for (const offer of offers) {
    const binding = offer.binding;
    const key = modelRouteKey(provider, binding?.id ?? null);
    let route = routes.get(key);
    if (!route) {
      route = { key, binding, offers: [] };
      routes.set(key, route);
    }
    route.offers.push(offer);
  }

  return [...routes.values()];
}

/** Reads the assistant's product/vendor labels, preferring what the server published. */
function readAssistantIdentity(
  provider: LLMProvider,
  definition: ProviderModelsDefinition | undefined,
): { productLabel: string; vendorLabel: string | null } {
  const published = definition?.ASSISTANT;
  if (published && published.id === provider && readModelProviderId(published.productLabel)) {
    return {
      productLabel: readModelProviderId(published.productLabel) as string,
      vendorLabel: readModelProviderId(published.vendorLabel),
    };
  }

  const descriptor = PROVIDER_DESCRIPTORS[provider];
  return {
    productLabel: descriptor?.displayName ?? provider,
    vendorLabel: readModelProviderId(descriptor?.vendorLabel),
  };
}

/**
 * Normalizes one provider's catalog into its assistant section.
 *
 * `undefined`/`null` is a legitimate answer (a provider whose catalog is still
 * loading, or whose read failed): it yields the SAME assistant section with zero
 * offers, never a different shape.
 */
export function normalizeAssistantCatalog(
  provider: LLMProvider,
  definition: ProviderModelsDefinition | undefined | null,
): AssistantCatalog {
  const catalog = definition ?? EMPTY_DEFINITION;
  const identity = readAssistantIdentity(provider, definition ?? undefined);
  const routes = normalizeModelRoutes(catalog.OPTIONS, provider);
  const offers = routes.flatMap((route) => route.offers);

  return {
    key: provider,
    provider,
    productLabel: identity.productLabel,
    vendorLabel: identity.vendorLabel,
    routes,
    offers,
    // Only routes that actually carry offers count: a bound-only catalog must
    // not grow a heading for the empty default route.
    hasMultipleRoutes: routes.filter((route) => route.offers.length > 0).length > 1,
  };
}

/**
 * The picker's sections, in assistant order.
 *
 * Every known assistant gets a section, including one whose catalog is absent;
 * that is what keeps the taxonomy stable while catalogs load or a provider's
 * model read fails.
 */
export function buildAssistantCatalogs(
  catalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>,
): AssistantCatalog[] {
  return PROVIDER_ORDER.map((provider) => normalizeAssistantCatalog(provider, catalog[provider]));
}

/** The label a route is shown under; `defaultRouteLabel` names the bare identity. */
export function modelRouteLabel(route: ModelRoute, defaultRouteLabel: string): string {
  return route.binding?.label ?? defaultRouteLabel;
}

/**
 * One row's visible label.
 *
 * Inside a visible route section the heading already names the route, so the
 * suffix is suppressed; when the list is flattened by search (or has a single
 * route and therefore no heading), the binding is spelled beside the model so
 * two rows sharing a model id stay distinguishable.
 */
export function modelOfferLabel(offer: ModelOffer, showBinding: boolean): string {
  return offer.binding !== null && showBinding
    ? `${offer.modelLabel} (${offer.binding.label})`
    : offer.modelLabel;
}
