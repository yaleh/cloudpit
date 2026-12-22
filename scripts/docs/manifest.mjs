/**
 * The screenshot manifest contract: the fixed slugs, per-image provenance, the fields every entry must carry, the
 * forbidden-text patterns, and the validator `scripts/docs-check.mjs --scope screenshots` runs.
 *
 * WHY A SEPARATE MODULE. The capture driver writes the manifest and the docs check reads it; a
 * contract that only lived in the writer would let the reader drift from the writer. Both import
 * this file, so a field rename breaks compilation of the writer and the check in one place.
 *
 * THE KEY IS PART OF THE CONTRACT. The entries live under `shots` (the key the goal criterion
 * reads) and `buildManifest()` also mints the `screenshots` alias from the same array for older
 * readers. Producers must go through `buildManifest()`; the validator reports a manifest whose
 * alias disagrees with its primary key.
 *
 * PROVENANCE IS PER IMAGE. Isolated demo captures forbid all live identity. Running-instance
 * captures may show real project names and paths, as the gallery says, but still forbid tokens,
 * bearer headers, API keys and secret material. The scan walks visible page text (`innerText`);
 * screenshots are also visually inspected because canvas/image content is not in that text.
 *
 * TOKEN-SHAPED, NOT THE WORD. The UI legitimately prints the words "tokens" and "API & Tokens"
 * (the composer meter and the settings tab). A literal `token` scan would flag the product's own
 * labels, so the patterns match token MATERIAL — a JWT, a long hex/base64 secret, or an assignment
 * like `api_key=…` — and the notes record that reading.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { readPngHeader } from './images.mjs';

/** Where the PNGs and the manifest live, repo-relative. */
export const SCREENSHOT_DIR = 'docs/screenshots';
export const MANIFEST_FILE = 'docs/screenshots/manifest.json';
export const GALLERY_FILE = 'docs/user/screenshots.md';

/** The manifest schema tag the producer writes. */
export const MANIFEST_SCHEMA = 'docs-screenshots/v1';

/**
 * The top-level key the entries live under. The goal criterion (AC-523) reads `manifest.shots`,
 * so that is the contract; `LEGACY_ENTRIES_KEY` is a compatibility alias minted from the SAME
 * array by `buildManifest`, so a v1 reader (`docs-user-guide`) keeps working without a second
 * source of truth. A hand-edited divergence is named by the validator's `manifest-alias-drift`.
 */
export const MANIFEST_ENTRIES_KEY = 'shots';
export const LEGACY_ENTRIES_KEY = 'screenshots';

/** The fixed inventory. Exactly these sixteen, no more and no fewer. */
export const SCREENSHOT_SLUGS = [
  'home-overview',
  'chat-hero',
  'chat-dark',
  'new-session',
  'agents-settings',
  'resident-running',
  'cockpit-stage',
  'quay-panel',
  'architecture',
  'workspace-tabs',
  'inference-profiles',
  'diagnostics',
  'onboarding',
  'mobile-chat',
  'mobile-tabs',
  'cockpit-remote',
];

/**
 * The closed origin set. There is exactly ONE: every published screenshot is captured from the
 * isolated demo instance. A live capture is not a legal origin, so a producer that tries to
 * publish one fails `docs-check` here instead of silently widening the acceptance surface (the
 * goal forbids capturing the live `:3001` instance).
 */
export const SCREENSHOT_ORIGINS = ['isolated-demo'];

/** The only two viewports a screenshot may use. The PNG's own header is compared to this. */
export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

/** Every manifest entry carries all of these. `substitutedFor` is optional by design. */
export const REQUIRED_ENTRY_FIELDS = [
  'slug',
  'file',
  'route',
  'state',
  'viewport',
  'theme',
  'seed',
  'sourceSha',
  'capturedAt',
  'origin',
];

/**
 * Absolute filesystem paths printed by a page. Only multi-segment paths count: a slash command
 * such as `/quay:init` is not a path, and requiring a second segment keeps it out. The isolated
 * demo's sanctioned roots (`/work/`, `/run/user/`) are exempt, as is a URL's `//`. Kept as a
 * function because "starts a path but is not a URL" is a boundary condition a global regex alone
 * cannot express.
 * @param {string} text
 * @returns {string[]}
 */
