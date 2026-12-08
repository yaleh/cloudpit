/**
 * The CLIENT root one e2e run serves: a content-addressed snapshot of this checkout's client tree.
 *
 * WHY THIS MODULE EXISTS. `playwright.config.ts` starts Vite as a `webServer`, and until this module
 * the entry declared no `cwd` — so Playwright started Vite in `CONFIG_DIR`, the checkout the config
 * file lives in. Everything else about a run was already isolated (its data directory, its ports, its
 * dependency cache, the server's env-free shadow); the client's SOURCE TREE was not. That matters
 * because a criterion does not run in a private copy of the repository: the goal gate evaluates it in
 * the main checkout, and fan-in's `ff` step lands commits into that same checkout *while the gate is
 * running*. A landing that writes `src/` then reaches Vite's watcher mid-case; for a module with no
 * `import.meta.hot.accept` (e.g. `src/shared/api/index.ts`) the update bubbles to the entry and the page
 * FULLY RELOADS. A case that was a few assertions in loses its page and fails for a reason none of
 * its own assertions can name (recorded on AC-345: case 6, "the client must report the malformed call
 * as recoverable", 41.0s, Vite `ws proxy error: write EPIPE` in the same second).
 *
 * WHAT THIS DOES. At config evaluation — before Playwright spawns either webServer — the run copies
 * the tree Vite needs into a directory and points the client `webServer.cwd` at it. The copy is a
 * REAL copy, never `cp -al`: a hardlink would share the inode with the checkout, so fan-in's
 * in-place write would change the bytes Vite reads exactly as before. `node_modules` is the one
 * symlink (the install is shared and never written), the same shape `envFreeServerRoot` uses for the
 * server.
 *
 * WHY THE PATH IS CONTENT-ADDRESSED, NOT `mkdtemp`-UNIQUE. Vite decides whether the pre-bundle it
 * finds on disk is still usable by comparing a `configHash` that includes `config.root`
 * (`getConfigHash` in `vite/dist/node`, `root: config.root`). A run's client root is this directory,
 * so a `mkdtemp` name made that hash differ in every run. `seedViteCache` (playwright.config.ts)
 * copies a sibling run's dependency pre-bundle into the run's private cache, but that metadata was
 * written against the *sibling's* root, so its `configHash` could never equal the receiving run's:
 * Vite printed `Re-optimizing dependencies because vite config has changed` and rebuilt all ~98
 * dependencies from scratch inside the criterion's startup budget. On 2026-12-08 the same tree
 * passed at 09:00:48 and failed at 09:05:48 because a quiet cold optimize committed in ~13s while a
 * loaded one took ~33s and blew `warmClientStartup`'s 25s budget; the test body never ran. The
 * four sibling runs' caches showed the fingerprint plainly — a constant `lockfileHash` and a
 * different `configHash` each (`6ea9670b`, `07b8795d`, `cd77456a`, `b807d341`).
 *
 * So the snapshot path is derived from the *content* of the client tree instead: two runs of the
 * same source serve the same path, `config.root` (and the `resolve.alias` entries, which the config
 * file derives from its own `import.meta.url`) are identical, `configHash` is identical, and the
 * seeded metadata is one Vite accepts. A source change yields a new key and a fresh snapshot; the
 * old one stays cached for runs still using it and is pruned by age/count. This also makes the copy
 * an amortized cost instead of a per-run one: a rebuild happens only when the client tree changes.
 *
 * WHAT IS COPIED. The directories the client graph reaches (`src`, `shared` behind the `@shared`
 * alias, `public`) and the root config files Vite itself reads (`index.html`, `package.json`,
 * `package-lock.json`, `vite.config.*`, `postcss.config.*`, `tailwind.config.*`, `tsconfig*.json`,
 * `.env*`). A root entry outside that declaration is deliberately not copied: the checkout root also
 * holds run logs, build output and the whole server tree, and none of them is part of what the
 * browser is served.
 *
 * LIFECYCLE. The runner evaluates the config first and is the process that starts the servers;
 * workers re-evaluate it. The owner publishes the snapshot path through `QUAY_E2E_CLIENT_ROOT` and
 * the workers reuse it (first-writer-wins, the pattern the run's other cross-process paths use). The
 * snapshot itself is a cache and is *not* removed when the run exits: concurrent siblings of the
 * same source share the one directory, and the next run is exactly what the stable path is for.
 * Entries older than `STALE_SNAPSHOT_MS` or beyond the newest `SNAPSHOT_RETENTION_COUNT` are pruned
 * when a run resolves the cache. `QUAY_E2E_CLIENT_ROOT=off` is the CONTROL arm: it degrades the
 * client root back to the checkout, which is how the isolation can be shown to be the reason a
 * probe run stays green (`removeClientSnapshot` refuses any path that is not named as a snapshot,
 * so the control arm can never delete the checkout it degraded to).
 *
 * @module scripts/e2e-client-root
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Published to workers so they address the owner's snapshot instead of building a second one. */
export const CLIENT_ROOT_ENV = 'QUAY_E2E_CLIENT_ROOT';
/** The control-arm value: serve the checkout itself, exactly as the pre-isolation config did. */
export const CLIENT_ROOT_CONTROL_VALUE = 'off';
/** Directories under the checkout root that belong to the client graph. */
export const CLIENT_SOURCE_DIRECTORIES = Object.freeze(['src', 'shared', 'public']);
/**
 * Root files Vite or the client reads. Everything else at the checkout root (logs, `dist/`, the
 * server tree) is not part of what the browser is served and is deliberately left out of the copy.
 * The lockfile is included so Vite's own `lockfileHash` is meaningful inside the snapshot: it keys
 * the pre-bundle on installed versions, and copying it makes an `npm install` invalidate the seed
 * exactly as it would in the checkout.
 */
