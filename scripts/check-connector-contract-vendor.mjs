#!/usr/bin/env node
/**
 * Verify the vendored Cloudpit Connector API v1 contract.
 *
 * Checks, in order:
 *  1. vendor/connector-v1/VENDOR.json names the frozen tag `connector-api-v1.0.0`
 *     at commit `b4d53c9...` with a SHA-256 for every vendored file, and the
 *     vendored tree matches that manifest exactly (no extra, missing or edited
 *     bytes — editing a vendored file fails here).
 *  2. The Pitlane contract directory (PITLANE_CONTRACT_DIR, defaulting to the
 *     sibling `../pitlane/docs/contracts/connector-v1` checkout) resolves the tag
 *     to that commit and its bytes at the tag and in the working tree are
 *     byte-identical to the manifest.
 *  3. The vendored `contract-lint.mjs` and `smoke.mjs` exit 0.
 *
 *   PITLANE_CONTRACT_DIR=/path/to/pitlane/docs/contracts/connector-v1 \
 *     node scripts/check-connector-contract-vendor.mjs
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR_DIR = path.join(REPO_ROOT, 'vendor', 'connector-v1');
const MANIFEST_PATH = path.join(VENDOR_DIR, 'VENDOR.json');
const EXPECTED_TAG = 'connector-api-v1.0.0';
const EXPECTED_COMMIT_PREFIX = 'b4d53c9';

/** @type {string[]} */
const problems = [];
/** @param {string} message */
const note = (message) => { problems.push(message); };
/** @param {string | Uint8Array} buffer */
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** @param {unknown} error */
function catchDetails(error) {
  const detail = /** @type {{ status?: number | null, stdout?: string, stderr?: string, message?: string }} */ (error);
  return detail ?? {};
}

/**
 * @param {string} dir
 * @param {string} [relative]
 * @returns {string[]}
 */
function collectVendoredFiles(dir, relative = '') {
  /** @type {string[]} */
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...collectVendoredFiles(path.join(dir, entry.name), rel));
    } else if (entry.isFile() && rel !== 'VENDOR.json' && rel !== 'check.mjs') {
      files.push(rel);
    }
  }
  return files;
}

/**
 * @param {string} scriptPath
 * @param {string} label
 * @returns {{ ok: boolean, output: string }}
 */
