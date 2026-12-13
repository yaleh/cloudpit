/**
 * The fleet registry seam, as a zero-outbound leaf contract.
 *
 * WHY A LEAF. The cockpit page's data/executor wiring moved into
 * `modules/cockpit/workspace/hooks`. A hook that imported these types from
 * `workspace/cockpitRouting` would make the directory graph
 * `workspace/hooks -> workspace` while the page already imports `workspace -> workspace/hooks`,
 * a two-node SCC the frontend cycle ratchet pins to ZERO. Declaring the seam here (a leaf no
 * feature module points back into) lets both the page and its hooks depend on one definition
 * without closing a cycle. `cockpitRouting.ts` re-exports these names so its public path (and
 * its tests) stay unchanged.
 *
 * The registry is reached through {@link CockpitFleetPort}: the browser cannot spawn the fleet
 * CLI, so the port's production binding is the server route, and a test binds a stub.
 */

/** What the fleet registry answered about one project's pinned 「对人接口会话」. */
export type CockpitFleetReading =
  | { ok: true; interfaceSessionId: string | null }
  | { ok: false; reason: string };

/** The answer to a pin or clear. A refusal carries the reason verbatim so the UI can state it. */
export type CockpitFleetWriteResult = { ok: true } | { ok: false; reason: string };

/**
 * The fleet registry seam. One read and one write, matching the fleet CLI's
 * `registry interface-session get|set|clear` verbs exactly.
 */
export type CockpitFleetPort = {
  /** Reads the project's pinned target session; `null` means nothing is pinned. */
  readInterfaceSession: (projectId: string) => Promise<CockpitFleetReading>;
  /** Pins `sessionId` as the project's target session. */
  writeInterfaceSession: (projectId: string, sessionId: string) => Promise<CockpitFleetWriteResult>;
  /** Un-pins the project's target session. */
  clearInterfaceSession: (projectId: string) => Promise<CockpitFleetWriteResult>;
};

/** The reason recorded when the port throws rather than answering (an unreachable route, a dead CLI). */
export const COCKPIT_FLEET_UNAVAILABLE = 'unavailable';

/**
 * The one read of the project's pinned target session.
 *
 * A THROW IS AN ANSWER here, not an exception to propagate: "the fleet read port could not
 * answer" is one of the states the cockpit must route around (it falls back to the last-opened
 * session and says so), and an unhandled rejection would turn that into a blank stage instead.
 */
export async function readCockpitInterfaceSession(
  port: CockpitFleetPort,
  projectId: string,
): Promise<CockpitFleetReading> {
  try {
    return await port.readInterfaceSession(projectId);
  } catch {
    return { ok: false, reason: COCKPIT_FLEET_UNAVAILABLE };
  }
}

/**
 * The one write path: `sessionId === null` un-pins, anything else pins. Same throw-is-an-answer
 * rule as the read, so the UI can always state why a pin did not happen.
 */
export async function writeCockpitInterfaceSession(
  port: CockpitFleetPort,
  projectId: string,
  sessionId: string | null,
): Promise<CockpitFleetWriteResult> {
  try {
    return sessionId === null
      ? await port.clearInterfaceSession(projectId)
      : await port.writeInterfaceSession(projectId, sessionId);
  } catch {
    return { ok: false, reason: COCKPIT_FLEET_UNAVAILABLE };
  }
}

/**
 * The user's「钉选为目标会话」 action.
 *
 * IT WRITES ONLY TO THE FLEET. The cockpit keeps no local copy of the pin: a second store would
 * be a second answer to "which conversation is this project's target", and the fleet registry is
 * the one downstream consumers (the delegate refusal) actually read.
 */
export async function pinCockpitTargetSession(
  port: CockpitFleetPort,
  projectId: string,
  sessionId: string | null,
): Promise<CockpitFleetWriteResult> {
  return writeCockpitInterfaceSession(port, projectId, sessionId);
}
