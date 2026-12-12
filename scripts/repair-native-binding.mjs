#!/usr/bin/env node
/**
 * Make the `better-sqlite3` native addon loadable again after an install skipped its build.
 *
 * THE DEFECT THIS EXISTS FOR. On 2026-11-26 13:15 CST the main checkout ran
 * `npm ci --ignore-scripts --no-audit --no-fund` (the argv is from the npm debug log; the log was
 * rotated away by a later npx call). `--ignore-scripts` skips `better-sqlite3`'s install script
 * (prebuild-install / node-gyp), so the package directory kept only the tarball contents and had no
 * `build/Release/better_sqlite3.node`. Every criterion that really opens sqlite then died on the
 * import chain:
 *
 *   Error: Could not locate the bindings file. Tried:
 *    → …/node_modules/better-sqlite3/build/Release/better_sqlite3.node
 *       at getConnection (server/modules/database/core/index.ts:162:14)
 *       at server/modules/notifications/vapid-keys.service.ts:7:12
 *
 * The AC-023 criterion reported `tests 1 / pass 0 / fail 1` — a code-looking red whose cause was a
 * dependency install, not the write path it asserts. Putting the cached prebuild back turned the
 * same command into `tests 5 / pass 5 / fail 0` immediately.
 *
 * WHY IT IS CONTAGIOUS. Every worktree under `claudecodeui-worktrees/` links its `node_modules` to
 * the main checkout's (nine of them at filing time), so one bad install in one checkout reds every
 * DB-backed test in every worktree. The environment check in `scripts/optional-deps-preflight.sh`
 * names it in the suite prelude; THIS script is the executable fix that line points at.
 *
 * WHAT IT DOES, AND WHAT IT REFUSES TO DO.
 *
 *   · `--check` only reads: the expected path, the running ABI, and whether a real
 *     `new Database(':memory:')` loads. It writes nothing and exits 1 when the binding is absent or
 *     unloadable.
 *   · Repair first looks in the prebuild-install cache (`~/.npm/_prebuilds` by default) for a
 *     tarball whose name encodes THIS node's ABI, platform and architecture, and extracts
 *     `build/Release/better_sqlite3.node` from it. A tarball built for another ABI/platform/arch
 *     is REFUSED — a wrong-ABI binary that happens to sit at the expected path is worse than a
 *     missing one, because the error moves from "cannot load" to a crash inside sqlite.
 *   · With no cached tarball at all it falls back to `npm rebuild better-sqlite3
 *     --foreground-scripts`. Scripts from an untrusted cache are never executed here.
 *   · It is idempotent: an already-loadable binding is a no-op.
 *
 * `--root` moves WHERE package.json/node_modules are looked up (test seam, so a constructed root
 * can be repaired end-to-end without touching the shared main-checkout node_modules).
 * `--cache-dir` moves the prebuild cache for the same reason.
 *
 * Exit codes: 0 = binding loadable (or repaired); 1 = missing/unloadable/refused/failed;
 *             2 = usage error.
 */

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Repository root that contains this script (`scripts/..`). */
export const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
/** prebuild-install's download cache. */
export const DEFAULT_CACHE_DIR = path.join(os.homedir(), '.npm', '_prebuilds');
/** The package whose native addon is checked. */
export const PACKAGE_NAME = 'better-sqlite3';
/** The binding path `bindings` resolves first inside the package. */
export const BINDING_RELATIVE = path.join('build', 'Release', 'better_sqlite3.node');

/**
 * @typedef {object} RuntimeTriple
 * @property {string} abi  Node's NODE_MODULE_VERSION (`process.versions.modules`)
 * @property {string} platform
 * @property {string} arch
 */

/**
 * The ABI/platform/arch of the RUNNING process — never of whatever produced a cached tarball.
 *
 * @returns {RuntimeTriple}
 */
export function runtimeTriple() {
  return {
    abi: String(process.versions.modules),
    platform: process.platform,
    arch: process.arch,
  };
}

/**
 * @param {string} root
 * @returns {string} the binding path better-sqlite3's `bindings` resolves first
 */
export function expectedBindingPath(root) {
  return path.join(root, 'node_modules', PACKAGE_NAME, BINDING_RELATIVE);
}

/**
 * @param {string} root
 * @returns {string} the installed better-sqlite3 version
 */
