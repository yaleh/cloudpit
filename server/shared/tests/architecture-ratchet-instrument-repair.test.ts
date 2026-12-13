/**
 * Architecture-ratchet INSTRUMENT REPAIR — false-form fixtures (task
 * gap-architecture-ratchet-instrument-repair).
 *
 * The real-tree criterion lives in `architecture-ratchet.test.ts`. This file drives the SAME
 * exported scanner functions over the committed fixture parameters so the repaired instruments
 * have a red arm and a green arm for every behaviour the task changed:
 *
 *   AC1  a new provider (agy/codebuddy/dsh) is SEEN, and per-provider homes stay exempt; a
 *        baseline re-record carries forward a legacy `oversizeFiles` pin whose file shrank below
 *        the 800-line fence (a consumer freezes that ceiling).
 *   AC2  a read-only `new Set([...])` is NOT state; a `.set()`/`.add()` container IS.
 *   AC3  a 261-line file outside the census reds; a grandfathered entry stays green; the
 *        per-round burn-down quota is enforced by the re-record seam.
 *   AC4  a god package that only relocates files (directFiles falls, lines/fanOut do not) reds;
 *        a real split (recursive lines fall) stays green.
 *   AC7  duplicate groups red on growth, hint on a fall, and a missing snapshot is
 *        `not-evaluated` (fail-closed), never silently 0.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  baselineFrom,
  compareDuplicateGroups,
  compareGodPackages,
  compareLineBudget,
  compare,
  measure,
  measureGodPackages,
  moduleMutableState,
  providerIds,
  providerNameBranches,
  readDuplicateSnapshot,
  type Baseline,
  type DuplicateBaseline,
  type DuplicateScopes,
  type GodPackages,
  type LineBudgetBaseline,
  type SourceFile,
} from './architecture-ratchet.test.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(TEST_DIR, 'fixtures/architecture-ratchet-instrument-repair.json');

type MutableStateCase = { name: string; path: string; text: string; expected: number };
type GodPackageFile = { path: string; lines: number; import?: string };
type Fixture = {
  providerBranches: {
    sourcePath: string;
    sourceText: string;
    legacyIds: string[];
    derivedIds: string[];
    expectedLegacy: number;
    expectedDerived: number;
    providerOwned: Array<{ path: string; text: string }>;
  };
  mutableState: { cases: MutableStateCase[] };
  lineBudget: {
    newFile: { path: string; lines: number };
    grandfathered: { path: string; lines: number };
    newFileLimit: number;
    burnDownPerRound: number;
  };
  godPackage: {
    prefix: string;
    files: GodPackageFile[];
    onlyMove: { from: string; to: string };
    realSplit: { drop: string; to: string };
  };
  duplicateSnapshot: {
    evaluatedPath: string;
    growthScopes: DuplicateScopes;
    fallenBaselineScopes: DuplicateScopes;
  };
};

const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8')) as Fixture;

/** A valid TypeScript file whose line count is exactly `lines`. */
function textOfLines(lines: number, firstLine = '// filler'): string {
  const body = Array.from({ length: lines }, (_, index) => (index === 0 ? firstLine : `// filler ${index}`));
  return `${body.join('\n')}\n`;
}

/** A source file from the fixture that imports another fixture file on its first line. */
function fixtureFile(file: GodPackageFile): SourceFile {
  const first = file.import === undefined ? '// filler' : `import '${file.import}.js';`;
  return { path: file.path, text: textOfLines(file.lines, first) };
}

