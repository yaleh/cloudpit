/**
 * AC-5 criterion: the shared e2e `webServer` pair is pinned to the single-user escape hatch.
 *
 * ADR-008 made multi-user the shared-instance DEFAULT (`resolveSharedInstanceMode`: unset, blank
 * or unknown resolves ENABLED). Playwright MERGES each `webServer.env` onto `process.env`, so a
 * shared pair that leaves `SHARED_INSTANCE` out now boots a throwaway multi-user server — no
 * Owner and no `SHARED_INSTANCE_SESSION_SECRET` — which exits 1 inside `server/main.ts` before
 * `/health` ever answers. The criterion then dies at boot with `test-results/.last-run.json`
 * reporting `failedTests: []`, not one assertion run.
 *
 * The pin that prevents this is a literal `SHARED_INSTANCE: '0'` in the server webServer's env
 * block of `playwright.config.ts`. This file reads that config as TEXT and asserts the pin
 * structurally, because the failure is a config-evaluation one no e2e spec can observe (the
 * server never starts, so there is no page to drive). It is deliberately NOT a bare grep for
 * `SHARED_INSTANCE`: that word also appears in the config's comments (the self-spawned
 * `SHARED_INSTANCE=1` arms and this pin's own doc comment), so the reader locates the shared
 * server's `env` object by its `DATABASE_PATH` anchor and inspects only that block.
 *
 * Arms:
 *   1. the anchored block assigns `SHARED_INSTANCE` a STRING LITERAL equal to the single-user
 *      escape value `0`, and the assignment is not computed from `process.env`;
 *   2. the same reader, handed an in-memory copy with the pin line deleted, reports the key
 *      ABSENT — the falsifying form must red;
 *   3. no `SHARED_INSTANCE` anywhere in the config is read from `process.env` (AC2's second
 *      half), so the value can never come from the invoking shell.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/auth/tests/e2e-shared-server-single-user.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const APPLICATION_ROOT = path.resolve(TEST_DIR, '../../../..');
const PLAYWRIGHT_CONFIG_PATH = path.join(APPLICATION_ROOT, 'playwright.config.ts');

/**
 * The shared server env block's anchor: the database the throwaway server is pointed at. The
 * client webServer has no such line, so this occurs once in the config.
 */
const SERVER_ENV_ANCHOR = "DATABASE_PATH: path.join(dataDir, 'auth.db')";

/** The one-release single-user spelling (`server/modules/auth/shared-instance/mode.ts`). */
const SINGLE_USER_VALUE = '0';

type SharedInstancePin = {
  /** Did the anchored env block assign `SHARED_INSTANCE` at all? */
  present: boolean;
  /** The string-literal value when the assignment is a literal; `null` otherwise. */
  value: string | null;
  /** Is the assignment (or another reference on its right-hand side) a `process.env` read? */
  fromProcessEnv: boolean;
};

/**
 * Blanks `//` and block comments while keeping every newline, so a comment that names the key
 * can never be mistaken for an assignment and the line structure stays readable.
 */
function stripComments(source: string): string {
  let result = '';
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '/' && source[index + 1] === '/') {
      const lineEnd = source.indexOf('\n', index);
      if (lineEnd < 0) {
        return result;
      }
      index = lineEnd; // keep the newline for the next iteration
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      const close = source.indexOf('*/', index + 2);
      const end = close < 0 ? source.length : close + 2;
      result += source.slice(index, end).replace(/[^\n]/g, ' ');
      index = end;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      const quote = char;
      let cursor = index + 1;
      while (cursor < source.length) {
        if (source[cursor] === '\\') {
          cursor += 2;
          continue;
        }
        if (source[cursor] === quote) {
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      result += source.slice(index, cursor);
      index = cursor;
      continue;
    }
    result += char;
    index += 1;
  }
  return result;
}

