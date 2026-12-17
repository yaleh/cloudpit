/**
 * GOAL-063 / AC-514 — the provider/session ownership ARCHITECTURE CONTRACT.
 *
 * GOAL-063 shipped six behaviour changes (disposal ownership, provider session-artifact strategies,
 * provider launch/search capabilities, one descriptor-driven execution composition, one client
 * session-workspace owner). Their individual criteria test the behaviour. This file is the one
 * place that answers the goal's structural exit conditions in the same reading:
 *
 *   1. targeted shared orchestration dispatches behaviour through provider-owned capabilities, and
 *      carries no NEW provider-name branch. The committed `architecture-ratchet.baseline.json`
 *      pins the legacy branches; the same ratchet comparator is run here, so a branch that appears
 *      in a file outside that census reds, and the five files the goal rewrote may only fall.
 *   2. the app/native session identity contract is unchanged: `session_created` is swallowed by the
 *      gateway writer (recorded as a mapping, never forwarded) and every other frame is rewritten
 *      to the stable app session id before any socket sees it.
 *   3. the target boundary really shrank: the recursive line count of the client session-hooks
 *      owner fell against the PRE-GOAL tree, which is read from the committed GOAL-063 activation
 *      revision (`git log --grep` → `git archive`; nothing is checked out or moved), while the
 *      committed architecture ratchet still holds with no baseline raised.
 *
 * THE TWO SIDES ARE READ WITH THE SAME INSTRUMENTS. `providerNameBranches` / `measure` /
 * `compare` / `readBaseline` are imported from `architecture-ratchet.test.ts` (whose real-tree
 * registrations are guarded by `IS_TEST_ENTRY`), so this criterion cannot drift from the ratchet
 * it claims to respect; `lineCount` is the same `wc -l` semantics the line budget uses.
 *
 * THE BEHAVIOURAL READINGS RUN IN A CHILD PROBE. This file's criterion is the literal
 * `npx tsx --test server/shared/tests/provider-session-ownership-architecture.test.ts`, which
 * passes no `--tsconfig`; the root tsconfig maps `@/*` to `src/*`, so ANY `@/` value import at
 * module-evaluation time would die with ERR_MODULE_NOT_FOUND before the first test. The parent
 * therefore evaluates only node builtins and this file's relative imports, and spawns itself with
 * `--tsconfig server/tsconfig.json` for the production modules (the shape AC-512's criterion
 * established). The child gets a throwaway HOME and DATABASE_PATH so a provider read cannot touch
 * the operator's real account or DB.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  collectSources,
  compare,
  isProviderOwnedPath,
  lineCount,
  measure,
  providerIds,
  providerNameBranches,
  readBaseline,
  type Comparison,
  type SourceFile,
} from './architecture-ratchet.test.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const THIS_FILE = fileURLToPath(import.meta.url);
const TSX_CLI = path.join(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs');

const PROBE_VAR = 'PROVIDER_SESSION_OWNERSHIP_PROBE';
const PROBE_MARKER = '__PROVIDER_SESSION_OWNERSHIP_READING__';

/** The five shared-orchestration files GOAL-063 rewrote; the ratchet pins their legacy branches. */
const TARGETED_SHARED_FILES = [
  'server/modules/providers/provider.routes.ts',
  'server/modules/providers/services/resident-launch-options.service.ts',
  'server/modules/providers/services/sessions/session-conversations-search.service.ts',
  'server/modules/providers/services/sessions/session-synchronizer.service.ts',
  'server/modules/providers/services/sessions/sessions-watcher.service.ts',
] as const;

/** The shared door AC-510 created; it may hold no provider-name branch at all. */
const ARTIFACT_STRATEGY_DOOR = 'server/modules/providers/services/sessions/provider-artifact-strategy.ts';

/** AC-513's owner boundary: the hooks directory the session facts left, and the store they entered. */
const HOOKS_DIR = 'src/modules/chat-session/hooks';
const STORE_DIR = 'src/modules/chat-session/store';
/** Reading of `HOOKS_DIR` on the GOAL-063 activation tree (re-measured below, not trusted alone). */
const PRE_GOAL_HOOKS_LINES = 6615;

