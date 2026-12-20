/**
 * Self-test harness for `scripts/docs-check.mjs --self-test`.
 *
 * WHY REAL CHILD PROCESSES. A negative control that only calls a function and asserts a return
 * value proves the function returns something, not that the CLI exits non-zero and prints the file
 * a human needs to fix. Every arm below runs the real CLI against a throwaway tree and checks the
 * real exit code and stderr. The tree is removed afterwards.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** A 1x1 transparent PNG, enough for the good fixture's image arm. */
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** Runs the CLI as a child process so the self-test checks REAL exit codes and streams. */
/** @param {string} cliPath @param {string[]} args @returns {{ status: number | null, stdout: string, stderr: string }} */
function runCli(cliPath, args) {
  const result = spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** @param {string} file @param {string | Buffer} text */
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/**
 * Writes a minimal tree that passes `--scope facts`: one provider, two locales, a matching state
 * table and translation file, the documented version, and an empty screenshot manifest.
 */
/** @param {string} dir @param {{ diagnosticsVersion?: string }} [options] */
function writeFactsTree(dir, { diagnosticsVersion = '1.2.3' } = {}) {
  write(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.2.3' }));
  write(
    path.join(dir, 'server/shared/types/provider-message.ts'),
    "export type LLMProvider = 'claude';\n",
  );
  write(
    path.join(dir, 'server/modules/providers/provider.registry.ts'),
    'const providers: Record<string, IProvider> = {\n  claude: new ClaudeProvider(),\n};\n',
  );
  fs.mkdirSync(path.join(dir, 'src/modules/i18n/locales/en'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src/modules/i18n/locales/de'), { recursive: true });
  write(
    path.join(dir, 'docs/README.i18n.md'),
    '# README translations\n\n| Language | Code | File |\n| --- | --- | --- |\n| English | `en` | [README.md](../README.md) |\n| Deutsch | `de` | [README.de.md](./README.de.md) |\n',
  );
  write(path.join(dir, 'docs/README.de.md'), '# Deutsch\n');
  write(
    path.join(dir, 'README.md'),
    '# Cloudpit\n\n## Supported agents\n\n| Agent | Runtime id |\n| --- | --- |\n| Claude | `claude` |\n',
  );
  write(
    path.join(dir, 'docs/reference/providers.md'),
    '# Providers\n\n| id | Agent |\n| --- | --- |\n| `claude` | Claude Code |\n',
  );
  write(
    path.join(dir, 'docs/user/providers-and-models.md'),
    '# Providers and models\n\n| Provider | Runtime id |\n| --- | --- |\n| **Claude** | `claude` |\n',
  );
  write(
    path.join(dir, 'docs/admin/diagnostics.md'),
    `# Diagnostics\n\n\`\`\`json\n{\n  "status": "ok",\n  "version": "${diagnosticsVersion}"\n}\n\`\`\`\n`,
  );
  // The settings pin's two restatements plus the registry they must agree with. Small on
  // purpose: two entries in declared order, so a swap or a dropped row is unambiguous.
  write(
    path.join(dir, 'src/shared/settingsTabRegistry.ts'),
    [
      "export const SETTINGS_MAIN_TABS: SettingsMainTabMeta[] = [",
      "  { id: 'agents', labelKey: 'mainTabs.agents', defaultLabel: 'Agents', keywords: 'agents', icon: Bot, group: 'models', readerAllowed: false, ownerOnly: false },",
      "  { id: 'appearance', labelKey: 'mainTabs.appearance', defaultLabel: 'Appearance', keywords: 'appearance theme', icon: Palette, group: 'personal', readerAllowed: true, ownerOnly: false },",
      "];",
      '',
    ].join('\n'),
  );
  fs.appendFileSync(
    path.join(dir, 'README.md'),
    '\nSettings has 2 sections: Agents and Appearance.\nSee [settings](./docs/user/settings-and-diagnostics.md).\n',
  );
  write(
    path.join(dir, 'docs/user/settings-and-diagnostics.md'),
    '# Settings\n\nThe dialog has **two** sections.\n\n| Section | What it holds |\n| --- | --- |\n| **Agents** | Agent connections |\n| **Appearance** | Display and language |\n',
  );
  write(path.join(dir, 'docs/screenshots/manifest.json'), JSON.stringify({ screenshots: [] }, null, 2));
}

/** Writes a root README plus one translation for the i18n self-test arms. */
/** @param {string} dir @param {{ dropHeading?: boolean, dropImage?: boolean }} [options] */
function writeI18nTree(dir, { dropHeading = false, dropImage = false } = {}) {
  fs.mkdirSync(path.join(dir, 'src/modules/i18n/locales/en'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src/modules/i18n/locales/de'), { recursive: true });
  write(path.join(dir, 'docs/screenshots/shot.png'), ONE_PIXEL_PNG);
  write(path.join(dir, 'docs/guide.md'), '# Guide\n');
  write(
    path.join(dir, 'README.md'),
    [
      '<div align="center">',
      '  <h1>Cloudpit</h1>',
      '  <p><a href="./docs/README.de.md">de</a></p>',
      '</div>',
      '',
      '## Hero screenshot',
      '',
      '<img src="docs/screenshots/shot.png" alt="shot">',
      '',
      '## Supported agents',
      '',
      '| Agent | Runtime id |',
      '| --- | --- |',
      '| Claude | `claude` |',
      '',
      'See [guide](docs/guide.md).',
      '',
    ].join('\n'),
  );
  const translation = [
    '<!-- cloudpit-translation-banner -->',
    '> **Translation of the [English README](../README.md).** `source-commit: 9d70b0b4878fa2b48e5097cdfcd17cf1b3e940e6` · `source-date: 2026-12-16`',
    '',
    '<div align="center">',
    '  <h1>Cloudpit</h1>',
    '  <p><a href="../README.md">English</a> · <a href="./README.de.md">Deutsch</a></p>',
    '</div>',
    '',
    '## Hero screenshot',
    '',
    ...(dropImage ? [] : ['<img src="./screenshots/shot.png" alt="shot">', '']),
    ...(dropHeading ? [] : ['## Supported agents', '']),
    '| Agent | Runtime id |',
    '| --- | --- |',
    '| Claude | `claude` |',
    '',
    'See [guide](./guide.md).',
    '',
  ].join('\n');
  write(path.join(dir, 'docs/README.de.md'), translation);
}

/** Writes the fixture trees the self-test drives and reports each arm. */
/** @param {string} cliPath @returns {number} */
export function runSelfTest(cliPath) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-check-selftest-'));
  /** @type {Array<{ name: string, args: string[], want: number, stderr: string }>} */
  const arms = [];
  try {
    for (const fixture of [
      'good', 'bad-link', 'bad-image', 'facts-good', 'facts-bad',
      'facts-settings-row', 'facts-settings-order', 'facts-settings-label',
      'i18n-good', 'i18n-heading', 'i18n-image',
    ]) {
      fs.mkdirSync(path.join(root, fixture, 'docs'), { recursive: true });
    }
    write(path.join(root, 'good', 'docs', 'readme.md'), '# Readme\n');
    write(path.join(root, 'good', 'docs', 'shot.png'), ONE_PIXEL_PNG);
    write(path.join(root, 'good', 'docs', 'guide.md'), '# Guide\n\nSee [readme](./readme.md) and ![shot](./shot.png).\n');
    write(path.join(root, 'bad-link', 'docs', 'guide.md'), '# Guide\n\nSee [gone](./missing.md).\n');
    write(path.join(root, 'bad-image', 'docs', 'guide.md'), '# Guide\n\n![gone](./missing.png)\n');
    writeFactsTree(path.join(root, 'facts-good'));
    writeFactsTree(path.join(root, 'facts-bad'), { diagnosticsVersion: '9.9.9' });

    // The three settings-pin negative controls: a dropped row, a swapped README order and
    // an old label standing in for a section the registry declares.
    const settingsRow = path.join(root, 'facts-settings-row');
    writeFactsTree(settingsRow);
    write(
      path.join(settingsRow, 'docs/user/settings-and-diagnostics.md'),
      '# Settings\n\n| Section | What it holds |\n| --- | --- |\n| **Agents** | Agent connections |\n',
    );
    const settingsOrder = path.join(root, 'facts-settings-order');
    writeFactsTree(settingsOrder);
    fs.writeFileSync(
      path.join(settingsOrder, 'README.md'),
      fs.readFileSync(path.join(settingsOrder, 'README.md'), 'utf8')
        .replace('Agents and Appearance', 'Appearance and Agents'),
    );
    const settingsLabel = path.join(root, 'facts-settings-label');
    writeFactsTree(settingsLabel);
    write(
      path.join(settingsLabel, 'docs/user/settings-and-diagnostics.md'),
      '# Settings\n\n| Section | What it holds |\n| --- | --- |\n| **Agents** | Agent connections |\n| **Old label** | Display and language |\n',
    );

    writeI18nTree(path.join(root, 'i18n-good'));
    writeI18nTree(path.join(root, 'i18n-heading'), { dropHeading: true });
    writeI18nTree(path.join(root, 'i18n-image'), { dropImage: true });

    arms.push(
      { name: 'links-good', args: ['--scope', 'links', '--root', path.join(root, 'good')], want: 0, stderr: '' },
      { name: 'images-good', args: ['--scope', 'images', '--root', path.join(root, 'good')], want: 0, stderr: '' },
      { name: 'links-bad', args: ['--scope', 'links', '--root', path.join(root, 'bad-link')], want: 1, stderr: 'docs/guide.md' },
      { name: 'images-bad', args: ['--scope', 'images', '--root', path.join(root, 'bad-image')], want: 1, stderr: 'docs/guide.md' },
      { name: 'facts-good', args: ['--scope', 'facts', '--root', path.join(root, 'facts-good')], want: 0, stderr: '' },
      { name: 'facts-bad', args: ['--scope', 'facts', '--root', path.join(root, 'facts-bad')], want: 1, stderr: 'docs/admin/diagnostics.md' },
      { name: 'facts-settings-row', args: ['--scope', 'facts', '--root', path.join(root, 'facts-settings-row')], want: 1, stderr: 'docs/user/settings-and-diagnostics.md' },
      { name: 'facts-settings-order', args: ['--scope', 'facts', '--root', path.join(root, 'facts-settings-order')], want: 1, stderr: 'README.md' },
      { name: 'facts-settings-label', args: ['--scope', 'facts', '--root', path.join(root, 'facts-settings-label')], want: 1, stderr: 'docs/user/settings-and-diagnostics.md' },
      { name: 'i18n-good', args: ['--scope', 'i18n', '--root', path.join(root, 'i18n-good')], want: 0, stderr: '' },
      { name: 'i18n-heading-bad', args: ['--scope', 'i18n', '--root', path.join(root, 'i18n-heading')], want: 1, stderr: 'docs/README.de.md' },
      { name: 'i18n-image-bad', args: ['--scope', 'i18n', '--root', path.join(root, 'i18n-image')], want: 1, stderr: 'docs/README.de.md' },
    );

    /** @type {string[]} */
    const failures = [];
    for (const arm of arms) {
      const result = runCli(cliPath, arm.args);
      if (result.status !== arm.want) {
        failures.push(`${arm.name}: exit ${result.status}, expected ${arm.want}`);
      }
      if (arm.want !== 0 && arm.stderr && !result.stderr.includes(arm.stderr)) {
        failures.push(`${arm.name}: stderr did not name ${arm.stderr}`);
      }
      process.stdout.write(`self-test ${arm.name}: exit ${result.status} (expected ${arm.want})\n`);
    }
    if (failures.length > 0) {
      for (const failure of failures) process.stderr.write(`docs-check: self-test failed: ${failure}\n`);
      return 1;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  process.stdout.write(
    'self-test: ok (good links/images/facts/i18n accepted; bad-link and bad-image rejected; fact-drift, '
    + 'settings doc row/order/label drift rejected; i18n missing-heading and missing-image rejected)\n',
  );
  return 0;
}
