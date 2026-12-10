import { api } from '@/shared/api';
import { CODE_EDITOR_STORAGE_KEYS } from '@/shared/constants';
import type { UserPreferenceKey, UserPreferences } from '@/shared/constants';
import { finalizeDeviceSettingsMigration } from '@/shared/settings/deviceSettings';
import { createExternalStore } from '@/shared/utils';

/**
 * The one reader and writer for the settings that used to live in browser
 * localStorage and now live in `auth.db`.
 *
 * The server is the source of truth — that is what makes a setting follow the
 * user from a laptop to a phone. localStorage keeps a mirror of the last known
 * server state purely so the very first paint is synchronous: without it the
 * app would flash the default light theme, the default language and a
 * collapsed sidebar on every load while the fetch was in flight.
 *
 * Reads are therefore synchronous against the mirror, and writes go to the
 * mirror immediately and to the server on a short debounce.
 */

/** Every setting the server stores for a user. */
export type { UserPreferenceKey, UserPreferences } from '@/shared/constants';

/** Fired after any preference changes, from a local write or from a hydrate. */
export const USER_PREFERENCES_CHANGED_EVENT = 'user-preferences:changed';

/** The single localStorage blob mirroring the server's copy. */
const MIRROR_STORAGE_KEY = 'user-preferences';


/**
 * Long enough to collapse a burst of edits (dragging the font-size select,
 * toggling several switches) into one request, short enough that closing the
 * tab right after a change almost never loses it.
 */
const SERVER_WRITE_DEBOUNCE_MS = 400;

/**
 * The localStorage keys each preference was read from before this module.
 *
 * Kept so an existing install does not lose its settings on upgrade: on the
 * first hydrate, any key the server has never seen is seeded from its legacy
 * location and pushed up. Removing an entry here silently resets that setting
 * for every user who has not opened the app since the migration.
 */
const LEGACY_STORAGE_KEYS: Record<UserPreferenceKey, string> = {
  userLanguage: 'userLanguage',
  tasksEnabled: 'tasks-enabled',
  projectSortOrder: 'claude-settings',
  claudePermissions: 'claude-settings',
  cursorPermissions: 'cursor-tools-settings',
  codexPermissions: 'codex-settings',
  opencodePermissions: 'opencode-settings',
  agyPermissions: 'agy-settings',
  codebuddyPermissions: 'codebuddy-settings',
  dshPermissions: 'dsh-settings',
  // Unused: the four code-editor settings never shared one key, so they are
  // read by readLegacyCodeEditorSettings instead.
  codeEditorSettings: '',
  uiPreferences: 'uiPreferences',
  selectedProvider: 'selected-provider',
};

const PREFERENCE_KEYS = Object.keys(LEGACY_STORAGE_KEYS) as UserPreferenceKey[];

type PreferenceRecord = Partial<Record<UserPreferenceKey, unknown>>;

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
);

/**
 * Drops the device-scoped send-key field from a `uiPreferences` blob.
 *
 * The remaining fields stay user-level; only `sendByCtrlEnter` moved to the
 * device store, and it must not be pushed back to the account by a migration or
 * a later UI-preferences write.
 */
const removeDeviceSendKey = (value: unknown): unknown => {
  if (!isRecord(value)) return value;
  const { sendByCtrlEnter: _deviceSendKey, ...accountFields } = value;
  return accountFields;
};

/**
 * Owns the user-preferences store: the in-memory copy that reads run against,
 * the localStorage mirror, and the debounced server-write queue.
 *
 * Each piece of mutable state is a private field, so its lifetime is explicit
 * rather than a set of module-level variables: `restoreFromMirror` seeds it at
 * load, `read`/`write`/`subscribe` operate on it, `hydrate` adopts the server's
 * copy, and `dispose` drops everything on sign-out.
 */
class UserSettingsStore {
  /** The last known preference values, read synchronously by callers. */
  private readonly preferences = createExternalStore<PreferenceRecord>({});

