import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/*
 * The interpolation contract, checked in both directions.
 *
 * A locale value declares the variables it needs with `{{name}}`. A call site supplies them with the
 * second argument of `t()`. Nothing in the stack compares the two, and the failure is silent: i18next
 * initialized with only `escapeValue: false` takes its `skipOnVariables` path when a declared variable
 * is missing and returns the template *verbatim*, so the user reads `Ready to use {{provider}} with
 * v4.1flash.` — a string the developer never wrote in any locale file. Two such defects shipped
 * (`providerSelection.readyPrompt.agy` omitted `provider`;
 * `architecture.curation.managerTitle` omitted `count`), and the existing locale tests could not see
 * either one because they assert *presence* (`typeof value === 'string'`, `value.length > 0`), not
 * agreement.
 *
 * So this file asserts agreement:
 *
 *   (a) every `t('literal.key', …)` in `src/` supplies each token that key declares in `en`;
 *   (b) every other locale's token set for a key equals `en`'s — a translator may not drop a variable
 *       the code interpolates, nor invent one it does not.
 *
 * Deliberate limits, each measured rather than assumed:
 *
 *   - A literal key with no `en` entry is SKIPPED, not failed. ~115 such keys are legitimate: they are
 *     resolved at runtime through `defaultValue` (`providerSelection.catalogLoading`, `fileTree.*`).
 *     A criterion that reds on those would be asserting that every key already exists, which is the
 *     opposite of how a key is introduced.
 *   - A non-literal key (`t(key)`, `t(`a.${b}`)`) and any options object carrying a spread or a
 *     computed key (`{...props}`, `{ [k]: v }`) are SKIPPED: the supplied set is not knowable by
 *     reading. 239 dynamic and 0 opaque sites today.
 *   - Both argument shapes are read: `t('key', { a })` and the string shorthand
 *     `t('key', 'Default with {{a}}', { a })`, which is common here (8 three-argument sites).
 *   - A key that exists in more than one namespace passes when it is satisfied in the namespace the
 *     file binds with `useTranslation('ns')`; for files that bind none, any namespace supplying the
 *     tokens is enough. Only 12 keys are ambiguous, and only `loading` differs between its two homes
 *     (codeEditor wants `{{fileName}}`, consent wants nothing), so the union would hide a real
 *     omission in either.
 *   - `<Trans>` is out of scope: exactly one site uses it and it passes `values={…}` explicitly, so
 *     there is no omission for it to hide.
 */

const SRC_ROOT = resolve(process.cwd(), 'src');
const LOCALES_DIR = join(SRC_ROOT, 'modules', 'i18n', 'locales');
const TOKEN_PATTERN = /\{\{\s*([\w.-]+)\s*\}\}/g;

/** The interpolation variables a locale value declares, as a sorted array. */
function interpolationTokens(value: unknown): string[] {
  return [...new Set([...String(value).matchAll(TOKEN_PATTERN)].map((match) => match[1]))].sort();
}

/** One namespace flattened to `dotted.path -> value`; arrays are never translation values here. */
function flattenNamespace(tree: Record<string, unknown>, prefix = '', out: Record<string, unknown> = {}) {
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      flattenNamespace(value as Record<string, unknown>, path, out);
    } else {
      out[path] = value;
    }
  }
  return out;
}

/** Every namespace pack a locale ships, keyed by file stem. Enumerated from disk, never hardcoded. */
export function readLocalePacks(locale: string): Record<string, Record<string, unknown>> {
  const dir = join(LOCALES_DIR, locale);
  const packs: Record<string, Record<string, unknown>> = {};
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    packs[file.slice(0, -'.json'.length)] = flattenNamespace(
      JSON.parse(readFileSync(join(dir, file), 'utf8')) as Record<string, unknown>,
    );
  }
  return packs;
}

/** The shipped locale directory names, read from disk so a new pack joins the contract by existing. */
function listLocales(): string[] {
  return readdirSync(LOCALES_DIR)
    .filter((entry) => statSync(join(LOCALES_DIR, entry)).isDirectory())
    .sort();
}

type EnglishEntry = {
  /** Namespace whose pack declares the key. */
  namespace: string;
  /** Tokens the English value declares; the only tokens the call site must supply. */
  tokens: string[];
};

/** `key -> entries`, one per namespace that declares it. */
function buildEnglishIndex(): Map<string, EnglishEntry[]> {
  const index = new Map<string, EnglishEntry[]>();
  for (const [namespace, pack] of Object.entries(readLocalePacks('en'))) {
    for (const [key, value] of Object.entries(pack)) {
      const entries = index.get(key) ?? [];
      entries.push({ namespace, tokens: interpolationTokens(value) });
      index.set(key, entries);
    }
  }
  return index;
}

