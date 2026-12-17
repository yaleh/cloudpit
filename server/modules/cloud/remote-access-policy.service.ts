/**
 * The remote-access enable policy: a strong CURRENT password is the gate.
 *
 * Enabling remote access exposes this instance through the Cloudpit tunnel, so
 * the operator must prove two things in one step: they know the current account
 * password (checked through the injected verifier — the same auth-service path
 * every login uses), and that password is strong enough to sit behind a public
 * origin. A weak or default password is refused with a USER-VISIBLE message and
 * nothing is persisted: the record is written only after both checks pass, which
 * is what makes {@link enableRemoteAccess} the one path that can turn the
 * posture on.
 *
 * The verifier is REQUIRED, never optional: an enable path that can be called
 * without proving the current password would be a bypass.
 */
import { errorMessage } from '@/shared/utils.js';

import {
  REMOTE_ACCESS_BIND_HOST,
  normalizeRemoteOrigin,
  writeRemoteAccessRecord,
  type RemoteAccessStoreOptions,
} from './remote-origin.service.js';

/** The shortest password remote access accepts. */
export const MIN_REMOTE_ACCESS_PASSWORD_LENGTH = 12;

/**
 * The shipped/default and well-known initial passwords. Compared case-insensitively
 * after trimming. A default password can be long, which is why this check is
 * separate from the length rule rather than implied by it.
 */
export const DEFAULT_REMOTE_ACCESS_PASSWORDS: readonly string[] = Object.freeze([
  'admin',
  'administrator',
  'password',
  'password1',
  'passw0rd',
  'changeme',
  'change-me',
  'default',
  'letmein',
  'qwerty',
  'cloudpit',
  'cloudcli',
  'claudecodeui',
  '123456',
  '12345678',
  '123456789012',
]);

/** The password-strength arm's own refusal codes. */
export type RemoteAccessPasswordDenial = 'password-empty' | 'password-too-short' | 'default-password';

/** The strength reading: pass, or the user-visible refusal. */
export type PasswordPolicyReading =
  | { ok: true }
  | { ok: false; code: RemoteAccessPasswordDenial; message: string };

/** Every refusal {@link enableRemoteAccess} can return; all are user-visible. */
export type RemoteAccessDenialCode =
  | RemoteAccessPasswordDenial
  | 'invalid-current-password'
  | 'verification-failed'
  | 'invalid-origin'
  | 'settings-write-failed';

/**
 * The non-throwing credential check. Structurally the auth module's
 * `CredentialVerifier` (its success also carries a userId), so production passes
 * that instance unchanged.
 */
export type RemoteAccessPasswordVerifier = (
  username: string,
  password: string,
) => Promise<{ ok: boolean }>;

/** Evaluates the strong-password rule on its own, so a route can pre-check a field. */
export function evaluateRemoteAccessPassword(password: string): PasswordPolicyReading {
  if (password.trim() === '') {
    return {
      ok: false,
      code: 'password-empty',
      message: 'Enter your current password to enable remote access.',
    };
  }
  if (DEFAULT_REMOTE_ACCESS_PASSWORDS.includes(password.trim().toLowerCase())) {
    return {
      ok: false,
      code: 'default-password',
      message:
        'This is a default or well-known password. Change your account password before enabling remote access.',
    };
  }
  if (password.length < MIN_REMOTE_ACCESS_PASSWORD_LENGTH) {
    return {
      ok: false,
      code: 'password-too-short',
      message:
        `Remote access requires a password of at least ${MIN_REMOTE_ACCESS_PASSWORD_LENGTH} characters; ` +
        'the current password is too weak. Change it first.',
    };
  }
  return { ok: true };
}

/** Everything the enable step needs; the store options travel straight to the writer. */
export type EnableRemoteAccessRequest = RemoteAccessStoreOptions & {
  username: string;
  password: string;
  /** The provisioned `https://<slug>.cloudpit.dev` origin. */
  publicOrigin: string;
  verifyCurrentPassword: RemoteAccessPasswordVerifier;
  now?: (() => Date) | undefined;
};

/** The enable result: the persisted posture, or the refusal to show the person. */
export type EnableRemoteAccessResult =
  | {
      ok: true;
      storePath: string;
      publicOrigin: string;
      /** The address the next boot must bind to. */
      bindHost: string;
      /** The next boot sets `TRUST_PROXY=1`; reported so the UI can state the posture. */
      trustProxy: true;
    }
  | { ok: false; code: RemoteAccessDenialCode; message: string };

/**
 * Enables remote access after the strength check and current-password
 * verification both pass. Nothing is written on any refusal, so a weak/default
 * password can never leave an enabled record behind.
 */
export async function enableRemoteAccess(
  request: EnableRemoteAccessRequest,
): Promise<EnableRemoteAccessResult> {
  const strength = evaluateRemoteAccessPassword(request.password);
  if (!strength.ok) {
    return { ok: false, code: strength.code, message: strength.message };
  }

  let verified: { ok: boolean };
  try {
    verified = await request.verifyCurrentPassword(request.username, request.password);
  } catch (failure) {
    return {
      ok: false,
      code: 'verification-failed',
      message: `Could not verify the current password: ${errorMessage(failure)}`,
    };
  }
  if (!verified.ok) {
    return {
      ok: false,
      code: 'invalid-current-password',
      message: 'The current password is incorrect, so remote access was not enabled.',
    };
  }

  let publicOrigin: string;
  try {
    publicOrigin = normalizeRemoteOrigin(request.publicOrigin);
  } catch (failure) {
    return { ok: false, code: 'invalid-origin', message: errorMessage(failure) };
  }

  try {
    const written = writeRemoteAccessRecord({ enabled: true, publicOrigin }, request);
    return {
      ok: true,
      storePath: written.path,
      publicOrigin,
      bindHost: REMOTE_ACCESS_BIND_HOST,
      trustProxy: true,
    };
  } catch (failure) {
    return { ok: false, code: 'settings-write-failed', message: errorMessage(failure) };
  }
}
