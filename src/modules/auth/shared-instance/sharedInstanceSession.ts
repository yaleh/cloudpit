/**
 * Shared-instance browser session plumbing (GOAL-067 / MU-07).
 *
 * `useSharedInstanceSession` probes whether the server is a shared instance and, if
 * so, carries the mode, role and CSRF token the login form and Owner screen need.
 * The request/CSRF contract itself lives in `sharedInstanceRequest.ts`.
 *
 * OPT-IN DETECTION. A 404 (or an HTML SPA fallback) keeps the single-user install on
 * the existing JWT path; a 401 is a shared instance with no live cookie; a 200 is a
 * live cookie. The hook never treats an unreachable probe as a login wall.
 *
 * NO SECRETS IN THE WRONG PLACE: the session cookie stays HttpOnly. Only the CSRF
 * token the server issued and the public account (for a same-tab reload) are kept
 * in sessionStorage; both are cleared on logout.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { AuthActionResult, AuthUser } from '@/modules/auth/shared-instance/authResponse';
import {
  SHARED_INSTANCE_PATHS,
  fetchSharedInstance,
  readSharedInstancePayload,
} from '@/modules/auth/shared-instance/sharedInstanceRequest';
import { passwordFailureCode, requestPasswordChange } from '@/modules/auth/shared-instance/sharedInstancePassword';
import type { PasswordChangeResult } from '@/modules/auth/shared-instance/sharedInstancePassword';
import { SHARED_INSTANCE_CSRF_STORAGE_KEY } from '@/shared/authToken';

/** The three shared-instance roles (GOAL-067). */
export type SharedInstanceRole = 'reader' | 'writer' | 'owner';

/** Per-tab copies of the server's login answer; the session cookie itself stays HttpOnly. */
const SHARED_INSTANCE_IDENTITY_STORAGE_KEY = 'shared-instance-identity';

type SharedInstanceProbeResult = 'shared-authenticated' | 'shared-unauthenticated' | 'single-user';

type SharedInstanceIdentity = {
  user: AuthUser;
  role: SharedInstanceRole;
};

type SharedInstanceSessionPayload = {
  success?: boolean;
  principal?: { userId?: string; role?: string; authMethod?: string };
};

type SharedInstanceLoginPayload = {
  success?: boolean;
  user?: AuthUser & { id?: number | string; role?: string };
  role?: string;
  csrfToken?: string;
};

/** @returns true when `value` names one of the three shared-instance roles. */
export function isSharedInstanceRole(value: unknown): value is SharedInstanceRole {
  return value === 'reader' || value === 'writer' || value === 'owner';
}

/**
 * The four verdicts an ongoing `/api/shared-instance/session` revalidation can
 * produce.
 *
 * Only `lapsed` (HTTP 401) is evidence the credential is gone. A `denied` 4xx
 * (an ordinary authorization refusal such as the gate's 403) and an
 * `unavailable` 5xx/transport failure are NOT: treating either as a lapse would
 * sign a user out over a permission denial or a transient outage, exactly the
 * defect the single-user self-check learned to avoid. `valid` is a live session.
 */
export type SharedSessionProbeVerdict = 'valid' | 'lapsed' | 'denied' | 'unavailable';

/**
 * Classifies one session-probe answer. Kept pure so the request path, the hook
 * and the focused test all read ONE rule instead of three branches.
 */
export function classifySharedSessionProbe(status: number): SharedSessionProbeVerdict {
  if (status >= 200 && status < 300) return 'valid';
  if (status === 401) return 'lapsed';
  if (status >= 400 && status < 500) return 'denied';
  return 'unavailable';
}

function readSessionValue(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSessionValue(key: string, value: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (value === null) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, value);
    }
  } catch {
    // Storage can be disabled (private mode); in-memory state still carries the session.
  }
}

function readStoredSharedIdentity(): SharedInstanceIdentity | null {
  const raw = readSessionValue(SHARED_INSTANCE_IDENTITY_STORAGE_KEY);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SharedInstanceIdentity>;
    if (
      typeof parsed.user !== 'object'
      || parsed.user === null
      || typeof parsed.user.username !== 'string'
      || !isSharedInstanceRole(parsed.role)
    ) {
      return null;
    }
    return { user: parsed.user, role: parsed.role };
  } catch {
    return null;
  }
}

export type SharedInstanceSession = ReturnType<typeof useSharedInstanceSession>;

/**
 * Probes the one endpoint only a shared-instance server mounts and carries the
 * resulting mode, role and CSRF token. `onUserAdopted` lets AuthContext put the
 * account into its own `user` state without this hook owning that state.
 */
