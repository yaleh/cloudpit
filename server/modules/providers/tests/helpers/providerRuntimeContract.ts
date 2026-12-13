/**
 * Provider runtime contract suite — ONE parameterised contract over the
 * agy/codebuddy/dsh runtime fixtures (gap-provider-runtime-contract-suite).
 *
 * The three providers share a runtime envelope: a CLI with an ACP mode, an
 * `initialize`/`session-new`/`session-prompt` handshake, one permission
 * request shape, and a set of read facets mounted on the provider registry.
 * Before this file each provider re-asserted that envelope in its own bespoke
 * file (`*-contract`, `*-resident-acp`, `*-read-facets`,
 * `*-permission-bridge`). This fixture abstraction lets the envelope be
 * asserted ONCE: `defineProviderRuntimeContractSuite([agy, codebuddy, dsh])`
 * loops every leg over every fixture, so a contracted behaviour has exactly
 * one assertion body and a fourth provider is a fixture, not a copy-paste.
 *
 * What stays provider-specific (and therefore stays out of this file): the
 * measured protocol details that genuinely differ — headless event orders,
 * exact reject families, transcript schemas, model catalogs. Those remain in
 * the provider test files; this suite pins only the common runtime contract.
 *
 * The evaluator is also the negative-control surface: `assess*` returns a
 * list of violations instead of throwing, so a deliberately broken fixture can
 * be proven red without weakening the real assertions.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';

/** A CLI version the fixtures must not accept; the trigger value of the guard. */
export const CONTRACT_DRIFT_VERSION = '0.0.0-contract-drift';

export type ContractLeg =
  | 'identity'
  | 'read-facets'
  | 'version-guard'
  | 'sandbox-isolation'
  | 'acp-handshake'
  | 'prompt-turn'
  | 'permission-decision';

export interface ContractViolation {
  readonly fixture: string;
  readonly leg: ContractLeg;
  readonly detail: string;
}

/** The JSON-RPC frame shape every fake transport already speaks. */
export interface RuntimeContractFrame {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
  [key: string]: unknown;
}

export interface RuntimeContractAcpTransport {
  readonly frames: RuntimeContractFrame[];
  readonly updates: RuntimeContractFrame[];
  request(method: string, params?: unknown, timeoutMs?: number): Promise<RuntimeContractFrame>;
  waitForUpdate(
    predicate: (update: RuntimeContractFrame) => boolean,
    timeoutMs?: number,
  ): Promise<RuntimeContractFrame>;
  stop(): Promise<void>;
}

export interface RuntimeContractSandbox {
  readonly dir: string;
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  dispose(): Promise<void>;
}

