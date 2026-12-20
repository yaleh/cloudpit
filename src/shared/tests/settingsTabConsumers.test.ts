import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { test } from 'vitest';

import { SETTINGS_MAIN_TABS } from '@/shared/settingsTabRegistry';

/**
 * Every literal settings id consumed OUTSIDE the registry must still be one of the
 * 17 registered ids. This is the no-drift half of "the registry is the single
 * source": the ids themselves are unchanged (e2e selectors, the docs capture plan,
 * `openSettings(...)` and `initialTab="..."` deep links), so moving the sidebar's
 * list into the registry must not silently rename anything.
 */

// Vitest's root is the checkout under test; `import.meta.url` is not a file URL
// under the jsdom environment, so the run's working directory is the stable anchor.
const REPO_ROOT = process.cwd();
const REGISTRY = new Set<string>(SETTINGS_MAIN_TABS.map((tab) => tab.id));
const SOURCE_EXTENSIONS = /\.(?:ts|tsx|js|mjs)$/;

type Hit = { id: string; file: string; line: number };

function walkFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(full));
    } else if (SOURCE_EXTENSIONS.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function literalsIn(files: string[], pattern: RegExp): Hit[] {
  const hits: Hit[] = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(pattern)) {
      const relative = path.relative(REPO_ROOT, file).split(path.sep).join('/');
      const line = text.slice(0, match.index ?? 0).split('\n').length;
      hits.push({ id: match[1] ?? '', file: relative, line });
    }
  }
  return hits;
}

// Each pattern is written so it cannot match its own source text (the quoted part
// follows a character class, never a literal quote), so the criterion is not
// self-satisfying by scanning itself.
const E2E_TAB = /data-settings-tab=["']([A-Za-z]+)["']/g;
const CAPTURE_PLAN_OPEN = /openSettings\(page,\s*['"]([A-Za-z]+)['"]/g;
const SOURCE_OPEN = /openSettings\(['"]([A-Za-z]+)['"]\)/g;
const SOURCE_INITIAL_TAB = /initialTab=["']([A-Za-z]+)["']/g;

const E2E_FILES = walkFiles(path.join(REPO_ROOT, 'e2e'));
const SRC_FILES = walkFiles(path.join(REPO_ROOT, 'src'));
const CAPTURE_PLAN_FILES = [path.join(REPO_ROOT, 'scripts', 'docs', 'capture-plan.mjs')];

const HITS: Hit[] = [
  ...literalsIn(E2E_FILES, E2E_TAB),
  ...literalsIn(CAPTURE_PLAN_FILES, CAPTURE_PLAN_OPEN),
  ...literalsIn(SRC_FILES, SOURCE_OPEN),
  ...literalsIn(SRC_FILES, SOURCE_INITIAL_TAB),
];

test('every literal settings id outside the registry is one of the 17 registered ids', () => {
  assert.ok(HITS.length > 0, 'the scan must find real consumers, not an empty set');
  const unknown = HITS.filter((hit) => !REGISTRY.has(hit.id));
  assert.deepEqual(
    unknown,
    [],
    `settings ids outside the registry drift from it: ${JSON.stringify(unknown)}`,
  );
});

test('the e2e selectors, docs capture plan and deep-link literals were not renamed', () => {
  const diff = execFileSync(
    'git',
    ['-C', REPO_ROOT, 'diff', '--name-only', '--', 'e2e', 'scripts/docs/capture-plan.mjs'],
    { encoding: 'utf8' },
  ).trim();
  assert.equal(diff, '', `e2e selectors and the capture plan must be untouched; changed: ${diff}`);
  // And the id-reading source that the README/docs check consumes is the registry.
  const factReaders = fs.readFileSync(
    path.join(REPO_ROOT, 'scripts', 'docs', 'fact-readers.mjs'),
    'utf8',
  );
  assert.ok(
    factReaders.includes("readText(root, 'src/shared/settingsTabRegistry.ts')"),
    'the docs settings-id reader must read the one registry, not the sidebar',
  );
});
