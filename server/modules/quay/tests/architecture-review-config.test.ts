/**
 * The cloudpit host persists its architecture-review cadence in the TRACKED
 * `.quay/config.yml`.
 *
 * Why this test exists: Quay's quality-gate driver already defaults the
 * `architecture_review` routine to enabled + 60 minutes when the section is
 * ABSENT (`ARCH_REVIEW_INTERVAL_MIN_DEFAULT = 60`). Relying on that default
 * leaves the host's expected cadence implicit — nothing in the repository says
 * what it should be. This test pins the declaration that the host actually
 * carries, and proves it is read from config rather than silently falling back
 * to the driver default.
 *
 * The reader below mirrors `readArchitectureReviewConfig` /
 * `parseArchitectureReviewSection` in Quay's `quality-gate-driver.ts` (the same
 * shape the driver consumes), so a config that this test accepts is a config
 * the real driver accepts — and a config it rejects is one the driver would
 * record as `failed` rather than silently defaulting.
 *
 * Non-vacuity: the negative controls below (absent, disabled, malformed, a
 * non-60m interval) each drive the reader to a reading that is NOT the
 * 60-minute cadence, so a deleted or misspelled declaration cannot leave this
 * test green.
 *
 * Run directly:
 *   ./node_modules/.bin/tsx --tsconfig server/tsconfig.json \
 *     --import ./scripts/undici-blocked-ports-preload.mjs --test \
 *     server/modules/quay/tests/architecture-review-config.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { parse as parseYaml } from 'yaml';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../../..');
const CONFIG_PATH = path.join(REPO_ROOT, '.quay', 'config.yml');

// Mirrors the constants in `quality-gate-driver.ts`. Kept local (not imported
// from the Quay plugin distribution) so this test reads the checkout it runs
// in, not whatever host kernel happens to be installed.
const ARCH_REVIEW_INTERVAL_MIN_DEFAULT = 60;
const ARCH_REVIEW_MIN_INTERVAL_MINUTES = 60;

type ArchReviewConfig = { enabled: boolean; intervalMinutes: number | null };

type ArchReviewRead =
  | { present: false; config: null; error: null }
  | { present: true; config: null; error: string }
  | { present: true; config: ArchReviewConfig; error: null };

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseIntervalTrigger(raw: string): { kind: 'interval'; minutes: number } {
  const match = /^interval:(\d+)m$/.exec(raw.trim());
  if (match === null) {
    throw new Error(`unrecognized trigger "${raw}" (expected interval:<N>m)`);
  }
  return { kind: 'interval', minutes: Number(match[1]) };
}

function parseArchitectureReviewSection(raw: unknown): ArchReviewRead {
  if (!isMapping(raw)) {
    return { present: true, config: null, error: 'architecture_review must be a mapping' };
  }
  if (typeof raw.enabled !== 'boolean') {
    return {
      present: true,
      config: null,
      error: `architecture_review needs a boolean 'enabled' (got ${raw.enabled === undefined ? 'missing' : JSON.stringify(raw.enabled)})`,
    };
  }
  if (raw.enabled === false) {
    return { present: true, config: { enabled: false, intervalMinutes: null }, error: null };
  }
  if (typeof raw.interval !== 'string') {
    return {
      present: true,
      config: null,
      error: `architecture_review needs an 'interval' string of the form interval:<N>m (got ${raw.interval === undefined ? 'missing' : JSON.stringify(raw.interval)})`,
    };
  }
  let minutes: number;
  try {
    minutes = parseIntervalTrigger(raw.interval).minutes;
  } catch (error) {
    return { present: true, config: null, error: `architecture_review invalid 'interval' — ${(error as Error).message}` };
  }
  if (!Number.isInteger(minutes) || minutes < ARCH_REVIEW_MIN_INTERVAL_MINUTES) {
    return {
      present: true,
      config: null,
      error: `architecture_review interval ${minutes}m is below the ${ARCH_REVIEW_MIN_INTERVAL_MINUTES}m floor — refused, not silently rounded`,
    };
  }
  return { present: true, config: { enabled: true, intervalMinutes: minutes }, error: null };
}

function readArchitectureReview(configText: string): ArchReviewRead {
  let parsed: unknown;
  try {
    parsed = parseYaml(configText);
  } catch (error) {
    return { present: true, config: null, error: `.quay/config.yml is not valid YAML — ${(error as Error).message}` };
  }
  const loop = isMapping(parsed) ? parsed.loop : undefined;
  if (loop === undefined || loop === null) {
    return { present: false, config: null, error: null };
  }
  if (!isMapping(loop)) {
    return { present: true, config: null, error: "FAIL-CLOSED: .quay/config.yml 'loop:' must be a mapping" };
  }
  const raw = loop.architecture_review;
  if (raw === undefined || raw === null) {
    return { present: false, config: null, error: null };
  }
  return parseArchitectureReviewSection(raw);
}

/**
 * The driver's own precedence: an explicit CLI override wins, then a declared
 * config interval, then the built-in default. This task declares no CLI
 * override, so a well-formed section must resolve `source: config`.
 */
