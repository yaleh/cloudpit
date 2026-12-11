import React, { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldAlertIcon } from 'lucide-react';

import type { PendingPermissionRequest, ProviderApprovalsReadout } from '@/shared/types';
import { api } from '@/shared/api';
import { readApiJson } from '@/shared/api/requests';
import { APPROVAL_DECISION_CHANNELS } from '@/shared/constants';
import { getClaudeSettings } from '@/shared/settings/claudeSettings';
import { buildClaudeToolPermissionEntry, formatToolInputForDisplay, usePermission } from '@/modules/chat-session';

import { createApprovalsController } from '@/modules/chat-composer/utils/approvalsController';
import { getPermissionPanel, registerPermissionPanel } from '@/modules/chat-tool-configs';
import { AskUserQuestionPanel } from '@/modules/chat-tool-configs';
import {
  Confirmation,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationRequest,
  ConfirmationTitle,
} from '@/modules/chat-composer/composer/menus/Confirmation';

registerPermissionPanel('AskUserQuestion', AskUserQuestionPanel);

type PermissionRequestsBannerProps = {
  pendingPermissionRequests: PendingPermissionRequest[];
  handlePermissionDecision: (
    requestIds: string | string[],
    decision: {
      allow?: boolean;
      message?: string;
      rememberEntry?: string | null;
      updatedInput?: unknown;
      /** `'always'` asks for a session-level grant; only `alwaysAllowMode:'scope'` sends it. */
      scope?: 'once' | 'always';
    },
  ) => void;
  handleGrantToolPermission: (suggestion: { entry: string; toolName: string }) => { success: boolean };
};

/**
 * Rendered by chat's ChatComposer above the input to surface pending tool
 * permission requests and their allow/deny/remember actions.
 */
