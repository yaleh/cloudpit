import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type { ProviderSkillSource } from '@/shared/types.js';
import { readObjectRecord, readOptionalString } from '@/shared/utils.js';

/**
 * CodeBuddy skill discovery.
 *
 * The CLI's disk reader (`loadSkills`) mounts the project home
 * (`<workspace>/.codebuddy/skills`), the user home (`~/.codebuddy/skills`) and
 * the connector home (`~/.codebuddy/connectors/skills`). On top of those it
 * loads every *active* plugin's skill tree: a plugin is active only when it is
 * both installed (`~/.codebuddy/plugins/installed_plugins.json` carries a
 * record for `name@marketplace`) and enabled in a settings layer
 * (`enabledPlugins: { "name@marketplace": true }` in
 * `~/.codebuddy/settings.json`, `<workspace>/.codebuddy/settings.json`, or
 * `<workspace>/.codebuddy/settings.local.json`). Marketplace catalog directories
 * that are merely downloaded - this machine has 200+ of them - are not loaded
 * and must not be presented as skills.
 *
 * A plugin's skill roots are the paths declared by its manifest
 * (`<plugin>/.codebuddy-plugin/plugin.json`, with `.workbuddy-plugin` and
 * `.claude-plugin` as the CLI's fallbacks) plus the default `skills/` directory;
 * the CLI merges the two and scans recursively. The command is the skill's own
 * name under `/` (the CLI treats plugin skills as ordinary slash-invocable
 * skills), so a plugin is discovered only by its enablement, not by a special
 * command namespace.
 */
const CODEBUDDY_PLUGIN_MANIFEST_DIRECTORIES = [
  '.codebuddy-plugin',
  '.workbuddy-plugin',
  '.claude-plugin',
] as const;
const CODEBUDDY_PLUGIN_MANIFEST_FILE = 'plugin.json';
const CODEBUDDY_INSTALLED_PLUGINS_FILE = ['.codebuddy', 'plugins', 'installed_plugins.json'] as const;

/** The settings layers the CLI merges for `enabledPlugins`, lowest first. */
const CODEBUDDY_SETTINGS_LAYERS = [
  { scope: 'user' as const, relativePath: ['.codebuddy', 'settings.json'] },
  { scope: 'project' as const, relativePath: ['.codebuddy', 'settings.json'] },
  { scope: 'local' as const, relativePath: ['.codebuddy', 'settings.local.json'] },
];

type PluginRecordScope = 'user' | 'managed' | 'project' | 'local';

type InstalledPluginRecord = {
  pluginId: string;
  installPath: string;
  scope: PluginRecordScope;
  projectPath?: string;
};

type EnabledPluginState = {
  enabled: boolean;
  /** The settings layer that decided the value (also picks the install record). */
  scope: 'user' | 'project' | 'local';
};

const readJsonFile = async (filePath: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
};

const readPluginRecordScope = (value: unknown): PluginRecordScope => (
  value === 'managed' || value === 'project' || value === 'local' ? value : 'user'
);

const readPluginId = (record: Record<string, unknown>): string | undefined => {
  const pluginId = readOptionalString(record.pluginId);
  if (pluginId) {
    return pluginId;
  }
  const name = readOptionalString(record.name);
  const marketplaceName = readOptionalString(record.marketplaceName);
  return name && marketplaceName ? `${name}@${marketplaceName}` : undefined;
};

/**
 * Reads the installed-plugin registry in the shapes the CLI accepts: the v2
 * `{ version, plugins: { "<name>@<marketplace>": [record] } }` object, or the
 * legacy array of `{ pluginId | name+marketplaceName, installPath }` records.
 */
