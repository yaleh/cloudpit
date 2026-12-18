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
 * The new-session ready sentence's expectations.
 *
 * The negative arm is the load-bearing one: the defect these keys exist for is a template that
 * declared `{{provider}}` while no call site supplied it, which i18next (`escapeValue: false`)
 * renders verbatim. The `{{provider}}` fixture below is that exact sentence, so the run cannot
 * pass on a page that merely drew a paragraph in the right place.
 */
test('ready-prompt expectations read the rendered sentence and demand no placeholder', () => {
  const interpolated = {
    readyPrompt: {
      present: true,
      text: 'Ready to use Antigravity with v4.1flash. Start typing your message below.',
    },
  };
  assert.deepEqual(expectationFailures({
    readyPromptPresent: true,
    readyPromptIncludes: ['Antigravity', 'v4.1flash'],
    readyPromptLeavesNoPlaceholder: true,
  }, interpolated), []);
});

test('ready-prompt expectations fail a sentence that kept its placeholder or named nothing', () => {
  // The shipped defect, verbatim: the provider variable was never supplied.
  const broken = {
    readyPrompt: { present: true, text: 'Ready to use {{provider}} with v4.1flash. Start typing your message below.' },
  };
  assert.deepEqual(expectationFailures({
    readyPromptPresent: true,
    readyPromptIncludes: ['Antigravity', 'v4.1flash'],
    readyPromptLeavesNoPlaceholder: true,
  }, broken), [
    'readyPromptIncludes: expected ["Antigravity","v4.1flash"], read "Ready to use {{provider}} with v4.1flash. Start typing your message below."',
    'readyPromptLeavesNoPlaceholder: expected true, read "Ready to use {{provider}} with v4.1flash. Start typing your message below."',
  ]);
});

test('ready-prompt expectations treat an absent card as absent, never as a passing sentence', () => {
  // A session or cockpit page draws no card; `present: false` must fail a scenario that expects it.
  assert.deepEqual(expectationFailures({ readyPromptPresent: true }, { readyPrompt: { present: false, text: '' } }), [
    'readyPromptPresent: expected true, read false',
  ]);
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

/**
 * The discussion-lane scenario's readings.
 *
 * The page's own read-only banner, the absent edit/resend control, the zero
 * session-read 404s, and the exactly-one server record are four INDEPENDENT
 * checks; a blank transcript is a failure, not an empty pass.
 */
test('discussion expectations read the page banner, edit controls, 404s, and the server record count', () => {
  const reading = {
    discussion: { readOnlyBanner: true, editControlCount: 0 },
    discussionSessionNotFoundCount: 0,
    discussionRecordCount: 1,
    chat: { messages: [{ text: 'first answer' }, { text: 'a follow-up' }] },
  };
  assert.deepEqual(expectationFailures({
    discussionReadOnlyBanner: true,
    discussionEditControlCount: 0,
    discussionSessionNotFoundCount: 0,
    discussionRecordCount: 1,
    chatMessageCountAtLeast: 1,
  }, reading), []);
});

test('discussion expectations fail a writable page, an edit control, a 404, and a blank transcript', () => {
  const reading = {
    discussion: { readOnlyBanner: false, editControlCount: 1 },
    discussionSessionNotFoundCount: 1,
    discussionRecordCount: 2,
    chat: { messages: [] },
  };
  assert.deepEqual(expectationFailures({
    discussionReadOnlyBanner: true,
    discussionEditControlCount: 0,
    discussionSessionNotFoundCount: 0,
    discussionRecordCount: 1,
    chatMessageCountAtLeast: 1,
  }, reading), [
    'discussionReadOnlyBanner: expected true, read false',
    'discussionEditControlCount: expected 0, read 1',
    'discussionSessionNotFoundCount: expected 0, read 1',
    'discussionRecordCount: expected 1, read 2',
    'chatMessageCountAtLeast: expected 1, read 0',
  ]);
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