export function absolutePathHits(text) {
  /** @type {string[]} */
  const hits = [];
  for (const match of text.matchAll(/(^|[\s"'`(\[{=,;:])(\/(?:[\w.@+-]+\/)+[\w.@+-]+)/g)) {
    const candidate = match[2];
    if (candidate.startsWith('//')) continue;
    if (candidate.startsWith('/work/') || candidate.startsWith('/run/user/')) continue;
    hits.push(candidate);
  }
  return hits;
}

/**
 * The visible-text patterns no capture may contain. `token-material` deliberately does not match
 * the bare word "token"; see the module note. A rule is either a global regex or a `test`
 * function for the boundary-sensitive absolute-path case.
 * @typedef {{ name: string, pattern?: RegExp, test?: (text: string) => string[] }} ForbiddenRule
 */
/** The visible-text patterns every capture forbids, regardless of origin. */
export const SENSITIVE_PATTERNS = [
  { name: 'bearer-header', pattern: /Bearer\s/g },
  { name: 'api-key-prefix', pattern: /sk-[A-Za-z0-9]{8,}/g },
  { name: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{10,}\b/g },
  { name: 'hex-secret', pattern: /\b[A-Fa-f0-9]{40,}\b/g },
  { name: 'secret-assignment', pattern: /\b(?:token|secret|api[_-]?key)\s*[:=]\s*[A-Za-z0-9_-]{8,}/gi },
];

/**
 * The identity rules every invented-demo capture must have scanned. Kept separate from
 * FORBIDDEN_PATTERNS so the validator can require them without retroactively failing captures
 * taken before a rule was added (`absolute-path`, 2026-12-21): evidence records the rule set in
 * effect when it was captured, and adding a rule does not invalidate an older reading.
 */
export const REQUIRED_DEMO_IDENTITY_PATTERNS = [
  'home-directory',
  'operator-login',
  'live-project-claudecodeui',
  'live-project-plantuml',
];

/** Identity text is forbidden only in invented demo captures, not in user-approved live captures. */
export const FORBIDDEN_PATTERNS = [
  { name: 'home-directory', pattern: /\/home\//g },
  { name: 'operator-login', pattern: /\byale\b/gi },
  ...SENSITIVE_PATTERNS,
  { name: 'live-project-claudecodeui', pattern: /claudecodeui/gi },
  { name: 'live-project-plantuml', pattern: /plantuml/gi },
  { name: 'absolute-path', test: absolutePathHits },
];

/** @param {string} origin @returns {ForbiddenRule[]} */
export function patternsForOrigin(origin) {
  return origin === 'isolated-demo' ? FORBIDDEN_PATTERNS : SENSITIVE_PATTERNS;
}

/** @param {string} filePath @returns {string} */
export function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/** Scans one page's visible text and returns the named hits (empty means clean). */
/** @param {string} text @param {string} [origin] @returns {Array<{ pattern: string, match: string }>} */
export function scanForbiddenText(text, origin = 'isolated-demo') {
  /** @type {Array<{ pattern: string, match: string }>} */
  const hits = [];
  for (const rule of patternsForOrigin(origin)) {
    const matches = rule.test ? rule.test(text) : rule.pattern ? (text.match(rule.pattern) ?? []) : [];
    for (const match of matches) {
      hits.push({ pattern: rule.name, match: String(match).slice(0, 80) });
    }
  }
  return hits;
}

/**
 * Redacts the isolated demo's absolute state dir and worktree roots from a page's visible text
 * BEFORE the forbidden scan, so the capture pipeline is not sensitive to WHERE the demo state
 * lives.
 *
 * WHY. The page's transcript tool rows print the real `cwd` (`capture-state.mjs` leaves that row
 * field alone so the server indexes the session under it), so a state dir under `/home/<login>/`
 * prints the operator identity and a state dir under `/tmp` makes `classifyEphemeralProjectPath`
 * (`server/shared/utils/workspace.ts`) file the project under the **Temporary** group, which
 * hides the `home-overview` sidebar marker. Replacing each root (and its dashed transcript-dir
 * spelling) with the sanctioned `/work/state` keeps the scan about the page's CONTENT, and the
 * returned replacement list preserves the real reading -> redacted mapping for the manifest.
 *
 * @param {string} text
 * @param {Array<string | null | undefined>} paths absolute roots (state dir, worktree)
 * @returns {{ text: string, replacements: Array<{ from: string, to: string, count: number }> }}
 */
export function redactStatePaths(text, paths) {
  /** @type {Set<string>} */
  const forms = new Set();
  for (const candidate of paths) {
    if (typeof candidate !== 'string' || candidate.trim() === '') continue;
    forms.add(candidate);
    // Claude stores a project's transcripts under its path with non-alphanumerics dashed.
    forms.add(candidate.replace(/[^a-zA-Z0-9]/g, '-'));
  }
  // Longest first: the state dir sits under the worktree, so its full spelling must win.
  const ordered = [...forms].sort((left, right) => right.length - left.length);
  let output = String(text);
  /** @type {Array<{ from: string, to: string, count: number }>} */
  const replacements = [];
  for (const form of ordered) {
    const count = output.split(form).length - 1;
    if (count === 0) continue;
    output = output.split(form).join('/work/state');
    replacements.push({ from: form, to: '/work/state', count });
  }
  return { text: output, replacements };
}

/** Reads a manifest file, or null when it is absent/unreadable. */
/** @param {string} root @param {string} [manifestFile] @returns {any} */
export function readManifest(root, manifestFile = MANIFEST_FILE) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, manifestFile), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Builds the manifest object. One entries array feeds BOTH keys, so the alias can never say
 * something the primary key does not; an empty capture still writes both keys (presence is a
 * contract, not an inference from length).
 */
/** @param {{ entries: any[], sourceSha: string, sourceUrl: string, generatedAt: string, schema?: string }} input @returns {any} */
export function buildManifest({ entries, sourceSha, sourceUrl, generatedAt, schema = MANIFEST_SCHEMA }) {
  const primary = [...entries];
  return {
    schema,
    generatedAt,
    sourceSha,
    sourceUrl,
    [MANIFEST_ENTRIES_KEY]: primary,
    [LEGACY_ENTRIES_KEY]: [...primary],
  };
}

/**
 * Reads the entries out of a manifest object, accepting the legacy key so a `--only` partial
 * re-capture does not discard entries written before the key migration.
 */
/** @param {any} manifest @returns {any[]} */
export function readManifestEntries(manifest) {
  if (!manifest || typeof manifest !== 'object') return [];
  if (Array.isArray(manifest[MANIFEST_ENTRIES_KEY])) return manifest[MANIFEST_ENTRIES_KEY];
  if (Array.isArray(manifest[LEGACY_ENTRIES_KEY])) return manifest[LEGACY_ENTRIES_KEY];
  return [];
}

/** A non-empty string field; numbers and objects are checked separately. */
/** @param {any} value @returns {boolean} */
function filled(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/** @param {any} value @returns {boolean} */
function isViewport(value) {
  return value && typeof value === 'object' && Number.isInteger(value.width) && Number.isInteger(value.height) && value.width > 0 && value.height > 0;
}

/**
 * Validates the manifest, the PNG files and the gallery under `root`. Returns one finding per
 * problem; an empty array is the pass. The gallery is part of this check because a manifest that
 * no page references is dead weight the docs would not show.
 */
/** @param {string} root @param {string} [manifestFile] @param {string} [galleryFile] @returns {string[]} */
export function validateScreenshots(root, manifestFile = MANIFEST_FILE, galleryFile = GALLERY_FILE) {
  /** @type {string[]} */
  const findings = [];
  const manifest = readManifest(root, manifestFile);
  if (!manifest) return [`manifest-unreadable: ${manifestFile}`];
  const primary = manifest[MANIFEST_ENTRIES_KEY];
  const legacy = manifest[LEGACY_ENTRIES_KEY];
  /** @type {any[]} */
  let entries = [];
  if (!Array.isArray(primary)) {
    // The producer contract is the `shots` key; a manifest that only carries the old alias is
    // red here so a future capture cannot silently drift back to the pre-migration shape.
    findings.push(`manifest-missing-key: ${MANIFEST_ENTRIES_KEY}`);
    if (Array.isArray(legacy)) entries = legacy;
  } else {
    entries = primary;
    if (Array.isArray(legacy) && JSON.stringify(primary) !== JSON.stringify(legacy)) {
      findings.push(`manifest-alias-drift: ${MANIFEST_ENTRIES_KEY} != ${LEGACY_ENTRIES_KEY}`);
    }
  }
  if (entries.length !== SCREENSHOT_SLUGS.length) {
    findings.push(`manifest-count: ${entries.length}, expected ${SCREENSHOT_SLUGS.length}`);
  }
  const bySlug = new Map(entries.map((entry) => [entry?.slug, entry]));
  for (const slug of SCREENSHOT_SLUGS) {
    if (!bySlug.has(slug)) findings.push(`missing-entry: ${slug}`);
  }
  const shaSeen = new Map();
  for (const entry of entries) {
    const slug = filled(entry?.slug) ? entry.slug : '(unnamed)';
    for (const field of REQUIRED_ENTRY_FIELDS) {
      // `viewport` is an object checked below; every other required field is text.
      if (field === 'viewport') continue;
      if (!filled(entry?.[field])) findings.push(`${slug}: missing-field:${field}`);
    }
    if (filled(entry?.origin) && !SCREENSHOT_ORIGINS.includes(entry.origin)) {
      findings.push(`${slug}: invalid-origin:${entry.origin}`);
    }
    const sensitiveNames = SENSITIVE_PATTERNS.map(({ name }) => name);
    const requiredPatterns = entry?.origin === 'isolated-demo'
      ? [...REQUIRED_DEMO_IDENTITY_PATTERNS, ...sensitiveNames]
      : sensitiveNames;
    const recordedPatterns = new Set(entry?.forbiddenScan?.patterns ?? []);
    const missingPatterns = requiredPatterns.filter((name) => !recordedPatterns.has(name));
    if (missingPatterns.length > 0) {
      findings.push(`${slug}: forbidden-patterns-missing:${missingPatterns.join(',')}`);
    }
    if (!isViewport(entry?.viewport)) {
      findings.push(`${slug}: invalid-viewport`);
      continue;
    }
    if (!Object.values(VIEWPORTS).some((viewport) => viewport.width === entry.viewport.width && viewport.height === entry.viewport.height)) {
      findings.push(`${slug}: unsupported-viewport ${entry.viewport.width}x${entry.viewport.height}`);
    }
    if (filled(entry.file)) {
      const filePath = path.join(root, entry.file);
      if (!fs.existsSync(filePath)) {
        findings.push(`${slug}: file-missing:${entry.file}`);
      } else {
        const header = readPngHeader(fs.readFileSync(filePath));
        if (header === null) findings.push(`${slug}: not-a-png:${entry.file}`);
        else {
          if (header.bytes === 0) findings.push(`${slug}: empty-png`);
          if (header.width !== entry.viewport.width || header.height !== entry.viewport.height) {
            findings.push(`${slug}: png ${header.width}x${header.height} != viewport ${entry.viewport.width}x${entry.viewport.height}`);
          }
        }
        const sha = sha256File(filePath);
        if (shaSeen.has(sha)) findings.push(`${slug}: duplicate-sha-with:${shaSeen.get(sha)}`);
        else shaSeen.set(sha, slug);
      }
    }
    if (entry?.forbiddenScan?.hits?.length > 0) findings.push(`${slug}: forbidden-text:${entry.forbiddenScan.hits.length}`);
    const readings = entry?.readings;
    if (!readings || !filled(readings.route) || !filled(readings.theme) || !isViewport(readings.viewport)) {
      findings.push(`${slug}: missing-readings`);
    } else {
      if (readings.theme !== entry.theme) findings.push(`${slug}: reading-theme ${readings.theme} != ${entry.theme}`);
      if (readings.viewport.width !== entry.viewport.width || readings.viewport.height !== entry.viewport.height) {
        findings.push(`${slug}: reading-viewport ${readings.viewport.width}x${readings.viewport.height} != ${entry.viewport.width}x${entry.viewport.height}`);
      }
    }
    if (!Array.isArray(readings?.visible) || readings.visible.length === 0) findings.push(`${slug}: missing-visible-markers`);
  }
  const galleryPath = path.join(root, galleryFile);
  if (!fs.existsSync(galleryPath)) {
    findings.push(`gallery-missing: ${galleryFile}`);
  } else {
    const gallery = fs.readFileSync(galleryPath, 'utf8');
    for (const entry of entries) {
      if (!filled(entry?.file)) continue;
      const base = path.posix.basename(entry.file);
      const referenced = gallery.includes(`../screenshots/${base}`) || gallery.includes(entry.file);
      if (!referenced) findings.push(`gallery-unreferenced: ${base}`);
    }
  }
  return findings;
}
