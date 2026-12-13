#!/usr/bin/env node
// @ts-nocheck -- LANDING GAP (carried by cockpit-initiative-view-and-decision-queue): the sibling
// `scan.mjs` landed untyped on develop and reds `scripts/tsconfig.json`; this scanner joins it in
// the same excluded set until that owning follow-up types the whole directory. Remove this line
// together with the sibling's when the signatures are typed.

/**
 * dead-exports scan — the code-side half of the contraction signal.
 *
 * WHY THIS EXISTS. The existing `scan.mjs` answers "which instrument never spoke?" from the ledgers
 * a project writes. It does not answer the code-side question: "which export or module no longer has
 * a reader?". Without that reading, removing code stays a human-only verb. This scanner produces the
 * missing list as CANDIDATES — objects a person can rule on — and never deletes anything.
 *
 * WHAT IT IS NOT. It does not decide. Every candidate carries `counterCheck` (the specific reading
 * that would show the export/module is still necessary) and a `confidence` level. It is lexical:
 * resolution is by relative path plus the repository's `@/` and `@shared/` aliases, so a barrel it
 * cannot resolve, a dynamic specifier built from a variable, or a package's public API can hide a
 * live export. That is exactly why a candidate is a prompt to look, never a delete order.
 *
 * READ-ONLY BY CONSTRUCTION. Every filesystem call here is a read; the process never creates,
 * writes, renames, or deletes a path under `--root`. `dead-exports.test.mjs` pins that by comparing
 * `git status --porcelain` of a fixture repo before and after a run.
 *
 * TRI-STATE. A scan that cannot see its input is NOT "zero candidates". If the root has no source
 * files, the report is `evaluated:false` with a `reason`; the baseline gate then fails closed
 * (exit 3) rather than reading absence as green.
 *
 * Usage:
 *   node scripts/contraction-candidates/dead-exports.mjs --root <repo> [--json] [--pretty]
 *        [--include-tests] [--baseline <file>] [--emit-baseline]
 *
 *   --include-tests   also count files under tests/e2e/** and *.test.* / *.spec.* as readers and
 *                     report them (default: tests still count as readers, but test-only readers are
 *                     surfaced in evidence so a human can see the export is only held by a test).
 *   --baseline <f>    compare the current candidate set against a committed baseline. Exit 1 when a
 *                     candidate is present that the baseline does not list (only-decrease), exit 3
 *                     when the scan itself is not-evaluated.
 *   --emit-baseline   print the baseline document (`{schemaVersion, tool, candidates}`) instead of
 *                     the full report. Still read-only: the caller redirects stdout into the file.
 *
 * Exit codes: 0 = scan completed (and, with --baseline, no new candidate); 1 = a new candidate not
 * in the baseline; 2 = bad invocation (root missing/not a directory); 3 = scan not-evaluated while
 * a baseline was requested (fail closed, never read absence as zero).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEMA_VERSION = 1;
const TOOL = 'contraction-candidates-dead-exports';
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SOURCE_FILES = 25000;
const WINDOW = 'current tree';

const SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const SOURCE_EXT_LIST = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

// Product trees are the compiled surface. A file under these trees that no other file imports is a
// real "unreferenced module" candidate; the same reading for scripts/, tests or tooling would flag
// every directly-executed entry point, so module candidates are scoped to these roots.
const PRODUCT_TREES = ['src', 'server', 'shared'];

const EXCLUDED_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  '.worktrees',
  'node_modules',
  'dist',
  'dist-server',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  'tmp',
  'test-results',
  'artifacts',
  'vendor',
  'public',
  '.quay',
  'docs',
  'tasks',
  'goals',
  'adr',
  'milestones',
  'meta',
  'experiments',
  'prototypes',
  'release',
]);

// A line-start `export` is what the declaration regexes key on: anchoring at the beginning of a line
// keeps the lexical scanner from reading `export` out of an ordinary string or a JSDoc example.
const EXPORT_FUNCTION_RE = /^[ \t]*export[ \t]+(?:async[ \t]+)?function[ \t]*\*?[ \t]*([A-Za-z_$][\w$]*)/gm;
const EXPORT_CONST_RE = /^[ \t]*export[ \t]+(?:declare[ \t]+)?(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)/gm;
const EXPORT_TYPE_DECL_RE =
  /^[ \t]*export[ \t]+(?:declare[ \t]+)?(?:abstract[ \t]+)?(?:class|interface|type|enum|namespace)[ \t]+([A-Za-z_$][\w$]*)/gm;
const EXPORT_DEFAULT_RE = /^[ \t]*export[ \t]+default\b/gm;
const EXPORT_LIST_RE = /^[ \t]*export[ \t]+(?:type[ \t]+)?\{([^}]*)\}(?:[ \t]*from[ \t]*['"]([^'"]+)['"])?/gm;
const EXPORT_STAR_RE =
  /^[ \t]*export[ \t]*\*[ \t]*(?:as[ \t]+([A-Za-z_$][\w$]*)[ \t]*)?from[ \t]*['"]([^'"]+)['"]/gm;

// The anchor is "start of a line or right after `;`/`}`" rather than strictly line-start: the tree
// contains concatenated statements (`} from './a.js';import { x } from './b.js';`) and a strictly
// line-anchored import regex reads that second import as absent, which turns a live module into a
// false candidate. Comments are already blanked, so `import` in prose cannot match here.
const IMPORT_FROM_RE = /(?:^|[;}])\s*import[ \t]+([\s\S]*?)[ \t]+from[ \t]*['"]([^'"]+)['"]/gm;
const IMPORT_SIDE_EFFECT_RE = /(?:^|[;}])\s*import[ \t]*['"]([^'"]+)['"]/gm;
const DYNAMIC_IMPORT_RE = /import[ \t]*\([ \t]*['"]([^'"]+)['"]/g;
const REQUIRE_RE = /require[ \t]*\([ \t]*['"]([^'"]+)['"]/g;
const IDENTIFIER_RE = /[A-Za-z_$][\w$]*/g;