export interface RuntimeContractRun {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** What a contracted turn must produce, independent of the provider's wording. */
export interface RuntimeContractExpectations {
  /** The prompt that must complete an ordinary turn. */
  readonly promptText: string;
  /** A substring the joined `agent_message_chunk` text must contain. */
  readonly replyIncludes: string;
  /** The `stopReason` the ordinary prompt must report. */
  readonly stopReason: string;
  /** The prompt that must draw a `session/request_permission`. */
  readonly permissionPromptText: string;
  /** The `optionId`s the permission request must offer, in measured order. */
  readonly permissionOptionIds: readonly string[];
  /** `initialize.result.agentCapabilities.loadSession` (undefined when not advertised). */
  readonly loadSession?: boolean;
  /** The terminal reading a rejected permission must produce. */
  readonly deniedStopReason: 'end_turn' | 'cancelled';
}

/** The registry-facing identity each fixture must carry. */
export interface RuntimeContractIdentity {
  readonly providerId: string;
  readonly shellDisplayName: string;
  readonly resident: boolean;
  readonly multiplexed: boolean;
  /** `[facet, required members]`; an empty member list means "object present". */
  readonly facets: ReadonlyArray<readonly [facet: string, members: readonly string[]]>;
  /** Capability flags that must read exactly this value. */
  readonly capabilities: Readonly<Record<string, boolean>>;
  /** Facets the provider deliberately does NOT mount (e.g. no fork/rename). */
  readonly absentFacets?: readonly string[];
  /**
   * A provider config directory that must NOT leak into the throwaway home
   * (agy `~/.gemini`, dsh `~/.dsh`). codebuddy omits it because its sandbox
   * home deliberately holds the fixture credential file.
   */
  readonly forbiddenHomeEntry?: string;
}

/** One provider's runtime contract facts and fake-CLI drivers. */
export interface ProviderRuntimeContractFixture {
  readonly id: string;
  readonly cliName: string;
  readonly measuredVersion: string;
  readonly identity: RuntimeContractIdentity;
  readonly expected: RuntimeContractExpectations;
  createSandbox(options?: { version?: string }): Promise<RuntimeContractSandbox>;
  run(sandbox: RuntimeContractSandbox, args: readonly string[]): RuntimeContractRun;
  spawnAcp(
    sandbox: RuntimeContractSandbox,
    decision: 'allow' | 'deny',
  ): RuntimeContractAcpTransport;
  assertMeasuredVersion(version: string): void;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const asString = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const violation = (
  fixture: ProviderRuntimeContractFixture,
  leg: ContractLeg,
  detail: string,
): ContractViolation => ({ fixture: fixture.id, leg, detail });

/** Resolves a provider or returns the violation to report instead of throwing. */
const resolveProvider = (
  fixture: ProviderRuntimeContractFixture,
  leg: ContractLeg,
): { provider: ReturnType<typeof providerRegistry.resolveProvider> | null; violation: ContractViolation | null } => {
  try {
    return { provider: providerRegistry.resolveProvider(fixture.identity.providerId), violation: null };
  } catch (error) {
    return {
      provider: null,
      violation: violation(
        fixture,
        leg,
        `the registry does not resolve ${fixture.identity.providerId}: ${(error as Error).message}`,
      ),
    };
  }
};

// ---------------------------------------------------------------------------
// Legs. Each returns violations; an empty list is a pass.
// ---------------------------------------------------------------------------

/** The provider is mounted on the product registry with its declared facts. */
export const assessIdentity = (fixture: ProviderRuntimeContractFixture): ContractViolation[] => {
  const out: ContractViolation[] = [];
  const resolved = resolveProvider(fixture, 'identity');
  if (resolved.violation) return [resolved.violation];
  const provider = resolved.provider as unknown as Record<string, unknown>;

  if (String(provider.id) !== fixture.identity.providerId) {
    out.push(violation(fixture, 'identity', `resolved id ${String(provider.id)} is not ${fixture.identity.providerId}`));
  }

  for (const [facetName, members] of fixture.identity.facets) {
    const facet = asRecord(provider[facetName]);
    if (!facet) {
      out.push(violation(fixture, 'identity', `facet "${facetName}" is not mounted`));
      continue;
    }
    for (const member of members) {
      if (typeof facet[member] !== 'function') {
        out.push(violation(fixture, 'identity', `facet "${facetName}" does not expose ${member}()`));
      }
    }
  }

  for (const facetName of fixture.identity.absentFacets ?? []) {
    if (provider[facetName] !== undefined) {
      out.push(violation(fixture, 'identity', `facet "${facetName}" must not be mounted`));
    }
  }

  const shell = asRecord(provider.shell);
  const displayName = shell ? asString(shell.displayName) : null;
  if (displayName !== fixture.identity.shellDisplayName) {
    out.push(
      violation(
        fixture,
        'identity',
        `shell.displayName is ${JSON.stringify(displayName)}, expected ${JSON.stringify(fixture.identity.shellDisplayName)}`,
      ),
    );
  }

  const hostDriver = asRecord(provider.hostDriver);
  if (fixture.identity.resident && !hostDriver) {
    out.push(violation(fixture, 'identity', 'a resident provider must mount hostDriver'));
  }
  if (!fixture.identity.resident && hostDriver) {
    out.push(violation(fixture, 'identity', 'a per-run provider must not mount hostDriver'));
  }
  if (fixture.identity.resident && hostDriver) {
    if (hostDriver.multiplexedHost !== fixture.identity.multiplexed) {
      out.push(
        violation(
          fixture,
          'identity',
          `hostDriver.multiplexedHost is ${String(hostDriver.multiplexedHost)}, expected ${String(fixture.identity.multiplexed)}`,
        ),
      );
    }
  }

  const capabilities = providerCapabilitiesService.getProviderCapabilities(
    fixture.identity.providerId as never,
  );
  const row = capabilities as unknown as Record<string, unknown>;
  for (const [flag, expected] of Object.entries(fixture.identity.capabilities)) {
    if (row[flag] !== expected) {
      out.push(
        violation(fixture, 'identity', `capability ${flag} is ${String(row[flag])}, expected ${String(expected)}`),
      );
    }
  }

  const modes = providerCapabilitiesService.resolveLifecycleModes(fixture.identity.providerId);
  if (modes.length === 0) {
    out.push(violation(fixture, 'identity', 'no lifecycle mode is declared'));
  } else if (!modes.includes(providerCapabilitiesService.resolveDefaultLifecycleMode(fixture.identity.providerId))) {
    out.push(violation(fixture, 'identity', 'the default lifecycle mode is not one the provider lists'));
  }
  return out;
};

/** The session read facets exist and state their file-backed fact. */
export const assessReadFacets = (fixture: ProviderRuntimeContractFixture): ContractViolation[] => {
  const out: ContractViolation[] = [];
  const resolved = resolveProvider(fixture, 'read-facets');
  if (resolved.violation) return [resolved.violation];
  const provider = resolved.provider as unknown as Record<string, unknown>;
  const sessions = asRecord(provider.sessions);
  if (!sessions) {
    return [violation(fixture, 'read-facets', 'sessions facet is not mounted')];
  }
  for (const member of ['normalizeMessage', 'fetchHistory']) {
    if (typeof sessions[member] !== 'function') {
      out.push(violation(fixture, 'read-facets', `sessions.${member}() is missing`));
    }
  }
  if (typeof sessions.transcriptFileBacked !== 'boolean') {
    out.push(violation(fixture, 'read-facets', 'sessions.transcriptFileBacked must be a stated boolean'));
  }
  const synchronizer = asRecord(provider.sessionSynchronizer);
  if (!synchronizer) {
    out.push(violation(fixture, 'read-facets', 'sessionSynchronizer facet is not mounted'));
  } else {
    for (const member of ['synchronize', 'synchronizeFile']) {
      if (typeof synchronizer[member] !== 'function') {
        out.push(violation(fixture, 'read-facets', `sessionSynchronizer.${member}() is missing`));
      }
    }
  }
  const listed = providerCapabilitiesService
    .listAllProviderCapabilities()
    .some((row) => row.provider === fixture.identity.providerId);
  if (!listed) {
    out.push(violation(fixture, 'read-facets', 'the capabilities list omits the provider'));
  }
  return out;
};

/**
 * The version guard: the measured CLI version is accepted and any other version
 * is refused, so a caller cannot silently run against a re-shaped protocol.
 */
export const assessVersionGuard = async (
  fixture: ProviderRuntimeContractFixture,
): Promise<ContractViolation[]> => {
  const out: ContractViolation[] = [];

  const current = await fixture.createSandbox();
  try {
    const run = fixture.run(current, ['--version']);
    if (run.status !== 0) {
      out.push(violation(fixture, 'version-guard', `--version exited ${String(run.status)}: ${run.stderr.trim()}`));
    }
    const version = run.stdout.trim();
    if (version !== fixture.measuredVersion) {
      out.push(violation(fixture, 'version-guard', `--version printed ${JSON.stringify(version)}, expected ${JSON.stringify(fixture.measuredVersion)}`));
    }
    try {
      fixture.assertMeasuredVersion(version);
    } catch (error) {
      out.push(violation(fixture, 'version-guard', `the measured version was refused: ${(error as Error).message}`));
    }
  } finally {
    await current.dispose();
  }

  const drifted = await fixture.createSandbox({ version: CONTRACT_DRIFT_VERSION });
  try {
    const run = fixture.run(drifted, ['--version']);
    if (run.stdout.trim() !== CONTRACT_DRIFT_VERSION) {
      out.push(violation(fixture, 'version-guard', `the drift sandbox printed ${JSON.stringify(run.stdout.trim())}`));
    }
    let refused = false;
    try {
      fixture.assertMeasuredVersion(run.stdout.trim());
    } catch {
      refused = true;
    }
    if (!refused) {
      out.push(violation(fixture, 'version-guard', `a drifted version ${JSON.stringify(CONTRACT_DRIFT_VERSION)} was accepted`));
    }
  } finally {
    await drifted.dispose();
  }

  // An empty version is its own refusal arm (a broken install prints nothing).
  // The fake CLIs treat an empty env override as unset, so probe the guard
  // directly rather than through a sandbox run.
  let refusedEmpty = false;
  try {
    fixture.assertMeasuredVersion('');
  } catch {
    refusedEmpty = true;
  }
  if (!refusedEmpty) {
    out.push(violation(fixture, 'version-guard', 'an empty version was accepted'));
  }
  return out;
};

/** The fake CLI is reachable only inside its sandbox and never through the host PATH. */
export const assessSandboxIsolation = async (
  fixture: ProviderRuntimeContractFixture,
): Promise<ContractViolation[]> => {
  const out: ContractViolation[] = [];
  const sandbox = await fixture.createSandbox();
  try {
    if (sandbox.env.HOME !== sandbox.homeDir) {
      out.push(violation(fixture, 'sandbox-isolation', 'HOME is not the throwaway sandbox home'));
    }
    if (!sandbox.env.PATH) {
      out.push(violation(fixture, 'sandbox-isolation', 'the sandbox has no PATH'));
    }

    // The throwaway home must never carry the provider's real config directory:
    // a test that reads `~/.gemini`/`~/.dsh` is not isolated from the host.
    if (fixture.identity.forbiddenHomeEntry) {
      try {
        statSync(path.join(sandbox.homeDir, fixture.identity.forbiddenHomeEntry));
        out.push(
          violation(
            fixture,
            'sandbox-isolation',
            `the sandbox home contains ${fixture.identity.forbiddenHomeEntry}`,
          ),
        );
      } catch {
        // Absent — exactly the isolation the contract requires.
      }
    }

    // A bare PATH (the sandbox home, which holds no executables) must NOT
    // resolve the CLI: the fake is a sandbox-local file, never a host install.
    const probe = spawnSync(fixture.cliName, ['--version'], {
      env: { HOME: sandbox.homeDir, PATH: sandbox.homeDir },
      encoding: 'utf8',
    });
    if (probe.status !== null) {
      out.push(violation(fixture, 'sandbox-isolation', `a bare PATH still resolved ${fixture.cliName}`));
    } else if ((probe.error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      out.push(
        violation(
          fixture,
          'sandbox-isolation',
          `the bare-PATH probe failed with ${String((probe.error as NodeJS.ErrnoException | undefined)?.code)}`,
        ),
      );
    }

    // The sandbox PATH must not inherit a directory that holds the real CLI.
    const sandboxPath = String(sandbox.env.PATH ?? '').split(path.delimiter);
    const inherited = String(process.env.PATH ?? '')
      .split(path.delimiter)
      .filter((entry) => entry.length > 0)
      .filter((entry) => {
        try {
          return statSync(path.join(entry, fixture.cliName)).isFile();
        } catch {
          return false;
        }
      });
    for (const realDir of inherited) {
      if (sandboxPath.includes(realDir)) {
        out.push(violation(fixture, 'sandbox-isolation', `the sandbox PATH inherits the real CLI directory ${realDir}`));
      }
    }
  } finally {
    await sandbox.dispose();
  }
  return out;
};

/** `initialize` answers with a protocol version and the declared session capability. */
export const assessAcpHandshake = async (
  fixture: ProviderRuntimeContractFixture,
): Promise<ContractViolation[]> => {
  const out: ContractViolation[] = [];
  const sandbox = await fixture.createSandbox();
  const transport = fixture.spawnAcp(sandbox, 'allow');
  try {
    const initialized = await transport.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    const result = asRecord(initialized.result);
    if (!result) {
      out.push(violation(fixture, 'acp-handshake', 'initialize returned no result object'));
      return out;
    }
    if (typeof result.protocolVersion !== 'number') {
      out.push(violation(fixture, 'acp-handshake', 'initialize.result.protocolVersion is not a number'));
    }
    const capabilities = asRecord(result.agentCapabilities);
    if (!capabilities) {
      out.push(violation(fixture, 'acp-handshake', 'initialize.result.agentCapabilities is missing'));
    } else if (capabilities.loadSession !== fixture.expected.loadSession) {
      out.push(
        violation(
          fixture,
          'acp-handshake',
          `loadSession is ${String(capabilities.loadSession)}, expected ${String(fixture.expected.loadSession)}`,
        ),
      );
    }
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
  return out;
};

/** A prompt completes and emits a nested, session-scoped update stream. */
export const assessPromptTurn = async (
  fixture: ProviderRuntimeContractFixture,
): Promise<ContractViolation[]> => {
  const out: ContractViolation[] = [];
  const sandbox = await fixture.createSandbox();
  const transport = fixture.spawnAcp(sandbox, 'allow');
  try {
    await transport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await transport.request('session/new', { cwd: sandbox.dir, mcpServers: [] });
    const sessionId = asString(asRecord(created.result)?.sessionId);
    if (!sessionId) {
      out.push(violation(fixture, 'prompt-turn', 'session/new returned no sessionId'));
      return out;
    }

    const prompted = await transport.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: fixture.expected.promptText }],
    });
    const promptResult = asRecord(prompted.result);
    if (!promptResult) {
      out.push(violation(fixture, 'prompt-turn', 'session/prompt returned no result object'));
    } else if (promptResult.stopReason !== fixture.expected.stopReason) {
      out.push(
        violation(
          fixture,
          'prompt-turn',
          `stopReason is ${String(promptResult.stopReason)}, expected ${String(fixture.expected.stopReason)}`,
        ),
      );
    }

