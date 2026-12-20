/**
 * The password leaf barrel (AC-394): the write port, the composite read port and
 * the scrypt implementation. Both the single-user (`auth.module.ts`) and
 * shared-instance (`shared-instance/accounts.ts`) login paths point here, so
 * there is one verifier instead of two mutually exclusive ones.
 */
export { parsePasswordDigest } from './contract.js';
export type {
  LegacyPasswordVerifier,
  PasswordAlgorithm,
  PasswordDigest,
  PasswordHasher,
  PasswordVerification,
  PasswordVerifier,
} from './contract.js';
export { scryptPasswordHasher, verifyScrypt } from './scrypt.js';
export { createPasswordVerifier } from './verifier.js';