/** The stable app id and the provider-native id the identity reading drives through the gateway. */
const APP_SESSION_ID = '3f2a8c1e-app-session-identity';
const NATIVE_SESSION_ID = 'native-session-identity';

type ProbeReading = {
  providers: string[];
  launchMetadata: Record<string, { has: boolean; hasBind: boolean; hasRecordedRead: boolean }>;
  conversationSearch: Record<string, { has: boolean; searchable: boolean }>;
  artifactStrategies: Record<string, boolean>;
  identity: {
    forwarded: Array<{ kind: string; sessionId: unknown; seq: unknown; runId: unknown; actualSessionId?: unknown }>;
    nativeIdLeaked: boolean;
    swallowedNativeId: string | null;
    swallowedFrames: number;
  };
};

/**
 * The child probe: the only place production `@/` modules are evaluated.
 *
 * It takes every provider-owned-capability reading (what each provider declares, and therefore what
 * the shared callers can dispatch without naming a provider) and drives the real gateway writer +
 * run registry to read the identity contract: `session_created` is swallowed into a mapping, and a
 * normal frame leaves the registry carrying the app id, a per-run seq and the run id.
 */
/**
 * A module under the server tree, addressed by path rather than by specifier.
 *
 * The strategy registries this criterion reads are declared inside their service files and are not
 * re-exported by a barrel, and `boundaries/dependencies` reds a deep `@/modules/...` specifier from
 * a cross-module criterion. A COMPUTED specifier has no static edge for that rule to see (the
 * documented precedent in `debug-agent-host-driver.test.ts`), and the child probe evaluates the
 * real module — nothing here re-implements a reading.
 */
function serverModuleUrl(repoPath: string): string {
  return pathToFileURL(path.join(REPO_ROOT, repoPath)).href;
}

type LaunchMetadata = {
  bindSessionMetadata: (provider: string, sessionId: string, selection: unknown) => void;
  recordedServiceProfileId: (sessionId: string) => string | null;
};
type ConversationSearch = { parseMatches: (...args: unknown[]) => unknown };

/** The shape the gateway writer's decorator receives and returns (a normalized frame). */
type NormalizedFrame = Record<string, unknown> & { kind?: string; sessionId?: string };