  /** Values queued for the next debounced server write, keyed by preference. */
  private pendingServerWrites: PreferenceRecord = {};

  /** The pending debounce timer; null when no write is scheduled. */
  private serverWriteTimer: ReturnType<typeof setTimeout> | null = null;

  /** True once the server's copy has been read at least once this session. */
  private hasHydrated = false;

  /**
   * Seeds the in-memory copy from the localStorage mirror. Runs at module load
   * rather than on first use because the theme and language readers run during
   * module initialization, before any component has mounted.
   */
  restoreFromMirror(): void {
    this.preferences.set(this.readMirror());
  }

  private readMirror(): PreferenceRecord {
    try {
      const raw = localStorage.getItem(MIRROR_STORAGE_KEY);
      if (!raw) {
        return {};
      }

      const parsed: unknown = JSON.parse(raw);
      return isRecord(parsed) ? (parsed as PreferenceRecord) : {};
    } catch {
      return {};
    }
  }

  private writeMirror(preferences: PreferenceRecord = this.preferences.getSnapshot()): void {
    try {
      localStorage.setItem(MIRROR_STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      // A full or unavailable localStorage costs the first-paint optimization,
      // not the setting itself — the server copy is authoritative.
    }
  }

  /** Announces the change to same-tab DOM listeners; React listeners are the store's. */
  private notifyListeners(): void {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(USER_PREFERENCES_CHANGED_EVENT));
    }
  }

  private flushServerWrites(): void {
    this.serverWriteTimer = null;
    const updates = this.pendingServerWrites;
    this.pendingServerWrites = {};

    if (Object.keys(updates).length === 0) {
      return;
    }

    // A save that fails must never surface as an unhandled rejection out of a
    // timer callback: the mirror already holds the value, and the next write
    // re-sends it.
    try {
      void api.user.savePreferences(updates as Record<string, unknown>).catch((error: unknown) => {
        console.error('Failed to save user preferences:', error);
      });
    } catch (error) {
      console.error('Failed to save user preferences:', error);
    }
  }

  private queueServerWrite(updates: PreferenceRecord): void {
    this.pendingServerWrites = { ...this.pendingServerWrites, ...updates };

    if (this.serverWriteTimer !== null) {
      clearTimeout(this.serverWriteTimer);
    }
    this.serverWriteTimer = setTimeout(() => this.flushServerWrites(), SERVER_WRITE_DEBOUNCE_MS);
  }

  /**
   * Reads one preference, or `fallback` when the user has never set it.
   *
   * Synchronous by design: callers include module-level initializers and
   * `useState` initial values that run before any fetch could resolve.
   */
  read<T>(key: UserPreferenceKey, fallback: T): T {
    const value = this.preferences.getSnapshot()[key];
    return value === undefined || value === null ? fallback : (value as T);
  }

  /** Writes one preference through to the mirror, the listeners and the server. */
  write(key: UserPreferenceKey, value: unknown): void {
    const current = this.preferences.getSnapshot();
    if (JSON.stringify(current[key]) === JSON.stringify(value)) {
      return;
    }

    const next = { ...current, [key]: value };
    this.writeMirror(next);
    this.preferences.set(next);
    this.queueServerWrite({ [key]: value });
    this.notifyListeners();
  }

  /** Writes several preferences as one change, so listeners re-render once. */
  writeMany(updates: PreferenceRecord): void {
    const current = this.preferences.getSnapshot();
    const changed: PreferenceRecord = {};
    for (const [key, value] of Object.entries(updates) as Array<[UserPreferenceKey, unknown]>) {
      if (JSON.stringify(current[key]) !== JSON.stringify(value)) {
        changed[key] = value;
      }
    }

    if (Object.keys(changed).length === 0) {
      return;
    }

    const next = { ...current, ...changed };
    this.writeMirror(next);
    this.preferences.set(next);
    this.queueServerWrite(changed);
    this.notifyListeners();
  }

  /** Subscribes to any preference change; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void {
    return this.preferences.subscribe(listener);
  }

  /**
   * Loads the server's copy and adopts it as the source of truth.
   *
   * Called once the user is authenticated. Any key the server has never seen is
   * seeded from wherever it used to live in localStorage and pushed up, so the
   * settings an existing install already had survive the move.
   */
  async hydrate(): Promise<void> {
    let serverPreferences: PreferenceRecord = {};

    try {
      const response = await api.user.preferences();
      if (response.ok) {
        const payload = (await response.json()) as { preferences?: unknown };
        if (isRecord(payload.preferences)) {
          serverPreferences = payload.preferences as PreferenceRecord;
        }
      }
    } catch (error) {
      // Keep whatever the mirror holds; an offline load must still render the
      // user's own theme and language rather than snapping back to defaults.
      console.error('Failed to load user preferences:', error);
      return;
    }

    const migrated: PreferenceRecord = {};
    for (const key of PREFERENCE_KEYS) {
      if (serverPreferences[key] !== undefined) {
        continue;
      }

      const legacyValue = key === 'codeEditorSettings'
        ? readLegacyCodeEditorSettings()
        : readLegacyPreference(key);

      if (legacyValue !== undefined) {
        migrated[key] = legacyValue;
      }
    }

    // Anything still queued for a key the server just answered for was computed
    // from pre-hydrate state and is now stale. Letting it flush would push this
    // device's start-up value over the one that was just fetched — the exact
    // shape of a preference silently resetting itself on a second device.
    for (const key of Object.keys(serverPreferences) as UserPreferenceKey[]) {
      delete this.pendingServerWrites[key];
    }

    const next = { ...serverPreferences, ...migrated };
    this.hasHydrated = true;

    // THE DEVICE SETTINGS SPLIT. `theme`, `voiceShortcuts` and the
    // `sendByCtrlEnter` field inside `uiPreferences` now belong to the device,
    // not the account. They are handed to the device store as the LAST-RESORT
    // seed (only for a device with no local copy), then dropped from the
    // user-level record so a stale account value cannot leak back into the
    // mirror on a later load.
    const deviceSeed = { ...serverPreferences };
    const nextRecord = next as Record<string, unknown>;
    delete nextRecord.theme;
    delete nextRecord.voiceShortcuts;
    if (next.uiPreferences !== undefined) {
      next.uiPreferences = removeDeviceSendKey(next.uiPreferences);
    }
    // A legacy `uiPreferences` blob that is itself being migrated must lose the
    // send-key field before it is pushed up, or the device setting would be
    // reintroduced to the account by the very migration that removes it.
    if (migrated.uiPreferences !== undefined) {
      migrated.uiPreferences = removeDeviceSendKey(migrated.uiPreferences);
    }
    finalizeDeviceSettingsMigration(deviceSeed);

    this.writeMirror(next);
    this.preferences.set(next);

    if (Object.keys(migrated).length > 0) {
      this.queueServerWrite(migrated);
    }

    this.notifyListeners();
  }

  /** True once the server's copy has been read at least one time this session. */
  isHydrated(): boolean {
    return this.hasHydrated;
  }

  /**
   * Drops the in-memory and mirrored copies on sign-out, so the next user on
   * this device does not start out looking at the previous user's settings.
   */
  dispose(): void {
    this.preferences.set({});
    this.pendingServerWrites = {};
    this.hasHydrated = false;
    if (this.serverWriteTimer !== null) {
      clearTimeout(this.serverWriteTimer);
      this.serverWriteTimer = null;
    }
    try {
      localStorage.removeItem(MIRROR_STORAGE_KEY);
    } catch {
      // Nothing to do: the in-memory copy is already cleared.
    }
    this.notifyListeners();
  }
}

