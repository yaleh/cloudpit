/**
 * The self-service password-change request surface (PW-03).
 *
 * React-free, like `sharedInstanceRequest.ts`, so the session hook, the Account
 * tab and its tests share ONE reading of the HTTP contract. The request needs the
 * CSRF token the login issued; the server re-signs the browser on success.
 *
 * A wrong current password is a 400 VALIDATION answer, not an expired session:
 * only a 401 takes the expiry path, and this module keeps the two apart by
 * returning the status rather than deciding for the caller.
 */

import type { AuthUser } from '@/modules/auth/shared-instance/authResponse';
import {
  SHARED_INSTANCE_PATHS,
  fetchSharedInstance,
  readSharedInstancePayload,
} from '@/modules/auth/shared-instance/sharedInstanceRequest';

/** The failure classes the Account form renders inline. */
export type PasswordChangeFailureCode =
  | 'invalidCurrent'
  | 'policy'
  | 'sessionExpired'
  | 'network'
  | 'unknown';

export type PasswordChangeResult =
  | { success: true }
  | { success: false; code: PasswordChangeFailureCode; error: string };

/** The normalized answer: HTTP status plus the fields the caller may adopt. */
export type PasswordChangeRequest = {
  status: number;
  user: AuthUser | null;
  role: string | null;
  csrfToken: string | null;
  code: string | null;
  message: string | null;
};

type SharedInstancePasswordPayload = {
  success?: boolean;
  user?: AuthUser & { id?: number | string; role?: string };
  role?: string;
  csrfToken?: string;
  error?: { code?: unknown; message?: unknown } | string;
};

/** Reads the structured `{ error: { code, message } }` envelope, tolerating a plain string. */
function readPasswordError(error: unknown): { code: string | null; message: string | null } {
  if (typeof error === 'string') return { code: null, message: error.length > 0 ? error : null };
  if (typeof error !== 'object' || error === null) return { code: null, message: null };
  const code = 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : null;
  const message = 'message' in error && typeof (error as { message?: unknown }).message === 'string'
    ? (error as { message: string }).message
    : null;
  return { code, message: message !== null && message.length > 0 ? message : null };
}

/**
 * A 400 from the password route is a VALIDATION answer: a wrong current password
 * and a policy refusal both stay on the page. Only the caller's distinct 401
 * branch takes the expiry path.
 */
export function passwordFailureCode(code: string | null): PasswordChangeFailureCode {
  switch (code) {
    case 'SHARED_INSTANCE_PASSWORD_CURRENT_INVALID':
      return 'invalidCurrent';
    case 'SHARED_INSTANCE_PASSWORD_REQUIRED':
    case 'SHARED_INSTANCE_PASSWORD_TOO_SHORT':
    case 'SHARED_INSTANCE_PASSWORD_UNCHANGED':
      return 'policy';
    default:
      return 'unknown';
  }
}

/** Sends the change and normalizes both success and failure bodies. */
export async function requestPasswordChange(
  currentPassword: string,
  newPassword: string,
  csrfToken: string | null,
): Promise<PasswordChangeRequest> {
  const response = await fetchSharedInstance(SHARED_INSTANCE_PATHS.password, {
    method: 'POST',
    body: { currentPassword, newPassword },
    csrfToken,
  });
  const payload = await readSharedInstancePayload<SharedInstancePasswordPayload>(response);
  const { code, message } = readPasswordError(payload?.error);
  return {
    status: response.status,
    user: payload?.user ?? null,
    role: payload?.role ?? payload?.user?.role ?? null,
    csrfToken: typeof payload?.csrfToken === 'string' && payload.csrfToken.length > 0 ? payload.csrfToken : null,
    code,
    message,
  };
}
