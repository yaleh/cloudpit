import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import React from 'react';
import { test, vi } from 'vitest';

import AccountContent from '@/modules/settings/tabs/agents-settings/sections/content/AccountContent';
import { PROVIDER_DESCRIPTORS } from '@/shared/constants';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

test('DSH Settings owns profile configuration instead of a misleading CLI login action', () => {
  assert.equal(PROVIDER_DESCRIPTORS.dsh.loginMode, 'settings');
  assert.equal(PROVIDER_DESCRIPTORS.dsh.settingsPanel, 'dsh-profile');
  const { queryByRole } = render(<AccountContent
    agent="dsh"
    authStatus={{ authenticated: false, email: null, method: null, error: null, loading: false }}
    onLogin={() => { throw new Error('DSH settings must not launch the CLI login command'); }}
  />);
  assert.equal(queryByRole('button'), null);
});