export function readPackageVersion(root) {
  const pkgPath = path.join(root, 'node_modules', PACKAGE_NAME, 'package.json');
  if (!existsSync(pkgPath)) {
    throw new Error(`package.json not found: ${pkgPath} (is ${PACKAGE_NAME} installed?)`);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  if (typeof pkg.version !== 'string' || pkg.version.length === 0) {
    throw new Error(`no usable "version" in ${pkgPath}`);
  }
  return pkg.version;
}

/**
 * @typedef {object} PrebuildName
 * @property {string} name
 * @property {string} version
 * @property {string} runtime
 * @property {string} abi
 * @property {string} platform
 * @property {string} arch
 */

/**
 * Parse prebuild-install's cache filename:
 * `<6-hex-hash>-<name>-v<version>-<runtime>-v<abi>-<platform>-<arch>.tar.gz`.
 * The hash prefix is optional so a hand-assembled test cache works too.
 *
 * @param {string} filename
 * @returns {PrebuildName | null}
 */
export function parsePrebuildName(filename) {
  const match =
    /^(?:[0-9a-f]{6}-)?(.+)-v([0-9][0-9A-Za-z.+-]*)-(node|electron)-v([0-9]+)-([a-z0-9]+)-([a-z0-9]+)\.tar\.gz$/.exec(
      path.basename(filename),
    );
  if (!match) return null;
  return {
    name: match[1],
    version: match[2],
    runtime: match[3],
    abi: match[4],
    platform: match[5],
    arch: match[6],
  };
}

/**
 * @param {string} cacheDir
 * @returns {Array<{ file: string, meta: PrebuildName }>}
 */
export function listPrebuilds(cacheDir) {
  if (!existsSync(cacheDir)) return [];
  /** @type {Array<{ file: string, meta: PrebuildName }>} */
  const found = [];
  for (const entry of readdirSync(cacheDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const meta = parsePrebuildName(entry.name);
    if (meta) found.push({ file: path.join(cacheDir, entry.name), meta });
  }
  return found;
}

/**
 * @param {Array<{ file: string, meta: PrebuildName }>} prebuilds
 * @param {RuntimeTriple & { version: string }} want
 * @returns {{ file: string, meta: PrebuildName } | null}
 */
export function selectPrebuild(prebuilds, want) {
  return (
    prebuilds.find(
      (entry) =>
        entry.meta.name === PACKAGE_NAME &&
        entry.meta.runtime === 'node' &&
        entry.meta.version === want.version &&
        entry.meta.abi === want.abi &&
        entry.meta.platform === want.platform &&
        entry.meta.arch === want.arch,
    ) ?? null
  );
}

/**
 * Load the package the way a test would: from the given root, opening a real in-memory database.
 * A child process is used so the result is a reading of the on-disk files rather than of this
 * process's module cache (and so a repair can be observed without restarting the checker).
 *
 * @param {string} root
 * @returns {{ ok: boolean, detail: string }}
 */
export function probeBinding(root) {
  const code =
    `const Database = require(${JSON.stringify(PACKAGE_NAME)}); ` +
    `const db = new Database(':memory:'); db.close();`;
  const result = spawnSync(process.execPath, ['-e', code], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (result.error) return { ok: false, detail: result.error.message };
  if (result.status === 0) return { ok: true, detail: 'ok' };
  const lines = (result.stderr || '').trim().split('\n');
  const signal = lines.find((line) =>
    /Could not locate|NODE_MODULE_VERSION|invalid ELF|wrong ELF|Error:/.test(line),
  );
  return {
    ok: false,
    detail: signal || lines[0] || `probe exited ${String(result.status)}`,
  };
}

/**
 * Extract only `build/Release/better_sqlite3.node` from a prebuild tarball. Re-extracting the same
 * tarball writes the same bytes, so the operation is idempotent.
 *
 * @param {string} tarball
 * @param {string} destination
 * @returns {void}
 */
export function extractBinding(tarball, destination) {
  const member = BINDING_RELATIVE.split(path.sep).join('/');
  const staging = mkdtempSync(path.join(os.tmpdir(), 'native-binding-extract-'));
  try {
    const result = spawnSync('tar', ['-xzf', tarball, '-C', staging, member], {
      encoding: 'utf8',
    });
    if (result.error) throw new Error(`tar failed: ${result.error.message}`);
    if (result.status !== 0) {
      throw new Error(`tar exited ${String(result.status)}: ${(result.stderr || '').trim()}`);
    }
    const extracted = path.join(staging, member);
    if (!existsSync(extracted)) {
      throw new Error(`tarball does not contain ${member}: ${tarball}`);
    }
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(extracted, destination);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Raised when the cache holds only prebuilds built for another ABI/platform/arch. */
export class RepairRefusedError extends Error {}

/**
 * Restore a loadable binding, or report that one is already there.
 *
 * @param {{ root?: string, cacheDir?: string, log?: (line: string) => void }} [options]
 * @returns {{ status: 'already-ok' | 'repaired-from-cache' | 'repaired-by-npm', binding: string, abi: string, tarball?: string }}
 */
export function repairBinding(options = {}) {
  const root = options.root ?? REPO_ROOT;
  const cacheDir = options.cacheDir ?? DEFAULT_CACHE_DIR;
  const log = options.log ?? (() => {});
  const triple = runtimeTriple();
  const binding = expectedBindingPath(root);

  const before = probeBinding(root);
  if (before.ok) {
    log(`NATIVE-BINDING status=already-ok abi=${triple.abi} binding=${binding}`);
    return { status: 'already-ok', binding, abi: triple.abi };
  }

  const version = readPackageVersion(root);
  const prebuilds = listPrebuilds(cacheDir);
  const match = selectPrebuild(prebuilds, { ...triple, version });

  if (match) {
    log(`NATIVE-BINDING repair-source=cache tarball=${match.file} abi=${triple.abi}`);
    extractBinding(match.file, binding);
    const after = probeBinding(root);
    if (!after.ok) {
      throw new Error(
        `extracted ${match.file} but the binding still does not load: ${after.detail}`,
      );
    }
    log(`NATIVE-BINDING status=repaired source=cache abi=${triple.abi} binding=${binding}`);
    return { status: 'repaired-from-cache', binding, abi: triple.abi, tarball: match.file };
  }

  const samePackage = prebuilds.filter((entry) => entry.meta.name === PACKAGE_NAME);
  if (samePackage.length > 0) {
    const offered = samePackage
      .map(
        (entry) =>
          `${path.basename(entry.file)}(abi=${entry.meta.abi},${entry.meta.platform},${entry.meta.arch})`,
      )
      .join(', ');
    throw new RepairRefusedError(
      `REFUSED reason=no-matching-prebuild abi=${triple.abi} platform=${triple.platform} ` +
        `arch=${triple.arch} version=${version} cache=${cacheDir} offered=${offered} — ` +
        `refusing to place a native binary built for another ABI/platform/arch`,
    );
  }

  log(`NATIVE-BINDING repair-source=npm-rebuild abi=${triple.abi} root=${root}`);
  const rebuild = spawnSync('npm', ['rebuild', PACKAGE_NAME, '--foreground-scripts'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10 * 60 * 1000,
  });
  if (rebuild.error) throw new Error(`npm rebuild failed: ${rebuild.error.message}`);
  if (rebuild.status !== 0) {
    throw new Error(
      `npm rebuild exited ${String(rebuild.status)}: ${(rebuild.stderr || '').trim().slice(-2000)}`,
    );
  }
  const after = probeBinding(root);
  if (!after.ok) {
    throw new Error(`npm rebuild finished but the binding does not load: ${after.detail}`);
  }
  log(`NATIVE-BINDING status=repaired source=npm-rebuild abi=${triple.abi} binding=${binding}`);
  return { status: 'repaired-by-npm', binding, abi: triple.abi };
}

/**
 * @param {string} root
 * @returns {{ ok: boolean, binding: string, abi: string, detail: string }}
 */
export function checkBinding(root) {
  const probe = probeBinding(root);
  return {
    ok: probe.ok,
    binding: expectedBindingPath(root),
    abi: runtimeTriple().abi,
    detail: probe.detail,
  };
}

const USAGE = `usage: node scripts/repair-native-binding.mjs [--check] [--root <dir>] [--cache-dir <dir>]

  --check         只判不写：退出 1 表示绑定缺失或不可加载（输出 abi 与期望路径）。
  --root <dir>    被测位置（默认脚本所在仓库根）。测试接缝。
  --cache-dir     预构建缓存目录（默认 ~/.npm/_prebuilds）。
  -h, --help      本帮助。
`;

/**
 * @param {string[]} argv
 * @returns {number} process exit code
 */
function main(argv) {
  let root = REPO_ROOT;
  let cacheDir = DEFAULT_CACHE_DIR;
  let check = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      check = true;
    } else if (arg === '--root') {
      const value = argv[i + 1];
      if (value === undefined) {
        console.error('repair-native-binding: --root needs a directory');
        return 2;
      }
      root = value;
      i += 1;
    } else if (arg === '--cache-dir') {
      const value = argv[i + 1];
      if (value === undefined) {
        console.error('repair-native-binding: --cache-dir needs a directory');
        return 2;
      }
      cacheDir = value;
      i += 1;
    } else if (arg === '-h' || arg === '--help') {
      process.stdout.write(USAGE);
      return 0;
    } else {
      console.error(`repair-native-binding: unknown argument: ${arg}`);
      process.stderr.write(USAGE);
      return 2;
    }
  }

  if (check) {
    const reading = checkBinding(root);
    const state = reading.ok ? 'ok' : existsSync(reading.binding) ? 'unloadable' : 'missing';
    const line = `repair-native-binding: NATIVE-BINDING check=${state} abi=${reading.abi} expected-at=${reading.binding} detail=${reading.detail}`;
    if (reading.ok) {
      console.log(line);
      return 0;
    }
    console.error(line);
    return 1;
  }

  try {
    repairBinding({ root, cacheDir, log: (line) => console.log(`repair-native-binding: ${line}`) });
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`repair-native-binding: ${message}`);
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
