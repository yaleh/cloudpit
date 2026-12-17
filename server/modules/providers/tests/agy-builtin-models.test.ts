/**
 * `AGY_PREDEFINED_MODELS` is the static table the picker and the resident
 * built-in resolver answer from when `agy models` is missing, times out, or
 * comes back empty. It is only useful if it is the catalog the live ACP session
 * actually offers — a table of ids `session/set_model` answers
 * `-32602 Unknown model ID` for is a picker that cannot run a turn.
 *
 * The readings this file checks against are committed under
 * `docs/evidence/agy-models-catalog/`:
 *
 *   · `agy-models-1.5.28.txt`   — verbatim `agy models` capture (gateway route)
 *   · `set-model-probe.jsonl`    — one live `session/set_model` per candidate id
 *
 * The catalog is route- and account-tier dependent, so both files are re-measured
 * together before the table is edited. A missing capture is a FAILURE here, not
 * a skip: a suite that skips its only evidence would go green on a stale table.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-builtin-models.test.ts
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const EVIDENCE_DIR = path.join(REPO_ROOT, 'docs', 'evidence', 'agy-models-catalog');
const CAPTURE_PATH = path.join(EVIDENCE_DIR, 'agy-models-1.5.28.txt');
const PROBE_PATH = path.join(EVIDENCE_DIR, 'set-model-probe.jsonl');
const CONSTANT_PATH = path.join(
  REPO_ROOT,
  'server',
  'modules',
  'providers',
  'list',
  'agy',
  'host',
  'catalog',
  'agy-builtin-models.ts',
);

/** The four tier-suffixed ids the stale table used to carry (official OAuth route). */
const STALE_TIER_IDS = [
  'gemini-4-hydrogen-high',
  'gemini-4-hydrogen-xhigh',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-low',
];

/** One parsed `agy models` row. */
type CatalogRow = { value: string; label: string };

/**
 * Parses `agy models` stdout into picker rows.
 *
 * Comments (`#`) and the `Fetching available models...` header have no tab and
 * are skipped; every other non-empty line is `id<TAB>name`.
 */
function parseCapture(text: string): CatalogRow[] {
  const rows: CatalogRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) {
      continue;
    }
    const tabIndex = line.indexOf('\t');
    if (tabIndex <= 0) {
      continue;
    }
    const value = line.slice(0, tabIndex).trim();
    const label = line.slice(tabIndex + 1).trim();
    if (value) {
      rows.push({ value, label: label || value });
    }
  }
  return rows;
}

/** The Gemini builtin rows of a capture: the static table's scope. */
function geminiRows(rows: CatalogRow[]): CatalogRow[] {
  return rows.filter((row) => row.label.startsWith('Gemini '));
}

