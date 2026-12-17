/**
 * The v2 token store and document bytes (THSR-010 AC4).
 *
 * The token is WRITE-ONLY: `writeInferenceToken` replaces the fixed `0600` file inside a
 * `0700` directory, `readInferenceTokenSet` answers only a boolean, and neither the reading
 * nor a validation error ever carries the value or a path. A blank value is never written
 * by the service (the settings criterion owns that leg); this criterion pins the byte-level
 * guarantees the service composes.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { InferenceSettingsReader } from '@/modules/llm-gateway/index.js';
import {
  readInferenceToken,
  readInferenceTokenSet,
  resolveInferenceSettingsPaths,
  serializeInferenceDocument,
  writeInferenceDocumentAtomically,
  writeInferenceToken,
} from '@/modules/llm-gateway/inference-settings.secrets.js';

const SECRET = 'token-must-never-be-echoed';

function tempHome(t: { after: (fn: () => void) => void }): string {
  const home = mkdtempSync(path.join(os.tmpdir(), 'inference-token-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function documentText(): string {
  return JSON.stringify({
    schema: 'inference-settings/v2',
    provider: { protocol: 'anthropic', baseUrl: 'http://gateway.invalid' },
    profiles: {
      default: { model: 'm', timeoutMs: 5000, maxOutputTokens: 2000, temperature: 0.3, budget: { callsPerMinute: 30, callsPerDay: 3000 } },
      'task-history': {
        model: 'm', timeoutMs: 300000, maxOutputTokens: 8000, temperature: 0.2, batchSize: 4, maxSectionChars: 4000,
        budget: { callsPerMinute: 20, callsPerDay: 1000, maxOutputTokensPerRun: 250000 },
      },
    },
  });
}

test('a non-blank token is written 0600 inside a 0700 directory and reads back only as state', (t) => {
  const home = tempHome(t);
  const paths = resolveInferenceSettingsPaths({ homeDir: home, env: {} });
  assert.equal(paths.tokenPath, path.join(home, '.config', 'cloudpit', 'inference.token'));

  writeInferenceToken(paths.tokenPath, `  ${SECRET}  `);
  assert.equal(statSync(paths.tokenPath).mode & 0o777, 0o600);
  assert.equal(statSync(path.dirname(paths.tokenPath)).mode & 0o777, 0o700);
  assert.equal(readFileSync(paths.tokenPath, 'utf8'), SECRET, 'the value is trimmed, not quoted or wrapped');
  assert.equal(readInferenceToken(paths.tokenPath), SECRET);
  assert.equal(readInferenceTokenSet(paths.tokenPath), true);
});

test('an absent or blank token reads as the empty state, never as a value', (t) => {
  const home = tempHome(t);
  const tokenPath = path.join(home, 'inference.token');
  assert.equal(readInferenceToken(tokenPath), '');
  assert.equal(readInferenceTokenSet(tokenPath), false);
  writeFileSync(tokenPath, '   \n', { mode: 0o600 });
  assert.equal(readInferenceToken(tokenPath), '');
  assert.equal(readInferenceTokenSet(tokenPath), false);
});

test('a rewrite tightens a wide-mode token file back to 0600', (t) => {
  const home = tempHome(t);
  const tokenPath = path.join(home, '.config', 'cloudpit', 'inference.token');
  mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
  writeFileSync(tokenPath, 'old', { mode: 0o644 });
  assert.notEqual(statSync(tokenPath).mode & 0o077, 0);
  writeInferenceToken(tokenPath, SECRET);
  assert.equal(statSync(tokenPath).mode & 0o777, 0o600);
  assert.equal(readFileSync(tokenPath, 'utf8'), SECRET);
});

test('the document is written 0600 with no temp sibling and no token in it', (t) => {
  const home = tempHome(t);
  const settingsPath = path.join(home, '.config', 'cloudpit', 'inference.settings.json');
  writeInferenceDocumentAtomically(settingsPath, serializeInferenceDocument(JSON.parse(documentText())));
  assert.equal(statSync(settingsPath).mode & 0o777, 0o600);
  assert.equal(statSync(path.dirname(settingsPath)).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(path.dirname(settingsPath)).filter((name) => name.includes('.tmp')), []);
  assert.equal(readFileSync(settingsPath, 'utf8').includes(SECRET), false);
});

test('a reading exposes only tokenSet; the value never enters it and a missing token is typed', (t) => {
  const home = tempHome(t);
  const settingsPath = path.join(home, '.config', 'cloudpit', 'inference.settings.json');
  writeInferenceDocumentAtomically(settingsPath, serializeInferenceDocument(JSON.parse(documentText())));
  const reader = new InferenceSettingsReader({ homeDir: home, settingsPath, env: {} });

  assert.match(reader.readSettings().revision, /^[0-9a-f]{64}$/);
  assert.equal(reader.readSettings().tokenSet, false);
  assert.equal(JSON.stringify(reader.readSettings()).includes('inference.token'), false);
  assert.throws(() => reader.resolve('default'), (error: unknown) => {
    const typed = error as { code?: string; message?: string };
    assert.equal(typed.code, 'profile-unconfigured');
    assert.equal((typed.message ?? '').includes('inference.token'), false, 'the refusal names no path');
    assert.equal((typed.message ?? '').includes(home), false);
    return true;
  });

  writeInferenceToken(path.join(home, '.config', 'cloudpit', 'inference.token'), SECRET);
  assert.equal(reader.readSettings().tokenSet, true);
  assert.equal(JSON.stringify(reader.readSettings()).includes(SECRET), false);
  assert.equal(reader.resolve('default').model, 'm');
});

test('an explicitly named token path is honoured (the criterion seam)', (t) => {
  const home = tempHome(t);
  const tokenPath = path.join(home, 'named.token');
  const paths = resolveInferenceSettingsPaths({ homeDir: home, env: {}, tokenPath });
  assert.equal(paths.tokenPath, tokenPath);
  assert.equal(existsSync(tokenPath), false);
});
