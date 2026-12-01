import type { Clock, Project, ProjectSession, ProviderModelOption, SessionHostLease, SessionHostsSnapshot, VoiceClientAssetPaths } from '@/shared/types';

//----------------- DOCUMENT TITLE ------------

/** Browser tab title shown when no project or session is selected. Private to the title helpers. */
const DEFAULT_PAGE_TITLE = 'Cloudpit';

/**
 * Resolves the human-readable label for a session, accounting for Cursor sessions that
 * carry a `name` instead of the summary the other providers return.
 */
export const getSessionTitle = (session: ProjectSession): string => {
  if (session.__provider === 'cursor') {
    return (session.name as string) || 'Untitled Session';
  }

  return (session.summary as string) || 'New Session';
};

/**
 * Builds the browser tab title for the current selection: the session title when one is
 * open, otherwise the project name, otherwise the app name.
 */
export const getPageTitle = (
  selectedProject: Project | null,
  selectedSession: ProjectSession | null,
): string => {
  if (selectedSession) {
    return getSessionTitle(selectedSession);
  }

  const displayName = selectedProject?.displayName?.trim();
  return displayName ? `${displayName} - ${DEFAULT_PAGE_TITLE}` : DEFAULT_PAGE_TITLE;
};

// ---------------------------

//----------------- SESSION HOST HELD WORK ------------

/**
 * The held-work leases on one session's live host, in listing order.
 *
 * "Held work" is the two lease kinds that outlive the turn that started them —
 * a background task and a monitor — and is the whole set the resident pill
 * counts. It used to be what the transcript's background-task strip drew, but
 * that surface is retired: the activity dock's panel reads the session's own
 * task table, which is a different source, so the pill is the one reader left.
 * Derived from the `snapshot` argument rather than a hook so the reader does not
 * add an export to the hook module (a second export there would red every test
 * that mocks the hook wholesale). Read off the *listing*, not the transcript: the
 * work is a fact about the process the host layer holds, and the transcript only
 * knows it if a model happened to write it down.
 *
 * A session with no live host — or no session at all — has no held work and
 * answers with an empty list, not null: the caller's next question is always
 * "how many", and "no host" and "a host holding nothing" answer it the same way.
 */
export function findBackgroundTaskLeases(
  snapshot: SessionHostsSnapshot | null,
  appSessionId: string | null,
): Array<Extract<SessionHostLease, { kind: 'background-task' | 'monitor' }>> {
  if (!snapshot || !appSessionId) {
    return [];
  }
  for (const host of snapshot.hosts) {
    // A closed host keeps its bindings as the record of who it was serving, so
    // treating one as live would report work no process is holding any more.
    if (host.state === 'closed') {
      continue;
    }
    const binding = host.bindings.find((candidate) => candidate.appSessionId === appSessionId);
    if (binding) {
      return binding.leases.filter(
        (lease): lease is Extract<SessionHostLease, { kind: 'background-task' | 'monitor' }> =>
          lease.kind === 'background-task' || lease.kind === 'monitor',
      );
    }
  }
  return [];
}

//----------------- VOICE CLIENT ASSET PATHS ------------

/** The model-directory file names the server whitelists; the browser asks for exactly these two. */
const VOICE_CLIENT_MODEL_FILE = 'model.int8.onnx';
const VOICE_CLIENT_TOKENS_FILE = 'tokens.txt';

/**
 * Normalises Vite's `BASE_URL` into a leading-and-trailing-slash prefix, so concatenating a path onto
 * it can neither drop nor double a separator: `/`, `/sub/` and a bare `sub` all come out safe.
 */
function voiceClientBasePrefix(baseUrl: string | undefined): string {
  const raw = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  if (raw === '' || raw === '/') return '/';
  return `${raw.startsWith('/') ? '' : '/'}${raw.replace(/\/+$/, '')}/`;
}

/**
 * The same-origin URLs the browser recogniser loads, all under one `BASE_URL` prefix.
 *
 * Use it wherever the client ASR path needs the model, the token list or the runtime: the server
 * serves the model directory at `/voice-client/model` and the `onnxruntime-web` distribution at
 * `/voice-client/ort`, and deriving both from `import.meta.env.BASE_URL` is what keeps a sub-path
 * deployment (`docs/nginx-subpath-template.conf`) working. Pass the raw `import.meta.env.BASE_URL`; a
 * missing or blank value is treated as the site root rather than producing a protocol-relative URL.
 */
export function voiceClientAssetPaths(baseUrl: string | undefined): VoiceClientAssetPaths {
  const prefix = voiceClientBasePrefix(baseUrl);
  return {
    modelUrl: `${prefix}voice-client/model/${VOICE_CLIENT_MODEL_FILE}`,
    tokensUrl: `${prefix}voice-client/model/${VOICE_CLIENT_TOKENS_FILE}`,
    ortScriptUrl: `${prefix}voice-client/ort/ort.wasm.min.mjs`,
    ortWasmPaths: `${prefix}voice-client/ort/`,
  };
}

