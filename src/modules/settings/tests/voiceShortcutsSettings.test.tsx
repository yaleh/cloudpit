import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import VoiceSettingsTab from '@/modules/settings/tabs/VoiceSettingsTab';
import {
  __resetDeviceSettingsForTests,
  DEVICE_SETTINGS_STORAGE_KEY,
} from '@/shared/settings/deviceSettings';
import { readStoredVoiceShortcuts } from '@/shared/voice/voiceShortcuts';

/**
 * Settings → Voice → Keyboard shortcuts, read as the user experiences it: enable the
 * master switch, capture a key for each surface, clear one, and see the warning for a
 * key the browser or typing already needs.
 *
 * Everything below the section — the recogniser config, the provider list, the model
 * download — is a seam this criterion is not about, so it is fixed in one settled
 * shape. What is real is the preference store: the case reads the binding back
 * through the same reader the chat controller consults per keydown, and reads the
 * persistence off the request the store really makes, not off local state.
 */

const savePreferences = vi.hoisted(() => vi.fn(async (_updates: Record<string, unknown>) => ({})));

vi.mock('@/shared/api', () => ({
  api: { user: { savePreferences } },
  authenticatedFetch: vi.fn(),
}));

// The copy is not under test: answer each key with the inline default the component
// passed, so an assertion can name what a user would read rather than a locale key.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options?.defaultValue as string | undefined) ?? key,
  }),
}));

vi.mock('@/shared/context/UiPreferencesContext', () => ({
  useUiPreferences: () => ({ voiceEnabled: true }),
  useSetUiPreference: () => () => {},
}));

vi.mock('@/modules/settings/hooks/useVoiceConfig', () => ({
  useVoiceConfig: () => ({ config: { providerId: '', voiceDataMaxBytes: 1024 }, update: async () => {} }),
}));

vi.mock('@/modules/settings/hooks/useVoiceProviderOptions', () => ({
  useVoiceProviderOptions: () => ({ providers: [] }),
}));

vi.mock('@/modules/settings/hooks/useSpeakerModelStatus', () => ({
  useSpeakerModelStatus: () => ({ status: null, loading: false, error: null, download: async () => {}, refresh: async () => {} }),
}));

vi.mock('@/shared/hooks/useVoiceClientAsrStatus', () => ({
  useVoiceClientAsrStatus: () => ({ engine: null, progress: null, fallback: null, preload: async () => ({}) }),
}));

beforeEach(() => {
  savePreferences.mockClear();
  localStorage.clear();
  // The device store is a module-level singleton; without this its in-memory
  // copy would carry one case's binding into the next.
  __resetDeviceSettingsForTests();
});

const deviceBlob = (): Record<string, unknown> => {
  const raw = localStorage.getItem(DEVICE_SETTINGS_STORAGE_KEY);
  return raw === null ? {} : JSON.parse(raw) as Record<string, unknown>;
};

const masterSwitch = (view: ReturnType<typeof render>): HTMLButtonElement =>
  view.getByRole('switch', { name: 'Enable voice shortcuts' }) as HTMLButtonElement;

/** Bind a key to one control the way a user does: focus it, then press the chord. */
const capture = (
  view: ReturnType<typeof render>,
  testId: string,
  keyDown: Record<string, unknown>,
): void => {
  const control = view.getByTestId(`${testId}-capture`);
  fireEvent.focus(control);
  fireEvent.keyDown(control, keyDown);
};

test('the master switch persists the setting and its bindings on this device', async () => {
  const view = render(<VoiceSettingsTab />);

  const toggle = masterSwitch(view);
  assert.equal(toggle.getAttribute('aria-checked'), 'false', 'shortcuts start off');
  assert.equal(readStoredVoiceShortcuts().enabled, false);

  fireEvent.click(toggle);

  assert.equal(masterSwitch(view).getAttribute('aria-checked'), 'true');
  assert.equal(readStoredVoiceShortcuts().enabled, true, 'the reader the controller uses sees it immediately');

  // The device blob is written synchronously; no account request is made at all,
  // not even after the preference store's debounce would have elapsed.
  assert.equal((deviceBlob().voiceShortcuts as { enabled: boolean }).enabled, true);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(savePreferences.mock.calls.length, 0, 'a device setting must never be sent to the account');
});

test('a captured chord is displayed in canonical form and read back by the shared reader', () => {
  const view = render(<VoiceSettingsTab />);

  const control = view.getByTestId('voice-shortcut-dictation-capture');
  assert.equal(control.textContent, 'Not set');
  assert.equal(view.queryByTestId('voice-shortcut-dictation-clear'), null);

  fireEvent.focus(control);
  assert.equal(control.textContent, 'Press a key…', 'a focused control announces that it is listening');

  fireEvent.keyDown(control, { code: 'KeyD', ctrlKey: true, altKey: true });

  assert.equal(view.getByTestId('voice-shortcut-dictation-capture').textContent, 'Ctrl+Alt+D');
  assert.deepEqual(readStoredVoiceShortcuts().dictationChord, {
    code: 'KeyD',
    ctrl: true,
    alt: true,
    shift: false,
    meta: false,
  });
});

