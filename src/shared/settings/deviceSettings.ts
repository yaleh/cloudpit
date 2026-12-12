import { useSyncExternalStore } from 'react';

import { createExternalStore } from '@/shared/utils';

/**
 * The three settings that belong to THIS browser/device rather than to the
 * signed-in account:
 *
 * - the light/dark theme,
 * - whether Enter or Ctrl+Enter sends a message,
 * - the voice keyboard shortcuts.
 *
 * Everything else the settings window offers stays a user preference in
 * `auth.db` and follows the account from one device to the next. These three do
 * not: a phone with a soft keyboard wants Enter to break the line while the
 * desktop wants Enter to send, and a theme chosen on a work laptop should not
 * repaint a phone. No server-side device identity is introduced — the browser's
 * own `localStorage` is the device boundary.
 *
 * ## Migration is once per device
 *
 * Existing installs have these values in the user-preference store: the theme
 * and `voiceShortcuts` as top-level keys, and `sendByCtrlEnter` inside the
 * `uiPreferences` blob. On the first load after this module exists, the device
 * value is seeded — the device's own older local copy first, then (only when
 * the device has none) the value the account still carries from before the
 * split. A marker is persisted with the seed, and from then on the user-level
 * copy is never read for these keys again: a later sign-in must not overwrite
 * what this device chose.
 */

/** The light/dark theme a device may store. Unset means "follow the OS". */
export type DeviceTheme = 'light' | 'dark';

/** The three device settings, resolved: every key is present with its default. */
export type DeviceSettings = {
  /** The chosen theme, or null when this device has never chosen one. */
  theme: DeviceTheme | null;
  /** Whether the composer sends on Ctrl+Enter instead of Enter. */
  sendByCtrlEnter: boolean;
  /** The stored voice-shortcut blob, normalized by the voice module on read. */
  voiceShortcuts: unknown;
};

/** What the device blob actually stores; a key that is absent is "never chosen". */
type RawDeviceSettings = {
  theme?: DeviceTheme;
  sendByCtrlEnter?: boolean;
  voiceShortcuts?: unknown;
};

/** The subset of the Web Storage API this module needs, so a test can supply its own. */
export type DeviceSettingsStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The localStorage key holding the device blob. */
export const DEVICE_SETTINGS_STORAGE_KEY = 'device-settings';

/** The localStorage key recording that this device has already run the one-time migration. */
export const DEVICE_SETTINGS_MIGRATION_KEY = 'device-settings:migrated';

/** A fresh device with nothing chosen yet. */
export const DEFAULT_DEVICE_SETTINGS: DeviceSettings = {
  theme: null,
  sendByCtrlEnter: false,
  voiceShortcuts: null,
};

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
);

/** Values may have been stored as booleans or their string forms. */
const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
};

const parseTheme = (value: unknown): DeviceTheme | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  // A legacy value could be a JSON string with its quotes or a bare word.
  const bare = trimmed.replace(/^"(.*)"$/, '$1');
  return bare === 'dark' || bare === 'light' ? bare : undefined;
};

/** Parses a stored JSON object, answering null for anything unreadable. */
function readJsonObject(storage: DeviceSettingsStorage, key: string): Record<string, unknown> | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Reads this device's OLD local values, before the device blob existed.
 *
 * Two shapes have to be honoured because the app wrote both: the legacy raw
 * keys (`theme`, `uiPreferences`) and the `user-preferences` mirror, which is
 * the more recent of the two. The mirror wins where both carry a key.
 */
function readLegacyLocalValues(storage: DeviceSettingsStorage): RawDeviceSettings {
  const mirror = readJsonObject(storage, 'user-preferences') ?? {};
  const rawUiPreferences = readJsonObject(storage, 'uiPreferences');
  const mirrorUiPreferences = isRecord(mirror.uiPreferences) ? mirror.uiPreferences : null;
  const uiPreferences = mirrorUiPreferences ?? rawUiPreferences;

  let rawTheme: string | null = null;
  try {
    rawTheme = storage.getItem('theme');
  } catch {
    rawTheme = null;
  }

  const legacy: RawDeviceSettings = {};
  const theme = parseTheme(mirror.theme) ?? parseTheme(rawTheme);
  if (theme !== undefined) legacy.theme = theme;

  const sendByCtrlEnter = parseBoolean(uiPreferences?.sendByCtrlEnter);
  if (sendByCtrlEnter !== undefined) legacy.sendByCtrlEnter = sendByCtrlEnter;

  if (mirror.voiceShortcuts !== undefined) legacy.voiceShortcuts = mirror.voiceShortcuts;

  return legacy;
}

