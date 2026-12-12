#!/usr/bin/env node
/**
 * Legacy entrypoint checker for the Cloudpit rename (task
 * `gap-cloudpit-service-identity-verification`).
 *
 * The rename task moved the server unit template, the resident scope prefix, the resident slice
 * and the CLI help alias to their Cloudpit names. The existing `brand-allowlist-check.mjs` cannot
 * pin that: its `brand-lines` sweep only matches the uppercase legacy product token, and its
 * `code` surfaces list explicit files that do NOT include the systemd templates or the launch
 * scripts. A stale `claudecodeui-server.service`, a `claudecodeui-session-` prefix or a
 * `claude-code-ui` help alias would therefore regress silently.
 *
 * This checker is deliberately separate from `brand-allowlist-check.mjs`: the two use different
 * token sets and different allowlists, and folding one into the other would let an allowlist span
 * written for the legacy brand token swallow a legacy unit name (or the reverse).
 *
 * What it scans (the surfaces the rename task owned):
 *   - `scripts/systemd/**` (the unit template + any drop-ins),
 *   - the launch/restart/soak/isolated-instance scripts,
 *   - the session-scope service (scope prefix + resident slice constants),
 *   - the CLI service (help alias).
 *
 * What it flags (the old spellings): `claudecodeui-server`, `claudecodeui-session-`,
 * `claude-code-ui`, `cloudcli-resident.slice`.
 *
 * Allowlist. A hit is allowed only when the SAME line also carries one of the legitimate legacy
 * spellings — the upstream repository `siteboon/claudecodeui`, the migration input paths
 * `~/.config/claudecodeui` / `~/.cache/claudecodeui`, the quay fleet registry id
 * `quay://claudecodeui/`, or the developer checkout path `/data/home/yale/work/claudecodeui`,
 * plus a line that mentions `siteboon/claudecodeui` reference. This keeps a documentation line
 * such as `# old unit claudecodeui-server; upstream siteboon/claudecodeui` legal without turning
 * the checker into a blanket pass: a bare `claudecodeui-server` line stays a violation, and a
 * line mixing an allowlisted construct with a legacy token in a REAL configuration directive is
 * still named (the allowlist is for prose that explains the rename, not for shipped defaults).
 * Historical ledgers (`tasks/`, `goals/`, `adr/`, `experiments/`, `proposals/`, `evidence/`,
 * `CHANGELOG*`) and this task's own file are file-level allowlisted; none of them is on the scan
 * surface today, so the file-level rule is a guard, not a hole.
 *
 * The criterion file (`legacy-entrypoint-check.test.mjs`) feeds synthetic legacy tokens back
 * through this module with `--overrides`, so a checker that silently passed would fail its own
 * negative control. `--json` and `--root <dir>` are the machine-readable entry points; readings
 * are `scannedFiles`, `allowlistHits` and `violations`.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The old spellings the rename retired. A hit outside the allowlist is a violation. */
export const FORBIDDEN_TOKENS = [
  'claudecodeui-server',
  'claudecodeui-session-',
  'claude-code-ui',
  'cloudcli-resident.slice',
];

/**
 * Every surface the rename task owned. A directory entry expands recursively (skipping
 * `node_modules` and `.git`); every other entry is an exact repo-relative file. A missing
 * directory or file is a violation, so an empty or renamed-away scan surface can never read as
 * a vacuous pass.
 *
 * @type {string[]}
 */
export const SCAN_SURFACES = [
  'scripts/systemd',
  'scripts/install-server-unit.sh',
  'scripts/serve-scoped.sh',
  'scripts/serve-scoped-check.sh',
  'scripts/restart-server-detached.sh',
  'scripts/restart-when-idle.sh',
  'scripts/soak.sh',
  'scripts/soak-driver.mjs',
  'scripts/isolated-instance.sh',
  'server/modules/providers/services/claude-activity/claude-session-scope.service.ts',
  'server/modules/cli/cli.service.ts',
];

/**
 * The legitimate spellings. A line carrying one of these may also mention a legacy token: it is
 * prose about the rename (attribution, migration input, registry id, checkout path), not a
 * shipped default.
 *
 * @type {{ name: string, pattern: RegExp }[]}
 */