test('clearing a binding removes it from both the control and the store', () => {
  const view = render(<VoiceSettingsTab />);
  capture(view, 'voice-shortcut-live-voice', { code: 'KeyL', ctrlKey: true, altKey: true });
  assert.equal(view.getByTestId('voice-shortcut-live-voice-capture').textContent, 'Ctrl+Alt+L');
  assert.ok(readStoredVoiceShortcuts().liveVoiceChord);

  fireEvent.click(view.getByTestId('voice-shortcut-live-voice-clear'));

  assert.equal(view.getByTestId('voice-shortcut-live-voice-capture').textContent, 'Not set');
  assert.equal(view.queryByTestId('voice-shortcut-live-voice-clear'), null);
  assert.equal(readStoredVoiceShortcuts().liveVoiceChord, null);
});

test('a key the browser or typing needs is shown with the high-risk warning', () => {
  const view = render(<VoiceSettingsTab />);

  // A bare letter would swallow the user's typing, which is the warning this case reads.
  capture(view, 'voice-shortcut-dictation', { code: 'KeyV' });

  const warning = view.getByTestId('voice-shortcut-dictation-conflict');
  assert.match(warning.textContent ?? '', /reserved by the browser or would block typing/);
  // It warns rather than refuses: the binding the user asked for is still recorded.
  assert.deepEqual(readStoredVoiceShortcuts().dictationChord, {
    code: 'KeyV',
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
  });
});

test('an ordinary combination carries no warning', () => {
  const view = render(<VoiceSettingsTab />);
  capture(view, 'voice-shortcut-dictation', { code: 'KeyD', ctrlKey: true, altKey: true });
  assert.equal(view.queryByTestId('voice-shortcut-dictation-conflict'), null);
});

test('the send-on-stop and cross-surface-cancel options persist on this device', async () => {
  const view = render(<VoiceSettingsTab />);

  const sendOnStop = view.getByRole('switch', { name: 'Send when stopped by shortcut' }) as HTMLButtonElement;
  const crossCancel = view.getByRole('switch', { name: 'Other voice key cancels' }) as HTMLButtonElement;
  assert.equal(sendOnStop.getAttribute('aria-checked'), 'false', 'both options start off');
  assert.equal(crossCancel.getAttribute('aria-checked'), 'false');

  fireEvent.click(sendOnStop);
  fireEvent.click(crossCancel);

  assert.equal(sendOnStop.getAttribute('aria-checked'), 'true');
  assert.equal(crossCancel.getAttribute('aria-checked'), 'true');
  assert.equal(readStoredVoiceShortcuts().dictationSendOnStop, true);
  assert.equal(readStoredVoiceShortcuts().crossSurfaceCancel, true);

  const stored = deviceBlob().voiceShortcuts as { dictationSendOnStop: boolean; crossSurfaceCancel: boolean };
  assert.equal(stored.dictationSendOnStop, true);
  assert.equal(stored.crossSurfaceCancel, true);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(savePreferences.mock.calls.length, 0, 'device bindings must not be PATCHed to the account');
});

test('the clear binding is captured, shown and cleared like the others', () => {
  const view = render(<VoiceSettingsTab />);

  const control = view.getByTestId('voice-shortcut-clear-input-capture');
  assert.equal(control.textContent, 'Not set');
  assert.equal(view.queryByTestId('voice-shortcut-clear-input-clear'), null);

  capture(view, 'voice-shortcut-clear-input', { code: 'KeyK', ctrlKey: true, altKey: true });
  assert.equal(view.getByTestId('voice-shortcut-clear-input-capture').textContent, 'Ctrl+Alt+K');
  assert.deepEqual(readStoredVoiceShortcuts().clearInputChord, {
    code: 'KeyK',
    ctrl: true,
    alt: true,
    shift: false,
    meta: false,
  });

  fireEvent.click(view.getByTestId('voice-shortcut-clear-input-clear'));
  assert.equal(view.getByTestId('voice-shortcut-clear-input-capture').textContent, 'Not set');
  assert.equal(readStoredVoiceShortcuts().clearInputChord, null);
});

test('a repeated chord across any two of the three bindings shows the duplicate warning', () => {
  const view = render(<VoiceSettingsTab />);

  // No duplication yet.
  capture(view, 'voice-shortcut-dictation', { code: 'KeyD', ctrlKey: true, altKey: true });
  assert.equal(view.queryByTestId('voice-shortcuts-duplicate'), null);

  // The clear binding repeats the dictation binding: the controller gives the
  // press to dictation, so the form says so instead of showing a dead mapping.
  capture(view, 'voice-shortcut-clear-input', { code: 'KeyD', ctrlKey: true, altKey: true });
  const warning = view.getByTestId('voice-shortcuts-duplicate');
  assert.match(warning.textContent ?? '', /Only Dictation, then Live Voice, then Clear can fire/);

  // Changing it away clears the warning.
  capture(view, 'voice-shortcut-clear-input', { code: 'KeyK', ctrlKey: true, altKey: true });
  assert.equal(view.queryByTestId('voice-shortcuts-duplicate'), null);
});
