/**
 * The discussion page's semantic reading and its one drive verb.
 *
 * A scenario that starts from a fixture assistant reply must be able to press
 * the lane entry the real transcript draws, then read whether the page it lands
 * on is the read-only discussion (banner present, no edit/resend) with a usable
 * composer. The edit control is counted rather than inferred: an absent count is
 * the reading, not a missing selector.
 */
export type ScenarioDiscussionReading = {
  /** The workspace-read-only banner the discussion page renders. */
  readOnlyBanner: boolean;
  /** How many "Edit and resend" controls the transcript draws. */
  editControlCount: number;
};

export function readDiscussionReading(): ScenarioDiscussionReading {
  if (typeof document === 'undefined') return { readOnlyBanner: false, editControlCount: 0 };
  return {
    readOnlyBanner: document.querySelector('[data-discussion-readonly-banner]') !== null,
    editControlCount: document.querySelectorAll('button[aria-label="Edit and resend"]').length,
  };
}

/** Presses the assistant answer bar's "start a discussion" entry, if it is drawn. */
export function pressStartDiscussion(): boolean {
  if (typeof document === 'undefined') return false;
  const button = document.querySelector<HTMLButtonElement>('button[data-action="start-discussion"]');
  if (button === null) return false;
  button.click();
  return true;
}
