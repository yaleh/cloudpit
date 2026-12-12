import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

import { isFileIndexEntry } from '@/modules/file-tree/utils/fileIndexEntry';
import { api } from '@/shared/api';

/**
 * One file in a project's flat index.
 *
 * `path` is absolute and `name` is its basename, so a consumer can match on
 * either without re-deriving the parent.
 */
export type ProjectFileIndexEntry = {
  name: string;
  path: string;
};

export type UseProjectFileIndexResult = {
  files: ProjectFileIndexEntry[];
  loading: boolean;
};

/** How long a settled index is served before the next read revalidates it. */
const INDEX_CACHE_MAX_AGE_MS = 15_000;
/** How long a failed revalidation waits before another is attempted. */
const FAILURE_RETRY_MAX_AGE_MS = 30_000;

type ProjectFileIndexSnapshot = {
  files: ProjectFileIndexEntry[];
  loading: boolean;
};

type ProjectFileIndexStore = {
  files: ProjectFileIndexEntry[];
  /** The response's ETag, replayed as `If-None-Match` on the next read. */
  etag: string | null;
  /** True once a request settled (200 or 304), so `files` is a real answer. */
  hasSettled: boolean;
  /** When the current files/etag pair was last confirmed; 0 means stale. */
  settledAt: number;
  /** When the last revalidation failed; null after a success or before one. */
  failedAt: number | null;
  /** The in-flight request every reader joins, or null. */
  pending: Promise<ProjectFileIndexEntry[]> | null;
  /** Snapshot handed to `useSyncExternalStore`; replaced only when it changes. */
  snapshot: ProjectFileIndexSnapshot;
  listeners: Set<() => void>;
};

// One store per project for the whole session. The index used to be a single
// promise cached for the page lifetime, so a file committed outside the app —
// or written by an agent — never appeared in @-mentions without a reload. The
// store keeps the last list (consumers never see it blank during a refresh),
// revalidates with a conditional request on the TTL or an explicit activation,
// and publishes the new list to every mounted consumer.
const indexStores = new Map<string, ProjectFileIndexStore>();

const EMPTY_SNAPSHOT: ProjectFileIndexSnapshot = { files: [], loading: false };

function readResponseEtag(response: Response): string | null {
  // Test doubles and non-2xx responses may not carry headers.
  return response.headers?.get?.('ETag') ?? null;
}

function publish(store: ProjectFileIndexStore): void {
  const nextFiles = store.files;
  const nextLoading = store.pending !== null;
  if (nextFiles !== store.snapshot.files || nextLoading !== store.snapshot.loading) {
    store.snapshot = { files: nextFiles, loading: nextLoading };
  }
  for (const listener of store.listeners) {
    listener();
  }
}

function getOrCreateStore(projectId: string): ProjectFileIndexStore {
  const existing = indexStores.get(projectId);
  if (existing) return existing;

  const created: ProjectFileIndexStore = {
    files: [],
    etag: null,
    hasSettled: false,
    settledAt: 0,
    failedAt: null,
    pending: null,
    snapshot: EMPTY_SNAPSHOT,
    listeners: new Set(),
  };
  indexStores.set(projectId, created);
  return created;
}

/**
 * One request for one project's index, conditional on the last ETag.
 *
 * Never rejects: a failed request resolves to the list it already had, and a
 * 304 (which `response.ok` reports as false) keeps the same array reference.
 */
async function fetchProjectFileIndex(projectId: string, store: ProjectFileIndexStore): Promise<ProjectFileIndexEntry[]> {
  const etag = store.etag;
  try {
    const response = etag
      ? await api.getFileIndex(projectId, { headers: { 'If-None-Match': etag } })
      : await api.getFileIndex(projectId);

    if (response.status === 304) {
      // Not modified: the array every consumer already holds is still correct.
      store.hasSettled = true;
      store.settledAt = Date.now();
      store.failedAt = null;
      return store.files;
    }

    if (!response.ok) {
      throw new Error(`file index request failed with status ${response.status}`);
    }

    const payload = (await response.json()) as { files?: unknown };
    const files = Array.isArray(payload?.files)
      ? payload.files.filter(isFileIndexEntry).map(({ name, path }) => ({ name, path }))
      : [];
    store.files = files;
    store.etag = readResponseEtag(response);
    store.hasSettled = true;
    store.settledAt = Date.now();
    store.failedAt = null;
    return files;
  } catch {
    // Keep the last list: a transient failure must not empty the dropdown.
    store.failedAt = Date.now();
    return store.files;
  }
}

/** Starts (or joins) one request and publishes its settlement. */
function beginLoad(projectId: string, store: ProjectFileIndexStore): Promise<ProjectFileIndexEntry[]> {
  if (store.pending) return store.pending;

  store.pending = (async () => {
    try {
      return await fetchProjectFileIndex(projectId, store);
    } finally {
      store.pending = null;
      publish(store);
    }
  })();

  publish(store);
  return store.pending;
}

/** True when a recent failure still suppresses another automatic attempt. */
function inFailureBackoff(store: ProjectFileIndexStore, now: number): boolean {
  return store.failedAt !== null && now - store.failedAt < FAILURE_RETRY_MAX_AGE_MS;
}

