/**
 * codebuddy provider — image delivery on the resident prompt
 * (codebuddy-image-prompt-blocks).
 *
 * The capability row has declared `supportsImages: true` since M4, but the
 * resident driver always wrote `prompt:[{type:'text',…}]`, so an attached image
 * was silently dropped. This criterion pins the measured contract (proposal
 * §2.1/§2.6): an attached image becomes a real ACP
 * `{type:'image', mimeType, data:<base64>}` content block beside the text, and
 * an attachment that cannot be delivered is a visible error BEFORE the prompt —
 * never a silent downgrade to text-only.
 *
 * The arms run against the committed fake `codebuddy --acp` executable through
 * the product's own spawn path, so the frames read here are the frames the real
 * CLI would receive.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-image-prompt.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

import { createFakeCodebuddySandbox } from './helpers/fake-codebuddy-executable.js';

process.env.JWT_SECRET ??= 'codebuddy-image-prompt-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { CodebuddyHostDriver } = await import(
  '@/modules/providers/list/codebuddy/host/codebuddy-host-driver.js'
);
const {
  CodebuddyAcpConnection,
  spawnCodebuddyAcpTransport,
} = await import('@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js');

type Frame = Record<string, unknown>;
type WrittenFrame = Frame & { id?: number | string; method?: string; params?: Frame; result?: Frame };

// 1x1 transparent PNG — the exact bytes must survive the base64 round trip.
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** A recording sink; only the reports the driver makes are read here. */
function createSink(): IProviderHostDriverSink {
  return {
    leaseAdded(): void {},
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(): void {},
  };
}