test('(AC1) provider-name branches see agy/codebuddy/dsh and per-provider homes stay exempt', () => {
  const { sourcePath, sourceText, legacyIds, derivedIds, expectedLegacy, expectedDerived, providerOwned } = fixture.providerBranches;
  const file: SourceFile = { path: sourcePath, text: sourceText };

  const legacy = providerNameBranches(file, legacyIds);
  const repaired = providerNameBranches(file, derivedIds);
  console.log(`(AC1) provider branches legacy=${legacy} repaired=${repaired}`);
  assert.equal(legacy, expectedLegacy, 'the legacy four-id instrument must see only the claude branch');
  assert.equal(repaired, expectedDerived, 'the derived instrument must see agy/codebuddy/dsh as well');
  assert.ok(repaired > legacy, 'the repaired instrument must see MORE than the legacy one');

  // The red arm: a baseline recorded under the legacy reading of the fixture reds once the
  // repaired instrument measures the same file.
  const baseline: Baseline = {
    measuredAt: '2026-12-13',
    note: 'fixture',
    oversizeFiles: {},
    moduleMutableState: {},
    hookStateHeavy: {},
    providerNameBranches: { [sourcePath]: expectedLegacy },
    smallHelperCopies: 0,
    lineBudget: { newFileLimit: 260, burnDownPerRound: 1000, totalLines: 0, grandfathered: {} },
    godPackages: {},
    duplicateGroups: { measuredAt: '2026-12-13', source: 'fixture', scopes: { server: 0, src: 0, shared: 0 } },
  };
  const readings = measure([file], derivedIds);
  const { violations } = compare(readings, baseline);
  console.log(`(AC1) red: ${violations.join(' | ')}`);
  assert.ok(
    violations.some((violation) => violation.includes('providerNameBranches') && violation.includes(sourcePath)),
    'the repaired reading must red against the legacy pin',
  );

  // The exemption rule: a provider-owned home is never counted, in either id set.
  for (const owned of providerOwned) {
    const ownedFile: SourceFile = { path: owned.path, text: owned.text };
    assert.equal(providerNameBranches(ownedFile, derivedIds), 0, `${owned.path} must be exempt`);
  }

  // The real union the criterion derives from must include the new providers.
  const ids = providerIds();
  console.log(`(AC1) derived provider ids=${ids.join(',')}`);
  for (const id of ['agy', 'codebuddy', 'dsh']) assert.ok(ids.includes(id), `the LLMProvider union must carry ${id}`);
});

test('(AC1) a baseline re-record keeps legacy oversize pins so a consumer never loses its ceiling', () => {
  // `cloudpit-goal-exit-gate.test.ts` freezes `oversizeFiles['server/shared/utils.ts']` as a
  // committed ceiling. A census run measures only files still OVER 800 lines, so a file that
  // shrank below the fence is absent from the reading — the pin must survive the re-record.
  const legacyPin = { 'server/shared/utils.ts': 116, 'src/modules/example/legacy.ts': 1900 };
  const next = baselineFrom([], '2026-12-13', { note: 'fixture', previousOversizeFiles: legacyPin });
  console.log(`(AC1) re-record oversizeFiles=${JSON.stringify(next.oversizeFiles)}`);
  assert.deepEqual(next.oversizeFiles, legacyPin, 'a legacy pin whose file is no longer oversize must be carried forward');

  // A measured entry wins (lowering is allowed) while the untouched legacy pin stays.
  const measured = baselineFrom([{ path: 'src/modules/example/regrown.ts', text: textOfLines(900) }], '2026-12-13', {
    note: 'fixture',
    previousOversizeFiles: legacyPin,
  });
  console.log(`(AC1) re-record with measured=${JSON.stringify(measured.oversizeFiles)}`);
  assert.equal(measured.oversizeFiles['src/modules/example/regrown.ts'], 900, 'a measured oversize file is recorded');
  assert.equal(measured.oversizeFiles['server/shared/utils.ts'], 116, 'the untouched legacy pin stays');
});

test('(AC2) module mutable state counts mutations, not read-only lookup tables', () => {
  for (const mutableCase of fixture.mutableState.cases) {
    const measured = moduleMutableState(mutableCase.text);
    console.log(`(AC2) ${mutableCase.name} mutable=${measured} expected=${mutableCase.expected}`);
    assert.equal(measured, mutableCase.expected, `${mutableCase.name}: moduleMutableState must be ${mutableCase.expected}`);
  }

  // The reading flows through measure() unchanged, so the criterion and the fixture agree.
  const readOnly = fixture.mutableState.cases.find((mutableCase) => mutableCase.name === 'readOnlySet');
  const mutated = fixture.mutableState.cases.find((mutableCase) => mutableCase.name === 'mutatedMap');
  assert.ok(readOnly !== undefined && mutated !== undefined, 'the fixture must carry both mutable-state arms');
  const readings = measure([{ path: readOnly.path, text: readOnly.text }, { path: mutated.path, text: mutated.text }], fixture.providerBranches.derivedIds);
  assert.equal(readings.moduleMutableState[readOnly.path] ?? 0, 0, 'a read-only Set must not appear in the reading');
  assert.equal(readings.moduleMutableState[mutated.path], 1, 'a mutated Map must appear in the reading');
});