/** Every non-test `.ts`/`.tsx` file under `src/`. Tests own fixtures with deliberate raw placeholders. */
function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'tests' || entry.name === '__tests__') continue;
      walkSourceFiles(path, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

/**
 * Blank out comments, keeping string literals and line count intact.
 *
 * Without this, a commented-out `t('key')` would be judged as a live call site. The alternative — a
 * per-line heuristic — breaks on a block comment around a JSX block, so the scan walks characters.
 */
function stripComments(source: string): string {
  let out = '';
  let index = 0;
  let quote: string | null = null;
  while (index < source.length) {
    const char = source[index];
    if (quote !== null) {
      out += char;
      if (char === '\\') {
        out += source[index + 1] ?? '';
        index += 2;
        continue;
      }
      if (char === quote) quote = null;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      out += char;
      index += 1;
      continue;
    }
    if (char === '/' && source[index + 1] === '/') {
      while (index < source.length && source[index] !== '\n') {
        out += ' ';
        index += 1;
      }
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2);
      const stop = end === -1 ? source.length : end + 2;
      for (let cursor = index; cursor < stop; cursor += 1) out += source[cursor] === '\n' ? '\n' : ' ';
      index = stop;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/** The text of the `{ … }` object literal opening at `openIndex`, or null when it never closes. */
function readObjectLiteral(source: string, openIndex: number): string | null {
  let depth = 0;
  let quote: string | null = null;
  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];
    if (quote !== null) {
      if (char === '\\') index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex + 1, index);
    }
  }
  return null;
}

/**
 * The property names supplied at the TOP level of an object literal, plus whether the object can be
 * read at all: a spread, a computed key, or a shorthand whose value is itself destructuring makes the
 * supplied set open-ended, so the caller must skip rather than guess.
 */
