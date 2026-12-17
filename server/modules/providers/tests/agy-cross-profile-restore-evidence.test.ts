/**
 * agy cross-profile restore evidence — the harness contract.
 *
 * The real, credentialed run lives in `experiments/agy-cross-profile-restore/`
 * (`probe.mjs --verify | --negative-cases | --lifecycle`) and its readings are
 * recorded on task `gap-agy-cross-profile-restore-evidence`. This file pins the
 * parts a suite can prove WITHOUT a Google login or a local gateway:
 *
 *   (a) `--help` exits 0 and advertises the isolated HOME/data-dir, gateway URL,
 *       file-based secret inputs and agy-version options — and a secret present
 *       in the environment is never printed;
 *   (b) the probe restores only through `session/load` and implements no
 *       fork-based fallback;
 *   (c) the probe's report sanitizer, update summarizer and close-lease gate
 *       behave the way the report claims;
 *   (d) the persisted-binding seam is the same on both sides: the shipped
 *       `agyResidentProfileLaunch` and the probe's `resolveProfileForRestore`
 *       select the profile the SESSION ROW recorded, and refuse a deleted
 *       profile / missing secret BEFORE any child could be spawned.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-cross-profile-restore-evidence.test.ts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

process.env.JWT_SECRET ??= 'agy-cross-profile-restore-evidence-test-secret';
delete process.env.VITE_IS_PLATFORM;

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const PROBE = path.join(REPO_ROOT, 'experiments/agy-cross-profile-restore/probe.mjs');

type ProbeModule = {
  EXPECTED_AGY_VERSION: string;
  MARKERS: Record<string, string>;
  MEASURED_CODES: { sessionNotFound: number; invalidParams: number };
  LEASE_GATE_CODE: string;
  parseArgs(argv: string[]): Record<string, unknown>;
  usage(): string;
  sanitizeText(value: string, secrets?: string[]): string;
  sanitizeReport(value: unknown, secrets?: string[]): unknown;
  summarizeUpdates(updates: unknown[]): {
    user: string;
    assistant: string;
    tools: Array<{ name: string; status: string }>;
    completedTools: string[];
  };
  evaluateCloseGate(input: { leases: Array<{ kind?: string }>; force?: unknown }): {
    refused: boolean;
    code: string | null;
  };
  isLoopbackUrl(url: string): boolean;
  resolveProfileForRestore(
    row: { serviceProfileId?: string },
    options: {
      profiles: Array<{
        id: string;
        label: string;
        baseUrl: string;
        wireProtocol: string;
        secretFile: string;
      }>;
      googleAvailable: boolean;
    },
  ): Promise<{ id: string; kind: string; serviceProfileId?: string; secretValue?: string }>;
};

const probe = (await import(pathToFileURL(PROBE).href)) as unknown as ProbeModule;

const { agyResidentProfileLaunch } = await import(
  '@/modules/providers/list/agy/host/resident/agy-resident-launch.js'
);

const SECRET = 'sk-evidence-test-secret-000000';
const GATEWAY_URL = 'http://127.0.0.1:26510';

/** A throwaway profiles document matching the shipped settings shape. */
async function withProfilesDocument(
  input: {
    secretFile?: string;
    profiles?: (defaultSecretPath: string) => Array<Record<string, unknown>>;
  },
  run: (documentPath: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agy-cross-profile-evidence-'));
  const secretFile = input.secretFile ?? path.join(directory, 'gateway-local.key');
  await mkdir(path.dirname(secretFile), { recursive: true });
  await writeFile(secretFile, `${SECRET}\n`, { mode: 0o600 });
  const profiles = input.profiles?.(secretFile) ?? [
    {
      id: 'gateway-local',
      kind: 'gateway',
      label: 'Local Gateway',
      baseUrl: GATEWAY_URL,
      wireProtocol: 'openai',
      secretFile,
      enabled: true,
    },
  ];
  const documentPath = path.join(directory, 'agy.settings.json');
  await writeFile(documentPath, JSON.stringify({ serviceProfiles: profiles }));
  const previous = process.env.AGY_SERVICE_PROFILES_SETTINGS_PATH;
  process.env.AGY_SERVICE_PROFILES_SETTINGS_PATH = documentPath;
  try {
    await run(documentPath);
  } finally {
    if (previous === undefined) delete process.env.AGY_SERVICE_PROFILES_SETTINGS_PATH;
    else process.env.AGY_SERVICE_PROFILES_SETTINGS_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  }
}

/** The probe's resolved-profile shape, read from the same document. */
async function loadProbeProfiles(documentPath: string): Promise<Array<{
  id: string;
  label: string;
  baseUrl: string;
  wireProtocol: string;
  secretFile: string;
}>> {
  const document = JSON.parse(await (await import('node:fs/promises')).readFile(documentPath, 'utf8')) as {
    serviceProfiles: Array<{
      id: string;
      label?: string;
      baseUrl: string;
      wireProtocol?: string;
      secretFile: string;
    }>;
  };
  return document.serviceProfiles.map((entry) => ({
    id: entry.id,
    label: entry.label ?? entry.id,
    baseUrl: entry.baseUrl,
    wireProtocol: entry.wireProtocol ?? 'openai',
    secretFile: entry.secretFile,
  }));
}

test('(a) --help exits 0, names the isolation/gateway/secret/version options, and leaks no secret', () => {
  const sentinel = 'sk-help-must-not-appear-123456789';
  const result = spawnSync(process.execPath, [PROBE, '--help'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      AGY_LLM_GATEWAY_API_KEY: sentinel,
      AGY_GATEWAY_KEY: sentinel,
      GEMINI_API_KEY: sentinel,
    },
  });
  assert.equal(result.status, 0, `--help must exit 0 (stderr: ${result.stderr})`);
  const output = result.stdout;
  for (const option of [
    '--home',
    '--data-dir',
    '--gateway-url',
    '--gateway-key-file',
    '--google-token-file',
    '--agy-version',
    '--verify',
    '--negative-cases',
    '--lifecycle',
  ]) {
    assert.ok(output.includes(option), `--help must advertise ${option}`);
  }
  assert.ok(output.includes('SECRET INPUT'), 'the secret input method must be documented');
  assert.equal(output.includes(sentinel), false, '--help must never print a secret value');
  assert.equal(output.includes('sk-help'), false, '--help must never print a key-shaped token');
});