/**
 * The `env: { … }` object that encloses the shared server's `DATABASE_PATH` anchor.
 *
 * Walks braces from that `{` while skipping string/template literals (a template literal's
 * `${…}` must not close the object early) and returns the block INCLUDING its braces. Anchoring
 * on the database line rather than the key name is what keeps the reader pointed at the shared
 * pair even though the word `SHARED_INSTANCE` appears elsewhere in comments.
 */
function extractServerEnvBlock(code: string, anchor: string): string | null {
  const anchorIndex = code.indexOf(anchor);
  if (anchorIndex < 0) {
    return null;
  }
  const envIndex = code.lastIndexOf('env: {', anchorIndex);
  if (envIndex < 0) {
    return null;
  }
  const openIndex = code.indexOf('{', envIndex);
  let depth = 0;
  let index = openIndex;
  while (index < code.length) {
    const char = code[index];
    if (char === '"' || char === "'" || char === '`') {
      const quote = char;
      let cursor = index + 1;
      while (cursor < code.length) {
        if (code[cursor] === '\\') {
          cursor += 2;
          continue;
        }
        if (code[cursor] === quote) {
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      index = cursor;
      continue;
    }
    if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return code.slice(openIndex, index + 1);
      }
    }
    index += 1;
  }
  return null;
}

/** Structural reading of the shared server's `SHARED_INSTANCE` pin. */
function readSharedInstancePin(source: string): SharedInstancePin {
  const code = stripComments(source);
  const block = extractServerEnvBlock(code, SERVER_ENV_ANCHOR);
  if (block === null) {
    return { present: false, value: null, fromProcessEnv: false };
  }
  const assignment = /(?:^|[\s,{])SHARED_INSTANCE\s*:\s*(?<expression>[^,\n}]+)/.exec(block);
  if (assignment === null) {
    return { present: false, value: null, fromProcessEnv: false };
  }
  const expression = assignment.groups?.expression?.trim() ?? '';
  const literal = /^(['"`])([^'"`]*)\1$/.exec(expression);
  return {
    present: true,
    value: literal === null ? null : (literal[2] ?? ''),
    fromProcessEnv: /process\.env/.test(expression),
  };
}

const configSource = readFileSync(PLAYWRIGHT_CONFIG_PATH, 'utf8');

test('the shared e2e server env block pins SHARED_INSTANCE to the single-user escape value', () => {
  assert.ok(
    configSource.includes(SERVER_ENV_ANCHOR),
    `the shared server env anchor moved; the reader must be re-pointed: ${SERVER_ENV_ANCHOR}`,
  );
  const pin = readSharedInstancePin(configSource);
  assert.equal(
    pin.present,
    true,
    'the shared webServer env must assign SHARED_INSTANCE explicitly — an omission inherits the multi-user default',
  );
  assert.equal(
    pin.value,
    SINGLE_USER_VALUE,
    "SHARED_INSTANCE must be the literal string '0' (the single-user escape hatch)",
  );
  assert.equal(
    pin.fromProcessEnv,
    false,
    'SHARED_INSTANCE must be a literal, never a process.env read',
  );
});

test('the reader reports the pin absent when the assignment is deleted (falsifying form)', () => {
  const withoutPin = configSource
    .split('\n')
    .filter((line) => !/^\s*SHARED_INSTANCE\s*:/.test(line))
    .join('\n');
  assert.notEqual(withoutPin, configSource, 'the pin line the deletion arm targets was not found');
  const pin = readSharedInstancePin(withoutPin);
  assert.equal(pin.present, false, 'deleting the pin must make the reader report it absent');
});

test('no SHARED_INSTANCE value in playwright.config.ts is read from process.env', () => {
  const code = stripComments(configSource);
  assert.doesNotMatch(
    code,
    /SHARED_INSTANCE\s*:\s*process\.env/,
    'the shared server must not inherit SHARED_INSTANCE from the invoking shell',
  );
  assert.doesNotMatch(
    code,
    /process\.env(?:\.SHARED_INSTANCE\b|\[['"]SHARED_INSTANCE['"]\])/,
    'playwright.config.ts must not read process.env.SHARED_INSTANCE anywhere',
  );
});
