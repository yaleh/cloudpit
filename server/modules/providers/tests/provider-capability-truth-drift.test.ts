/**
 * ACP capability truth drift — the mechanical guard (task AC-2, AC-4).
 *
 * `provider-capabilities.service.ts` is the one fact source the UI and every
 * test read. Its comments used to defer capabilities to a later milestone
 * (`until M2b`, `bridge is M2b`, `unmeasured ⇒ false`) while the goal ACs that
 * measure those capabilities were already `achieved`. A declaration that stays
 * `false` after its AC is achieved makes a real capability unreachable and
 * turns "we state only what we measured" into a comment nobody reads.
 *
 * The guard is table-driven instead of a snapshot, so it names the mechanism
 * rather than the current values:
 *
 *   1. every capability in {@link MILESTONE_DEBT} must be `true` once its goal
 *      AC is `achieved`; a still-false declaration is allowed only with an
 *      explicit reason (the AC's "list the exceptions and why" escape hatch),
 *      and that exception is itself checked to be real;
 *   2. the capability source (and its frontend mirror) may no longer carry the
 *      pre-milestone comment that stated the capability as pending;
 *   3. the negative control flips each declaration back to its pre-fix value in
 *      a detached copy and proves the guard reds — the guard cannot pass
 *      vacuously.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/provider-capability-truth-drift.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { providerRegistry } from '@/modules/providers/index.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const GOALS_DIR = path.join(REPO_ROOT, 'goals');

const CAPABILITY_SOURCE = 'server/modules/providers/services/provider-capabilities.service.ts';
const FRONTEND_MIRROR = 'src/modules/chat-session/hooks/useChatProviderState.ts';

const read = (relative: string): string => fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8');

/**
 * A union provider's static row. `NonNullable` because the service's honest
 * signature also answers `undefined` for a runtime-registered id; this guard
 * only ever indexes it with union ids (`dsh`, `agy`), which the table covers.
 */
type CapabilityRow = NonNullable<ReturnType<typeof providerCapabilitiesService.getProviderCapabilities>>;
type CapabilityTable = Record<string, CapabilityRow>;

/**
 * The capabilities whose comments deferred them to a milestone that has since
 * landed, and the goal AC that measures each.
 *
 * `staleComment` is the pre-fix wording, kept verbatim so arm (2) proves the
 * pending statement was removed rather than reworded around. An entry that is
 * genuinely still false after its AC is achieved must carry `exceptionReason`;
 * the guard then requires it to actually be `false`, so the exception can never
 * hide a drifted `true`.
 */
const MILESTONE_DEBT: ReadonlyArray<{
  provider: 'dsh' | 'agy';
  capability: string;
  goalAc: string;
  read: (row: CapabilityRow) => boolean | undefined;
  staleComment: string | null;
  exceptionReason?: string;
}> = [
  {
    provider: 'dsh',
    capability: 'supportsPermissionRequests',
    goalAc: 'AC-496',
    read: (row) => row.supportsPermissionRequests,
    staleComment: '// `session/request_permission` is inferred and its bridge is M2b.',
  },
  {
    provider: 'dsh',
    capability: 'residentFeatures.unattendedTurns',
    goalAc: 'AC-496',
    read: (row) => row.residentFeatures?.unattendedTurns,
    staleComment: 'unattendedTurns: false, // no approval bridge until M2b',
  },
  {
    provider: 'agy',
    capability: 'supportsPermissionRequests',
    goalAc: 'AC-484',
    read: (row) => row.supportsPermissionRequests,
    staleComment: null,
  },
  {
    provider: 'agy',
    capability: 'residentFeatures.unattendedTurns',
    goalAc: 'AC-484',
    read: (row) => row.residentFeatures?.unattendedTurns,
    staleComment: 'unattendedTurns: false, // unmeasured ⇒ false',
  },
];