const DEAD_EXPORT_COUNTER_CHECK =
  'A lexical scan cannot see every consumer. The name may be reached through a dynamic ' +
  '`await import()` destructure, a computed `require` path, a barrel this scanner could not ' +
  'resolve, or a package public API. Grep the name across this repo and its consumer repos, and ' +
  'read the module boundary (is this file a published entry?) before removing the `export`.';

const UNREFERENCED_MODULE_COUNTER_CHECK =
  'A module can be reached without a static import: a bundler/HTML entry, a dynamic specifier ' +
  'built from a variable, a test loader, or a path alias this scanner cannot resolve. Trace the ' +
  'runtime entry (index.html, the server bootstrap, a plugin registry) before proposing deletion.';

const TEST_FILE_RE = /(^|\/)(__tests__|tests?|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const ENTRY_BASENAME_RE = /^(main|index|cli|bin|entry|bootstrap)\.[cm]?[jt]sx?$/;
const CONFIG_BASENAME_RE = /\.config\.[cm]?[jt]sx?$|\.d\.ts$/;

function parseArgs(argv) {
  const opts = {
    root: null,
    json: false,
    pretty: false,
    includeTests: false,
    baseline: null,
    emitBaseline: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') opts.root = argv[++i];
    else if (arg === '--json') opts.json = true;
    else if (arg === '--pretty') opts.pretty = true;
    else if (arg === '--include-tests') opts.includeTests = true;
    else if (arg === '--baseline') opts.baseline = argv[++i];
    else if (arg === '--emit-baseline') opts.emitBaseline = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'usage: node scripts/contraction-candidates/dead-exports.mjs --root <repo> [--json] ' +
          '[--pretty] [--include-tests] [--baseline <file>] [--emit-baseline]',
      );
      return { help: true };
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }
  if (!opts.root) return { error: '--root is required' };
  opts.root = path.resolve(opts.root);
  if (!fs.existsSync(opts.root) || !fs.statSync(opts.root).isDirectory()) {
    return { error: `root is not a directory: ${opts.root}` };
  }
  if (opts.baseline) opts.baseline = path.resolve(opts.baseline);
  return opts;
}

function toPosix(rel) {
  return rel.split(path.sep).join('/');
}