test('(AC3) a 261-line new file reds, a grandfathered entry stays green, and burn-down is enforced', () => {
  const { newFile, grandfathered, newFileLimit, burnDownPerRound } = fixture.lineBudget;

  const emptyBudget: LineBudgetBaseline = { newFileLimit, burnDownPerRound, totalLines: 0, grandfathered: {} };
  const newFileRed = compareLineBudget({ [newFile.path]: newFile.lines }, emptyBudget);
  console.log(`(AC3) new-file red: ${newFileRed.violations.join(' | ')}`);
  assert.ok(
    newFileRed.violations.some((violation) => violation.includes('lineBudget') && violation.includes(newFile.path)),
    'a file over the 260-line ceiling and outside the census must red',
  );

  // A grandfathered file at 300 lines is not a "new file" and does not red.
  const grandfatherBudget: LineBudgetBaseline = {
    newFileLimit,
    burnDownPerRound,
    totalLines: grandfathered.lines,
    grandfathered: { [grandfathered.path]: grandfathered.lines },
  };
  const grandfatheredGreen = compareLineBudget({ [grandfathered.path]: grandfathered.lines }, grandfatherBudget);
  console.log(`(AC3) grandfathered violations=${grandfatheredGreen.violations.length}`);
  assert.deepEqual(grandfatheredGreen.violations, [], 'a grandfathered entry at its pinned lines must stay green');

  // The burn-down quota: a re-record that falls by less than the quota reds.
  const tooSmall = compareLineBudget(
    { [grandfathered.path]: grandfathered.lines - (burnDownPerRound - 1) },
    grandfatherBudget,
    { enforceBurnDown: true },
  );
  console.log(`(AC3) burn-down red: ${tooSmall.violations.join(' | ')}`);
  assert.ok(tooSmall.violations.some((violation) => violation.includes('burn-down')), 'a sub-quota re-record must red');

  const enough = compareLineBudget(
    { [grandfathered.path]: grandfathered.lines - burnDownPerRound },
    grandfatherBudget,
    { enforceBurnDown: true },
  );
  console.log(`(AC3) burn-down green violations=${enough.violations.length}`);
  assert.deepEqual(enough.violations, [], 'a re-record that meets the quota must stay green');
});

test('(AC4) a god package that only relocates files reds while a real split stays green', () => {
  const { prefix, files, onlyMove, realSplit } = fixture.godPackage;
  const sources = files.map(fixtureFile);
  const baseline = measureGodPackages(sources, [prefix]);
  console.log(`(AC4) baseline ${prefix} ${JSON.stringify(baseline[prefix])}`);
  assert.equal(baseline[prefix].directFiles, 2, 'the baseline package holds two direct files');
  assert.equal(baseline[prefix].files, 3, 'the baseline package holds three recursive files');
  assert.equal(baseline[prefix].lines, 300, 'the baseline package holds 300 recursive lines');
  assert.equal(baseline[prefix].fanOut, 1, 'the baseline package has one outbound edge');
  assert.equal(baseline[prefix].fanIn, 1, 'the baseline package has one inbound edge');

  // Only-move: two.ts is shoved into sub/ — directFiles falls, recursive lines and fanOut do not.
  const movedSources = sources.map((file) => (file.path === onlyMove.from ? { ...file, path: onlyMove.to } : file));
  const moved = measureGodPackages(movedSources, [prefix]);
  console.log(`(AC4) only-move ${prefix} ${JSON.stringify(moved[prefix])}`);
  assert.equal(moved[prefix].directFiles, 1, 'the relocation lowers the direct file count');
  const movedComparison = compareGodPackages(moved, baseline);
  console.log(`(AC4) only-move red: ${movedComparison.violations.join(' | ')}`);
  assert.ok(
    movedComparison.violations.some((violation) => violation.includes('godPackages') && violation.includes('只搬迁')),
    'a relocation that does not lower lines or fanOut must red',
  );

  // Real split: two.ts leaves the package entirely — recursive lines fall.
  const splitSources = sources
    .filter((file) => file.path !== realSplit.drop)
    .concat({ path: realSplit.to, text: textOfLines(120) });
  const split = measureGodPackages(splitSources, [prefix]);
  console.log(`(AC4) real-split ${prefix} ${JSON.stringify(split[prefix])}`);
  assert.equal(split[prefix].directFiles, 1, 'the split lowers the direct file count');
  assert.equal(split[prefix].lines, 180, 'the split lowers the recursive line count');
  const splitComparison = compareGodPackages(split, baseline);
  console.log(`(AC4) real-split violations=${splitComparison.violations.length}`);
  assert.deepEqual(splitComparison.violations, [], 'a split that lowers recursive lines must stay green');
});