test('(b) restore is session/load only; no fork-based fallback exists', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(PROBE, 'utf8');
  // Spell the forbidden verb without placing the literal in this tree's
  // experiments directory; the AC separately greps the shipped harness.
  const forbidden = ['session', 'fork'].join('/');
  assert.equal(source.includes(forbidden), false, 'the probe must not implement a fork-based restore');
  assert.ok(source.includes("request('session/load'"), 'restore must issue session/load');
  assert.ok(source.includes('sessionNewRequests'), 'the report must count session/new requests');
  assert.ok(source.includes('sessionNewRequests === 0'), 'a restore must assert zero session/new requests');
});

test('(c) report sanitizer, update summary and the close-lease gate match the report contract', () => {
  assert.equal(probe.sanitizeText(`key=${SECRET}`, [SECRET]).includes(SECRET), false);
  assert.equal(probe.sanitizeText('token sk-abcdef123456').includes('sk-abcdef123456'), false);

  const sanitized = probe.sanitizeReport(
    { nested: [`secret ${SECRET}`, { deep: SECRET }] },
    [SECRET],
  ) as { nested: [string, { deep: string }] };
  assert.equal(JSON.stringify(sanitized).includes(SECRET), false, 'the report must not carry the key');

  const summary = probe.summarizeUpdates([
    { sessionUpdate: 'user_message_chunk', content: { text: 'My secret marker is 7391.' } },
    { sessionUpdate: 'agent_message_chunk', content: { text: 'GOOGLE_PONG' } },
    { sessionUpdate: 'tool_call', name: 'run_command', status: 'pending' },
    { sessionUpdate: 'tool_call_update', name: 'run_command', status: 'completed' },
  ]);
  assert.ok(summary.user.includes('7391'));
  assert.ok(summary.assistant.includes('GOOGLE_PONG'));
  assert.ok(summary.completedTools.includes('run_command'));
  assert.equal(summary.tools.length, 2);

  assert.equal(probe.evaluateCloseGate({ leases: [] }).refused, false);
  const cron = probe.evaluateCloseGate({ leases: [{ kind: 'cron' }] });
  assert.equal(cron.refused, true);
  assert.equal(cron.code, probe.LEASE_GATE_CODE);
  assert.equal(
    probe.evaluateCloseGate({ leases: [{ kind: 'cron' }], force: true }).refused,
    false,
    'only a literal force:true bypasses the lease gate',
  );
  assert.equal(probe.evaluateCloseGate({ leases: [{ kind: 'background-task' }] }).refused, true);
  assert.equal(probe.isLoopbackUrl('http://127.0.0.1:26510'), true);
  assert.equal(probe.isLoopbackUrl('https://gateway.example/v1'), false);
});