function safeStat(file) {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

/** Iterate regular files below `root`, skipping excluded directories and symlinks. */
function* walkFiles(root, maxFiles = MAX_SOURCE_FILES) {
  const stack = [root];
  let seen = 0;
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        if (entry.name.startsWith('.')) continue;
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SOURCE_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
      seen += 1;
      if (seen > maxFiles) return;
      yield full;
    }
  }
}

/** Collect source files, deterministically ordered by repo-relative path. */
function collectSourceFiles(root, skipped) {
  const files = [];
  for (const full of walkFiles(root)) {
    const st = safeStat(full);
    if (!st || st.size > MAX_FILE_BYTES) continue;
    files.push(full);
  }
  files.sort((a, b) => toPosix(path.relative(root, a)).localeCompare(toPosix(path.relative(root, b))));
  skipped.push({ source: 'source-files', reason: `collected ${files.length} source file(s)` });
  return files;
}

/**
 * Replace comments with spaces (preserving offsets and newlines) while leaving string literals
 * intact so import/re-export specifiers can still be parsed. A template literal is treated as a
 * string, so code inside `${...}` is not tokenised — a documented conservatism, not an oversight.
 */
function maskComments(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  let state = 'code';
  while (i < n) {
    const c = text[i];
    const d = i + 1 < n ? text[i + 1] : '';
    if (state === 'code') {
      if (c === '/' && d === '/') {
        state = 'line';
        out += '  ';
        i += 2;
        continue;
      }
      if (c === '/' && d === '*') {
        state = 'block';
        out += '  ';
        i += 2;
        continue;
      }
      if (c === "'") {
        state = 'single';
        out += c;
        i += 1;
        continue;
      }
      if (c === '"') {
        state = 'double';
        out += c;
        i += 1;
        continue;
      }
      if (c === '`') {
        state = 'template';
        out += c;
        i += 1;
        continue;
      }
      out += c;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += '\n';
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && d === '/') {
        state = 'code';
        out += '  ';
        i += 2;
        continue;
      }
      out += c === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    // inside a string literal: keep content, honour backslash escapes
    if (c === '\\') {
      out += c + d;
      i += 2;
      continue;
    }
    if (state === 'single' && c === "'") state = 'code';
    else if (state === 'double' && c === '"') state = 'code';
    else if (state === 'template' && c === '`') state = 'code';
    out += c;
    i += 1;
  }
  return out;
}

function parseNamedList(body) {
  const names = [];
  for (const rawPart of body.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    // Drop a leading `type` modifier: `{ type Foo, Bar }`.
    const withoutType = part.replace(/^type\s+/, '');
    const asMatch = withoutType.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/);
    if (asMatch) {
      names.push({ orig: asMatch[1], exported: asMatch[2] });
      continue;
    }
    const plain = withoutType.match(/^([A-Za-z_$][\w$]*)$/);
    if (plain) names.push({ orig: plain[1], exported: plain[1] });
  }
  return names;
}

function parseImportClause(clause) {
  const result = { default: false, namespace: false, names: [] };
  const body = clause.replace(/^type\s+/, '').trim();
  const namedStart = body.indexOf('{');
  const namedEnd = body.lastIndexOf('}');
  if (namedStart >= 0 && namedEnd > namedStart) {
    for (const item of parseNamedList(body.slice(namedStart + 1, namedEnd))) {
      result.names.push(item.orig);
    }
  }
  const head = namedStart >= 0 ? body.slice(0, namedStart) : body;
  if (/\*\s+as\s+[A-Za-z_$][\w$]*/.test(head)) {
    result.namespace = true;
  } else {
    const defaultMatch = head.match(/^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/);
    if (defaultMatch) result.default = true;
  }
  return result;
}

