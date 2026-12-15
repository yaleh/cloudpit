/**
 * Architecture-ratchet PIN FRESHNESS — a pin above its measurement is headroom.
 *
 * `architecture-ratchet.test.ts` only reds when a reading RISES above its pin. A pin that sits
 * ABOVE the measured tree is legal there, but every line of that gap is headroom a later change
 * can consume without reddening the ratchet. GOAL-064/AC-521 closes that gap for the entries its
 * evidence cites: after the provider/session ownership work landed, the five shared-orchestration
 * provider-name files measured 13 → 2, `lineBudget.totalLines` measured 314842 → 314710 (and has
 * fallen further since), and `session-host-manager.service.ts` measured 1750 → 1747.
 *
 * This criterion reads the COMMITTED baseline and the CURRENT measurement through the SAME
 * scanners `architecture-ratchet.test.ts` uses (imported, never re-implemented) and reds when a
 * targeted pin is above its measurement (stale headroom) or below it (a regression the ratchet
 * already caught). The declared tolerance is exact — {@link FRESHNESS_TOLERANCE} is 0 — so the
 * next regression reds immediately.
 *
 * The negative control mutates one pin at a time by a synthetic +1 in BOTH directions: a
 * measurement one above the pin (regression) and a pin one above the measurement (stale
 * headroom). Both must red, and the tolerance arm shows a declared tolerance of 1 would absorb
 * exactly one unit — so the tolerance is wired, not decorative.
 *
 * These are the entries GOAL-064/AC-521 cites; unrelated ratchet entries keep their own
 * `可下调基线` hints rather than being re-pinned by this task.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  collectSources,
  compareLineBudget,
  lineCounts,
  measure,
  readBaseline,
  type Baseline,
  type Readings,
} from './architecture-ratchet.test.js';

/**
 * The five "shared orchestration" provider-service files the goal's evidence names. Their
 * `providerNameBranches` pins summed to 13; the merged tree measures 2.
 */
export const TARGETED_PROVIDER_BRANCH_FILES = [
  'server/modules/providers/services/sessions/session-conversations-search.service.ts',
  'server/modules/providers/services/sessions/session-synchronizer.service.ts',
  'server/modules/providers/services/sessions/sessions.service.ts',
  'server/modules/providers/services/provider-runtime.service.ts',
  'server/modules/providers/services/resident-launch-options.service.ts',
] as const;

/** The oversize pin the goal's evidence names: 1750 pinned, 1747 measured. */
export const TARGETED_OVERSIZE_FILE = 'server/modules/session-hosts/session-host-manager.service.ts';

/** Exact by declaration: every targeted pin must equal its measurement on the merged tree. */
export const FRESHNESS_TOLERANCE = 0;

export type PinFreshnessSpec =
  | { kind: 'providerNameBranches'; file: string }
  | { kind: 'oversizeFiles'; file: string }
  | { kind: 'lineBudgetTotal'; file: '(total)' };

/** The targeted entries: five provider-name files, the cited oversize file, the lineBudget total. */
export const TARGETED_PINS: readonly PinFreshnessSpec[] = [
  ...TARGETED_PROVIDER_BRANCH_FILES.map((file) => ({ kind: 'providerNameBranches' as const, file })),
  { kind: 'oversizeFiles', file: TARGETED_OVERSIZE_FILE },
  { kind: 'lineBudgetTotal', file: '(total)' },
];

/** The current measurement, produced by the ratchet's own scanners. */
export type TreeMeasurement = { readings: Readings; lineCounts: Record<string, number> };

export type PinReading = { spec: PinFreshnessSpec; pin: number; measured: number };

/** Measure the real tree through the imported scanners — the one measurement implementation. */
export function measureTree(): TreeMeasurement {
  const sources = collectSources();
  return { readings: measure(sources), lineCounts: lineCounts(sources) };
}

/** The human label a violation names — shared by the comparator and the negative control. */
export function freshnessLabel(spec: PinFreshnessSpec): string {
  return spec.kind === 'lineBudgetTotal' ? 'lineBudget <total>' : `${spec.kind} ${spec.file}`;
}

/**
 * Read each targeted pin and its measurement. `lineBudget.totalLines` is compared against the sum
 * of the census files' measured line counts — exactly what `compareLineBudget`'s total uses.
 */
