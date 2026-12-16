/**
 * Translation-sync contract for `scripts/docs-check.mjs --scope i18n`.
 *
 * WHY IT EXISTS. The README translations under `docs/` are the only copy of the landing page in
 * another language, and nothing mechanical stopped them from silently falling behind the English
 * README. A section could disappear, a screenshot could be dropped, a relative link could rot, or
 * the old three-CLI narrative could come back, and every check stayed green because the file still
 * existed. This module pins each translation to the English SHAPE: the heading-level sequence, the
 * image reference set, the relative-link set, the provider table and the sync banner. The
 * translated WORDS belong to the translator; the structure belongs to the product.
 *
 * The source of truth is the repository root `README.md`. The translations live in `docs/`, so their
 * links are written from there (`../README.md`, `./user/…`) and are compared after being resolved
 * back to a repo-relative path. The language list is read from `src/modules/i18n/locales` on every
 * run, so a new locale or a new translation file is seen without editing this file.
 *
 * USAGE
 *   node scripts/docs-check.mjs --scope i18n [--root <dir>] [--json]
 *
 * EXIT CODES (via docs-check): 0 = every translation matches; 1 = findings, each naming the file
 * and the shape that drifted; 2 = usage error.
 */

import fs from 'node:fs';
import path from 'node:path';

import {
  isExternalTarget,
  listHtmlReferences,
  listMarkdownReferences,
  parseHeadings,
  resolveTarget,
  slugify,
} from './images.mjs';
import { readLocaleCodes } from './fact-readers.mjs';

/** The banner marker every translation must carry at the top of the file. */
export const BANNER_MARKER = '<!-- cloudpit-translation-banner -->';

/** Old narrative that must not come back into a translation. */
const FORBIDDEN_TRANSLATION_TEXT = [
  'follows the upstream README',
  'public/screenshots/',
  'Claude Code UI',
  'CloudCLI UI',
  'cloudcli.ai',
];

/** `docs/README.<lang>.md` for a language code. */
const LANGUAGE_FILE_RE = /^docs\/README\.([a-z]{2}(?:-[A-Za-z]{2})?)\.md$/;

/** @typedef {{ target: string, line: number, image: boolean }} Reference */
/** @typedef {{ problems: string[], languages: number, headings: number, images: number, links: number }} I18nReport */

/** The languages that should have a translation: locale directories minus English. */
/** @param {string} root @returns {string[]} */
export function translationLanguages(root) {
  return readLocaleCodes(root).filter((code) => code !== 'en');
}

/** Resolves a target against its file and returns it repo-root-relative, POSIX-separated. */
/** @param {string} root @param {string} filePath @param {string} target @returns {string} */
function resolveRelative(root, filePath, target) {
  return path.relative(root, resolveTarget(root, filePath, target)).split(path.sep).join('/');
}

/**
 * Splits a file into its H2 sections in document order. The English README locates a section by
 * name; a translation is read at the same ordinal, so translated headings stay free-form.
 */
/** @param {string} markdown @returns {string[]} */
function h2Bodies(markdown) {
  /** @type {string[][]} */
  const bodies = [];
  /** @type {string[] | null} */
  let current = null;
  let fenced = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const match = !fenced && /^##\s+(.*?)\s*#*\s*$/.exec(line);
    if (match) {
      current = [];
      bodies.push(current);
      continue;
    }
    current?.push(line);
  }
  return bodies.map((body) => body.join('\n'));
}

/** @param {string} markdown @param {number} ordinal @returns {string} */
function agentSection(markdown, ordinal) {
  return h2Bodies(markdown)[ordinal] ?? '';
}

/**
 * Classifies every reference in one file into images, content links and language-switcher links,
 * each already resolved to a repo-relative path (or left as an external URL).
 */
/** @param {string} root @param {string} filePath @returns {{ markdown: string, headings: import('./images.mjs').Heading[], images: string[], links: string[], language: string[], anchors: string[] }} */
function readFile(root, filePath) {
  const markdown = fs.readFileSync(filePath, 'utf8');
  const headings = parseHeadings(markdown);
  /** @type {string[]} */
  const images = [];
  /** @type {string[]} */
  const links = [];
  /** @type {string[]} */
  const language = [];
  /** @type {string[]} */
  const anchors = [];
  for (const reference of [...listMarkdownReferences(markdown), ...listHtmlReferences(markdown)]) {
    if (!reference.image && reference.target.startsWith('#')) {
      anchors.push(reference.target.slice(1));
      continue;
    }
    if (reference.image) {
      images.push(isExternalTarget(reference.target) ? reference.target : resolveRelative(root, filePath, reference.target));
      continue;
    }
    if (isExternalTarget(reference.target)) {
      links.push(reference.target);
      continue;
    }
    const resolved = resolveRelative(root, filePath, reference.target);
    if (resolved === 'README.md' || LANGUAGE_FILE_RE.test(resolved)) language.push(resolved);
    else links.push(resolved);
  }
  return { markdown, headings, images, links, language, anchors };
}

/** @param {string[]} left @param {string[]} right @returns {boolean} */
function sameMultiset(left, right) {
  return [...left].sort().join('\n') === [...right].sort().join('\n');
}

/** @param {string} name @param {string[]} actual @param {string[]} expected @param {string} subject @param {string[]} problems */
function compareSet(name, actual, expected, subject, problems) {
  if (!sameMultiset(actual, expected)) {
    const missing = expected.filter((value) => !actual.includes(value));
    const extra = actual.filter((value) => !expected.includes(value));
    problems.push(
      `${name}: ${subject} drifted (missing ${JSON.stringify(missing)}, unexpected ${JSON.stringify(extra)})`,
    );
  }
}