const ROOT_FILE_PATTERNS = Object.freeze([
  /^index\.html$/,
  /^package\.json$/,
  /^package-lock\.json$/,
  /^npm-shrinkwrap\.json$/,
  /^vite\.config\.[cm]?[jt]s$/,
  /^postcss\.config\.[cm]?[jt]s$/,
  /^tailwind\.config\.[cm]?[jt]s$/,
  /^tsconfig(?:\..+)?\.json$/,
  /^\.env(?:\..+)?$/,
]);
/** Never copied: the install is symlinked, and `.git` is not client source. */
const SKIP_ROOT_ENTRIES = new Set(['node_modules', '.git']);
/** Basename marker every snapshot directory, and the cache that holds them, carries. */
const SNAPSHOT_MARKER = '-clientroot-';
/** Written last inside a snapshot and committed by the directory rename; proves it is complete. */
const SNAPSHOT_KEY_MARKER = '.quay-e2e-clientroot-key';
/** Bumped when the hash or copy declaration changes, so old snapshots are not mistaken for new. */
const SNAPSHOT_KEY_VERSION = 'v1';
/** Characters of the sha256 carried in the path. Collisions at this width are not a practical risk. */
const SNAPSHOT_KEY_LENGTH = 16;
/** A snapshot this old is not being served by any run; pruning it cannot strand an active one. */
export const STALE_SNAPSHOT_MS = 6 * 60 * 60 * 1000;
/** Keep at least this many recent snapshots so a short back-and-forth does not thrash the copy. */
export const SNAPSHOT_RETENTION_COUNT = 8;

/**
 * The `mkdtemp`-era prefix a snapshot used to carry, kept for the cache directory's name so a
 * leftover directory still says WHICH checkout it was copied from and the cleanup guard recognizes
 * it.
 * @param {string} sourceRoot
 * @returns {string}
 */
export function snapshotPrefix(sourceRoot) {
  return `.${path.basename(sourceRoot)}${SNAPSHOT_MARKER}`;
}

