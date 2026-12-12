/**
 * CodeBuddy skill discovery — plugin roots.
 *
 * The fixture arm pins the CLI's activation rule: a marketplace catalog on
 * disk is not a skill source; a plugin contributes skills only when it has an
 * installed registry record AND an explicit `enabledPlugins: true` declaration.
 * The disabled twin must stay absent, and a malformed `SKILL.md` must be
 * skipped with its path and parser error observable.
 *
 * The real-home arm reads this machine's `~/.codebuddy` (read-only) and proves
 * the inverse: the downloaded marketplace catalog is large, yet `listSkills()`
 * exposes a plugin skill only for an enabled installed plugin — so a
 * marketplace that the CLI has not enabled is excluded rather than counted.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-skills-plugin-roots.test.ts
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CodebuddySkillsProvider,
  readCodebuddyEnabledPlugins,
  readCodebuddyInstalledPluginRecords,
} from '@/modules/providers/list/codebuddy/codebuddy-skills.provider.js';

const createSandbox = async (): Promise<{ dir: string; home: string; workspace: string }> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-plugin-skills-'));
  return {
    dir,
    home: path.join(dir, 'home'),
    workspace: path.join(dir, 'workspace'),
  };
};

const writeSkill = async (directory: string, content: string): Promise<string> => {
  const skillPath = path.join(directory, 'SKILL.md');
  await mkdir(directory, { recursive: true });
  await writeFile(skillPath, content, 'utf8');
  return skillPath;
};

const writeJson = async (filePath: string, value: unknown): Promise<void> => {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

const withCapturedWarnings = async <T>(run: (warnings: string[]) => Promise<T>): Promise<T> => {
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((entry) => String(entry)).join(' '));
  };
  try {
    return await run(warnings);
  } finally {
    console.warn = originalWarn;
  }
};

test('only an enabled installed plugin contributes skills; malformed files stay observable', async () => {
  const sandbox = await createSandbox();
  try {
    const enabledInstall = path.join(sandbox.home, 'plugins', 'cache', 'fixture-market', 'enabled-plugin', '1.0.0');
    const disabledInstall = path.join(sandbox.home, 'plugins', 'cache', 'fixture-market', 'disabled-plugin', '1.0.0');

    await writeJson(path.join(sandbox.home, '.codebuddy', 'settings.json'), {
      enabledPlugins: {
        'enabled-plugin@fixture-market': true,
        'disabled-plugin@fixture-market': false,
      },
    });
    await writeJson(
      path.join(sandbox.home, '.codebuddy', 'plugins', 'installed_plugins.json'),
      {
        version: 2,
        plugins: {
          'enabled-plugin@fixture-market': [
            { scope: 'user', installPath: enabledInstall, version: '1.0.0' },
          ],
          'disabled-plugin@fixture-market': [
            { scope: 'user', installPath: disabledInstall, version: '1.0.0' },
          ],
        },
      },
    );

    await writeSkill(
      path.join(enabledInstall, 'skills', 'alpha'),
      ['---', 'name: alpha', 'description: The enabled fixture skill.', '---', '', 'Do the alpha thing.'].join('\n'),
    );
    const malformedPath = await writeSkill(
      path.join(enabledInstall, 'skills', 'broken'),
      ['---', 'name: [unterminated', '---', '', 'Broken front matter.'].join('\n'),
    );
    await writeSkill(
      path.join(disabledInstall, 'skills', 'hidden'),
      ['---', 'name: hidden', 'description: The disabled fixture skill.', '---', '', 'Never loaded.'].join('\n'),
    );

    const provider = new CodebuddySkillsProvider({ homeDir: () => sandbox.home });
    const skills = await withCapturedWarnings((warnings) => provider.listSkills({
      workspacePath: sandbox.workspace,
    }).then((listed) => ({ listed, warnings }))).then(({ listed, warnings }) => {
      assert.equal(warnings.length, 1, 'exactly the malformed file must be reported');
      assert.ok(warnings[0].includes(malformedPath), 'the skip log must name the malformed file path');
      assert.match(warnings[0], /unexpected end of the stream within a flow collection/);
      return listed;
    });

    assert.equal(skills.length, 1, 'only the enabled plugin skill is returned');
    const skill = skills[0];
    assert.equal(skill.name, 'alpha');
    assert.equal(skill.command, '/alpha', 'plugin skills are plain slash commands, not $-prefixed');
    assert.ok(skill.command.startsWith('/'));
    assert.equal(skill.scope, 'plugin');
    assert.equal(skill.pluginName, 'enabled-plugin');
    assert.equal(skill.pluginId, 'enabled-plugin@fixture-market');
    assert.ok(skill.sourcePath.endsWith(path.join('skills', 'alpha', 'SKILL.md')));
    assert.ok(skills.every((entry) => entry.name !== 'hidden'), 'a disabled plugin must not contribute');
  } finally {
    await rm(sandbox.dir, { recursive: true, force: true });
  }
});

test('the real ~/.codebuddy marketplace catalog is excluded unless the CLI enabled the plugin', async (t) => {
  const home = os.homedir();
  const marketplacesRoot = path.join(home, '.codebuddy', 'plugins', 'marketplaces');
  if (!existsSync(marketplacesRoot)) {
    t.skip('no codebuddy marketplace catalog on this machine');
    return;
  }

  // What the catalog *contains* is not what the CLI loads. Record at least one
  // catalog plugin that ships skills so the exclusion below is meaningful.
  const catalogPlugins: string[] = [];
  for (const marketplace of await readdir(marketplacesRoot, { withFileTypes: true })) {
    if (!marketplace.isDirectory() && !marketplace.isSymbolicLink()) continue;
    for (const family of ['plugins', 'external_plugins']) {
      const familyRoot = path.join(marketplacesRoot, marketplace.name, family);
      if (!existsSync(familyRoot)) continue;
      for (const plugin of await readdir(familyRoot, { withFileTypes: true })) {
        if (!plugin.isDirectory() && !plugin.isSymbolicLink()) continue;
        if (existsSync(path.join(familyRoot, plugin.name, 'skills'))) {
          catalogPlugins.push(`${plugin.name}@${marketplace.name}`);
        }
      }
    }
  }
  assert.ok(catalogPlugins.length > 0, 'the real catalog must ship at least one skills-bearing plugin');

  const workspace = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-real-home-workspace-'));
  try {
    const [records, enabled] = await Promise.all([
      readCodebuddyInstalledPluginRecords(home),
      readCodebuddyEnabledPlugins(home, workspace),
    ]);
    const enabledIds = new Set(
      [...enabled.entries()].filter(([, state]) => state.enabled).map(([pluginId]) => pluginId),
    );

    const skills = await new CodebuddySkillsProvider().listSkills({ workspacePath: workspace });
    const pluginSkills = skills.filter((skill) => skill.scope === 'plugin');

    // Every exposed plugin skill must be backed by an enabled installed plugin;
    // the downloaded catalog alone can never satisfy this when nothing is
    // enabled (the measured state of this machine: zero installed plugins).
    for (const skill of pluginSkills) {
      assert.ok(
        skill.pluginId !== undefined && enabledIds.has(skill.pluginId),
        `plugin skill ${skill.name} (${skill.pluginId}) must come from an enabled installed plugin`,
      );
    }
    assert.ok(
      pluginSkills.every((skill) => records.some((record) => record.pluginId === skill.pluginId)),
      'every plugin skill must have an installed registry record',
    );

    t.diagnostic(
      `real-home plugin skills: returned=${pluginSkills.length} enabled=${enabledIds.size} `
      + `installed=${records.length} catalogSkillsPlugins=${catalogPlugins.length} `
      + `sampleCatalogPlugin=${catalogPlugins[0]}`,
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