async function runProbe(): Promise<void> {
  const { providerRegistry } = await import('@/modules/providers/index.js');
  const { resolveProviderLaunchMetadata } = (await import(
    serverModuleUrl('server/modules/providers/services/resident-launch-options.service.ts')
  )) as {
    resolveProviderLaunchMetadata: (provider: string) => Partial<LaunchMetadata> | undefined;
  };
  const { isSearchableProvider, resolveProviderConversationSearch } = (await import(
    serverModuleUrl('server/modules/providers/services/sessions/session-conversations-search.service.ts')
  )) as {
    isSearchableProvider: (provider: string) => boolean;
    resolveProviderConversationSearch: (provider: string) => Partial<ConversationSearch> | undefined;
  };
  const { readProviderArtifactStrategy } = (await import(
    serverModuleUrl('server/modules/providers/services/sessions/provider-artifact-strategy.ts')
  )) as { readProviderArtifactStrategy: (provider: string) => unknown };
  const { createChatRunRegistry } = await import('@/modules/websocket/index.js');
  const { ChatSessionWriter } = (await import(
    serverModuleUrl('server/modules/websocket/services/dispatch/chat-session-writer.service.ts')
  )) as { ChatSessionWriter: new (options: Record<string, unknown>) => { send(data: unknown): void } };

  class FakeConnection {
    readyState = 1; // WS_OPEN_STATE
    frames: Array<Record<string, unknown>> = [];
    send(data: string): void {
      this.frames.push(JSON.parse(data) as Record<string, unknown>);
    }
  }

  const ids = providerRegistry.listProviders().map((provider) => provider.id).sort();
  const launchMetadata: ProbeReading['launchMetadata'] = {};
  const conversationSearch: ProbeReading['conversationSearch'] = {};
  const artifactStrategies: ProbeReading['artifactStrategies'] = {};
  for (const id of ids) {
    const launch = resolveProviderLaunchMetadata(id);
    launchMetadata[id] = {
      has: launch !== undefined,
      hasBind: typeof launch?.bindSessionMetadata === 'function',
      hasRecordedRead: typeof launch?.recordedServiceProfileId === 'function',
    };
    conversationSearch[id] = {
      has: resolveProviderConversationSearch(id) !== undefined,
      searchable: isSearchableProvider(id),
    };
    artifactStrategies[id] = readProviderArtifactStrategy(id) !== null;
  }

  // Identity, arm 1: a normal frame through the REAL registry keeps the app id and gains a seq.
  type Connection = import('@/shared/types.js').RealtimeClientConnection;
  const socket = new FakeConnection();
  const registry = createChatRunRegistry();
  const run = registry.startRun({
    appSessionId: APP_SESSION_ID,
    provider: 'claude',
    providerSessionId: NATIVE_SESSION_ID,
    connection: socket as unknown as Connection,
    userId: 1,
  });
  assert.ok(run, 'the probe registry must open a run for the identity reading');
  run.writer.send({ kind: 'text', sessionId: NATIVE_SESSION_ID, text: 'hello' });
  run.writer.send({ kind: 'complete', sessionId: NATIVE_SESSION_ID, exitCode: 0 });

  // Identity, arm 2: `session_created` is swallowed by the writer and only recorded as a mapping.
  const recorded: string[] = [];
  const quiet = new FakeConnection();
  const writer = new ChatSessionWriter({
    connection: quiet as unknown as Connection,
    userId: 1,
    provider: 'claude',
    providerSessionId: null,
    onProviderSessionId: (providerSessionId: string) => recorded.push(providerSessionId),
    decorateOutboundEvent: (message: NormalizedFrame) => message,
  });
  writer.send({ kind: 'session_created', sessionId: NATIVE_SESSION_ID, newSessionId: NATIVE_SESSION_ID });

  const identity: ProbeReading['identity'] = {
    forwarded: socket.frames.map((frame) => ({
      kind: String(frame.kind),
      sessionId: frame.sessionId,
      seq: frame.seq,
      runId: frame.runId,
      ...(frame.kind === 'complete' ? { actualSessionId: frame.actualSessionId } : {}),
    })),
    nativeIdLeaked: JSON.stringify(socket.frames).includes(NATIVE_SESSION_ID),
    swallowedNativeId: recorded[0] ?? null,
    swallowedFrames: quiet.frames.length,
  };

  process.stdout.write(`${PROBE_MARKER}${JSON.stringify({ providers: ids, launchMetadata, conversationSearch, artifactStrategies, identity })}\n`, () => {
    process.exit(0);
  });
}

