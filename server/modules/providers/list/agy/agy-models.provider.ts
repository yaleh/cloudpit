import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { IProviderModels } from '@/shared/interfaces.js';
import type {
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/types.js';
import {
  AGY_PREDEFINED_MODELS,
  agyStaticCatalogForRoute,
  resolveAgyStaticModelId,
  type AgyModelRoute,
} from '@/modules/providers/list/agy/host/catalog/agy-builtin-models.js';
import {
  createAgyGatewayCatalogSource,
  type AgyCatalogRefreshReason,
  type AgyGatewayCatalogSource,
} from '@/modules/providers/list/agy/host/catalog/agy-profile-catalog.js';
import {
  buildDefaultProviderCurrentActiveModel,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

/**
 * The measured built-in catalog; the constant lives in the `host/` leaf so the
 * resident host driver can read it without closing the `agy <-> agy/host`
 * directory cycle. Re-exported here because this adapter is its public import
 * site.
 */
export { AGY_PREDEFINED_MODELS };

/** Dependency seams for the discovery read, the clock, and the settings file. */
export type AgyProviderModelsDependencies = {
  /** Runs `agy models` and answers its stdout, or null when the command fails. */
  listModels?: () => Promise<string | null>;
  now?: () => number;
  homeDir?: () => string;
  readTextFile?: (filePath: string) => Promise<string>;
  /**
   * Gateway-profile catalogs. When omitted, one is built from the same home/env
   * this adapter already reads. A criterion that injects only `listModels` (the
   * official-CLI arms) gets no gateway rows unless the fixture home actually
   * carries a gateway profile, so those readings stay the four built-ins.
   */
  gatewayCatalog?: AgyGatewayCatalogSource;
};

/** How long a successfully discovered catalog is reused. */
const CATALOG_TTL_MS = 5 * 60_000;

/** How long a failed discovery is remembered, so a broken CLI is not respawned per read. */
const CATALOG_FAILURE_TTL_MS = 30_000;

type CatalogCache = {
  models: ProviderModelsDefinition;
  expiresAt: number;
  source: 'live' | 'fallback';
};

/**
 * Parses `agy models` stdout into the picker catalog.
 *
 * The header line (`Fetching available models...`) has no tab and is skipped;
 * every other non-empty line is `id<TAB>name`. A line without a tab is not a
 * model and is dropped rather than guessed at.
 */
export function parseAgyModelsOutput(stdout: string): ProviderModelsDefinition | null {
  const options: ProviderModelOption[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }

    const tabIndex = line.indexOf('\t');
    if (tabIndex <= 0) {
      continue;
    }

    const value = line.slice(0, tabIndex).trim();
    const label = line.slice(tabIndex + 1).trim();
    if (!value) {
      continue;
    }
    options.push({ value, label: label || value });
  }

  if (options.length === 0) {
    return null;
  }

  return {
    OPTIONS: options,
    DEFAULT: options[0].value,
  };
}

/**
 * Drops every catalog row whose id or label names a legacy custom-model entry.
 *
 * A projected `agy models` line carries the entry's LABEL as both id and name
 * (`V4.1 Flash<TAB>V4.1 Flash`), which is why the label is part of the filter
 * set. The default is re-resolved to the first surviving row: a default that
 * names a filtered row would be a picker value the resident runtime cannot
 * select.
 */
export function filterCustomModels(
  catalog: ProviderModelsDefinition,
  customIdentifiers: ReadonlySet<string>,
): ProviderModelsDefinition {
  if (customIdentifiers.size === 0) {
    return catalog;
  }
  const options = catalog.OPTIONS.filter(
    (option) => !customIdentifiers.has(option.value) && !customIdentifiers.has(option.label),
  );
  if (options.length === catalog.OPTIONS.length) {
    return catalog;
  }
  const defaultSurvives = options.some((option) => option.value === catalog.DEFAULT);
  return {
    OPTIONS: options,
    // No fallback id when every row was filtered out: an id the route never
    // advertised is exactly what `session/set_model` answers -32602 for.
    DEFAULT: defaultSurvives ? catalog.DEFAULT : (options[0]?.value ?? ''),
  };
}

/**
 * Runs the installed `agy models` and answers its stdout.
 *
 * A missing binary (`error`), a non-zero exit, or a timeout all answer null, so
 * the caller falls back rather than surfacing a spawn error to a picker.
 */
export function runAgyModelsCommand(): Promise<string | null> {
  const result = spawnSync('agy', ['models'], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  if (result.error || result.status !== 0 || typeof result.stdout !== 'string') {
    return Promise.resolve(null);
  }
  return Promise.resolve(result.stdout);
}

/**
 * Provider model adapter for agy.
 *
 * The catalog is read from the installed CLI (5-minute memory cache,
 * single-flight, never persisted) and the measured constant is the offline
 * fallback. `getCurrentActiveModel` reads the model agy records in
 * `~/.gemini/antigravity-cli/settings.json` and maps its display name back to
 * the catalog id.
 *
 * CUSTOM MODELS ARE NOT PART OF THE CATALOG (A decision, 2026-12-08). A PLAIN
 * agy resident ACP server — one that never calls
 * `authenticate({methodId: "gateway"})` — advertises built-in models only and
 * answers `-32602 Unknown model ID` to `session/set_model` for every custom id;
 * only the removed per-run headless path accepted one. agy 1.5.26's native
 * gateway authentication can list and select gateway models on a SEPARATE
 * route (docs/proposals/agy-provider-integration.md §9); the shipping app now
 * resolves that route through a persisted service profile. This catalog still
 * refuses legacy custom-model settings entries because those are not profile
 * offers and cannot be selected safely. A settings.json that still
 * carries `customModelsConfig.customModels` (or a projected `agy models` line
 * for one) therefore contributes NO picker row and can never become the
 * default: the catalog filters those entries out and the active-model read
 * falls back to a built-in. Keeping them here would be a picker option that
 * fails the resident turn it is chosen for.
 */
export class AgyProviderModels implements IProviderModels {
  private readonly listModels: () => Promise<string | null>;

  private readonly now: () => number;

  private readonly homeDir: () => string;

  private readonly readTextFile: (filePath: string) => Promise<string>;

  private readonly gatewayCatalog: AgyGatewayCatalogSource;

  private cached: CatalogCache | null = null;

  private inflight: Promise<ProviderModelsDefinition> | null = null;

  private source: 'live' | 'fallback' = 'fallback';

  /**
   * Whether the most recent `getSupportedModels()` read could offer any model.
   *
   * `catalog-unavailable` is the fail-closed reading: the official route's
   * discovery failed (there is no official static capture) and no configured
   * gateway profile offered a catalog, so the picker must show "catalog
   * unavailable" rather than a fabricated id.
   */
  private availability: 'available' | 'catalog-unavailable' = 'available';

  constructor(dependencies: AgyProviderModelsDependencies = {}) {
    this.listModels = dependencies.listModels ?? runAgyModelsCommand;
    this.now = dependencies.now ?? Date.now;
    this.homeDir = dependencies.homeDir ?? os.homedir;
    this.readTextFile = dependencies.readTextFile ?? ((filePath) => readFile(filePath, 'utf8'));
    this.gatewayCatalog = dependencies.gatewayCatalog ?? createAgyGatewayCatalogSource({
      homeDir: this.homeDir,
      readTextFile: (filePath) => readFileSync(filePath, 'utf8'),
    });
  }

  /** The source the most recent catalog read answered from. */
  lastCatalogSource(): 'live' | 'fallback' {
    return this.source;
  }

  /**
   * Whether the picker has any model it can honestly offer.
   *
   * `catalog-unavailable` means the official route's discovery failed and no
   * gateway profile offered a catalog; the picker renders an empty list rather
   * than serving ids the live session would refuse.
   */
  catalogStatus(): 'available' | 'catalog-unavailable' {
    return this.availability;
  }

  /**
   * The catalog the picker shows: the CLI's own built-in list, with any
   * custom-model entry filtered out, plus one distinct offer block per
   * configured gateway profile.
   *
   * The agy settings file is read on every call (a Settings save projects
   * fields into it and the next read must see the change without waiting out
   * the catalog TTL); its custom entries are the FILTER, never merged options.
   *
   * Gateway rows carry a `binding` naming the profile; the official rows stay
   * binding-less, which is what keeps the default route distinct from every
   * configured service while two profiles advertising the same model id remain
   * two offers. A profile whose catalog cannot be discovered contributes no
   * row at all — a freeform/guessed gateway model is never offered.
   *
   * THE STATIC FALLBACK IS ROUTE-SCOPED. The measured table's provenance is the
   * GATEWAY route; the official OAuth route has no capture, so when `agy models`
   * fails there is no official row to serve. The picker therefore answers only
   * the gateway profiles' live offers — and, when there are none either, an
   * EMPTY catalog with `catalogStatus() === 'catalog-unavailable'`. It never
   * lends the gateway ids to the official route, which is the defect
   * `agy-route-aware-model-fallback` fixes.
   */
  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    const base = await this.baseCatalog();
    const customIds = await this.readCustomModelIds();
    const official = filterCustomModels(base, customIds);
    const gatewayOptions = await this.gatewayCatalog.listGatewayModelOptions();
    const options = [...official.OPTIONS, ...gatewayOptions];
    if (options.length === 0) {
      this.availability = 'catalog-unavailable';
      console.warn(
        '[agy] model catalog unavailable: official discovery failed and no gateway '
          + 'profile offered a catalog; the picker serves no model rather than an unverified id',
      );
      return { OPTIONS: [], DEFAULT: '' };
    }
    this.availability = 'available';
    return {
      OPTIONS: options,
      DEFAULT: official.DEFAULT || (gatewayOptions[0]?.value ?? ''),
    };
  }

  async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
    // The active-model read stays on the OFFICIAL catalog: agy's own
    // settings.json records one display name with no profile attached, so
    // mapping it across gateway catalogs would guess a service. The session's
    // persisted profile binding is what resolves a gateway selection.
    const base = await this.baseCatalog();
    const catalog = filterCustomModels(base, await this.readCustomModelIds());
    try {
      const settings = await this.readAgySettings();
      if (settings === null) {
        return buildDefaultProviderCurrentActiveModel(catalog);
      }
      const recorded = readOptionalString(settings.model)
        ?? readOptionalString(settings.modelName);
      if (!recorded) {
        return buildDefaultProviderCurrentActiveModel(catalog);
      }

      // agy records the human-readable name in settings.json; older builds may
      // record the id. Accept either by matching the label first, then the id.
      const byLabel = catalog.OPTIONS.find((option) => option.label === recorded);
      if (byLabel) {
        return { model: byLabel.value };
      }
      const byValue = catalog.OPTIONS.find((option) => option.value === recorded);
      // A legacy custom-model id/URL has no catalog row; the resident runtime
      // cannot select it, so the active model reads as the built-in default
      // rather than a value that would fail the next turn.
      return { model: byValue ? byValue.value : catalog.DEFAULT };
    } catch {
      return buildDefaultProviderCurrentActiveModel(catalog);
    }
  }

  /**
   * The built-in model id a resident turn may select: the requested id when the
   * current catalog advertises it, else the catalog default — or null when the
   * route has no verified static table.
   *
   * Synchronous on purpose: the resident host driver reads this before writing
   * `session/set_model`, and a custom/legacy id must become a warning-and-default
   * instead of an ACP `Unknown model ID` failing the turn. The cache is read
   * without triggering discovery. An unread/empty catalog answers from the
   * route-scoped static table: the gateway route normalizes onto
   * `gemini-4-hydrogen`, the official route answers null (fail closed) because
   * its ids were measured on the other route and `session/set_model` refuses
   * them. A null answer means "keep the session's current model".
   */
  resolveBuiltinModelId(
    requested: string,
    route: AgyModelRoute = 'official',
  ): string | null {
    const catalog = this.cached?.models;
    if (catalog === undefined) {
      return resolveAgyStaticModelId(requested, route);
    }
    if (catalog.OPTIONS.length === 0) {
      // The discovery-failure / empty catalog is the official-route fail-closed
      // state; there is no id this route can verify.
      return null;
    }
    return catalog.OPTIONS.some((option) => option.value === requested)
      ? requested
      : catalog.DEFAULT;
  }

  /** Whether `requested` is a built-in id the current catalog advertises. */
  isBuiltinModelId(requested: string, route: AgyModelRoute = 'official'): boolean {
    const catalog = this.cached?.models ?? agyStaticCatalogForRoute(route);
    return catalog.OPTIONS.some((option) => option.value === requested);
  }

  /**
   * Drops one gateway profile's cached catalog so the next picker read
   * rediscovers it.
   *
   * Wired to the turn-time guard: when the live ACP session does not advertise
   * the requested id, the picker must stop serving the stale list without
   * waiting out the five-minute TTL. A null/blank profile (the implicit Google
   * Official route) has no per-profile cache to drop, so it is a no-op.
   */
  invalidateProfileCatalog(
    profileId: string | null | undefined,
    reason: AgyCatalogRefreshReason = 'unknown-model',
  ): void {
    const id = typeof profileId === 'string' ? profileId.trim() : '';
    if (id === '') {
      return;
    }
    this.gatewayCatalog.invalidateProfileCatalog(id, reason);
  }

  /**
   * Awaits a fresh discovery for one gateway profile (or every configured
   * profile when `profileId` is omitted) and updates the cache, so the models
   * route can answer the just-discovered list. Per-profile isolation lives in
   * the catalog source: refreshing one profile never drops another's catalog.
   */
  async refreshProfileCatalog(
    profileId?: string | null,
    reason: AgyCatalogRefreshReason = 'user-refresh',
  ): Promise<void> {
    const id = typeof profileId === 'string' ? profileId.trim() : '';
    await this.gatewayCatalog.refreshProfileCatalog(id === '' ? undefined : id, reason);
  }

  /** The CLI-discovered catalog (or the measured fallback), cached for `CATALOG_TTL_MS`. */
  private async baseCatalog(): Promise<ProviderModelsDefinition> {    if (this.cached && this.now() < this.cached.expiresAt) {
      this.source = this.cached.source;
      return this.cached.models;
    }

    if (this.inflight) {
      return this.inflight;
    }

    this.inflight = this.discover();
    try {
      return await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  private async readAgySettings(): Promise<Record<string, unknown> | null> {
    try {
      const settingsPath = path.join(
        this.homeDir(),
        '.gemini',
        'antigravity-cli',
        'settings.json',
      );
      return readObjectRecord(JSON.parse(await this.readTextFile(settingsPath)));
    } catch {
      return null;
    }
  }

  /**
   * The identifiers a legacy custom-model configuration uses: the
   * `customModelsConfig.customModels` map keys, their `modelName` URLs, their
   * labels (an `agy models` line after projection carries the label as both id
   * and name), and the top-level `modelName`/`model` when it names a custom
   * entry.
   *
   * Read as a filter set only. A parse failure answers the empty set, which is
   * exactly the "nothing to filter" behaviour of a settings file that has no
   * custom models.
   */
  private async readCustomModelIds(): Promise<Set<string>> {
    const identifiers = new Set<string>();
    const settings = await this.readAgySettings();
    if (settings === null) {
      return identifiers;
    }
    const config = readObjectRecord(settings.customModelsConfig);
    const entries = readObjectRecord(config?.customModels);
    if (entries === null) {
      return identifiers;
    }
    for (const [key, rawEntry] of Object.entries(entries)) {
      identifiers.add(key);
      const entry = readObjectRecord(rawEntry);
      if (entry === null) {
        continue;
      }
      const modelName = readOptionalString(entry.modelName);
      if (modelName !== undefined) {
        identifiers.add(modelName);
      }
      const label = readOptionalString(entry.label);
      if (label !== undefined) {
        identifiers.add(label);
      }
    }
    const selected = readOptionalString(settings.modelName)
      ?? readOptionalString(settings.model);
    if (selected !== undefined && entries[selected] !== undefined) {
      identifiers.add(selected);
    }
    return identifiers;
  }

  private async discover(): Promise<ProviderModelsDefinition> {
    let stdout: string | null = null;
    try {
      stdout = await this.listModels();
    } catch {
      stdout = null;
    }

    const discovered = stdout ? parseAgyModelsOutput(stdout) : null;
    if (!discovered) {
      // The static table's provenance is the GATEWAY route, so it is never the
      // official route's fallback: that route answers an empty catalog (and
      // `catalogStatus()` reports `catalog-unavailable`) rather than lending out
      // ids its `session/set_model` refuses with -32602.
      const fallback = agyStaticCatalogForRoute('official');
      this.source = 'fallback';
      this.cached = {
        models: fallback,
        expiresAt: this.now() + CATALOG_FAILURE_TTL_MS,
        source: 'fallback',
      };
      return fallback;
    }

    this.source = 'live';
    this.cached = {
      models: discovered,
      expiresAt: this.now() + CATALOG_TTL_MS,
      source: 'live',
    };
    return discovered;
  }
}
