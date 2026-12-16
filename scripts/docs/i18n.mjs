/**
 * Translation-sync contract for `scripts/docs-check.mjs --scope i18n`.
 *
 * WHY IT EXISTS. The seven README translations under `docs/` are the only copy of the landing page
 * in another language, and nothing mechanical stopped them from silently falling behind the English
 * README. A section could disappear, a screenshot could be dropped, a relative link could rot, or
 * the old three-CLI narrative could come back, and every check stayed green because the file still
 * existed. This module pins each translation to the English SHAPE: the heading-level sequence, the
 * image reference set, the relative-link set, the language switcher, the provider table and the
 * sync banner. The translated WORDS belong to the translator; the structure belongs to the product.
 *
 * The source of truth is the repository root `README.md`. The translations live in `docs/`, so their
 * links are written from there (`../README.md`, `./user/…`) and are compared after being resolved
 * back to a repo-relative path — that is what makes the two sets comparable.
 *
 * USAGE
 *   node scripts/docs-check.mjs --scope i18n [--root <dir>] [--json]
 *
 * EXIT CODES (via docs-check): 0 = every language matches; 1 = findings, each naming the file and
 * the shape that drifted; 2 = usage error.
 */

import fs from 'node:fs';
import path from 'node:path';

import { isExternalTarget, listMarkdownReferences } from './images.mjs';

/** The translations this contract owns. A new language file is not checked until it is listed. */
export const LANGUAGES = ['de', 'ja', 'ko', 'ru', 'tr', 'zh-CN', 'zh-TW'];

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

/** `docs/README.<lang>.md` for one of the languages this contract owns. */
const LANGUAGE_FILE_RE = new RegExp(`^docs/README\\.(${LANGUAGES.join('|')})\\.md$`);

/** @typedef {{ level: number, text: string, line: number }} Heading */
/** @typedef {{ target: string, line: number, image: boolean }} Reference */
/** @typedef {{ problems: string[], languages: number, headings: number, images: number, links: number }} I18nReport */

/** Markdown headings, fence-aware so a `#` comment inside a code block is not a heading. */
/** @param {string} markdown @returns {Heading[]} */
function parseHeadings(markdown) {
  /** @type {Heading[]} */
  const headings = [];
  let fenced = false;
  markdown.split('\n').forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    const match = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (match) headings.push({ level: match[1].length, text: match[2], line: index + 1 });
  });
  return headings;
}

/**
 * The hero block is raw HTML (Markdown does not render inside a `<div>`), so its `<a href>` and
 * `<img src>`/`<source srcset>` references have to be read separately from Markdown syntax.
 */
/** @param {string} markdown @returns {Reference[]} */
function listHtmlReferences(markdown) {
  /** @type {Reference[]} */
  const references = [];
  /** @param {RegExp} pattern @param {boolean} image */
  const collect = (pattern, image) => {
    let match;
    while ((match = pattern.exec(markdown)) !== null) {
      const line = markdown.slice(0, match.index).split('\n').length;
      const raw = match[1].trim();
      const target = image ? raw.split(',')[0].trim().split(/\s+/)[0] : raw;
      references.push({ target, line, image });
    }
  };
  collect(/<a\b[^>]*?\bhref\s*=\s*"([^"]+)"/gi, false);
  collect(/<(?:img|source)\b[^>]*?\b(?:src|srcset)\s*=\s*"([^"]+)"/gi, true);
  return references;
}

/** Resolves a target against its file and returns it repo-root-relative, POSIX-separated. */
/** @param {string} root @param {string} filePath @param {string} target @returns {string} */
function resolveRelative(root, filePath, target) {
  const withoutFragment = target.split('#')[0];
  const unwrapped = withoutFragment.replace(/^<(.*)>$/, '$1');
  const absolute = unwrapped.startsWith('/')
    ? path.join(root, unwrapped.slice(1))
    : path.resolve(path.dirname(filePath), decodeURIComponent(unwrapped));
  return path.relative(root, absolute).split(path.sep).join('/');
}

/** @param {string} text @returns {string} */
function slugify(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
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

/** The supported-agents section body: located by name in English, by ordinal in a translation. */
/** @param {string} markdown @param {number} ordinal @returns {string} */
function agentSection(markdown, ordinal) {
  return h2Bodies(markdown)[ordinal] ?? '';
}

/**
 * Classifies every reference in one file into images, content links and language-switcher links,
 * each already resolved to a repo-relative path (or left as an external URL).
 */
/** @param {string} root @param {string} filePath @returns {{ markdown: string, headings: Heading[], images: string[], links: string[], language: string[], anchors: string[] }} */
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

/** Every issue the seven translations have against the English README. */
/** @param {string} root @returns {I18nReport} */
export function validateI18n(root) {
  /** @type {string[]} */
  const problems = [];
  const report = { problems, languages: LANGUAGES.length, headings: 0, images: 0, links: 0 };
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
  const sourceLevels = source.headings.map((heading) => heading.level);
  const agentOrdinal = source.headings.filter((heading) => heading.level === 2).findIndex((heading) => heading.text === 'Supported agents');
  const sourceAgents = agentOrdinal === -1 ? '' : agentSection(source.markdown, agentOrdinal);
  /** @type {string[]} */
  const providerIds = [];
  for (const match of sourceAgents.matchAll(/`([a-z][a-z0-9]*)`/g)) {
    if (!providerIds.includes(match[1])) providerIds.push(match[1]);
  }
  if (providerIds.length === 0) problems.push('README.md: Supported agents carries no backticked runtime ids to compare against');
  const englishSwitcher = [...new Set(source.language)].sort();
  const expectedSwitcher = LANGUAGES.map((language) => `docs/README.${language}.md`).sort();
  compareSet('README.md', englishSwitcher, expectedSwitcher, 'language switcher', problems);

  for (const language of LANGUAGES) {
    const name = `docs/README.${language}.md`;
    const filePath = path.join(root, 'docs', `README.${language}.md`);
    if (!fs.existsSync(filePath)) {
      problems.push(`${name}: missing`);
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
    const switcher = [...new Set(target.language)].sort();
    compareSet(
      name,
      switcher,
      ['README.md', ...LANGUAGES.filter((other) => other !== language).map((other) => `docs/README.${other}.md`)].sort(),
      'language switcher',
      problems,
    );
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