/**
 * The directory that holds every content-addressed snapshot of `sourceRoot`.
 * @param {string} sourceRoot
 * @returns {string}
 */
export function clientRootCacheDir(sourceRoot) {
  return path.join(path.dirname(sourceRoot), `${snapshotPrefix(sourceRoot)}cache`);
}

/**
 * True for a root entry whose name is part of the client tree declaration above.
 * @param {string} name
 * @returns {boolean}
 */
function isClientRootFile(name) {
  return ROOT_FILE_PATTERNS.some((pattern) => pattern.test(name));
}

/**
 * True for a directory this module created and committed (a 16-character content key), as opposed
 * to a `.staging-` directory a concurrent run is still filling.
 * @param {string} name
 * @returns {boolean}
 */
function isCommittedSnapshotName(name) {
  return new RegExp(`^[0-9a-f]{${SNAPSHOT_KEY_LENGTH}}$`).test(name);
}

/**
 * Folds one file or symlink into the tree hash.
 *
 * Content only — never mtime, inode or the checkout's own path — because the whole point is that
 * two checkouts serving the same bytes produce the same key. A symlink is hashed by its target
 * string, which is also how `fs.cpSync` copies it.
 * @param {import('node:crypto').Hash} hash
 * @param {string} file
 * @param {string} relative
 */
function updateHashWithEntry(hash, file, relative) {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink()) {
    hash.update(`link\0${relative}\0${fs.readlinkSync(file)}\0`);
    return;
  }
  if (!stat.isFile()) return;
  hash.update(`file\0${relative}\0${stat.size}\0`);
  hash.update(fs.readFileSync(file));
  hash.update('\0');
}

/**
 * Folds one client source directory into the tree hash, in a deterministic order.
 * @param {import('node:crypto').Hash} hash
 * @param {string} directory
 * @param {string} relative
 */
function hashDirectory(hash, directory, relative) {
  const entries = fs.readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const childRelative = `${relative}/${entry.name}`;
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      hash.update(`dir\0${childRelative}\0`);
      hashDirectory(hash, child, childRelative);
    } else {
      updateHashWithEntry(hash, child, childRelative);
    }
  }
}

/**
 * The content key of a snapshot-shaped tree: the client source directories plus the declared root
 * files.
 *
 * Paths and mtimes never travel into the key, so two checkouts with the same bytes produce the same
 * key. The cache directory is already per checkout (`clientRootCacheDir`), so the install identity
 * does not need to be in the key; the lockfile is, and that is what Vite itself keys the pre-bundle
 * on. A copied `node_modules` link target therefore cannot make two identical trees disagree here.
 * @param {string} sourceRoot
 * @returns {string}
 */
export function clientTreeKey(sourceRoot) {
  const hash = crypto.createHash('sha256');
  hash.update(`${SNAPSHOT_KEY_VERSION}\0`);
  const rootFiles = fs
    .readdirSync(sourceRoot, { withFileTypes: true })
    .map((entry) => entry.name)
    .filter((name) => isClientRootFile(name))
    .sort();
  for (const name of rootFiles) updateHashWithEntry(hash, path.join(sourceRoot, name), name);
  for (const name of [...CLIENT_SOURCE_DIRECTORIES].sort()) {
    const directory = path.join(sourceRoot, name);
    let stat;
    try {
      stat = fs.lstatSync(directory);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    hash.update(`tree\0${name}\0`);
    hashDirectory(hash, directory, name);
  }
  return hash.digest('hex').slice(0, SNAPSHOT_KEY_LENGTH);
}

/**
 * Copies the client tree out of `sourceRoot` into `target`, which must already exist.
 * @param {string} sourceRoot
 * @param {string} target
 */
function copyClientTree(sourceRoot, target) {
  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true })) {
    if (SKIP_ROOT_ENTRIES.has(entry.name)) continue;
    const source = path.join(sourceRoot, entry.name);
    const destination = path.join(target, entry.name);
    if (entry.isDirectory()) {
      if (!CLIENT_SOURCE_DIRECTORIES.includes(entry.name)) continue;
      fs.cpSync(source, destination, { recursive: true });
    } else if (entry.isFile() && isClientRootFile(entry.name)) {
      fs.copyFileSync(source, destination);
    } else if (entry.isSymbolicLink() && isClientRootFile(entry.name)) {
      fs.symlinkSync(fs.readlinkSync(source), destination);
    }
  }
  // The install is shared and read-only for the run; a symlink keeps the copy at source size and
  // is the same construction the server's env-free shadow uses.
  const modules = path.join(sourceRoot, 'node_modules');
  if (fs.existsSync(modules)) fs.symlinkSync(modules, path.join(target, 'node_modules'));
}

