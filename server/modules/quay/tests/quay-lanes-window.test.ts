import assert from 'node:assert/strict';
import test from 'node:test';

import {
  QUAY_GANTT_WINDOW_HOURS,
  QUAY_READ_ONLY_COMMANDS,
  isReadOnlyQuayCommand,
  normalizeGanttWindowHours,
  type QuayCommandResult,
} from '../read/index.js';
import { createGanttCollector } from '../service/index.js';

/**
 * The long-range Loop pulse window, server side: the closed set, the exact-match whitelist that
 * makes it reachable, and the ECHO check that turns an older plugin's silent clamp into a stated
 * reading.
 *
 * The echo is the whole reason this file exists. A plugin that predates wide windows answers a
 * 720h request with exit 0 and a 3h document; trusting the document would draw a 3h window
 * under a "30d" control. The collector therefore compares the returned `windowHours` with the
 * requested one and refutes the reading instead of relabelling it.
 */

const NOW_MS = Date.UTC(2026, 11, 16, 12, 0, 0);

/** One lane document carrying exactly the fields `readGanttLanes` requires. */
function laneDocument(windowHours: number): string {
  return JSON.stringify({
    windowHours,
    nowMs: NOW_MS,
    overflow: 0,
    lanes: [[{
      taskId: 'fixture-task',
      runId: 'worker-fixture-task',
      startMs: NOW_MS - 3_600_000,
      endMs: NOW_MS,
      phase: 'implementing',
      finalState: null,
      fanInOutcome: null,
    }]],
  });
}

/** A runner that answers `lanes` with the document `documentFor(requestedHours)` builds. */
function fakeRunner(documentFor: (requestedHours: string) => string) {
  const calls: string[] = [];
  const run = async (cwd: string, args: readonly string[]): Promise<QuayCommandResult> => {
    calls.push([cwd, ...args].join(' '));
    const requested = args[args.length - 1] ?? '';
    return { ok: true, code: 0, stdout: documentFor(requested), stderr: '' };
  };
  return { run, calls };
}

/* ── the closed set ───────────────────────────────────────────────────────────── */

test('the served window set is exactly the seven long-range values', () => {
  assert.deepEqual([...QUAY_GANTT_WINDOW_HOURS], [1, 3, 6, 12, 24, 168, 720]);
});

test('normalize accepts every offered window and falls an illegal one back to 3', () => {
  for (const hours of QUAY_GANTT_WINDOW_HOURS) {
    assert.equal(normalizeGanttWindowHours(hours), hours, `${hours} is an offered window`);
    assert.equal(normalizeGanttWindowHours(String(hours)), hours, `${hours} as a query string`);
  }
  for (const illegal of [5, 721, 0, 'abc', -1, 1.5]) {
    assert.equal(normalizeGanttWindowHours(illegal), 3, `${String(illegal)} must not widen the read`);
  }
});

test('the exact-match whitelist carries one lanes entry per window and refuses 1000', () => {
  // Each window is its OWN exact-match argv: the whitelist stays an equality check, so no
  // prefix rule can let a stray window through.
  const lanesEntries = QUAY_READ_ONLY_COMMANDS.filter((command) => command[0] === 'lanes');
  assert.equal(lanesEntries.length, QUAY_GANTT_WINDOW_HOURS.length);
  for (const hours of QUAY_GANTT_WINDOW_HOURS) {
    assert.ok(
      isReadOnlyQuayCommand(['lanes', '--json', '--window-hours', String(hours)]),
      `${hours}h must be a whitelisted read`,
    );
  }
  assert.equal(isReadOnlyQuayCommand(['lanes', '--json', '--window-hours', '1000']), false);
  assert.equal(isReadOnlyQuayCommand(['lanes', '--json', '--window-hours', '721']), false);
});

/* ── the echo check ───────────────────────────────────────────────────────────── */

test('a clamped wide request is reported as plugin-lacks-wide-window, never drawn as the requested window', async () => {
  // quay 0.36.0's real behaviour: a 720h request exits 0 with a 3h document.
  const { run, calls } = fakeRunner(() => laneDocument(3));
  const collect = createGanttCollector(run);

  const read = await collect('/workspace/project', 720);

  assert.deepEqual(calls, ['/workspace/project lanes --json --window-hours 720']);
  assert.equal(read.gantt, null, 'a clamped document must not be rendered as a 30d reading');
  assert.equal(read.unavailable, 'plugin-lacks-wide-window');
});

test('the same clamp is detected for a 7d request, and for any window the plugin echoes back wrong', async () => {
  const collect = createGanttCollector(fakeRunner(() => laneDocument(3)).run);
  assert.equal((await collect('/workspace/project', 168)).unavailable, 'plugin-lacks-wide-window');
  assert.equal((await collect('/workspace/project', 24)).unavailable, 'plugin-lacks-wide-window');
});

test('the windows an older plugin does honour — 1/3/6/12/24 — still return a normal reading', async () => {
  const { run } = fakeRunner((requested) => laneDocument(Number(requested)));
  const collect = createGanttCollector(run);

  for (const hours of [1, 3, 6, 12, 24]) {
    const read = await collect('/workspace/project', hours);
    assert.equal(read.unavailable, null, `${hours}h must read normally`);
    assert.equal(read.gantt?.windowHours, hours, `${hours}h keeps the echoed window`);
  }
});

test('an upgraded plugin that honours 168/720 returns the wide reading', async () => {
  const { run } = fakeRunner((requested) => laneDocument(Number(requested)));
  const collect = createGanttCollector(run);

  for (const hours of [168, 720]) {
    const read = await collect('/workspace/project', hours);
    assert.equal(read.unavailable, null);
    assert.equal(read.gantt?.windowHours, hours);
  }
});

test('the three unavailability reasons stay distinct: no verb, clamped window, failed read', async () => {
  const noVerb = createGanttCollector(async () => ({
    ok: false,
    code: 1,
    stdout: '',
    stderr: 'unknown command: lanes',
    failureKind: 'nonzero-exit',
  }));
  const clamped = createGanttCollector(fakeRunner(() => laneDocument(3)).run);
  const unreadable = createGanttCollector(async () => ({
    ok: true,
    code: 0,
    stdout: 'not a lane document',
    stderr: '',
  }));

  const reasons = [
    (await noVerb('/workspace/project', 3)).unavailable,
    (await clamped('/workspace/project', 720)).unavailable,
    (await unreadable('/workspace/project', 3)).unavailable,
  ];
  assert.deepEqual(reasons, ['plugin-lacks-lanes-verb', 'plugin-lacks-wide-window', 'lanes-read-failed']);
  assert.equal(new Set(reasons).size, 3, 'each cause must keep its own reason');
});