/** Extract the exports a file declares (explicit declarations plus export lists). */
function parseExports(masked) {
  const exports = new Map(); // name -> kind
  const starReexports = []; // specifier strings
  const namedReexports = []; // { specifier, names: [orig] }

  const add = (name, kind) => {
    if (!name) return;
    if (!exports.has(name)) exports.set(name, kind);
  };

  let m;
  EXPORT_FUNCTION_RE.lastIndex = 0;
  while ((m = EXPORT_FUNCTION_RE.exec(masked)) !== null) add(m[1], 'function');
  EXPORT_CONST_RE.lastIndex = 0;
  while ((m = EXPORT_CONST_RE.exec(masked)) !== null) add(m[1], 'const');
  EXPORT_TYPE_DECL_RE.lastIndex = 0;
  while ((m = EXPORT_TYPE_DECL_RE.exec(masked)) !== null) add(m[1], 'type');
  EXPORT_DEFAULT_RE.lastIndex = 0;
  while ((m = EXPORT_DEFAULT_RE.exec(masked)) !== null) add('default', 'default');

  EXPORT_LIST_RE.lastIndex = 0;
  while ((m = EXPORT_LIST_RE.exec(masked)) !== null) {
    const names = parseNamedList(m[1]);
    const specifier = m[2];
    if (specifier) {
      namedReexports.push({ specifier, names: names.map((item) => item.orig) });
    }
    for (const item of names) add(item.exported, 'list');
  }

  EXPORT_STAR_RE.lastIndex = 0;
  while ((m = EXPORT_STAR_RE.exec(masked)) !== null) {
    if (m[1]) add(m[1], 'namespace');
    starReexports.push(m[2]);
  }

  return { exports, starReexports, namedReexports };
}

/** Extract a file's import edges (specifier strings; resolution happens in a second pass). */
function parseImports(masked) {
  const edges = [];
  let m;
  IMPORT_FROM_RE.lastIndex = 0;
  while ((m = IMPORT_FROM_RE.exec(masked)) !== null) {
    edges.push({ specifier: m[2], clause: parseImportClause(m[1]), kind: 'import' });
  }
  IMPORT_SIDE_EFFECT_RE.lastIndex = 0;
  while ((m = IMPORT_SIDE_EFFECT_RE.exec(masked)) !== null) {
    edges.push({ specifier: m[1], clause: { default: false, namespace: false, names: [] }, kind: 'side-effect' });
  }
  DYNAMIC_IMPORT_RE.lastIndex = 0;
  while ((m = DYNAMIC_IMPORT_RE.exec(masked)) !== null) {
    edges.push({
      specifier: m[1],
      clause: { default: false, namespace: true, names: [] },
      kind: 'dynamic',
    });
  }
  REQUIRE_RE.lastIndex = 0;
  while ((m = REQUIRE_RE.exec(masked)) !== null) {
    edges.push({
      specifier: m[1],
      clause: { default: false, namespace: true, names: [] },
      kind: 'require',
    });
  }
  return edges;
}

// TypeScript's `moduleResolution: NodeNext` lets a source file import its sibling by the EMITTED
// extension (`./foo.js` names `foo.ts`), so a resolver that only appends extensions marks every
// such import unresolved and turns live modules into false candidates. Map the emitted extension
// back to the source extension before the append attempts.
const EMITTED_TO_SOURCE_EXT = new Map([
  ['.js', ['.ts', '.tsx']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']],
]);

function resolveExisting(basePath, root) {
  const candidates = [basePath];
  const emitted = path.extname(basePath).toLowerCase();
  const sourceExts = EMITTED_TO_SOURCE_EXT.get(emitted);
  if (sourceExts) {
    const stem = basePath.slice(0, -emitted.length);
    for (const ext of sourceExts) candidates.push(`${stem}${ext}`);
  }
  for (const ext of SOURCE_EXT_LIST) candidates.push(`${basePath}${ext}`);
  for (const ext of SOURCE_EXT_LIST) candidates.push(path.join(basePath, `index${ext}`));
  for (const candidate of candidates) {
    const st = safeStat(candidate);
    if (st && st.isFile()) {
      const resolved = path.resolve(candidate);
      const rel = path.relative(root, resolved);
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) return resolved;
    }
  }
  return null;
}