/**
 * Reads the account's OLD user-level values, used only when this device had no
 * local copy at all (a brand-new browser, or a device whose local storage was
 * cleared before the upgrade).
 */
function readLegacyServerValues(serverPreferences: Record<string, unknown> | null): RawDeviceSettings {
  const legacy: RawDeviceSettings = {};
  if (!serverPreferences) return legacy;

  const theme = parseTheme(serverPreferences.theme);
  if (theme !== undefined) legacy.theme = theme;

  const uiPreferences = isRecord(serverPreferences.uiPreferences) ? serverPreferences.uiPreferences : null;
  const sendByCtrlEnter = parseBoolean(uiPreferences?.sendByCtrlEnter);
  if (sendByCtrlEnter !== undefined) legacy.sendByCtrlEnter = sendByCtrlEnter;

  if (serverPreferences.voiceShortcuts !== undefined) {
    legacy.voiceShortcuts = serverPreferences.voiceShortcuts;
  }

  return legacy;
}

/** Storage that keeps works when the browser has no localStorage (tests, SSR). */
function createMemoryStorage(): DeviceSettingsStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: (key) => { values.delete(key); },
  };
}

/**
 * The device-settings store.
 *
 * One per browser context. It owns the persisted blob, the migration marker,
 * and a cached resolved snapshot so React's `useSyncExternalStore` sees a
 * stable reference between writes.
 */
export class DeviceSettingsStore {
  private readonly storage: DeviceSettingsStorage;

  /** What the blob currently holds; absent keys are "never chosen on this device". */
  private raw: RawDeviceSettings = {};

  /** Whether the one-time migration has run on this device. */
  private migrated = false;

  /** This device's pre-blob local values, read once and only used before migration. */
  private legacyLocal: RawDeviceSettings = {};

  /** The resolved values every reader sees. */
  private snapshot: DeviceSettings = { ...DEFAULT_DEVICE_SETTINGS };

  private readonly listeners = createExternalStore<DeviceSettings>(DEFAULT_DEVICE_SETTINGS);

  constructor(storage: DeviceSettingsStorage) {
    this.storage = storage;
    this.reload();
  }

  private readRawBlob(): RawDeviceSettings {
    const parsed = readJsonObject(this.storage, DEVICE_SETTINGS_STORAGE_KEY);
    if (!parsed) return {};

    const raw: RawDeviceSettings = {};
    const theme = parseTheme(parsed.theme);
    if (theme !== undefined) raw.theme = theme;
    const sendByCtrlEnter = parseBoolean(parsed.sendByCtrlEnter);
    if (sendByCtrlEnter !== undefined) raw.sendByCtrlEnter = sendByCtrlEnter;
    if (parsed.voiceShortcuts !== undefined) raw.voiceShortcuts = parsed.voiceShortcuts;
    return raw;
  }

  private readMigrationMarker(): boolean {
    try {
      return this.storage.getItem(DEVICE_SETTINGS_MIGRATION_KEY) === '1';
    } catch {
      return false;
    }
  }

  /** Recomputes the resolved snapshot from the blob, the marker and (pre-migration) the legacy copy. */
  private resolveSnapshot(): DeviceSettings {
    // After migration the user-level copy is never consulted again — that is
    // the whole point of the marker.
    const fallback: RawDeviceSettings = this.migrated ? {} : this.legacyLocal;

    return {
      theme: this.raw.theme ?? fallback.theme ?? DEFAULT_DEVICE_SETTINGS.theme,
      sendByCtrlEnter: this.raw.sendByCtrlEnter
        ?? fallback.sendByCtrlEnter
        ?? DEFAULT_DEVICE_SETTINGS.sendByCtrlEnter,
      voiceShortcuts: this.raw.voiceShortcuts ?? fallback.voiceShortcuts ?? DEFAULT_DEVICE_SETTINGS.voiceShortcuts,
    };
  }

