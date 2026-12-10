import { createContext, useContext } from 'react';

import type { PendingPermissionRequest } from '@/shared/types';

export type PermissionContextValue = {
  pendingPermissionRequests: PendingPermissionRequest[];
  handlePermissionDecision: (
    requestIds: string | string[],
    decision: {
      allow?: boolean;
      message?: string;
      rememberEntry?: string | null;
      updatedInput?: unknown;
      /** `'always'` asks for a session-level grant; only providers that offer one act on it. */
      scope?: 'once' | 'always';
    },
  ) => void;
  /**
   * How this provider can grant a persistent allow, from its descriptor row.
   * Absent outside a provider's view, which the banner reads as `'none'` (no
   * always action) rather than guessing a mechanism.
   */
  alwaysAllowMode?: 'scope' | 'remember-entry' | 'none';
};

const PermissionContext = createContext<PermissionContextValue | null>(null);

export function usePermission(): PermissionContextValue | null {
  return useContext(PermissionContext);
}

export default PermissionContext;