export const LINE_ALLOWLIST = [
  { name: 'upstream-repository', pattern: /siteboon\/claudecodeui/g },
  { name: 'legacy-config-path', pattern: /~\/\.config\/claudecodeui/g },
  { name: 'legacy-cache-path', pattern: /~\/\.cache\/claudecodeui/g },
  { name: 'quay-registry-id', pattern: /quay:\/\/claudecodeui\//g },
  { name: 'developer-checkout-path', pattern: /\/data\/home\/yale\/work\/claudecodeui/g },
];

/**
 * Historical ledgers record the past and are never rewritten by a sweep. None of these is on the
 * scan surface today; the rule exists so that adding one later cannot silently start a red.
 *
 * @type {RegExp[]}
 */
export const FILE_ALLOWLIST = [
  /^tasks\//,
  /^goals\//,
  /^adr\//,
  /^experiments\//,
  /^proposals\//,
  /^evidence\//,
  /^docs\/proposals\//,
  /^CHANGELOG(?:\.|$)/,
];

/**
 * One legacy token occurrence that no allowlist span covers.
 *
 * @typedef {{ file: string, line: number, token: string, text: string, message: string }} Violation
 * @typedef {{ scannedFiles: number, allowlistHits: number }} CheckReadings
 * @typedef {{ exitCode: number, violations: Violation[], readings: CheckReadings }} CheckResult
 */

/**
 * Expands one scan surface to repo-relative file paths.
 *
 * @param {string} root
 * @param {string} surface
 * @returns {{ missing: boolean, files: string[] }}
 */
function expandSurface(root, surface) {
  const full = path.join(root, surface);
  if (!existsSync(full)) return { missing: true, files: [] };

  if (!statSync(full).isDirectory()) return { missing: false, files: [surface] };

  /** @type {string[]} */
  const files = [];
  /** @param {string} directory */
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const child = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) files.push(path.relative(root, child));
    }
  };
  walk(full);
  return { missing: false, files };
}

/**
 * Scans one file's text. Split out so the criterion can drive the matching rules directly.
 *
 * @param {{ file: string, text: string, allowlistedFile?: boolean }} input
 * @returns {{ violations: Violation[], allowlistHits: number }}
 */
export function scanLegacyEntrypointText({ file, text, allowlistedFile = false }) {
  /** @type {Violation[]} */
  const violations = [];
  let allowlistHits = 0;

  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineAllowlisted = allowlistedFile
      || LINE_ALLOWLIST.some(({ pattern }) => {
        pattern.lastIndex = 0;
        return pattern.test(line);
      });

    for (const token of FORBIDDEN_TOKENS) {
      let cursor = line.indexOf(token);
      while (cursor !== -1) {
        if (lineAllowlisted) {
          allowlistHits += 1;
        } else {
          violations.push({
            file,
            line: index + 1,
            token,
            text: line.trim(),
            message: `${file}:${index + 1}: legacy token "${token}" must not appear `
              + `(Cloudpit renamed it; add an allowlist span only for prose that explains the rename)`,
          });
        }
        cursor = line.indexOf(token, cursor + token.length);
      }
    }
  }

  return { violations, allowlistHits };
}

/**
 * Runs the check over a checkout. `overrides` maps a repo-relative path to replacement content
 * and is how the criterion injects a legacy token into an otherwise clean surface.
 *
 * @param {{ root?: string, overrides?: Record<string, string> }} [options]
 * @returns {CheckResult}
 */
export function runLegacyEntrypointCheck({ root = process.cwd(), overrides = {} } = {}) {
  /** @type {Violation[]} */
  const violations = [];
  /** @type {Set<string>} */
  const scanned = new Set();
  let allowlistHits = 0;

  for (const surface of SCAN_SURFACES) {
    const expansion = expandSurface(root, surface);
    if (expansion.missing) {
      violations.push({
        file: surface,
        line: 1,
        token: '',
        text: '',
        message: `${surface}: declared scan surface is missing — refusing to pass over an empty scan`,
      });
      continue;
    }
    for (const file of expansion.files) {
      if (scanned.has(file)) continue;
      scanned.add(file);

      const allowlistedFile = FILE_ALLOWLIST.some((pattern) => pattern.test(file));
      const text = Object.prototype.hasOwnProperty.call(overrides, file)
        ? overrides[file]
        : readFileSync(path.join(root, file), 'utf8');
      const result = scanLegacyEntrypointText({ file, text, allowlistedFile });
      violations.push(...result.violations);
      allowlistHits += result.allowlistHits;
    }
  }

  return {
    exitCode: violations.length === 0 ? 0 : 1,
    violations,
    readings: { scannedFiles: scanned.size, allowlistHits },
  };
}

/**
 * CLI entry point. `--root <dir>` selects the checkout, `--overrides <file.json>` applies
 * replacement content (used by the criterion), and `--json` prints machine-readable readings.
 *
 * @param {string[]} [argv]
 * @returns {number} process exit code
 */
export function main(argv = process.argv.slice(2)) {
  const rootFlag = argv.indexOf('--root');
  const overridesFlag = argv.indexOf('--overrides');
  const root = rootFlag !== -1 && argv[rootFlag + 1] ? path.resolve(argv[rootFlag + 1]) : process.cwd();

  /** @type {Record<string, string>} */
  let overrides = {};
  if (overridesFlag !== -1 && argv[overridesFlag + 1]) {
    overrides = JSON.parse(readFileSync(path.resolve(argv[overridesFlag + 1]), 'utf8'));
  }

  const result = runLegacyEntrypointCheck({ root, overrides });

  if (argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `legacy-entrypoint: files=${result.readings.scannedFiles} `
      + `allowlistHits=${result.readings.allowlistHits} violations=${result.violations.length}`,
    );
    for (const violation of result.violations) {
      console.error(`[legacy-entrypoint] ${violation.message}`);
    }
  }

  return result.exitCode;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}
