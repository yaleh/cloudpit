import { useTranslation } from 'react-i18next';

import {
  useDeviceSettings,
  writeStoredDeviceSendByCtrlEnter,
} from '@/shared/settings/deviceSettings';
import { DarkModeToggle } from '@/shared/ui';

import SettingsCard from '@/modules/settings/ui/SettingsCard';
import SettingsRow from '@/modules/settings/ui/SettingsRow';
import SettingsSection from '@/modules/settings/ui/SettingsSection';
import SettingsToggle from '@/modules/settings/ui/SettingsToggle';
import { VoiceShortcutsSection } from '@/modules/settings/tabs/VoiceShortcutsSection';

/**
 * Settings → This device.
 *
 * The one place that explains, and edits together, the three settings that live
 * on this browser instead of the account: the theme, the composer's send key,
 * and the voice keyboard shortcuts. Every shortcut entry elsewhere — Appearance's
 * theme switch, the workspace overflow menu's theme and send-key rows, Voice's
 * shortcut section — reads and writes the same device store, so there is one
 * value per device rather than a copy per surface.
 */
export default function ThisDeviceSettingsTab() {
  const { t } = useTranslation('settings');
  const deviceSettings = useDeviceSettings();

  return (
    <div className="space-y-8">
      <SettingsSection
        title={t('thisDevice.title', { defaultValue: 'This device' })}
        description={t('thisDevice.description', {
          defaultValue: 'These settings are saved in this browser only. They stay on this device and never change what your account uses elsewhere.',
        })}
      >
        <SettingsCard divided>
          <SettingsRow
            label={t('appearanceSettings.darkMode.label')}
            description={t('appearanceSettings.darkMode.description')}
          >
            <div data-testid="this-device-theme">
              <DarkModeToggle ariaLabel={t('appearanceSettings.darkMode.label')} />
            </div>
          </SettingsRow>

          <SettingsRow
            label={t('quickSettings.sendByCtrlEnter')}
            description={t('thisDevice.sendByCtrlEnterDescription', {
              defaultValue: 'When on, Ctrl+Enter sends a message and Enter adds a line on this device.',
            })}
          >
            <span data-testid="this-device-send-key">
              <SettingsToggle
                checked={deviceSettings.sendByCtrlEnter}
                onChange={writeStoredDeviceSendByCtrlEnter}
                ariaLabel={t('quickSettings.sendByCtrlEnter')}
              />
            </span>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <div data-testid="this-device-voice-shortcuts">
        <VoiceShortcutsSection />
      </div>
    </div>
  );
}
