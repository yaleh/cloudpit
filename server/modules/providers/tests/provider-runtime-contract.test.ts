/**
 * The provider runtime contract across agy/codebuddy/dsh
 * (gap-provider-runtime-contract-suite).
 *
 * This file is the single registration point: each fixture below is one
 * provider's runtime facts plus the fake-CLI drivers its sibling helper already
 * ships. `defineProviderRuntimeContractSuite` then asserts every contracted
 * runtime behaviour ONCE, looping all three fixtures — identity, read facets,
 * version guard, sandbox isolation, ACP handshake, prompt turn and permission
 * decision.
 *
 * Provider-specific measured protocol details (headless event order, exact
 * reject families, transcript schemas, model catalogs) deliberately stay in
 * `agy-contract.test.ts`, `codebuddy-contract.test.ts`, `dsh-contract.test.ts`
 * and the other provider files; this suite pins only what the three share.
 *
 * Negative control: `createBrokenFixture` drops the version guard, and the
 * evaluator must report exactly that leg red. Restoring the fixture makes it
 * green again, which proves the leg is load-bearing rather than vacuous.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { MEASURED_AGY_VERSION, createFakeAgySandbox, runFakeAgy, spawnFakeAcpTransport } from './helpers/fake-agy-executable.js';
import {
  MEASURED_CODEBUDDY_VERSION,
  assertMeasuredCodebuddyVersion,
  createFakeCodebuddySandbox,
  runFakeCodebuddy,
  spawnFakeCodebuddyAcp,
} from './helpers/fake-codebuddy-executable.js';
import {
  MEASURED_DSH_VERSION,
  assertMeasuredDshVersion,
  createFakeDshSandbox,
  runFakeDsh,
  spawnFakeDshAcp,
} from './helpers/fake-dsh-executable.js';
import {
  defineProviderRuntimeContractSuite,
  evaluateProviderRuntimeContract,
  measureProviderTestLoc,
  type ProviderRuntimeContractFixture,
  type RuntimeContractSandbox,
} from './helpers/providerRuntimeContract.js';

const TESTS_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));

/**
 * The provider test corpus may shrink, never grow: every contracted behaviour
 * was moved into this one suite instead of being re-asserted per provider.
 * Lowering the budget is the expected direction; raising it needs the same
 * review a new provider row gets.
 *
 * Baseline at introduction: 98,382 lines excluding this ratchet file itself
 * (97,937 before this suite's ~890 lines were added and the 164 duplicated
 * envelope lines were removed from agy-contract / codebuddy-contract /
 * dsh-contract / *-read-facets). The remaining gap to the task's 65,000 target
 * is listed in the task body as unimplemented; it cannot be closed by deleting
 * assertions (the task's AC3 forbids that trade).
 */
const PROVIDER_TEST_LOC_BUDGET = 98_382;

const agyFixture: ProviderRuntimeContractFixture = {
  id: 'agy',
  cliName: 'agy',
  measuredVersion: MEASURED_AGY_VERSION,
  identity: {
    providerId: 'agy',
    shellDisplayName: 'Antigravity',
    resident: true,
    multiplexed: false,
    facets: [
      ['auth', ['getStatus']],
      ['models', ['getSupportedModels', 'getCurrentActiveModel']],
      ['mcp', ['listServers', 'listServersForScope']],
      ['skills', ['listSkills', 'addSkills', 'removeSkill']],
      ['commands', ['listCommands']],
      ['sessions', ['normalizeMessage', 'fetchHistory']],
      ['sessionSynchronizer', ['synchronize', 'synchronizeFile']],
      ['shell', ['launchCommand']],
    ],
    capabilities: {
      supportsTokenUsage: true,
      supportsSessionForking: false,
    },
  },
  expected: {
    promptText: 'Say exactly FAKE_ACP_OK',
    replyIncludes: 'FAKE_ACP_OK',
    stopReason: 'end_turn',
    permissionPromptText: 'FAKE_AGY_PERMISSION',
    permissionOptionIds: ['allow', 'deny'],
    loadSession: true,
    deniedStopReason: 'end_turn',
  },
  createSandbox: (options = {}) => createFakeAgySandbox(options),
  run: (sandbox, args) => runFakeAgy(sandbox as Parameters<typeof runFakeAgy>[0], args),
  spawnAcp: (sandbox, decision) =>
    spawnFakeAcpTransport(sandbox as Parameters<typeof spawnFakeAcpTransport>[0], {
      permissionDecision: decision,
    }),
  assertMeasuredVersion: (version) => {
    if (version.trim() !== MEASURED_AGY_VERSION) {
      throw new Error(
        `unexpected agy version ${JSON.stringify(version.trim())}: the contract was measured against `
          + `${MEASURED_AGY_VERSION}; re-measure the protocol before widening the version guard`,
      );
    }
  },
};

