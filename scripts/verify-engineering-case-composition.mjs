#!/usr/bin/env node
/**
 * GOAL-073 production wiring — the engineering case index composition criterion.
 *
 * Proves, against the SHIPPED sources and with a dynamic probe over a temporary data root:
 *   1. the composition root creates EXACTLY ONE index (`createEngineeringCaseIndex` is called once
 *      in the composition module; `server/main.ts` starts the process-wide instance once);
 *   2. the ingest path is BOUNDED and failure-contained — a throwing source leaves an `unknown`
 *      case and a log line, and the pass never throws;
 *   3. retention/reconcile runs ON SCHEDULE — `start()` fires the boot pass and then interval
 *      passes, and `stop()` stops them;
 *   4. a clean rebuild over the same sources EQUALS the incremental state;
 *   5. the wiring adds no transcript copy and no second fact store.
 *
 * Read-only. Exit: 0 = pass; 1 = a violation; 2 = usage; 3 = not evaluated (the dynamic probe
 * could not run — never reported as 0).
 *
 * Usage: node scripts/verify-engineering-case-composition.mjs --check [--root <tree>]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMPOSITION = 'server/modules/observation/engineering-case-composition.ts';
const MAIN = 'server/main.ts';

/**
 * @param {string} root
 * @param {string} relative
 * @returns {string | null}
 */
function readText(root, relative) {
  try {
    return fs.readFileSync(path.join(root, relative), 'utf8');
  } catch {
    return null;
  }
}

/**
 * @param {string} text
 * @param {string} needle
 * @returns {number}
 */
function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

/** Static readings that pin the wiring, not only the behaviour. */
/**
 * @param {string} root
 */
function checkStatic(root) {
  const violations = [];
  const readings = {};
  const composition = readText(root, COMPOSITION);
  const main = readText(root, MAIN);
  if (composition === null) violations.push(`${COMPOSITION} is missing — the production composition did not land`);
  if (main === null) violations.push(`${MAIN} is missing`);
  if (composition === null || main === null) return { violations, readings };

  // 1. exactly one index instance, created by the composition module.
  const created = countOccurrences(composition, 'createEngineeringCaseIndex(');
  readings.indexConstructions = created;
  if (created !== 1) violations.push(`${COMPOSITION} constructs the index ${created} time(s); the production composition must build exactly one`);
  const started = countOccurrences(main, 'startEngineeringCaseComposition(');
  readings.bootStarts = started;
  if (started !== 1) violations.push(`${MAIN} starts the composition ${started} time(s); the boot must start exactly one process-wide instance`);

  // 5a. no second fact store.
  if (composition.includes('createDurableEngineeringCaseStore')) {
    violations.push(`${COMPOSITION} opens a second durable store — the composition must reuse the case index`);
  }
  // 5b. no transcript copy: the composition reads no file.
  for (const banned of ["node:fs", 'readFileSync', 'readFile(', '.jsonl']) {
    if (composition.includes(banned)) violations.push(`${COMPOSITION} carries \`${banned}\` — the composition must not read transcripts`);
  }

  // 2. bounded: a batch limit and a slice of the candidate set.
  readings.hasBatchLimit = composition.includes('batchLimit');
  readings.hasSlice = composition.includes('.slice(');
  if (!readings.hasBatchLimit || !readings.hasSlice) violations.push(`${COMPOSITION} does not bound a pass with a batch limit and a slice`);

  // 3. scheduled reconcile: start() arms an interval and unrefs it.
  readings.hasInterval = composition.includes('setInterval(');
  readings.hasUnref = composition.includes('unref?.()');
  if (!readings.hasInterval || !readings.hasUnref) violations.push(`${COMPOSITION} does not schedule reconcile passes with an unref'd interval`);

  return { violations, readings };
}

/** Builds the tsx probe that drives the real composition module over temp data roots. */
/**
 * @param {string} root
 * @returns {string}
 */
