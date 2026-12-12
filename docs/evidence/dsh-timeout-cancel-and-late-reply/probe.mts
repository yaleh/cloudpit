/**
 * Real-DSH evidence probe for dsh-timeout-cancel-and-late-reply.
 *
 * Exercises the PRODUCTION path (DshHostDriver -> DshAcpHost) against the real
 * pinned @deepseek-ai/dsh@0.2.2-rc.5 and the real user-1 litellm profile.
 *
 *   One long turn: client window 120000ms, prompt parks the agent in a
 *   `sleep 150` bash tool. The client times out, the driver sends the id-less
 *   `session/cancel`, the turn aborts on the agent side, and its terminal
 *   prompt reply lands on the RETAINED id. The late block the timeout opened is
 *   closed by that reply, and the process stays alive for the next turn.
 *
 * Run roots (which hold the launch credential copy) go under the repo's
 * gitignored `tmp/`, never under this evidence directory.
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { ProviderRuntimeContext, ProviderRuntimeWriter, SessionBinding } from '@/shared/types.js';

import { DshHostDriver } from '@/modules/providers/list/dsh/acp/driver.js';
import { createDshSettingsSource } from '@/modules/providers/list/dsh/dsh-settings-service.js';

const REAL_DSH = path.join(os.homedir(), '.npm/_npx/63d4cff42d507497/node_modules/.bin/dsh');
const HERE = path.dirname(new URL(import.meta.url).pathname);
const TEE = path.join(HERE, 'tee-dsh.mjs');
const OUT = process.env.EVIDENCE_OUT ?? path.join(HERE, 'evidence');
const RUNS_ROOT = process.env.PROBE_RUNS_ROOT ?? path.resolve(process.cwd(), 'tmp/dsh-late-reply-real/runs');
mkdirSync(OUT, { recursive: true });

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type Frame = Record<string, unknown>;

const runArm = async (options: {
  name: string;
  windowMs: number;
  prompt: string;
}): Promise<void> => {
  const root = path.join(RUNS_ROOT, options.name);
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'workspace');
  await mkdir(cwd, { recursive: true });
  const inLog = path.join(root, 'acp-in.ndjson');
  const outLog = path.join(root, 'acp-out.ndjson');

  const settings = createDshSettingsSource({ userId: 1, dshHome: home });
  const profile = settings.readForHost();
  const frames: Array<{ atMs: number; frame: Frame }> = [];
  const t0 = Date.now();
  const writer: ProviderRuntimeWriter = {
    send(data: unknown): void {
      frames.push({ atMs: Date.now() - t0, frame: data as Frame });
    },
  };
  const driver = new DshHostDriver({
    dshHome: home,
    readProfile: () => settings.readForHost(),
    launch: {
      command: process.execPath,
      commandArgs: [TEE, REAL_DSH, inLog, outLog],
      env: process.env,
    },
    hostPort: null,
    requestTimeoutMs: options.windowMs,
    permissionDecision: 'allow-once',
  });
  const host = {
    hostId: `probe-${options.name}`,
    provider: 'dsh' as const,
    mode: 'resident' as const,
    state: 'starting' as const,
    pid: null,
    startedAt: Date.now(),
    scopeKey: 'dsh-user:1',
    bindings: new Map<string, SessionBinding>(),
    closeReason: null,
  };
  const context = { resolveSessionOwnerId: () => 1 } as unknown as ProviderRuntimeContext;
  const appSessionId = `probe-${options.name}`;
  try {
    await driver.startHost(host, {
      leaseAdded: () => {}, leaseRemoved: () => {}, activity: () => {}, identity: () => {}, exited: () => {},
    });
    await driver.bind(host, {
      appSessionId,
      providerSessionId: null,
      state: 'idle',
      leases: [],
      lastActivityAt: Date.now(),
      peerName: null,
      detachReason: null,
    });
    const promptDone = driver.run(appSessionId, { command: options.prompt, options: { cwd } }, writer, context)
      .then(() => null, (error: unknown) => error);
    await promptDone;
    const timeoutAt = Date.now() - t0;
    const complete = frames.find((entry) => entry.frame.kind === 'complete');
    const error = frames.find((entry) => entry.frame.kind === 'error');
    // Only a timed-out arm owes a late segment. Wait until the retained reply
    // closes it (the driver emits that stream_end when the terminal frame lands).
    const timedOut = error !== undefined;
    if (timedOut) {
      for (let waited = 0; waited < 60_000; waited += 250) {
        if (frames.some((entry) => entry.frame.kind === 'stream_end' && String(entry.frame.blockKey).endsWith('#late'))) break;
        await wait(250);
      }
    }
    const lateDoneAt = Date.now() - t0;
    const pidBefore = host.pid;
    const followPid = (() => {
      try { return pidBefore === null ? null : process.kill(pidBefore, 0) === true; } catch { return false; }
    })();

    const inFrames = (await readFile(inLog, 'utf8').catch(() => ''))
      .split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as Frame);
    const outFrames = (await readFile(outLog, 'utf8').catch(() => ''))
      .split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as Frame);
    const cancel = inFrames.find((frame) => frame.method === 'session/cancel');
    const lateBlocks = frames.filter((entry) => String(entry.frame.blockKey ?? '').endsWith('#late'));
    const lateText = lateBlocks
      .filter((entry) => entry.frame.kind === 'stream_delta')
      .map((entry) => String(entry.frame.content ?? '')).join('');

    writeFileSync(path.join(OUT, `${options.name}-frames.json`), `${JSON.stringify({
      arm: options.name,
      windowMs: options.windowMs,
      timeoutAtMs: timeoutAt,
      lateClosedAtMs: lateDoneAt,
      errorFrame: error?.frame ?? null,
      completeFrame: complete?.frame ?? null,
      cancelOnWire: cancel ?? null,
      cancelHasId: cancel ? Object.prototype.hasOwnProperty.call(cancel, 'id') : null,
      lateBlockKey: lateBlocks[0]?.frame.blockKey ?? null,
      lateStreamDeltaCount: lateBlocks.filter((entry) => entry.frame.kind === 'stream_delta').length,
      lateFrames: lateBlocks.map((entry) => ({ atMs: entry.atMs, kind: entry.frame.kind, content: entry.frame.content ?? null })),
      lateText,
      terminalFrameCount: frames.filter((entry) => entry.frame.kind === 'complete').length,
      processAliveAfterLateReply: followPid,
      writerFrames: frames,
      inboundMethods: inFrames.map((frame) => frame.method ?? (frame.id !== undefined ? 'reply' : 'other')),
    }, null, 2)}\n`);
    writeFileSync(path.join(OUT, `${options.name}-acp-in.ndjson`), inFrames.map((frame) => JSON.stringify(frame)).join('\n') + '\n');
    writeFileSync(path.join(OUT, `${options.name}-acp-out.ndjson`), outFrames.map((frame) => JSON.stringify(frame)).join('\n') + '\n');

    console.log(`ARM ${options.name}: timeoutAt=${timeoutAt}ms lateClosedAt=${lateDoneAt}ms cancelIdless=${cancel ? cancel.id === undefined : false} lateDeltas=${lateBlocks.filter((entry) => entry.frame.kind === 'stream_delta').length} lateText=${JSON.stringify(lateText.slice(0, 120))} complete=${complete?.frame.exitCode ?? 'none'} alive=${followPid}`);
    if (options.name === 'long-turn') {
      const journalRoot = path.join(home, 'sessions');
      const { readdirSync } = await import('node:fs');
      const files: string[] = [];
      const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.name === 'session.v4.jsonl') files.push(full);
        }
      };
      walk(journalRoot);
      const journal = await readFile(files[0] as string, 'utf8');
      writeFileSync(path.join(OUT, 'long-turn-journal-tail.ndjson'), journal.split('\n').slice(-6).join('\n') + '\n');
    }
    await driver.closeHost(host, 'user');
  } finally {
    await driver.closeHost(host, 'user').catch(() => {});
  }
};

await runArm({
  name: 'long-turn',
  windowMs: 120_000,
  prompt: 'Use the bash tool to run exactly this command and wait for it to finish: sleep 150; echo late-pong. Then reply with only the command output.',
});
appendFileSync(path.join(OUT, 'README.txt'), 'real DSH evidence generated by probe.mts\n');