const codebuddyFixture: ProviderRuntimeContractFixture = {
  id: 'codebuddy',
  cliName: 'codebuddy',
  measuredVersion: MEASURED_CODEBUDDY_VERSION,
  identity: {
    providerId: 'codebuddy',
    shellDisplayName: 'CodeBuddy',
    resident: true,
    multiplexed: false,
    facets: [
      ['auth', ['getStatus']],
      ['models', ['getSupportedModels', 'getCurrentActiveModel']],
      ['mcp', ['listServers', 'listServersForScope']],
      ['skills', ['listSkills', 'addSkills', 'removeSkill']],
      ['commands', ['listCommands']],
      ['sessions', ['normalizeMessage', 'fetchHistory']],
      ['sessionSynchronizer', ['synchronize', 'synchronizeFile']],
      ['shell', ['launchCommand']],
    ],
    capabilities: {
      supportsCustomModels: false,
    },
  },
  expected: {
    promptText: 'FAKE_CODEBUDDY_REPLAY Reply with only the word PLAIN',
    replyIncludes: 'PLAIN',
    stopReason: 'end_turn',
    permissionPromptText: 'Run exactly this bash command: echo SELF-EXEC',
    permissionOptionIds: ['allow_always', 'allow', 'reject'],
    loadSession: true,
    deniedStopReason: 'cancelled',
  },
  createSandbox: (options = {}) =>
    createFakeCodebuddySandbox({ ...options, authenticated: true }),
  run: (sandbox, args) => runFakeCodebuddy(sandbox as Parameters<typeof runFakeCodebuddy>[0], args),
  spawnAcp: (sandbox, decision) =>
    spawnFakeCodebuddyAcp(sandbox as Parameters<typeof spawnFakeCodebuddyAcp>[0], {
      permissionDecision: decision === 'allow' ? 'allow' : 'reject',
    }),
  assertMeasuredVersion: assertMeasuredCodebuddyVersion,
};

const dshFixture: ProviderRuntimeContractFixture = {
  id: 'dsh',
  cliName: 'dsh',
  measuredVersion: MEASURED_DSH_VERSION,
  identity: {
    providerId: 'dsh',
    shellDisplayName: 'DeepSeek',
    resident: true,
    multiplexed: true,
    facets: [
      ['auth', ['getStatus']],
      ['models', ['getSupportedModels', 'getCurrentActiveModel']],
      ['mcp', ['listServers', 'listServersForScope']],
      ['skills', ['listSkills', 'addSkills', 'removeSkill']],
      ['sessions', ['normalizeMessage', 'fetchHistory']],
      ['sessionSynchronizer', ['synchronize', 'synchronizeFile']],
      ['shell', ['launchCommand']],
    ],
    capabilities: {
      supportsAbort: true,
      supportsEffort: true,
      supportsImages: false,
      supportsPermissionRequests: true,
    },
    // No measured title write-back and no branch path.
    absentFacets: ['fork', 'rename'],
  },
  expected: {
    promptText: 'hello from the M0 contract',
    replyIncludes: 'fake dsh reply',
    stopReason: 'end_turn',
    // dsh asks permission on every measured prompt; the same text is the trigger.
    permissionPromptText: 'hello from the M0 contract',
    permissionOptionIds: ['allow-once', 'reject-once'],
    // dsh advertises resume, not loadSession; the measured capability object
    // omits the key, so the contract pins that absence here.
    deniedStopReason: 'end_turn',
  },
  createSandbox: (options = {}) => createFakeDshSandbox(options),
  run: (sandbox, args) => runFakeDsh(sandbox as Parameters<typeof runFakeDsh>[0], args),
  spawnAcp: (sandbox, decision) =>
    spawnFakeDshAcp(sandbox as Parameters<typeof spawnFakeDshAcp>[0], {
      permissionDecision: decision === 'allow' ? 'allow-once' : 'reject-once',
    }),
  assertMeasuredVersion: assertMeasuredDshVersion,
};

const FIXTURES = [agyFixture, codebuddyFixture, dshFixture] as const;

defineProviderRuntimeContractSuite(FIXTURES);

test('negative control: dropping the version guard is reported as a version-guard violation', async () => {
  const broken: ProviderRuntimeContractFixture = {
    ...agyFixture,
    id: 'agy-broken',
    // A provider that accepts any version is exactly the contract violation the
    // version-guard leg exists to catch (a silent protocol drift).
    assertMeasuredVersion: () => {},
  };

  const violations = await evaluateProviderRuntimeContract(broken, ['version-guard']);
  assert.equal(
    violations.length,
    1,
    `expected exactly one violation, got ${JSON.stringify(violations)}`,
  );
  assert.equal(violations[0]?.leg, 'version-guard');
  assert.match(violations[0]?.detail ?? '', /drifted version/);

  // Restored: the real fixture is green on the same leg.
  const restored = await evaluateProviderRuntimeContract(agyFixture, ['version-guard']);
  assert.deepEqual(restored, []);
});

test('provider test LOC ratchet: the contracted corpus only shrinks', () => {
  // This file is excluded: editing the ratchet's own budget must not move the
  // reading it compares against (a self-referential budget can never be pinned).
  const measured = measureProviderTestLoc(TESTS_DIRECTORY, [fileURLToPath(import.meta.url)]);
  assert.ok(
    measured <= PROVIDER_TEST_LOC_BUDGET,
    `provider test LOC ${measured} exceeds the ${PROVIDER_TEST_LOC_BUDGET}-line budget; `
      + 'move shared behaviour into providerRuntimeContract.ts instead of copying a provider file',
  );
});

test('the suite really loops all three fixtures', () => {
  const ids = FIXTURES.map((fixture) => fixture.id).sort();
  assert.deepEqual(ids, ['agy', 'codebuddy', 'dsh']);
});

// Keep the sandbox type import meaningful for readers extending the fixture set.
export type { RuntimeContractSandbox };