export function useSharedInstanceSession(options: {
  onUserAdopted: (user: AuthUser) => void;
  /**
   * Called when a revalidation proves the server no longer accepts the cookie.
   * The hook has already dropped the per-tab identity/CSRF copies by then; this
   * lets the owning auth provider clear `user` and show the login state.
   */
  onSessionLapsed?: () => void;
}) {
  const { t } = useTranslation('auth');
  // `null` = the one-time probe has not answered yet; only `false` starts the
  // classic JWT self-check.
  const [mode, setMode] = useState<boolean | null>(null);
  const [role, setRole] = useState<SharedInstanceRole | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const csrfRef = useRef<string | null>(null);
  const onUserAdoptedRef = useRef(options.onUserAdopted);
  const onSessionLapsedRef = useRef(options.onSessionLapsed);

  useEffect(() => {
    onUserAdoptedRef.current = options.onUserAdopted;
  }, [options.onUserAdopted]);

  useEffect(() => {
    onSessionLapsedRef.current = options.onSessionLapsed;
  }, [options.onSessionLapsed]);

  const adopt = useCallback((identity: SharedInstanceIdentity, nextCsrfToken: string) => {
    setRole(identity.role);
    setCsrfToken(nextCsrfToken);
    csrfRef.current = nextCsrfToken;
    writeSessionValue(SHARED_INSTANCE_IDENTITY_STORAGE_KEY, JSON.stringify(identity));
    writeSessionValue(SHARED_INSTANCE_CSRF_STORAGE_KEY, nextCsrfToken);
    onUserAdoptedRef.current(identity.user);
  }, []);

  const clear = useCallback(() => {
    csrfRef.current = null;
    setRole(null);
    setCsrfToken(null);
    writeSessionValue(SHARED_INSTANCE_IDENTITY_STORAGE_KEY, null);
    writeSessionValue(SHARED_INSTANCE_CSRF_STORAGE_KEY, null);
  }, []);

  const detect = useCallback(async (): Promise<SharedInstanceProbeResult> => {
    try {
      const response = await fetch(SHARED_INSTANCE_PATHS.session, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (response.status === 401) return 'shared-unauthenticated';
      if (!response.ok) return 'single-user';
      const payload = await readSharedInstancePayload<SharedInstanceSessionPayload>(response);
      if (!payload?.principal || !isSharedInstanceRole(payload.principal.role)) {
        return 'single-user';
      }
      return 'shared-authenticated';
    } catch {
      // An unreachable probe must not invent a login wall on a single-user install.
      return 'single-user';
    }
  }, []);

  /**
   * Re-checks the LIVE cookie session. Used when the transport has to decide
   * whether a closed/stale socket may be reopened: a 401 means the server has
   * ended this session (logout, revoke, disable, password change) and the tab
   * must leave the authenticated UI, while a 403 authorization denial or a
   * 5xx/transport failure must leave the session exactly as it is.
   *
   * The per-tab identity/CSRF copies are cleared BEFORE `onSessionLapsed` runs,
   * so the login screen never resumes a stale principal. Only a 401 clears.
   */
  const revalidate = useCallback(async (): Promise<SharedSessionProbeVerdict> => {
    try {
      const response = await fetch(SHARED_INSTANCE_PATHS.session, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      const verdict = classifySharedSessionProbe(response.status);
      if (verdict === 'lapsed') {
        clear();
        onSessionLapsedRef.current?.();
      }
      return verdict;
    } catch {
      // Unreachable / aborted: the credential was not refused, so it is kept.
      return 'unavailable';
    }
  }, [clear]);

  useEffect(() => {
    if (mode !== null) return undefined;
    let cancelled = false;
    void (async () => {
      const result = await detect();
      if (cancelled) return;
      if (result === 'single-user') {
        setMode(false);
        return;
      }
      setMode(true);
      if (result === 'shared-authenticated') {
        const identity = readStoredSharedIdentity();
        const storedCsrf = readSessionValue(SHARED_INSTANCE_CSRF_STORAGE_KEY);
        // A cookie from another tab has no matching per-tab CSRF copy. Asking for the
        // password again is the honest state: without the token no unsafe action can
        // pass the server's CSRF check.
        if (identity !== null && storedCsrf !== null) {
          adopt(identity, storedCsrf);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [adopt, detect, mode]);

  const login = useCallback(
    async (username: string, password: string): Promise<AuthActionResult> => {
      try {
        const response = await fetchSharedInstance(SHARED_INSTANCE_PATHS.login, {
          method: 'POST',
          body: { username, password },
        });
        const payload = await readSharedInstancePayload<SharedInstanceLoginPayload>(response);
        const nextRole = payload?.role ?? payload?.user?.role;
        if (
          !response.ok
          || !payload?.user
          || typeof payload.csrfToken !== 'string'
          || payload.csrfToken.length === 0
          || !isSharedInstanceRole(nextRole)
        ) {
          // ONE message for an unknown username, a wrong password and a disabled
          // account: the server already answers a single opaque 401, and the UI must
          // not add an enumeration oracle on top of it.
          const error = response.status === 401
            ? t('login.errors.invalidCredentials')
            : t('login.errors.networkError');
          return { success: false, error };
        }
        adopt({ user: payload.user, role: nextRole }, payload.csrfToken);
        return { success: true };
      } catch {
        return { success: false, error: t('login.errors.networkError') };
      }
    },
    [adopt, t],
  );

  const logout = useCallback(() => {
    const issuedCsrfToken = csrfRef.current;
    clear();
    void fetchSharedInstance(SHARED_INSTANCE_PATHS.logout, {
      method: 'POST',
      csrfToken: issuedCsrfToken,
    }).catch(() => undefined);
  }, [clear]);

  /**
   * Self-service password change. Success re-signs THIS browser (new cookie +
   * CSRF); a wrong current password is a 400 the form renders inline, never a
   * logout, while a 401 is the session itself being refused.
   */
  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string): Promise<PasswordChangeResult> => {
      try {
        const result = await requestPasswordChange(currentPassword, newPassword, csrfRef.current);
        if (result.status === 401) {
          // The session itself was refused: drop the per-tab copies and let the
          // provider report the lapse. A wrong current password never reaches here.
          clear();
          return { success: false, code: 'sessionExpired', error: t('errors.sessionExpired') };
        }
        if (result.status >= 200 && result.status < 300 && result.user !== null
          && result.csrfToken !== null && isSharedInstanceRole(result.role)) {
          adopt({ user: result.user, role: result.role }, result.csrfToken);
          return { success: true };
        }
        return {
          success: false,
          code: result.status === 400 ? passwordFailureCode(result.code) : 'unknown',
          error: result.message ?? t('errors.networkError'),
        };
      } catch {
        return { success: false, code: 'network', error: t('errors.networkError') };
      }
    },
    [adopt, clear, t],
  );

  return { mode, role, csrfToken, login, logout, changePassword, revalidate };
}
