/**
 * The shared-instance access reading the reader UI consumes (GOAL-067 / MU-08).
 *
 * MU-07 owns login and the account screen; this module is only the read side: which
 * role the browser is holding and what that role may do to the product UI. The one
 * server answer it needs is `/api/shared-instance/session`, whose principal carries
 * the same role vocabulary the server gate reads (`server/modules/auth/shared-instance/contract.ts`).
 *
 * SINGLE-USER IS THE DEFAULT AND STAYS UNCHANGED. An unmounted endpoint, an HTML SPA
 * fallback and an unreachable probe all resolve to `mode: 'single-user'`, which is
 * not a restricted layout: every existing control renders exactly as it did before.
 * Only an explicit shared-instance principal narrows anything, and only a `reader`
 * narrows it. Hiding a control is never the authorization: the server gate
 * (MU-02/MU-03, and the REST/WS adapters MU-04/MU-05 mount) refuses the request
 * regardless.
 *
 * It lives in the frontend shared tree because every feature module that renders a
 * write control reads the same answer, and the module-boundary rule forbids one
 * feature module from reaching into another's internals for it. The context has a
 * single-user default value, so a component rendered on its own — a unit harness, the
 * standalone architecture page — keeps the historical UI without mounting a provider.
 */

import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import { SETTINGS_MAIN_TABS } from '@/shared/settingsTabRegistry';
import type { SettingsMainTab } from '@/shared/types';

/** The three local roles, matching the server contract's `ROLES`. */
export const SHARED_INSTANCE_ROLES = ['reader', 'writer', 'owner'] as const;
export type SharedInstanceRole = (typeof SHARED_INSTANCE_ROLES)[number];

/** @returns true when `value` names one of the three roles. */
export function isSharedInstanceRole(value: unknown): value is SharedInstanceRole {
  return typeof value === 'string' && (SHARED_INSTANCE_ROLES as readonly string[]).includes(value);
}

export type SharedInstanceAccessMode = 'single-user' | 'shared-instance';

/**
 * What the UI may draw for the current principal. `readOnly` is the only layout
 * decision; `canWrite`/`canManageAccounts` exist so a caller never re-derives it.
 */
export type SharedInstanceAccess = {
  readonly mode: SharedInstanceAccessMode;
  readonly role: SharedInstanceRole | null;
  readonly readOnly: boolean;
  readonly canWrite: boolean;
  readonly canManageAccounts: boolean;
};

/**
 * The one derivation. A shared-instance role narrower than Writer is read-only;
 * anything unresolved (no principal yet, an unknown role) is not narrowed, because
 * inventing a restriction from an unanswered probe would disable the single-user UI.
 */
export function resolveSharedInstanceAccess(
  mode: SharedInstanceAccessMode,
  role: unknown,
): SharedInstanceAccess {
  const sharedInstance = mode === 'shared-instance';
  const resolvedRole = sharedInstance && isSharedInstanceRole(role) ? role : null;
  return {
    mode,
    role: resolvedRole,
    readOnly: sharedInstance && resolvedRole === 'reader',
    canWrite: !sharedInstance || resolvedRole === 'writer' || resolvedRole === 'owner',
    canManageAccounts: sharedInstance && resolvedRole === 'owner',
  };
}

/**
 * Settings a Reader may still open: the personal surfaces (appearance, this device,
 * notifications, API & tokens, own account) plus product information. Changing your
 * own credentials is a local identity operation, not a server project write, so the
 * server route accepts every authenticated role; project and instance administration
 * stays closed.
 *
 * Derived from the one settings registry (`minRole`), not a second list.
 */
export const READER_SETTINGS_TABS: SettingsMainTab[] = SETTINGS_MAIN_TABS
  .filter((tab) => tab.minRole === 'reader')
  .map((tab) => tab.id);

const SINGLE_USER_ACCESS = resolveSharedInstanceAccess('single-user', null);

const SharedInstanceAccessContext = createContext<SharedInstanceAccess>(SINGLE_USER_ACCESS);

/** Mounts the current access reading; absent means single-user (see the header). */
export function SharedInstanceAccessProvider({
  access,
  children,
}: {
  access: SharedInstanceAccess;
  children: ReactNode;
}) {
  return (
    <SharedInstanceAccessContext.Provider value={access}>
      {children}
    </SharedInstanceAccessContext.Provider>
  );
}

/** Reads the current access; the safe default is the unchanged single-user layout. */
export function useSharedInstanceAccess(): SharedInstanceAccess {
  return useContext(SharedInstanceAccessContext);
}

const SHARED_INSTANCE_SESSION_PATH = '/api/shared-instance/session';

type ProbeReading = {
  mode: SharedInstanceAccessMode;
  role: SharedInstanceRole | null;
};

const SINGLE_USER_READING: ProbeReading = { mode: 'single-user', role: null };

/**
 * Probes the shared-instance session endpoint and turns its principal into an access
 * reading. `revision` is the signed-in identity from AuthContext: a login/logout
 * changes it, so the probe re-reads the cookie-bound role instead of keeping the
 * pre-login answer. A 404, an HTML fallback body or a network failure all mean the
 * endpoint is not a shared instance and keep the single-user layout.
 */
export function useSharedInstanceAccessProbe(revision: string): SharedInstanceAccess {
  const [reading, setReading] = useState<ProbeReading>(SINGLE_USER_READING);

  useEffect(() => {
    let cancelled = false;

    const read = async () => {
      try {
        const response = await fetch(SHARED_INSTANCE_SESSION_PATH, {
          headers: { Accept: 'application/json' },
          credentials: 'same-origin',
        });
        if (cancelled) return;
        // A mounted shared-instance endpoint with no session: the mode is on, the
        // principal is not. No role ⇒ nothing narrows until a login answers one.
        if (response.status === 401) {
          setReading({ mode: 'shared-instance', role: null });
          return;
        }
        if (!response.ok) {
          setReading(SINGLE_USER_READING);
          return;
        }
        const payload = (await response.json()) as { principal?: { role?: unknown } };
        if (cancelled) return;
        const role = payload?.principal?.role;
        setReading(isSharedInstanceRole(role)
          ? { mode: 'shared-instance', role }
          : SINGLE_USER_READING);
      } catch {
        // Unreachable / non-JSON: a single-user install must not become a login wall.
        if (!cancelled) setReading(SINGLE_USER_READING);
      }
    };

    void read();
    return () => {
      cancelled = true;
    };
  }, [revision]);

  return resolveSharedInstanceAccess(reading.mode, reading.role);
}
