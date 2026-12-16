/**
 * PNG header reading and image-reference extraction for `scripts/docs-check.mjs`.
 *
 * WHY NO DEPENDENCY. The docs check runs in CI and on a release host; pulling a Markdown or image
 * parser in for two small jobs would be the only new dependency in the docs toolchain. The PNG
 * header is a fixed 8-byte signature followed by the IHDR chunk, so reading it directly is exact
 * and cheap.
 */

/** The eight bytes every PNG starts with. */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * @typedef {{ width: number, height: number, bytes: number }} PngReading
 * @typedef {{ target: string, line: number, image: boolean }} MarkdownReference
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

/** A target the check must not resolve on disk: an external URL, an anchor, or a data URI. */
/** @param {string} target @returns {boolean} */
export function isExternalTarget(target) {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target) || target.startsWith('data:');
}