export default function PermissionRequestsBanner({
  pendingPermissionRequests,
  handlePermissionDecision,
  handleGrantToolPermission,
}: PermissionRequestsBannerProps) {
  const { t } = useTranslation();
  // Descriptor-driven, never a provider-id branch: the card offers a persistent
  // allow only when the provider states a mechanism for one.
  const permissionContext = usePermission();
  const alwaysAllowMode = permissionContext?.alwaysAllowMode ?? 'none';
  // Filter out plan tool requests — they are handled inline by PlanDisplay
  const filteredRequests = pendingPermissionRequests.filter(
    (r) => r.toolName !== 'ExitPlanMode' && r.toolName !== 'exit_plan_mode'
  );

  // The summary reading belongs to one session. Requests carry the session on the
  // wire, so the card reads it from the requests themselves rather than from a
  // second prop that could disagree; the context is the fallback before any
  // request names one. A null session hides the summary instead of guessing.
  const approvalProvider = permissionContext?.provider ?? null;
  const approvalSessionId = filteredRequests.find((request) => request.sessionId)?.sessionId
    ?? permissionContext?.sessionId
    ?? null;
  // The action is descriptor-driven: only a provider that offers a persistent
  // scope (`alwaysAllowMode: 'scope'`) has a quick exit, and the mode it switches
  // to is the capability resolver's answer. No provider id is named here.
  const quickExitPermissionMode = permissionContext?.quickExitPermissionMode ?? null;
  const selectPermissionMode = permissionContext?.selectPermissionMode;
  // The joined ids are the controller's refresh key: answering a card changes the
  // pending set, which is exactly when the summary must be re-read. The array
  // identity changes every render, so the effect keys on this joined string.
  const pendingRequestKey = filteredRequests.map((request) => request.requestId).join('\u0000');

  const approvalsController = useMemo(
    () => createApprovalsController({
      readApprovals: async (provider, sessionId) => {
        const response = await api.providers.approvals(provider, { sessionId });
        const body = await readApiJson<{ data: ProviderApprovalsReadout }>(response);
        return body.data.sessions[0] ?? null;
      },
      decide: (requestIds, decision) => handlePermissionDecision(requestIds, decision),
      selectPermissionMode: (mode) => selectPermissionMode?.(mode),
    }),
    [handlePermissionDecision, selectPermissionMode],
  );
  const approvalSnapshot = useSyncExternalStore(
    approvalsController.subscribe,
    approvalsController.getSnapshot,
    approvalsController.getSnapshot,
  );

  useEffect(() => {
    // A StrictMode cleanup disposes the controller; the second mount re-arms it.
    approvalsController.activate();
    approvalsController.setContext({
      provider: approvalProvider,
      sessionId: approvalSessionId,
      pendingRequestIds: pendingRequestKey ? pendingRequestKey.split('\u0000') : [],
    });
    return () => approvalsController.dispose();
  }, [approvalsController, approvalProvider, approvalSessionId, pendingRequestKey]);

  if (!filteredRequests.length) {
    return null;
  }

  const approvalDigest = approvalSnapshot.digest;

  return (
    <div className="mb-3 space-y-2">
      {/*
        The per-session approval digest. Rendered only from a real reading: an
        unknown or failed read leaves `digest` null, so the card never claims
        "0 pending" for a provider that never answered.
      */}
      {approvalDigest && (
        <div
          data-testid="approval-digest"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          <span data-testid="approval-digest-pending">Pending: {approvalDigest.pending}</span>
          <span data-testid="approval-digest-decided">Decided: {approvalDigest.decided}</span>
          <span
            data-testid="approval-digest-decided-by"
            className="flex flex-wrap items-center gap-x-2 gap-y-1"
          >
            {APPROVAL_DECISION_CHANNELS.map((channel) => (
              <span key={channel} data-testid={`approval-digest-channel-${channel}`}>
                {channel}: {approvalDigest.decidedBy[channel]}
              </span>
            ))}
          </span>
        </div>
      )}

      {filteredRequests.map((request) => {
        const CustomPanel = getPermissionPanel(request.toolName);
        if (CustomPanel) {
          return (
            <CustomPanel
              key={request.requestId}
              request={request}
              onDecision={handlePermissionDecision}
            />
          );
        }

        const rawInput = formatToolInputForDisplay(request.input);
        const permissionEntry = buildClaudeToolPermissionEntry(request.toolName, rawInput);
        const settings = getClaudeSettings();
        const alreadyAllowed = permissionEntry ? settings.allowedTools.includes(permissionEntry) : false;
        const rememberLabel = alreadyAllowed ? 'Allow (saved)' : 'Allow & remember';
        const matchingRequestIds = permissionEntry
          ? pendingPermissionRequests
              .filter(
                (item) =>
                  buildClaudeToolPermissionEntry(item.toolName, formatToolInputForDisplay(item.input)) === permissionEntry,
              )
              .map((item) => item.requestId)
          : [request.requestId];

        return (
          <Confirmation key={request.requestId} approval="pending">
            <ConfirmationTitle className="flex items-start gap-3">
              <ShieldAlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <ConfirmationRequest>
                <div>
                  <span className="font-medium text-foreground">Permission required</span>
                  <span className="ml-2 text-muted-foreground">
                    Tool: <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{request.toolName}</code>
                  </span>
                </div>
                {permissionEntry && (
                  <div className="mt-1 text-xs text-muted-foreground">
                    Allow rule: <code className="rounded bg-muted px-1 py-0.5 text-xs">{permissionEntry}</code>
                  </div>
                )}
              </ConfirmationRequest>
            </ConfirmationTitle>

            {rawInput && (
              <details className="mt-2">
                <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                  View tool input
                </summary>
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/50 p-2 text-xs text-muted-foreground">
                  {rawInput}
                </pre>
              </details>
            )}

            <ConfirmationActions>
              <ConfirmationAction
                variant="outline"
                onClick={() => handlePermissionDecision(request.requestId, { allow: false, message: t('chat:misc.userDeniedTool') })}
              >
                Deny
              </ConfirmationAction>
              {alwaysAllowMode === 'remember-entry' && (
                <ConfirmationAction
                  variant="outline"
                  onClick={() => {
                    if (permissionEntry && !alreadyAllowed) {
                      handleGrantToolPermission({ entry: permissionEntry, toolName: request.toolName });
                    }
                    handlePermissionDecision(matchingRequestIds, { allow: true, rememberEntry: permissionEntry });
                  }}
                  disabled={!permissionEntry}
                >
                  {rememberLabel}
                </ConfirmationAction>
              )}
              {alwaysAllowMode === 'scope' && (
                <ConfirmationAction
                  variant="outline"
                  onClick={() => handlePermissionDecision(matchingRequestIds, { allow: true, scope: 'always' })}
                >
                  Always allow
                </ConfirmationAction>
              )}
              {/*
                The running-turn exit. Answers every request the card matched with
                the persistent scope and moves the composer to the provider's
                quick-exit mode, so the next turn stops asking. Both writes go
                through the controller, which owns their order.
              */}
              {alwaysAllowMode === 'scope' && quickExitPermissionMode && (
                <ConfirmationAction
                  variant="outline"
                  onClick={() => approvalsController.quickExit(matchingRequestIds, quickExitPermissionMode)}
                >
                  Switch to Bypass Permissions and continue
                </ConfirmationAction>
              )}
              <ConfirmationAction
                variant="default"
                onClick={() => handlePermissionDecision(request.requestId, { allow: true })}
              >
                Allow once
              </ConfirmationAction>
            </ConfirmationActions>
          </Confirmation>
        );
      })}
    </div>
  );
}
