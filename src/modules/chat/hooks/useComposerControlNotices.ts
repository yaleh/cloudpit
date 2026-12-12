import { useCallback, useEffect, useState } from 'react';

import type {
  ComposerModelFallbackNoticeData,
  ComposerPermissionModeNoticeData,
} from '@/modules/chat-composer';
import type { LLMProvider } from '@/shared/types';

/**
 * The page's live-vs-displayed permission-mode warning.
 *
 * The resident runtime is the authority for the turn in flight; the composer's
 * picker shows a recorded selection that the NEXT send applies. This hook keeps
 * the explanation only while the two disagree, clears it on a corrected frame,
 * and resets it when the viewed session changes.
 */
export function usePermissionModeNotice(input: {
  /** The mode the composer currently shows. */
  displayedMode: string;
  /** The session the page is viewing. */
  viewSessionId: string | null;
}): {
  notice: ComposerPermissionModeNoticeData | null;
  onLive: (reading: {
    provider: LLMProvider;
    sessionId: string;
    permissionMode: string;
    modeId: string | null;
  }) => void;
  dismiss: () => void;
} {
  const [notice, setNotice] = useState<ComposerPermissionModeNoticeData | null>(null);
  const { displayedMode, viewSessionId } = input;

  useEffect(() => {
    setNotice(null);
  }, [viewSessionId]);

  const onLive = useCallback((reading: {
    provider: LLMProvider;
    sessionId: string;
    permissionMode: string;
    modeId: string | null;
  }) => {
    if (!viewSessionId || reading.sessionId !== viewSessionId) {
      return;
    }
    setNotice(
      reading.permissionMode === displayedMode
        ? null
        : { displayedMode, liveMode: reading.permissionMode },
    );
  }, [displayedMode, viewSessionId]);

  const dismiss = useCallback(() => setNotice(null), []);

  return { notice, onLive, dismiss };
}

/**
 * The page's model-substitution explanation.
 *
 * A provider can keep a session's already-running model and publish the
 * requested/resolved pair; the page moves its selection onto the resolved model
 * (through the provider hook) and keeps this explanation until dismissed.
 * Resets when the viewed session changes, like the permission notice.
 */
export function useModelFallbackNotice(input: {
  viewSessionId: string | null;
  applyResolvedSessionModel: (
    provider: LLMProvider,
    sessionId: string,
    model: string,
    serviceProfileId: string | null,
  ) => void;
}): {
  notice: ComposerModelFallbackNoticeData | null;
  onFallback: (fallback: {
    provider: LLMProvider;
    sessionId: string;
    requestedModel: string;
    resolvedModel: string;
    serviceProfileId: string | null;
  }) => void;
  dismiss: () => void;
} {
  const [notice, setNotice] = useState<ComposerModelFallbackNoticeData | null>(null);
  const { viewSessionId, applyResolvedSessionModel } = input;

  useEffect(() => {
    setNotice(null);
  }, [viewSessionId]);

  const onFallback = useCallback((fallback: {
    provider: LLMProvider;
    sessionId: string;
    requestedModel: string;
    resolvedModel: string;
    serviceProfileId: string | null;
  }) => {
    applyResolvedSessionModel(
      fallback.provider,
      fallback.sessionId,
      fallback.resolvedModel,
      fallback.serviceProfileId,
    );
    setNotice({
      requestedModel: fallback.requestedModel,
      resolvedModel: fallback.resolvedModel,
      serviceProfileId: fallback.serviceProfileId,
    });
  }, [applyResolvedSessionModel]);

  const dismiss = useCallback(() => setNotice(null), []);

  return { notice, onFallback, dismiss };
}
