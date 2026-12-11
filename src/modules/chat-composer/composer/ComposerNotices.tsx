/**
 * The composer's persistent control notices: a model substitution, a live
 * permission-mode mismatch, and a refused send.
 *
 * Split out of `ChatComposer.tsx` as a line-for-line move (that file is inside
 * the oversize baseline, so it may not grow). Each notice is exported because a
 * criterion renders it directly with the same payload the page hands it.
 */
import { useTranslation } from 'react-i18next';
import { CircleAlert, XIcon } from 'lucide-react';

/** The model a provider substituted for a running session, as the notice draws it. */
export type ComposerModelFallbackNoticeData = {
  requestedModel: string;
  resolvedModel: string;
  serviceProfileId: string | null;
};

/**
 * The explanation of a model substitution.
 *
 * Extracted so it can be rendered (and read) on its own: the composer mounts it
 * above the input, and the criterion for `model_fallback` asserts the same
 * component's visible copy and its dismissal rather than a stand-in.
 */
export function ComposerModelFallbackNotice({
  notice,
  onDismiss,
  onRefresh,
}: {
  notice: ComposerModelFallbackNoticeData;
  onDismiss?: () => void;
  /**
   * Forces the provider catalog to rediscover (`?refresh=1`). The action only
   * replaces the picker rows — it never changes the selected model — so the
   * composer drops a renamed/removed id and shows the current one.
   */
  onRefresh?: () => void;
}) {
  const { t } = useTranslation('chat');
  return (
    <div
      role="status"
      data-testid="model-fallback-notice"
      data-requested-model={notice.requestedModel}
      data-resolved-model={notice.resolvedModel}
      className="mx-auto mb-2 flex max-w-[54.25rem] items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-snug text-amber-900 dark:text-amber-200"
    >
      <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {t('composer.modelFallbackNotice', {
          requested: notice.requestedModel,
          resolved: notice.resolvedModel,
          defaultValue: 'The requested model "{{requested}}" is not available in this session; using "{{resolved}}".',
        })}
      </span>
      {onRefresh && (
        <button
          type="button"
          onClick={onRefresh}
          data-testid="model-fallback-refresh"
          className="shrink-0 rounded-md px-1.5 py-0.5 font-medium text-amber-900 underline-offset-2 transition-colors hover:bg-amber-500/20 dark:text-amber-200"
        >
          {t('composer.refreshModelList', { defaultValue: 'Refresh model list' })}
        </button>
      )}
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('composer.dismissNotice', { defaultValue: 'Dismiss notice' })}
        className="shrink-0 rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <XIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** The page's mode and the live resident mode, as the mismatch notice draws them. */
export type ComposerPermissionModeNoticeData = {
  /** The mode the composer is showing (hydrated from the session row). */
  displayedMode: string;
  /** The mode the resident runtime reports it is actually in. */
  liveMode: string;
};

/**
 * The explanation of a live/displayed permission-mode mismatch.
 *
 * The runtime is the authority for the turn in flight: when its
 * `current_mode_update` disagrees with the picker, saying so is the difference
 * between "the page is stale" and "the page is lying". Dismissal hides the
 * explanation; it changes no selection.
 */
export function ComposerPermissionModeNotice({
  notice,
  onDismiss,
}: {
  notice: ComposerPermissionModeNoticeData;
  onDismiss?: () => void;
}) {
  const { t } = useTranslation('chat');
  return (
    <div
      role="status"
      data-testid="permission-mode-notice"
      data-displayed-mode={notice.displayedMode}
      data-live-mode={notice.liveMode}
      className="mx-auto mb-2 flex max-w-[54.25rem] items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-snug text-amber-900 dark:text-amber-200"
    >
      <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {t('composer.permissionModeMismatch', {
          displayed: notice.displayedMode,
          live: notice.liveMode,
          defaultValue: 'This page shows "{{displayed}}" but the running session is in "{{live}}" mode. The runtime mode stays in effect until your next message applies the selection.',
        })}
      </span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('composer.dismissNotice', { defaultValue: 'Dismiss notice' })}
        className="shrink-0 rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <XIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** The mode a restored session recorded plus where it came from, as the notice draws them. */
export type ComposerRecoveryPermissionModeNoticeData = {
  /** The asking mode the session was restored with (e.g. `default` / Always Ask). */
  displayedMode: string;
  /** Provenance of that mode: the session never chose it, or the row predates provenance. */
  modeSource: 'inherited' | 'legacy';
  /** The provider capability default the switch action selects. */
  defaultMode: string;
};

/**
 * The restore-time warning: a session reopened on an asking mode it did not
 * choose. Tools will prompt one by one, so the person gets the explanation and
 * a one-click exit to the provider's permissive default. It never rewrites the
 * mode itself; the exit is an ordinary mode selection (which the next send
 * records as explicit). Used by the chat page above the composer.
 */
export function ComposerRecoveryPermissionModeNotice({
  notice,
  onSwitchToDefault,
}: {
  notice: ComposerRecoveryPermissionModeNoticeData;
  /** Selects the provider default in the composer; no request is issued here. */
  onSwitchToDefault: () => void;
}) {
  const { t } = useTranslation('chat');
  return (
    <div
      role="status"
      data-testid="recovery-permission-mode-notice"
      data-displayed-mode={notice.displayedMode}
      data-mode-source={notice.modeSource}
      className="mx-auto mb-2 flex max-w-[54.25rem] items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-snug text-amber-900 dark:text-amber-200"
    >
      <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {t('composer.recoveryPermissionModeNotice', {
          mode: notice.displayedMode,
          defaultValue: 'This conversation was restored in "{{mode}}" (Always Ask), so every tool call needs approval one by one. Send a message to keep it, or switch to the provider default.',
        })}
      </span>
      {notice.defaultMode !== notice.displayedMode && (
        <button
          type="button"
          onClick={onSwitchToDefault}
          data-testid="recovery-permission-mode-switch"
          className="shrink-0 rounded-md px-1.5 py-0.5 font-medium text-amber-900 underline-offset-2 transition-colors hover:bg-amber-500/20 dark:text-amber-200"
        >
          {t('composer.recoveryPermissionModeSwitch', {
            mode: notice.defaultMode,
            defaultValue: 'Switch to {{mode}}',
          })}
        </button>
      )}
    </div>
  );
}

/** The refusal a send states when the model write it waited for failed. */export function ComposerSendNotice({ onDismiss }: { onDismiss?: () => void }) {
  const { t } = useTranslation('chat');
  return (
    <div
      role="alert"
      data-testid="composer-send-notice"
      className="mx-auto mb-2 flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs leading-snug text-red-900 dark:text-red-200"
    >
      <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        {t('composer.modelSelectionFailed', {
          defaultValue: 'The model change did not go through, so the message was not sent.',
        })}
      </span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('composer.dismissNotice', { defaultValue: 'Dismiss notice' })}
        className="shrink-0 rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <XIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