    const reply = transport.updates
      .filter((update) => update.sessionUpdate === 'agent_message_chunk')
      .map((update) => asString(asRecord(update.content)?.text) ?? '')
      .join('');
    if (!reply.includes(fixture.expected.replyIncludes)) {
      out.push(
        violation(
          fixture,
          'prompt-turn',
          `the agent reply ${JSON.stringify(reply)} does not include ${JSON.stringify(fixture.expected.replyIncludes)}`,
        ),
      );
    }

    for (const frame of transport.frames) {
      if (frame.method !== 'session/update') continue;
      const params = asRecord(frame.params);
      if (!params || typeof params.sessionId !== 'string') {
        out.push(violation(fixture, 'prompt-turn', 'a session/update frame carries no params.sessionId'));
        continue;
      }
      if (!asRecord(params.update)) {
        out.push(violation(fixture, 'prompt-turn', 'a session/update frame nests no params.update object'));
      }
    }
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
  return out;
};

/**
 * The permission bridge: the request offers the measured option ids, an allow
 * executes the tool, and a reject leaves the measured terminal reading.
 */
export const assessPermissionDecision = async (
  fixture: ProviderRuntimeContractFixture,
): Promise<ContractViolation[]> => {
  const out: ContractViolation[] = [];

  const allowed = await fixture.createSandbox();
  const allowTransport = fixture.spawnAcp(allowed, 'allow');
  try {
    await allowTransport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await allowTransport.request('session/new', { cwd: allowed.dir, mcpServers: [] });
    const sessionId = asString(asRecord(created.result)?.sessionId);
    if (!sessionId) {
      out.push(violation(fixture, 'permission-decision', 'session/new returned no sessionId (allow arm)'));
    } else {
      await allowTransport.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: fixture.expected.permissionPromptText }],
      });
      const request = allowTransport.frames.find(
        (frame) => frame.method === 'session/request_permission',
      );
      if (!request) {
        out.push(violation(fixture, 'permission-decision', 'no session/request_permission was emitted'));
      } else {
        const options = asRecord(request.params)?.options;
        const optionIds = Array.isArray(options)
          ? options.map((option) => asString(asRecord(option)?.optionId))
          : [];
        if (JSON.stringify(optionIds) !== JSON.stringify(fixture.expected.permissionOptionIds)) {
          out.push(
            violation(
              fixture,
              'permission-decision',
              `optionIds are ${JSON.stringify(optionIds)}, expected ${JSON.stringify(fixture.expected.permissionOptionIds)}`,
            ),
          );
        }
      }
      const completed = allowTransport.updates.some(
        (update) => update.sessionUpdate === 'tool_call_update' && update.status === 'completed',
      );
      if (!completed) {
        out.push(violation(fixture, 'permission-decision', 'an allowed permission never completed a tool call'));
      }
    }
  } finally {
    await allowTransport.stop();
    await allowed.dispose();
  }

  const denied = await fixture.createSandbox();
  const denyTransport = fixture.spawnAcp(denied, 'deny');
  try {
    await denyTransport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await denyTransport.request('session/new', { cwd: denied.dir, mcpServers: [] });
    const sessionId = asString(asRecord(created.result)?.sessionId);
    if (!sessionId) {
      out.push(violation(fixture, 'permission-decision', 'session/new returned no sessionId (deny arm)'));
    } else {
      const rejected = await denyTransport.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: fixture.expected.permissionPromptText }],
      });
      const stopReason = asString(asRecord(rejected.result)?.stopReason);
      if (stopReason !== fixture.expected.deniedStopReason) {
        out.push(
          violation(
            fixture,
            'permission-decision',
            `a rejected permission reported stopReason ${JSON.stringify(stopReason)}, expected ${JSON.stringify(fixture.expected.deniedStopReason)}`,
          ),
        );
      }
      const marker = denyTransport.updates.some(
        (update) => update.sessionUpdate === 'tool_call_update' && update.status === 'failed',
      );
      if (fixture.expected.deniedStopReason === 'end_turn' && !marker) {
        out.push(violation(fixture, 'permission-decision', 'a rejected permission left no failed tool_call_update'));
      }
    }
  } finally {
    await denyTransport.stop();
    await denied.dispose();
  }
  return out;
};

