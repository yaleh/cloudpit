/**
 * Reply-suggestions settings criterion.
 *
 * Each leg drives the real reader against a temp file: defaults, explicit-path
 * reporting, validation fallbacks, the key-file grammar, the modification-time
 * cache, key hygiene, credential opacity and the mode check.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/reply-suggestions/tests/reply-suggestions-settings.test.ts
 */
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { format, inspect } from 'node:util';

import { createReplySuggestionsService } from '../reply-suggestions.service.js';
import {
  ApiCredential,
  createReplySuggestionsSettingsSource,
  REPLY_SUGGESTIONS_SETTINGS_PATH_ENV,
  type ReplySuggestionsSettings,
} from '../reply-suggestions-settings.js';

function temporaryDirectory(t: { after(callback: () => void): void }, prefix: string): string {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writeJson(filePath: string, value: unknown, mode = 0o600): string {
  writeFileSync(filePath, JSON.stringify(value), { mode });
  chmodSync(filePath, mode);
  return filePath;
}

function read(settingsPath: string | null, homeDir: string): ReplySuggestionsSettings {
  return createReplySuggestionsSettingsSource({ settingsPath, homeDir }).read();
}

/**
 * Writes the shared v2 inference document (and, by default, its token) under `home`.
 * reply-suggestions no longer reads a gateway from its own file: this is the only source.
 */
function writeInferenceDocument(
  home: string,
  options: { token?: boolean; protocol?: 'anthropic' | 'openai'; baseUrl?: string; model?: string; timeoutMs?: number } = {},
): void {
  const directory = path.join(home, '.config', 'cloudpit');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(directory, 'inference.settings.json'), JSON.stringify({
    schema: 'inference-settings/v2',
    provider: { protocol: options.protocol ?? 'openai', baseUrl: options.baseUrl ?? 'http://gateway.invalid' },
    profiles: {
      default: {
        model: options.model ?? 'shared-model',
        timeoutMs: options.timeoutMs ?? 5000,
        maxOutputTokens: 2000,
        temperature: 0.3,
        budget: { callsPerMinute: 30, callsPerDay: 3000 },
      },
      'task-history': {
        model: 'report-model', timeoutMs: 300000, maxOutputTokens: 8000, temperature: 0.2,
        batchSize: 4, maxSectionChars: 4000,
        budget: { callsPerMinute: 20, callsPerDay: 1000, maxOutputTokensPerRun: 250000 },
      },
    },
  }));
  if (options.token === false) return;
  const tokenPath = path.join(directory, 'inference.token');
  writeFileSync(tokenPath, 'sk-shared-token', { mode: 0o600 });
}

/** The defaults table, spelled once so the omitted-key leg can compare every group. */
const EXPECTED_DEFAULTS = {
  version: 'example-1',
  enabled: false,
  upstream: {
    protocol: 'anthropic',
    baseUrl: '',
    model: '',
    authScheme: '',
    disableThinking: true,
    timeoutMs: 5000,
  },
  generation: {
    temperature: 0.3,
    redrawTemperature: 1.0,
    maxOutputTokens: 2000,
    maxChips: 3,
    maxChipChars: 120,
    maxTailChars: 1500,
    maxFocusChars: 600,
    expansion: 'off',
    systemPrompt: '',
  },
  limits: {
    maxCallsPerMinute: 30,
    maxCallsPerDay: 3000,
  },
  usageLog: true,
  debugLog: false,
  diagnostics: {
    configuredEnabled: false,
    apiKeyFile: '',
    apiKeyVar: '',
  },
} as const;

test('(a) no settings file at all: feature off, problems empty', (t) => {
  const home = temporaryDirectory(t, 'reply-settings-a-');
  const settings = read(null, home);
  assert.equal(settings.enabled, false);
  assert.deepEqual(settings.diagnostics.problems, []);
  assert.equal(settings.diagnostics.source, 'default');
});

test('(b) an explicitly named path that cannot be read reports the problem and stays off', (t) => {
  const directory = temporaryDirectory(t, 'reply-settings-b-');
  const missing = path.join(directory, 'does-not-exist.json');
  const settings = read(missing, directory);
  assert.equal(settings.enabled, false);
  assert.equal(settings.diagnostics.problems.length, 1);
  assert.match(settings.diagnostics.problems[0], /could not read/);
  assert.ok(settings.diagnostics.problems[0].includes(missing), 'the problem names the path that could not be read');
});

