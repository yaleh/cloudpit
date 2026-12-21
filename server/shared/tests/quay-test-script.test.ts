import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

function runScript(args: string[]) {
  return spawnSync('bash', ['scripts/test.sh', ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, QUAY_TEST_DRY: '1' },
  });
}

// Runs scripts/test.sh for real (no QUAY_TEST_DRY) with extra env — the dispatch-order and
// static-stage test seams. QUAY_TEST_STOP_AFTER=order stops after collection and =stages after
// the two static stages, so neither seam executes the server test files.
function runSuite(args: string[], env: Record<string, string> = {}, timeoutMs = 120_000) {
  return spawnSync('bash', ['scripts/test.sh', ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: { ...process.env, ...env },
  });
}

// The exact list scripts/test.sh collects on the full path. Spelled the same way test.sh spells
// it, because AC1/AC3 compare the `order` seam against it byte-for-byte.
function collectedServerFiles(): string {
  const r = spawnSync(
    'bash',
    ['-c', "find server -name '*.test.ts' -o -name '*.test.js' | grep -v node_modules | sort"],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.equal(r.status, 0, `collection pipeline failed: ${r.stderr}`);
  return r.stdout;
}

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

// Writes one entry per line (with a trailing newline when non-empty) and returns the path — the
// shape both the collected-list seam and the duration baseline read.
function writeLines(file: string, lines: string[]): string {
  writeFileSync(file, lines.length ? lines.join('\n') + '\n' : '');
  return file;
}

// The stderr lines the dispatch block emits — the ones AC2/AC3 pin, one per run.
function dispatchLines(stderr: string): string[] {
  return stderr.split('\n').filter((line) => line.startsWith('test.sh: server dispatch '));
}

// Index of a stage's `__PERFILE__` row in stdout, or -1.
function perFileIndex(stdout: string, label: string): number {
  return stdout.split('\n').findIndex((line) => line.startsWith('__PERFILE__ ') && line.includes(` ${label} passed=`));
}

function endMs(stdout: string, label: string): number {
  const line = stdout.split('\n').find((l) => l.startsWith('__PERFILE__ ') && l.includes(` ${label} passed=`));
  assert.ok(line, `no __PERFILE__ row for ${label}`);
  const m = /end_ms=(\d+)/.exec(line);
  assert.ok(m, `no end_ms on the ${label} row: ${line}`);
  return Number(m[1]);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ── phase boundary readings (gap-suite-phase-boundary-timing) ─────────────────────────────────
// The closed set of stderr lines added to make the server-teardown -> e2e-launch span readable.
// Anchored, so a malformed line (an extra field, a non-numeric timestamp) reads as ABSENT here
// instead of as a near-match that would keep the pin vacuously green.
const PHASE_EVENTS = [
  'server-wait-returned',
  'server-collect-begin',
  'server-collect-end',
  'e2e-start',
] as const;

const PHASE_LINE_RE = /^suite-phase: run_id=(\S+) event=([a-z0-9-]+) ts_ms=(\d+)$/;

function phaseLines(stderr: string): Array<{ runId: string; event: string; tsMs: number }> {
  return stderr.split('\n').flatMap((line) => {
    const m = PHASE_LINE_RE.exec(line);
    return m ? [{ runId: m[1], event: m[2], tsMs: Number(m[3]) }] : [];
  });
}

// Every stdout line a COMPLETE (non-dry-run) invocation may print: the anchored `__PERFILE__` /
// `__PERFILE_KIND__` / `__PERFILE_FAILURE__` contract rows, the `not ok -` attribution line, the four
// summary counters, and blank separators. quay's per-file parser matches `__PERFILE__` with an
// ANCHORED regex and silently drops a row whose shape it does not recognise, so this is the pin
// that keeps the diagnostic events on stderr.
const PER_FILE_OK_RE = /^__PERFILE__ duration_ms=[0-9.]+ \S.* passed=(?:true|false)(?: end_ms=[0-9]+)?(?: cpu_ms=[0-9.]+)?(?: mem_peak_kb=[0-9.]+)?$/;
const PER_FILE_KIND_RE = /^__PERFILE_KIND__ file=\S+ kind=(?:infra|assert|unclassified)$/;
const PER_FILE_FAILURE_RE = /^__PERFILE_FAILURE__ \S+ failure=.+$/;
const NOT_OK_RE = /^not ok - \S.*$/;
const COUNTER_RE = /^# (?:tests|pass|fail|cancelled) [0-9]+$/;
// Pre-existing non-per-file stdout records a red/aborted run prints beside the report.
const KEPT_LOGS_RE = /^# suite-logs: /;
const WATCHDOG_TRACE_RE = /^suite-watchdog: trace /;

function assertCompleteRunStdoutContract(stdout: string, label: string): number {
  const rows: string[] = [];
  for (const line of stdout.split('\n')) {
    if (PER_FILE_OK_RE.test(line)) {
      rows.push(line);
    } else if (
      PER_FILE_KIND_RE.test(line) || PER_FILE_FAILURE_RE.test(line) || NOT_OK_RE.test(line) || COUNTER_RE.test(line) ||
      KEPT_LOGS_RE.test(line) || WATCHDOG_TRACE_RE.test(line) || line === ''
    ) {
      continue;
    } else {
      assert.fail(`${label}: unexpected stdout line ${JSON.stringify(line)} — stdout is the anchored per-file contract face`);
    }
  }
  return rows.length;
}

// A cheap, pure-function server test: it is a REAL positional file, so it drives the server
// pool's wait/collect control flow without paying for the heavy collection of the full suite.
const CHEAP_SERVER_TEST = 'server/shared/tests/strip-ansi-sequences.test.ts';

// The Scenario Runner's browser arm — the label the e2e lane records under and the spec its
// default command runs. Spelled the way test.sh spells it, because the pins below compare rows.
const E2E_SPEC = 'e2e/session-lifecycle-scenario.spec.ts';

// Writes a stub `npm` on its own PATH dir. test.sh drives `npm run typecheck` / `npm run lint`
// through it, so the stub can decide, structurally, whether the two stages overlap.
function writeNpmStub(dir: string, body: string): string {
  const bin = path.join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const npm = path.join(bin, 'npm');
  writeFileSync(npm, body, { mode: 0o755 });
  return bin;
}

test('value-taking quay flags are consumed together with their values', () => {
  const result = runScript([
    '--buckets', 'x', '--root', '.', '--state-dir', '.quay', '--runner', 'inner',
    '--log-file', '/tmp/l', '--run-id', 'r', '--test-concurrency=2', '--unknown-flag',
  ]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /concurrency=2, files=0/);
  assert.doesNotMatch(result.stderr, /Could not find/);
});

test('a positional test file that does not exist is an error, not a skip', () => {
  const result = runScript(['nonexistent.test.ts']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /test file not found/);
});

test('an existing positional test file is accepted', () => {
  const result = runScript(['server/shared/tests/quay-test-script.test.ts']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /files=1/);
});

test('quay scoped-gate flags: --for-task consumes the task id instead of treating it as a file', () => {
  const result = runScript(['--for-task', 'gap-quay-tests-page-perfile-wrapper', '--allow-thin']);
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stderr, /test file not found/);
});

test('--static-checks-doc exits 0 without running tests', () => {
  assert.equal(runScript(['--static-checks-doc']).status, 0);
});

test('AC7: the committed duration baseline is valid data, covers the suite, and documents its source', () => {
  const baseline = path.join(REPO_ROOT, 'scripts/suite-duration-baseline.tsv');
  assert.ok(existsSync(baseline), 'scripts/suite-duration-baseline.tsv must exist');
  const lines = readFileSync(baseline, 'utf8').split('\n');
  const header = lines.filter((l) => l.startsWith('#')).join('\n');
  const body = lines.filter((l) => l.trim() !== '' && !l.startsWith('#'));
  assert.ok(body.length > 0, 'the baseline must carry data lines');
  for (const line of body) {
    assert.match(line, /^[0-9]+\tserver\/\S+\.test\.(ts|js)$/, `baseline line must be <ms>TAB<server test path>: ${line}`);
  }

  const collected = collectedServerFiles().split('\n').filter(Boolean);
  const known = new Set(body.map((l) => l.slice(l.indexOf('\t') + 1)));
  const covered = collected.filter((f) => known.has(f)).length;
  assert.ok(covered >= collected.length * 0.9, `baseline covers ${covered}/${collected.length} collected files (< 90%)`);

  const top8 = [...body].sort((a, b) => Number(b.split('\t')[0]) - Number(a.split('\t')[0])).slice(0, 8);
  assert.ok(
    top8.some((l) => l.includes('voice-error-classification.false-forms.test.ts')),
    'the slowest file must be among the top 8 by duration',
  );

  assert.match(header, /verification-round\.jsonl/, 'the header must name the ledger the data came from');
  assert.match(header, /node -e/, 'the header must carry a re-runnable regeneration command');
  assert.match(header, /round[: ]+[0-9]+/i, 'the header must name the source round number');
});

// ── server dispatch: the collected-list seam ───────────────────────────────────────────────────
// QUAY_TEST_SERVER_FILES_FIXTURE (honoured by test.sh ONLY at QUAY_TEST_STOP_AFTER=order) supplies
// the collected list, so the ordering criteria can drive a large synthetic manifest instead of
// re-collecting this checkout's ~507 files for every case. Two plain (no-fixture) runs remain: the
// AC1 permutation check runs on the real collection, and AC3 pins the un-seamed collection to `find`.

test('AC1 (merged AC2+AC4): a valid baseline dispatches known files longest-first, keeps the rest in collected order, drops missing paths, loses or duplicates nothing, and positional files keep their given order', () => {
  const dir = tempDir('quay-ac1-');
  try {
    const fixture = path.join(dir, 'baseline.tsv');
    const slow = 'server/shared/tests/quay-test-script.test.ts';
    const mid = 'server/modules/providers/tests/model-gateway-end-to-end.test.ts';
    const fast = 'server/modules/mcp-gateway/tests/mcp-session-lifecycle.test.ts';
    const gone = 'server/does/not/exist.test.ts';
    writeFileSync(fixture, [`9000\t${slow}`, `7000\t${mid}`, `5000\t${fast}`, `1234\t${gone}`].join('\n') + '\n');

    // The expected tail is COMPUTED from the list test.sh itself collects, never pinned as a
    // literal: a sibling task adding a test file must not red this criterion for an unrelated
    // reason (and no 400-line history of count bumps is needed to keep it honest).
    const collected = collectedServerFiles().split('\n').filter(Boolean);
    const rest = collected.filter((f) => f !== slow && f !== mid && f !== fast);

    const r = runSuite([], { QUAY_TEST_STOP_AFTER: 'order', QUAY_SUITE_DURATION_BASELINE: fixture });
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout.split('\n').filter(Boolean);

    // AC2's readings, unchanged by the merge: descending known head, collected-order tail, and a
    // listed path that does not exist is dropped rather than dispatched.
    assert.deepEqual(out.slice(0, 3), [slow, mid, fast], 'the first 3 lines must be the listed files by descending duration');
    assert.deepEqual(out.slice(3), rest, 'baseline-unlisted files must follow in the collected (alphabetical) order');
    assert.ok(!out.includes(gone), 'a listed path that does not exist must not appear');

    // AC4's set reading, unchanged by the merge: the dispatch is a PERMUTATION of the collected list.
    assert.equal(out.length, collected.length, 'no file lost or duplicated');
    assert.deepEqual([...out].sort(), [...collected].sort(), 'the file set must be unchanged');

    const lines = dispatchLines(r.stderr);
    assert.equal(lines.length, 1, 'exactly one dispatch line on stderr');
    assert.match(
      lines[0],
      new RegExp(`^test\\.sh: server dispatch order=longest-first source=.* known=3 unknown=${rest.length}$`),
    );

    // AC4's positional arm: a reverse-alphabetical given order must be printed verbatim, never reordered.
    const first = slow;
    const second = fast;
    assert.ok(first > second, 'the fixture must give the alphabetically LATER file first');
    const rp = runSuite([first, second], { QUAY_TEST_STOP_AFTER: 'order' });
    assert.equal(rp.status, 0, rp.stderr);
    assert.deepEqual(rp.stdout.split('\n').filter(Boolean), [first, second]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC2: every broken-baseline case fails open to the collected order byte-for-byte, and says why on stderr', (t) => {
  const dir = tempDir('quay-ac2-');
  try {
    // ONE collected list for every case, deliberately NOT alphabetical: "fails open to the
    // collected order" must be distinguishable from "re-sorted alphabetically". The expected
    // output is computed exactly once here — each case below only swaps the baseline it is given,
    // so the per-case assertions can stay byte-exact without re-deriving the list.
    const manifest = [
      'server/zzz/late.test.ts',
      'server/aaa/early.test.ts',
      'server/mmm/middle.test.ts',
      'server/bbb/second.test.ts',
    ];
    const collectedFile = writeLines(path.join(dir, 'collected.txt'), manifest);
    const expected = manifest.join('\n') + '\n';
    const cases: Array<{ name: string; file: string; lines?: string }> = [
      { name: 'missing', file: path.join(dir, 'missing.tsv') },
      { name: 'empty', file: path.join(dir, 'empty.tsv'), lines: '' },
      { name: 'unparseable (non-numeric duration)', file: path.join(dir, 'badnum.tsv'), lines: 'abc\tserver/x.test.ts\n' },
      { name: 'unparseable (missing path)', file: path.join(dir, 'nopath.tsv'), lines: '123\n' },
    ];
    for (const c of cases) {
      if (c.lines !== undefined) writeFileSync(c.file, c.lines);
      const r = runSuite([], {
        QUAY_TEST_STOP_AFTER: 'order',
        QUAY_TEST_SERVER_FILES_FIXTURE: collectedFile,
        QUAY_SUITE_DURATION_BASELINE: c.file,
      });
      assert.equal(r.status, 0, `${c.name}: ${r.stderr}`);
      assert.equal(r.stdout, expected, `${c.name}: stdout must stay byte-for-byte the collected order`);
      const lines = dispatchLines(r.stderr);
      assert.equal(lines.length, 1, `${c.name}: exactly one dispatch line`);
      assert.match(lines[0], /^test\.sh: server dispatch order=alphabetical reason=.+$/, c.name);
    }

    // ④ unreadable. Mode bits cannot defeat a root runner, so probe before trusting the case.
    const unreadable = path.join(dir, 'unreadable.tsv');
    writeFileSync(unreadable, `9000\tserver/mmm/middle.test.ts\n`);
    chmodSync(unreadable, 0o000);
    const probe = spawnSync('bash', ['-c', 'test -r "$1"', '_', unreadable], { encoding: 'utf8' });
    if (probe.status === 0) {
      t.diagnostic('running as root: mode 000 is still readable, so the unreadable-baseline case is skipped here');
    } else {
      const r = runSuite([], {
        QUAY_TEST_STOP_AFTER: 'order',
        QUAY_TEST_SERVER_FILES_FIXTURE: collectedFile,
        QUAY_SUITE_DURATION_BASELINE: unreadable,
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, expected, 'unreadable: stdout must stay byte-for-byte the collected order');
      const lines = dispatchLines(r.stderr);
      assert.equal(lines.length, 1, 'unreadable: exactly one dispatch line');
      assert.match(lines[0], /^test\.sh: server dispatch order=alphabetical reason=/, 'unreadable');
    }

    // A VALID baseline announces longest-first with its source path and its known/unknown counts.
    // It carries a DUPLICATED row for the same path: first occurrence wins, so the file is
    // dispatched exactly once — never twice — and the unordered tail keeps the collected order.
    const valid = path.join(dir, 'valid.tsv');
    writeFileSync(valid, `9000\tserver/mmm/middle.test.ts\n7000\tserver/mmm/middle.test.ts\n`);
    const rv = runSuite([], {
      QUAY_TEST_STOP_AFTER: 'order',
      QUAY_TEST_SERVER_FILES_FIXTURE: collectedFile,
      QUAY_SUITE_DURATION_BASELINE: valid,
    });
    assert.equal(rv.status, 0, rv.stderr);
    assert.deepEqual(
      rv.stdout.split('\n').filter(Boolean),
      ['server/mmm/middle.test.ts', 'server/zzz/late.test.ts', 'server/aaa/early.test.ts', 'server/bbb/second.test.ts'],
      'valid: the known file first, then the rest in collected order, the duplicated row dispatched once',
    );
    const vl = dispatchLines(rv.stderr);
    assert.equal(vl.length, 1, 'valid: exactly one dispatch line');
    assert.match(vl[0], /^test\.sh: server dispatch order=longest-first source=.* known=1 unknown=3$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC3: a large synthetic manifest drives the order seam — valid and broken baselines, duplicate and missing paths — and a plain run still collects exactly what `find` does', () => {
  const dir = tempDir('quay-ac3-');
  try {
    // 507 collected paths in a deliberately scrambled (non-alphabetical) order, plus ONE duplicated
    // row: the collected list is a SET, so the duplicate must not become a second dispatch.
    const unique: string[] = [];
    for (let i = 0; i < 507; i += 1) unique.push(`server/synthetic/unit-${String((i * 173) % 507).padStart(3, '0')}.test.ts`);
    assert.equal(new Set(unique).size, 507, 'the generator must produce 507 distinct paths');
    assert.notDeepEqual([...unique].sort(), unique, 'the manifest must not already be alphabetical');
    const manifest = [...unique.slice(0, 250), unique[0], ...unique.slice(250)];
    const collectedFile = writeLines(path.join(dir, 'collected.txt'), manifest);
    const collectedOrder = unique.join('\n') + '\n';

    // ① valid baseline: six known files with dashed durations (one of them repeated), plus one path
    // the manifest does NOT contain — the "missing" boundary.
    const knownPaths = [unique[400], unique[10], unique[300], unique[77], unique[250], unique[1]];
    const missing = 'server/synthetic/not-collected.test.ts';
    const valid = writeLines(path.join(dir, 'valid.tsv'), [
      `9000\t${knownPaths[0]}`,
      `8000\t${knownPaths[1]}`,
      `7000\t${knownPaths[2]}`,
      `6000\t${knownPaths[3]}`,
      `5000\t${knownPaths[4]}`,
      `4000\t${knownPaths[5]}`,
      `1\t${knownPaths[0]}`,
      `1234\t${missing}`,
    ]);

    const rv = runSuite([], {
      QUAY_TEST_STOP_AFTER: 'order',
      QUAY_TEST_SERVER_FILES_FIXTURE: collectedFile,
      QUAY_SUITE_DURATION_BASELINE: valid,
    });
    assert.equal(rv.status, 0, rv.stderr);
    const out = rv.stdout.split('\n').filter(Boolean);
    const knownSet = new Set(knownPaths);
    const tail = unique.filter((f) => !knownSet.has(f));

    assert.deepEqual(out.slice(0, knownPaths.length), knownPaths, 'known files first, by descending duration');
    assert.deepEqual(out.slice(knownPaths.length), tail, 'the rest keep the collected order');
    assert.ok(!out.includes(missing), 'a baseline path the collection does not contain is dropped');
    assert.equal(out.length, 507, 'the duplicated collected row and the duplicated baseline row did not add a file');
    assert.deepEqual([...out].sort(), [...unique].sort(), 'no file lost or duplicated');
    const vl = dispatchLines(rv.stderr);
    assert.equal(vl.length, 1, 'valid: exactly one dispatch line');
    assert.match(vl[0], /^test\.sh: server dispatch order=longest-first source=.* known=6 unknown=501$/);

    // ② broken baseline over the SAME manifest: fail open to the collected order, byte-for-byte.
    const broken = writeLines(path.join(dir, 'broken.tsv'), ['not-a-baseline-line']);
    const rb = runSuite([], {
      QUAY_TEST_STOP_AFTER: 'order',
      QUAY_TEST_SERVER_FILES_FIXTURE: collectedFile,
      QUAY_SUITE_DURATION_BASELINE: broken,
    });
    assert.equal(rb.status, 0, rb.stderr);
    assert.equal(rb.stdout, collectedOrder, 'fail-open must return the collected order untouched');
    assert.match(dispatchLines(rb.stderr)[0] ?? '', /^test\.sh: server dispatch order=alphabetical reason=.+$/);

    // ③ no fixture: the plain order seam still collects exactly what `find` collects. The baseline
    // is pinned to a path that does not exist, so a valid one cannot reorder the comparison.
    const rp = runSuite([], {
      QUAY_TEST_STOP_AFTER: 'order',
      QUAY_SUITE_DURATION_BASELINE: path.join(dir, 'absent.tsv'),
    });
    assert.equal(rp.status, 0, rp.stderr);
    assert.equal(rp.stdout, collectedServerFiles(), 'the un-seamed collection must equal `find … | sort` byte-for-byte');

    // ④ positional files still leave the seam entirely: the caller's order, verbatim.
    const first = 'server/shared/tests/quay-test-script.test.ts';
    const second = 'server/modules/mcp-gateway/tests/mcp-session-lifecycle.test.ts';
    assert.ok(first > second, 'the fixture must give the alphabetically LATER file first');
    const rpos = runSuite([first, second], { QUAY_TEST_STOP_AFTER: 'order' });
    assert.equal(rpos.status, 0, rpos.stderr);
    assert.deepEqual(rpos.stdout.split('\n').filter(Boolean), [first, second]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC5: typecheck and lint overlap — each stub npm sees the other stage start', () => {
  const dir = tempDir('quay-ac5-');
  try {
    const mark = path.join(dir, 'marks');
    mkdirSync(mark, { recursive: true });
    const bin = writeNpmStub(
      dir,
      `#!/usr/bin/env bash
[ "$1" = "run" ] || exit 0
sub="$2"
touch "$QUAY_TEST_NPM_MARK/$sub.started"
other=typecheck; [ "$sub" = "typecheck" ] && other=lint
i=0
while [ "$i" -lt 100 ]; do
  [ -e "$QUAY_TEST_NPM_MARK/$other.started" ] && exit 0
  sleep 0.1; i=$((i + 1))
done
exit 7
`,
    );
    const r = runSuite([], {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      QUAY_TEST_NPM_MARK: mark,
      QUAY_TEST_STOP_AFTER: 'stages',
      // The static-stage criteria are not browser criteria: the e2e lane rides the same seam and
      // would boot Chromium (measured ≈10s) for a reading nothing here asserts. Its own three
      // criteria (e2e-lane AC1/AC2 and the false form) pin the lane; this stub makes it a free unit.
      QUAY_TEST_E2E_CMD: 'true',
    });
    assert.equal(r.status, 0, `stub exits 7 unless both stages ran at once; stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC6: a red typecheck still fails the run, and typecheck is reported before lint regardless of finish order', () => {
  const dir = tempDir('quay-ac6-');
  try {
    const mark = path.join(dir, 'marks');
    mkdirSync(mark, { recursive: true });
    const bin = writeNpmStub(
      dir,
      `#!/usr/bin/env bash
[ "$1" = "run" ] || exit 0
sub="$2"
touch "$QUAY_TEST_NPM_MARK/$sub.started"
if [ "$sub" = "typecheck" ]; then sleep 1.2; exit 1; fi
exit 0
`,
    );
    const r = runSuite([], {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      QUAY_TEST_NPM_MARK: mark,
      QUAY_TEST_STOP_AFTER: 'stages',
      // Same reason as AC5: the e2e lane is not what this criterion reads (see its own criteria).
      QUAY_TEST_E2E_CMD: 'true',
    });
    assert.notEqual(r.status, 0, `a red stage must make the run red; stdout:\n${r.stdout}`);
    assert.match(r.stdout, /__PERFILE__ duration_ms=\d+ typecheck passed=false end_ms=\d+/);
    assert.match(r.stdout, /__PERFILE_KIND__ file=typecheck kind=assert/);
    assert.match(r.stdout, /__PERFILE__ duration_ms=\d+ lint passed=true end_ms=\d+/);
    // The `not ok -` head is what quay's per-file parser resolves to a FILE. A pathless
    // `typecheck` head left every static-stage-only round `failing-lines-unattributable-to-files`
    // (no baseline A/B, carrier stuck at `not-evaluated`); `static/typecheck` is resolvable AND
    // names the stage the rerun dispatcher must rerun.
    assert.match(r.stdout, /^not ok - static\/typecheck: /m, 'a red static stage must name itself attributably');
    assert.doesNotMatch(r.stdout, /^not ok - typecheck: /m, 'the pathless head is the shape that was unattributable');

    const ty = perFileIndex(r.stdout, 'typecheck');
    const li = perFileIndex(r.stdout, 'lint');
    assert.ok(ty >= 0 && li >= 0 && ty < li, `typecheck's row must precede lint's (positions ${ty}, ${li})`);
    assert.ok(endMs(r.stdout, 'lint') < endMs(r.stdout, 'typecheck'), 'the stub makes lint finish first, so the order above is fixed, not incidental');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a red lint stage is attributed to static/lint while its __PERFILE__ row keeps the plain label', () => {
  const dir = tempDir('quay-lint-attr-');
  try {
    const bin = writeNpmStub(
      dir,
      `#!/usr/bin/env bash
[ "$1" = "run" ] || exit 0
[ "$2" = "lint" ] && exit 1
exit 0
`,
    );
    const r = runSuite([], {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      QUAY_TEST_STOP_AFTER: 'stages',
      QUAY_TEST_E2E_CMD: 'true',
    });
    assert.notEqual(r.status, 0, `a red lint must make the run red; stdout:\n${r.stdout}`);
    // The anchored unit row is unchanged (its label is the suite's own tally key)…
    assert.match(r.stdout, /__PERFILE__ duration_ms=\d+ lint passed=false end_ms=\d+/);
    assert.match(r.stdout, /__PERFILE_KIND__ file=lint kind=assert/);
    // …while the attribution head names the stage, which is what the rerun dispatcher reruns.
    assert.match(r.stdout, /^not ok - static\/lint: /m);
    assert.doesNotMatch(r.stdout, /^not ok - lint: /m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── scripts/quay-rerun-failed.sh: which runner owns a named failure ───────────────────────────
// The driver splices the failed units into this dispatcher (`loop.rerun_command`). A non-test
// path routed to the client lane runs 0 tests and reads GREEN — the vacuous-green shape that
// lets a real type error land. These pins make the routing structural, not incidental.

function writeRerunStubTree(): { worktree: string; mark: string } {
  const worktree = tempDir('quay-rerun-');
  const mark = path.join(worktree, 'invocations.log');
  const scripts = path.join(worktree, 'scripts');
  mkdirSync(scripts, { recursive: true });
  // Records the env + argv of every test.sh invocation and exits 0 (the dispatcher forwards it).
  writeFileSync(
    path.join(scripts, 'test.sh'),
    `#!/usr/bin/env bash
printf 'stop=%s\\n' "\${QUAY_TEST_STOP_AFTER:-unset}" >> "$RERUN_MARK"
printf 'args=%s\\n' "$*" >> "$RERUN_MARK"
exit 0
`,
    { mode: 0o755 },
  );
  return { worktree, mark };
}

function runRerun(worktree: string, mark: string, files: string[]) {
  return spawnSync('bash', [path.join(REPO_ROOT, 'scripts/quay-rerun-failed.sh'), '--worktree', worktree, ...files], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, RERUN_MARK: mark },
  });
}

test('rerun dispatcher: static/<stage> reruns the static stages, never a positional (stage-skipping) run', () => {
  const { worktree, mark } = writeRerunStubTree();
  try {
    const r = runRerun(worktree, mark, ['static/typecheck']);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    const calls = readFileSync(mark, 'utf8');
    assert.equal(calls, 'stop=stages\nargs=--root ' + worktree + '\n', 'the marker must mean "run both static stages", with no file argument');
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

test('rerun dispatcher: a real test file still goes to a positional server/client run', () => {
  const { worktree, mark } = writeRerunStubTree();
  try {
    // The file must EXIST in the worktree: a named file that is absent is skipped (see the
    // baseline-new-file test below), so pinning the routing needs a present file.
    mkdirSync(path.join(worktree, 'server/shared/tests'), { recursive: true });
    writeFileSync(path.join(worktree, 'server/shared/tests/some.test.ts'), '// stub\n');
    const r = runRerun(worktree, mark, ['server/shared/tests/some.test.ts']);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.equal(readFileSync(mark, 'utf8'), `stop=unset\nargs=--root ${worktree} server/shared/tests/some.test.ts\n`);
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

test('rerun dispatcher: a named test file absent from the worktree is skipped, not failed (baseline new-file shape)', () => {
  // The develop baseline A/B is handed the task's NEW failing test file; it does not exist on
  // the baseline tree. Dispatching it made test.sh abort `test file not found` (exit 2), the
  // whole baseline rerun read no-failure-signature-lines, and the driver wrote the develop set
  // as not-evaluated. A file absent here cannot have failed here — skip it (exit 0) so the
  // baseline evaluates cleanly and the task-side red is attributed as a must-fix.
  const { worktree, mark } = writeRerunStubTree();
  try {
    const r = runRerun(worktree, mark, ['server/modules/auth/tests/brand-new.test.ts']);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stderr, /not present in worktree — skipped/, `stderr:\n${r.stderr}`);
    assert.equal(existsSync(mark), false, 'a skipped file must not invoke any runner');
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

test('rerun dispatcher: a missing file is skipped while the surviving present file still runs', () => {
  const { worktree, mark } = writeRerunStubTree();
  try {
    mkdirSync(path.join(worktree, 'server/shared/tests'), { recursive: true });
    writeFileSync(path.join(worktree, 'server/shared/tests/present.test.ts'), '// stub\n');
    const r = runRerun(worktree, mark, ['server/modules/auth/tests/brand-new.test.ts', 'server/shared/tests/present.test.ts']);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.equal(readFileSync(mark, 'utf8'), `stop=unset\nargs=--root ${worktree} server/shared/tests/present.test.ts\n`, 'only the present file must reach a runner');
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

test('rerun dispatcher: a named non-test file never reaches the vitest lane (0 tests would read green)', () => {
  const { worktree, mark } = writeRerunStubTree();
  try {
    const r = runRerun(worktree, mark, ['src/modules/chat/message.ts']);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.equal(readFileSync(mark, 'utf8'), 'stop=stages\nargs=--root ' + worktree + '\n', 'a source file must rerun the static stages, not a positional run');
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

// ── e2e lane: the Scenario Runner browser arm as a merge-gate lane ────────────────────────────
// (gap-regression-gate-fan-in-lane-for-e2e-arm). The lane runs after the client phase on the
// full-collection path, records the spec under its own repo-relative path, and is scoped out of a
// positional invocation. QUAY_TEST_STOP_AFTER=e2e runs ONLY the lane, so these three pins cost one
// stub command each; QUAY_TEST_E2E_CMD replaces the lane's command so the pin does not need
// Chromium installed — a browser requirement here would couple this server-side file to a
// browser, for no gain (the arm's own browser reading is the spec's job, not this pin's).

test('e2e-lane AC1: the full path runs the Scenario Runner browser arm as a counting lane', () => {
  // The default command IS the arm: the pin below would be vacuous if the seam were the only way
  // to reach the lane, or if the default pointed at something other than that one spec.
  const sh = readFileSync(path.join(REPO_ROOT, 'scripts/test.sh'), 'utf8');
  assert.match(sh, /E2E_SPEC="e2e\/session-lifecycle-scenario\.spec\.ts"/, 'the lane must name the Scenario Runner spec as its default target');
  assert.match(sh, /E2E_CMD="\$\{QUAY_TEST_E2E_CMD:-node_modules\/\.bin\/playwright test \$E2E_SPEC\}"/, 'the default command must be playwright over that spec (the seam only overrides it)');

  const r = runSuite([], { QUAY_TEST_STOP_AFTER: 'e2e', QUAY_TEST_E2E_CMD: 'true' });
  assert.equal(r.status, 0, `a green arm must be a green run; stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, new RegExp(`^__PERFILE__ duration_ms=\\d+ ${escapeRe(E2E_SPEC)} passed=true end_ms=\\d+$`, 'm'));
  // Counting it is the difference between a lane and a log: the arm is one unit of the report.
  assert.match(r.stdout, /# tests 1\n# pass 1\n# fail 0/);
});

test('e2e-lane AC2: a failed browser arm is a red unit — the run exits non-zero with its own `not ok` row', () => {
  const r = runSuite([], { QUAY_TEST_STOP_AFTER: 'e2e', QUAY_TEST_E2E_CMD: 'exit 1' });
  assert.notEqual(r.status, 0, `a red arm must red the run; stdout:\n${r.stdout}`);
  assert.match(r.stdout, new RegExp(`__PERFILE__ duration_ms=\\d+ ${escapeRe(E2E_SPEC)} passed=false end_ms=\\d+`));
  // A normal non-zero exit is a real defect (assert), not the "cut off" infra shape — so the red
  // line is attributable to the arm rather than filed as a host flake.
  assert.match(r.stdout, new RegExp(`__PERFILE_KIND__ file=${escapeRe(E2E_SPEC)} kind=assert`));
  assert.match(r.stdout, new RegExp(`^not ok - ${escapeRe(E2E_SPEC)}: `, 'm'));
  assert.match(r.stdout, /# tests 1\n# pass 0\n# fail 1/);
});

test('e2e-lane false form: the lane block, not the command, is what blocks — a scoped run cannot see it', () => {
  // Same red command as AC2, on a path where the lane does not run (a positional file is a task's
  // own subset, and the e2e seam leaves the heavy phases off so nothing is executed here). Green:
  // the reading AC2 depends on is produced by the lane's own block, so deleting that block removes
  // the block — which is exactly the gap this task closed.
  const r = runSuite(['server/shared/tests/quay-test-script.test.ts'], {
    QUAY_TEST_STOP_AFTER: 'e2e',
    QUAY_TEST_E2E_CMD: 'exit 1',
  });
  assert.equal(r.status, 0, `scoped out, the red arm must not reach the report; stdout:\n${r.stdout}`);
  assert.doesNotMatch(r.stdout, new RegExp(escapeRe(E2E_SPEC)), 'the lane must not run on the scoped path');
});

// ── server seam (scripts/server-suite.sh): parallel server-only `npm run test:server` ───────────
test('server seam: a positional server file runs alone, with the static/client/e2e phases skipped', () => {
  const r = runSuite(['server/shared/tests/log-ring.test.ts'], { QUAY_TEST_STOP_AFTER: 'server' });
  assert.equal(r.status, 0, `the server seam must run the file; stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(
    r.stdout,
    /^__PERFILE__ duration_ms=\d+ server\/shared\/tests\/log-ring\.test\.ts passed=true end_ms=\d+$/m,
    'the named server file must be the reported unit',
  );
  assert.doesNotMatch(r.stdout, /^__PERFILE__ duration_ms=\d+ (typecheck|lint) /m, 'static stages must be skipped');
  assert.doesNotMatch(r.stdout, /e2e-start|session-lifecycle-scenario/, 'the e2e lane must be skipped');
  assert.doesNotMatch(r.stdout, /client-.*\.test\.(ts|tsx)/, 'the client phase must be skipped');
});

// ── phase boundary timing (gap-suite-phase-boundary-timing) ───────────────────────────────────
// The server-teardown -> e2e-launch span is only joinable if the FOUR control-flow positions each
// emit a reading carrying the SAME run id on stderr. These pins are structural (a deleted call
// site reds them even on a path a seam skips) AND live (a cheap positional server run drives the
// real pool/wait/collection code, the e2e seam drives the real lane launch).

function summaryCounts(stdout: string, label: string): { tests: number; pass: number; fail: number } {
  const grab = (name: string): number => {
    const m = new RegExp(`^# ${name} (\\d+)$`, 'm').exec(stdout);
    assert.ok(m, `${label}: missing '# ${name} N' summary line; stdout:\n${stdout}`);
    return Number(m[1]);
  };
  return { tests: grab('tests'), pass: grab('pass'), fail: grab('fail') };
}

// The counters must keep describing exactly the rows that were printed — the phase events are
// diagnostics and must not become (or hide) a unit.
function assertCountsMatchRows(stdout: string, label: string): number {
  const rows = stdout.split('\n').filter((line) => PER_FILE_OK_RE.test(line));
  const counts = summaryCounts(stdout, label);
  assert.equal(rows.length, counts.tests, `${label}: '# tests' must equal the __PERFILE__ row count`);
  assert.equal(rows.filter((l) => l.includes(' passed=true')).length, counts.pass, `${label}: '# pass' must equal the passed rows`);
  assert.equal(rows.filter((l) => l.includes(' passed=false')).length, counts.fail, `${label}: '# fail' must equal the failed rows`);
  return rows.length;
}

test('phase-boundary AC1: the four boundary readings sit at their control-flow positions and carry the run id plus a millisecond timestamp', () => {
  const sh = readFileSync(path.join(REPO_ROOT, 'scripts/test.sh'), 'utf8');
  // Position pins: the event belongs AT the boundary, not merely somewhere in the file.
  assert.match(
    sh,
    /  wait\n  phase_event server-wait-returned\n  phase_event server-collect-begin\n  i=0\n/,
    'wait -> server-wait-returned -> server-collect-begin -> the collection loop, in that order',
  );
  assert.match(sh, /  done\n  phase_event server-collect-end\nfi\n/, 'server-collect-end must follow the per-file collection loop');
  assert.match(
    sh,
    /    phase_event e2e-start\n    s=\$\(now_ms\); bash -c "\$E2E_CMD"/,
    'e2e-start must precede the lane command at the point it actually starts',
  );
  // The emitter is the only producer of the `suite-phase:` face, and it must write to stderr:
  // stdout is the anchored `__PERFILE__` / dry-run contract face.
  assert.match(
    sh,
    /^phase_event\(\) \{\n  printf 'suite-phase: run_id=%s event=%s ts_ms=%s\\n' "\$SUITE_RUN_ID" "\$1" "\$\(now_ms\)" >&2\n\}$/m,
    'phase_event must print run_id/event/ts_ms to stderr',
  );

  // Live server half on a real (cheap) positional file: prelude, pool, bare `wait`, collection.
  const r = runSuite(['--run-id', 'phase-boundary-ac1', CHEAP_SERVER_TEST]);
  assert.equal(r.status, 0, `a green positional file must stay green; stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  const phases = phaseLines(r.stderr);
  const serverEvents = phases.filter((p) => p.event !== 'e2e-start').map((p) => p.event);
  assert.deepEqual(
    serverEvents,
    PHASE_EVENTS.filter((e) => e !== 'e2e-start'),
    'the server half must emit its three boundaries, in order, on one run',
  );
  for (const p of phases) {
    assert.equal(p.runId, 'phase-boundary-ac1', `every reading must carry this run's id: ${p.event}`);
    assert.ok(Number.isSafeInteger(p.tsMs) && p.tsMs > 0, `ts_ms must be a positive millisecond timestamp: ${p.tsMs}`);
  }
  const ts = phases.map((p) => p.tsMs);
  assert.deepEqual([...ts].sort((a, b) => a - b), ts, 'the readings must be monotonically non-decreasing');
  assert.doesNotMatch(r.stdout, /suite-phase:/, 'phase readings must never reach stdout');
});

test('phase-boundary AC2: the e2e seam emits e2e-start on stderr with a legal run id and millisecond timestamp, stays green, and keeps the existing e2e __PERFILE__ row', () => {
  const r = runSuite(['--run-id', 'phase-boundary-ac2'], {
    QUAY_TEST_STOP_AFTER: 'e2e',
    QUAY_TEST_E2E_CMD: 'true',
  });
  assert.equal(r.status, 0, `a green arm must stay a green run; stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  const starts = phaseLines(r.stderr).filter((p) => p.event === 'e2e-start');
  assert.equal(starts.length, 1, `exactly one e2e-start reading must be emitted; stderr:\n${r.stderr}`);
  assert.equal(starts[0].runId, 'phase-boundary-ac2', 'the reading must carry this run id');
  assert.ok(Number.isSafeInteger(starts[0].tsMs) && starts[0].tsMs > 0, `ts_ms must be a positive millisecond timestamp: ${starts[0].tsMs}`);
  // The lane's pre-existing reading is untouched.
  assert.match(r.stdout, new RegExp(`^__PERFILE__ duration_ms=\\d+ ${escapeRe(E2E_SPEC)} passed=true end_ms=\\d+$`, 'm'));
  assert.match(r.stdout, /# tests 1\n# pass 1\n# fail 0/);
  assert.doesNotMatch(r.stdout, /suite-phase:/);
});

test("phase-boundary AC3: a complete run's stdout still matches the anchored per-file contract, phase events stay off stdout, and the pass/fail counts are unchanged", () => {
  // Green complete invocation: a real positional server file, so stdout is the face a downstream
  // parser reads (`__PERFILE__` row + summary), with the new readings present on stderr only.
  const green = runSuite(['--run-id', 'phase-boundary-ac3', CHEAP_SERVER_TEST]);
  assert.equal(green.status, 0, `stdout:\n${green.stdout}\nstderr:\n${green.stderr}`);
  assert.equal(assertCompleteRunStdoutContract(green.stdout, 'green server run'), 1, 'one unit, one row');
  assert.equal(assertCountsMatchRows(green.stdout, 'green server run'), 1);
  assert.equal(summaryCounts(green.stdout, 'green server run').fail, 0, 'the green run must stay green');
  assert.doesNotMatch(green.stdout, /suite-phase:/, 'phase readings must never reach stdout');

  // Red complete invocation: the SAME anchored row shapes and counting, with the e2e unit red.
  // The added diagnostics must not move the verdict one way or the other.
  const red = runSuite(['--run-id', 'phase-boundary-ac3-red'], {
    QUAY_TEST_STOP_AFTER: 'e2e',
    QUAY_TEST_E2E_CMD: 'exit 1',
  });
  assert.notEqual(red.status, 0, `a red arm must still red the run; stdout:\n${red.stdout}`);
  assert.equal(assertCompleteRunStdoutContract(red.stdout, 'red e2e run'), 1, 'one unit, one row');
  assert.equal(assertCountsMatchRows(red.stdout, 'red e2e run'), 1);
  assert.match(red.stdout, /# tests 1\n# pass 0\n# fail 1/, 'the red count is unchanged by the diagnostics');
  assert.match(red.stdout, new RegExp(`^__PERFILE_KIND__ file=${escapeRe(E2E_SPEC)} kind=assert$`, 'm'));
  assert.doesNotMatch(red.stdout, /suite-phase:/, 'phase readings must never reach stdout');
});

// ── phase timing regression (gap-suite-phase-timing-regression-tests) ─────────────────────────
// The phase-boundary pins above read the emitter at its call sites; these are the DETERMINISTIC
// regression harness for that contract. One full-collection invocation with every heavy child
// stubbed (static stages, collection, client, e2e) reaches all four control-flow positions in ONE
// run, so the readings are asserted together — one run id, exactly once each, in order, stderr
// only — on a green lane and on an e2e-failed lane. AC4 is the non-vacuity control: the same
// checker must reject a removed, duplicated, or corrupted event and NAME it.

type PhaseReading = { runId: string; event: string; tsMs: number };

// `expected` is a closed set: an event the script adds later is reported as unexpected rather than
// silently tolerated, and a malformed line is reported BY EVENT NAME (skipping it would make a
// corrupted event read as a clean removal, hiding which one broke).
function assertPhaseContract(stderr: string, runId: string, expected: readonly string[]): PhaseReading[] {
  const readings: PhaseReading[] = [];
  const malformed: string[] = [];
  for (const line of stderr.split('\n')) {
    if (!line.startsWith('suite-phase:')) continue;
    const m = PHASE_LINE_RE.exec(line);
    if (!m) {
      const named = /(?:^|\s)event=([a-z0-9-]+)/.exec(line)?.[1] ?? '(no event field)';
      malformed.push(`event=${named} ${JSON.stringify(line)}`);
    } else {
      readings.push({ runId: m[1], event: m[2], tsMs: Number(m[3]) });
    }
  }
  assert.deepEqual(malformed, [], `malformed/partial suite-phase line(s): ${malformed.join('; ')}`);
  const byEvent = new Map<string, PhaseReading>();
  for (const ev of expected) {
    const hits = readings.filter((r) => r.event === ev);
    assert.equal(hits.length, 1, `required phase event=${ev} must appear exactly once; got ${hits.length}`);
    byEvent.set(ev, hits[0]);
  }
  const extra = readings.filter((r) => !byEvent.has(r.event)).map((r) => r.event);
  assert.deepEqual(extra, [], `unexpected phase event(s) on stderr: ${extra.join(', ')}`);
  const ordered = expected.map((ev) => byEvent.get(ev)!);
  for (const r of ordered) {
    assert.equal(r.runId, runId, `phase event=${r.event} must carry run_id=${runId}; got ${r.runId}`);
    assert.ok(
      Number.isSafeInteger(r.tsMs) && r.tsMs > 0,
      `phase event=${r.event} ts_ms must be a positive millisecond integer; got ${r.tsMs}`,
    );
  }
  for (let i = 1; i < ordered.length; i += 1) {
    assert.ok(
      ordered[i].tsMs >= ordered[i - 1].tsMs,
      `phase timestamps must not decrease in event order: ${ordered[i - 1].event}=${ordered[i - 1].tsMs} -> ${ordered[i].event}=${ordered[i].tsMs}`,
    );
  }
  return ordered;
}

// `find` is stubbed only for test.sh's server collection (`find server -name …`); anything else the
// prelude asks for runs the host's real find, so the stub cannot quietly empty another scan.
const REAL_FIND = spawnSync('bash', ['-c', 'command -v find'], { encoding: 'utf8' }).stdout.trim() || '/usr/bin/find';

// Every heavy child on the full-collection path replaced: npm -> the two static stages, find -> one
// cheap server file, npx -> an empty vitest report, QUAY_TEST_E2E_CMD -> the lane command. The REAL
// wait/collect/launch code still runs — which is exactly what emits the four readings.
function writeFullPathStubs(dir: string): string {
  const bin = writeNpmStub(dir, '#!/usr/bin/env bash\n[ "$1" = "run" ] || exit 0\nexit 0\n');
  writeFileSync(
    path.join(bin, 'find'),
    `#!/usr/bin/env bash
if [ "\${1:-}" = "server" ] && [ "\${2:-}" = "-name" ]; then
  printf '%s\\n' "\${QUAY_TEST_FIND_FILE}"
  exit 0
fi
exec ${REAL_FIND} "$@"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    path.join(bin, 'npx'),
    `#!/usr/bin/env bash
for a in "$@"; do
  case "$a" in --outputFile=*) printf '{"testResults":[]}' > "\${a#--outputFile=}" ;; esac
done
exit 0
`,
    { mode: 0o755 },
  );
  return bin;
}

function runFullPathOnce(runId: string, extraEnv: Record<string, string>) {
  const dir = tempDir('quay-phase-regression-');
  try {
    const bin = writeFullPathStubs(dir);
    return runSuite(['--run-id', runId], {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      QUAY_TEST_FIND_FILE: CHEAP_SERVER_TEST,
      QUAY_MEMORY_MAX: '0', // the client phase's cgroup scope would add nothing to the reading
      ...extraEnv,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('phase-regression AC2 (normal lane): one full-path run emits all four readings once, under one run id, in order on stderr, and stdout keeps the anchored per-file face', () => {
  const r = runFullPathOnce('phase-regression-green', { QUAY_TEST_E2E_CMD: 'true' });
  assert.equal(r.status, 0, `a green full path must exit 0; stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  const readings = assertPhaseContract(r.stderr, 'phase-regression-green', PHASE_EVENTS);
  assert.deepEqual(readings.map((p) => p.event), [...PHASE_EVENTS], 'the four boundaries, in control-flow order');
  assert.equal(assertCompleteRunStdoutContract(r.stdout, 'green full path'), 4, 'typecheck, lint, one server file, the e2e arm');
  assertCountsMatchRows(r.stdout, 'green full path');
  assert.match(r.stdout, new RegExp(`^__PERFILE__ duration_ms=\\d+ ${escapeRe(E2E_SPEC)} passed=true end_ms=\\d+$`, 'm'));
  assert.doesNotMatch(r.stdout, /suite-phase:/, 'phase readings must never reach stdout');
});

test('phase-regression AC3 (e2e failure lane): the failed arm stays a red assert unit, and the phase diagnostics neither hide it nor relabel it infra', () => {
  const r = runFullPathOnce('phase-regression-red', { QUAY_TEST_E2E_CMD: 'exit 1' });
  assert.notEqual(r.status, 0, `a red arm must red the run; stdout:\n${r.stdout}`);
  assertPhaseContract(r.stderr, 'phase-regression-red', PHASE_EVENTS); // the readings survive the failing lane
  assert.match(r.stdout, new RegExp(`^__PERFILE__ duration_ms=\\d+ ${escapeRe(E2E_SPEC)} passed=false end_ms=\\d+$`, 'm'));
  assert.match(r.stdout, new RegExp(`^__PERFILE_KIND__ file=${escapeRe(E2E_SPEC)} kind=assert$`, 'm'), 'the original failure classification is preserved');
  assert.match(r.stdout, new RegExp(`^not ok - ${escapeRe(E2E_SPEC)}: `, 'm'));
  assert.doesNotMatch(r.stdout, new RegExp(`__PERFILE_KIND__ file=${escapeRe(E2E_SPEC)} kind=(?:infra|unclassified)`), 'a real defect may not be relabelled infra');
  assert.equal(assertCompleteRunStdoutContract(r.stdout, 'red full path'), 4, 'the anchored stdout face is unchanged by the diagnostics');
  assertCountsMatchRows(r.stdout, 'red full path');
  assert.deepEqual(summaryCounts(r.stdout, 'red full path'), { tests: 4, pass: 3, fail: 1 });
  assert.doesNotMatch(r.stdout, /suite-phase:/);
});

test('phase-regression AC4 (negative control): the checker is not vacuous — removing, duplicating, or corrupting ANY required event is caught, and the message names the event', () => {
  const r = runFullPathOnce('phase-regression-negctl', { QUAY_TEST_E2E_CMD: 'true' });
  assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
  const lines = r.stderr.split('\n');
  for (const ev of PHASE_EVENTS) {
    const at = lines.findIndex((l) => l.includes(` event=${ev} `) && PHASE_LINE_RE.test(l));
    assert.ok(at >= 0, `sanity: the real run must emit event=${ev}`);
    const without = [...lines.slice(0, at), ...lines.slice(at + 1)].join('\n');
    assert.throws(() => assertPhaseContract(without, 'phase-regression-negctl', PHASE_EVENTS), new RegExp(`event=${ev}`), `removing event=${ev} must fail, naming it`);
    const duplicated = [...lines.slice(0, at), lines[at], ...lines.slice(at)].join('\n');
    assert.throws(() => assertPhaseContract(duplicated, 'phase-regression-negctl', PHASE_EVENTS), new RegExp(`event=${ev}`), `duplicating event=${ev} must fail, naming it`);
    const corrupted = lines.map((l, i) => (i === at ? l.replace(/ ts_ms=\d+$/, ' ts_ms=nan') : l)).join('\n');
    assert.throws(() => assertPhaseContract(corrupted, 'phase-regression-negctl', PHASE_EVENTS), new RegExp(`event=${ev}`), `corrupting event=${ev}'s ts_ms must fail, naming it`);
  }
  // A run-id mismatch is caught too, so "same run id" is a reading rather than a coincidence.
  const wrongId = lines.map((l) => (l.startsWith('suite-phase: ') ? l.replace(/run_id=\S+/, 'run_id=another-run') : l)).join('\n');
  assert.throws(() => assertPhaseContract(wrongId, 'phase-regression-negctl', PHASE_EVENTS), /run_id/);
});