  /** Re-reads storage and pushes the resolved values to subscribers when they changed. */
  private reload(): void {
    this.raw = this.readRawBlob();
    this.migrated = this.readMigrationMarker();
    this.legacyLocal = readLegacyLocalValues(this.storage);
    this.commitSnapshot();
  }

  private commitSnapshot(): void {
    // A new object each time keeps `useSyncExternalStore` re-rendering on a
    // changed value; an unchanged field set is cheap and rare (a reload with
    // nothing new), so no deep comparison is needed.
    this.snapshot = this.resolveSnapshot();
    this.listeners.set(this.snapshot);
  }

  private persistRaw(): void {
    try {
      this.storage.setItem(DEVICE_SETTINGS_STORAGE_KEY, JSON.stringify(this.raw));
    } catch {
      // A full or unavailable localStorage costs durability, not the in-memory
      // value; the device keeps the setting for the rest of the session.
    }
  }

  private writeRaw(change: RawDeviceSettings): void {
    const next: RawDeviceSettings = { ...this.raw };
    for (const [key, value] of Object.entries(change) as Array<[keyof RawDeviceSettings, unknown]>) {
      if (value === undefined) {
        delete next[key];
      } else {
        // The keys are homogeneous in their validated writers; the cast keeps
        // this helper from widening every caller's type.
        (next as Record<string, unknown>)[key] = value;
      }
    }
    this.raw = next;
    this.persistRaw();
    this.commitSnapshot();
  }

  /** The resolved values, as a stable snapshot for `useSyncExternalStore`. */
  getSnapshot(): DeviceSettings {
    return this.snapshot;
  }

  /** Subscribes to any device-settings change; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void {
    return this.listeners.subscribe(listener);
  }

  readTheme(): DeviceTheme | null {
    return this.snapshot.theme;
  }

  readSendByCtrlEnter(): boolean {
    return this.snapshot.sendByCtrlEnter;
  }

  readVoiceShortcuts(): unknown {
    return this.snapshot.voiceShortcuts;
  }

  writeTheme(theme: DeviceTheme): void {
    this.writeRaw({ theme });
  }

  writeSendByCtrlEnter(value: boolean): void {
    this.writeRaw({ sendByCtrlEnter: value });
  }

  writeVoiceShortcuts(value: unknown): void {
    this.writeRaw({ voiceShortcuts: value });
  }

  /**
   * Runs the one-time migration against the account's old user-level values.
   *
   * Idempotent: once the marker is set this is a no-op, so a later sign-in (or
   * a second hydrate) cannot replace what this device already chose. The
   * device's own old local value wins over the account's copy; the account's
   * copy is used only for keys this device never had locally.
   */
  finalizeMigration(serverPreferences: Record<string, unknown> | null): void {
    if (this.migrated) return;

    // Pick up anything the device wrote since construction (including before
    // hydration finished) without losing it to the seed below.
    this.raw = { ...this.readRawBlob(), ...this.raw };
    this.legacyLocal = readLegacyLocalValues(this.storage);
    const serverValues = readLegacyServerValues(serverPreferences);

    const seeded: RawDeviceSettings = { ...this.raw };
    if (seeded.theme === undefined) {
      const theme = this.legacyLocal.theme ?? serverValues.theme;
      if (theme !== undefined) seeded.theme = theme;
    }
    if (seeded.sendByCtrlEnter === undefined) {
      const sendByCtrlEnter = this.legacyLocal.sendByCtrlEnter ?? serverValues.sendByCtrlEnter;
      if (sendByCtrlEnter !== undefined) seeded.sendByCtrlEnter = sendByCtrlEnter;
    }
    if (seeded.voiceShortcuts === undefined) {
      const voiceShortcuts = this.legacyLocal.voiceShortcuts ?? serverValues.voiceShortcuts;
      if (voiceShortcuts !== undefined) seeded.voiceShortcuts = voiceShortcuts;
    }

    this.raw = seeded;
    this.persistRaw();
    try {
      this.storage.setItem(DEVICE_SETTINGS_MIGRATION_KEY, '1');
    } catch {
      // Without the marker the next load would re-seed; the values themselves
      // are already stored and would win over the account copy anyway.
    }
    this.migrated = true;
    this.commitSnapshot();
  }

