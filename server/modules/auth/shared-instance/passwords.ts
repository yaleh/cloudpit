/**
 * Password hashing for shared-instance accounts (GOAL-067 / MU-03).
 *
 * Passwords are stored as a salted scrypt hash and never as plaintext. A fresh
 * random salt per call means two accounts with the same password (or two hashes of
 * the same password) do not share a stored value. The format is
 * `scrypt$N$r$p$<salt base64url>$<hash base64url>` so verification reads its
 * parameters from the stored hash rather than from mutable module constants.
 *
 * Kept out of `accounts.ts` so the account service stays a readable domain module and
 * every file stays inside the 260-line new-file ceiling.
 */

import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';

const HASH_PREFIX = 'scrypt';
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

/** Promisified scrypt with explicit cost parameters (the promisify type drops the options overload). */
function derive(password: string, salt: Buffer, keyLength: number, options: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLength, options, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

/** A password hasher; the stored form must never equal the plaintext. */
export type PasswordHasher = {
  hash(password: string): Promise<string>;
  verify(password: string, passwordHash: string): Promise<boolean>;
};

function encode(buffer: Buffer): string {
  return buffer.toString('base64url');
}

/** Salted scrypt. A fresh random salt per call makes two equal passwords hash differently. */
export const scryptPasswordHasher: PasswordHasher = {
  async hash(password: string): Promise<string> {
    const salt = randomBytes(SALT_BYTES);
    const derived = await derive(password, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
    return [HASH_PREFIX, SCRYPT_N, SCRYPT_R, SCRYPT_P, encode(salt), encode(derived)].join('$');
  },

  async verify(password: string, passwordHash: string): Promise<boolean> {
    const parts = passwordHash.split('$');
    if (parts.length !== 6 || parts[0] !== HASH_PREFIX) return false;
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    const salt = Buffer.from(parts[4], 'base64url');
    const expected = Buffer.from(parts[5], 'base64url');
    if (salt.length === 0 || expected.length === 0) return false;
    const derived = await derive(password, salt, expected.length, { N: n, r, p });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  },
};
