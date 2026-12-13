import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { test } from 'vitest';

import { isFileIndexEntry } from '@/modules/file-tree/utils/fileIndexEntry';

/**
 * The `{name, path}` guard every file-index consumer filters with.
 *
 * The reference index and the Files-tab search index are separate sets, but
 * their payload shape is one contract: both hooks must filter with the SAME
 * predicate, because a copy drifting (say, one accepting a missing `path`)
 * would silently let a malformed entry reach one surface only. The readings
 * here are the guard's behaviour and the fact that exactly one declaration
 * backs both hooks.
 */

const HOOKS = [
  'src/modules/file-tree/hooks/useFileTreeSearchIndex.ts',
  'src/modules/file-tree/hooks/useProjectFileIndex.ts',
] as const;

test('accepts only entries with string name and path', () => {
  assert.equal(isFileIndexEntry({ name: 'a.ts', path: '/repo/a.ts' }), true);
  assert.equal(
    isFileIndexEntry({ name: 'a.ts', path: '/repo/a.ts', type: 'file' }),
    true,
    'extra endpoint fields are ignored',
  );

  for (const rejected of [
    null,
    undefined,
    'a.ts',
    42,
    [],
    {},
    { name: 'a.ts' },
    { path: '/repo/a.ts' },
    { name: 1, path: '/repo/a.ts' },
    { name: 'a.ts', path: 2 },
  ]) {
    assert.equal(isFileIndexEntry(rejected), false, `rejects ${JSON.stringify(rejected)}`);
  }
});

test('exactly one declaration of the guard backs both index hooks', () => {
  const root = process.cwd();
  const moduleRoot = resolve(root, 'src/modules/file-tree');

  const declarations: string[] = [];
  const walk = (directory: string) => {
    for (const name of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, name.name);
      if (name.isDirectory()) {
        if (name.name === 'tests' || name.name === 'node_modules') continue;
        walk(absolute);
      } else if (/\.tsx?$/.test(name.name)) {
        const source = readFileSync(absolute, 'utf8');
        if (/\bfunction\s+isFileIndexEntry\s*\(/.test(source)) {
          declarations.push(absolute.slice(root.length + 1));
        }
      }
    }
  };
  walk(moduleRoot);

  assert.deepEqual(
    declarations,
    ['src/modules/file-tree/utils/fileIndexEntry.ts'],
    'the name/path predicate has one definition',
  );

  for (const hook of HOOKS) {
    const source = readFileSync(resolve(root, hook), 'utf8');
    assert.match(
      source,
      /import \{ isFileIndexEntry \} from '@\/modules\/file-tree\/utils\/fileIndexEntry';/,
      `${hook} imports the shared guard instead of declaring its own`,
    );
    assert.doesNotMatch(
      source,
      /\bfunction\s+is\w*FileIndexEntry\s*\(/,
      `${hook} keeps no local copy of the guard`,
    );
  }
});
