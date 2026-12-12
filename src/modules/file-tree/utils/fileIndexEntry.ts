/**
 * The `{name, path}` wire shape every file-index endpoint publishes.
 *
 * The reference index (git-aligned, read by @-mentions / the command palette /
 * bare-filename resolution) and the Files-tab search index (disk truth) are
 * deliberately separate sets — see the comments in their hooks — but both
 * endpoints speak the same entry shape. Keeping one guard here stops the two
 * hooks from drifting into subtly different filters for the same payload.
 */
export function isFileIndexEntry(value: unknown): value is { name: string; path: string } {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as { name?: unknown; path?: unknown };
  return typeof entry.name === 'string' && typeof entry.path === 'string';
}
