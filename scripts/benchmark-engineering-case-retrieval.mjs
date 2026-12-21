#!/usr/bin/env node
/**
 * AC-556 — engineering case RETRIEVAL BENCHMARK over a committed sanitized fixture.
 *
 *   node scripts/benchmark-engineering-case-retrieval.mjs --fixture <fixture.json> --json
 *
 * The fixture is a list of structured case SOURCES plus three retrieval scenarios. Every source
 * is ingested through the PRODUCTION case index (`server/modules/observation/engineering-cases.ts`,
 * loaded under tsx because it is TypeScript) and every query is answered through that index's
 * public read surface (`index.query`). Nothing here re-implements the index or the query: this
 * file only measures it.
 *
 * WHAT IS REPORTED (per retrieval CLASS and aggregated)
 *   · recall@k             mean over queries of |expected sources in the top-k| / |expected|
 *   · sourceCorrectness    share of returned hits whose every sourceRef is a fixture source with
 *                          a complete availability reading — proves results link to real sources
 *   · staleResultRate      share of returned hits whose case is stale/unknown
 *   · duplicateRate        share of returned hits that repeat a caseKey inside one query
 *   · incrementalIngestCost counted reads on an incremental rebuild after one source changed
 *                          (considered / skipped / reingested / ingested / duplicates / readErrors)
 *   · cjkCharacters        Han characters in the committed fixture (a CJK retrieval claim needs
 *                          non-zero coverage; `requiresCjk: true` makes zero a red run)
 *
 * CLASSES, NOT ONE AGGREGATE: a scenario is either GATED (its recall must clear the floor) or
 * DIAGNOSTIC (`gating: false`) — a class whose measured recall is the reading itself, e.g. the
 * synonym/paraphrase gap an alias or embedding follow-up would have to close. `recallByClass`
 * and `weakestRecallClass` name which class loses recall instead of hiding it in a mean.
 *
 * HARD INVARIANTS (a broken run is red, never a quiet zero):
 *   · no returned hit may say `verified` while one of its sources is currently unavailable;
 *   · every returned hit's sources must be fixture sources with complete availability;
 *   · each query is answered twice and must be byte-identical (stable ordering);
 *   · every GATED class and the gated aggregate must clear the measured floor; at least one
 *     class must be gated, and the fixture must not be vacuous.

 *
 * The report is deterministic: it carries the fixture's SHA-256 and every source fingerprint,
 * contains no timestamp, temporary path or measured wall-clock, and is reproducible from the
 * committed fixture alone. It is not itself evidence unless committed — the task writes the
 * output to `docs/evidence/engineering-case-retrieval.json`.
 *
 * The `.mjs` runs under bare `node`; the first pass re-executes itself through `tsx` (with
 * `server/tsconfig.json`) so the production index's `@/` aliases resolve in any tree.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const TSX_MARKER = 'ENGINEERING_CASE_BENCHMARK_UNDER_TSX';
const SERVER_TSCONFIG = path.join(REPO_ROOT, 'server', 'tsconfig.json');
const INDEX_MODULE_REL = path.join('server', 'modules', 'observation', 'engineering-cases.ts');
const DEFAULT_FIXTURE = 'server/modules/observation/tests/fixtures/engineering-cases.json';
/** The fixture's declared observation base; the fixed clock keeps the reading reproducible. */
const FIXED_NOW = 1_797_000_000_000;
/** A run that returns nothing relevant is a red benchmark, not a green one. */
const RECALL_FLOOR = 0.8;
const MIN_SOURCES = 8;
const MIN_QUERIES = 3;
const EXPECTED_SCENARIOS = 3;