// ---------------------------

//----------------- MODEL SELECTION IDENTITY ------------

/**
 * Reads the upstream provider id a catalog row or a stored selection names.
 *
 * Blank counts as absent: that is the "bare" identity, which inherits the provider's own
 * default. Used by the new-session model picker, where two rows may share a model id and
 * differ only by this field.
 */
export function readModelProviderId(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The upstream provider id one catalog row carries.
 *
 * `modelProviderId` is the catalog's own identity field. A custom entry from a catalog that
 * predates it carries the same fact as `config.codexProviderId`, so that is read as a
 * fallback rather than requiring the server to publish the identity twice.
 */
export function readModelOptionProviderId(option: ProviderModelOption): string | null {
  return readModelProviderId(option.modelProviderId)
    ?? readModelProviderId(option.config?.codexProviderId);
}

/**
 * A catalog row's model name with the server's ` · provider` display suffix removed.
 *
 * The server appends the provider id to a bound row's label so two rows sharing a display
 * name stay distinguishable. The pickers compose their own `name (provider)` form from the
 * identity fields instead, so keeping the server's suffix too would print the id twice.
 */
export function modelOptionDisplayName(
  option: ProviderModelOption,
  providerId: string | null,
): string {
  const label = option.label || option.value;
  const suffix = providerId === null ? null : ` · ${providerId}`;
  return suffix !== null && label.endsWith(suffix)
    ? label.slice(0, -suffix.length)
    : label;
}

// ---------------------------

//----------------- TIMESTAMP FORMATTING ------------

/**
 * Parses an ISO timestamp to epoch milliseconds, or `null` when it is absent/unparseable.
 *
 * This is the ONE coercion the browser tree uses. `QuayPanel` and its `timelineMapping` sibling
 * each carried a byte-identical private copy: a timestamp either names an instant or it does not,
 * and two spellings of that reading is how the tab and the cockpit could start disagreeing about
 * a malformed value. `Date.parse` reports a missing, blank, or unparseable value the same way
 * (`NaN`), so the caller does not pre-trim.
 */
export function epochMsFromIso(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Renders an ISO timestamp as a locale-aware relative reading ("3 hours ago").
 *
 * Use it wherever an absolute instant would make the reader do the arithmetic — the architecture
 * panel's analysis time and the mention hits' message times. `locale` is the INTERFACE language
 * (`i18n.language`), not the browser's, so the reading matches the surrounding labels. An
 * unparseable or missing timestamp reads `unknown` rather than throwing.
 */
export function formatRelativeTime(iso: string | null, locale: string): string {
  if (iso === null) return 'unknown';
  const analysed = Date.parse(iso);
  if (Number.isNaN(analysed)) return 'unknown';
  const seconds = Math.round((analysed - Date.now()) / 1000);
  const steps: readonly [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31536000],
    ['month', 2592000],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
    ['second', 1],
  ];
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size || unit === 'second') {
      return formatter.format(Math.round(seconds / size), unit);
    }
  }
  return formatter.format(seconds, 'second');
}

/**
 * The precise local instant behind a relative reading, for a `<time>` element's title attribute.
 *
 * Returns `undefined` for a missing or unparseable timestamp so callers can omit the attribute.
 */
export function formatAbsoluteTime(iso: string | null, locale: string): string | undefined {
  if (iso === null) return undefined;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toLocaleString(locale);
}

// ---------------------------

//----------------- INJECTABLE CLOCK ------------

/**
 * The browser's real clock, matching {@link Clock}.
 *
 * Use it as the fallback in a controller's dependency seam: production gets this
 * object, and a test injects a fake with the same five members instead.
 */
export const defaultClock: Clock = {
  setTimeout: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  setInterval: (callback, milliseconds) => globalThis.setInterval(callback, milliseconds),
  clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
  now: () => Date.now(),
};

// ---------------------------

//----------------- SPLIT CONCERN MODULES ------------

// The remaining utility concerns live in the sibling `utils/` package, split out of this
// file so the `shared` god-package entity budget (`tooManyEntities`, threshold 50) counts
// them under `shared/utils` instead of the `shared` root.
//
// The modules kept ABOVE are the ones that import a type from `@/shared/types`. A
// `shared/utils` concern file importing that type creates the directory edge
// `shared/utils -> shared`; combined with this file's `shared -> shared/utils` re-export
// edge that is a DIRECTORY SCC (`shared <-> shared/utils`) the import-cycle ratchet would
// red. Keeping the type-dependent helpers here leaves `shared/utils` with no outbound edge
// to `shared` (its modules import only bare packages and types of their own), so the split
// adds no cycle. The `shared` root's entity count is 35 at this split — still below the
// 50 threshold this task exists to restore.
export * from '@/shared/utils/index.js';
