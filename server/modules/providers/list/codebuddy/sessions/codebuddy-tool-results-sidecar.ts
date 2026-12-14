import { copyFile, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The fork's `tool-results/` sidecar: copied beside the new session, with the
 * new transcript's absolute links rewritten to it.
 *
 * The measured no-p CLI fork copies TRANSCRIPT BYTES only (proposal §3): a
 * session whose rows point at `<sourceId>/tool-results/<file>` would keep those
 * absolute links, so deleting the source would strand large tool outputs the
 * branch still draws. This module is that missing half.
 *
 * The source is only read. A missing or empty tree is a no-op: the fork must
 * not gain an empty `<newId>/tool-results/` directory the person never made.
 */

/** Every file below `root`, as paths relative to it (directories recurse). */
async function listSidecarFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      for (const nested of await listSidecarFiles(path.join(root, entry.name))) {
        found.push(path.join(entry.name, nested));
      }
    } else if (entry.isFile()) {
      found.push(entry.name);
    }
  }
  return found;
}

/** Copies `<sourceId>/tool-results/` to `<newId>/tool-results/` and rewrites links. */
export async function copyCodebuddyToolResultsSidecar(
  sourceRoot: string,
  forkRoot: string,
  forkedPath: string,
): Promise<{ copied: number }> {
  let relativeFiles: string[];
  try {
    relativeFiles = await listSidecarFiles(sourceRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { copied: 0 };
    throw error;
  }
  if (relativeFiles.length === 0) return { copied: 0 };

  for (const relative of relativeFiles) {
    const destination = path.join(forkRoot, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(sourceRoot, relative), destination);
  }

  // The copied rows still carry absolute links into the SOURCE session. Point
  // them at the fork's own sidecar, or deleting the source strands them.
  const content = await readFile(forkedPath, 'utf8');
  if (content.includes(sourceRoot)) {
    const temporaryPath = `${forkedPath}.sidecar-${process.pid}-${Date.now()}.tmp`;
    await writeFile(temporaryPath, content.split(sourceRoot).join(forkRoot), 'utf8');
    await rename(temporaryPath, forkedPath);
  }
  return { copied: relativeFiles.length };
}
