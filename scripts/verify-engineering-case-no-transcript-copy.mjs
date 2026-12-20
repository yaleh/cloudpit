#!/usr/bin/env node
/**
 * AC-555 (b) — the NO-TRANSCRIPT-COPY criterion for the engineering case index (GOAL-073).
 *
 * Proves, against the SHIPPED sources and with a dynamic probe, that:
 *   1. case storage keeps exactly the frozen case projection (the contract's whitelist) — no
 *      extra field can be persisted;
 *   2. every adapter projects an explicit structured field list, and none of those fields is
 *      transcript-shaped (`transcript`/`messages`/`tool_calls`/`conversation`/`conclusion`);
 *   3. the adapters read no file — a source is structured data, so a transcript payload cannot
 *      be copied through them;
 *   4. an `unknown`/`readErrors` reading adapts to `unknown`, never `verified`, and a
 *      transcript-shaped summary is refused before it can reach the case file.
 *
 * The check is non-vacuous: the field-name rule runs a negative control that must reject a
 * synthetic transcript field each run.
 *
 * Read-only. Exit: 0 = pass; 1 = a violation; 2 = usage; 3 = not evaluated (the dynamic probe
 * could not be run — never reported as 0).
 *
 * Usage: node scripts/verify-engineering-case-no-transcript-copy.mjs --check [--root <tree>]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADAPTERS = 'server/modules/observation/engineering-case-adapters.ts';
const STORE = 'server/modules/observation/engineering-case-store.ts';
const INDEX = 'server/modules/observation/engineering-cases.ts';
const CONTRACT = 'server/modules/observation/core/engineering-case.ts';
const BANNED_FIELD = /transcript|messages|tool[_-]?calls|conversation|conclusion/i;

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
 * Extracts the quoted identifiers of one `export const NAME = ... as const;` literal (array or
 * object of arrays).
 * @param {string} source
 * @param {string} name
 * @returns {string[] | null}
 */
