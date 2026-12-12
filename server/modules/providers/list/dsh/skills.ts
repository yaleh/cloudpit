import os from 'node:os';
import path from 'node:path';

import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type { ProviderSkillSource } from '@/shared/types.js';

/**
 * DSH skill discovery.
 *
 * DSH loads the cross-agent skills layout `<root>/.agents/skills/<name>/SKILL.md`.
 * M1 mounts exactly the USER root (`~/.agents/skills`), the location the task's
 * read-facet decision names and the same directory the other agents in this app
 * read. Workspace roots stay unmounted until a later milestone measures DSH's
 * own lookup order — offering them now would claim a scan this task did not
 * verify.
 *
 * The home is injected rather than read from `os.homedir()` inside the reader,
 * so a criterion can point the facet at a throwaway home and never touch the
 * user's real skills.
 */
export class DshSkillsProvider extends SkillsProvider {
  private readonly homeDir: () => string;

  constructor(homeDir: () => string = os.homedir) {
    super('dsh');
    this.homeDir = homeDir;
  }

  private userSkillSource(): ProviderSkillSource {
    return {
      scope: 'user',
      rootDir: path.join(this.homeDir(), '.agents', 'skills'),
      commandPrefix: '/',
    };
  }

  protected async getSkillSources(_workspacePath: string): Promise<ProviderSkillSource[]> {
    return [this.userSkillSource()];
  }

  protected async getGlobalSkillSource(): Promise<ProviderSkillSource> {
    return this.userSkillSource();
  }
}