export type LoadProjectFileIndexOptions = {
  /**
   * Wait for a fresh answer instead of returning the stale list immediately.
   * Bare-filename resolution uses this: it resolves a name that may have just
   * been written, so the old list would resolve to the wrong file (or none).
   */
  fresh?: boolean;
};

/**
 * The project's flat file index, refreshing in the background when stale.
 *
 * Readings:
 *  - never loaded: the request is awaited (there is nothing to show yet);
 *  - settled inside the TTL: served from memory, one request for all consumers;
 *  - settled outside the TTL: the stale list is returned at once and a
 *    conditional revalidation runs (stale-while-revalidate);
 *  - `fresh: true` (or a hit on the 30s failure backoff): the caller awaits the
 *    revalidation rather than receiving the old list.
 *
 * Never rejects: every failure settles to the list the project already had.
 */
export function loadProjectFileIndex(
  projectId: string,
  options: LoadProjectFileIndexOptions = {},
): Promise<ProjectFileIndexEntry[]> {
  const store = getOrCreateStore(projectId);
  const now = Date.now();
  const fresh = options.fresh === true;

  if (store.pending) {
    // A fresh caller (or one with no answer to fall back on) waits for it.
    return fresh || !store.hasSettled ? store.pending : Promise.resolve(store.files);
  }

  if (!store.hasSettled) {
    // Nothing has ever settled for this project; there is no stale answer.
    return beginLoad(projectId, store);
  }

  if (!fresh && now - store.settledAt < INDEX_CACHE_MAX_AGE_MS) {
    return Promise.resolve(store.files);
  }

  if (!fresh && inFailureBackoff(store, now)) {
    return Promise.resolve(store.files);
  }

  const started = beginLoad(projectId, store);
  return fresh ? started : Promise.resolve(store.files);
}

/**
 * Revalidates one project now, skipping the TTL (and the failure backoff).
 *
 * This is the activation primitive: entering @-mention mode, opening the
 * command palette, or resolving a bare filename asks for the current index
 * rather than the one this tab loaded hours ago.
 */
export function refreshProjectFileIndex(projectId: string): Promise<ProjectFileIndexEntry[]> {
  return beginLoad(projectId, getOrCreateStore(projectId));
}

/**
 * Marks one project's index stale without fetching.
 *
 * The array stays in place (an idle turn must not blank the mention dropdown),
 * every mounted consumer is notified, and the next activation pays one shared
 * revalidation. Used by turn completion and the Files-tab refresh.
 */
export function invalidateProjectFileIndex(projectId: string): void {
  const store = indexStores.get(projectId);
  if (!store) return;

  store.settledAt = 0;
  // A user-visible file change should be retried on the next activation even
  // if an earlier revalidation failed a moment ago.
  store.failedAt = null;
  publish(store);
}

/**
 * The project id an index operation belongs to for one session.
 *
 * A session can arrive from a project-scoped listing, where `__projectId` is
 * the only link to its project; the selected project is the fallback when the
 * session does not carry one.
 */
export function resolveFileIndexProjectId(
  session: { __projectId?: string | null } | null | undefined,
  project: { projectId?: string | null } | null | undefined,
): string | null {
  return session?.__projectId ?? project?.projectId ?? null;
}

/**
 * Subscribes one consumer to the shared project file index.
 *
 * `enabled` lets a consumer that only needs the index on demand (command
 * palette) stay quiet until it does. The first render for a project reads the
 * cached list; every later activation (enabled false→true, or a project
 * switch) revalidates it, so a tab that was open before an external write sees
 * the new files without a reload.
 */
export function useProjectFileIndex(
  projectId: string | null | undefined,
  enabled = true,
): UseProjectFileIndexResult {
  const activeProjectId = enabled ? (projectId ?? null) : null;
  // `undefined` is "this hook has not run yet"; null is "ran while no project
  // was active". Only the second is an activation when a project returns.
  const previousProjectIdRef = useRef<string | null | undefined>(undefined);

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!activeProjectId) return () => undefined;
      const store = getOrCreateStore(activeProjectId);
      store.listeners.add(listener);
      return () => {
        store.listeners.delete(listener);
      };
    },
    [activeProjectId],
  );

  const getSnapshot = useCallback(
    () => (activeProjectId ? getOrCreateStore(activeProjectId).snapshot : EMPTY_SNAPSHOT),
    [activeProjectId],
  );

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    const previousProjectId = previousProjectIdRef.current;
    previousProjectIdRef.current = activeProjectId;

    if (!activeProjectId) {
      return;
    }

    // First render and a StrictMode effect replay both just read the cache; an
    // activation after the hook already ran (or a project switch) revalidates.
    if (previousProjectId === undefined || previousProjectId === activeProjectId) {
      void loadProjectFileIndex(activeProjectId);
      return;
    }

    void refreshProjectFileIndex(activeProjectId);
  }, [activeProjectId]);

  return {
    files: activeProjectId ? snapshot.files : [],
    loading: activeProjectId ? snapshot.loading : false,
  };
}
