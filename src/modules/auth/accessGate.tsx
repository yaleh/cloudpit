import type { ReactNode } from 'react';

import { useAuth } from '@/modules/auth/context/AuthContext';
import {
  SharedInstanceAccessProvider,
  useSharedInstanceAccessProbe,
} from '@/shared/context/SharedInstanceAccessContext';

/**
 * Mounts the shared-instance access reading for the whole app (GOAL-067 / MU-08).
 *
 * It sits inside AuthProvider so a login (or a logout) is the revision that makes
 * the probe re-read the shared-instance cookie's role. Keeping the auth dependency
 * here — rather than in the shared context every feature module imports — is what
 * lets a feature module read the access without importing the auth module.
 */
export function SharedInstanceAccessGate({ children }: { children: ReactNode }) {
  const { user, token } = useAuth();
  const revision = user ? `user:${String(user.id ?? user.username)}` : token ? 'token' : 'anonymous';
  const access = useSharedInstanceAccessProbe(revision);
  return <SharedInstanceAccessProvider access={access}>{children}</SharedInstanceAccessProvider>;
}
