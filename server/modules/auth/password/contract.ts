/**
 * The password contract: the write port (scrypt hashing), the read port (a
 * composite verifier over a stored digest), and the legacy verifier the
 * composition root injects so a pre-existing single-user bcrypt row keeps
 * working after the install switches to shared-instance mode.
 *
 * This module is a LEAF (AC-394): it imports nothing from `server/modules/**`
 * and holds no state. Verification is READ-ONLY (CQS): whether a legacy digest
 * should be upgraded is REPORTED (`needsRehash`) and left to an explicit caller
 * — nothing here rewrites a stored hash.
 */

/** The write side: a fresh salted hash, never the plaintext. */
export type PasswordHasher = {
  hash(password: string): Promise<string>;
  /** True when `password` matches `stored`. Kept so the scrypt hasher's own anchor reads it. */
  verify(password: string, stored: string): Promise<boolean>;
};

/** The result of verifying one plaintext against one stored digest. */
export type PasswordVerification = {
  /** Whether the plaintext matches. */
  readonly valid: boolean;
  /** Whether the stored digest is in a legacy format an explicit upgrade could rewrite. */
  readonly needsRehash: boolean;
};

/** The read side: verify a plaintext against a stored digest, without writing. */
export type PasswordVerifier = {
  verify(password: string, stored: string): Promise<PasswordVerification>;
};

/** The legacy (bcrypt) port the composition root injects. */
export type LegacyPasswordVerifier = {
  compare(password: string, stored: string): Promise<boolean>;
};

/** The algorithm a stored digest was produced with. */
export type PasswordAlgorithm = 'scrypt' | 'bcrypt' | 'unknown';

/** A parsed stored digest: the algorithm and the prefix that selected it. */
export type PasswordDigest = {
  readonly algorithm: PasswordAlgorithm;
  readonly prefix: string;
};

const SCRYPT_PREFIX = 'scrypt$';
const BCRYPT_PREFIXES = ['$2a$', '$2b$', '$2y$'] as const;

/** Classifies a stored digest by its prefix; anything unknown is `unknown`. */
export function parsePasswordDigest(stored: string): PasswordDigest {
  if (stored.startsWith(SCRYPT_PREFIX)) return { algorithm: 'scrypt', prefix: SCRYPT_PREFIX };
  const bcryptPrefix = BCRYPT_PREFIXES.find((prefix) => stored.startsWith(prefix));
  if (bcryptPrefix !== undefined) return { algorithm: 'bcrypt', prefix: bcryptPrefix };
  return { algorithm: 'unknown', prefix: '' };
}