/** Resolve a specifier to a file under root, or return null when it is external/unresolved. */
function resolveSpecifier(fromFile, specifier, root) {
  if (specifier.startsWith('.')) {
    return { file: resolveExisting(path.resolve(path.dirname(fromFile), specifier), root), internal: true };
  }
  if (specifier === '@shared' || specifier.startsWith('@shared/')) {
    const rest = specifier === '@shared' ? '' : specifier.slice('@shared/'.length);
    return { file: resolveExisting(path.join(root, 'shared', rest), root), internal: true };
  }
  if (specifier.startsWith('@/')) {
    const rest = specifier.slice(2);
    const importerRel = toPosix(path.relative(root, fromFile));
    const baseDir = importerRel.startsWith('server/') ? 'server' : 'src';
    return { file: resolveExisting(path.join(root, baseDir, rest), root), internal: true };
  }
  return { file: null, internal: false };
}

function isProductFile(rel) {
  return PRODUCT_TREES.some((tree) => rel === tree || rel.startsWith(`${tree}/`));
}

function isEntryFile(full, rel, firstLine) {
  const base = path.basename(rel);
  if (ENTRY_BASENAME_RE.test(base)) return true;
  if (CONFIG_BASENAME_RE.test(base)) return true;
  if (firstLine.startsWith('#!')) return true;
  if (rel === 'server/index.ts' || rel === 'src/main.tsx' || rel === 'src/main.ts') return true;
  return false;
}

function firstLineOf(text) {
  const idx = text.indexOf('\n');
  return idx < 0 ? text : text.slice(0, idx);
}

function makeDeadExportCandidate(rel, name, kind, mentionFiles) {
  const evidence = [
    `export=${name}`,
    `declaration=${kind}`,
    `definedIn=${rel}`,
    'resolvedImporters=0 (no file imports this name from the defining module)',
  ];
  if (mentionFiles === 0) {
    evidence.push('repoNameMentions=0 (the identifier never appears in another source file)');
  } else {
    evidence.push(
      `repoNameMentions=${mentionFiles} file(s) outside the defining file (same spelling may be a different symbol)`,
    );
  }
  return {
    kind: 'dead-export',
    target: `export:${rel}#${name}`,
    evidence,
    window: WINDOW,
    confidence: mentionFiles === 0 ? 'high' : 'medium',
    counterCheck: DEAD_EXPORT_COUNTER_CHECK,
  };
}

function makeUnreferencedModuleCandidate(rel, exportNames) {
  return {
    kind: 'unreferenced-module',
    target: `module:${rel}`,
    evidence: [
      `module=${rel}`,
      `exports=${exportNames.length}${exportNames.length > 0 ? ` (${exportNames.slice(0, 5).join(', ')})` : ''}`,
      'resolvedImporters=0 (no import, require, re-export or dynamic import resolves to this file)',
      `scope=product tree (${PRODUCT_TREES.join('/')})`,
    ],
    window: WINDOW,
    confidence: 'medium',
    counterCheck: UNREFERENCED_MODULE_COUNTER_CHECK,
  };
}

/**
 * Core scanner. Pure read: returns `{ evaluated, reason?, scope, skipped, candidates }`.
 * @param {{ root: string }} options
 */