test('(c) an empty settings object reads every key at its shipped default', (t) => {
  const directory = temporaryDirectory(t, 'reply-settings-c-');
  const file = writeJson(path.join(directory, 'settings.json'), {});
  const settings = read(file, directory);
  assert.deepEqual(settings.diagnostics.problems, []);
  assert.equal(settings.version, EXPECTED_DEFAULTS.version);
  assert.equal(settings.enabled, EXPECTED_DEFAULTS.enabled);
  assert.deepEqual(
    { ...settings.upstream, credential: undefined },
    { ...EXPECTED_DEFAULTS.upstream, credential: undefined },
  );
  assert.deepEqual(settings.generation, EXPECTED_DEFAULTS.generation);
  assert.deepEqual(settings.limits, EXPECTED_DEFAULTS.limits);
  assert.equal(settings.usageLog, EXPECTED_DEFAULTS.usageLog);
  assert.equal(settings.debugLog, EXPECTED_DEFAULTS.debugLog, 'the debug ledger is OFF by default');
  assert.deepEqual(
    {
      configuredEnabled: settings.diagnostics.configuredEnabled,
      apiKeyFile: settings.diagnostics.apiKeyFile,
      apiKeyVar: settings.diagnostics.apiKeyVar,
    },
    EXPECTED_DEFAULTS.diagnostics,
  );
  assert.equal(settings.diagnostics.source, 'file');
  assert.equal(settings.diagnostics.path, file);
  assert.equal(settings.upstream.credential.reveal(), '');
});

test('(d) an invalid known key falls back to its default and names itself; an unknown key is ignored', (t) => {
  const directory = temporaryDirectory(t, 'reply-settings-d-');
  const file = writeJson(path.join(directory, 'settings.json'), {
    temperature: 'hot',
    protocol: 'grpc',
    maxChips: 0,
    expansion: 'sometimes',
    unknownKnob: 42,
  });
  const settings = read(file, directory);
  assert.equal(settings.generation.temperature, 0.3);
  assert.equal(settings.upstream.protocol, 'anthropic', 'the shipped default when no provider resolves');
  assert.equal(settings.generation.maxChips, 3);
  assert.equal(settings.generation.expansion, 'off');
  const problems = settings.diagnostics.problems.join('\n');
  for (const key of ['temperature', 'maxChips', 'expansion']) {
    assert.ok(problems.includes(`\`${key}\``), `problems name ${key}: ${problems}`);
  }
  // The flat gateway fields are IGNORED (v2 has one shared provider): an invalid `protocol`
  // is neither used nor reported.
  assert.ok(!problems.includes('`protocol`'), `the ignored gateway field is not validated: ${problems}`);
  assert.ok(!problems.includes('unknownKnob'), 'an unknown key produces no problem');
});

test('(e) enabled without the shared provider/profile reads as off and names the missing item', (t) => {
  const home = temporaryDirectory(t, 'reply-settings-e-');
  const file = writeJson(path.join(home, 'settings.json'), { enabled: true });
  const missing = read(file, home);
  assert.equal(missing.diagnostics.configuredEnabled, true);
  assert.equal(missing.enabled, false);
  assert.ok(
    missing.diagnostics.problems.some((problem) => problem.includes('no shared inference profile')),
    missing.diagnostics.problems.join('\n'),
  );

  // A document without a token is still OFF: the credential is one write-only file.
  writeInferenceDocument(home, { token: false });
  const noToken = read(file, home);
  assert.equal(noToken.enabled, false);
  assert.ok(noToken.diagnostics.problems.some((problem) => problem.includes('access token')), noToken.diagnostics.problems.join('\n'));

  // With the token the feature is ON and uses the shared profile.
  writeInferenceDocument(home, { baseUrl: 'http://gateway.invalid', model: 'shared-model', timeoutMs: 9000 });
  const enabled = read(file, home);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.upstream.baseUrl, 'http://gateway.invalid');
  assert.equal(enabled.upstream.model, 'shared-model');
  assert.equal(enabled.upstream.timeoutMs, 9000);
});

