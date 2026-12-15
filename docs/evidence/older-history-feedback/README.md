# Older-history feedback evidence

Real-Chromium evidence for `gap-older-history-control-feedback-surface`.

The in-flow control (`[data-older-history]`) stays inside the transcript's
scroll content, and the AC-216 anchor restore carries it above the viewport after
an older page lands. The second surface is a pane-level status notice
(`[data-older-history-notice]`, `role="status"`, portalled out of the scroller)
showing the updated `Showing {shown} of {total} messages` reading or
`All messages loaded` for at least 2.5 s (implemented as 4 s) or until the
reader's next gesture. There is still exactly one older-history control.

Reproduce:

```bash
npx playwright test e2e/transcript-prefetch.spec.ts -g "older history feedback"
```

Screenshots (1200×460 unless named otherwise):

- `explicit-load-earlier-1200x460.png` — explicit `Load earlier` at the loaded top;
  the notice is on screen after the restore carried the bar out of view.
- `load-all-1200x460.png` — completed read notice.
- `load-all-390x844.png` — same notice after the phone-width viewport change.
- `auto-page-1200x460.png` — automatic older page; the notice is the feedback
  because the bar is not in view.

`readings.json` carries the numeric readings and the provenance of each sample.

## Pre-existing develop red (not introduced here)

Two cases in this spec are red on the merged develop baseline in this checkout,
verified in a clean detached worktree at develop `841cc7609`:

- `-g "AC-216"` — anchor drift 294.71875px (identical reading on the task tree);
- `-g "short first page"` — first page no longer fits the tall viewport
  (`scrollHeight 4646 > clientHeight 3976`).

Both fail identically on the baseline, so this task's change neither introduces
nor can fix them; the restore/virtualisation path is outside this task's Touches.
The AC-110 "one older history control" and "capsule dark and mobile" cases are
green on this tree.