/** A host record with this one session bound, as the manager would have built it. */
function createHost(appSessionId: string): ProcessHost {
  const binding: SessionBinding = {
    appSessionId,
    providerSessionId: null,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
  return {
    hostId: `codebuddy-host-${appSessionId}`,
    provider: 'codebuddy',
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

/** A writer that records every normalized frame the run forwarded. */
function createWriter(): ProviderRuntimeWriter & { frames: Frame[] } {
  const frames: Frame[] = [];
  return {
    frames,
    send(data: unknown): void {
      frames.push(data as Frame);
    },
    setSessionId(): void {},
  };
}

/** The runtime context dispatch hands a driver; only the lookup seam is read here. */
function createContext(): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => null,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
}

type Rig = {
  driver: InstanceType<typeof CodebuddyHostDriver>;
  host: ProcessHost;
  sandbox: Awaited<ReturnType<typeof createFakeCodebuddySandbox>>;
  written: string[];
  writer: ProviderRuntimeWriter & { frames: Frame[] };
  appSessionId: string;
  dispose: () => Promise<void>;
};

const appSessionId = 'codebuddy-image-prompt-session';

/** One fake-backed driver that records every frame written to the agent. */
async function createRig(options: { maxImageBytes?: number } = {}): Promise<Rig> {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const written: string[] = [];
  const driver = new CodebuddyHostDriver({
    launch: { command: sandbox.executable, args: ['--acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    ...(options.maxImageBytes !== undefined ? { maxImageBytes: options.maxImageBytes } : {}),
    createConnection: (launch) => new CodebuddyAcpConnection({
      launch,
      // Records every byte the driver writes to the child's stdin; the prompt
      // content blocks and the "no prompt was sent" arms both read this.
      createTransport: (transportLaunch) => {
        const transport = spawnCodebuddyAcpTransport(transportLaunch);
        return {
          ...transport,
          write(frame: string): void {
            written.push(frame);
            transport.write(frame);
          },
        };
      },
    }),
  });
  const host = createHost(appSessionId);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);
  return {
    driver,
    host,
    sandbox,
    written,
    writer: createWriter(),
    appSessionId,
    dispose: async () => {
      await driver.closeHost(host, 'user').catch(() => undefined);
      await sandbox.dispose();
    },
  };
}

const writtenFrames = (written: string[]): WrittenFrame[] =>
  written.map((line) => JSON.parse(line) as WrittenFrame);

/** The single `session/prompt` frame the driver wrote, or null. */
const promptFrame = (written: string[]): WrittenFrame | null =>
  writtenFrames(written).find((frame) => frame.method === 'session/prompt') ?? null;

/** The prompt content blocks the agent received. */
const promptBlocks = (written: string[]): Frame[] => {
  const frame = promptFrame(written);
  const params = frame?.params as Frame | undefined;
  return Array.isArray(params?.prompt) ? (params.prompt as Frame[]) : [];
};

const blocksOfType = (blocks: Frame[], type: string): Frame[] =>
  blocks.filter((block) => block.type === type);

const turn = (command: string, cwd: string, images?: unknown) => ({
  command,
  options: { cwd, permissionMode: 'bypassPermissions', ...(images !== undefined ? { images } : {}) },
});

/** Writes the committed PNG bytes into `dir` and returns its absolute path. */
async function writePng(dir: string, name = 'attached.png'): Promise<string> {
  const target = path.join(dir, name);
  await writeFile(target, PNG_BYTES);
  return target;
}

// ---------------------------
//--------------- (a) A TEXT TURN + IMAGE BECOMES TEXT + BASE64 IMAGE ------------
test('(a) an image turn sends a text block and the file bytes as a base64 image block', async () => {
  const rig = await createRig();
  try {
    const imagePath = await writePng(rig.sandbox.dir);
    await rig.driver.run(
      rig.appSessionId,
      turn('What color is this image?', rig.sandbox.dir, [
        { path: imagePath, mimeType: 'image/png' },
      ]),
      rig.writer,
      createContext(),
    );

    const blocks = promptBlocks(rig.written);
    const textBlocks = blocksOfType(blocks, 'text');
    const imageBlocks = blocksOfType(blocks, 'image');
    assert.equal(textBlocks.length, 1, 'the command is still one text block');
    assert.equal(textBlocks[0].text, 'What color is this image?');
    assert.equal(imageBlocks.length, 1, 'the attachment must become an image block, not be dropped');
    assert.equal(imageBlocks[0].mimeType, 'image/png');
    assert.deepEqual(
      Buffer.from(String(imageBlocks[0].data), 'base64'),
      PNG_BYTES,
      'the base64 payload must decode back to the file bytes',
    );
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'end_turn');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (b) A TEXT-ONLY TURN SEND ONLY TEXT ------------
test('(b) a turn with no attachment sends exactly one text block', async () => {
  const rig = await createRig();
  try {
    await rig.driver.run(
      rig.appSessionId,
      turn('Say exactly: CB_NO_IMAGE', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );

    const blocks = promptBlocks(rig.written);
    assert.deepEqual(blocks, [{ type: 'text', text: 'Say exactly: CB_NO_IMAGE' }]);
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'end_turn');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (c) EMPTY COMMAND + IMAGE PRODUCES NO EMPTY TEXT BLOCK ------------
test('(c) an image-only turn carries the image block and no empty text block', async () => {
  const rig = await createRig();
  try {
    const imagePath = await writePng(rig.sandbox.dir);
    await rig.driver.run(
      rig.appSessionId,
      turn('', rig.sandbox.dir, [{ path: imagePath, mimeType: 'image/png' }]),
      rig.writer,
      createContext(),
    );

    const blocks = promptBlocks(rig.written);
    assert.equal(
      blocksOfType(blocks, 'text').length,
      0,
      'an empty command must not become an empty text block',
    );
    assert.equal(blocksOfType(blocks, 'image').length, 1, 'the image block is the whole prompt');
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'end_turn');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (d) REFUSALS ARE VISIBLE AND SEND NO PROMPT ------------
test('(d) an attachment outside the allowed roots is a visible error and never reaches the prompt', async () => {
  const rig = await createRig();
  const outsideDir = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-image-outside-'));
  try {
    const outsidePath = await writePng(outsideDir, 'secret.png');
    await rig.driver.run(
      rig.appSessionId,
      turn('Read the attached image', rig.sandbox.dir, [
        { path: outsidePath, mimeType: 'image/png' },
      ]),
      rig.writer,
      createContext(),
    );

    assert.equal(promptFrame(rig.written), null, 'a refused attachment must not send a prompt');
    const errors = rig.writer.frames.filter((frame) => frame.kind === 'error');
    assert.equal(errors.length, 1, 'the refusal is visible exactly once');
    assert.equal(errors[0].code, 'CODEBUDDY_IMAGE_PATH_DENIED');
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, null);
  } finally {
    await rig.dispose();
    await rm(outsideDir, { recursive: true, force: true });
  }
});

test('(d2) an unsupported media type is a visible error and never reaches the prompt', async () => {
  const rig = await createRig();
  try {
    const svgPath = path.join(rig.sandbox.dir, 'vector.svg');
    await writeFile(svgPath, '<svg></svg>');
    await rig.driver.run(
      rig.appSessionId,
      turn('Read the attached image', rig.sandbox.dir, [
        { path: svgPath, mimeType: 'image/svg+xml' },
      ]),
      rig.writer,
      createContext(),
    );

    assert.equal(promptFrame(rig.written), null);
    const errors = rig.writer.frames.filter((frame) => frame.kind === 'error');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, 'CODEBUDDY_IMAGE_UNSUPPORTED_TYPE');
  } finally {
    await rig.dispose();
  }
});

test('(d3) an over-limit attachment is a visible error and never reaches the prompt', async () => {
  // A one-byte ceiling is enough: the committed PNG is larger, so the arm does
  // not write ten megabytes to exercise the size guard.
  const rig = await createRig({ maxImageBytes: 1 });
  try {
    const imagePath = await writePng(rig.sandbox.dir);
    await rig.driver.run(
      rig.appSessionId,
      turn('Read the attached image', rig.sandbox.dir, [
        { path: imagePath, mimeType: 'image/png' },
      ]),
      rig.writer,
      createContext(),
    );

    assert.equal(promptFrame(rig.written), null);
    const errors = rig.writer.frames.filter((frame) => frame.kind === 'error');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, 'CODEBUDDY_IMAGE_TOO_LARGE');
  } finally {
    await rig.dispose();
  }
});
