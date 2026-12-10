import os from 'node:os';
import path from 'node:path';

import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type { ProviderSkillSource } from '@/shared/types.js';

/**
 * CodeBuddy skill discovery.
 *
 * The data root (`~/.codebuddy/`) mirrors Claude Code's layout — the proposal
 * §1 records the layout lineage as `inferred` from a directory comparison, not
 * as an upstream declaration. This facet therefore mounts only the read face
 * over the two Claude-shaped roots; skill locations are explicitly listed in
 * the proposal's remaining gaps (§10), so nothing here claims a measured
 * location beyond the directory the data root owns.
 */
export class CodebuddySkillsProvider extends SkillsProvider {
  constructor() {
    super('codebuddy');
  }

  protected async getSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    return [
      {
        scope: 'repo',
        rootDir: path.join(workspacePath, '.codebuddy', 'skills'),
        commandPrefix: '/',
      },
      {
        scope: 'user',
        rootDir: path.join(os.homedir(), '.codebuddy', 'skills'),
        commandPrefix: '/',
      },
    ];
  }

  protected async getGlobalSkillSource(): Promise<ProviderSkillSource> {
    return {
      scope: 'user',
      rootDir: path.join(os.homedir(), '.codebuddy', 'skills'),
      commandPrefix: '/',
    };
  }
}
