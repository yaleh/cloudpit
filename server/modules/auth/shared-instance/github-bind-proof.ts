/**
 * The one-time bind proof cookie (gap-shared-instance-github-oauth-owner-config).
 *
 * The session cookie stays `SameSite=Strict`: GitHub's first authorization submits
 * its own consent form, so the callback after "Authorize" is a cross-site top-level
 * navigation on which a Strict cookie is NOT sent. A Strict session is still what
 * every other request uses, so instead of weakening it this proof is minted at
 * bind start and scoped narrowly:
 *
 *   · `HttpOnly`, `SameSite=Lax`, `Path=/api/shared-instance/github/callback`;
 *   · it is therefore never sent to GitHub, only back to the callback;
 *   · it expires within ten minutes and is cleared by the callback it serves;
 *   · it proves `{ userId, stateHash }` with an HMAC, so a stolen `state` alone
 *     cannot attach a GitHub subject to someone else's local account.
 *
 * The signing secret is the session secret the caller already holds; this module
 * owns no configuration and performs no I/O.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

/** The cookie name the bind start sets and the callback consumes. */
export const GITHUB_BIND_PROOF_COOKIE = 'cp_github_bind_proof';
/** The Lax cookie's maximum lifetime; the OAuth attempt itself is shorter-lived. */
export const GITHUB_BIND_PROOF_MAX_AGE_SECONDS = 600;
/** Scoped to the one route it proves, so no other request can carry it. */
export const GITHUB_BIND_PROOF_PATH = '/api/shared-instance/github/callback';

export type GithubBindProofClaims = {
  readonly userId: number;
  readonly stateHash: string;
  readonly exp: number;
};

function encode(buffer: Buffer): string {
  return buffer.toString('base64url');
}

function signature(payload: string, secret: string): string {
  return encode(createHmac('sha256', secret).update(payload).digest());
}

/** Signs `{ userId, stateHash, exp }` into `<payload>.<hmac>`. */
export function signGithubBindProof(claims: GithubBindProofClaims, secret: string): string {
  const payload = encode(Buffer.from(JSON.stringify(claims), 'utf8'));
  return `${payload}.${signature(payload, secret)}`;
}

/** Verifies the HMAC, shape and expiry; any malformed/tampered value resolves to null. */
export function verifyGithubBindProof(raw: string | undefined, secret: string, now = Date.now()): GithubBindProofClaims | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const [payload, provided] = raw.split('.');
  if (payload === undefined || provided === undefined) return null;
  const expected = Buffer.from(signature(payload, secret), 'base64url');
  const given = Buffer.from(provided, 'base64url');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const record = parsed as Partial<GithubBindProofClaims>;
  if (
    typeof record.userId !== 'number' ||
    typeof record.stateHash !== 'string' ||
    record.stateHash.length === 0 ||
    typeof record.exp !== 'number' ||
    record.exp <= now
  ) {
    return null;
  }
  return { userId: record.userId, stateHash: record.stateHash, exp: record.exp };
}

/** Builds the Set-Cookie value that mints the proof; `Secure` only in production. */
export function buildGithubBindProofCookie(raw: string, options: { secure: boolean }): string {
  const attributes = [
    `Path=${GITHUB_BIND_PROOF_PATH}`,
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${GITHUB_BIND_PROOF_MAX_AGE_SECONDS}`,
  ];
  if (options.secure) attributes.push('Secure');
  return `${GITHUB_BIND_PROOF_COOKIE}=${raw}; ${attributes.join('; ')}`;
}

/** Builds the Set-Cookie value that clears the proof after its one callback. */
export function clearGithubBindProofCookie(options: { secure: boolean }): string {
  const attributes = [`Path=${GITHUB_BIND_PROOF_PATH}`, 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (options.secure) attributes.push('Secure');
  return `${GITHUB_BIND_PROOF_COOKIE}=; ${attributes.join('; ')}`;
}