/**
 * The single user-preferences store for this browser tab.
 *
 * Consumers hold this instance explicitly; the exported functions below are
 * thin delegations kept so the module's public API does not change.
 */
export const userSettingsStore = new UserSettingsStore();

/**
 * Reads one preference, or `fallback` when the user has never set it.
 *
 * Synchronous by design: callers include module-level initializers and
 * `useState` initial values that run before any fetch could resolve.
 */
export function readUserPreference<T>(key: UserPreferenceKey, fallback: T): T {
  return userSettingsStore.read(key, fallback);
}

/** Writes one preference through to the mirror, the listeners and the server. */
export function writeUserPreference(key: UserPreferenceKey, value: unknown): void {
  userSettingsStore.write(key, value);
}

/** Writes several preferences as one change, so listeners re-render once. */
export function writeUserPreferences(updates: PreferenceRecord): void {
  userSettingsStore.writeMany(updates);
}

/** Subscribes to any preference change; returns the unsubscribe function. */
export function subscribeToUserPreferences(listener: () => void): () => void {
  return userSettingsStore.subscribe(listener);
}

/**
 * Reads what a preference was stored under before this module existed.
 *
 * `claude-settings` held four settings in one blob, so `projectSortOrder` and
 * `claudePermissions` are pulled out of it separately.
 */
