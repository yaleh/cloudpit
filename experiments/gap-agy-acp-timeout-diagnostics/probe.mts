/**
 * DoD probe for gap-agy-acp-timeout-diagnostics.
 *
 * Drives the SHIPPING `AgyHostDriver` over the production `AgyAcpConnection`
 * transport (a real detached child process speaking newline-delimited ACP over
 * stdio, `stand-in.mjs`), and reads back what the two timeout instruments put
 * on the wire:
 *
 *   · `idle`    — a silent agent: the idle window fires and the error body must
 *                 name `mode:idle`, its `idleMs`, and the silence reading.
 *   · `ceiling` — a chatty agent: the idle window keeps restarting, so only the
 *                 ceiling fires and the body must name `mode:ceiling`.
 *
 * For each scenario it records the `kind: error` frame (the exact object the UI
 * renders as its error line) and the driver's `console.error` line (what lands
 * in `server.log`), so both halves of the DoD are literal readings.
 *
 * Run from the worktree root:
 *   npx tsx --tsconfig server/tsconfig.json tmp/agy-timeout-probe/probe.mts \
 *     2> tmp/agy-timeout-probe/server.log
 */

process.env.JWT_SECRET ??= 'agy-acp-timeout-probe-secret';

import path from 'node:path';

const { AgyHostDriver } = await import(
  '@/modules/providers/list/agy/host/agy-host-driver.provider.js'
);

type Frame = Record<string, unknown>;
type Details = Record<string, unknown> | null;

const STAND_IN = path.join(import.meta.dirname, 'stand-in.mjs');

function createHost(appSessionId: string): any {
  const binding = {
    appSessionId,
    providerSessionId: null,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
  return {
    hostId: `agy-host-${appSessionId}`,
    provider: 'agy',
    mode: 'resident',
    state: 'idle',
    pid: null,
    startedAt: Date.now(),
    bindings: new Map([[appSessionId, binding]]),
    closeReason: null,
    closeDetail: null,
    quietDeadlineAt: null,
    quietWindowStartAt: null,
  };
}

function createSink(): any {
  return {
    leaseAdded(): void {},
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(): void {},
  };
}

function createWriter(): { frames: Frame[]; send(data: unknown): void; setSessionId(): void } {
  const frames: Frame[] = [];
  return {
    frames,
    send(data: unknown): void {
      frames.push(data as Frame);
    },
    setSessionId(): void {},
  };
}

function createContext(): any {
  return {
    resolveProviderSessionId: () => null,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  };
}

type Scenario = { name: string; command: string; idleMs: number; ceilingMs: number };

const scenarios: Scenario[] = [
  { name: 'idle', command: 'HANG please (silent agent)', idleMs: 3000, ceilingMs: 60_000 },
  { name: 'ceiling', command: 'CHATTY turn (streams forever)', idleMs: 2000, ceilingMs: 4000 },
];

const logLines: string[] = [];
const originalError = console.error.bind(console);
console.error = (...args: unknown[]): void => {
  logLines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  originalError(...args);
};

const report: Array<{
  scenario: string;
  wallMs: number;
  errorFrame: Frame | null;
  details: Details;
  serverLogLine: string | null;
}> = [];

for (const scenario of scenarios) {
  process.env.AGY_ACP_PROMPT_IDLE_TIMEOUT_MS = String(scenario.idleMs);
  process.env.AGY_ACP_PROMPT_CEILING_MS = String(scenario.ceilingMs);
  delete process.env.AGY_ACP_PROMPT_TIMEOUT_MS;

  const driver = new AgyHostDriver({
    launch: { command: process.execPath, args: [STAND_IN], cwd: import.meta.dirname },
    interruptGraceMs: 500,
    closeRequestMs: 500,
  });
  const appSessionId = `agy-timeout-${scenario.name}`;
  const host = createHost(appSessionId);
  const sink = createSink();
  const logsBefore = logLines.length;

  await driver.startHost(host, sink);
  await driver.bind(host, [...host.bindings.values()][0]);
  const writer = createWriter();
  const startedAt = Date.now();
  await driver.run(
    appSessionId,
    { command: scenario.command, options: { cwd: import.meta.dirname } },
    writer,
    createContext(),
  );
  const wallMs = Date.now() - startedAt;
  const errorFrame = writer.frames.find((frame) => frame.kind === 'error') ?? null;
  const details = (errorFrame?.details ?? null) as Details;

  report.push({
    scenario: scenario.name,
    wallMs,
    errorFrame,
    details,
    serverLogLine: logLines.slice(logsBefore).find((line) => line.includes('ACP prompt failed')) ?? null,
  });

  await driver.closeHost(host, 'user');
}

console.log(JSON.stringify(report, null, 2));
