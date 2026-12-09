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
import { test } from 'vitest';

import {
  PROVIDER_DESCRIPTORS,
  PROVIDER_ORDER,
  resolveProviderDescriptor,
  type ProviderDescriptor,
} from '@/shared/constants';
import type { LLMProvider } from '@/shared/types';

const AGY_LOGIN_COMMAND = 'agy acp --login';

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