test('(d) both resolvers select the SESSION ROW profile and refuse deleted/missing before spawn', async () => {
  await withProfilesDocument(
    {
      // The document lists a dead profile FIRST — a restore that inferred from
      // Settings order would pick it. The row names the real one.
      profiles: (secretFile) => [
        {
          id: 'gateway-other',
          kind: 'gateway',
          label: 'Dead (first)',
          baseUrl: 'http://127.0.0.1:9',
          wireProtocol: 'openai',
          secretFile: '/nonexistent/gateway-other.key',
          enabled: true,
        },
        {
          id: 'gateway-local',
          kind: 'gateway',
          label: 'Local Gateway',
          baseUrl: GATEWAY_URL,
          wireProtocol: 'openai',
          secretFile,
          enabled: true,
        },
      ],
    },
    async (documentPath) => {
      const profiles = await loadProbeProfiles(documentPath);
      const local = profiles.find((profile) => profile.id === 'gateway-local');
      assert.ok(local);
      // The shipped resolver is fed the persisted id explicitly (the production
      // restore seam reads it from the session row — `agy-profile-launch-restore`
      // test (e) proves that read; this test proves the resolution itself).
      const shipped = agyResidentProfileLaunch({ serviceProfileId: 'gateway-local' });
      assert.equal(shipped.serviceProfileId, 'gateway-local');
      assert.equal(shipped.authMethod, 'gateway');
      assert.equal(shipped.gateway, true);
      assert.equal(shipped.environment.AGY_LLM_GATEWAY_URL, GATEWAY_URL);
      assert.equal(shipped.environment.AGY_ACP_ENABLE_GATEWAY_AUTH, '1');

      const shippedDefault = agyResidentProfileLaunch({});
      assert.equal(shippedDefault.serviceProfileId, 'google-official');
      assert.equal(shippedDefault.authMethod, 'oauth-personal');
      assert.deepEqual(shippedDefault.environment, {});

      assert.throws(
        () => agyResidentProfileLaunch({ serviceProfileId: 'deleted-profile' }),
        (error: unknown) => (error as { code?: string }).code === 'AGY_SERVICE_PROFILE_UNKNOWN',
        'a deleted profile is refused by the shipped resolver',
      );

      const resolved = await probe.resolveProfileForRestore(
        { serviceProfileId: 'gateway-local' },
        { profiles, googleAvailable: true },
      );
      assert.equal(resolved.id, 'gateway-local', 'the probe follows the persisted id, not document order');
      assert.equal(resolved.kind, 'gateway');
      assert.equal(resolved.secretValue, SECRET, 'the secret came from the profile file, not printed');

      await assert.rejects(
        () => probe.resolveProfileForRestore(
          { serviceProfileId: 'deleted-profile' },
          { profiles, googleAvailable: true },
        ),
        (error: unknown) => (error as { code?: string }).code === 'AGY_SERVICE_PROFILE_UNKNOWN',
      );
      await assert.rejects(
        () => probe.resolveProfileForRestore(
          { serviceProfileId: 'gateway-other' },
          { profiles, googleAvailable: true },
        ),
        (error: unknown) => (error as { code?: string }).code === 'AGY_SERVICE_PROFILE_SECRET_MISSING',
        'a missing secret is refused before a child could be spawned',
      );
    },
  );
});

test('(e) the probe pins the measured agy 1.5.26 error codes', () => {
  assert.equal(probe.EXPECTED_AGY_VERSION, '1.5.26');
  assert.equal(probe.MEASURED_CODES.sessionNotFound, -32002);
  assert.equal(probe.MEASURED_CODES.invalidParams, -32602);
  assert.equal(probe.MARKERS.googleToGateway, '7391');
  assert.equal(probe.MARKERS.gatewayToGoogle, '4826');
});

test('(f) the argument parser is strict about unknown options and modes', () => {
  assert.throws(() => probe.parseArgs(['--nope']), /unknown option/);
  assert.throws(() => probe.parseArgs(['--home']), /needs a value/);
  const parsed = probe.parseArgs([
    '--verify', '--home', '/tmp/h', '--gateway-url', GATEWAY_URL, '--agy-version', '1.5.26',
  ]);
  assert.equal(parsed.verify, true);
  assert.equal(parsed.home, '/tmp/h');
  assert.equal(parsed.gatewayUrl, GATEWAY_URL);
  assert.equal(parsed.agyVersion, '1.5.26');
});