function intervalSource(read: ArchReviewRead, cliInterval: number | null = null): 'cli' | 'config' | 'default' {
  if (cliInterval !== null) return 'cli';
  if (read.config?.intervalMinutes != null) return 'config';
  return 'default';
}

function resolvedIntervalMinutes(read: ArchReviewRead, cliInterval: number | null = null): number {
  return cliInterval ?? read.config?.intervalMinutes ?? ARCH_REVIEW_INTERVAL_MIN_DEFAULT;
}

/** True only for "the tracked config explicitly pins a 60-minute cadence". */
function isSixtyMinuteCadence(read: ArchReviewRead): boolean {
  return (
    read.present &&
    read.error === null &&
    read.config !== null &&
    read.config.enabled === true &&
    read.config.intervalMinutes === 60 &&
    intervalSource(read) === 'config'
  );
}

test('the tracked .quay/config.yml pins the architecture-review cadence to 60 minutes', () => {
  const text = readFileSync(CONFIG_PATH, 'utf8');

  // Guard the raw surface too: the section must literally be declared, so a
  // reader bug can never manufacture a positive from an unrelated key.
  assert.match(text, /^ {2}architecture_review:$/m, '.quay/config.yml must declare loop.architecture_review');
  assert.match(text, /^ {4}interval: interval:60m$/m, '.quay/config.yml must declare interval: interval:60m');

  const read = readArchitectureReview(text);
  assert.equal(read.present, true);
  assert.equal(read.error, null);
  assert.deepEqual(read.config, { enabled: true, intervalMinutes: 60 });
  assert.equal(intervalSource(read), 'config');
  assert.equal(resolvedIntervalMinutes(read), 60);
  assert.equal(isSixtyMinuteCadence(read), true);
});

test('an absent architecture_review section is not a 60-minute declaration', () => {
  const read = readArchitectureReview('loop:\n  test_command: bash scripts/test.sh\n');
  assert.equal(read.present, false);
  assert.equal(read.error, null);
  assert.equal(read.config, null);
  // The driver would fall back to the default here; the point is that the
  // source is `default`, not the tracked `config`.
  assert.equal(intervalSource(read), 'default');
  assert.equal(isSixtyMinuteCadence(read), false);
});

test('enabled:false is a kill switch, not a cadence', () => {
  const read = readArchitectureReview(
    'loop:\n  architecture_review:\n    enabled: false\n    interval: interval:60m\n',
  );
  assert.equal(read.present, true);
  assert.equal(read.error, null);
  assert.deepEqual(read.config, { enabled: false, intervalMinutes: null });
  assert.equal(isSixtyMinuteCadence(read), false);
});

test('a malformed section is refused rather than silently defaulted', () => {
  const nonStringInterval = readArchitectureReview(
    'loop:\n  architecture_review:\n    enabled: true\n    interval: 60\n',
  );
  assert.equal(nonStringInterval.present, true);
  assert.equal(nonStringInterval.config, null);
  assert.notEqual(nonStringInterval.error, null);
  assert.equal(isSixtyMinuteCadence(nonStringInterval), false);

  const unparseableInterval = readArchitectureReview(
    'loop:\n  architecture_review:\n    enabled: true\n    interval: "every hour"\n',
  );
  assert.equal(unparseableInterval.config, null);
  assert.notEqual(unparseableInterval.error, null);
  assert.equal(isSixtyMinuteCadence(unparseableInterval), false);

  const missingEnabled = readArchitectureReview(
    'loop:\n  architecture_review:\n    interval: interval:60m\n',
  );
  assert.equal(missingEnabled.config, null);
  assert.notEqual(missingEnabled.error, null);
  assert.equal(isSixtyMinuteCadence(missingEnabled), false);
});

test('a valid but non-60m interval does not satisfy the 60-minute cadence', () => {
  const slower = readArchitectureReview(
    'loop:\n  architecture_review:\n    enabled: true\n    interval: interval:120m\n',
  );
  assert.equal(slower.present, true);
  assert.equal(slower.error, null);
  assert.deepEqual(slower.config, { enabled: true, intervalMinutes: 120 });
  assert.equal(intervalSource(slower), 'config');
  assert.equal(resolvedIntervalMinutes(slower), 120);
  assert.equal(isSixtyMinuteCadence(slower), false);

  // Below the 60m floor the driver refuses instead of rounding up.
  const tooFast = readArchitectureReview(
    'loop:\n  architecture_review:\n    enabled: true\n    interval: interval:30m\n',
  );
  assert.equal(tooFast.present, true);
  assert.equal(tooFast.config, null);
  assert.match(String(tooFast.error), /below the 60m floor/);
  assert.equal(isSixtyMinuteCadence(tooFast), false);
});
