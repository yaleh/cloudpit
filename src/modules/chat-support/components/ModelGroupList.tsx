import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight } from "lucide-react";

import type { LLMProvider } from "@/shared/types";
import {
  modelOfferLabel,
  modelRouteLabel,
  type AssistantCatalog,
  type ModelOffer,
} from "@/shared/modelCatalog";
import { readModelProviderId } from "@/shared/utils";
import { Badge, CommandGroup, CommandItem, LLMProviderLogo } from "@/shared/ui";

type ModelGroupListProps = {
  /**
   * One section per assistant, already normalized. A section's stable identity
   * is the assistant (the runtime), never a model or a vendor; its routes are a
   * view inside that section.
   */
  sections: AssistantCatalog[];
  provider: LLMProvider;
  currentModel: string;
  /**
   * Upstream provider id of the active selection, or absent/null for the bare
   * (inherit-the-provider-default) identity. A built-in model is offered once
   * per provider, so those rows share `currentModel` and only this field tells
   * the ticked one from its variants.
   */
  currentModelProviderId?: string | null;
  loading: boolean;
  /** While searching, every branch is shown open and flattened — a hit inside a collapsed route would be invisible. */
  searching: boolean;
  /** The label the bare identity is shown under when a section has several routes. */
  defaultRouteLabel: string;
  /** Receives the clicked row's full identity: the model id plus the upstream route it runs under. */
  onSelect: (provider: LLMProvider, model: string, modelProviderId: string | null) => void;
  loadingLabel: string;
};

const STORAGE_KEY = "model-groups-collapsed";

function readCollapsed(): string[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    const parsed = stored ? JSON.parse(stored) : [];
    return Array.isArray(parsed) ? parsed.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

export default function ModelGroupList({
  sections,
  provider,
  currentModel,
  currentModelProviderId = null,
  loading,
  searching,
  defaultRouteLabel,
  onSelect,
  loadingLabel,
}: ModelGroupListProps) {
  const [collapsedKeys, setCollapsedKeys] = useState<string[]>(readCollapsed);
  const collapsed = useMemo(() => new Set(collapsedKeys), [collapsedKeys]);

  const toggle = useCallback((key: string) => {
    setCollapsedKeys((previous) => (previous.includes(key)
      ? previous.filter((entry) => entry !== key)
      : [...previous, key]));
  }, []);

  // Persisted from an effect, not from the updater: React may run an updater
  // more than once or throw its result away, and only committed state should
  // reach storage.
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(collapsedKeys));
    } catch {
      // A closed branch is a convenience; not being able to remember it is no reason to fail.
    }
  }, [collapsedKeys]);

  const renderOffer = (section: AssistantCatalog, offer: ModelOffer, showBinding: boolean) => {
    const bindingId = offer.binding?.id ?? null;
    const rowLabel = modelOfferLabel(offer, showBinding);
    const isSelected = provider === section.provider
      && currentModel === offer.target.model
      && readModelProviderId(currentModelProviderId) === bindingId;

    return (
      <CommandItem
        key={`${section.key}-${bindingId ?? "default"}-${offer.target.model}`}
        value={[
          section.productLabel,
          section.vendorLabel,
          offer.binding?.label,
          rowLabel,
          offer.target.model,
          offer.option.description ?? "",
        ].filter(Boolean).join(" ")}
        onSelect={() => onSelect(section.provider, offer.target.model, bindingId)}
        className="ml-4 border-l border-border/40 pl-4"
        data-model-value={offer.target.model}
        data-model-provider-id={bindingId ?? undefined}
        data-model-selected={isSelected ? "true" : "false"}
      >
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate">{offer.modelLabel}</span>
            {offer.binding !== null && showBinding && (
              <span className="shrink-0 text-[10px] text-muted-foreground">
                ({offer.binding.label})
              </span>
            )}
            {offer.option.isCustom && (
              <Badge className="h-4 shrink-0 rounded-full px-1.5 text-[8px]">Custom</Badge>
            )}
          </div>
          {offer.modelLabel !== offer.target.model && (
            <div className="truncate font-mono text-[10px] text-muted-foreground">
              {offer.target.model}
            </div>
          )}
        </div>
        {isSelected && <Check className="ml-auto h-4 w-4 shrink-0 text-primary" />}
      </CommandItem>
    );
  }

  return (
    <>
      {sections.map((section, index) => {
        const isCollapsed = collapsed.has(section.key) && !searching;
        const showRoutes = !searching && section.hasMultipleRoutes;
        const showBindingInRow = searching || !section.hasMultipleRoutes;

        return (
          <CommandGroup
            key={section.key}
            className={
              index > 0
                ? "border-t border-border/40 [&_[cmdk-group-heading]]:mt-1 [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider"
                : "[&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider"
            }
            heading={
              <button
                type="button"
                onClick={() => toggle(section.key)}
                className="flex w-full items-center gap-1.5 text-left hover:text-foreground"
                aria-expanded={!isCollapsed}
                data-model-group-key={section.key}
                data-model-group-provider={section.provider}
              >
                {isCollapsed ? (
                  <ChevronRight className="h-3 w-3 shrink-0" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0" />
                )}
                <LLMProviderLogo provider={section.provider} className="h-3.5 w-3.5 shrink-0" />
                {section.productLabel}
                {section.vendorLabel !== null && section.vendorLabel !== section.productLabel && (
                  <span className="text-[10px] font-normal normal-case tracking-normal text-muted-foreground">
                    · {section.vendorLabel}
                  </span>
                )}
                <span className="ml-auto text-[10px] font-normal normal-case tracking-normal text-muted-foreground">
                  {section.offers.length}
                </span>
              </button>
            }
          >
            {section.offers.length === 0 && loading ? (
              <CommandItem disabled className="ml-4 border-l border-border/40 pl-4 text-muted-foreground">
                {loadingLabel}
              </CommandItem>
            ) : null}

            {/*
              A collapsed branch still needs one item: cmdk hides a group whose
              items are all gone, and a vanished heading cannot be clicked open
              again. This row doubles as that click target.
            */}
            {isCollapsed && section.offers.length > 0 ? (
              <CommandItem
                value={`${section.productLabel} show`}
                onSelect={() => toggle(section.key)}
                className="ml-4 border-l border-border/40 pl-4 text-[11px] text-muted-foreground"
              >
                {section.offers.length} hidden — click to show
              </CommandItem>
            ) : null}

            {!isCollapsed && showRoutes && section.routes
              .filter((route) => route.offers.length > 0)
              .map((route) => {
                const routeLabel = modelRouteLabel(route, defaultRouteLabel);
                return (
                  <div
                    key={route.key}
                    role="group"
                    aria-label={routeLabel}
                    data-model-route-key={route.key}
                    data-model-route-label={routeLabel}
                    data-model-route-provider={section.provider}
                  >
                    <div className="ml-4 border-l border-border/40 py-1 pl-4 text-[10px] uppercase tracking-wider text-muted-foreground">
                      {routeLabel}
                    </div>
                    {route.offers.map((offer) => renderOffer(section, offer, false))}
                  </div>
                );
              })}

            {!isCollapsed && !showRoutes
              && section.offers.map((offer) => renderOffer(section, offer, showBindingInRow))}
          </CommandGroup>
        );
      })}
    </>
  );
}