test('(AC7) duplicate groups red on growth, hint on a fall, and a missing snapshot is not-evaluated (fail-closed)', () => {
  const snapshotPath = path.join(TEST_DIR, 'fixtures', fixture.duplicateSnapshot.evaluatedPath);
  const evaluated = readDuplicateSnapshot(snapshotPath);
  console.log(`(AC7) snapshot ${evaluated.status === 'evaluated' ? JSON.stringify(evaluated.scopes) : evaluated.reason}`);
  assert.equal(evaluated.status, 'evaluated', 'the committed snapshot must be evaluated');

  const baseline: DuplicateBaseline = {
    measuredAt: '2026-12-13',
    source: 'fixture',
    scopes: { server: 0, src: 0, shared: 0 },
  };

  // Growth: measured > baseline reds.
  const growthSnapshot = { status: 'evaluated' as const, measuredAt: '2026-12-13', source: 'fixture', scopes: fixture.duplicateSnapshot.growthScopes };
  const growth = compareDuplicateGroups(growthSnapshot, baseline);
  console.log(`(AC7) growth red: ${growth.violations.join(' | ')}`);
  assert.ok(growth.violations.some((violation) => violation.includes('duplicateGroups')), 'a measured rise must red');

  // Fall: measured < baseline is green and prints the lowering hint.
  const fallen: DuplicateScopes = { server: 0, src: 0, shared: 0 };
  const highBaseline: DuplicateBaseline = { ...baseline, scopes: fixture.duplicateSnapshot.fallenBaselineScopes };
  const fall = compareDuplicateGroups(
    { status: 'evaluated', measuredAt: '2026-12-13', source: 'fixture', scopes: fallen },
    highBaseline,
  );
  console.log(`(AC7) fall notes=${fall.notes.join(' | ')}`);
  assert.deepEqual(fall.violations, [], 'a measured fall must stay green');
  assert.ok(fall.notes.some((note) => note.includes('duplicateGroups') && note.includes('可下调基线')), 'a fall must print the lowering hint');

  // Missing snapshot: not-evaluated (never 0) and fail-closed (a violation).
  const missing = readDuplicateSnapshot(path.join(os.tmpdir(), `architecture-ratchet-missing-${process.pid}-${Date.now()}.json`));
  console.log(`(AC7) missing status=${missing.status}`);
  assert.equal(missing.status, 'not-evaluated', 'a missing snapshot must be not-evaluated');
  const missingComparison = compareDuplicateGroups(missing, baseline);
  assert.ok(
    missingComparison.violations.some((violation) => violation.includes('not-evaluated')),
    'a missing snapshot must be fail-closed, not silently 0',
  );

  // Malformed snapshot: same fail-closed treatment.
  const malformedPath = path.join(os.tmpdir(), `architecture-ratchet-malformed-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(malformedPath, '{ "scopes": { "server": "many" } }');
  try {
    const malformed = readDuplicateSnapshot(malformedPath);
    console.log(`(AC7) malformed status=${malformed.status}`);
    assert.equal(malformed.status, 'not-evaluated', 'a malformed snapshot must be not-evaluated');
  } finally {
    fs.rmSync(malformedPath, { force: true });
  }
});