export const readCodebuddyInstalledPluginRecords = async (
  homeDir: string,
): Promise<InstalledPluginRecord[]> => {
  const filePath = path.join(homeDir, ...CODEBUDDY_INSTALLED_PLUGINS_FILE);
  const parsed = await readJsonFile(filePath).catch((error: unknown) => {
    // A corrupt registry must not hide the disk skill roots the CLI also reads;
    // name the file and the parse failure instead of returning silently.
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`[CodebuddySkillsProvider] Ignoring unreadable plugin registry ${filePath}:`, reason);
    return undefined;
  });
  if (!parsed) {
    return [];
  }

  const records: Array<Record<string, unknown> & { pluginId?: string }> = [];
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      const record = readObjectRecord(entry);
      if (record) records.push(record);
    }
  } else {
    const plugins = readObjectRecord(readObjectRecord(parsed)?.plugins);
    for (const [pluginId, entries] of Object.entries(plugins ?? {})) {
      for (const entry of Array.isArray(entries) ? entries : [entries]) {
        const record = readObjectRecord(entry);
        if (record) records.push({ pluginId, ...record });
      }
    }
  }

  const normalized: InstalledPluginRecord[] = [];
  for (const record of records) {
    const pluginId = readPluginId(record);
    const installPath = readOptionalString(record.installPath) ?? readOptionalString(record.path);
    if (!pluginId || !installPath || pluginId.indexOf('@') <= 0) {
      continue;
    }
    normalized.push({
      pluginId,
      installPath,
      scope: readPluginRecordScope(record.scope),
      projectPath: readOptionalString(record.projectPath),
    });
  }
  return normalized;
};

/**
 * Merges `enabledPlugins` across the CLI's settings layers. Only an explicit
 * `true` enables a plugin; an absent key means "not active", which is why the
 * downloaded marketplace catalog alone never yields a skill.
 */
export const readCodebuddyEnabledPlugins = async (
  homeDir: string,
  workspacePath: string,
): Promise<Map<string, EnabledPluginState>> => {
  const enabledPlugins = new Map<string, EnabledPluginState>();
  for (const layer of CODEBUDDY_SETTINGS_LAYERS) {
    const settingsPath = layer.scope === 'user'
      ? path.join(homeDir, ...layer.relativePath)
      : path.join(workspacePath, ...layer.relativePath);
    const settings = readObjectRecord(await readJsonFile(settingsPath).catch(() => undefined));
    const declarations = readObjectRecord(settings?.enabledPlugins);
    for (const [pluginId, value] of Object.entries(declarations ?? {})) {
      if (typeof value !== 'boolean') {
        continue;
      }
      enabledPlugins.set(pluginId, { enabled: value, scope: layer.scope });
    }
  }
  return enabledPlugins;
};

const workspaceIdentity = (value: string): string => path.resolve(value);

const recordMatchesWorkspace = (
  record: InstalledPluginRecord,
  workspacePath: string,
): boolean => {
  if (record.scope === 'user' || record.scope === 'managed') {
    return true;
  }
  if (!record.projectPath) {
    return false;
  }
  return workspaceIdentity(record.projectPath) === workspaceIdentity(workspacePath);
};

const pathIsDirectory = async (targetPath: string): Promise<boolean> => (
  stat(targetPath).then((stats) => stats.isDirectory()).catch(() => false)
);

/** Reads the manifest's declared `skills` paths (string or string[]). */
const readPluginSkillPaths = async (pluginDirectory: string): Promise<string[]> => {
  for (const manifestDirectory of CODEBUDDY_PLUGIN_MANIFEST_DIRECTORIES) {
    const manifestPath = path.join(pluginDirectory, manifestDirectory, CODEBUDDY_PLUGIN_MANIFEST_FILE);
    const manifest = readObjectRecord(await readJsonFile(manifestPath).catch(() => undefined));
    if (!manifest) {
      continue;
    }
    const declared = Array.isArray(manifest.skills) ? manifest.skills : [manifest.skills];
    return declared
      .map((entry) => readOptionalString(entry))
      .filter((entry): entry is string => Boolean(entry))
      .map((entry) => path.resolve(pluginDirectory, entry));
  }
  return [];
};

