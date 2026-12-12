import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';

import type { LLMProvider, ProviderModelOption } from '@/shared/types';
import { DEFAULT_EFFORT_VALUE, PROVIDER_DESCRIPTORS } from '@/shared/constants';
import {
  modelOfferLabel,
  modelRouteLabel,
  normalizeModelRoutes,
  type ModelOffer,
} from '@/shared/modelCatalog';
import { readModelProviderId } from '@/shared/utils';
import { useComposerMenuAnchor } from '@/modules/chat-composer/hooks/menus';
import {
  ComposerMenuHeading,
  ComposerMenuItem,
  ComposerMenuSeparator,
  ComposerMenuSurface,
} from '@/modules/chat-composer/composer/menus/ComposerMenuPrimitives';

type EffortOption = NonNullable<ProviderModelOption['effort']>['values'][number];

/** agy's implicit profile: a row with no binding id runs Google Official. */
const OFFICIAL_AGY_PROFILE_ID = 'google-official';

type ComposerModelMenuProps = {
  effort: string;
  /** Effort values the active provider/model actually accepts; empty hides the section. */
  effortOptions: EffortOption[];
  onSelectEffort: (effort: string) => void;
  /**
   * The assistant whose catalog these rows belong to; fixes the route keys and
   * the LaunchTarget. Optional for stand-alone renders; the fallback never names
   * a visible identity in this menu.
   */
  provider?: LLMProvider;
  model: string;
  /**
   * Upstream provider id of the active selection, or absent/null for the bare
   * (inherit-the-provider-default) identity. Optional so a host that predates
   * provider-bound catalogs keeps working unchanged.
   */
  modelProviderId?: string | null;
  /** Model catalog for the active provider; empty hides the section. */
  modelOptions: ProviderModelOption[];
  /** Receives the clicked row's full identity, not just the model id. */
  onSelectModel: (model: string, modelProviderId?: string | null) => void;
  modelsLoading: boolean;
  /**
   * Forces the provider catalog to rediscover; the cold-start entry's action.
   * Absent on stand-alone renders, which then draw no entry.
   */
  onRefreshCatalog?: () => void;
  /**
   * Fired each time the popover opens. The host wires a bounded, deduplicated
   * runtime-catalog re-read here, so a picker that mounted before the session
   * reported is repaired by the act of opening it.
   */
  onOpen?: () => void;
};

/**
 * Rendered by chat's ChatComposer as the popover for choosing the active
 * provider's model and reasoning effort for the next turn.
 */