/** The leg registry, so a negative control can run exactly one leg. */
export const CONTRACT_LEGS: Readonly<Record<ContractLeg, (fixture: ProviderRuntimeContractFixture) => Promise<ContractViolation[]> | ContractViolation[]>> = {
  identity: assessIdentity,
  'read-facets': assessReadFacets,
  'version-guard': assessVersionGuard,
  'sandbox-isolation': assessSandboxIsolation,
  'acp-handshake': assessAcpHandshake,
  'prompt-turn': assessPromptTurn,
  'permission-decision': assessPermissionDecision,
};

/** Runs the requested legs for one fixture and returns every violation. */
export const evaluateProviderRuntimeContract = async (
  fixture: ProviderRuntimeContractFixture,
  legs: readonly ContractLeg[] = Object.keys(CONTRACT_LEGS) as ContractLeg[],
): Promise<ContractViolation[]> => {
  const out: ContractViolation[] = [];
  for (const leg of legs) {
    out.push(...(await CONTRACT_LEGS[leg](fixture)));
  }
  return out;
};

const assertNoViolations = (fixture: ProviderRuntimeContractFixture, violations: ContractViolation[]): void => {
  assert.deepEqual(
    violations,
    [],
    `${fixture.id}: ${violations.map((entry) => `[${entry.leg}] ${entry.detail}`).join('; ')}`,
  );
};

