/**
 * The live permission-mode readback of one CodeBuddy resident session.
 *
 * `session/set_mode` is answered with `{}`, so its reply is not evidence of
 * anything: the ACP server reports the mode it really holds in
 * `current_mode_update` (and echoes it in `config_option_update`). This module
 * owns that one write path — the reading, the monotonic confirmation serial that
 * keeps a stale frame from confirming a later request, and the bounded wait a
 * turn uses to confirm its `set_mode`.
 *
 * It lives beside the session state rather than in the driver for the same
 * reason the state does: the driver is inside the module-size ratchet, and this
 * is one concern with its own readers (no process, no socket).
 *
 * Consumed by `codebuddy-host-driver.ts` (recording a readback and emitting the
 * `permission_mode` frame) and `codebuddy-model-recording.ts` (confirming a
 * turn's requested mode before its prompt).
 */

/** One pending `set_mode` confirmation: the serial its request started at, and its resolver. */
export type CodebuddyModeWaiter = {
  sinceSerial: number;
  resolve: (modeId: string | null) => void;
};

/**
 * The fields of a resident session this concern reads and writes.
 *
 * `ResidentSession` satisfies it structurally; naming the slice keeps this leaf
 * free of an import back into the session-state module.
 */
export type CodebuddyLiveModeState = {
  /** The mode the ACP session last reported (the authority), or null before one. */
  permissionMode: string | null;
  /**
   * How many confirmable live-mode announcements (`current_mode_update`) the
   * ACP server has pushed for this session.
   *
   * A turn snapshots this before writing `session/set_mode`; the confirmation
   * waiter only accepts an announcement whose serial is greater, so a frame that
   * arrived before the request can never confirm it.
   */
  modeConfirmSerial: number;
  /** The `set_mode` confirmation currently waiting for an announcement, if any. */
  modeWaiter: CodebuddyModeWaiter | null;
};

/**
 * Records one live mode the ACP server pushed, and settles a pending waiter.
 *
 * This is the single write path for the live reading after the conversation
 * exists: the reply adoption seeds it, and every later reading (a
 * `current_mode_update`, a `config_option_update` mode option, or a `set_mode`
 * confirmation) goes through here.
 *
 * The return says whether the reading is REPORTABLE as a frame: a first
 * observation (previous value null) is the session's baseline, not a change the
 * page should be warned about, and a repeated reading (`session/new`'s own
 * config echo) is not news either. A genuine switch is reported.
 *
 * A waiter is settled even when the value did not change: it asked whether the
 * runtime ANSWERED, not whether the answer differed. Only a frame that can
 * plausibly be the answer settles it (`canConfirm`): the measured `set_mode`
 * announcement is `current_mode_update`, while a `config_option_update` is a
 * periodic echo of the current state — a coalesced echo of the PREVIOUS mode can
 * arrive after the request and must not be mistaken for acceptance.
 */
export function recordCodebuddyLiveMode(
  state: CodebuddyLiveModeState,
  modeId: string,
  canConfirm: boolean,
): boolean {
  const previous = state.permissionMode;
  state.permissionMode = modeId;
  if (canConfirm) {
    state.modeConfirmSerial += 1;
  }
  const waiter = state.modeWaiter;
  if (canConfirm && waiter && state.modeConfirmSerial > waiter.sinceSerial) {
    state.modeWaiter = null;
    waiter.resolve(modeId);
  }
  return previous !== null && previous !== modeId;
}

/**
 * Waits for the first confirmable live-mode announcement pushed after
 * `sinceSerial` (a `CodebuddyLiveModeState.modeConfirmSerial` snapshot).
 *
 * Resolves with that announcement's mode, or `null` when none arrived within
 * `timeoutMs` (an unmeasured silence, which the caller reports rather than
 * treating as acceptance). One that already arrived after the snapshot is
 * answered immediately, so a frame processed before the `set_mode` reply
 * resolves still counts.
 */
export function awaitCodebuddyLiveMode(
  state: CodebuddyLiveModeState,
  sinceSerial: number,
  timeoutMs: number,
): Promise<string | null> {
  if (state.modeConfirmSerial > sinceSerial) {
    return Promise.resolve(state.permissionMode);
  }
  return new Promise<string | null>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const waiter: CodebuddyModeWaiter = {
      sinceSerial,
      resolve: (modeId) => {
        if (timer) clearTimeout(timer);
        resolve(modeId);
      },
    };
    timer = setTimeout(() => {
      if (state.modeWaiter === waiter) {
        state.modeWaiter = null;
      }
      resolve(null);
    }, timeoutMs);
    // One waiter at a time: the driver refuses a concurrent turn on one session.
    state.modeWaiter = waiter;
  });
}
