import { useEffect } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import type { AppTab } from '@/shared/types';

/**
 * One guard for every tab that a project offers only some of the time.
 *
 * When `visible` turns false while `tab` is the active view, the view snaps back
 * to chat instead of leaving a pane mounted that the tab strip no longer offers.
 * The Tasks, Browser and Shell guards used to be inlined in `WorkspaceMain`, and
 * the Quay and Architecture hooks restated the same body; they all delegate
 * here so the behaviour has one definition.
 *
 * `tab` is always a literal at the call site, so it is safe in the dependency
 * list: the effect re-runs only when the reading, the active view or the setter
 * changes.
 */
export function useEnsureTabVisible(
  visible: boolean,
  tab: AppTab,
  activeTab: AppTab,
  setActiveTab: Dispatch<SetStateAction<AppTab>>,
): void {
  useEffect(() => {
    if (!visible && activeTab === tab) {
      setActiveTab('chat');
    }
  }, [visible, tab, activeTab, setActiveTab]);
}
