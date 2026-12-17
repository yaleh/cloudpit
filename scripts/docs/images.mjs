/**
 * Markdown reference extraction, target resolution and PNG header reading for `scripts/docs-check.mjs`.
 *
 * WHY NO DEPENDENCY. The docs check runs in CI and on a release host; pulling a Markdown or image
 * parser in for two small jobs would be the only new dependency in the docs toolchain. The PNG
 * header is a fixed 8-byte signature followed by the IHDR chunk, so reading it directly is exact
 * and cheap.
 *
 * WHY THE INTERNAL-RECORD EXCLUSION LIVES HERE. `docs/README.md` labels proposals, plans, evidence,
 * experiments, analysis and prototypes as dated internal records whose paths are history. Their
 * links may point at files that existed on the record's date; the product docs are what must stay
 * live. Every Markdown scan (links, images, facts, i18n) starts from the same file list.
 */

import fs from 'node:fs';
import path from 'node:path';

/** The eight bytes every PNG starts with. */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Directories under `docs/` that hold dated internal records, not product documentation. */
const INTERNAL_RECORD_DIRS = new Set(['proposals', 'plans', 'evidence', 'experiments', 'analysis', 'prototypes']);

/**
 * @typedef {{ width: number, height: number, bytes: number }} PngReading
 * @typedef {{ target: string, line: number, image: boolean }} MarkdownReference
 * @typedef {{ level: number, text: string, line: number }} Heading
 * @typedef {{ file: string, line: number, target: string, reason: string }} Finding
 */

/** @param {Buffer} buffer @returns {boolean} */
export function isPng(buffer) {
  return buffer.length >= PNG_SIGNATURE.length && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
}

/**
 * Reads the dimensions out of a PNG's IHDR chunk, or answers null when the bytes are not a PNG or
 * the header is truncated. `bytes` is the whole file length so a zero-byte or header-only file is
 * still distinguishable at the call site.
 */
/** @param {Buffer} buffer @returns {PngReading | null} */
export function readPngHeader(buffer) {
  if (!isPng(buffer) || buffer.length < 24) return null;
  // Bytes 8..11 are the IHDR chunk length, 12..15 the type ("IHDR"), 16..19 width, 20..23 height.
  if (buffer.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), bytes: buffer.length };
}

/**
 * Extracts inline Markdown links and images, one entry per occurrence, with the 1-based line
 * number. Reference-style links (`[text][ref]`) are deliberately not resolved here: the docs
 * corpus uses inline links, and a resolver that half-implements reference links would report
 * broken links that are not broken.
 */
/** @param {string} markdown @returns {MarkdownReference[]} */
export function listMarkdownReferences(markdown) {
  /** @type {MarkdownReference[]} */
  const references = [];
  const pattern = /(!?)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match;
  let line = 1;
  let consumed = 0;
  while ((match = pattern.exec(markdown)) !== null) {
    for (let index = consumed; index < match.index; index += 1) {
      if (markdown[index] === '\n') line += 1;
    }
    consumed = match.index;
    references.push({ target: match[2], line, image: match[1] === '!' });
  }
  return references;
}

/**
 * HTML-syntax references the landing page needs because Markdown does not render inside a raw
 * `<div>` block: `<a href>` for the entry links and `<img>`/`<source>` for the hero `<picture>`.
 * Markdown image and link syntax is read by `listMarkdownReferences`; this covers the HTML half.
 */
/** @param {string} markdown @returns {MarkdownReference[]} */
export function listHtmlReferences(markdown) {
  /** @type {MarkdownReference[]} */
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

/** A target the check must not resolve on disk: an external URL, an anchor, or a data URI. */
/** @param {string} target @returns {boolean} */
export function isExternalTarget(target) {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target) || target.startsWith('data:');
}

/** Resolves a Markdown target against its file (and repo-root-relative `/…` targets). */
/** @param {string} root @param {string} filePath @param {string} target @returns {string} */
export function resolveTarget(root, filePath, target) {
  const withoutFragment = target.split('#')[0];
  const unwrapped = withoutFragment.replace(/^<(.*)>$/, '$1');
  return unwrapped.startsWith('/')
    ? path.join(root, unwrapped.slice(1))
    : path.resolve(path.dirname(filePath), decodeURIComponent(unwrapped));
}

/** Every product Markdown file the checks own: the root README plus `docs/**` minus internal records. */
/** @param {string} root @returns {string[]} */
export function collectMarkdownFiles(root) {
  /** @type {string[]} */
  const files = [];
  const readme = path.join(root, 'README.md');
  if (fs.existsSync(readme)) files.push(readme);
  /** @param {string} directory @param {boolean} topLevel */
  const walk = (directory, topLevel) => {
    let entries = [];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (topLevel && INTERNAL_RECORD_DIRS.has(entry.name)) continue;
        walk(entryPath, false);
      } else if (entry.isFile() && entry.name.endsWith('.md')) files.push(entryPath);
    }
  };
  walk(path.join(root, 'docs'), true);
  return files;
}

/** Markdown headings, fence-aware so a `#` comment inside a code block is not a heading. */
/** @param {string} markdown @returns {Heading[]} */
export function parseHeadings(markdown) {
  /** @type {Heading[]} */
  const headings = [];
  let fenced = false;
  const lines = markdown.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const match = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (match) headings.push({ level: match[1].length, text: match[2], line: index + 1 });
  }
  return headings;
}

/** @param {string} text @returns {string} */
export function slugify(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

/** @param {string} slug @returns {string} */
export function collapseHyphens(slug) {
  return slug.replace(/-{2,}/g, '-');
}

/** The `images` scope: every relative image in product Markdown resolves to a non-empty PNG. */
/** @param {string} root @returns {Finding[]} */
export function runImages(root) {
  /** @type {Finding[]} */
  const findings = [];
  for (const filePath of collectMarkdownFiles(root)) {
    const markdown = fs.readFileSync(filePath, 'utf8');
    for (const reference of listMarkdownReferences(markdown)) {
      if (!reference.image || isExternalTarget(reference.target)) continue;
      const resolved = resolveTarget(root, filePath, reference.target);
      if (!fs.existsSync(resolved)) {
        findings.push({ file: filePath, line: reference.line, target: reference.target, reason: 'missing-image-file' });
        continue;
      }
      if (!resolved.toLowerCase().endsWith('.png')) continue;
      const header = readPngHeader(fs.readFileSync(resolved));
      if (header === null) {
        findings.push({ file: filePath, line: reference.line, target: reference.target, reason: 'not-a-png' });
      } else if (header.width === 0 || header.height === 0 || header.bytes === 0) {
        findings.push({
          file: filePath,
          line: reference.line,
          target: reference.target,
          reason: `empty-png:${header.width}x${header.height}`,
        });
      }
    }
  }
  return findings;
}
