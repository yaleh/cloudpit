/**
 * The `shared/` DOMAIN BOUNDARY criterion.
 *
 * `shared` is the dominant dependency gravity well: the archguard package graph reads `src/shared`
 * fan-in 130 and `server/shared` fan-in 97, and inside it `shared/api` (fan-in 104),
 * `shared/settings` (fan-in 154) and `shared/ports` (fan-in 52) carry most of that weight. The
 * healthy part is `shared/ports` — a dependency-inversion seam every domain may depend on. The
 * risk this criterion guards against is the rest of `shared` turning into one dumping ground that
 * mixes API DTOs, settings stores, UI helpers and runtime utilities, with no stated direction
 * between them.
 *
 * WHAT IS PINNED, and why a runtime test cannot answer it:
 *
 *   (a) NO REVERSE IMPORT. A file under `src/shared/**` may not import anything outside
 *       `src/shared/**` (in particular not `src/modules/**`, the feature layer), and a file under
 *       the repo-root `shared/**` may not import `src/**` or `server/**`. `src/shared` becoming
 *       loadable on its own is what keeps it a leaf; the existing
 *       `src/shared/tests/sharedLayerIsolation.test.tsx` proves one stub pair throws, this reads
 *       every static and literal-dynamic edge in the shipping tree.
 *
 *   (b) NO CROSS-DOMAIN WILDCARD RE-EXPORT. A domain barrel (`shared/api/index.ts`,
 *       `shared/settings/index.ts`, the `types`/`utils`/`voice` roots, the new
 *       `shared/ports/index.ts`) may re-export its OWN files, but `export * from` another domain
 *       is forbidden: a wildcard silently widens the target domain's public surface through a
 *       second address, and two such barrels pointing at each other are a cross-domain wildcard
 *       cycle no file-level ratchet has to name as a file edge.
 *
 *   (c) THE THREE SCOPES STILL CARRY NO PACKAGE CYCLE. The directory graph of `src/`, `server/`
 *       and the repo-root `shared/` is measured through the SAME shipped scanner the committed
 *       cycle ratchets use (`server/shared/imports/import-graph.ts`, imported through its
 *       `server/shared/import-graph.ts` re-export shim). `cycles=[]` / `maxScc=1` on all three
 *       scopes is the reading the baseline comparison in those ratchets must keep true; a new
 *       directory cycle anywhere in the three trees reds here on the commit that introduces it.
 *
 * The file-level SCC baselines stay where they already live (`frontend-import-cycle-budget.test.ts`
 * for `src`, `server-import-cycle-budget.test.ts` for `server`); this criterion adds the package
 * reading over the third scope and the two direction rules above, and never re-pins a file cycle.
 *
 * Readings (2026-12-13, TypeScript compiler API, this worktree):
 *   src/shared shipping files 121, intra-shared resolved edges 208 (non-vacuity floors below).
 *   scope=src files=886 edges=3174 cycles=0 maxScc=1
 *   scope=server files=858 edges=3443 cycles=0 maxScc=1
 *   scope=shared files=20 edges=30 cycles=0 maxScc=1
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import {
  collectTypeScriptSources,
  dirOf,
  scanFileImportGraph,
  scanImportGraph,
  type FileEdge,
  type SourceFile,
} from '../import-graph.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../..');
const SRC_DIR = path.join(REPO_ROOT, 'src');
const SERVER_DIR = path.join(REPO_ROOT, 'server');
const SHARED_ROOT = path.join(REPO_ROOT, 'shared');

/**
 * The seven domains this boundary is defined over (AC1). `voice-asr` is deliberately out of scope:
 * it is a runtime leaf that depends only on `ports` and pure types, and folding it into `voice`
 * here would blur the two entry points the architecture review keeps apart.
 */
const DOMAINS = ['api', 'settings', 'types', 'utils', 'voice', 'hooks', 'ports'] as const;
type Domain = (typeof DOMAINS)[number];

/**
 * Non-vacuity floors. The merged tree carries 84 shipping files under `src/shared` and 129
 * resolved edges whose both ends are inside it (2026-12-13). The floors sit far below so only a
 * collapsed walk — which would satisfy every "no violation" assertion for the wrong reason — trips
 * them.
 */
const MIN_SHARED_FILES = 60;
const MIN_INTRA_SHARED_EDGES = 80;