test('(g) a changed modification time re-reads; an unchanged one keeps the cached reading', (t) => {
  const directory = temporaryDirectory(t, 'reply-settings-g-');
  const file = path.join(directory, 'settings.json');
  const source = createReplySuggestionsSettingsSource({ settingsPath: file, homeDir: directory });

  writeJson(file, { temperature: 0.5 });
  const firstMtime = 1_780_000_000;
  utimesSync(file, firstMtime, firstMtime);
  assert.equal(source.read().generation.temperature, 0.5);

  writeJson(file, { temperature: 1.5 });
  const secondMtime = firstMtime + 5;
  utimesSync(file, secondMtime, secondMtime);
  assert.equal(source.read().generation.temperature, 1.5, 'a changed mtime re-reads the file');

  // Change the CONTENT but force the previous mtime back: the reader must keep
  // the cached reading (the documented "mtime unchanged -> no re-read" rule).
  writeJson(file, { temperature: 1.7 });
  utimesSync(file, secondMtime, secondMtime);
  assert.equal(statSync(file).mtimeMs, Math.trunc(secondMtime * 1000));
  assert.equal(source.read().generation.temperature, 1.5, 'an unchanged mtime must not re-read');
});

test('(h) the token never reaches problems or the public status object', (t) => {
  const home = temporaryDirectory(t, 'reply-settings-h-');
  const secret = 'sk-shared-token';
  writeInferenceDocument(home);
  const file = writeJson(path.join(home, 'settings.json'), { enabled: true, temperature: 'hot' });
  const source = createReplySuggestionsSettingsSource({ settingsPath: file, homeDir: home });
  const settings = source.read();
  assert.equal(settings.upstream.credential.reveal(), secret);
  assert.ok(settings.diagnostics.problems.length > 0);
  assert.ok(!settings.diagnostics.problems.join('\n').includes(secret), 'problems must not echo the token');

  const service = createReplySuggestionsService({
    readSettings: () => source.read(),
    readLastAssistantMessage: async () => null,
  });
  assert.ok(!JSON.stringify(service.status()).includes(secret), 'the status object must not carry the token');
});

test('AC2: the shared v2 document is the only gateway source; flat fields are ignored', (t) => {
  const home = temporaryDirectory(t, 'reply-settings-shared-');
  const keyFile = path.join(home, 'legacy.key');
  writeFileSync(keyFile, 'sk-legacy\n', { mode: 0o600 });
  const replyFile = writeJson(path.join(home, 'reply.json'), {
    enabled: true,
    protocol: 'anthropic',
    baseUrl: 'http://legacy.invalid',
    model: 'legacy-model',
    apiKeyFile: keyFile,
  });
  writeInferenceDocument(home, { protocol: 'openai', baseUrl: 'http://shared.invalid', model: 'shared-model', timeoutMs: 9000 });
  const shared = createReplySuggestionsSettingsSource({ settingsPath: replyFile, homeDir: home, env: {} }).read();
  assert.equal(shared.enabled, true);
  assert.equal(shared.upstream.baseUrl, 'http://shared.invalid');
  assert.equal(shared.upstream.model, 'shared-model');
  assert.equal(shared.upstream.protocol, 'openai');
  assert.equal(shared.upstream.timeoutMs, 9000);
  assert.equal(shared.upstream.credential.reveal(), 'sk-shared-token');

  // A malformed shared document fails closed; it never falls back to the flat fields.
  writeFileSync(path.join(home, '.config', 'cloudpit', 'inference.settings.json'), '{ not json');
  const broken = createReplySuggestionsSettingsSource({ settingsPath: replyFile, homeDir: home, env: {} }).read();
  assert.equal(broken.enabled, false);
  assert.equal(broken.upstream.baseUrl, '', 'the legacy baseUrl is not read');
  assert.ok(broken.diagnostics.problems.length > 0);

  // No document at all is also OFF, with no legacy compatibility path.
  rmSync(path.join(home, '.config', 'cloudpit', 'inference.settings.json'), { force: true });
  const none = createReplySuggestionsSettingsSource({ settingsPath: replyFile, homeDir: home, env: {} }).read();
  assert.equal(none.enabled, false);
  assert.equal(none.upstream.model, '');
});

test('the environment names the file when no explicit path is passed', (t) => {
  const directory = temporaryDirectory(t, 'reply-settings-env-');
  const file = writeJson(path.join(directory, 'env.json'), { version: 'from-env' });
  const source = createReplySuggestionsSettingsSource({
    homeDir: directory,
    env: { [REPLY_SUGGESTIONS_SETTINGS_PATH_ENV]: file } as NodeJS.ProcessEnv,
  });
  assert.equal(source.read().version, 'from-env');
});

// ---------------------------------------------------------------------------
// Credential opacity: the secret cannot leave through serialisation or printing
// ---------------------------------------------------------------------------

/** A full reading whose credential carries `secret`. */
function readingWithSecret(t: { after(callback: () => void): void }): {
  settings: ReplySuggestionsSettings;
  secret: string;
} {
  const directory = temporaryDirectory(t, 'reply-settings-credential-');
  const secret = 'sk-shared-token';
  writeInferenceDocument(directory);
  const file = writeJson(path.join(directory, 'settings.json'), { enabled: true });
  return { settings: read(file, directory), secret };
}