export function readTargetedPins(baseline: Baseline, tree: TreeMeasurement): PinReading[] {
  const totalLines = compareLineBudget(tree.lineCounts, baseline.lineBudget).totalLines;
  return TARGETED_PINS.map((spec) => {
    if (spec.kind === 'lineBudgetTotal') {
      return { spec, pin: baseline.lineBudget.totalLines, measured: totalLines };
    }
    return { spec, pin: baseline[spec.kind][spec.file] ?? 0, measured: tree.readings[spec.kind][spec.file] ?? 0 };
  });
}

/**
 * The freshness comparison. `pin - measured > tolerance` is stale headroom (RED); the opposite
 * direction is a regression the main ratchet already reds on (also RED here, so a caller cannot
 * read "fresh" while the tree has grown past the pin).
 */
export function comparePinFreshness(
  pins: readonly PinReading[],
  tolerance: number = FRESHNESS_TOLERANCE,
): string[] {
  const violations: string[] = [];
  for (const { spec, pin, measured } of pins) {
    const label = freshnessLabel(spec);
    if (pin - measured > tolerance) {
      violations.push(`ratchet-freshness: ${label} pin=${pin} measured=${measured} — pin 高于实测（陈旧余量，须按实测下调）`);
    } else if (measured - pin > tolerance) {
      violations.push(`ratchet-freshness: ${label} pin=${pin} measured=${measured} — 实测高于 pin（回归已发生）`);
    }
  }
  return violations;
}

test('(AC1) every targeted pin equals its measured reading on the merged tree', () => {
  const baseline = readBaseline();
  const tree = measureTree();
  const pins = readTargetedPins(baseline, tree);
  for (const { spec, pin, measured } of pins) {
    console.log(`(freshness) ${freshnessLabel(spec)} pin=${pin} measured=${measured}`);
  }
  const violations = comparePinFreshness(pins);
  console.log(`(freshness) targeted pins=${pins.length} violations=${violations.length}`);
  assert.deepEqual(violations, [], violations.join('\n'));
});

test('(AC1b) every targeted file is still in the ratchet scan set', () => {
  const scanned = new Set(collectSources().map((file) => file.path));
  for (const file of [...TARGETED_PROVIDER_BRANCH_FILES, TARGETED_OVERSIZE_FILE]) {
    assert.ok(scanned.has(file), `${file} disappeared from the ratchet scan set — update the freshness targets, do not delete the target`);
  }
  console.log(`(freshness) scan set files=${scanned.size}`);
});

test('(AC1-negative) a synthetic +1 reds in both directions for every targeted pin', () => {
  const pins = readTargetedPins(readBaseline(), measureTree());
  for (const target of pins) {
    const label = freshnessLabel(target.spec);

    // A measurement one above the pin: the regression direction.
    const grown = pins.map((pin) => (pin === target ? { ...pin, measured: pin.measured + 1 } : pin));
    const grownViolations = comparePinFreshness(grown, 0);
    assert.ok(
      grownViolations.some((violation) => violation.includes(label)),
      `+1 measurement must red ${label} — got ${grownViolations.join(' | ')}`,
    );

    // A pin one above the measurement: the stale-headroom direction the goal is about.
    const stale = pins.map((pin) => (pin === target ? { ...pin, pin: pin.pin + 1 } : pin));
    const staleViolations = comparePinFreshness(stale, 0);
    assert.ok(
      staleViolations.some((violation) => violation.includes(label)),
      `+1 pin must red ${label} — got ${staleViolations.join(' | ')}`,
    );
  }
  console.log(`(freshness) synthetic +1 red in both directions for ${pins.length} pins`);
});

test('(AC1-tolerance) a declared tolerance absorbs exactly that many units, not more', () => {
  const pins = readTargetedPins(readBaseline(), measureTree());
  const grown = pins.map((pin) => ({ ...pin, measured: pin.measured + 1 }));
  assert.deepEqual(comparePinFreshness(grown, 1), [], 'a declared tolerance of 1 must absorb a +1 measurement');
  assert.ok(comparePinFreshness(grown, 0).length > 0, 'the exact (0) tolerance must not absorb a +1 measurement');
  console.log('(freshness) tolerance wiring verified: tolerance=1 absorbs +1, tolerance=0 reds');
});
