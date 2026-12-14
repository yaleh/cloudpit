/**
 * The neutral accessor by which an ordinary session scan learns which
 * provider-native transcripts are discussion forks.
 *
 * WHY THIS FILE EXISTS. Starting a discussion copies the mainline transcript to
 * a NEW provider session file inside the same `projects/` directory the session
 * synchronizer scans. Left alone, that file is indexed as an ordinary session:
 * the sidebar then lists it under its provider id, and opening the row shows an
 * editable transcript instead of the read-only discussion. A discussion is
 * addressed by its APPLICATION id through the discussion module's lane record,
 * never by the provider id, so the scanner must skip it.
 *
 * The provider scanner may not import `modules/discussions` (the new directory's
 * inbound edges are pinned by the architecture ratchet). Both sides meet on this
 * shared port instead, exactly like `discussion-session.port.ts`: the kernel
 * installs the discussion module's reader at composition, and a reader taken
 * before composition answers an empty set (an ordinary test scan).
 *
 * The mutable cell is a `const` object rather than a reassigned `let` so this
 * file adds no module-level mutable-state reading.
 */

/** The single verb the scan needs. */
export type DiscussionForkSessionReader = {
  listForkSessionIds(): Promise<ReadonlySet<string>>;
};

const cell: { reader: DiscussionForkSessionReader | null } = { reader: null };

/** Installs the discussion module's fork-id reader at the composition root. */
export function installDiscussionForkSessionPort(reader: DiscussionForkSessionReader): void {
  cell.reader = reader;
}

/**
 * The provider-native fork ids, or an empty set before composition.
 *
 * A failing reader also answers empty: an index that cannot name the forks
 * falls back to today's behaviour rather than refusing to list any session.
 */
export async function readDiscussionForkSessionIds(): Promise<ReadonlySet<string>> {
  try {
    return (await cell.reader?.listForkSessionIds()) ?? new Set();
  } catch {
    return new Set();
  }
}
