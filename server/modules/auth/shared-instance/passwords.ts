/**
 * Password hashing for shared-instance accounts (GOAL-067 / MU-03).
 *
 * The implementation moved to the neutral leaf `modules/auth/password/` so the
 * single-user registration/login path and the shared-instance login path verify
 * the SAME composite (bcrypt legacy + scrypt) instead of two mutually exclusive
 * verifiers — switching an install to shared mode no longer locks out a
 * pre-existing bcrypt Owner row.
 *
 * This module keeps the historical deep import path (and its test anchors) by
 * re-exporting the leaf; it carries no implementation of its own.
 */

export { createPasswordVerifier, scryptPasswordHasher, verifyScrypt } from '../password/index.js';
export type {
  LegacyPasswordVerifier,
  PasswordHasher,
  PasswordVerification,
  PasswordVerifier,
} from '../password/index.js';