function topLevelPropertyNames(body: string): { names: string[]; opaque: boolean } {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (quote !== null) {
      if (char === '\\') index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      continue;
    }
    if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(body.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(body.slice(start));

  const names: string[] = [];
  let opaque = false;
  for (const raw of parts) {
    const part = raw.trim();
    if (part === '') continue;
    if (part.startsWith('...') || part.startsWith('[')) {
      opaque = true;
      continue;
    }
    const named = /^([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(part);
    if (named) names.push(named[1]);
  }
  return { names, opaque };
}

type CallSite = {
  file: string;
  line: number;
  key: string;
  /** Namespaces the file binds with `useTranslation('ns')`; empty when it binds none. */
  boundNamespaces: string[];
  /** Tokens the call site supplies; null when the set cannot be read statically. */
  supplied: Set<string> | null;
};

/** Every literal-key `t(…)` call under `src/`, with the tokens its arguments supply. */
function collectCallSites(): CallSite[] {
  const sites: CallSite[] = [];
  for (const file of walkSourceFiles(SRC_ROOT)) {
    const source = stripComments(readFileSync(file, 'utf8'));
    const boundNamespaces = [...source.matchAll(/useTranslation\(\s*(['"])([^'"\n]*)\1/g)].map(
      (match) => match[2],
    );
    for (const match of source.matchAll(/\bt\(\s*(['"])([^'"\n]+)\1/g)) {
      const key = match[2];
      if (key.includes(':')) continue; // `t('ns:key')`: the namespace is explicit, the key is not ours to index.
      const line = source.slice(0, match.index).split('\n').length;
      let index = match.index + match[0].length;
      const skipSpace = () => {
        while (index < source.length && /\s/.test(source[index])) index += 1;
      };
      skipSpace();
      let supplied: Set<string> | null = new Set();

      if (source[index] === ',') {
        index += 1;
        skipSpace();
        // The string shorthand: `t('key', 'Default text', { a, b })`. A default string supplies nothing.
        if (source[index] === '"' || source[index] === "'" || source[index] === '`') {
          const quote = source[index];
          index += 1;
          while (index < source.length && source[index] !== quote) {
            if (source[index] === '\\') index += 1;
            index += 1;
          }
          index += 1;
          skipSpace();
          if (source[index] === ',') {
            index += 1;
            skipSpace();
          }
        }
        if (source[index] === '{') {
          const body = readObjectLiteral(source, index);
          if (body === null) {
            supplied = null;
          } else {
            const { names, opaque } = topLevelPropertyNames(body);
            supplied = opaque ? null : new Set(names);
          }
        } else if (source[index] !== ')') {
          supplied = null; // an options variable/expression: unreadable
        }
      } else if (source[index] !== ')') {
        supplied = null; // a key expression after the literal, e.g. `t('a' + suffix)`
      }

      sites.push({ file, line, key, boundNamespaces, supplied });
    }
  }
  return sites;
}

describe('locale interpolation contract', () => {
  const englishIndex = buildEnglishIndex();
  const callSites = collectCallSites();
  const locales = listLocales();

  // Guard against a vacuous pass: an empty index or a scanner that found no `t()` call would make
  // every assertion below trivially true.
  it('indexes the English packs and finds the call sites it is supposed to judge', () => {
    expect(englishIndex.size).toBeGreaterThan(2000);
    expect(callSites.length).toBeGreaterThan(2000);
    expect(locales).toContain('en');
    expect(locales.length).toBeGreaterThan(1);
  });

  /*
   * Direction (a): the call site must supply what the template declares.
   *
   * A key that namespaces disagree about is judged against the namespace this file binds, then against
   * any namespace that declares it — never against a union, which would let `{{fileName}}` count as
   * supplied for the consent dialog's plan `loading` because the code editor's copy asks for it.
   */
  it('supplies every token the English template declares, at every literal-key call site', () => {
    const offenders: string[] = [];

    for (const site of callSites) {
      if (site.supplied === null) continue;
      let entries = englishIndex.get(site.key);
      if (entries === undefined) {
        // i18next resolves a plural call (`t('x', { count })`) to `x_one`/`x_other`, so a template
        // declared only as a plural pair still constrains its call site.
        const plural = [englishIndex.get(`${site.key}_one`), englishIndex.get(`${site.key}_other`)];
        entries = plural.filter((entry): entry is EnglishEntry[] => entry !== undefined).flat();
      }
      if (entries === undefined || entries.length === 0) continue; // resolved at runtime via defaultValue

      const bound = entries.filter(
        (entry) => site.boundNamespaces.length === 0 || site.boundNamespaces.includes(entry.namespace),
      );
      const candidates = bound.length > 0 ? bound : entries;

      // The call site satisfies ONE namespace: the one its `t` resolves against. The closest
      // candidate is the fairest reading; a miss in all of them is the defect.
      const best = candidates
        .map((entry) => ({
          namespace: entry.namespace,
          missing: entry.tokens.filter((token) => !site.supplied?.has(token)),
        }))
        .sort((left, right) => left.missing.length - right.missing.length)[0];

      if (best.missing.length > 0) {
        offenders.push(
          `${relative(SRC_ROOT, site.file)}:${site.line} t('${site.key}') [${candidates
            .map((entry) => `${entry.namespace}:${entry.tokens.join('|')}`)
            .join(' ')}] is missing {${best.missing.join(', ')}}`,
        );
      }
    }

    expect(offenders).toEqual([]);
  });

  /*
   * Direction (b): a locale may not change the variable set.
   *
   * Dropping `{{provider}}` from one translation is the same bug from the other side — the code keeps
   * passing a value that nothing renders, and the sentence silently loses a word. Adding a token is
   * worse: it renders as a raw `{{name}}` for every user of that language, since nothing supplies it.
   * Compared per namespace, because keys repeat across packs (`loading`) and the pack a call site
   * resolves against decides which template is real.
   */
  it('keeps every locale token set identical to English, namespace by namespace', () => {
    const english = readLocalePacks('en');
    const mismatches: string[] = [];

    for (const locale of locales) {
      if (locale === 'en') continue;
      const packs = readLocalePacks(locale);
      for (const [namespace, pack] of Object.entries(packs)) {
        const reference = english[namespace];
        if (reference === undefined) continue; // a namespace English does not ship
        for (const [key, value] of Object.entries(pack)) {
          if (!(key in reference)) continue; // a key English does not declare
          const expected = interpolationTokens(reference[key]).join(',');
          const actual = interpolationTokens(value).join(',');
          if (expected !== actual) {
            mismatches.push(`${locale}/${namespace}.json ${key}: en={${expected}} ${locale}={${actual}}`);
          }
        }
      }
    }

    expect(mismatches).toEqual([]);
  });

  /*
   * The specific shape the merge retired: `providerSelection.readyPrompt` was one entry per provider
   * (7 map keys across 12 packs, 84 of them byte-identical modulo the provider name), which is how the
   * `agy` entry came to declare `{{provider}}` while every call site passed only `model`. Pinned so a
   * per-provider key cannot come back: it can only be added together with a call site that reads it,
   * and direction (a) would then judge that call site.
   */
  it('keeps providerSelection.readyPrompt a single template, never a per-provider map', () => {
    for (const locale of locales) {
      const chat = readLocalePacks(locale).chat;
      const ready = chat?.['providerSelection.readyPrompt'];
      expect(typeof ready, `${locale}: providerSelection.readyPrompt must be one string`).toBe('string');
      expect(interpolationTokens(ready), `${locale}: provider/model are the only variables`).toEqual([
        'model',
        'provider',
      ]);
    }
  });
});