/** Reads `status:` out of one goal AC file; a missing AC is a failure, never a skip. */
function readGoalStatus(goalAc: string): string {
  const file = fs
    .readdirSync(GOALS_DIR)
    .filter((name) => name.startsWith(`${goalAc}-`) && name.endsWith('.md'))
    .sort()[0];
  assert.ok(file, `goal AC ${goalAc} must exist under goals/`);
  const body = fs.readFileSync(path.join(GOALS_DIR, file), 'utf8');
  const status = body.match(/^status:\s*(\S+)\s*$/m)?.[1];
  assert.ok(status, `goal AC ${goalAc} must declare a status`);
  return status;
}

/**
 * Every declaration that drifted from its achieved AC, plus every pre-milestone
 * comment that outlived the milestone. Empty means the matrix is truthful.
 */
function findCapabilityDrift(rows: CapabilityTable, sources: readonly string[]): string[] {
  const failures: string[] = [];
  for (const entry of MILESTONE_DEBT) {
    const status = readGoalStatus(entry.goalAc);
    if (status !== 'achieved') {
      continue;
    }
    const value = entry.read(rows[entry.provider]);
    if (entry.exceptionReason !== undefined) {
      assert.ok(
        entry.exceptionReason.trim().length > 0,
        `${entry.provider}.${entry.capability}: an exception must carry a reason`,
      );
      assert.equal(
        value,
        false,
        `${entry.provider}.${entry.capability} lists an exception but is ${String(value)}; `
          + 'remove the exception',
      );
      continue;
    }
    if (value !== true) {
      failures.push(
        `${entry.provider}.${entry.capability} is ${String(value)} while ${entry.goalAc} is achieved`,
      );
      continue;
    }
    if (entry.staleComment) {
      for (const source of sources) {
        if (source.includes(entry.staleComment)) {
          failures.push(
            `${entry.provider}.${entry.capability} still carries its pre-milestone comment: `
              + entry.staleComment,
          );
        }
      }
    }
  }
  return failures;
}

const cloneTable = (): CapabilityTable => ({
  dsh: structuredClone(providerCapabilitiesService.getProviderCapabilities('dsh')),
  agy: structuredClone(providerCapabilitiesService.getProviderCapabilities('agy')),
});

const setCapability = (row: CapabilityRow, capability: string, value: boolean): void => {
  const parts = capability.split('.');
  let target = row as unknown as Record<string, unknown>;
  for (const part of parts.slice(0, -1)) {
    target = target[part] as Record<string, unknown>;
  }
  target[parts[parts.length - 1] as string] = value;
};

const readCapability = (row: CapabilityRow, capability: string): unknown => {
  let target = row as unknown as Record<string, unknown>;
  for (const part of capability.split('.')) {
    target = target[part] as Record<string, unknown>;
  }
  return target;
};

test('(1) every deferred capability is true now that its goal AC is achieved', () => {
  const sources = [read(CAPABILITY_SOURCE), read(FRONTEND_MIRROR)];
  assert.deepEqual(findCapabilityDrift(cloneTable(), sources), []);

  // State the readings again as their own assertions so a reader does not have
  // to reason through the table to know what the matrix now promises.
  const dsh = providerCapabilitiesService.getProviderCapabilities('dsh');
  const agy = providerCapabilitiesService.getProviderCapabilities('agy');
  assert.equal(dsh.supportsPermissionRequests, true, 'dsh M2b bridged permission requests (AC-496)');
  assert.equal(
    dsh.residentFeatures?.unattendedTurns,
    true,
    'dsh M2b runs an unattended turn to a fail-closed reject (AC-496)',
  );
  assert.equal(agy.supportsPermissionRequests, true, 'agy M3 bridged permission requests (AC-484)');
  assert.equal(
    agy.residentFeatures?.unattendedTurns,
    true,
    'agy M3 auto-denies an unattended request and ends the turn (AC-484)',
  );
});

test('(2) the goal ACs this guard reads are achieved (the premise, not a guess)', () => {
  assert.equal(readGoalStatus('AC-496'), 'achieved');
  assert.equal(readGoalStatus('AC-484'), 'achieved');
});