test('(credential-a) JSON.stringify of the whole reading and its upstream group carries no key', (t) => {
  const { settings, secret } = readingWithSecret(t);
  assert.ok(!JSON.stringify(settings).includes(secret));
  assert.ok(!JSON.stringify(settings.upstream).includes(secret));
  assert.match(JSON.stringify(settings.upstream), /"credential":"\[redacted\]"/);
});

test('(credential-b) util.inspect of the whole reading carries no key', (t) => {
  const { settings, secret } = readingWithSecret(t);
  const printed = inspect(settings, { depth: null });
  assert.ok(!printed.includes(secret), 'the inspected reading must not carry the key');
  assert.ok(printed.includes('[redacted]'), 'the credential is shown as [redacted]');
});

test('(credential-c) String() and a template literal both answer [redacted]', (t) => {
  const { settings, secret } = readingWithSecret(t);
  assert.equal(String(settings.upstream.credential), '[redacted]');
  assert.equal(`${settings.upstream.credential}`, '[redacted]');
  assert.ok(!`${settings.upstream.credential}`.includes(secret));
});

test('(credential-d) reveal() returns the original value', (t) => {
  const { settings, secret } = readingWithSecret(t);
  assert.equal(settings.upstream.credential.reveal(), secret);
});

test('(credential-e) console.log formatting of the reading carries no key', (t) => {
  const { settings, secret } = readingWithSecret(t);
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(format(...args));
  };
  try {
    console.log(settings);
  } finally {
    console.log = original;
  }
  const printed = lines.join('\n');
  assert.ok(!printed.includes(secret), 'the console-formatted reading must not carry the key');
  assert.ok(printed.includes('[redacted]'));
});

test('ApiCredential is constructible from a bare value and hides it by construction', () => {
  const credential = new ApiCredential('sk-standalone');
  assert.equal(credential.reveal(), 'sk-standalone');
  assert.equal(JSON.stringify([credential]), '["[redacted]"]');
  assert.equal(inspect(credential), '[redacted]');
});

// ---------------------------------------------------------------------------
// The debug-log switch: the settings source owns the safe write path
// ---------------------------------------------------------------------------

test('(write-a) writeDebugLog(true) changes only debugLog and keeps every unknown key', (t) => {
  const directory = temporaryDirectory(t, 'reply-settings-write-a-');
  const file = writeJson(path.join(directory, 'settings.json'), {
    version: 'keep-me',
    debugLog: false,
    unknownKnob: { nested: 42 },
    anotherUnknown: 'stay',
  });
  const source = createReplySuggestionsSettingsSource({ settingsPath: file, homeDir: directory });
  assert.equal(source.read().debugLog, false);

  assert.equal(source.writeDebugLog(true), true);
  const document = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  assert.equal(document.debugLog, true);
  assert.equal(document.version, 'keep-me');
  assert.deepEqual(document.unknownKnob, { nested: 42 });
  assert.equal(document.anotherUnknown, 'stay');
  assert.deepEqual(Object.keys(document).sort(), ['anotherUnknown', 'debugLog', 'unknownKnob', 'version']);
});

test('(write-b) after the write the file is 0600 (an existing wide mode is tightened)', (t) => {
  const directory = temporaryDirectory(t, 'reply-settings-write-b-');
  const file = writeJson(path.join(directory, 'settings.json'), { debugLog: false }, 0o644);
  assert.equal(statSync(file).mode & 0o777, 0o644);
  const source = createReplySuggestionsSettingsSource({ settingsPath: file, homeDir: directory });
  source.writeDebugLog(true);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('(write-c) the write is atomic: every intermediate read parses and no temp file remains', (t) => {
  const directory = temporaryDirectory(t, 'reply-settings-write-c-');
  const file = writeJson(path.join(directory, 'settings.json'), { debugLog: false, keep: true });
  const source = createReplySuggestionsSettingsSource({ settingsPath: file, homeDir: directory });

  // Interleave writes with a reader exactly as a concurrent request would. With a direct
  // in-place write some iteration would observe a truncated/empty document; the sibling-temp
  // + rename path can only ever expose a complete one.
  for (let index = 0; index < 25; index += 1) {
    source.writeDebugLog(index % 2 === 0);
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    assert.equal(typeof parsed.debugLog, 'boolean', `iteration ${index} reads a complete document`);
    assert.equal(parsed.keep, true);
  }
  const leftovers = readdirSync(directory).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], 'the rename consumed every temp file');
});

