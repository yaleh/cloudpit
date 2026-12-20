/**
 * The password-change application use case (PW-02).
 *
 * It orchestrates the three pieces and nothing else: the credential service writes
 * the new hash + bumps `session_version` atomically, the session service re-signs
 * the CURRENT browser after a self change, and the account service fans the
 * revocation out so an Owner reset closes the target's live connections and tells
 * every listener on the next request.
 *
 * Self change and Owner reset deliberately end differently: a self change must
 * keep the browser that performed it signed in (new cookie + CSRF), while an Owner
 * reset must force the target to log in again.
 */

import { publicAccount } from './accounts.js';
import type { AccountService, PublicAccount } from './accounts.js';
import type { Principal, Role } from './contract.js';
import type { AccountCredentials } from './credentials.js';
import type { SessionService } from './sessions.js';

export type PasswordChangeOutcome = {
  readonly account: PublicAccount;
  readonly role: Role;
  readonly cookie: string;
  readonly csrfToken: string;
};

export type PasswordResetOutcome = {
  readonly changed: true;
  readonly userId: number;
};

export function createPasswordChangeService(dependencies: {
  credentials: AccountCredentials;
  sessions: SessionService;
  accounts: AccountService;
}) {
  const { credentials, sessions, accounts } = dependencies;

  return {
    /** Self-service: verify the current password, write, then re-sign THIS browser. */
    async changeOwn(
      principal: Principal,
      current: unknown,
      next: unknown,
      options: { secure: boolean },
    ): Promise<PasswordChangeOutcome> {
      const { account } = await credentials.changeOwn(Number(principal.userId), current, next);
      const issued = sessions.issue(publicAccount(account), options);
      return {
        account: issued.account,
        role: issued.principal.role,
        cookie: issued.cookie,
        csrfToken: issued.csrfToken,
      };
    },

    /**
     * Owner reset. The atomic credential write already invalidated every cookie for
     * the target; the revocation fan-out carries the `password-changed` reason to
     * listeners and closes the target's live connections in this process.
     */
    async resetByOwner(principal: Principal, targetId: number, next: unknown): Promise<PasswordResetOutcome> {
      const { account } = await credentials.resetByOwner(principal, targetId, next);
      accounts.revokeSessions(targetId, 'password-changed');
      return { changed: true, userId: account.id };
    },
  };
}

export type PasswordChangeService = ReturnType<typeof createPasswordChangeService>;