test('(3) negative control: flipping any declaration back reds the guard', () => {
  const sources = [read(CAPABILITY_SOURCE), read(FRONTEND_MIRROR)];
  for (const entry of MILESTONE_DEBT) {
    const rows = cloneTable();
    assert.equal(
      readCapability(rows[entry.provider], entry.capability),
      true,
      `${entry.provider}.${entry.capability} must be true before the flip is meaningful`,
    );
    setCapability(rows[entry.provider], entry.capability, false);

    const failures = findCapabilityDrift(rows, sources);
    assert.ok(
      failures.some((failure) => failure.includes(
        `${entry.provider}.${entry.capability} is false while ${entry.goalAc} is achieved`,
      )),
      `flipping ${entry.provider}.${entry.capability} back to false must red the guard, got: ${JSON.stringify(failures)}`,
    );
  }
});

test('(4) negative control: restoring a pre-milestone comment reds the guard', () => {
  const entries = MILESTONE_DEBT.filter((entry) => entry.staleComment !== null);
  assert.ok(entries.length > 0, 'the guard must have at least one stale comment to check');
  for (const entry of entries) {
    const failures = findCapabilityDrift(cloneTable(), [entry.staleComment as string]);
    assert.ok(
      failures.some((failure) => failure.includes('pre-milestone comment')),
      `reinstating the ${entry.provider}.${entry.capability} deferral comment must red the guard`,
    );
  }
});

// ---------------------------------------------------------------------------
// Message editing is evidence-gated by the provider facet, not by the flag
// ---------------------------------------------------------------------------

/**
 * Providers whose runtime really consumes the `resumeAnchorId` option this
 * service emits for a `resume-at-anchor` recovery.
 *
 * Claude's SDK resumes a transcript partway (`resumeSessionAt`), and its
 * sessions facet answers `resolveEditAnchor`; it deliberately has no
 * `rewindSession` because no disk rewrite is needed. Every other provider that
 * declares editing must supply `rewindSession` (CodeBuddy's transcript
 * truncation, Codex's `thread/fork` binding replacement). The list is
 * exhaustive by construction: a new provider must either implement the disk
 * replacement or be measured as a resume-anchor consumer and named here.
 */
const RESUME_ANCHOR_CONSUMERS = new Set<string>(['claude']);

/** The capability↔facet facts one message-editing declaration must satisfy. */
type MessageEditingFacet = {
  id: string;
  supportsMessageEditing: boolean;
  hasAnchor: boolean;
  hasRewind: boolean;
};

/** Reads the real registry and capability row into the facts the guard checks. */
function messageEditingFacets(): MessageEditingFacet[] {
  return providerRegistry.listProviders().map((provider) => ({
    id: provider.id,
    supportsMessageEditing: Boolean(
      providerCapabilitiesService.getProviderCapabilities(provider.id).supportsMessageEditing,
    ),
    hasAnchor: typeof provider.sessions.resolveEditAnchor === 'function',
    hasRewind: typeof provider.sessions.rewindSession === 'function',
  }));
}

/**
 * Every declaration that claims editing without a way to perform it.
 *
 * Empty means the capability row is backed by the facet it needs. A flip of
 * `supportsMessageEditing` alone cannot pass: the anchor lookup is what the
 * gateway requires (`prepare` answers `unsupported-provider` without it), and
 * a provider with no resume-anchor consumer and no `rewindSession` has no
 * truncation the reload assertion could observe.
 */
function findMessageEditingDrift(facets: readonly MessageEditingFacet[]): string[] {
  const failures: string[] = [];
  for (const facet of facets) {
    if (!facet.supportsMessageEditing) {
      continue;
    }
    if (!facet.hasAnchor) {
      failures.push(
        `${facet.id} declares message editing but has no resolveEditAnchor facet`,
      );
      continue;
    }
    if (!facet.hasRewind && !RESUME_ANCHOR_CONSUMERS.has(facet.id)) {
      failures.push(
        `${facet.id} declares message editing but has no rewindSession (disk truncation) `
          + 'and is not a measured resume-anchor consumer',
      );
    }
  }
  return failures;
}