/**
 * Registers the contract once, looping every fixture for every leg. Each
 * `test()` is ONE contracted behaviour asserted once, not one per provider.
 */
export const defineProviderRuntimeContractSuite = (
  fixtures: readonly ProviderRuntimeContractFixture[],
  register: (name: string, body: () => Promise<void> | void) => void = (name, body) => {
    test(name, body);
  },
): void => {
  assert.ok(fixtures.length > 0, 'the runtime contract needs at least one fixture');

  register('runtime contract: identity — every fixture is mounted with its declared facts', () => {
    for (const fixture of fixtures) {
      assertNoViolations(fixture, assessIdentity(fixture));
    }
  });

  register('runtime contract: read facets — sessions/synchronizer are mounted for every fixture', () => {
    for (const fixture of fixtures) {
      assertNoViolations(fixture, assessReadFacets(fixture));
    }
  });

  register('runtime contract: version guard — measured accepted, drift refused', async () => {
    for (const fixture of fixtures) {
      assertNoViolations(fixture, await assessVersionGuard(fixture));
    }
  });

  register('runtime contract: sandbox isolation — the fake CLI is unreachable from the host PATH', async () => {
    for (const fixture of fixtures) {
      assertNoViolations(fixture, await assessSandboxIsolation(fixture));
    }
  });

  register('runtime contract: ACP handshake — protocol version and loadSession answer once', async () => {
    for (const fixture of fixtures) {
      assertNoViolations(fixture, await assessAcpHandshake(fixture));
    }
  });

  register('runtime contract: prompt turn — one nested, session-scoped update stream', async () => {
    for (const fixture of fixtures) {
      assertNoViolations(fixture, await assessPromptTurn(fixture));
    }
  });

  register('runtime contract: permission decision — measured options, allow completes, reject terminals', async () => {
    for (const fixture of fixtures) {
      assertNoViolations(fixture, await assessPermissionDecision(fixture));
    }
  });
};

/** Counts the provider test corpus, so the LOC ratchet reads the same surface. */
export const measureProviderTestLoc = (
  testsDirectory: string,
  exclude: readonly string[] = [],
): number => {
  const excluded = new Set(exclude.map((entry) => path.resolve(entry)));
  let total = 0;
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
      } else if (entry.isFile() && entry.name.endsWith('.ts') && !excluded.has(path.resolve(absolute))) {
        total += readFileSync(absolute, 'utf8').split('\n').length;
      }
    }
  };
  walk(testsDirectory);
  return total;
};
