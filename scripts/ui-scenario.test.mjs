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