function probeSource(root) {
  const composition = path.join(root, COMPOSITION);
  return [
    "import fs from 'node:fs';",
    `import { createEngineeringCaseComposition, startEngineeringCaseComposition, stopEngineeringCaseComposition } from ${JSON.stringify(composition)};`,
    'const FIXED = 1797000000000;',
    'const readings = {};',
    "const dir = process.env.ENGCASE_COMPOSE_DIR;",
    "const observed = { uri: 'cloudpit://session/probe', title: 'probe', status: { state: 'ok' },",
    "  digest: { activity: 'idle', conclusion: { text: 'TRANSCRIPT-PROBE-SECRET' } }, revision: 1, updatedAt: FIXED };",
    "const facts = { identify: () => ({ observedAt: new Date(FIXED).toISOString() }),",
    "  read: async () => ({ kind: 'inventory', operationId: 'op-1',",
    "    scope: { projectId: null, provider: null, limit: 20, offset: 0, filtersApplied: [] },",
    "    items: [{ sessionId: 's1', provider: 'claude', providerSessionId: null, projectId: null,",
    "      lifecycle: { stored: 'resident', live: true }, lastActivity: new Date(FIXED).toISOString() }],",
    "    total: 1, truncated: false, providers: ['claude'], unknown: [], readErrors: [] }) };",
    "const composition = createEngineeringCaseComposition({ directory: dir, now: () => FIXED,",
    "  observedObjects: () => [observed], knowledgeFacts: facts, log: () => {} });",
    "const first = await composition.runPass('manual');",
    "const second = await composition.runPass('manual');",
    'readings.ingested = first.ingested;',
    'readings.skipped = second.skipped;',
    'readings.caseCount = composition.index.list().length;',
    "readings.states = composition.index.list().map((entry) => entry.state).sort();",
    "readings.transcriptLeak = fs.readFileSync(dir + '/cases.jsonl', 'utf8').includes('TRANSCRIPT-PROBE-SECRET');",
    // Bounded pass: two sources, batchLimit one -> a single candidate per pass.
    'const bounded = createEngineeringCaseComposition({ directory: process.env.ENGCASE_BOUNDED_DIR, now: () => FIXED,',
    "  observedObjects: () => [observed, { ...observed, uri: 'cloudpit://session/probe-2', revision: 2 }], batchLimit: 1, log: () => {} });",
    "readings.boundedConsidered = (await bounded.runPass('manual')).considered;",
    // Failure containment.
    'const faultLogs = [];',
    'const faulting = createEngineeringCaseComposition({ directory: process.env.ENGCASE_FAULT_DIR, now: () => FIXED,',
    "  observedObjects: () => [], log: (line) => faultLogs.push(line),",
    "  faults: [{ kind: 'quay-task', ref: 'boom', read() { throw new Error('probe throw'); } }] });",
    "const faultPass = await faulting.runPass('manual');",
    'readings.faultFailures = faultPass.failures;',
    "readings.faultState = faulting.index.list()[0]?.state ?? null;",
    "readings.faultLogged = faultLogs.some((line) => line.includes('boom'));",
    // Scheduled reconcile: boot pass then interval passes.
    'const scheduled = createEngineeringCaseComposition({ directory: process.env.ENGCASE_SCHED_DIR, now: () => FIXED,',
    "  observedObjects: () => [], intervalMs: 20, log: () => {} });",
    'scheduled.start();',
    'await new Promise((resolve) => setTimeout(resolve, 120));',
    'scheduled.stop();',
    'readings.scheduledPasses = scheduled.passes;',
    'readings.runningAfterStop = scheduled.running;',
    // One process-wide instance.
    'const one = startEngineeringCaseComposition({ directory: process.env.ENGCASE_ONE_DIR, now: () => FIXED, log: () => {} });',
    'const two = startEngineeringCaseComposition({ directory: process.env.ENGCASE_TWO_DIR, now: () => FIXED, log: () => {} });',
    'readings.sameInstance = one === two && one.index === two.index;',
    'stopEngineeringCaseComposition();',
    // Clean rebuild equals the incremental state under a fixed clock.
    'const parity = createEngineeringCaseComposition({ directory: process.env.ENGCASE_PARITY_DIR, now: () => FIXED,',
    "  observedObjects: () => [observed], knowledgeFacts: facts, log: () => {} });",
    "await parity.runPass('manual');",
    'const before = JSON.stringify(parity.index.list());',
    'await parity.rebuild();',
    'readings.rebuildParity = JSON.stringify(parity.index.list()) === before;',
    "console.log('READINGS ' + JSON.stringify(readings));",
  ].join('\n');
}

/**
 * @param {string} root
 */