/** The domain a `src`-relative path belongs to; `null` for anything outside the seven. */
function domainOfSharedPath(filePath: string): Domain | null {
  if (filePath === 'shared/types.ts' || filePath.startsWith('shared/types/')) return 'types';
  if (filePath === 'shared/utils.ts' || filePath.startsWith('shared/utils/')) return 'utils';
  for (const domain of ['api', 'settings', 'voice', 'hooks', 'ports'] as const) {
    if (filePath.startsWith(`shared/${domain}/`)) return domain;
  }
  return null;
}

/** `filePath` (src-relative) is inside the `src/shared` tree. */
function isUnderShared(filePath: string): boolean {
  return filePath === 'shared' || filePath.startsWith('shared/');
}

/** A specifier that names the `server/` or `src/` tree, in any relative or `@/` spelling. */
const REVERSE_IMPORT = /^(?:\.\.\/)+(?:src|server)\/|^@\/(?:src|server)\/|(?:^|\/)server\//;

/**
 * The `export * from '…'` specifiers a barrel carries. Read from the syntax tree, never grepped:
 * the same specifier in a comment produces no node, which is what makes "zero wildcard
 * cross-domain re-exports" a reading of code.
 */
function wildcardReExports(filePath: string, text: string): string[] {
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isExportDeclaration(node)
      && node.moduleSpecifier !== undefined
      && ts.isStringLiteral(node.moduleSpecifier)
      && node.exportClause === undefined
    ) {
      found.push(node.moduleSpecifier.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** Resolve a barrel's re-export specifier to a `src`-relative path (posix), or `null` if external. */
function resolveFromBarrel(specifier: string, barrelPath: string): string | null {
  if (specifier.startsWith('@/')) return specifier.slice(2);
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    return path.posix.normalize(path.posix.join(dirOf(barrelPath), specifier));
  }
  return null;
}

/** Every cross-domain `export *` a scan of the given barrels finds, spelled `barrel -> target`. */
function crossDomainWildcards(barrels: readonly SourceFile[]): string[] {
  const violations: string[] = [];
  for (const barrel of barrels) {
    const from = domainOfSharedPath(barrel.path);
    if (from === null) continue;
    for (const specifier of wildcardReExports(barrel.path, barrel.text)) {
      const target = resolveFromBarrel(specifier, barrel.path);
      if (target === null) continue;
      const to = domainOfSharedPath(target);
      if (to === null || to === from) continue;
      violations.push(`${barrel.path} -> ${target} (${from} -> ${to})`);
    }
  }
  return violations;
}

/** Count a file's exported top-level declarations — the AC1 entity reading, over the shipping tree. */
function countExportedDeclarations(filePath: string, text: string): number {
  const sourceFile = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false, scriptKind(filePath));
  const isExported = (node: ts.Node): boolean =>
    (ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Export) !== 0;
  let count = 0;
  ts.forEachChild(sourceFile, (node) => {
    if (!isExported(node)) return;
    if (
      ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)
      || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node) || ts.isVariableStatement(node)
    ) {
      count += 1;
    }
  });
  return count;
}

