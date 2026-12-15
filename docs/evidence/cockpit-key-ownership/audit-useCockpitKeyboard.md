# Audit: `useCockpitKeyboard.ts` (the standalone `/cockpit` page)

**Conclusion: no change.** The full-page keyboard hook does not share the PC column's defect, and
applying the column's region-ownership rule to it would remove a capability the page is built on.

## What the hook does

`src/modules/cockpit/workspace/hooks/useCockpitKeyboard.ts` is mounted by the standalone `/cockpit`
page. It reads its own global `keydown` and:

1. lets a pending confirmation own Enter / Backspace wherever focus is;
2. returns immediately for an editable target (`isEditableTarget`) — the cockpit's own textarea
   keeps every key, arrows included (`CockpitInput` says so in its own header comment);
3. otherwise maps digits, ArrowUp/Down/Left/Right, Enter, Backspace and `/` onto hub commands
   (`move`, `zoom`, `back`, focus).

## Why the column's fix does not belong here

- **There is no session area on `/cockpit`.** The defect was that a keydown inside
  `[data-workspace-session-area]` (the transcript pane, its header, the composer) reached the
  column's window listener. That element is rendered by `CockpitColumnRegion`, which only a session
  page mounts. The `/cockpit` page draws the stage itself (`CockpitStage`) and mounts no transcript,
  no session composer and no `[data-workspace-session-area]` ancestor. The region test would
  therefore never fire.
- **Arrow navigation IS the page's interaction.** On the bare cockpit page the stage is the view;
  `↑`/`↓` moving the focused object and `←`/`→` changing the shown option are the declared
  contract, not a key stolen from a scroll surface. Narrowing the hook to "focus inside the stage
  or nothing" would strand the page's primary keyboard when focus sits on the page chrome (the
  header and sidebar are outside the stage), which is a regression, not a fix.
- **The scroll/input surfaces the task worried about are already yielded to.** The input is a
  textarea and step 2 ends the handler for it; the page has no independent scroll transcript whose
  native arrows could be taken. Any future scrollable surface on the page would have to be a
  region the hook checks — but there is none today, so there is nothing to narrow.

The PC column's rule stays where the two surfaces differ: `CockpitColumn.tsx`'s
`useCockpitColumnKeys` checks `[data-workspace-session-area]`, editability, and column-root focus
before it asks the controller, and the controller itself refuses every key on a collapsed or
hidden column. `/cockpit` keeps its own behaviour byte-for-byte.