function extractLiteralIdentifiers(source, name) {
  const start = source.indexOf(`export const ${name} = `);
  if (start === -1) return null;
  const end = source.indexOf('as const;', start);
  if (end === -1) return null;
  return [...source.slice(start, end).matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

/**
 * The field-name rule: which projected names are transcript-shaped. Kept as a pure function so
 * the negative control below exercises the SAME rule the shipped field list is judged by.
 * @param {string[]} fields
 * @returns {string[]}
 */
function transcriptShapedFields(fields) {
  return fields.filter((field) => BANNED_FIELD.test(field));
}

/**
 * Static readings over the shipped sources.
 * @param {string} root
 * @returns {{ violations: string[], readings: Record<string, string> }}
 */
function checkStatic(root) {
  /** @type {string[]} */
  const violations = [];
  /** @type {Record<string, string>} */
  const readings = {};

  const adapters = readText(root, ADAPTERS);
  const store = readText(root, STORE);
  const index = readText(root, INDEX);
  const contract = readText(root, CONTRACT);
  for (const [relative, text] of [[ADAPTERS, adapters], [STORE, store], [INDEX, index], [CONTRACT, contract]]) {
    if (text === null) violations.push(`${relative} is missing — the case index did not land`);
  }
  if (adapters === null || store === null || contract === null) return { violations, readings };

  // 3. adapters read no file: a source is structured data, never a transcript path.
  if (/from\s+['"]node:fs(\/promises)?['"]/.test(adapters)) {
    violations.push(`${ADAPTERS} imports node:fs — adapters must receive structured snapshots, not read transcript files`);
  }
  if (/\.jsonl/.test(adapters)) violations.push(`${ADAPTERS} references a .jsonl file — adapters must not read transcripts`);

  // 2. every projected summary field is structured; none is transcript-shaped.
  const summaryFields = extractLiteralIdentifiers(adapters, 'SUMMARY_PROJECTION_FIELDS');
  if (summaryFields === null || summaryFields.length === 0) {
    violations.push(`${ADAPTERS} exports no SUMMARY_PROJECTION_FIELDS list — the projection cannot be checked`);
  } else {
    const banned = transcriptShapedFields(summaryFields);
    readings.summaryFields = `${summaryFields.length} projected fields, ${banned.length} transcript-shaped`;
    if (banned.length > 0) violations.push(`transcript-shaped summary field(s) projected: ${banned.join(', ')}`);
    // The observation digest's verbatim conclusion excerpt must stay OUT of the projection.
    if (summaryFields.includes('conclusion')) violations.push('the observation adapter projects `conclusion` — a case stores structured readings, not the assistant excerpt');
    // NEGATIVE CONTROL: the rule must reject a synthetic transcript field.
    const control = transcriptShapedFields(['transcript', 'messages', 'turnCount']);
    if (control.length !== 2) violations.push('the transcript-field rule is vacuous — it did not reject a synthetic transcript field');
    else readings.negativeControl = `rejected ${control.join(', ')}`;
  }

  // 1. the persisted row is exactly the contract's whitelist (+ caseKey/ingestedAt).
  const persisted = extractLiteralIdentifiers(store, 'ENGINEERING_CASE_PERSISTED_FIELDS');
  const normalizedStart = contract.indexOf('const normalized = {');
  const normalizedEnd = normalizedStart === -1 ? -1 : contract.indexOf('};', normalizedStart);
  if (persisted === null || persisted.length === 0) {
    violations.push(`${STORE} exports no ENGINEERING_CASE_PERSISTED_FIELDS list`);
  } else if (normalizedStart === -1 || normalizedEnd === -1) {
    violations.push(`${CONTRACT} no longer spells its stored ` + '`normalized`' + ' projection — the whitelist cannot be compared');
  } else {
    const contractFields = [...contract.slice(normalizedStart, normalizedEnd).matchAll(/^\s{6,}([A-Za-z_]+)\s*[:,]/gm)].map((match) => match[1]);
    const expected = [...contractFields, 'caseKey', 'ingestedAt'].sort();
    const measured = [...persisted].sort();
    readings.persistedFields = `${measured.length} fields`;
    if (JSON.stringify(measured) !== JSON.stringify(expected)) {
      violations.push(`persisted fields ${JSON.stringify(measured)} differ from the contract whitelist ${JSON.stringify(expected)}`);
    }
  }

  return { violations, readings };
}

/**
 * Builds the dynamic probe: unknown/readError input -> unknown, a transcript summary refused,
 * and a stored row equal to the persisted whitelist.
 * @param {string} root
 * @returns {string}
 */
function probeSource(root) {
  const adapters = path.join(root, ADAPTERS);
  const index = path.join(root, INDEX);
  const store = path.join(root, STORE);
  return [
    "import fs from 'node:fs';",
    `import { adaptKnowledgeFact } from ${JSON.stringify(adapters)};`,
    `import { createEngineeringCaseIndex } from ${JSON.stringify(index)};`,
    `import { ENGINEERING_CASE_PERSISTED_FIELDS } from ${JSON.stringify(store)};`,
    'const readings = {};',
    'const unknown = adaptKnowledgeFact({ kind: \'peer_result\', source: \'sessions.db\', sourceRef: \'ask#1\', observedAt: 1,',
    "  fields: { effort: { state: 'unknown', reason: 'no effort field' } },",
    "  readErrors: [{ source: 'transcript', message: 'EIO' }] });",
    'readings.unknownState = unknown.state;',
    'const dir = process.env.ENGCASE_PROBE_DIR;',
    'const index = createEngineeringCaseIndex({ directory: dir, now: () => 1797000000000 });',
    "const good = index.ingest({ source: { kind: 'observation', ref: 'cloudpit://session/clean' }, kind: 'verified_solution',",
    "  title: 'clean', revision: 'observation:1', observedAt: 1, summary: { activity: 'idle' },",
    "  evidenceRefs: [{ kind: 'observation', ref: 'cloudpit://session/clean' }] });",
    'readings.storedKeys = Object.keys(JSON.parse(fs.readFileSync(dir + \'/cases.jsonl\', \'utf8\').trim().split(\'\\n\')[0])).sort();',
    'readings.persisted = [...ENGINEERING_CASE_PERSISTED_FIELDS].sort();',
    "const bad = index.ingest({ source: { kind: 'observation', ref: 'cloudpit://session/payload' }, kind: 'verified_solution',",
    "  title: 'payload', revision: 'observation:2', observedAt: 1, summary: { transcript: ['{\"type\":\"user\"}'] },",
    "  evidenceRefs: [{ kind: 'observation', ref: 'cloudpit://session/payload' }] });",
    'readings.transcriptRefused = bad.readError !== null;',
    'readings.caseCount = index.list().length;',
    'readings.goodState = good.state;',
    'console.log(JSON.stringify(readings));',
  ].join('\n');
}

/**
 * Runs the probe under tsx against the real tree.
 * @param {string} root
 * @returns {{ status: 'ran' | 'not-evaluated' | 'failed', readings?: Record<string, unknown>, detail?: string }}
 */
function runProbe(root) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'engcase-verify-'));
  const probe = path.join(directory, 'probe.mts');
  const storeDir = path.join(directory, 'store');
  fs.writeFileSync(probe, probeSource(root));
  const result = spawnSync('npx', ['tsx', '--tsconfig', path.join(root, 'server/tsconfig.json'), probe], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180_000,
    env: { ...process.env, ENGCASE_PROBE_DIR: storeDir },
  });
  fs.rmSync(directory, { recursive: true, force: true });
  if (result.error || result.status === null) {
    return { status: 'not-evaluated', detail: result.error ? String(result.error) : 'probe did not exit' };
  }
  if (result.status !== 0) return { status: 'failed', detail: String(result.stderr ?? result.stdout ?? '').slice(-800) };
  try {
    return { status: 'ran', readings: JSON.parse(String(result.stdout).trim().split('\n').at(-1) ?? '{}') };
  } catch (error) {
    return { status: 'not-evaluated', detail: `probe output was not JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function main() {
  const argv = process.argv.slice(2);
  if (!argv.includes('--check')) {
    console.error('usage: node scripts/verify-engineering-case-no-transcript-copy.mjs --check [--root <tree>]');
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
    console.log(`dynamicUnknownState=${String(result.unknownState)}`);
    console.log(`dynamicGoodState=${String(result.goodState)}`);
    console.log(`dynamicCaseCount=${String(result.caseCount)}`);
    console.log(`dynamicTranscriptRefused=${String(result.transcriptRefused)}`);
    if (result.unknownState !== 'unknown') violations.push('an unknown/readError reading adapted to a non-unknown state');
    if (result.goodState !== 'verified' || result.caseCount !== 1) violations.push('a clean, evidenced source did not store exactly one verified case');
    if (result.transcriptRefused !== true) violations.push('a transcript-shaped summary was not refused');
    const stored = Array.isArray(result.storedKeys) ? result.storedKeys.map(String).sort() : [];
    const persisted = Array.isArray(result.persisted) ? result.persisted.map(String).sort() : [];
    if (JSON.stringify(stored) !== JSON.stringify(persisted)) violations.push(`stored row keys ${JSON.stringify(stored)} differ from the persisted whitelist`);
  }

  if (violations.length > 0) {
    for (const violation of violations) console.error(`FAIL: ${violation}`);
    console.log(`verdict=FAIL violations=${violations.length}`);
    process.exit(1);
  }
  console.log('verdict=PASS');
}

main();
