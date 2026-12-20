/**
 * The composite password verifier: bcrypt legacy + scrypt, dispatched by prefix.
 *
 * `shared-instance/passwords.ts` used to verify ONLY the scrypt format, while
 * the single-user path verified ONLY bcrypt (`bcrypt.compare`). Switching a live
 * install to `SHARED_INSTANCE=1` therefore locked the original Owner out — the
 * one stored row was `$2b$` and no password could satisfy the scrypt verifier.
 * This verifier accepts BOTH formats, so a bcrypt row keeps logging in while new
 * writes stay scrypt.
 *
 * It is READ-ONLY (CQS): `needsRehash` reports that a bcrypt digest is legacy,
 * but no upgrade is performed here. That decision belongs to an explicit caller.
 *
 * This file is a LEAF (AC-394): it imports its own files only.
 */

import { parsePasswordDigest } from './contract.js';
import type { LegacyPasswordVerifier, PasswordVerification, PasswordVerifier } from './contract.js';
import { verifyScrypt } from './scrypt.js';

/**
 * Builds the composite verifier. `scrypt$...` verifies in-process; a bcrypt
 * (`$2a$`/`$2b$`/`$2y$`) digest verifies through the injected legacy port — a
 * missing port fails closed rather than pretending the password matched. Any
 * other prefix is never valid.
 *
 * @param dependencies.legacy the bcrypt port the composition root injects.
 */
export function createPasswordVerifier(dependencies: { legacy?: LegacyPasswordVerifier } = {}): PasswordVerifier {
  return {
    async verify(password: string, stored: string): Promise<PasswordVerification> {
      const digest = parsePasswordDigest(stored);
      if (digest.algorithm === 'scrypt') {
        return { valid: await verifyScrypt(password, stored), needsRehash: false };
      }
      if (digest.algorithm === 'bcrypt') {
        const valid = dependencies.legacy === undefined ? false : await dependencies.legacy.compare(password, stored);
        return { valid, needsRehash: true };
      }
      return { valid: false, needsRehash: false };
    },
  };
}
