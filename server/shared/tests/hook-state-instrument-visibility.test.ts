/**
 * Hook-state instrument VISIBILITY — the ratchet must see state held through the shared
 * hook runtime (task gap-client-hook-state-instrument-visibility).
 *
 * The real-tree criterion lives in `architecture-ratchet.test.ts`. Its `hookStateHeavy`
 * dimension used to count only a call whose callee was a bare identifier, so the workspace
 * migration's React-free owner bodies — which reach their state through the runtime object
 * (`hooks.useState<…>(…)`, `hooks.useRef(…)`) — measured 0. The cluster was not smaller; the
 * instrument was blind to the form it moved into. This file drives the SAME exported scanner
 * over both forms so the repair has a green arm and a red arm:
 *
 *   AC1  a property-access `hooks.useState`/`hooks.useRef` call is counted exactly like the
 *        bare form (positive control); a non-hook property access is not counted; the real
 *        `chatSessionController.ts` reading is reported; one extra runtime call reds the pin.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  collectSources,
  compare,
  measure,
  readBaseline,
  type Readings,
  type SourceFile,
} from './architecture-ratchet.test.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../..');

/** The committed `hookStateHeavy` floor (HOOK_HEAVY_THRESHOLD). */
const HOOK_HEAVY_THRESHOLD = 20;
/** The real cluster this task makes visible: 8 `hooks.useState` + 14 `hooks.useRef`. */
const CONTROLLER_PATH = 'src/modules/chat-session/hooks/chatSessionController.ts';
const REAL_CONTROLLER_HOOK_CALLS = 22;

/**
 * A scanned-shape file with exactly `count` state calls in the requested form. The last call
 * is a ref, so both hook names are exercised rather than only `useState`.
 */
function hookCluster(count: number, form: 'bare' | 'runtime'): SourceFile {
  const calls = Array.from({ length: count }, (_, index) => {
    const ref = index === count - 1;
    if (form === 'runtime') {
      return ref
        ? 'const lastRef = hooks.useRef<number | null>(null);'
        : `const [value${index}, setValue${index}] = hooks.useState(${index});`;
    }
    return ref
      ? 'const lastRef = useRef<number | null>(null);'
      : `const [value${index}, setValue${index}] = useState(${index});`;
  });
  const path = `src/modules/fixtures/HookCluster${form === 'runtime' ? 'Runtime' : 'Bare'}.ts`;
  return { path, text: `${calls.join('\n')}\n` };
}

/** A readings value carrying only the hook dimension, so the assertion names one rule. */
function hookReadings(hookStateHeavy: Record<string, number>): Readings {
  return {
    oversizeFiles: {},
    moduleMutableState: {},
    hookStateHeavy,
    providerNameBranches: {},
    smallHelperCopies: {},
  };
}

test('(AC1) a property-access hooks.useState/hooks.useRef call is counted', () => {
  const runtime = hookCluster(HOOK_HEAVY_THRESHOLD, 'runtime');
  const readings = measure([runtime]);
  const counted = readings.hookStateHeavy[runtime.path];
  console.log(`(AC1) runtime-form calls counted=${counted ?? 0} expected=${HOOK_HEAVY_THRESHOLD}`);
  assert.equal(counted, HOOK_HEAVY_THRESHOLD, 'hooks.useState/hooks.useRef calls must reach the reading');

  // The repair must not change the bare-identifier reading it replaced.
  const bare = hookCluster(HOOK_HEAVY_THRESHOLD, 'bare');
  const bareReadings = measure([bare]);
  console.log(`(AC1) bare-form calls counted=${bareReadings.hookStateHeavy[bare.path] ?? 0}`);
  assert.equal(bareReadings.hookStateHeavy[bare.path], HOOK_HEAVY_THRESHOLD, 'bare useState/useRef stay counted');
});

test('(AC1) below the floor and non-hook property names stay out of the reading', () => {
  const below = hookCluster(HOOK_HEAVY_THRESHOLD - 1, 'runtime');
  const belowReadings = measure([below]);
  console.log(`(AC1) below-floor runtime calls counted=${belowReadings.hookStateHeavy[below.path] ?? 0}`);
  assert.equal(belowReadings.hookStateHeavy[below.path] ?? 0, 0, 'a cluster below the floor does not enter the baseline dimension');

  // A property whose name merely starts with a hook name is a different method, not state.
  const lookalike: SourceFile = {
    path: 'src/modules/fixtures/HookLookalike.ts',
    text: Array.from({ length: HOOK_HEAVY_THRESHOLD }, () => 'runtime.useStatefulWidget();').join('\n'),
  };
  const lookalikeReadings = measure([lookalike]);
  console.log(`(AC1) lookalike calls counted=${lookalikeReadings.hookStateHeavy[lookalike.path] ?? 0}`);
  assert.equal(lookalikeReadings.hookStateHeavy[lookalike.path] ?? 0, 0, 'only the exact hook property names are counted');
});

test('(AC1) the real chatSessionController.ts reading is reported and pinned', () => {
  const baseline = readBaseline();
  const controller = collectSources(REPO_ROOT).find((file) => file.path === CONTROLLER_PATH);
  assert.ok(controller !== undefined, `${CONTROLLER_PATH} must be part of the scanned source set`);

  const readings = measure([controller]);
  const reading = readings.hookStateHeavy[CONTROLLER_PATH];
  const pinned = baseline.hookStateHeavy[CONTROLLER_PATH];
  console.log(`(AC1) ${CONTROLLER_PATH} reading=${reading ?? 0} baseline=${pinned ?? 'absent'} expected=${REAL_CONTROLLER_HOOK_CALLS}`);
  assert.equal(reading, REAL_CONTROLLER_HOOK_CALLS, 'the instrument must report the real controller reading');
  assert.equal(pinned, REAL_CONTROLLER_HOOK_CALLS, 'the reading must be a committed baseline pin, not an external violation');
  assert.ok(Object.keys(baseline.hookStateHeavy).length > 0, 'hookStateHeavy must stay non-empty');
});

test('(AC1) one synthetic extra runtime call reds the pin', () => {
  const controller = collectSources(REPO_ROOT).find((file) => file.path === CONTROLLER_PATH);
  assert.ok(controller !== undefined, `${CONTROLLER_PATH} must be part of the scanned source set`);

  const bumped = measure([
    { path: CONTROLLER_PATH, text: `${controller.text}\nconst [extraValue, setExtraValue] = hooks.useState(0);\n` },
  ]);
  const bumpedCalls = bumped.hookStateHeavy[CONTROLLER_PATH];
  console.log(`(AC1) synthetic +1 reading=${bumpedCalls ?? 0}`);
  assert.equal(bumpedCalls, REAL_CONTROLLER_HOOK_CALLS + 1, 'the extra call must move the reading by exactly one');

  // Only the hook dimension is compared: the synthetic source set carries nothing else, so a
  // violation here can only be the raised hook reading.
  const { violations } = compare(hookReadings(bumped.hookStateHeavy), readBaseline());
  console.log(`(AC1) synthetic red: ${violations.join(' | ')}`);
  assert.ok(
    violations.some((violation) => violation.includes('hookStateHeavy') && violation.includes(CONTROLLER_PATH)),
    'a reading above its pin must red',
  );
});