/** The sync banner: marker, English link, source commit and source date. */
/** @param {string} name @param {string} markdown @param {string[]} problems */
function checkBanner(name, markdown, problems) {
  const index = markdown.indexOf(BANNER_MARKER);
  if (index === -1) {
    problems.push(`${name}: missing the translation banner ${BANNER_MARKER}`);
    return;
  }
  const lines = markdown.slice(index).split('\n');
  /** @type {string[]} */
  const block = [lines[0]];
  for (let cursor = 1; cursor < lines.length && lines[cursor].startsWith('>'); cursor += 1) block.push(lines[cursor]);
  const banner = block.join('\n');
  if (!/\]\(\.\.\/README\.md\)/.test(banner)) problems.push(`${name}: banner must link the English README as ../README.md`);
  if (!/source-commit:\s*[0-9a-f]{7,40}\b/.test(banner)) problems.push(`${name}: banner must record source-commit: <sha>`);
  if (!/source-date:\s*\d{4}-\d{2}-\d{2}\b/.test(banner)) problems.push(`${name}: banner must record source-date: YYYY-MM-DD`);
}

/** Every language link in a switcher must name a real translation file. */
/** @param {string} name @param {string[]} entries @param {string} root @param {string[]} languages @param {string[]} problems */
function checkSwitcherLinks(name, entries, root, languages, problems) {
  for (const entry of entries) {
    if (entry === 'README.md') continue;
    const code = LANGUAGE_FILE_RE.exec(entry)?.[1];
    if (!code || !languages.includes(code) || !fs.existsSync(path.join(root, entry))) {
      problems.push(`${name}: language switcher links ${entry}, which is not an existing translation for a known locale`);
    }
  }
}

/** Every issue the translations have against the English README. */
/** @param {string} root @returns {I18nReport} */
export function validateI18n(root) {
  const languages = translationLanguages(root);
  /** @type {string[]} */
  const problems = [];
  const report = { problems, languages: languages.length, headings: 0, images: 0, links: 0 };
  const sourcePath = path.join(root, 'README.md');
  if (!fs.existsSync(sourcePath)) {
    problems.push('README.md: missing — the translation source of truth');
    return report;
  }
  const source = readFile(root, sourcePath);
  report.headings = source.headings.length;
  report.images = source.images.length;
  report.links = source.links.length;
  if (source.images.length === 0 || source.links.length === 0) {
    problems.push('README.md: no images or links to compare against — the i18n scope would be vacuous');
    return report;
  }
  if (languages.length === 0) {
    problems.push('src/modules/i18n/locales: no non-English locale to check translations against');
    return report;
  }
  const sourceLevels = source.headings.map((heading) => heading.level);
  const agentOrdinal = source.headings.filter((heading) => heading.level === 2).findIndex((heading) => heading.text === 'Supported agents');
  const sourceAgents = agentOrdinal === -1 ? '' : agentSection(source.markdown, agentOrdinal);
  /** @type {string[]} */
  const providerIds = [];
  for (const match of sourceAgents.matchAll(/`([a-z][a-z0-9]*)`/g)) {
    if (!providerIds.includes(match[1])) providerIds.push(match[1]);
  }
  if (providerIds.length === 0) problems.push('README.md: Supported agents carries no backticked runtime ids to compare against');
  checkSwitcherLinks('README.md', source.language, root, languages, problems);

  for (const language of languages) {
    const name = `docs/README.${language}.md`;
    const filePath = path.join(root, 'docs', `README.${language}.md`);
    if (!fs.existsSync(filePath)) {
      problems.push(`${name}: missing translation for locale ${language}`);
      continue;
    }
    const target = readFile(root, filePath);
    checkBanner(name, target.markdown, problems);
    for (const forbidden of FORBIDDEN_TRANSLATION_TEXT) {
      if (target.markdown.includes(forbidden)) problems.push(`${name}: forbidden old-narrative text ${JSON.stringify(forbidden)}`);
    }
    const targetLevels = target.headings.map((heading) => heading.level);
    if (targetLevels.join(',') !== sourceLevels.join(',')) {
      problems.push(`${name}: heading-level sequence ${JSON.stringify(targetLevels)} differs from README.md ${JSON.stringify(sourceLevels)}`);
    }
    compareSet(name, target.images, source.images, 'image references', problems);
    compareSet(name, target.links, source.links, 'relative-link set', problems);
    checkSwitcherLinks(name, target.language, root, languages, problems);
    if (providerIds.length > 0) {
      const agents = agentOrdinal === -1 ? '' : agentSection(target.markdown, agentOrdinal);
      if (!/^\|\s*-{3,}/m.test(agents)) problems.push(`${name}: Supported agents is not a Markdown table`);
      for (const id of providerIds) {
        if (!agents.includes(`\`${id}\``)) problems.push(`${name}: Supported agents is missing runtime id \`${id}\``);
      }
    }
    for (const image of target.images) {
      if (isExternalTarget(image) || !image.startsWith('docs/screenshots/')) {
        problems.push(`${name}: image ${image} is outside docs/screenshots/`);
      } else if (!fs.existsSync(path.join(root, image))) {
        problems.push(`${name}: missing image ${image}`);
      }
    }
    for (const link of target.links) {
      if (isExternalTarget(link)) continue;
      if (!fs.existsSync(path.join(root, link))) problems.push(`${name}: missing link target ${link}`);
    }
    for (const anchor of target.anchors) {
      const anchors = target.headings.flatMap((heading) => [slugify(heading.text), slugify(heading.text).replace(/-{2,}/g, '-')]);
      if (!anchors.includes(anchor)) problems.push(`${name}: anchor #${anchor} matches no heading`);
    }
  }
  return report;
}