test('(5) message editing is evidence-gated: the flag alone is never enough', () => {
  const facets = messageEditingFacets();
  assert.deepEqual(findMessageEditingDrift(facets), []);

  // The measured false rows. dsh's ACP surface has no app-level edit facet, so
  // the flag must stay false.
  for (const id of ['dsh']) {
    const facet = facets.find((entry) => entry.id === id);
    assert.ok(facet, `provider registry must carry ${id}`);
    assert.equal(facet.supportsMessageEditing, false, `${id} has no app-level edit facet`);
    assert.equal(facet.hasAnchor, false, `${id} must not declare resolveEditAnchor`);
    assert.equal(facet.hasRewind, false, `${id} must not declare rewindSession`);
  }

  // agy Phase 1 edits only its first prompt, so it is genuinely editable now —
  // and the claim is backed by both facets: the anchor lookup the gateway needs
  // and the detach that starts the conversation over.
  const agy = facets.find((entry) => entry.id === 'agy');
  assert.equal(agy?.supportsMessageEditing, true, 'agy edits its first prompt (Phase 1)');
  assert.equal(agy?.hasAnchor, true, 'agy answers resolveEditAnchor');
  assert.equal(agy?.hasRewind, true, 'agy detaches its binding to start over');

  // The measured true rows are backed by their facet: Claude resumes at an
  // anchor; CodeBuddy and Codex replace the transcript binding on disk.
  const claude = facets.find((entry) => entry.id === 'claude');
  assert.equal(claude?.hasAnchor, true, 'Claude answers resolveEditAnchor');
  assert.equal(claude?.hasRewind, false, 'Claude needs no disk rewrite');
  assert.ok(RESUME_ANCHOR_CONSUMERS.has('claude'));
  for (const id of ['codebuddy', 'codex']) {
    const facet = facets.find((entry) => entry.id === id);
    assert.equal(facet?.hasAnchor, true, `${id} answers resolveEditAnchor`);
    assert.equal(facet?.hasRewind, true, `${id} replaces its transcript binding`);
  }
});

test('(6) negative control: the flag alone never passes, on any provider', () => {
  // dsh: flipping the flag without a facet reds.
  const dshFacets = messageEditingFacets().map((facet) =>
    facet.id === 'dsh' ? { ...facet, supportsMessageEditing: true } : facet,
  );
  const dshFailures = findMessageEditingDrift(dshFacets);
  assert.ok(
    dshFailures.some((failure) => failure.includes('dsh') && failure.includes('no resolveEditAnchor')),
    `flipping dsh.supportsMessageEditing without a facet must red, got: ${JSON.stringify(dshFailures)}`,
  );

  // agy: the real facets exist, so the guard must red when the flag is left
  // true but the anchor lookup is removed — the same "flag is not evidence"
  // rule, exercised on the provider this task makes editable.
  const agyNoAnchor = messageEditingFacets().map((facet) =>
    facet.id === 'agy' ? { ...facet, supportsMessageEditing: true, hasAnchor: false } : facet,
  );
  const agyFailures = findMessageEditingDrift(agyNoAnchor);
  assert.ok(
    agyFailures.some((failure) => failure.includes('agy') && failure.includes('no resolveEditAnchor')),
    `agy with the flag but no anchor facet must red, got: ${JSON.stringify(agyFailures)}`,
  );
});

test('(7) negative control: a flag plus an anchor but no truncation still reds', () => {
  const facets = messageEditingFacets().map((facet) =>
    facet.id === 'agy'
      ? { ...facet, supportsMessageEditing: true, hasAnchor: true, hasRewind: false }
      : facet,
  );
  const failures = findMessageEditingDrift(facets);
  assert.ok(
    failures.some((failure) => failure.includes('agy') && failure.includes('no rewindSession')),
    `an anchor with no disk truncation must red, got: ${JSON.stringify(failures)}`,
  );
});