/**
 * @typedef {{ kind: string, ref: string, fingerprint?: string }} SourceRef
 * @typedef {{ source: SourceRef, kind: string, title: string, revision: string, observedAt: number, availability?: string, readErrors?: Array<{ source: string, message: string }>, summary: Record<string, unknown>, evidenceRefs?: SourceRef[] }} FixtureSource
 * @typedef {{ id: string, k?: number, query: Record<string, unknown>, expectedSources: string[] }} FixtureQuery
 * @typedef {{ scenario: string, gating?: boolean, queries: FixtureQuery[] }} FixtureScenario
 * @typedef {{ version: number, fixture: string, note: string, observedAt: number, requiresCjk?: boolean, sources: FixtureSource[], scenarios: FixtureScenario[], incrementalChanges: Record<string, { source: string }> }} Fixture
 * @typedef {{ kind: string, ref: string, address: string, availability: string }} SourceReading
 * @typedef {{ caseKey: string, state: string, verification: string, sourceRefs: SourceRef[], evidenceRefs: SourceRef[], sourceAvailability: SourceReading[] }} Hit
 * @typedef {{ considered: number, ingested: number, duplicates: number, skipped: number, readErrors: number, caseCount: number }} IngestSummary
 * @typedef {{ sourceRefs: SourceRef[], sourceFingerprint: string }} StoredCase
 * @typedef {{ id: string, k: number, expected: string[], found: string[], recall: number, hits: number, sourceCorrect: number, stale: number, duplicate: number, verifiedFromUnavailable: number, stable: boolean }} QueryReading
 */

/** @param {SourceRef} ref */
function addressOf(ref) {
  return `${ref.kind}:${ref.ref}`;
}

/** @param {string[]} argv */
function parseArgs(argv) {
  let fixture = DEFAULT_FIXTURE;
  let json = false;
  let task = 'gap-engineering-case-query-benchmark';
  /** @type {string | null} */
  let out = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--fixture') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error('--fixture needs a path');
      fixture = value;
      index += 1;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--task') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error('--task needs a task id');
      task = value;
      index += 1;
    } else if (arg === '--out') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error('--out needs a path');
      out = value;
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      process.stdout.write('usage: node scripts/benchmark-engineering-case-retrieval.mjs --fixture <path> [--json] [--out <path>] [--task <id>]\n');
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { fixture, json, out, task };
}

/** @param {string} text */
function countCjkCharacters(text) {
  let count = 0;
  for (const character of text) if (/\p{Script=Han}/u.test(character)) count += 1;
  return count;
}

/** @param {Fixture} fixture */
function validateFixture(fixture) {
  if (typeof fixture !== 'object' || fixture === null) throw new Error('the fixture must be a JSON object');
  if (fixture.version !== 1) throw new Error(`unsupported fixture version: ${String(fixture.version)}`);
  if (!Array.isArray(fixture.sources) || fixture.sources.length < MIN_SOURCES) throw new Error(`the fixture must hold at least ${MIN_SOURCES} sources`);
  if (!Array.isArray(fixture.scenarios) || fixture.scenarios.length !== EXPECTED_SCENARIOS) throw new Error(`the fixture must declare exactly ${EXPECTED_SCENARIOS} scenarios`);
  if (fixture.requiresCjk !== undefined && typeof fixture.requiresCjk !== 'boolean') throw new Error('`requiresCjk` must be a boolean when declared');
  const addresses = new Set(fixture.sources.map((source) => addressOf(source.source)));
  if (addresses.size !== fixture.sources.length) throw new Error('every fixture source must have a distinct address');
  let queries = 0;
  let gated = 0;
  for (const scenario of fixture.scenarios) {
    if (Array.isArray(scenario.queries) === false || scenario.queries.length === 0) throw new Error(`scenario ${scenario.scenario} declares no queries`);
    if (scenario.gating !== undefined && typeof scenario.gating !== 'boolean') throw new Error(`scenario ${scenario.scenario} \`gating\` must be a boolean when declared`);
    if (scenario.gating !== false) gated += 1;
    for (const query of scenario.queries) {
      queries += 1;
      if (query.expectedSources.length === 0) throw new Error(`query ${query.id} declares no expected sources`);
      for (const expected of query.expectedSources) {
        if (!addresses.has(expected)) throw new Error(`query ${query.id} expects ${expected}, which is not a fixture source`);
      }
    }
    if (fixture.incrementalChanges[scenario.scenario] === undefined) throw new Error(`scenario ${scenario.scenario} has no incremental change`);
  }
  if (queries < MIN_QUERIES) throw new Error(`the fixture must declare at least ${MIN_QUERIES} queries`);
  if (gated === 0) throw new Error('at least one scenario must be gated (`gating` absent or true); a fixture of diagnostics alone can never be green');
  return { addresses, queries, gated };
}

/** @param {string[]} expected @param {Iterable<string>} found */
function recallOf(expected, found) {
  const seen = new Set(found);
  const matched = expected.filter((address) => seen.has(address)).length;
  return matched / expected.length;
}