function readLegacyPreference(key: UserPreferenceKey): unknown {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LEGACY_STORAGE_KEYS[key]);
  } catch {
    return undefined;
  }

  if (raw === null) {
    return undefined;
  }

  if (key === 'userLanguage' || key === 'selectedProvider') {
    return raw;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }

  if (key === 'projectSortOrder') {
    return isRecord(parsed) ? parsed.projectSortOrder : undefined;
  }

  if (key === 'claudePermissions') {
    if (!isRecord(parsed)) {
      return undefined;
    }
    // The sort order rides along in the same legacy blob but is its own
    // preference now, so it is deliberately not copied into the permissions.
    const { allowedTools, disallowedTools, skipPermissions } = parsed;
    return { allowedTools, disallowedTools, skipPermissions };
  }

  return parsed;
}

/**
 * Reads the four code-editor settings, which never shared a single key.
 *
 * They were stored as four separate strings, so unlike every other legacy
 * value there is nothing to `JSON.parse` — hence the dedicated reader.
 */
function readLegacyCodeEditorSettings(): unknown {
  try {
    const wordWrap = localStorage.getItem(CODE_EDITOR_STORAGE_KEYS.wordWrap);
    const showMinimap = localStorage.getItem(CODE_EDITOR_STORAGE_KEYS.showMinimap);
    const lineNumbers = localStorage.getItem(CODE_EDITOR_STORAGE_KEYS.lineNumbers);
    const fontSize = localStorage.getItem(CODE_EDITOR_STORAGE_KEYS.fontSize);

    if (wordWrap === null && showMinimap === null && lineNumbers === null && fontSize === null) {
      return undefined;
    }

    const settings: Record<string, unknown> = {};
    if (wordWrap !== null) settings.wordWrap = wordWrap !== 'false';
    if (showMinimap !== null) settings.showMinimap = showMinimap !== 'false';
    if (lineNumbers !== null) settings.lineNumbers = lineNumbers !== 'false';
    if (fontSize !== null) settings.fontSize = fontSize;
    return settings;
  } catch {
    return undefined;
  }
}

/** Loads the server's copy and adopts it as the source of truth. */
export async function hydrateUserPreferences(): Promise<void> {
  await userSettingsStore.hydrate();
}

/** True once the server's copy has been read at least one time this session. */
export function hasHydratedUserPreferences(): boolean {
  return userSettingsStore.isHydrated();
}

/**
 * Drops the in-memory and mirrored copies on sign-out, so the next user on
 * this device does not start out looking at the previous user's settings.
 */
export function resetUserPreferences(): void {
  userSettingsStore.dispose();
}

// The mirror is read at module load rather than on first use because the theme
// and language readers run during module initialization, before any component
// has mounted.
if (typeof localStorage !== 'undefined') {
  userSettingsStore.restoreFromMirror();
}

// ----------------------------- this device's name ----------------------------

