import assert from 'node:assert/strict';
import test from 'node:test';

import { expectationFailures } from './ui-scenario.mjs';

const validReading = {
  residentAddress: {
    displayed: 'conversation-id',
    bindingAddress: 'conversation-id',
    matchesBinding: true,
    clipboard: 'conversation-id',
    copyLabel: 'Copied — agy send_message address',
  },
};

test('resident-address expectations observe the rendered value, host binding, and clipboard', () => {
  assert.deepEqual(expectationFailures({
    residentAddressPresent: true,
    residentAddressMatchesBinding: true,
    residentClipboardMatchesAddress: true,
    residentCopyLabelIncludes: 'send_message',
  }, validReading), []);
});

test('resident-address expectations reject empty, mismatched, and copied-other values', () => {
  const reading = {
    residentAddress: {
      displayed: '',
      bindingAddress: 'conversation-id',
      matchesBinding: false,
      clipboard: 'wrong-id',
      copyLabel: 'Copied',
    },
  };
  assert.deepEqual(expectationFailures({
    residentAddressPresent: true,
    residentAddressMatchesBinding: true,
    residentClipboardMatchesAddress: true,
    residentCopyLabelIncludes: 'send_message',
  }, reading), [
    'residentAddressPresent: expected true, read false',
    'residentAddressMatchesBinding: expected true, read false',
    'residentClipboardMatchesAddress: expected true, read false',
    'residentCopyLabelIncludes: expected "send_message", read "Copied"',
  ]);
});

test('an unknown resident-address expectation fails closed', () => {
  assert.deepEqual(
    expectationFailures({ residentClipboardMatchesAdress: true }, validReading),
    ['residentClipboardMatchesAdress: unsupported expectation key (a scenario typo must not pass silently)'],
  );
});

/**
 * The new-session provider-picker expectations.
 *
 * They read the picker's own `providerGroups` / `providerGroupModels` / `selected*` fields. The
 * negative arm is the load-bearing one: a picker that drew the CodeBuddy GROUP but supplied no
 * model (the pre-M6 state) must fail, so "the page opened" cannot stand in for "the catalog has a
 * real row".
 */
test('provider-picker expectations read the drawn groups, models, and selection', () => {
  const reading = {
    providerGroups: ['claude', 'codebuddy'],
    providerGroupModels: { claude: ['default'], codebuddy: ['hy4std', 'glm-5.4'] },
    selectedProvider: 'codebuddy',
    selectedModel: 'hy4std',
  };
  assert.deepEqual(expectationFailures({
    providerGroupsIncludes: 'codebuddy',
    providerGroupModelIncludes: { provider: 'codebuddy', model: 'hy4std' },
    providerGroupModelCountAtLeast: { provider: 'codebuddy', count: 1 },
    selectedProviderIs: 'codebuddy',
    selectedModelIs: 'hy4std',
  }, reading), []);
});

test('provider-picker expectations fail a visible-but-empty group and a stale selection', () => {
  const reading = {
    providerGroups: ['claude', 'codebuddy'],
    providerGroupModels: { claude: ['default'], codebuddy: [] },
    selectedProvider: 'claude',
    selectedModel: 'default',
  };
  assert.deepEqual(expectationFailures({
    providerGroupsIncludes: 'codebuddy',
    providerGroupModelIncludes: { provider: 'codebuddy', model: 'hy4std' },
    providerGroupModelCountAtLeast: { provider: 'codebuddy', count: 1 },
    selectedProviderIs: 'codebuddy',
    selectedModelIs: 'hy4std',
  }, reading), [
    'providerGroupModelIncludes: expected {"provider":"codebuddy","model":"hy4std"}, read []',
    'providerGroupModelCountAtLeast: expected {"provider":"codebuddy","count":1}, read 0',
    'selectedProviderIs: expected "codebuddy", read "claude"',
    'selectedModelIs: expected "hy4std", read "default"',
  ]);
});