/** @param {number[]} values */
function mean(values) {
  if (values.length === 0) return 1;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * Loads the PRODUCTION index module. The URL is computed at runtime, so the scripts tsconfig
 * never tries to type-check a `.ts` specifier; under bare `node` this pass is already re-executed
 * through `tsx`, which is what resolves the module's `@/` aliases.
 */
async function loadIndexModule() {
  const url = pathToFileURL(path.join(REPO_ROOT, INDEX_MODULE_REL)).href;
  return import(url);
}

/**
 * Answers one query through the production read surface, twice, and measures it.
 * @param {any} index the production engineering case index (loaded from TypeScript under tsx)
 * @param {FixtureQuery} query
 * @param {Set<string>} knownSources
 * @returns {QueryReading}
 */
function measureQuery(index, query, knownSources) {
  const k = query.k ?? 5;
  const expected = query.expectedSources;
  const first = /** @type {Hit[]} */ (index.query(query.query)).slice(0, k);
  const second = /** @type {Hit[]} */ (index.query(query.query)).slice(0, k);
  const stable = JSON.stringify(first) === JSON.stringify(second);

  const found = first.flatMap((hit) => hit.sourceRefs.map(addressOf));
  const sourceCorrect = first.filter((hit) => hit.sourceRefs.every((ref) => knownSources.has(addressOf(ref)))
    && hit.sourceAvailability.length === hit.sourceRefs.length).length;
  const stale = first.filter((hit) => hit.state === 'stale' || hit.state === 'unknown').length;
  const keys = first.map((hit) => hit.caseKey);
  const duplicate = keys.length - new Set(keys).size;
  const verifiedFromUnavailable = first.filter((hit) => hit.verification === 'verified'
    && hit.sourceAvailability.some((reading) => reading.availability !== 'available')).length;

  return {
    id: query.id,
    k,
    expected,
    found,
    recall: recallOf(expected, found),
    hits: first.length,
    sourceCorrect,
    stale,
    duplicate,
    verifiedFromUnavailable,
    stable,
  };
}

/**
 * Measures an incremental rebuild after exactly one source revision changes.
 * @param {any} createIndex the production index factory (loaded from TypeScript under tsx)
 * @param {Fixture} fixture
 * @param {FixtureScenario} scenario
 * @param {string} directory
 */
function measureIncremental(createIndex, fixture, scenario, directory) {
  const change = fixture.incrementalChanges[scenario.scenario];
  const index = createIndex({ directory, now: () => FIXED_NOW });
  index.rebuild(fixture.sources, 'full');
  const changed = fixture.sources.map((source) => (addressOf(source.source) === change.source
    ? { ...structuredClone(source), revision: `${source.revision}:incremental-${scenario.scenario}` }
    : source));
  const summary = /** @type {IngestSummary} */ (index.rebuild(changed, 'incremental'));
  const reingested = summary.considered - summary.skipped;
  return {
    scenario: scenario.scenario,
    changedSource: change.source,
    mode: 'incremental',
    considered: summary.considered,
    skipped: summary.skipped,
    reingested,
    ingested: summary.ingested,
    duplicates: summary.duplicates,
    readErrors: summary.readErrors,
    caseCount: summary.caseCount,
    skippedFraction: summary.considered === 0 ? 0 : summary.skipped / summary.considered,
  };
}

/** @param {string} fixturePath @param {Buffer} bytes */
function fixtureProvenance(fixturePath, bytes) {
  const relativePath = path.relative(REPO_ROOT, fixturePath).split(path.sep).join('/');
  return { path: relativePath, sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}` };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const fixturePath = path.isAbsolute(options.fixture) ? options.fixture : path.resolve(process.cwd(), options.fixture);
  if (!fs.existsSync(fixturePath)) throw new Error(`fixture not found: ${options.fixture}`);
  const bytes = fs.readFileSync(fixturePath);
  const fixture = /** @type {Fixture} */ (JSON.parse(bytes.toString('utf8')));
  const { addresses, queries: queryCount } = validateFixture(fixture);
  const cjkCharacters = countCjkCharacters(bytes.toString('utf8'));
  if (fixture.requiresCjk === true && cjkCharacters === 0) {
    throw new Error('the fixture declares `requiresCjk` but carries zero Han characters — a CJK retrieval reading would be vacuous');
  }

  const { createEngineeringCaseIndex } = await loadIndexModule();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'engcase-benchmark-'));
  try {
    const index = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW });
    const ingest = /** @type {IngestSummary} */ (index.ingestAll(fixture.sources));

    /** @type {Record<string, string>} */
    const sourceFingerprints = {};
    for (const entry of /** @type {StoredCase[]} */ (index.list())) {
      for (const ref of entry.sourceRefs) sourceFingerprints[addressOf(ref)] = ref.fingerprint ?? entry.sourceFingerprint;
    }
    const provenance = fixtureProvenance(fixturePath, bytes);

    let hitsTotal = 0;
    let sourceCorrectTotal = 0;
    let staleTotal = 0;
    let duplicateTotal = 0;
    let verifiedFromUnavailableTotal = 0;
    /** @type {number[]} */
    const recallSamples = [];
    /** @type {QueryReading[]} */
    let readingsAll = [];

    const scenarios = fixture.scenarios.map((scenario, position) => {
      /** @type {QueryReading[]} */
      const readings = scenario.queries.map((query) => measureQuery(index, query, addresses));
      readingsAll = readingsAll.concat(readings);
      const gating = scenario.gating !== false;
      // Re-measure the derived invariants from the readings (they are the report's own numbers).
      hitsTotal += readings.reduce((sum, reading) => sum + reading.hits, 0);
      sourceCorrectTotal += readings.reduce((sum, reading) => sum + reading.sourceCorrect, 0);
      staleTotal += readings.reduce((sum, reading) => sum + reading.stale, 0);
      duplicateTotal += readings.reduce((sum, reading) => sum + reading.duplicate, 0);
      verifiedFromUnavailableTotal += readings.reduce((sum, reading) => sum + reading.verifiedFromUnavailable, 0);
      if (gating) recallSamples.push(...readings.map((reading) => reading.recall));
      const cost = measureIncremental(createEngineeringCaseIndex, fixture, scenario, path.join(directory, `incremental-${position}`));
      return {
        scenario: scenario.scenario,
        gating,
        queries: readings.length,
        recallAtK: mean(readings.map((reading) => reading.recall)),
        sourceCorrectness: readings.reduce((sum, reading) => sum + reading.sourceCorrect, 0) / Math.max(1, readings.reduce((sum, reading) => sum + reading.hits, 0)),
        staleResultRate: readings.reduce((sum, reading) => sum + reading.stale, 0) / Math.max(1, readings.reduce((sum, reading) => sum + reading.hits, 0)),
        duplicateRate: readings.reduce((sum, reading) => sum + reading.duplicate, 0) / Math.max(1, readings.reduce((sum, reading) => sum + reading.hits, 0)),
        stableOrdering: readings.every((reading) => reading.stable),
        results: readings,
        incrementalIngestCost: cost,
      };
    });

    const recallByClass = Object.fromEntries(scenarios.map((scenario) => [scenario.scenario, scenario.recallAtK]));
    const weakest = [...scenarios].sort((left, right) => left.recallAtK - right.recallAtK || left.scenario.localeCompare(right.scenario))[0];
    const metrics = {
      recallAtK: mean(recallSamples),
      recallByClass,
      weakestRecallClass: { class: weakest.scenario, recall: weakest.recallAtK, gating: weakest.gating },
      gatedClasses: scenarios.filter((scenario) => scenario.gating).map((scenario) => scenario.scenario),
      diagnosticClasses: scenarios.filter((scenario) => !scenario.gating).map((scenario) => scenario.scenario),
      sourceCorrectness: sourceCorrectTotal / Math.max(1, hitsTotal),
      staleResultRate: staleTotal / Math.max(1, hitsTotal),
      duplicateRate: duplicateTotal / Math.max(1, hitsTotal),
      verifiedFromUnavailableSources: verifiedFromUnavailableTotal,
      stableOrdering: readingsAll.every((reading) => reading.stable),
      incrementalReingested: scenarios.reduce((sum, scenario) => sum + scenario.incrementalIngestCost.reingested, 0),
      incrementalSkipped: scenarios.reduce((sum, scenario) => sum + scenario.incrementalIngestCost.skipped, 0),
    };

    // Fail closed: a benchmark whose invariants slipped must not look like a reading.
    if (metrics.verifiedFromUnavailableSources > 0) throw new Error(`${metrics.verifiedFromUnavailableSources} verified hit(s) rest on an unavailable source`);
    if (metrics.sourceCorrectness !== 1) throw new Error(`source correctness is ${metrics.sourceCorrectness}, expected every hit to link to a fixture source`);
    if (!metrics.stableOrdering) throw new Error('query ordering is not stable across two identical calls');
    for (const scenario of scenarios) {
      if (scenario.gating && scenario.recallAtK < RECALL_FLOOR) {
        throw new Error(`gated class ${scenario.scenario} recall@k ${scenario.recallAtK.toFixed(3)} is below the ${RECALL_FLOOR} floor (weakest class: ${weakest.scenario})`);
      }
    }
    if (metrics.recallAtK < RECALL_FLOOR) throw new Error(`gated recall@k ${metrics.recallAtK.toFixed(3)} is below the ${RECALL_FLOOR} floor`);

    const report = {
      version: 1,
      task: options.task,
      fixture: {
        ...provenance, sources: fixture.sources.length, scenarios: scenarios.length, queries: queryCount,
        cjkCharacters, requiresCjk: fixture.requiresCjk === true,
      },
      recallDefinition: 'mean over queries of |expected sources in the top-k| / |expected sources|; k is per query; gated recall@k means only `gating` classes whose recall must clear the floor',
      classSemantics: 'gating:true classes must clear the recall floor; gating:false classes are diagnostic readings (e.g. the paraphrase/synonym gap) and are named in metrics.weakestRecallClass, never averaged away',
      ingest: {
        considered: ingest.considered, ingested: ingest.ingested, duplicates: ingest.duplicates,
        skipped: ingest.skipped, readErrors: ingest.readErrors, caseCount: ingest.caseCount,
      },
      scenarios,
      metrics,
      provenance: { fixtureSha256: provenance.sha256, sourceFingerprints },
    };

    const text = `${JSON.stringify(report, null, 2)}\n`;
    if (options.out !== null) fs.writeFileSync(path.resolve(process.cwd(), options.out), text);
    if (options.json) {
      process.stdout.write(text);
    } else {
      process.stdout.write(`engineering case retrieval: ${fixture.sources.length} sources (${cjkCharacters} Han characters), ${queryCount} queries, ${scenarios.length} classes\n`);
      for (const scenario of scenarios) {
        process.stdout.write(`  ${scenario.scenario}${scenario.gating ? '' : ' (diagnostic)'}: recall@k=${scenario.recallAtK.toFixed(3)} sourceCorrectness=${scenario.sourceCorrectness.toFixed(3)} stale=${scenario.staleResultRate.toFixed(3)} duplicate=${scenario.duplicateRate.toFixed(3)} reingested=${scenario.incrementalIngestCost.reingested}/${scenario.incrementalIngestCost.considered}\n`);
      }
      process.stdout.write(`  gated recall@k=${metrics.recallAtK.toFixed(3)} weakest class=${metrics.weakestRecallClass.class} (${metrics.weakestRecallClass.recall.toFixed(3)}${metrics.weakestRecallClass.gating ? ', gated' : ', diagnostic'}); sourceCorrectness=${metrics.sourceCorrectness.toFixed(3)} stale=${metrics.staleResultRate.toFixed(3)} duplicate=${metrics.duplicateRate.toFixed(3)}\n`);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Re-runs this file under tsx (with the server tsconfig) so the production index's aliases resolve. */
function reexecUnderTsx() {
  let cli;
  try {
    cli = createRequire(import.meta.url).resolve('tsx/cli');
  } catch (error) {
    console.error(`benchmark-engineering-case-retrieval: tsx could not be resolved (${error instanceof Error ? error.message : String(error)})`);
    return 1;
  }
  const child = spawnSync(process.execPath, [cli, '--tsconfig', SERVER_TSCONFIG, fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, [TSX_MARKER]: '1' },
  });
  if (child.error !== undefined) {
    console.error(`benchmark-engineering-case-retrieval: could not run under tsx (${child.error.message})`);
    return 1;
  }
  return child.status ?? 1;
}

if (process.env[TSX_MARKER] !== '1') {
  process.exitCode = reexecUnderTsx();
} else {
  main().catch((error) => {
    console.error(`benchmark-engineering-case-retrieval: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