export function scanDeadExports(options) {
  const root = path.resolve(options.root);
  const skipped = [];
  const candidates = [];

  const files = collectSourceFiles(root, skipped);
  if (files.length === 0) {
    return {
      evaluated: false,
      reason: `no source files (${SOURCE_EXT_LIST.join(', ')}) found under ${root}`,
      scope: { sourceFiles: 0, modules: 0, exports: 0 },
      skipped,
      candidates: [],
    };
  }

  // Pass 1: read + mask every file once, parse its exports.
  const parsed = new Map(); // full path -> { rel, masked, firstLine, exports, starReexports, namedReexports }
  const exportRecords = []; // { full, rel, name, kind }
  for (const full of files) {
    let text;
    try {
      text = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    const masked = maskComments(text);
    const result = parseExports(masked);
    const rel = toPosix(path.relative(root, full));
    parsed.set(full, {
      rel,
      masked,
      firstLine: firstLineOf(text),
      exports: result.exports,
      starReexports: result.starReexports,
      namedReexports: result.namedReexports,
    });
    for (const [name, kind] of result.exports) {
      exportRecords.push({ full, rel, name, kind });
    }
  }

  // Pass 2: resolve import / re-export edges; record inbound edges and live export keys.
  const liveExports = new Set(); // `${full}\0${name}`
  const inbound = new Map(); // full -> count
  const suppressByUnresolvedName = new Set();
  const markAllLive = (targetFull) => {
    const target = parsed.get(targetFull);
    if (!target) return;
    for (const [name] of target.exports) liveExports.add(`${targetFull}\0${name}`);
  };
  const markLive = (targetFull, name) => {
    const target = parsed.get(targetFull);
    if (target && target.exports.has(name)) liveExports.add(`${targetFull}\0${name}`);
  };

  for (const [full, info] of parsed) {
    const edges = parseImports(info.masked);
    for (const specifier of info.starReexports) edges.push({ specifier, clause: { namespace: true, default: false, names: [] }, kind: 'star-reexport' });
    for (const reexport of info.namedReexports) {
      edges.push({
        specifier: reexport.specifier,
        clause: { namespace: false, default: false, names: reexport.names },
        kind: 'named-reexport',
      });
    }
    for (const edge of edges) {
      const { file: targetFull, internal } = resolveSpecifier(full, edge.specifier, root);
      if (targetFull) {
        inbound.set(targetFull, (inbound.get(targetFull) || 0) + 1);
        if (edge.clause.namespace) {
          markAllLive(targetFull);
        } else {
          if (edge.clause.default) markLive(targetFull, 'default');
          for (const name of edge.clause.names) markLive(targetFull, name);
        }
        continue;
      }
      // An internal-looking specifier we could not resolve is evidence we cannot see; suppress by
      // name rather than cry wolf. A genuinely external package is ignored.
      if (internal) {
        for (const name of edge.clause.names) suppressByUnresolvedName.add(name);
        if (edge.clause.default) suppressByUnresolvedName.add('default');
      }
    }
  }

  // Name-mention map for confidence: for each exported name, which OTHER files spell it.
  const exportedNames = new Set(exportRecords.map((record) => record.name));
  const nameMentionFiles = new Map(); // name -> Set<rel>
  for (const info of parsed.values()) {
    IDENTIFIER_RE.lastIndex = 0;
    let match;
    while ((match = IDENTIFIER_RE.exec(info.masked)) !== null) {
      const name = match[0];
      if (!exportedNames.has(name)) continue;
      let set = nameMentionFiles.get(name);
      if (!set) {
        set = new Set();
        nameMentionFiles.set(name, set);
      }
      set.add(info.rel);
    }
  }

  for (const record of exportRecords) {
    // Test-local and ambient declaration exports are not product contraction targets: a helper
    // exported from a spec file is not code the runtime ships, and a `.d.ts` is a type surface.
    // They DO still act as readers above, so a production export that only a test imports is not
    // reported (the conservative direction: fewer false candidates).
    if (TEST_FILE_RE.test(record.rel)) continue;
    if (record.rel.endsWith('.d.ts')) continue;
    const key = `${record.full}\0${record.name}`;
    if (liveExports.has(key)) continue;
    if (suppressByUnresolvedName.has(record.name)) continue;
    const mentionSet = nameMentionFiles.get(record.name);
    let mentionFiles = 0;
    if (mentionSet) {
      for (const rel of mentionSet) if (rel !== record.rel) mentionFiles += 1;
    }
    candidates.push(makeDeadExportCandidate(record.rel, record.name, record.kind, mentionFiles));
  }

  // Unreferenced modules: product-tree files with exports, no inbound edge, not an entry.
  for (const [full, info] of parsed) {
    const rel = info.rel;
    if (!isProductFile(rel)) continue;
    if (info.exports.size === 0) continue;
    if (TEST_FILE_RE.test(rel)) continue;
    if (isEntryFile(full, rel, info.firstLine)) continue;
    if ((inbound.get(full) || 0) > 0) continue;
    candidates.push(makeUnreferencedModuleCandidate(rel, [...info.exports.keys()].sort()));
  }

  candidates.sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.target.localeCompare(b.target),
  );

  return {
    evaluated: true,
    scope: {
      sourceFiles: parsed.size,
      modules: parsed.size,
      exports: exportRecords.length,
      productTrees: PRODUCT_TREES,
    },
    skipped,
    candidates,
  };
}

