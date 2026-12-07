import { spawnSync } from 'node:child_process';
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
  buildDefaultProviderCurrentActiveModel,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

/**
 * The model catalog measured from `agy models` on agy 1.5.25
 * (`docs/proposals/agy-provider-integration.md` §1).
 *
 * `agy models` prints `Fetching available models...` and then one
 * `modelId<TAB>displayName` per model. The four entries below are that reading,
 * and they are the FALLBACK: the adapter asks the installed CLI first and only
 * answers this constant when the command is missing, times out, or comes back
 * empty. A different account tier returns a different list, which is why the
 * CLI is the source.
 */
export const AGY_PREDEFINED_MODELS: ProviderModelsDefinition = {
  OPTIONS: [
    { value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
    { value: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
    { value: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
    { value: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
  ],
  DEFAULT: 'gemini-4-hydrogen-high',
};

/** Dependency seams for the discovery read, the clock, and the settings file. */
export type AgyProviderModelsDependencies = {
  /** Runs `agy models` and answers its stdout, or null when the command fails. */
  listModels?: () => Promise<string | null>;
  now?: () => number;
  homeDir?: () => string;
  readTextFile?: (filePath: string) => Promise<string>;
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
 */
export class AgyProviderModels implements IProviderModels {
  private readonly listModels: () => Promise<string | null>;

  private readonly now: () => number;

  private readonly homeDir: () => string;

  private readonly readTextFile: (filePath: string) => Promise<string>;

  private cached: CatalogCache | null = null;

  private inflight: Promise<ProviderModelsDefinition> | null = null;

  private source: 'live' | 'fallback' = 'fallback';

  constructor(dependencies: AgyProviderModelsDependencies = {}) {
    this.listModels = dependencies.listModels ?? runAgyModelsCommand;
    this.now = dependencies.now ?? Date.now;
    this.homeDir = dependencies.homeDir ?? os.homedir;
    this.readTextFile = dependencies.readTextFile ?? ((filePath) => readFile(filePath, 'utf8'));
  }

  /** The source the most recent catalog read answered from. */
  lastCatalogSource(): 'live' | 'fallback' {
    return this.source;
  }

  /**
   * The catalog the picker shows: the CLI's own list plus the custom models declared in
   * agy's `settings.json` (`customModelsConfig.customModels`).
   *
   * CUSTOM MODELS ARE READ ON EVERY CALL, not cached with the CLI list: a Settings save
   * projects them into that file and the next picker read must see them without waiting out
   * the five-minute catalog TTL. Each entry is keyed by its customModels id (the value agy
   * accepts in `session/set_model`), labelled by its `label` (or the id), and the file's own
   * `modelName` marks the default.
   */
  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    const base = await this.baseCatalog();
    const custom = await this.readCustomModels();
    return custom ?? base;
  }

  async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
    const catalog = await this.getSupportedModels();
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
      return { model: byValue ? byValue.value : catalog.DEFAULT };
    } catch {
      return buildDefaultProviderCurrentActiveModel(catalog);
    }
  }

  /** The CLI-discovered catalog (or the measured fallback), cached for `CATALOG_TTL_MS`. */
  private async baseCatalog(): Promise<ProviderModelsDefinition> {
    if (this.cached && this.now() < this.cached.expiresAt) {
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

  /** The CLI catalog merged with agy's custom models; null when there are none to merge. */
  private async readCustomModels(): Promise<ProviderModelsDefinition | null> {
    const settings = await this.readAgySettings();
    if (settings === null) {
      return null;
    }
    const config = readObjectRecord(settings.customModelsConfig);
    const entries = readObjectRecord(config?.customModels);
    if (entries === null) {
      return null;
    }
    const selected = readOptionalString(settings.modelName)
      ?? readOptionalString(settings.model);
    const custom = new Map<string, ProviderModelOption>();
    for (const [key, rawEntry] of Object.entries(entries)) {
      const entry = readObjectRecord(rawEntry);
      if (entry === null || !readOptionalString(entry.modelName)) {
        continue;
      }
      custom.set(key, { value: key, label: readOptionalString(entry.label) ?? key });
    }
    if (custom.size === 0 && selected === undefined) {
      return null;
    }

    // Start from a fresh CLI catalog so the merge never mutates the cached reading.
    const base = this.cached?.models ?? AGY_PREDEFINED_MODELS;
    const options = [...base.OPTIONS];
    let defaultModel = base.DEFAULT;
    let selectedIsCustomEntry = false;
    for (const [key, option] of custom) {
      if (!options.some((candidate) => candidate.value === key)) {
        options.push(option);
      }
      if (selected !== undefined) {
        const entry = readObjectRecord(entries[key]);
        const entryUrl = entry === null ? null : readOptionalString(entry.modelName);
        if (selected === key || selected === option.label || selected === entryUrl) {
          defaultModel = key;
          selectedIsCustomEntry = true;
        }
      }
    }
    // A top-level model URL that is not declared as a custom entry is still the selected
    // model agy dials; surface it so the picker can render the active choice.
    if (
      !selectedIsCustomEntry
      && selected !== undefined
      && !options.some((option) => option.value === selected || option.label === selected)
      && (selected.includes(':') || selected.includes('/'))
    ) {
      options.push({ value: selected, label: selected });
      defaultModel = selected;
    }
    return { OPTIONS: options, DEFAULT: defaultModel };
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
      this.source = 'fallback';
      this.cached = {
        models: AGY_PREDEFINED_MODELS,
        expiresAt: this.now() + CATALOG_FAILURE_TTL_MS,
        source: 'fallback',
      };
      return AGY_PREDEFINED_MODELS;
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
