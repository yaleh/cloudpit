/**
 * agy — the frontend provider descriptor.
 *
 * The descriptor table is what the login dialog reads: `ProviderLoginModal`
 * copies `loginCommand` verbatim into the command it offers. agy's row used to
 * name `agy install`, which only rewrites PATH/shell settings and never
 * authenticates. The login flow is the ACP terminal auth, measured against
 * `agy acp --help` ("Log in with Google interactively, then exit").
 *
 * These cases pin the table the UI reads, not a copy of the string in a
 * fixture: the value is read through the same exports the modal uses.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { test } from 'vitest';

import {
  PROVIDER_DESCRIPTORS,
  PROVIDER_ORDER,
  resolveProviderDescriptor,
  type ProviderDescriptor,
} from '@/shared/constants';
import type { LLMProvider } from '@/shared/types';

const AGY_LOGIN_COMMAND = 'agy acp --login';

/**
 * The reasons the codebuddy row states for its unsupported capabilities, pinned
 * verbatim: a reworded note is a behaviour change (the menu copy the user reads)
 * and must red this criterion rather than pass as a comment-only edit.
 */
const CODEBUDDY_NOTES = {
  supportsEffort:
    'Not supported: CodeBuddy accepts a reasoning-effort setting, but no reproducible reasoning-token change was measured (2026-12-11).',
  supportsSessionForking:
    'Not supported: CodeBuddy ACP answers session/fork with -32601 (method not found); session/resume reopens the same conversation, not a copy.',
  supportsCustomModels:
    "Not supported: CodeBuddy's catalog is its own runtime list; set_model echoes any id, but no endpoint registers a custom model.",
};

/**
 * Reads the codebuddy row of the backend capability matrix and returns the
 * `supports*` fields it measures as false.
 *
 * The descriptor is display data, so the criterion that keeps it honest has to
 * read BOTH ends: this list comes from the server file the matrix is authored
 * in, not from a second copy in the test.
 */
const readCodebuddyFalseCapabilities = (): string[] => {
  const source = readFileSync(
    path.join(process.cwd(), 'server/modules/providers/services/provider-capabilities.service.ts'),
    'utf8',
  );
  const start = source.indexOf('\n  codebuddy: {');
  const end = source.indexOf('\n  dsh: {', start + 1);
  assert.ok(start >= 0 && end > start, 'the capability matrix must carry a codebuddy row before dsh');
  const block = source.slice(start, end);
  return [...block.matchAll(/^\s*(supports[A-Z]\w*):\s*(true|false),/gm)]
    .filter((match) => match[2] === 'false')
    .map((match) => match[1])
    .sort();
};

test('(a) agy logs in through agy acp --login', () => {
  const descriptor = PROVIDER_DESCRIPTORS.agy;

  assert.equal(descriptor.loginCommand, AGY_LOGIN_COMMAND);
  assert.equal(
    descriptor.loginCommand.split(/\s+/)[0],
    'agy',
    'the login action must invoke the provider CLI the descriptor itself names',
  );
  assert.equal(descriptor.loginTitle, 'Antigravity CLI Login');
});

test('(b) the resolver returns the same row the table declares', () => {
  const resolved = resolveProviderDescriptor('agy');

  assert.ok(resolved, 'agy must resolve to a descriptor');
  assert.equal(resolved, PROVIDER_DESCRIPTORS.agy, 'there is one agy row, not a second copy');
  assert.equal(resolved.loginCommand, AGY_LOGIN_COMMAND);
});

test('(c) every selectable provider has a usable login descriptor', () => {
  const rows: Array<[LLMProvider, ProviderDescriptor]> = PROVIDER_ORDER.map((provider) => [
    provider,
    PROVIDER_DESCRIPTORS[provider],
  ]);

  for (const [provider, descriptor] of rows) {
    assert.equal(
      resolveProviderDescriptor(provider),
      descriptor,
      `${provider} must resolve to its own table row`,
    );
    assert.equal(
      descriptor.loginCommand,
      descriptor.loginCommand.trim(),
      `${provider} loginCommand must not carry surrounding whitespace`,
    );
    assert.notEqual(descriptor.loginCommand, '', `${provider} must offer a login command`);
    assert.notEqual(descriptor.loginTitle, '', `${provider} must title its login dialog`);
  }
});

test('(d) codebuddy states a reason for exactly the capabilities the matrix measures false', () => {
  const descriptor = PROVIDER_DESCRIPTORS.codebuddy;

  assert.deepEqual(
    descriptor.unsupportedCapabilityNotes,
    CODEBUDDY_NOTES,
    'each false capability must keep its exact user-facing reason',
  );
  assert.deepEqual(
    Object.keys(CODEBUDDY_NOTES).sort(),
    readCodebuddyFalseCapabilities(),
    'one note per false `supports*` matrix field, no more and no fewer',
  );
  assert.equal(
    descriptor.supportsCustomModels,
    false,
    'the descriptor boolean and its note must agree that custom models are unsupported',
  );
});
