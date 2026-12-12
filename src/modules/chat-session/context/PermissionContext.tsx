import { createContext, useContext } from 'react';

import type { LLMProvider, PendingPermissionRequest, PermissionMode } from '@/shared/types';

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
  /**
   * The assistant the approval card is bound to. The card reads its per-session
   * approval digest from that provider and never branches on a provider id.
   */
  provider?: LLMProvider;
  /**
   * The open session the approval card belongs to. Absent before a session is
   * selected; the summary then stays hidden rather than guessing a session id.
   */
  sessionId?: string | null;
  /**
   * The mode the quick-exit action switches the composer to, resolved from the
   * provider capability matrix (`defaultPermissionMode`) by the view. `null`
   * when no capability reading has arrived, which hides the action.
   */
  quickExitPermissionMode?: PermissionMode | null;
  /** Applies a permission-mode choice to the composer; the quick exit's second write. */
  selectPermissionMode?: (mode: PermissionMode) => void;
};

const PermissionContext = createContext<PermissionContextValue | null>(null);

export function usePermission(): PermissionContextValue | null {
  return useContext(PermissionContext);
}

export default PermissionContext;