  /** Re-reads storage, e.g. after another tab wrote the blob. */
  refreshFromStorage(): void {
    this.reload();
  }

  /** Clears the device values and the marker; used by the test seam and a full sign-out reset. */
  clear(): void {
    this.raw = {};
    this.legacyLocal = {};
    this.migrated = false;
    this.snapshot = { ...DEFAULT_DEVICE_SETTINGS };
    this.listeners.set(this.snapshot);
    try {
      this.storage.removeItem(DEVICE_SETTINGS_STORAGE_KEY);
      this.storage.removeItem(DEVICE_SETTINGS_MIGRATION_KEY);
    } catch {
      // Nothing else to drop: the in-memory copy is already empty.
    }
  }
}

/** The storage the running browser uses, or a private in-memory one when there is none. */
const resolveDefaultStorage = (): DeviceSettingsStorage =>
  (typeof localStorage === 'undefined' ? createMemoryStorage() : localStorage);

/** The single device-settings store for this browser tab. */
export const deviceSettingsStore = new DeviceSettingsStore(resolveDefaultStorage());

/**
 * Keeps a tab in step with another tab of the same browser: `storage` events
 * are delivered to every document except the one that wrote the value, and the
 * blob/marker are the only keys this store owns.
 */
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key === DEVICE_SETTINGS_STORAGE_KEY || event.key === DEVICE_SETTINGS_MIGRATION_KEY) {
      deviceSettingsStore.refreshFromStorage();
    }
  });
}

/** The resolved device settings, reactive for components. */
export function useDeviceSettings(): DeviceSettings {
  return useSyncExternalStore(
    (listener) => deviceSettingsStore.subscribe(listener),
    () => deviceSettingsStore.getSnapshot(),
    () => deviceSettingsStore.getSnapshot(),
  );
}

/** This device's theme, or null when it has never chosen one. */
export function readStoredDeviceTheme(): DeviceTheme | null {
  return deviceSettingsStore.readTheme();
}

/** Whether this device sends on Ctrl+Enter. */
export function readStoredDeviceSendByCtrlEnter(): boolean {
  return deviceSettingsStore.readSendByCtrlEnter();
}

/** The raw voice-shortcut blob stored on this device. */
export function readStoredDeviceVoiceShortcuts(): unknown {
  return deviceSettingsStore.readVoiceShortcuts();
}

/** Stores this device's theme. */
export function writeStoredDeviceTheme(theme: DeviceTheme): void {
  deviceSettingsStore.writeTheme(theme);
}

/** Stores this device's send-key choice. */
export function writeStoredDeviceSendByCtrlEnter(value: boolean): void {
  deviceSettingsStore.writeSendByCtrlEnter(value);
}

/** Stores the voice-shortcut blob on this device. */
export function writeStoredDeviceVoiceShortcuts(value: unknown): void {
  deviceSettingsStore.writeVoiceShortcuts(value);
}

/** Subscribes to device-settings changes; returns the unsubscribe function. */
export function subscribeToDeviceSettings(listener: () => void): () => void {
  return deviceSettingsStore.subscribe(listener);
}

/**
 * Seeds the device values from the old user-level copy, once per device.
 *
 * Called after the account's preferences hydrate, which is the first moment the
 * pre-split server values are known.
 */
export function finalizeDeviceSettingsMigration(
  serverPreferences: Record<string, unknown> | null,
): void {
  deviceSettingsStore.finalizeMigration(serverPreferences);
}

/** Test seam: returns the singleton to a fresh-device state without touching other stores. */
export function __resetDeviceSettingsForTests(): void {
  deviceSettingsStore.clear();
}

export { createMemoryStorage as __createDeviceSettingsMemoryStorage };