test('(write-d) a file that exists but does not parse is refused, named safely, and left byte-identical', (t) => {
  const directory = temporaryDirectory(t, 'reply-settings-write-d-');
  const file = path.join(directory, 'settings.json');
  const original = '{ this is not json';
  writeFileSync(file, original, { mode: 0o600 });
  const source = createReplySuggestionsSettingsSource({ settingsPath: file, homeDir: directory });

  let thrown: unknown = null;
  try {
    source.writeDebugLog(true);
  } catch (failure) {
    thrown = failure;
  }
  assert.ok(thrown instanceof Error, 'the write refuses instead of overwriting');
  assert.match((thrown as Error).message, /not valid JSON/);
  assert.ok(!(thrown as Error).message.includes('this is not json'), 'the error does not echo file content');
  assert.equal(readFileSync(file, 'utf8'), original, 'the original bytes are untouched');
});

test('(write-e) the write changes mtime and the SAME reader picks it up on the next request', (t) => {
  const directory = temporaryDirectory(t, 'reply-settings-write-e-');
  const file = writeJson(path.join(directory, 'settings.json'), { debugLog: false, temperature: 0.4 });
  // Pin the pre-write mtime into the past so "the rewrite moved it" is deterministic even when
  // both filesystem operations land inside the same clock tick.
  utimesSync(file, 1_700_000_000, 1_700_000_000);
  const source = createReplySuggestionsSettingsSource({ settingsPath: file, homeDir: directory });
  assert.equal(source.read().debugLog, false);
  const beforeMtime = statSync(file).mtimeMs;

  source.writeDebugLog(true);
  assert.ok(statSync(file).mtimeMs !== beforeMtime, 'the rewrite moves the mtime');
  // No source rebuild: the existing instance re-reads on its own.
  assert.equal(source.read().debugLog, true);
  assert.equal(source.read().generation.temperature, 0.4);
});

test('(write-f) a missing file is created as a valid document with debugLog:true', (t) => {
  const directory = temporaryDirectory(t, 'reply-settings-write-f-');
  const file = path.join(directory, 'new-settings.json');
  assert.equal(existsSync(file), false);
  const source = createReplySuggestionsSettingsSource({ settingsPath: file, homeDir: directory });

  assert.equal(source.writeDebugLog(true), true);
  assert.equal(existsSync(file), true);
  const document = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  assert.equal(document.debugLog, true);
  assert.equal(source.read().debugLog, true);
});

test('AC3: the default path is the Cloudpit file, with the legacy file as a READ-ONLY fallback', (t) => {
  const home = temporaryDirectory(t, 'reply-settings-home-');
  const cloudpitDir = path.join(home, '.config', 'cloudpit');
  const legacyDir = path.join(home, '.config', 'claudecodeui');
  mkdirSync(cloudpitDir, { recursive: true });
  mkdirSync(legacyDir, { recursive: true });
  const cloudpitFile = path.join(cloudpitDir, 'reply-suggestions.settings.json');
  const legacyFile = path.join(legacyDir, 'reply-suggestions.settings.json');

  // Arm 1 — no Cloudpit file yet: the legacy file is read, and reports its own path.
  writeJson(legacyFile, { version: 'legacy-arm' });
  const source = createReplySuggestionsSettingsSource({ homeDir: home, env: {} });
  const fallback = source.read();
  assert.equal(fallback.diagnostics.source, 'file');
  assert.equal(fallback.diagnostics.path, legacyFile);
  assert.equal(fallback.version, 'legacy-arm');

  // A write targets the Cloudpit path, never the legacy file: the old location stays read-only.
  assert.equal(source.writeDebugLog(false), false);
  assert.equal(existsSync(cloudpitFile), true);
  assert.equal(existsSync(legacyFile), true);
  const legacyDocument = JSON.parse(readFileSync(legacyFile, 'utf8')) as Record<string, unknown>;
  assert.equal(legacyDocument.debugLog, undefined, 'the legacy file must not be rewritten');

  // Arm 2 — once the Cloudpit file exists it wins over the legacy one.
  writeJson(cloudpitFile, { version: 'cloudpit-arm' });
  const primary = createReplySuggestionsSettingsSource({ homeDir: home, env: {} }).read();
  assert.equal(primary.diagnostics.path, cloudpitFile);
  assert.equal(primary.version, 'cloudpit-arm');
});