function runProbe(root) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'engcase-composition-verify-'));
  const probe = path.join(directory, 'probe.mts');
  fs.writeFileSync(probe, probeSource(root));
  const env = { ...process.env };
  for (const key of ['COMPOSE', 'BOUNDED', 'FAULT', 'SCHED', 'ONE', 'TWO', 'PARITY']) {
    env[`ENGCASE_${key}_DIR`] = path.join(directory, key.toLowerCase());
  }
  const result = spawnSync('npx', ['tsx', '--tsconfig', path.join(root, 'server/tsconfig.json'), probe], {
    cwd: root, encoding: 'utf8', timeout: 180_000, env,
  });
  fs.rmSync(directory, { recursive: true, force: true });
  if (result.error || result.status === null) {
    return { status: 'not-evaluated', detail: result.error ? String(result.error) : 'probe did not exit' };
  }
  if (result.status !== 0) return { status: 'failed', detail: String(result.stderr ?? result.stdout ?? '').slice(-1200) };
  const line = String(result.stdout).split('\n').find((entry) => entry.startsWith('READINGS '));
  if (line === undefined) return { status: 'not-evaluated', detail: 'probe printed no READINGS line' };
  try {
    return { status: 'ran', readings: JSON.parse(line.slice('READINGS '.length)) };
  } catch (error) {
    return { status: 'not-evaluated', detail: `probe readings were not JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function main() {
  const argv = process.argv.slice(2);
  if (!argv.includes('--check')) {
    console.error('usage: node scripts/verify-engineering-case-composition.mjs --check [--root <tree>]');
    process.exit(2);
  }
  let root = SCRIPT_ROOT;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--root') {
      const value = argv[index + 1];
      if (value === undefined) {
        console.error('--root needs a directory');
        process.exit(2);
      }
      root = path.resolve(value);
      index += 1;
    } else if (argv[index] !== '--check') {
      console.error(`unknown argument: ${argv[index]}`);
      process.exit(2);
    }
  }

  const { violations, readings } = checkStatic(root);
  for (const [key, value] of Object.entries(readings)) console.log(`${key}=${value}`);

  const probe = runProbe(root);
  if (probe.status === 'not-evaluated') {
    console.error(`NOT-EVALUATED: ${probe.detail}`);
    console.log('verdict=NOT-EVALUATED');
    process.exit(3);
  }
  if (probe.status === 'failed') {
    violations.push(`dynamic probe failed: ${probe.detail}`);
  } else if (probe.readings !== undefined) {
    const result = probe.readings;
    for (const key of ['ingested', 'skipped', 'caseCount', 'boundedConsidered', 'faultFailures', 'faultState', 'faultLogged', 'scheduledPasses', 'runningAfterStop', 'sameInstance', 'rebuildParity', 'transcriptLeak']) {
      console.log(`dynamic.${key}=${String(result[key])}`);
    }
    if (result.ingested !== 2) violations.push('an observed object and a knowledge fact were not both ingested');
    if (result.skipped !== 2) violations.push('an unchanged second pass did not skip both sources');
    if (result.caseCount !== 2) violations.push(`expected 2 cases, read ${result.caseCount}`);
    if (JSON.stringify(result.states) !== JSON.stringify(['verified', 'verified'])) violations.push(`expected two verified cases, read ${JSON.stringify(result.states)}`);
    if (result.transcriptLeak !== false) violations.push('a transcript payload reached the case file');
    if (result.boundedConsidered !== 1) violations.push(`a batchLimit=1 pass considered ${result.boundedConsidered} source(s); the ingest path is not bounded`);
    if (result.faultFailures !== 1) violations.push('a throwing source was not counted as a contained failure');
    if (result.faultState !== 'unknown') violations.push(`a throwing source left a ${String(result.faultState)} case, not unknown`);
    if (result.faultLogged !== true) violations.push('a throwing source was not logged');
    if (typeof result.scheduledPasses !== 'number' || result.scheduledPasses < 2) violations.push(`scheduled passes did not run (passes=${String(result.scheduledPasses)})`);
    if (result.runningAfterStop !== false) violations.push('stop() did not stop the scheduled passes');
    if (result.sameInstance !== true) violations.push('the composition root did not return one process-wide index instance');
    if (result.rebuildParity !== true) violations.push('a clean rebuild did not equal the incremental state');
  }

  if (violations.length > 0) {
    for (const violation of violations) console.error(`FAIL: ${violation}`);
    console.log(`verdict=FAIL violations=${violations.length}`);
    process.exit(1);
  }
  console.log('verdict=PASS');
}

main();