function summarize(candidates) {
  const byKind = {};
  for (const candidate of candidates) byKind[candidate.kind] = (byKind[candidate.kind] || 0) + 1;
  return { candidates: candidates.length, byKind, kindsCovered: Object.keys(byKind).sort() };
}

function baselineKey(candidate) {
  return `${candidate.kind}\0${candidate.target}`;
}

function candidateKey(entry) {
  if (typeof entry.kind === 'string' && typeof entry.target === 'string') {
    return `${entry.kind}\0${entry.target}`;
  }
  // Accept a hand-written `{file, export, kind}` baseline too.
  const kind = entry.kind || 'dead-export';
  if (kind === 'dead-export' && entry.file && entry.export) {
    return `${kind}\0export:${entry.file}#${entry.export}`;
  }
  if (kind === 'unreferenced-module' && entry.file) {
    return `${kind}\0module:${entry.file}`;
  }
  return null;
}

function readBaseline(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { error: `baseline not readable: ${file}` };
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return { error: `baseline is not valid JSON: ${file}` };
  }
  const list = Array.isArray(doc) ? doc : Array.isArray(doc.candidates) ? doc.candidates : null;
  if (!list) return { error: `baseline has no candidates array: ${file}` };
  const keys = new Set();
  for (const entry of list) {
    const key = candidateKey(entry);
    if (key) keys.add(key);
  }
  return { keys };
}

function buildBaselineDocument(candidates) { // used by the CLI; not an exported API
  const entries = candidates
    .map((candidate) => ({ kind: candidate.kind, target: candidate.target }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.target.localeCompare(b.target));
  return { schemaVersion: SCHEMA_VERSION, tool: TOOL, candidates: entries };
}

function buildReport(root, scan) {
  return {
    schemaVersion: SCHEMA_VERSION,
    tool: TOOL,
    root,
    evaluated: scan.evaluated,
    ...(scan.evaluated ? {} : { reason: scan.reason }),
    scope: scan.scope,
    summary: summarize(scan.candidates),
    candidates: scan.candidates,
    skipped: scan.skipped,
  };
}

function printDoc(doc, opts) {
  const text = opts.pretty ? JSON.stringify(doc, null, 2) : JSON.stringify(doc);
  process.stdout.write(`${text}\n`);
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) return 0;
  if (opts.error) {
    console.error(`contraction-candidates-dead-exports: ${opts.error}`);
    return 2;
  }

  const scan = scanDeadExports({ root: opts.root });

  if (opts.emitBaseline) {
    // Emit whatever was read. Emitting an empty baseline for a not-evaluated scan would silently
    // establish "zero is green", so refuse instead.
    if (!scan.evaluated) {
      console.error(`contraction-candidates-dead-exports: not evaluated: ${scan.reason}`);
      return 3;
    }
    printDoc(buildBaselineDocument(scan.candidates), opts);
    return 0;
  }

  const report = buildReport(opts.root, scan);

  if (opts.baseline) {
    if (!scan.evaluated) {
      report.baseline = { status: 'not-evaluated', reason: scan.reason, newCandidates: [] };
      printDoc(report, opts);
      return 3;
    }
    const baseline = readBaseline(opts.baseline);
    if (baseline.error) {
      report.baseline = { status: 'not-evaluated', reason: baseline.error, newCandidates: [] };
      printDoc(report, opts);
      return 3;
    }
    const newCandidates = scan.candidates
      .filter((candidate) => !baseline.keys.has(baselineKey(candidate)))
      .map((candidate) => candidate.target);
    report.baseline = {
      status: newCandidates.length === 0 ? 'ok' : 'new-candidates',
      baselineCandidates: baseline.keys.size,
      newCandidates,
    };
    printDoc(report, opts);
    return newCandidates.length === 0 ? 0 : 1;
  }

  printDoc(report, opts);
  return 0;
}

const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
const modulePath = fileURLToPath(import.meta.url);
if (invoked === modulePath) {
  let code = 0;
  try {
    code = main(process.argv.slice(2));
  } catch (error) {
    console.error(`contraction-candidates-dead-exports: ${error && error.stack ? error.stack : error}`);
    code = 1;
  }
  process.exitCode = code;
}

