import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type { ProviderSkillSource } from '@/shared/types.js';
import {
  addUniqueProviderSkillSource,
  findTopmostGitRoot,
} from '@/shared/utils.js';

/** The one slash prefix agy's menu answers to. */
const COMMAND_PREFIX = '/' as const;

/** Where agy's installed plugins keep their per-plugin `skills/` trees. */
const AGY_PLUGINS_DIRECTORY = ['.gemini', 'config', 'plugins'] as const;

/** The bundled skill trees the CLI ships with (non-plugin and contrib). */
const AGY_BUILTIN_SKILLS_DIRECTORY = ['.gemini', 'antigravity-cli', 'builtin', 'skills'] as const;
const AGY_BUILTIN_CONTRIB_SKILLS_DIRECTORY = [
  '.gemini',
  'antigravity-cli',
  'builtin',
  'contrib',
  'skills',
] as const;

/**
 * agy skill discovery.
 *
 * agy loads the shared agent-skills layout (`.agents/skills/<name>/SKILL.md`),
 * rooted at the workspace, its parent, the topmost git root, and the user's
 * `~/.agents/skills` — the same multi-root lookup Codex performs because both
 * read the same cross-agent directory convention. On top of those, the CLI ships
 * two more sources the menu must show: installed plugins
 * (`~/.gemini/config/plugins/<plugin>/skills`, namespaced as
 * `/<plugin>:<skill>`) and the bundled builtin trees
 * (`builtin/skills`, `builtin/contrib/skills`).
 *
 * Every command uses the `/` prefix: agy's own menu is slash-addressed, and a
 * `$`-prefixed command could never be found by a `/query` lookup. (`builtin/
 * plugins/swarm` has no `skills/` directory, so it is deliberately not a
 * source.)
 */
export class AgySkillsProvider extends SkillsProvider {
  constructor() {
    super('agy');
  }

  protected async getSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    const sources: ProviderSkillSource[] = [];
    const seenRootDirs = new Set<string>();
    const repoRoot = await findTopmostGitRoot(workspacePath);

    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'repo',
      rootDir: path.join(workspacePath, '.agents', 'skills'),
      commandPrefix: COMMAND_PREFIX,
    });

    if (repoRoot) {
      addUniqueProviderSkillSource(sources, seenRootDirs, {
        scope: 'repo',
        rootDir: path.join(path.dirname(workspacePath), '.agents', 'skills'),
        commandPrefix: COMMAND_PREFIX,
      });
      addUniqueProviderSkillSource(sources, seenRootDirs, {
        scope: 'repo',
        rootDir: path.join(repoRoot, '.agents', 'skills'),
        commandPrefix: COMMAND_PREFIX,
      });
    }

    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'user',
      rootDir: path.join(os.homedir(), '.agents', 'skills'),
      commandPrefix: COMMAND_PREFIX,
    });

    await this.addPluginSkillSources(sources, seenRootDirs);
    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'system',
      rootDir: path.join(os.homedir(), ...AGY_BUILTIN_SKILLS_DIRECTORY),
      commandPrefix: COMMAND_PREFIX,
    });
    addUniqueProviderSkillSource(sources, seenRootDirs, {
      scope: 'system',
      rootDir: path.join(os.homedir(), ...AGY_BUILTIN_CONTRIB_SKILLS_DIRECTORY),
      commandPrefix: COMMAND_PREFIX,
    });

    return sources;
  }

  /**
   * Adds one source per installed plugin that ships a `skills/` tree.
   *
   * The command namespace is the plugin directory's own name, which is how agy
   * addresses a plugin skill (`/quay:execute` for `plugins/quay/skills/execute`).
   */
  private async addPluginSkillSources(
    sources: ProviderSkillSource[],
    seenRootDirs: Set<string>,
  ): Promise<void> {
    const pluginsDirectory = path.join(os.homedir(), ...AGY_PLUGINS_DIRECTORY);
    let entries;
    try {
      entries = await readdir(pluginsDirectory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const pluginName = entry.name;
      const rootDir = path.join(pluginsDirectory, pluginName, 'skills');
      const hasSkillsTree = await stat(rootDir)
        .then((stats) => stats.isDirectory())
        .catch(() => false);
      if (!hasSkillsTree) continue;
      addUniqueProviderSkillSource(sources, seenRootDirs, {
        scope: 'plugin',
        rootDir,
        commandForSkill: (skillName: string) => `${COMMAND_PREFIX}${pluginName}:${skillName}`,
        pluginName,
        pluginId: pluginName,
      });
    }
  }

  protected async getGlobalSkillSource(): Promise<ProviderSkillSource> {
    return {
      scope: 'user',
      rootDir: path.join(os.homedir(), '.agents', 'skills'),
      commandPrefix: COMMAND_PREFIX,
    };
  }
}