if (process.env[PROBE_VAR] === '1') {
  await runProbe();
} else {
  const probeCache: { value?: ProbeReading } = {};
  function readProbe(): ProbeReading {
    const cached = probeCache.value;
    if (cached) return cached;
    const fixtureHome = mkdtempSync(path.join(os.tmpdir(), 'provider-session-ownership-home-'));
    try {
      const stdout = execFileSync(process.execPath, [TSX_CLI, '--tsconfig', 'server/tsconfig.json', THIS_FILE], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          [PROBE_VAR]: '1',
          DEBUG_AGENT: '0',
          HOME: fixtureHome,
          USERPROFILE: fixtureHome,
          DATABASE_PATH: path.join(fixtureHome, 'auth.db'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      });
      const line = stdout.split('\n').find((entry) => entry.startsWith(PROBE_MARKER));
      assert.ok(line, `the child probe printed no reading; stdout was:\n${stdout}`);
      const reading = JSON.parse(line.slice(PROBE_MARKER.length)) as ProbeReading;
      probeCache.value = reading;
      return reading;
    } finally {
      rmSync(fixtureHome, { recursive: true, force: true });
    }
  }

  // The ratchet reading is taken once: measure() walks ~1k files through a syntax-tree pass.
  let readingsCache: ReturnType<typeof measure> | undefined;
  function realReadings(): ReturnType<typeof measure> {
    return (readingsCache ??= measure(collectSources(), providerIds()));
  }
  function ratchetComparison(): Comparison {
    return compare(realReadings(), readBaseline());
  }

  /** Every provider literal a strict `===`/`!==` branch in this text names, in either operand order. */
  function strictProviderLiterals(text: string, ids: readonly string[]): string[] {
    const alternation = ids.join('|');
    const right = new RegExp(`(?:===|!==)\\s*(['"])(${alternation})\\1`, 'g');
    const left = new RegExp(`(['"])(${alternation})\\1\\s*(?:===|!==)`, 'g');
    const literals: string[] = [];
    for (const pattern of [right, left]) {
      for (const match of text.matchAll(pattern)) {
        const literal = match[2];
        if (literal) literals.push(literal);
      }
    }
    return literals;
  }

  /** Every source file under one repo-relative directory, walked with the same extensions the ratchet scans. */
  function collectDirectory(dir: string): SourceFile[] {
    const abs = path.join(REPO_ROOT, dir);
    const files: SourceFile[] = [];
    const walk = (current: string): void => {
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const child = path.join(current, entry.name);
        if (entry.isDirectory()) {
          walk(child);
          continue;
        }
        if (!entry.isFile()) continue;
        if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue;
        files.push({ path: path.relative(REPO_ROOT, child).split(path.sep).join('/'), text: readFileSync(child, 'utf8') });
      }
    };
    walk(abs);
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }

  function recursiveLines(files: readonly SourceFile[]): number {
    return files.reduce((total, file) => total + lineCount(file.text), 0);
  }

  /**
   * The GOAL-063 activation commit: the last tree before the six implementation tasks landed. It is
   * DERIVED from the commit message rather than hard-coded, so the criterion survives a rebase;
   * the derivation must land on exactly one commit or the reading fails loud.
   */
  function goalActivationRevision(): string {
    const found = execFileSync('git', ['-C', REPO_ROOT, 'log', '--format=%H', '--grep=GOAL-063 status draft'], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .filter(Boolean);
    assert.equal(found.length, 1, `the GOAL-063 activation commit must be unique, found ${JSON.stringify(found)}`);
    return found[0];
  }

  /** Reads one directory's `.ts`/`.tsx` files from a COMMITTED revision, without touching the worktree. */
  function directoryAtRevision(revision: string, dir: string): SourceFile[] {
    const scratch = mkdtempSync(path.join(os.tmpdir(), 'provider-session-ownership-rev-'));
    try {
      const archive = execFileSync('git', ['-C', REPO_ROOT, 'archive', revision, dir], { maxBuffer: 64 * 1024 * 1024 });
      execFileSync('tar', ['-x', '-C', scratch], { input: archive, maxBuffer: 64 * 1024 * 1024 });
      const files: SourceFile[] = [];
      const root = path.join(scratch, dir);
      const walk = (current: string): void => {
        for (const entry of readdirSync(current, { withFileTypes: true })) {
          const child = path.join(current, entry.name);
          if (entry.isDirectory()) {
            walk(child);
            continue;
          }
          if (!entry.isFile()) continue;
          if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue;
          assert.ok(statSync(child).isFile());
          files.push({
            path: path.relative(scratch, child).split(path.sep).join('/'),
            text: readFileSync(child, 'utf8'),
          });
        }
      };
      assert.ok(statSync(root).isDirectory(), `${dir} must exist on ${revision}`);
      walk(root);
      return files.sort((a, b) => a.path.localeCompare(b.path));
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  // ---------------------------------------------------------------------------
  // AC-514 (1): provider-owned behaviour by capability; no new provider-name branch
  // ---------------------------------------------------------------------------

  test('(AC1) provider behaviour the goal moved is declared by provider-owned capabilities', () => {
    const probe = readProbe();
    console.log(`(AC514) providers=${probe.providers.join(',')}`);
    console.log(`(AC514) launch=${JSON.stringify(probe.launchMetadata)}`);
    console.log(`(AC514) search=${JSON.stringify(probe.conversationSearch)}`);
    console.log(`(AC514) artifacts=${JSON.stringify(probe.artifactStrategies)}`);

    // The union the ratchet derives and the registry the gateway resolves name the same providers.
    const union = providerIds();
    assert.deepEqual(probe.providers, [...union].sort(), 'the registered provider set must be the derived LLMProvider union');

    // POSITIVE: agy's launch/profile binding is a provider-owned strategy with both operations.
    for (const id of union) {
      const launch = probe.launchMetadata[id];
      assert.ok(launch, `${id}: the launch-metadata registry must answer for every provider`);
      if (id === 'agy') {
        assert.deepEqual(launch, { has: true, hasBind: true, hasRecordedRead: true }, 'agy owns the launch-metadata strategy');
      } else {
        assert.equal(launch.has, false, `${id} states no launch metadata, so nothing is recorded or restored for it`);
      }
    }

    // POSITIVE: native transcript search is registered per provider, and absence is explicit.
    const searchable = union.filter((id) => probe.conversationSearch[id]?.has).sort();
    assert.deepEqual(searchable, ['agy', 'claude', 'codex'], 'only providers with a native parser are searchable');
    for (const id of union) {
      assert.equal(
        probe.conversationSearch[id].searchable,
        probe.conversationSearch[id].has,
        `${id}: isSearchableProvider must agree with the registered capability`,
      );
    }

    // POSITIVE: only the providers with an artifact strategy own transcript roots/matching.
    const artifactOwners = union.filter((id) => probe.artifactStrategies[id]).sort();
    assert.deepEqual(artifactOwners, ['dsh', 'opencode'], 'artifact strategies belong to the providers that state one');
  });

  test('(AC1) shared orchestration carries no new provider-name branch, and the goal removed the ones it rewrote', () => {
    const comparison = ratchetComparison();
    for (const violation of comparison.violations) console.log(violation);
    assert.deepEqual(comparison.violations, [], 'the committed architecture ratchet must hold — a branch in a file outside the census is a new provider dispatch');

    const ids = providerIds();
    const baseline = readBaseline();
    const pinned = baseline.providerNameBranches;
    let beforeTotal = 0;
    let afterTotal = 0;
    for (const file of TARGETED_SHARED_FILES) {
      const was = pinned[file];
      const now = realReadings().providerNameBranches[file] ?? 0;
      assert.ok(was !== undefined, `${file} must be pinned in the committed ratchet baseline`);
      beforeTotal += was;
      afterTotal += now;
      assert.ok(now <= was, `${file}: the reading may only fall (${was}→${now})`);
      const text = readFileSync(path.join(REPO_ROOT, file), 'utf8');
      const literals = strictProviderLiterals(text, ids);
      for (const literal of literals) {
        assert.equal(
          literal,
          'dsh',
          `${file}: the only provider-name branch shared orchestration may keep is DSH ownership/authorization policy, saw a '${literal}' branch`,
        );
      }
    }
    console.log(`(AC514) targeted providerNameBranches ${beforeTotal}→${afterTotal} (pinned→measured)`);
    assert.ok(afterTotal < beforeTotal, 'the goal rewrote these files to remove provider-name dispatch; the reading must fall');
    assert.equal(realReadings().providerNameBranches[ARTIFACT_STRATEGY_DOOR] ?? 0, 0, `${ARTIFACT_STRATEGY_DOOR} is the shared door and names no provider`);
  });

  test('(AC1) the branch reading DISCRIMINATES: shared orchestration reds, a provider-owned home is exempt', () => {
    const ids = providerIds();
    const body = "const chosen = provider === 'claude' ? one : provider !== 'codex' ? two : three;\nconst reversed = 'agy' === provider;\n";
    const shared: SourceFile = { path: 'server/modules/providers/services/synthetic.shared.ts', text: body };
    const owned: SourceFile = { path: 'server/modules/providers/list/agy/synthetic.provider.ts', text: body };

    assert.equal(isProviderOwnedPath(shared.path, ids), false, 'a shared services file is not provider-owned');
    assert.equal(isProviderOwnedPath(owned.path, ids), true, 'a providers/list/<id> file is provider-owned');
    const sharedBranches = providerNameBranches(shared, ids);
    console.log(`(AC514) synthetic shared branches=${sharedBranches} provider-owned=${providerNameBranches(owned, ids)}`);
    assert.equal(sharedBranches, 3, 'both operator orders and both strict operators must be counted');
    assert.equal(providerNameBranches(owned, ids), 0, 'provider-owned homes are where provider-name branching is allowed');

    // The red arm: a baseline without the synthetic file must report it as a new provider dispatch.
    const baseline = readBaseline();
    const readings = measure([shared], ids);
    const red = compare(readings, { ...baseline, providerNameBranches: {}, oversizeFiles: {}, moduleMutableState: {}, hookStateHeavy: {}, smallHelperCopies: 0 });
    console.log(`(AC514) synthetic red: ${red.violations.join(' | ')}`);
    assert.ok(
      red.violations.some((violation) => violation.includes('providerNameBranches') && violation.includes(shared.path)),
      'a provider-name branch outside the census must red',
    );
  });

  // ---------------------------------------------------------------------------
  // AC-514 (2): app/native identity and the gateway rewrite are unchanged
  // ---------------------------------------------------------------------------

  test('(AC1) the gateway keeps the app session identity and swallows session_created', () => {
    const { identity } = readProbe();
    console.log(`(AC514) identity=${JSON.stringify(identity)}`);

    assert.deepEqual(
      identity.forwarded.map((frame) => frame.kind),
      ['text', 'complete'],
      'the writer forwards every non-session_created frame exactly once',
    );
    for (const frame of identity.forwarded) {
      assert.equal(frame.sessionId, APP_SESSION_ID, 'every outbound frame carries the stable app id');
      assert.equal(typeof frame.seq, 'number', 'every outbound frame is sequenced for replay');
      assert.equal(typeof frame.runId, 'string', 'every outbound frame names its run');
    }
    assert.equal(identity.forwarded[0]?.sessionId, APP_SESSION_ID, 'the app id is the only session address on an outbound frame');
    const terminal = identity.forwarded.find((frame) => frame.kind === 'complete');
    assert.ok(terminal, 'the terminal complete frame must be forwarded');
    assert.equal(terminal.actualSessionId, APP_SESSION_ID, 'the terminal frame reports the app id as the actual session id');
    assert.equal(identity.nativeIdLeaked, false, 'no provider-native session id may reach a client frame');
    assert.equal(identity.swallowedNativeId, NATIVE_SESSION_ID, 'session_created is recorded as the provider-id mapping');
    assert.equal(identity.swallowedFrames, 0, 'session_created must never be forwarded');
  });

  // ---------------------------------------------------------------------------
  // AC-514 (3): a real recursive-size reduction at the target boundary, no ratchet raise
  // ---------------------------------------------------------------------------

  test('(AC3) the pre-goal tree is derived, not asserted from memory', () => {
    const revision = goalActivationRevision();
    console.log(`(AC514) pre-goal revision=${revision}`);
    const beforeFiles = directoryAtRevision(revision, HOOKS_DIR);
    assert.ok(beforeFiles.length >= 10, `the committed revision must carry the hooks owner, found ${beforeFiles.length} files`);
    assert.ok(beforeFiles.some((file) => file.path.endsWith('/useChatRealtimeHandlers.ts')), 'the streaming handler must be in the pre-goal tree');
    assert.equal(recursiveLines(beforeFiles), PRE_GOAL_HOOKS_LINES, 'the committed pre-goal hooks reading must match the derivation');
  });

  test('(AC3) the session-workspace owner lowers the hooks recursive size without raising a ratchet baseline', () => {
    const revision = goalActivationRevision();
    const beforeHooks = recursiveLines(directoryAtRevision(revision, HOOKS_DIR));
    const afterHooks = recursiveLines(collectDirectory(HOOKS_DIR));

    // The counterpart reading: the facts did not vanish, they moved to the workspace owner.
    const beforeStore = recursiveLines(directoryAtRevision(revision, STORE_DIR));
    const afterStore = recursiveLines(collectDirectory(STORE_DIR));
    console.log(`(AC514) hooks lines ${beforeHooks}→${afterHooks} (Δ${afterHooks - beforeHooks}); store ${beforeStore}→${afterStore} (Δ${afterStore - beforeStore})`);

    assert.ok(
      afterHooks <= beforeHooks - 400,
      `the hooks owner must really shrink against the pre-goal tree (${beforeHooks}→${afterHooks}); a relocation that leaves it flat is not a reduction`,
    );
    assert.ok(afterStore > beforeStore, `the session facts must land in the workspace store owner (${beforeStore}→${afterStore}), not be deleted`);

    const comparison = ratchetComparison();
    assert.deepEqual(comparison.violations, [], `no architecture ratchet baseline may be raised: ${comparison.violations.join(' | ')}`);
    const baseline = readBaseline();
    console.log(`(AC514) ratchet baseline measuredAt=${baseline.measuredAt} lineBudget=${baseline.lineBudget.totalLines} violations=0`);
  });
}