function scriptKind(filePath: string): ts.ScriptKind {
  return filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

// ---------------------------------------------------------------------------
// (a) reverse imports — the direction rule
// ---------------------------------------------------------------------------

test('(a) no file under src/shared imports outside src/shared', () => {
  const sources = collectTypeScriptSources(SRC_DIR);
  const sharedSources = sources.filter((source) => isUnderShared(source.path));
  assert.ok(
    sharedSources.length >= MIN_SHARED_FILES,
    `the scan read ${sharedSources.length} src/shared files (< ${MIN_SHARED_FILES}) — a collapsed walk is not a clean one`,
  );

  // The FULL src set is scanned so an `@/modules/...` specifier resolves to a real file and is
  // caught as an edge; a shared-only scan would read it as unresolved and bless the violation.
  const graph = scanFileImportGraph(sources, { includeDynamic: true });
  const sharedEdges = graph.fileEdges.filter((edge) => isUnderShared(edge.from));
  const intra = sharedEdges.filter((edge) => isUnderShared(edge.to));
  assert.ok(
    intra.length >= MIN_INTRA_SHARED_EDGES,
    `src/shared resolved only ${intra.length} intra-shared edges (< ${MIN_INTRA_SHARED_EDGES}) — the graph is not being read`,
  );

  const escaping: FileEdge[] = sharedEdges.filter((edge) => !isUnderShared(edge.to));
  for (const edge of escaping) console.log(`(a) OFFENCE ${edge.from} -> ${edge.to}`);
  console.log(`(a) src/shared files=${sharedSources.length} intraEdges=${intra.length} escaping=${escaping.length}`);

  assert.deepEqual(
    escaping.map((edge) => `${edge.from} -> ${edge.to}`),
    [],
    'a src/shared file imports outside src/shared — shared is the leaf every feature may reach; ' +
      'the edge must point the other way (a feature imports shared), or go through a port',
  );

  // A relative specifier that escapes the src root (`../../server/...`) cannot resolve inside the
  // src scan, so it lands in `unresolvedInternal` instead of a file edge. Read those too: a
  // reverse import must not be able to hide behind being unresolvable from this root.
  const unresolvedReverse = scanImportGraph(sources, { includeDynamic: true }).unresolvedInternal.filter(
    (hit) => isUnderShared(hit.file) && REVERSE_IMPORT.test(hit.specifier),
  );
  for (const hit of unresolvedReverse) console.log(`(a) OFFENCE(unresolved) ${hit.file}:${hit.line} ${hit.specifier}`);
  assert.deepEqual(
    unresolvedReverse.map((hit) => `${hit.file}:${hit.line} ${hit.specifier}`),
    [],
    'a src/shared file names the server/ (or src/) tree in a relative import — that is the reverse edge (a) forbids',
  );
});

/**
 * The repo-root `shared/` tree — the one the server and the CLI compile through `@shared/`. It is
 * a DIFFERENT tree from `src/shared` and it may import neither backend nor frontend.
 */
test('(a) no file under the repo-root shared imports src/ or server/', () => {
  const sources = collectTypeScriptSources(SHARED_ROOT);
  assert.ok(sources.length >= 20, `the scan read ${sources.length} root-shared files (< 20) — a collapsed walk is not a clean one`);

  // The shared-root scan resolves relative imports against the shared root, so ANY specifier that
  // reaches into `src/` or `server/` is unresolved here; read the unresolved list for the offence.
  const graph = scanImportGraph(sources, { includeDynamic: true });
  const escaping = graph.unresolvedInternal.filter((hit) => REVERSE_IMPORT.test(hit.specifier));
  for (const hit of escaping) console.log(`(a-root) OFFENCE ${hit.file}:${hit.line} ${hit.specifier}`);
  console.log(`(a-root) root-shared files=${sources.length} unresolved=${graph.unresolvedInternal.length} reverse=${escaping.length}`);
  assert.deepEqual(
    escaping.map((hit) => `${hit.file}:${hit.line} ${hit.specifier}`),
    [],
    'a repo-root shared/ file imports src/ or server/ — shared is the common leaf, never a consumer of either tree',
  );
});

// ---------------------------------------------------------------------------
// (b) cross-domain wildcard re-exports
// ---------------------------------------------------------------------------

/** The domain entry points. `shared/hooks` has no barrel: its hooks are imported by file path. */
const DOMAIN_BARRELS = [
  'shared/api/index.ts',
  'shared/settings/index.ts',
  'shared/types.ts',
  'shared/utils.ts',
  'shared/voice/index.ts',
  'shared/ports/index.ts',
] as const;

test('(b) no shared domain barrel wildcard-re-exports another domain', () => {
  const sources = collectTypeScriptSources(SRC_DIR);
  const byPath = new Map(sources.map((source) => [source.path, source]));
  const barrels = DOMAIN_BARRELS.map((barrelPath) => {
    const source = byPath.get(barrelPath);
    assert.ok(source !== undefined, `the declared domain entry point ${barrelPath} is missing`);
    return source;
  });

  const violations = crossDomainWildcards(barrels);
  for (const violation of violations) console.log(`(b) OFFENCE ${violation}`);
  console.log(`(b) domain barrels=${barrels.length} crossDomainWildcards=${violations.length}`);
  assert.deepEqual(
    violations,
    [],
    'a domain barrel `export * from` another domain — replace it with an explicit named re-export. ' +
      'A wildcard here is a second, silent address for the target domain and the shape a ' +
      'cross-domain wildcard cycle is built from.',
  );
});

test('(b-control) the detector reports a planted cross-domain wildcard and clears a same-domain one', () => {
  const planted = crossDomainWildcards([
    { path: 'shared/api/index.ts', text: "export * from '@/shared/voice/labels/voiceEditLabels';\n" },
  ]);
  assert.deepEqual(
    planted,
    ['shared/api/index.ts -> shared/voice/labels/voiceEditLabels (api -> voice)'],
    'a planted cross-domain wildcard must be reported, in both directions',
  );

  // The SAME barrel re-exporting its own package's file is not a cross-domain edge — otherwise
  // every domain barrel would red and the criterion would say nothing about direction.
  const sameDomain = crossDomainWildcards([
    { path: 'shared/settings/index.ts', text: "export * from '@/shared/settings/userSettings';\n" },
  ]);
  assert.deepEqual(sameDomain, [], 'a within-domain wildcard is not a cross-domain violation');

  // An explicit named re-export of another domain's file is the sanctioned replacement.
  const named = crossDomainWildcards([
    { path: 'shared/api/index.ts', text: "export { labelsFor } from '@/shared/voice/labels/voiceEditLabels';\n" },
  ]);
  assert.deepEqual(named, [], 'an explicit named cross-domain re-export is allowed — only `export *` is forbidden');
});

// ---------------------------------------------------------------------------
// (c) the three scopes carry no non-trivial package cycle
// ---------------------------------------------------------------------------

test('(c) src, server and shared carry no non-trivial DIRECTORY cycle (cycles=[] / maxScc=1)', () => {
  const scopes: ReadonlyArray<readonly [string, string]> = [
    ['src', SRC_DIR],
    ['server', SERVER_DIR],
    ['shared', SHARED_ROOT],
  ];
  for (const [scope, root] of scopes) {
    const sources = collectTypeScriptSources(root);
    assert.ok(sources.length > 0, `the ${scope} scan read no files`);
    const graph = scanImportGraph(sources, { includeDynamic: true });
    const maxScc = graph.sccs.reduce((largest, component) => Math.max(largest, component.length), 1);
    console.log(
      `(c) scope=${scope} files=${graph.files} edges=${graph.staticFileEdges + graph.dynamicFileEdges} ` +
        `cycles=${graph.nonTrivialSccs.length} maxScc=${maxScc}`,
    );
    for (const component of graph.nonTrivialSccs) console.log(`(c) ${scope} CYCLE[${component.length}] ${component.join(', ')}`);
    assert.deepEqual(graph.nonTrivialSccs, [], `the ${scope} package graph gained a non-trivial directory cycle`);
    assert.equal(maxScc, 1, `the ${scope} package graph has an SCC of size ${maxScc}; every package must be a singleton`);
  }
});

// ---------------------------------------------------------------------------
// (d) the domain surfaces the boundary is defined over exist
// ---------------------------------------------------------------------------

test('(d) every declared domain entry point exists and publishes at least one symbol', () => {
  const sources = new Map(collectTypeScriptSources(SRC_DIR).map((source) => [source.path, source]));
  for (const barrelPath of DOMAIN_BARRELS) {
    const source = sources.get(barrelPath);
    assert.ok(source !== undefined, `${barrelPath} is missing — the domain has no explicit entry point`);
    assert.match(source.text, /^export /m, `${barrelPath} publishes nothing — an entry point with an empty surface is not a boundary`);
  }
  // `shared/hooks` is declared as a domain without a barrel on purpose: its hooks are consumed by
  // file path, and a barrel over them would add a re-export edge every hook mock has to carry.
  const hooks = [...sources.keys()].filter((filePath) => filePath.startsWith('shared/hooks/'));
  assert.ok(hooks.length > 0, 'the hooks domain disappeared from the tree');
  console.log(`(d) domain barrels=${DOMAIN_BARRELS.length} hooksFiles=${hooks.length}`);
});

// ---------------------------------------------------------------------------
// (AC1) the domain inventory: files / exported entities / fan-in / fan-out
// ---------------------------------------------------------------------------
//
// Printed, not asserted: the readings are evidence for the task's inventory AC1 and move with every
// ordinary feature commit. The direction rules above are what is pinned.

test('(AC1) prints the per-domain file/entity/fan-in/fan-out inventory', () => {
  const sources = collectTypeScriptSources(SRC_DIR);
  const graph = scanFileImportGraph(sources, { includeDynamic: true });
  console.log('(AC1) domain            files  entities  fanIn  fanOut');
  for (const domain of DOMAINS) {
    const files = sources.filter((source) => domainOfSharedPath(source.path) === domain);
    const entities = files.reduce((total, source) => total + countExportedDeclarations(source.path, source.text), 0);
    const isDomain = (filePath: string): boolean => domainOfSharedPath(filePath) === domain;
    const fanIn = graph.fileEdges.filter((edge) => !isDomain(edge.from) && isDomain(edge.to)).length;
    const fanOut = graph.fileEdges.filter((edge) => isDomain(edge.from) && !isDomain(edge.to)).length;
    console.log(
      `(AC1) ${domain.padEnd(16)} ${String(files.length).padStart(5)}  ${String(entities).padStart(8)}  ` +
        `${String(fanIn).padStart(5)}  ${String(fanOut).padStart(6)}`,
    );
  }
  console.log(`(AC1) src/shared totals: files=${sources.filter((source) => isUnderShared(source.path)).length}`);
});
