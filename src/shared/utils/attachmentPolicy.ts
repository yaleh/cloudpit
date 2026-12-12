/**
 * The composer's attachment policy, derived from the backend capability matrix.
 *
 * The matrix is the promise: a provider measured on image blocks only
 * (`supportsFiles: false, supportsImages: true`) may receive images, but an
 * arbitrary file block the runtime has never read must not travel as an
 * upload. `undefined` is the window before the matrix answers — keep the old
 * permissive behaviour rather than withdraw an entry that was already offered.
 */
export type AttachmentMode = 'all' | 'images' | 'none';

export function resolveAttachmentMode(
  capability: { supportsFiles?: boolean; supportsImages?: boolean } | undefined,
): AttachmentMode | undefined {
  if (!capability) {
    return undefined;
  }
  if (capability.supportsFiles) {
    return 'all';
  }
  return capability.supportsImages ? 'images' : 'none';
}