function ComposerModelMenu({
  effort,
  effortOptions,
  onSelectEffort,
  provider = 'claude',
  model,
  modelProviderId = null,
  modelOptions,
  onSelectModel,
  modelsLoading,
  onRefreshCatalog,
  onOpen,
}: ComposerModelMenuProps) {
  const { t } = useTranslation('chat');
  const [isOpen, setIsOpen] = useState(false);
  const [isModelSectionOpen, setIsModelSectionOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close);

  // The model list starts collapsed every time the menu opens, the way Codex
  // shows reasoning first and keeps the longer model list one click away.
  useEffect(() => {
    if (!isOpen) {
      setIsModelSectionOpen(false);
    }
  }, [isOpen]);

  const defaultEffortLabel = t('composer.effortDefault', { defaultValue: 'Default' });
  const defaultRouteLabel = t('providerSelection.defaultRoute', { defaultValue: 'Default route' });
  const resolvedEffortOptions = useMemo<EffortOption[]>(
    () => (effortOptions.length > 0 ? [{ value: DEFAULT_EFFORT_VALUE }, ...effortOptions] : []),
    [effortOptions],
  );
  const effortLabel = effort === DEFAULT_EFFORT_VALUE ? defaultEffortLabel : effort;

  const routes = useMemo(
    () => normalizeModelRoutes(modelOptions, provider),
    [modelOptions, provider],
  );
  const offers = useMemo(() => routes.flatMap((route) => route.offers), [routes]);
  const visibleRoutes = useMemo(
    () => routes.filter((route) => route.offers.length > 0),
    [routes],
  );
  const hasMultipleRoutes = visibleRoutes.length > 1;
  const selectedProviderId = readModelProviderId(modelProviderId);
  // A runtime-catalog provider only has its single measured fallback row until
  // the session answers `session/new`/`session/load`; the entry below says so
  // instead of letting one row read as the whole catalog.
  const catalogAwaitsSession = PROVIDER_DESCRIPTORS[provider]?.refreshCatalogOnSessionReady === true;

  /*
   * Rows whose runtime name is byte-identical (CodeBuddy advertises both
   * `hy4flash` and `hy4flash-free` as "Hy4 flash") must still be tellable
   * apart. The catalog's own `description` — the credits tier — is the honest
   * differentiator; the model id is the fallback when it is absent or shared.
   * Only rows in the SAME route can be ambiguous: a route heading already tells
   * two routes' identical names apart. This is display-only: `option.value`
   * stays the advertised id the runtime and `session/set_model` receive.
   */
  const disambiguatedLabels = useMemo(() => {
    const routeKey = (offer: ModelOffer): string => offer.binding?.id ?? '';
    const baseLabel = new Map<string, string>();
    const groupCounts = new Map<string, number>();
    for (const offer of offers) {
      const label = modelOfferLabel(offer, !hasMultipleRoutes);
      baseLabel.set(`${routeKey(offer)}\u0000${offer.target.model}`, label);
      const group = `${routeKey(offer)}\u0000${label}`;
      groupCounts.set(group, (groupCounts.get(group) ?? 0) + 1);
    }
    for (const offer of offers) {
      const identity = `${routeKey(offer)}\u0000${offer.target.model}`;
      const label = baseLabel.get(identity) ?? '';
      if ((groupCounts.get(`${routeKey(offer)}\u0000${label}`) ?? 0) < 2) {
        continue;
      }
      const description = offer.option.description?.trim();
      const sharedDescription = description
        ? offers.filter((other) => routeKey(other) === routeKey(offer)
          && (other.option.description?.trim() ?? '') === description).length
        : 0;
      const suffix = description && sharedDescription === 1 ? description : offer.target.model;
      baseLabel.set(identity, `${label} (${suffix})`);
    }
    return baseLabel;
  }, [hasMultipleRoutes, offers]);

  const labelForOffer = useCallback(
    (offer: ModelOffer): string =>
      disambiguatedLabels.get(`${offer.binding?.id ?? ''}\u0000${offer.target.model}`)
      ?? modelOfferLabel(offer, !hasMultipleRoutes),
    [disambiguatedLabels, hasMultipleRoutes],
  );

  /**
   * Whether the active selection is this offer. Both halves have to match: the
   * bare row and its route variants share `model`, so comparing the model id
   * alone would tick every variant of the active model at once.
   */
  const isSelectedOffer = useCallback(
    (offer: ModelOffer) => (
      offer.target.model === model && (offer.binding?.id ?? null) === selectedProviderId
    ),
    [model, selectedProviderId],
  );
  const selectedOffer = useMemo(
    () => offers.find(isSelectedOffer) ?? null,
    [isSelectedOffer, offers],
  );
  // The catalog may not carry the active identity yet (still loading, or a
  // session bound to a provider that was just deleted); the composition is then
  // taken from the selection itself rather than from a row that is not there.
  const modelLabel = selectedOffer
    ? modelOfferLabel(selectedOffer, true)
    : (selectedProviderId === null ? model : `${model} (${selectedProviderId})`);

  const hasEffortSection = resolvedEffortOptions.length > 0;
  const hasModelSection = modelOptions.length > 0 || modelsLoading;
  if (!hasEffortSection && !hasModelSection) {
    return null;
  }

  const triggerLabel = hasModelSection ? modelLabel : effortLabel;
  const ariaLabel = t('composer.modelMenu', {
    defaultValue: 'Select model and reasoning effort',
  });

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          updateAnchor();
          if (!isOpen) {
            // Opening is the trigger; the controller bounds and dedupes it.
            onOpen?.();
          }
          setIsOpen(!isOpen);
        }}
        className="flex h-8 max-w-20 shrink-0 items-center gap-1 rounded-lg border border-border/60 bg-muted/40 px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted sm:max-w-56"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={ariaLabel}
        title={ariaLabel}
      >
        <span className="truncate">{triggerLabel}</span>
        {hasModelSection && hasEffortSection && effort !== DEFAULT_EFFORT_VALUE && (
          <span className="hidden shrink-0 capitalize text-muted-foreground sm:inline">· {effortLabel}</span>
        )}
      </button>

      {isOpen && anchor && createPortal(
        <ComposerMenuSurface anchor={anchor} menuRef={menuRef} ariaLabel={ariaLabel}>
          {hasEffortSection && (
            <>
              <ComposerMenuHeading>
                {t('composer.reasoning', { defaultValue: 'Reasoning' })}
              </ComposerMenuHeading>
              {resolvedEffortOptions.map((option) => (
                <ComposerMenuItem
                  key={option.value}
                  label={option.value === DEFAULT_EFFORT_VALUE ? defaultEffortLabel : option.value}
                  description={option.description}
                  isSelected={option.value === effort}
                  onSelect={() => {
                    onSelectEffort(option.value);
                    setIsOpen(false);
                  }}
                  className="capitalize"
                />
              ))}
            </>
          )}

          {hasModelSection && (
            <>
              {hasEffortSection && <ComposerMenuSeparator />}
              <ComposerMenuItem
                role="menuitem"
                label={modelLabel}
                isSelected={false}
                onSelect={() => setIsModelSectionOpen((current) => !current)}
                trailing={
                  isModelSectionOpen
                    ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                    : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                }
                className="text-muted-foreground"
              />

              {/*
                The picker has only the provider's one measured fallback row
                because the live session has not reported its catalog yet. Say
                so, and give the refresh entry right here: a single row must not
                read as "these are all the models". The row disappears once the
                catalog is merged (or the provider does not use a runtime
                catalog), so it cannot linger as stale copy.
              */}
              {catalogAwaitsSession && !modelsLoading && modelOptions.length <= 1 && onRefreshCatalog && (
                <button
                  type="button"
                  data-testid="model-catalog-awaiting-session"
                  onClick={() => onRefreshCatalog()}
                  className="mx-1 flex w-[calc(100%-0.5rem)] items-start gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted"
                >
                  <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {t('composer.catalogAwaitingSession', {
                      defaultValue: 'Model list waiting for the session',
                    })}
                    {' · '}
                    <span className="font-medium text-foreground">
                      {t('composer.catalogAwaitingSessionRefresh', { defaultValue: 'Refresh' })}
                    </span>
                  </span>
                </button>
              )}

              {isModelSectionOpen && (
                <>
                  <ComposerMenuHeading>
                    {t('composer.model', { defaultValue: 'Model' })}
                  </ComposerMenuHeading>
                  {modelOptions.length === 0 && modelsLoading && (
                    <p className="px-2.5 py-1.5 text-sm text-muted-foreground">
                      {t('composer.loadingModels', { defaultValue: 'Loading models…' })}
                    </p>
                  )}
                  {/*
                    The assistant is already fixed by the open session, so this
                    menu shows its routes only: the default route and each
                    registered upstream provider. A route heading is drawn only
                    when there is more than one, because a single route needs no
                    second level. Model is always a row, never a group.
                  */}
                  {visibleRoutes.map((route, routeIndex) => {
                    const routeLabel = modelRouteLabel(route, defaultRouteLabel);
                    return (
                      <div key={route.key} role="group" aria-label={routeLabel}>
                        {routeIndex > 0 && <ComposerMenuSeparator />}
                        {hasMultipleRoutes && (
                          <div data-composer-route-heading={route.key}>
                            <ComposerMenuHeading>{routeLabel}</ComposerMenuHeading>
                          </div>
                        )}
                        {route.offers.map((offer) => {
                          // An agy row whose binding id differs from the session's
                          // profile would open a different endpoint/account. The
                          // click is still handed up unchanged; the state layer
                          // turns it into the explicit rebind confirmation, and
                          // this marker is what lets the row say so beforehand.
                          const changesServiceProfile = provider === 'agy'
                            && (offer.binding?.id ?? OFFICIAL_AGY_PROFILE_ID)
                              !== (selectedProviderId ?? OFFICIAL_AGY_PROFILE_ID);
                          return (
                            <div
                              key={`${offer.target.model}::${offer.binding?.id ?? ''}`}
                              data-service-profile-change={changesServiceProfile ? 'true' : undefined}
                            >
                              <ComposerMenuItem
                                label={labelForOffer(offer)}
                                isSelected={isSelectedOffer(offer)}
                                onSelect={() => {
                                  onSelectModel(offer.target.model, offer.binding?.id ?? null);
                                  setIsOpen(false);
                                }}
                              />
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </>
              )}
            </>
          )}
        </ComposerMenuSurface>,
        document.body,
      )}
    </>
  );
}

/** Memoized: the composer re-renders on every keystroke and none of this menu's props change while typing. */
export default memo(ComposerModelMenu);