const resolvePluginSkillRoots = async (pluginDirectory: string): Promise<string[]> => {
  const roots: string[] = [];
  const seen = new Set<string>();
  for (const root of [...await readPluginSkillPaths(pluginDirectory), path.join(pluginDirectory, 'skills')]) {
    const resolved = path.resolve(root);
    if (seen.has(resolved) || !await pathIsDirectory(resolved)) {
      continue;
    }
    seen.add(resolved);
    roots.push(resolved);
  }
  return roots;
};

/**
 * Resolves which installed record backs an enabled plugin declaration. Mirrors
 * the CLI's rule: a `user`/`managed` record applies everywhere, while a
 * `project`/`local` record only applies when its `projectPath` is this
 * workspace; among applicable records, the one whose install scope matches the
 * settings layer that enabled the plugin wins.
 */
const selectInstalledRecord = async (
  records: InstalledPluginRecord[],
  pluginId: string,
  state: EnabledPluginState,
  workspacePath: string,
): Promise<InstalledPluginRecord | undefined> => {
  const applicable: InstalledPluginRecord[] = [];
  for (const record of records) {
    if (record.pluginId === pluginId && recordMatchesWorkspace(record, workspacePath)) {
      applicable.push(record);
    }
  }
  const preferred = applicable.find((record) => record.scope === state.scope)
    ?? applicable.find((record) => record.scope === 'user' || record.scope === 'managed')
    ?? applicable[0];
  return preferred;
};

export type CodebuddySkillsProviderOptions = {
  homeDir?: () => string;
};

export class CodebuddySkillsProvider extends SkillsProvider {
  private readonly homeDir: () => string;

  constructor(options: CodebuddySkillsProviderOptions = {}) {
    super('codebuddy');
    this.homeDir = options.homeDir ?? os.homedir;
  }

  protected async getSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    const sources: ProviderSkillSource[] = [
      {
        scope: 'repo',
        rootDir: path.join(workspacePath, '.codebuddy', 'skills'),
        commandPrefix: '/',
      },
      {
        scope: 'user',
        rootDir: path.join(this.homeDir(), '.codebuddy', 'skills'),
        commandPrefix: '/',
      },
      {
        // The CLI's third first-class root (`PathUtils.getHomeConnectorSkillsDir`).
        scope: 'user',
        rootDir: path.join(this.homeDir(), '.codebuddy', 'connectors', 'skills'),
        commandPrefix: '/',
      },
    ];

    sources.push(...await this.listPluginSkillSources(workspacePath));
    return sources;
  }

  /**
   * One source per active plugin skill root. A plugin contributes nothing when
   * it has no installed registry record for this workspace, when every settings
   * layer leaves it disabled, or when its install path is gone.
   */
  private async listPluginSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    const homeDir = this.homeDir();
    const [records, enabledPlugins] = await Promise.all([
      readCodebuddyInstalledPluginRecords(homeDir),
      readCodebuddyEnabledPlugins(homeDir, workspacePath),
    ]);
    if (records.length === 0 || enabledPlugins.size === 0) {
      return [];
    }

    const sources: ProviderSkillSource[] = [];
    const seenRoots = new Set<string>();
    for (const [pluginId, state] of enabledPlugins) {
      if (!state.enabled) {
        continue;
      }
      const record = await selectInstalledRecord(records, pluginId, state, workspacePath);
      if (!record || !await pathIsDirectory(record.installPath)) {
        continue;
      }
      const pluginName = pluginId.slice(0, pluginId.indexOf('@'));
      for (const rootDir of await resolvePluginSkillRoots(record.installPath)) {
        if (seenRoots.has(rootDir)) {
          continue;
        }
        seenRoots.add(rootDir);
        sources.push({
          scope: 'plugin',
          rootDir,
          recursive: true,
          commandPrefix: '/',
          pluginName,
          pluginId,
        });
      }
    }
    return sources;
  }

  protected async getGlobalSkillSource(): Promise<ProviderSkillSource> {
    return {
      scope: 'user',
      rootDir: path.join(this.homeDir(), '.codebuddy', 'skills'),
      commandPrefix: '/',
    };
  }
}
