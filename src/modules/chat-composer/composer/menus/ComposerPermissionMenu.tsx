import { memo, useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  AlertTriangle,
  Bot,
  ClipboardList,
  Hand,
  ShieldOff,
  ShieldQuestion,
  Smile,
  Unlock,
  type LucideIcon,
} from 'lucide-react';

import type { LLMProvider, PermissionMode } from '@/shared/types';
import { useComposerMenuAnchor } from '@/modules/chat-composer/hooks/menus';
import {
  ComposerMenuHeading,
  ComposerMenuItem,
  ComposerMenuSurface,
} from '@/modules/chat-composer/composer/menus/ComposerMenuPrimitives';

type ModeAppearance = {
  icon: LucideIcon;
  trigger: string;
  item: string;
};

/**
 * Presentation only. Which modes exist for a provider comes from the backend
 * capability matrix, so an unknown mode still renders through UNKNOWN_MODE.
 */
const MODE_APPEARANCE: Record<PermissionMode, ModeAppearance> = {
  default: {
    icon: Hand,
    trigger: 'border-border/60 bg-muted/50 text-muted-foreground hover:bg-muted',
    item: 'text-foreground',
  },
  auto: {
    icon: Bot,
    trigger:
      'border-blue-300/60 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-blue-600/40 dark:bg-blue-900/15 dark:text-blue-300 dark:hover:bg-blue-900/25',
    item: 'text-blue-700 dark:text-blue-300',
  },
  acceptEdits: {
    icon: Smile,
    trigger:
      'border-green-300/60 bg-green-50 text-green-700 hover:bg-green-100 dark:border-green-600/40 dark:bg-green-900/15 dark:text-green-300 dark:hover:bg-green-900/25',
    item: 'text-green-700 dark:text-green-300',
  },
  bypassPermissions: {
    icon: AlertTriangle,
    trigger:
      'border-orange-300/60 bg-orange-50 text-orange-700 hover:bg-orange-100 dark:border-orange-600/40 dark:bg-orange-900/15 dark:text-orange-300 dark:hover:bg-orange-900/25',
    item: 'text-orange-600 dark:text-orange-400',
  },
  plan: {
    icon: ClipboardList,
    trigger: 'border-primary/20 bg-primary/5 text-primary hover:bg-primary/10',
    item: 'text-primary',
  },
  // CodeBuddy's two extra advertised modes. They are visually distinct from
  // `bypassPermissions` because they are different runtime modes: `dontAsk`
  // names the measured "don't ask again" posture, `fullAccess` the unattended
  // full-access one. Only the backend matrix decides which providers offer
  // them; here they are only appearance.
  dontAsk: {
    icon: ShieldOff,
    trigger:
      'border-slate-300/60 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-600/40 dark:bg-slate-900/15 dark:text-slate-300 dark:hover:bg-slate-900/25',
    item: 'text-slate-700 dark:text-slate-300',
  },
  fullAccess: {
    icon: Unlock,
    trigger:
      'border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/15 dark:border-destructive/40 dark:bg-destructive/15 dark:text-destructive-foreground',
    item: 'text-destructive',
  },
};

const UNKNOWN_MODE: ModeAppearance = {
  icon: ShieldQuestion,
  trigger: 'border-border/60 bg-muted/50 text-muted-foreground hover:bg-muted',
  item: 'text-foreground',
};

const getAppearance = (mode: PermissionMode | string): ModeAppearance =>
  MODE_APPEARANCE[mode as PermissionMode] ?? UNKNOWN_MODE;

type ComposerPermissionMenuProps = {
  permissionMode: PermissionMode;
  /** Modes the active provider supports, in the order the backend reports them. */
  permissionModes: PermissionMode[];
  onSelectPermissionMode: (mode: PermissionMode) => void;
  providerLabel: string;
  /**
   * The active provider, used only to choose the locale block. A provider
   * without its own block falls back to the shared `codex.*` copy, which is the
   * wording every other provider already showed.
   */
  provider?: LLMProvider;
};

/**
 * One mode's copy, preferring the provider's own locale block.
 *
 * agy's `acceptEdits` means something different from the `codex.*` string it
 * used to inherit: agy only auto-approves file edits, so shell commands still
 * ask. The block lives in the locale file (not in this component) so the
 * distinction is translated, and no component branches on a provider id — the
 * provider id selects the namespace.
 */
function modeCopy(
  t: TFunction,
  provider: LLMProvider | undefined,
  mode: PermissionMode,
): { label: string; description: string | undefined } {
  const namespace = provider ?? 'codex';
  const label = t(`${namespace}.modes.${mode}`, {
    defaultValue: t(`codex.modes.${mode}`, { defaultValue: mode }),
  });
  const description = t(`${namespace}.descriptions.${mode}`, {
    defaultValue: t(`codex.descriptions.${mode}`, { defaultValue: '' }),
  });
  return { label, description: description || undefined };
}

/**
 * Rendered by chat's ChatComposer as the popover for choosing the permission
 * mode the active provider runs the next turn under.
 */
function ComposerPermissionMenu({
  permissionMode,
  permissionModes,
  onSelectPermissionMode,
  providerLabel,
  provider,
}: ComposerPermissionMenuProps) {
  const { t } = useTranslation('chat');
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  const { triggerRef, menuRef, anchor, updateAnchor } = useComposerMenuAnchor(isOpen, close, 22 * 16);

  if (permissionModes.length === 0) {
    return null;
  }

  const activeAppearance = getAppearance(permissionMode);
  const ActiveIcon = activeAppearance.icon;
  const heading = t('composer.permissionHeading', {
    provider: providerLabel,
    defaultValue: 'How should {{provider}} actions be approved?',
  });

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          updateAnchor();
          setIsOpen((current) => !current);
        }}
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors ${activeAppearance.trigger}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={heading}
        title={t('input.clickToChangeMode')}
      >
        <ActiveIcon className="h-4 w-4" />
      </button>

      {isOpen && anchor && createPortal(
        <ComposerMenuSurface anchor={anchor} menuRef={menuRef} ariaLabel={heading}>
          <ComposerMenuHeading>{heading}</ComposerMenuHeading>
          {permissionModes.map((mode) => {
            const appearance = getAppearance(mode);
            const ModeIcon = appearance.icon;
            const copy = modeCopy(t, provider, mode);
            return (
              <ComposerMenuItem
                key={mode}
                icon={<ModeIcon className="h-4 w-4" />}
                label={copy.label}
                description={copy.description}
                isSelected={mode === permissionMode}
                onSelect={() => {
                  onSelectPermissionMode(mode);
                  setIsOpen(false);
                }}
                className={appearance.item}
              />
            );
          })}
        </ComposerMenuSurface>,
        document.body,
      )}
    </>
  );
}

/** Memoized: the composer re-renders on every keystroke and none of this menu's props change while typing. */
export default memo(ComposerPermissionMenu);
