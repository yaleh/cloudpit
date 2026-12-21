/** Explicit criteria for the docs check (task docs-check-ci). Run: `node --test scripts/docs-check.test.mjs`. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { chromium } from 'playwright';

import { CAPTURE_PLAN, waitForReady } from './docs/capture-plan.mjs';
import { publishCaptures } from './docs/capture-screenshots.mjs';
import { redactStatePaths, scanForbiddenText } from './docs/manifest.mjs';

import { scanForbiddenText } from './docs/manifest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'docs-check.mjs');

/** @param {string[]} args @param {string} [cwd] */
function runCli(args, cwd = ROOT) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** @param {string} file @param {string} text */
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** A minimal tree that passes `--scope facts`; callers mutate one fact at a time. */
/** @param {string} dir */
function factsFixture(dir) {
  write(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.2.3' }));
  write(path.join(dir, 'server/shared/types/provider-message.ts'), "export type LLMProvider = 'claude';\n");
  write(
    path.join(dir, 'server/modules/providers/provider.registry.ts'),
    'const providers: Record<string, IProvider> = {\n  claude: new ClaudeProvider(),\n};\n',
  );
  fs.mkdirSync(path.join(dir, 'src/modules/i18n/locales/en'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src/modules/i18n/locales/de'), { recursive: true });
  write(
    path.join(dir, 'docs/README.i18n.md'),
    '# Translations\n\n| Language | Code |\n| --- | --- |\n| English | `en` |\n| Deutsch | `de` |\n',
  );
  write(path.join(dir, 'docs/README.de.md'), '# Deutsch\n');
  write(
    path.join(dir, 'README.md'),
    '# Cloudpit\n\n## Supported agents\n\n| Agent | Runtime id |\n| --- | --- |\n| Claude | `claude` |\n',
  );
  write(path.join(dir, 'docs/reference/providers.md'), '# Providers\n\n| id | Agent |\n| --- | --- |\n| `claude` | Claude Code |\n');
  write(
    path.join(dir, 'docs/user/providers-and-models.md'),
    '# Providers\n\n| Provider | Runtime id |\n| --- | --- |\n| **Claude** | `claude` |\n',
  );
  write(
    path.join(dir, 'docs/admin/diagnostics.md'),
    '# Diagnostics\n\n## `GET /health`\n\n```json\n{\n  "version": "1.2.3"\n}\n```\n',
  );
  write(path.join(dir, 'docs/screenshots/manifest.json'), JSON.stringify({ screenshots: [] }, null, 2));
}
test('npm run docs:check exits 0 and covers links/images/facts/i18n/screenshots', () => {
  const result = spawnSync('npm', ['run', 'docs:check', '--silent'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  for (const scope of ['links', 'images', 'facts', 'i18n', 'screenshots']) {
    assert.match(result.stdout, new RegExp(`docs-check ${scope}: ok`));
  }
  assert.match(result.stdout, /facts: ok \(7 providers, 12 locales, package v/);
  assert.match(result.stdout, /i18n: ok \(11 translations/);
});
test('node scripts/docs-check.mjs --self-test exits 0; negative controls are real', () => {
  const result = runCli(['--self-test']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /bad-link and bad-image rejected/);
  assert.match(result.stdout, /facts-bad: exit 1 \(expected 1\)/);
  for (const arm of ['links-bad', 'images-bad', 'facts-bad']) {
    assert.match(result.stdout, new RegExp(`${arm}: exit 1 \\(expected 1\\)`));
  }
});
test('facts names provider, locale, translation, screenshot and version drift', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-check-facts-'));
  try {
    factsFixture(dir);
    const clean = runCli(['--scope', 'facts', '--root', dir]);
    assert.equal(clean.status, 0, clean.stderr);

    write(
      path.join(dir, 'server/shared/types/provider-message.ts'),
      "export type LLMProvider = 'claude' | 'beta';\n",
    );
    write(
      path.join(dir, 'server/modules/providers/provider.registry.ts'),
      'const providers: Record<string, IProvider> = {\n  claude: new ClaudeProvider(),\n  beta: new BetaProvider(),\n};\n',
    );
    fs.mkdirSync(path.join(dir, 'src/modules/i18n/locales/fr'), { recursive: true });
    write(path.join(dir, 'docs/README.es.md'), '# Español\n');
    write(path.join(dir, 'docs/screenshots/extra.png'), 'not-a-real-png');
    write(path.join(dir, 'docs/admin/diagnostics.md'), '# Diagnostics\n\n```json\n{\n  "version": "9.9.9"\n}\n```\n');

    const drift = runCli(['--scope', 'facts', '--root', dir]);
    assert.equal(drift.status, 1);
    assert.match(drift.stderr, /README\.md:1: missing-provider-runtime-id beta/);
    assert.match(drift.stderr, /docs\/reference\/providers\.md:1: missing-provider-runtime-id beta/);
    assert.match(drift.stderr, /docs\/README\.i18n\.md:1: locale-state-table-drift fr/);
    assert.match(drift.stderr, /docs\/README\.fr\.md:1: missing-translation-for-locale fr/);
    assert.match(drift.stderr, /docs\/README\.es\.md:1: translation-without-locale es/);
    assert.match(drift.stderr, /docs\/screenshots\/extra\.png:1: screenshot-not-in-manifest/);
    assert.match(drift.stderr, /docs\/admin\/diagnostics\.md:5: version-mismatch-package-1\.2\.3 9\.9\.9/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('.github/workflows/docs.yml parses and runs npm run docs:check on the right paths', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(ROOT, '.github/workflows/docs.yml'), 'utf8'));
  const paths = ['README.md', 'docs/**', 'package.json'];
  assert.deepEqual(workflow.on.pull_request.paths, paths);
  assert.deepEqual(workflow.on.push.paths, paths);
  const steps = workflow.jobs['docs-check'].steps;
  assert.ok(steps.some((/** @type {any} */ step) => step.run === 'npm run docs:check'));
  const nodeStep = steps.find((/** @type {any} */ step) => step.uses?.startsWith('actions/setup-node'));
  assert.equal(nodeStep.with['node-version'], 22);
});
test('release hook keeps the /health example in sync with package.json', () => {
  const sync = path.join(ROOT, 'scripts', 'docs', 'sync-version.mjs');
  /** @param {string[]} args */
  const runSync = (args) => spawnSync(process.execPath, [sync, ...args], { encoding: 'utf8' });
  /** @param {string} dir */
  const diagnostics = (dir) => path.join(dir, 'docs/admin/diagnostics.md');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-sync-version-'));
  try {
    factsFixture(dir);
    const clean = runSync(['--check', '--root', dir]);
    assert.equal(clean.status, 0, `${clean.stdout}${clean.stderr}`);
    assert.match(clean.stdout, /already at 1\.2\.3/);

    // release-it bumps package.json only; the documented example is now stale.
    write(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', version: '9.9.9' }));
    const drift = runSync(['--check', '--root', dir]);
    assert.equal(drift.status, 1);
    assert.match(drift.stderr, /version 1\.2\.3 != package\.json 9\.9\.9/);
    const red = runCli(['--scope', 'facts', '--root', dir]);
    assert.equal(red.status, 1);
    assert.match(red.stderr, /version-mismatch-package-9\.9\.9 1\.2\.3/);

    // The hook rewrites exactly the /health version, restoring the facts pin.
    const rewrite = runSync(['--root', dir]);
    assert.equal(rewrite.status, 0, rewrite.stderr);
    assert.match(rewrite.stdout, /docs\/admin\/diagnostics\.md 1\.2\.3 -> 9\.9\.9/);
    assert.match(fs.readFileSync(diagnostics(dir), 'utf8'), /"version": "9\.9\.9"/);
    const green = runCli(['--scope', 'facts', '--root', dir]);
    assert.equal(green.status, 0, green.stderr);

    // A second run is a no-op: the bytes do not change and nothing is rewritten.
    const before = fs.readFileSync(diagnostics(dir), 'utf8');
    const again = runSync(['--root', dir]);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /already at 9\.9\.9/);
    assert.equal(fs.readFileSync(diagnostics(dir), 'utf8'), before);

    // Every version bump must invoke the synchronizer. npm's `version` lifecycle
    // script is the guaranteed seam (`npm version`, which release-it runs, always
    // executes it); release-it hooks are not: @release-it/conventional-changelog
    // disables the core version plugin, so after:version:bump never fires.
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.ok(
      String(manifest.scripts?.version ?? '').includes('scripts/docs/sync-version.mjs'),
      'package.json scripts.version must run the /health synchronizer',
    );
    // Publishing is gated on the authoritative docs check, before anything leaves the process.
    // The lifecycle is `release` (the npm plugin's publish step); `publish` is not a hook name.
    const config = JSON.parse(fs.readFileSync(path.join(ROOT, '.release-it.json'), 'utf8'));
    const commands = [config.hooks['before:npm:release'] ?? []].flat();
    assert.ok(commands.some((/** @type {string} */ command) => command.includes('npm run docs:check')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('scripts stay within 260 lines, import only Node built-ins/local modules, and docs pin the hooks', () => {
  const limited = [
    'scripts/docs-check.mjs',
    'scripts/docs-check.test.mjs',
    'scripts/docs/links.mjs',
    'scripts/docs/images.mjs',
    'scripts/docs/facts.mjs',
    'scripts/docs/i18n.mjs',
    'scripts/docs/selftest.mjs',
    'scripts/docs/fact-readers.mjs',
    'scripts/docs/readme-contract.mjs',
    'scripts/docs/sync-version.mjs',
  ];
  for (const relative of limited) {
    const text = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    assert.ok(text.split('\n').length <= 260, `${relative} exceeds the 260-line cap`);
    if (relative.endsWith('.test.mjs')) continue;
    for (const match of text.matchAll(/^import .* from '([^']+)'/gm)) {
      const specifier = match[1];
      assert.ok(specifier.startsWith('node:') || specifier.startsWith('./'), `${relative} imports external ${specifier}`);
    }
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['docs:check'], 'node scripts/docs-check.mjs');
  const guide = fs.readFileSync(path.join(ROOT, 'docs/development/docs.md'), 'utf8');
  for (const slug of ['home-overview', 'cockpit-remote', 'mobile-tabs']) assert.ok(guide.includes(slug));
  assert.match(guide, /manifest\.json/);
  assert.match(guide, /release-ff-main-after-publish/);
  const releasing = fs.readFileSync(path.join(ROOT, 'docs/operations/releasing.md'), 'utf8');
  assert.ok(releasing.includes('docs/development/docs.md'));
  assert.ok(releasing.includes('release-ff-main-after-publish'));
  assert.ok(releasing.includes('main 已 ff 到 release tag'));
});
test('forbidden scan names absolute paths and allows the demo root and URLs', () => {
  assert.deepEqual(scanForbiddenText('write the bundle to /srv/secret before copying'), [{ pattern: 'absolute-path', match: '/srv/secret' }]);
  assert.deepEqual(scanForbiddenText('the isolated root /work/northwind and /run/user/1004/state stay visible'), []);
  assert.deepEqual(scanForbiddenText('run /quay:init in this project'), []);
  assert.deepEqual(scanForbiddenText('see https://example.com/docs and http://127.0.0.1:3001/api'), []);
});
test('redaction turns a real state path clean while the un-redacted copy hits', () => {
  const stateDir = '/run/user/1004/docs-demo/state', worktree = '/data/home/yale/work/claudecodeui';
  const page = `cwd: ${stateDir}/projects\nworktree: ${worktree}`;
  assert.ok(scanForbiddenText(page).some((hit) => hit.pattern === 'home-directory')); // negative control
  const redacted = redactStatePaths(page, [stateDir, worktree]);
  assert.deepEqual(scanForbiddenText(redacted.text), []); // positive control
  assert.deepEqual(redacted.replacements.map((entry) => [entry.from, entry.to, entry.count]).sort(), [[stateDir, '/work/state', 1], [worktree, '/work/state', 1]].sort());
});
test('a page that fails after writing leaves docs/screenshots and the manifest byte-for-byte', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-atomic-'));
  try {
    write(path.join(dir, 'docs/screenshots/manifest.json'), '{"shots":[],"screenshots":[]}\n');
    write(path.join(dir, 'docs/screenshots/old.png'), 'old-png');
    /** @param {any} entry @param {string} staging */
    const capture = async (entry, staging) => {
      fs.writeFileSync(path.join(staging, `${entry.slug}.png`), 'new-png');
      return { record: null, problems: entry.slug === 'two' ? ['marker missing'] : [], slug: entry.slug };
    };
    const result = await publishCaptures({ root: dir, out: 'docs/screenshots', manifest: 'docs/screenshots/manifest.json', entries: [{ slug: 'one' }, { slug: 'two' }], manifestFor: () => ({ shots: [] }), capture });
    assert.equal(result.ok, false);
    assert.equal(fs.readFileSync(path.join(dir, 'docs/screenshots/old.png'), 'utf8'), 'old-png');
    assert.equal(fs.readFileSync(path.join(dir, 'docs/screenshots/manifest.json'), 'utf8'), '{"shots":[],"screenshots":[]}\n');
    assert.ok(!fs.existsSync(path.join(dir, 'docs/screenshots/one.png')));
    assert.deepEqual(fs.readdirSync(path.join(dir, 'docs')), ['screenshots']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('diagnostics waits for the Reply suggestions row; an empty list times out', async () => {
  const diagnostics = /** @type {any} */ (CAPTURE_PLAN.find((entry) => entry.slug === 'diagnostics'));
  assert.ok(diagnostics?.visible?.includes('Reply suggestions'));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<ul><li>Reply suggestions</li></ul>');
    assert.equal(await waitForReady(page, diagnostics, 5_000), 'Reply suggestions');
    await page.setContent('<p>No diagnostic providers are registered.</p>');
    await assert.rejects(waitForReady(page, diagnostics, 250), /Timeout/i);
  } finally { await browser.close(); }
});