/** Reads one JSONL evidence file into records. */
function readJsonl(filePath: string): Array<Record<string, unknown>> {
  return readFileSync(filePath, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const { AGY_PREDEFINED_MODELS } = await import(
  '@/modules/providers/list/agy/host/catalog/agy-builtin-models.js'
);
const FALLBACKS_PATH = path.join(REPO_ROOT, 'src', 'modules', 'chat-session', 'hooks', 'providerFallbacks.ts');

test('the capture and the live probe exist (missing evidence fails, never skips)', () => {
  assert.ok(existsSync(CAPTURE_PATH), `missing \`agy models\` capture at ${CAPTURE_PATH}`);
  assert.ok(existsSync(PROBE_PATH), `missing live set_model probe at ${PROBE_PATH}`);
});

test('AGY_PREDEFINED_MODELS.OPTIONS is exactly the capture\'s Gemini builtin rows', () => {
  const capture = parseCapture(readFileSync(CAPTURE_PATH, 'utf8'));
  assert.ok(capture.length > 0, 'the capture parses to model rows');

  const expected = geminiRows(capture);
  assert.ok(expected.length > 0, 'the capture carries Gemini builtin rows');
  assert.deepEqual(
    AGY_PREDEFINED_MODELS.OPTIONS,
    expected,
    'every static row is a capture row, with the capture label',
  );

  // AC1: each constant id appears in the capture exactly once.
  for (const option of AGY_PREDEFINED_MODELS.OPTIONS) {
    const hits = capture.filter((row) => row.value === option.value).length;
    assert.equal(hits, 1, `${option.value} appears exactly once in the capture`);
  }
});

test('the stale tier-suffixed ids appear in neither the table nor the capture', () => {
  const captureText = readFileSync(CAPTURE_PATH, 'utf8');
  const constantText = readFileSync(CONSTANT_PATH, 'utf8');

  // AC2, arm 1: the static table no longer names an id the gateway session
  // answers -32602 for.
  assert.equal(
    constantText.includes('gemini-4-hydrogen-'),
    false,
    'agy-builtin-models.ts must not spell a gemini-4-hydrogen-* tier id',
  );
  // AC2, arm 2: the capture is the gateway route's catalog — it offers the two
  // unsuffixed builtins, not the four OAuth tiers.
  assert.equal(
    captureText.includes('gemini-4-hydrogen-'),
    false,
    'the capture must not carry a gemini-4-hydrogen-* tier id',
  );
  // Non-vacuity: the stale ids are the ones under test, not an empty list.
  for (const stale of STALE_TIER_IDS) {
    assert.equal(AGY_PREDEFINED_MODELS.OPTIONS.some((option) => option.value === stale), false);
    assert.equal(captureText.includes(stale), false);
  }
});

test('DEFAULT is an id the live session accepted; every OPTION and every stale id is accounted for', () => {
  const records = readJsonl(PROBE_PATH);
  const accepted = records
    .filter((record) => record.kind === 'set-model-ok')
    .map((record) => String(record.modelId));
  const rejected = records
    .filter((record) => record.kind === 'set-model-error')
    .map((record) => String(record.modelId));

  const options = AGY_PREDEFINED_MODELS.OPTIONS.map((option) => option.value);
  assert.ok(options.length > 0, 'the table is non-empty');

  // AC4: each id the table can hand out was accepted by the real CLI.
  for (const option of options) {
    assert.ok(accepted.includes(option), `${option} returned {} from session/set_model`);
  }
  // AC3: DEFAULT is one of the accepted ids.
  assert.ok(
    accepted.includes(AGY_PREDEFINED_MODELS.DEFAULT),
    `DEFAULT ${AGY_PREDEFINED_MODELS.DEFAULT} is one of the ids the live session accepted`,
  );
  assert.ok(options.includes(AGY_PREDEFINED_MODELS.DEFAULT));
  // AC4, negative arm: the ids the old table carried were rejected on the same
  // connection, which is what made them a defect rather than a tier preference.
  for (const stale of STALE_TIER_IDS) {
    assert.ok(rejected.includes(stale), `${stale} is recorded as -32602 on the live session`);
  }
  // The probe read the same catalog the capture recorded.
  const session = records.find((record) => record.kind === 'session');
  const advertised = Array.isArray(session?.advertised) ? session.advertised.map(String) : [];
  assert.ok(advertised.length > 0, 'the probe recorded the advertised catalog');
  for (const option of options) {
    assert.ok(advertised.includes(option), `${option} is advertised by the live session`);
  }
});

test('the frontend first-paint fallback carries no unverified id', () => {
  // AC4 (route-aware static fallback): the frontend is a separate compilation
  // tree, so this reads its source rather than importing across the boundary.
  // The static table is GATEWAY-route scoped; a first-paint composer has not
  // yet read the catalog (and therefore not the route), so it must carry NO id
  // — an unverified one is what `session/set_model` answers -32602 for. The
  // catalog reconciliation fills the model in from `catalog.DEFAULT` once the
  // picker's list arrives.
  const fallbacks = readFileSync(FALLBACKS_PATH, 'utf8');
  const match = fallbacks.match(/\n\s*agy: '([^']*)',/);
  assert.ok(match, 'providerFallbacks.ts carries an agy entry');
  assert.equal(match[1], '', 'agy first-paint fallback must be empty (fail closed)');
  assert.notEqual(
    match[1],
    AGY_PREDEFINED_MODELS.DEFAULT,
    'the empty fallback is intentionally NOT the gateway static default',
  );
  assert.match(
    fallbacks,
    /AGY_PREDEFINED_MODELS|agy-builtin-models\.ts/,
    'the frontend comment points at the server constant whose route scoping it mirrors',
  );
});