/**
 * Reads the completeness marker of a committed snapshot, or '' when it is absent or invalid.
 * @param {string} root
 * @returns {string}
 */
function snapshotKeyOf(root) {
  try {
    return fs.readFileSync(path.join(root, SNAPSHOT_KEY_MARKER), 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * Removes one snapshot directory, and refuses to remove anything that is not named as one.
 *
 * The guard is load-bearing rather than defensive: the control arm resolves the client root to the
 * checkout itself, and a cleanup path that trusted its argument would delete the whole checkout at
 * the end of exactly the run that was meant to prove isolation was off. A committed snapshot is
 * named by its key, so the marker is checked on the directory's own name and on its parent (the
 * cache directory).
 * @param {string} root
 * @returns {boolean} whether a directory was removed
 */
export function removeClientSnapshot(root) {
  if (typeof root !== 'string' || root.length === 0) return false;
  if (!path.basename(root).includes(SNAPSHOT_MARKER) && !path.basename(path.dirname(root)).includes(SNAPSHOT_MARKER)) {
    return false;
  }
  let stat;
  try {
    stat = fs.lstatSync(root);
  } catch {
    return false;
  }
  // A symlink whose name carries the marker is not a snapshot we created: `mkdtemp` makes a real
  // directory, so a link here is something else wearing the name.
  if (!stat.isDirectory()) return false;
  fs.rmSync(root, { recursive: true, force: true });
  return true;
}

/**
 * Drops snapshots no run can still be serving: entries past the newest `SNAPSHOT_RETENTION_COUNT`,
 * or older than `STALE_SNAPSHOT_MS`. Staging directories from crashed runs are swept by the same
 * age rule.
 *
 * `keep` is the directory this run just resolved and is never a prune candidate.
 * @param {string} cacheDir
 * @param {string} keep
 */
export function pruneSnapshots(cacheDir, keep) {
  let entries;
  try {
    entries = fs.readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return;
  }
  const now = Date.now();
  const committed = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const absolute = path.join(cacheDir, entry.name);
    if (entry.name.startsWith('.staging-')) {
      try {
        if (now - fs.statSync(absolute).mtimeMs > STALE_SNAPSHOT_MS) removeClientSnapshot(absolute);
      } catch {
        // Concurrently removed is the desired end state anyway.
      }
      continue;
    }
    if (!isCommittedSnapshotName(entry.name)) continue;
    try {
      committed.push({ absolute, at: fs.statSync(absolute).mtimeMs });
    } catch {
      // Vanished between readdir and stat; nothing to prune.
    }
  }
  committed.sort((left, right) => right.at - left.at);
  for (let index = 0; index < committed.length; index += 1) {
    const { absolute, at } = committed[index];
    // `keep` is this run's root and sits first (it was just committed or resolved), so counting it
    // here keeps the retained set at exactly the bound rather than the bound plus one.
    if (absolute === keep) continue;
    if (index < SNAPSHOT_RETENTION_COUNT && now - at < STALE_SNAPSHOT_MS) continue;
    removeClientSnapshot(absolute);
  }
}

/**
 * Returns this source tree's snapshot, building it only when the content key is not already cached.
 *
 * The build lands in a `.staging-` directory and is committed by a single directory rename, the way
 * Vite commits its own pre-bundle: a concurrent run finds either no snapshot under the key or a
 * complete one. If another run wins the rename, this one discards its staging copy and serves the
 * winner — the bytes are identical by construction.
 * @param {{ sourceRoot: string }} options
 * @returns {{ root: string, key: string, reused: boolean, cleanup: () => boolean }}
 */
export function createClientSnapshot({ sourceRoot }) {
  const cacheDir = clientRootCacheDir(sourceRoot);
  fs.mkdirSync(cacheDir, { recursive: true });

  const sourceKey = clientTreeKey(sourceRoot);
  const cached = path.join(cacheDir, sourceKey);
  if (snapshotKeyOf(cached) === `${SNAPSHOT_KEY_VERSION}:${sourceKey}`) {
    pruneSnapshots(cacheDir, cached);
    // Retained on purpose: the next run of this source is the reason the path is deterministic.
    return { root: cached, key: sourceKey, reused: true, cleanup: () => false };
  }

  const staging = fs.mkdtempSync(path.join(cacheDir, '.staging-'));
  try {
    copyClientTree(sourceRoot, staging);
    // Hash the bytes that were actually copied, not the ones read a moment earlier: a landing that
    // wrote the checkout between the two must not leave a snapshot filed under the wrong key.
    const key = clientTreeKey(staging);
    const root = path.join(cacheDir, key);
    if (snapshotKeyOf(root) !== `${SNAPSHOT_KEY_VERSION}:${key}`) {
      fs.writeFileSync(path.join(staging, SNAPSHOT_KEY_MARKER), `${SNAPSHOT_KEY_VERSION}:${key}`);
      try {
        fs.renameSync(staging, root);
      } catch (error) {
        // Another run committed the same key first. Its snapshot is byte-identical; use it.
        const code = /** @type {{ code?: string }} */ (error).code;
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error;
        fs.rmSync(staging, { recursive: true, force: true });
      }
    } else {
      fs.rmSync(staging, { recursive: true, force: true });
    }
    pruneSnapshots(cacheDir, root);
    return { root, key, reused: key !== sourceKey, cleanup: () => false };
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Resolves this run's client root, publishing it to workers.
 *
 * Returns the owner's snapshot on the first evaluation and the published path on every worker
 * re-evaluation (`createSnapshot` is not even called there), and the checkout under the control arm.
 * The snapshot is content-addressed and retained, so an exit does not remove it — a concurrent
 * sibling, or the next run of the same source, may still be serving from it.
 * @param {{
 *   configDir: string,
 *   env?: Record<string, string | undefined>,
 *   log?: (line: string) => void,
 *   createSnapshot?: (options: { sourceRoot: string }) => { root: string, key?: string, reused?: boolean },
 * }} options
 * @returns {string}
 */
export function resolveClientRoot({
  configDir,
  env = process.env,
  log = (line) => console.log(line),
  createSnapshot = createClientSnapshot,
}) {
  const published = env[CLIENT_ROOT_ENV];
  if (published === CLIENT_ROOT_CONTROL_VALUE) {
    // The control arm prints the degradation as well as the path, so a reader can tell "isolation was
    // switched off" apart from "isolation was on and produced the checkout's own path".
    log(`[e2e] client-root=${configDir} config-root=${configDir} degraded=control`);
    return configDir;
  }
  if (published !== undefined && published.length > 0) return published;

  const snapshot = createSnapshot({ sourceRoot: configDir });
  env[CLIENT_ROOT_ENV] = snapshot.root;
  const key = typeof snapshot.key === 'string' ? ` key=${snapshot.key}` : '';
  const reused = snapshot.reused === true ? ' reused=1' : '';
  log(`[e2e] client-root=${snapshot.root} config-root=${configDir}${key}${reused}`);
  return snapshot.root;
}