/**
 * localStorage key holding this browser's user-editable device name.
 *
 * It lives here, not in the MCP navigation settings hook, because the shared
 * websocket provider reads the name to announce the connection — and `shared`
 * must not import a feature module to obtain it. The MCP settings UI is one
 * consumer of this preference, not its owner.
 */
export const MCP_DEVICE_NAME_STORAGE_KEY = 'mcpNavigationDeviceName';

/** The User-Agent of the browser this code runs in, or '' outside a browser. */
const readUserAgent = (): string => (typeof navigator === 'undefined' ? '' : navigator.userAgent);

/** One ordered row of a User-Agent label table; the first matching row wins. */
type UserAgentLabelRule = {
  /** Matched against the User-Agent. `null` is the fallback row, which must come last. */
  pattern: RegExp | null;
  label: string;
};

/**
 * The label of the first table row whose pattern matches, or the fallback row's label.
 * Kept separate from the tables so both browser and OS detection share one ordered lookup.
 */
const firstMatchingLabel = (userAgent: string, table: readonly UserAgentLabelRule[]): string => {
  const matched = table.find((rule) => rule.pattern === null || rule.pattern.test(userAgent));
  return (matched ?? table[table.length - 1]).label;
};

/**
 * The browser family named in a User-Agent string, at the coarsest granularity that stays
 * recognisable to a person. Ordered so the specific tokens win: Edge and Opera also say
 * "Chrome", and every Chromium browser also says "Safari".
 */
const BROWSER_LABEL_TABLE: readonly UserAgentLabelRule[] = [
  { pattern: /Edg[eo]?\/|Edge\//, label: 'Edge' },
  { pattern: /OPR\/|Opera/, label: 'Opera' },
  { pattern: /Firefox\/|FxiOS/, label: 'Firefox' },
  { pattern: /Chrome\/|CriOS/, label: 'Chrome' },
  { pattern: /Safari\//, label: 'Safari' },
  { pattern: null, label: 'Browser' },
];

/**
 * The operating-system family named in a User-Agent string. Android and iOS are matched
 * before Linux and macOS, because their User-Agents also contain "Linux" / "Mac OS X".
 */
const OS_LABEL_TABLE: readonly UserAgentLabelRule[] = [
  { pattern: /Android/, label: 'Android' },
  { pattern: /iPhone|iPad|iPod/, label: 'iOS' },
  { pattern: /Windows/, label: 'Windows' },
  { pattern: /Mac OS X|Macintosh/, label: 'macOS' },
  { pattern: /Linux|X11/, label: 'Linux' },
  { pattern: null, label: 'Unknown system' },
];

const detectBrowserName = (userAgent: string): string =>
  firstMatchingLabel(userAgent, BROWSER_LABEL_TABLE);

const detectOsName = (userAgent: string): string => firstMatchingLabel(userAgent, OS_LABEL_TABLE);

/**
 * Derives a human-readable default device name from a User-Agent string, e.g. "Chrome · Linux".
 * Deliberately coarse — the browser family and the OS family only — so the name carries
 * neither a version number nor anything that identifies the machine, which is what makes it
 * safe to publish to the server when the user never names the device themselves.
 */
const deriveDefaultDeviceName = (userAgent: string): string =>
  `${detectBrowserName(userAgent)} · ${detectOsName(userAgent)}`;

/** The effective name for a stored value: the trimmed stored name, or the derived default. */
export const resolveDeviceName = (stored: string | null): string =>
  stored !== null && stored.trim().length > 0
    ? stored.trim()
    : deriveDefaultDeviceName(readUserAgent());

/**
 * Reads this device's name straight from localStorage, without React. An unset or blank
 * stored name answers the User-Agent-derived default, so the device always has a name.
 */
export const readDeviceName = (): string => {
  try {
    return resolveDeviceName(localStorage.getItem(MCP_DEVICE_NAME_STORAGE_KEY));
  } catch {
    return resolveDeviceName(null);
  }
};