function runNodeScript(scriptPath, label) {
  try {
    const result = execFileSync(process.execPath, [scriptPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output: result };
  } catch (error) {
    const detail = catchDetails(error);
    const stdout = String(detail.stdout ?? '').trim();
    const stderr = String(detail.stderr ?? '').trim();
    note(`${label} exited ${detail.status ?? 'non-zero'}${stderr ? `: ${stderr.split('\n').slice(-3).join(' | ')}` : ''}${!stderr && stdout ? `: ${stdout.split('\n').slice(-3).join(' | ')}` : ''}`);
    return { ok: false, output: stdout };
  }
}

function main() {
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  } catch (error) {
    note(`cannot read vendor/connector-v1/VENDOR.json: ${catchDetails(error).message}`);
    return finish();
  }

  // Two manifest shapes are accepted: this task's original {source:{tag,commit}, files:{path: sha}}
  // and the canonical vendor/connector-v1/VENDOR.json landed by gap-m2-5-vendor-contract
  // ({tag, sourceCommit/sourceCommitFull, files:[{path, sha256, bytes}]}). The canonical shape must
  // win when both exist — vendor/connector-v1/check.mjs reads that shape, and this checker must not
  // become a second, divergent schema.
  const source = {
    tag: manifest.tag ?? manifest.source?.tag,
    commit: manifest.sourceCommitFull ?? manifest.sourceCommit ?? manifest.source?.commit,
  };
  if (source.tag !== EXPECTED_TAG) {
    note(`VENDOR.json source.tag is ${JSON.stringify(source.tag)}, expected ${EXPECTED_TAG}`);
  }
  if (typeof source.commit !== 'string' || !source.commit.startsWith(EXPECTED_COMMIT_PREFIX)) {
    note(`VENDOR.json source.commit is ${JSON.stringify(source.commit)}, expected a commit starting with ${EXPECTED_COMMIT_PREFIX}`);
  }
  /** @type {Array<{ path?: unknown, sha256?: unknown }>} */
  const manifestEntries = Array.isArray(manifest.files) ? manifest.files : [];
  /** @type {Record<string, string>} */
  const manifestFiles = Array.isArray(manifest.files)
    ? Object.fromEntries(
        manifestEntries
          .filter((entry) => typeof entry.path === 'string' && typeof entry.sha256 === 'string')
          .map((entry) => [String(entry.path), String(entry.sha256)]),
      )
    : manifest.files && typeof manifest.files === 'object'
      ? manifest.files
      : {};
  let taggedCommit = source.commit;

  const actualFiles = collectVendoredFiles(VENDOR_DIR);
  const manifestPaths = Object.keys(manifestFiles).sort();
  for (const file of manifestPaths) {
    if (!actualFiles.includes(file)) {
      note(`vendored file is listed in VENDOR.json but missing on disk: ${file}`);
      continue;
    }
    const digest = sha256(readFileSync(path.join(VENDOR_DIR, file)));
    if (digest !== manifestFiles[file]) {
      note(`vendored file hash mismatch for ${file}: manifest ${manifestFiles[file]}, disk ${digest}`);
    }
  }
  for (const file of actualFiles) {
    if (!Object.prototype.hasOwnProperty.call(manifestFiles, file)) {
      note(`vendored file is not listed in VENDOR.json: ${file}`);
    }
  }

  const pitlaneDir = path.resolve(
    process.env.PITLANE_CONTRACT_DIR || path.join(REPO_ROOT, '..', 'pitlane', 'docs', 'contracts', 'connector-v1'),
  );
  if (!existsSync(pitlaneDir)) {
    note(`Pitlane contract directory not found: ${pitlaneDir} (set PITLANE_CONTRACT_DIR)`);
  } else {
    /** @type {string | undefined} */
    let gitRoot;
    /** @type {string | undefined} */
    let resolvedCommit;
    try {
      gitRoot = realpathSync(execFileSync('git', ['-C', pitlaneDir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());
      resolvedCommit = execFileSync('git', ['-C', gitRoot, 'rev-parse', `${EXPECTED_TAG}^{commit}`], { encoding: 'utf8' }).trim();
      taggedCommit = resolvedCommit;
    } catch (error) {
      const detail = catchDetails(error);
      note(`cannot resolve Pitlane tag ${EXPECTED_TAG} in ${pitlaneDir}: ${String(detail.stderr ?? detail.message).trim()}`);
    }
    if (gitRoot && resolvedCommit) {
      if (!resolvedCommit.startsWith(EXPECTED_COMMIT_PREFIX) || resolvedCommit !== source.commit) {
        note(`Pitlane tag ${EXPECTED_TAG} resolves to ${resolvedCommit}, manifest records ${source.commit}`);
      }
      const relDir = path.relative(gitRoot, realpathSync(pitlaneDir)).split(path.sep).join('/');
      for (const file of manifestPaths) {
        const repoPath = relDir ? `${relDir}/${file}` : file;
        try {
          const taggedBytes = execFileSync('git', ['-C', gitRoot, 'show', `${EXPECTED_TAG}:${repoPath}`], {
            maxBuffer: 16 * 1024 * 1024,
          });
          const taggedHash = sha256(taggedBytes);
          if (taggedHash !== manifestFiles[file]) {
            note(`tag ${EXPECTED_TAG} bytes for ${file} hash ${taggedHash}, manifest ${manifestFiles[file]}`);
          }
        } catch (error) {
          const detail = catchDetails(error);
          note(`tag ${EXPECTED_TAG} has no ${repoPath}: ${String(detail.stderr ?? detail.message).trim()}`);
        }
        const worktreePath = path.join(pitlaneDir, file);
        if (!existsSync(worktreePath)) {
          note(`Pitlane working tree is missing ${file}`);
        } else {
          const worktreeHash = sha256(readFileSync(worktreePath));
          if (worktreeHash !== manifestFiles[file]) {
            note(`Pitlane working-tree ${file} hash ${worktreeHash}, manifest ${manifestFiles[file]}`);
          }
        }
      }
    }
  }

  runNodeScript(path.join(VENDOR_DIR, 'contract-lint.mjs'), 'vendored contract-lint.mjs');
  runNodeScript(path.join(VENDOR_DIR, 'smoke.mjs'), 'vendored smoke.mjs');

  if (problems.length === 0) {
    console.log(
      `[connector-vendor] OK: ${manifestPaths.length} files match VENDOR.json and Pitlane ${EXPECTED_TAG} (${taggedCommit ?? source.commit}); contract-lint and smoke passed.`,
    );
  }
  return finish();
}

function finish() {
  if (problems.length > 0) {
    for (const problem of problems) console.error(`[connector-vendor] ${problem}`);
    console.error(`[connector-vendor] FAIL (${problems.length} problem${problems.length === 1 ? '' : 's'})`);
    process.exit(1);
  }
  process.exit(0);
}

main();
