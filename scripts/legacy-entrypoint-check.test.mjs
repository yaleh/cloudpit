// Controls for `scripts/legacy-entrypoint-check.mjs`.
//
// Three things make this criterion about the rename's RETIRED SPELLINGS meaningful rather than a
// grep that always agrees with itself:
//
//   1. the real tree is clean (the rename landed),
//   2. ONE bare legacy token injected into the same scan surface flips the verdict to exit 1 and
//      is NAMED in the violation — so the checker is not a blanket pass, and
//   3. a legacy token on a line that also carries a legitimate spelling (upstream repository,
//      migration input path, quay registry id, checkout path) is allowed — so the checker is not
//      a blanket deny either. Both directions are needed: (2) alone would pass a checker that
//      flags everything, (3) alone would pass one that flags nothing.
//
// The structural pins read the REAL files the rename task edited, so re-introducing an old unit
// name, prefix, slice or help alias reds this criterion even if the checker's own scan surface
// were narrowed.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  FORBIDDEN_TOKENS,
  SCAN_SURFACES,
  runLegacyEntrypointCheck,
  scanLegacyEntrypointText,
} from './legacy-entrypoint-check.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = path.join(REPO_ROOT, 'scripts', 'legacy-entrypoint-check.mjs');
const SCOPE_SERVICE = 'server/modules/providers/services/claude-activity/claude-session-scope.service.ts';
const CLI_SERVICE = 'server/modules/cli/cli.service.ts';
// The usage/help text lives in the dedicated help module; the old pin read the service file,
// where the Cloudpit usage line no longer is (only the "Run ... help" error hint remains).
const CLI_HELP = 'server/modules/cli/cli-help.ts';
const UNIT_TEMPLATE = 'scripts/systemd/cloudpit-server.service';
const OLD_UNIT_TEMPLATE = 'scripts/systemd/claudecodeui-server.service';

/**
 * Reads a repo-relative file from this checkout.
 * @param {string} relativePath
 * @returns {string}
 */
function read(relativePath) {
  return readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

/**
 * Runs the checker's CLI with an overrides file and returns the parsed JSON reading plus status.
 *
 * @param {Record<string, string>} overrides repo-relative path → replacement content
 * @returns {{ status: number | null, json: { exitCode: number, violations: { file: string, message: string }[], readings: { scannedFiles: number, allowlistHits: number } }, stderr: string }}
 */
function runCli(overrides) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'legacy-entrypoint-'));
  try {
    const overridesPath = path.join(directory, 'overrides.json');
    writeFileSync(overridesPath, JSON.stringify(overrides));
    const run = spawnSync(
      process.execPath,
      [CHECKER, '--root', REPO_ROOT, '--overrides', overridesPath, '--json'],
      { encoding: 'utf8' },
    );
    return { status: run.status, json: JSON.parse(run.stdout), stderr: run.stderr };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('AC1: the real tree is clean and the scan surface is non-empty', () => {
  assert.ok(existsSync(CHECKER), 'the checker must exist');

  const result = runLegacyEntrypointCheck({ root: REPO_ROOT });
  assert.deepEqual(
    result.violations,
    [],
    `the real tree must carry no legacy entrypoint token:\n${JSON.stringify(result.violations, null, 2)}`,
  );
  assert.equal(result.exitCode, 0);
  assert.ok(
    result.readings.scannedFiles >= SCAN_SURFACES.length,
    `expected at least one file per declared surface, got ${result.readings.scannedFiles}`,
  );
  assert.equal(typeof result.readings.allowlistHits, 'number');
  assert.equal(
    result.readings.allowlistHits,
    0,
    'a clean tree has no allowlisted legacy hit to report',
  );

  // The CLI's own --json face must agree with the imported function.
  const cli = runCli({});
  assert.equal(cli.status, 0, `the checker CLI must exit 0 on the clean tree; stderr:\n${cli.stderr}`);
  assert.equal(cli.json.exitCode, 0);
  assert.deepEqual(cli.json.violations, []);
  assert.ok(cli.json.readings.scannedFiles > 0, 'scannedFiles must be readable from --json');
});

test('AC2: each legacy token injected alone reds the checker and names the file', () => {
  /** @type {{ file: string, token: string, line: string }[]} */
  const injections = [
    { file: UNIT_TEMPLATE, token: 'claudecodeui-server', line: '# legacy unit alias: claudecodeui-server.service' },
    { file: SCOPE_SERVICE, token: 'claudecodeui-session-', line: '// legacy scope prefix: claudecodeui-session-' },
    { file: CLI_SERVICE, token: 'claude-code-ui', line: '// legacy help alias: claude-code-ui [command] [options]' },
    { file: 'scripts/soak.sh', token: 'cloudcli-resident.slice', line: '# LEGACY_SLICE=cloudcli-resident.slice' },
  ];

  // Every retired spelling is covered by a false-form, so adding a token without a control reds.
  assert.deepEqual(
    injections.map(({ token }) => token),
    FORBIDDEN_TOKENS,
    'the criterion must drive every FORBIDDEN_TOKENS entry',
  );

  for (const { file, token, line } of injections) {
    const override = `${read(file)}\n${line}\n`;

    const direct = runLegacyEntrypointCheck({ root: REPO_ROOT, overrides: { [file]: override } });
    assert.equal(direct.exitCode, 1, `an injected ${token} must fail the in-process check`);
    assert.ok(
      direct.violations.some((violation) => violation.file === file && violation.token === token),
      `the in-process violation must name ${file} and ${token}, got ${JSON.stringify(direct.violations)}`,
    );

    const cli = runCli({ [file]: override });
    assert.equal(cli.status, 1, `the checker CLI must exit 1 after injecting ${token} into ${file}`);
    assert.equal(cli.json.exitCode, 1);
    const violation = cli.json.violations.find((entry) => entry.file === file);
    assert.ok(violation, `the --json violation must name ${file}, got ${JSON.stringify(cli.json.violations)}`);
    assert.match(violation.message, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('AC3: allowlisted legitimate spellings do not violate; bare tokens still do', () => {
  const allowlistedLines = [
    '# upstream repository: siteboon/claudecodeui',
    '# migration input path: ~/.config/claudecodeui',
    '# migration cache path: ~/.cache/claudecodeui',
    '# quay fleet registry id example: quay://claudecodeui/',
    '# developer checkout: /data/home/yale/work/claudecodeui',
  ];
  assert.equal(
    allowlistedLines.length,
    5,
    'one line per documented allowlist construct',
  );

  // The constructs themselves never red.
  const plainOverride = `${read('scripts/soak.sh')}\n${allowlistedLines.join('\n')}\n`;
  const plain = runLegacyEntrypointCheck({ root: REPO_ROOT, overrides: { 'scripts/soak.sh': plainOverride } });
  assert.equal(plain.exitCode, 0, JSON.stringify(plain.violations, null, 2));
  assert.equal(plain.readings.allowlistHits, 0, 'no legacy token was present to allowlist');

  // A legacy token on an allowlisted line is prose about the rename, not a shipped default.
  for (const allowlisted of allowlistedLines) {
    const line = `${allowlisted} (old aliases: ${FORBIDDEN_TOKENS.join(', ')})`;
    const override = `${read('scripts/soak.sh')}\n${line}\n`;
    const result = runLegacyEntrypointCheck({ root: REPO_ROOT, overrides: { 'scripts/soak.sh': override } });
    assert.equal(result.exitCode, 0, `allowlisted line must not red: ${line}\n${JSON.stringify(result.violations)}`);
    assert.equal(
      result.readings.allowlistHits,
      FORBIDDEN_TOKENS.length,
      `every token on the allowlisted line must be counted as an allowlist hit: ${line}`,
    );
  }

  // Not a blanket pass: the same tokens without an allowlisted companion are violations.
  const bareOverride = `${read('scripts/soak.sh')}\n# old aliases: ${FORBIDDEN_TOKENS.join(', ')}\n`;
  const bare = runLegacyEntrypointCheck({ root: REPO_ROOT, overrides: { 'scripts/soak.sh': bareOverride } });
  assert.equal(bare.exitCode, 1, 'bare legacy tokens must remain violations');
  assert.equal(
    bare.violations.length,
    FORBIDDEN_TOKENS.length,
    'each bare legacy token occurrence must be reported',
  );
});

test('AC4: structural pins on the renamed unit, scope prefix, slice and CLI help', () => {
  // Unit template filename + Description.
  assert.ok(!existsSync(path.join(REPO_ROOT, OLD_UNIT_TEMPLATE)), 'the old unit template must be gone');
  assert.ok(existsSync(path.join(REPO_ROOT, UNIT_TEMPLATE)), 'the Cloudpit unit template must exist');
  const unit = read(UNIT_TEMPLATE);
  assert.match(unit, /^Description=.*Cloudpit/m, 'the unit Description must name Cloudpit');
  assert.doesNotMatch(unit, /claudecodeui/i, 'the unit template must not carry the old name');
  assert.ok(
    !readdirSync(path.join(REPO_ROOT, 'scripts', 'systemd')).some((name) => name.startsWith('claudecodeui-')),
    'no systemd template may keep the old prefix',
  );

  // Scope prefix + resident slice constants.
  const scope = read(SCOPE_SERVICE);
  assert.match(
    scope,
    /const RESIDENT_SCOPE_PREFIX = 'cloudpit-session-';/,
    'RESIDENT_SCOPE_PREFIX must be cloudpit-session-',
  );
  assert.match(
    scope,
    /export const DEFAULT_RESIDENT_SLICE_NAME = 'cloudpit-resident\.slice';/,
    'DEFAULT_RESIDENT_SLICE_NAME must be cloudpit-resident.slice',
  );
  assert.doesNotMatch(scope, /'claudecodeui-session-'/, 'the old scope prefix must be gone');
  assert.doesNotMatch(scope, /'cloudcli-resident\.slice'/, 'the old resident slice must be gone');

  // CLI help alias.
  const cliHelp = read(CLI_HELP);
  assert.doesNotMatch(cliHelp, /claude-code-ui/, 'the CLI help must not list the old alias');
  assert.match(cliHelp, /cloudpit \[command\] \[options\]/, 'the CLI help must carry the Cloudpit usage line');
});

test('AC5: an empty scan surface fails closed instead of passing vacuously', () => {
  const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'legacy-entrypoint-empty-'));
  try {
    const result = runLegacyEntrypointCheck({ root: emptyRoot });
    assert.equal(result.exitCode, 1, 'a root without the declared surfaces must not exit 0');
    assert.equal(result.readings.scannedFiles, 0);
    assert.equal(
      result.violations.length,
      SCAN_SURFACES.length,
      'every missing declared surface must be named',
    );
  } finally {
    rmSync(emptyRoot, { recursive: true, force: true });
  }
});

test('scanLegacyEntrypointText reports line and token, and honours file allowlisting', () => {
  const result = scanLegacyEntrypointText({
    file: 'scripts/soak.sh',
    text: 'ok\nclaudecodeui-server\n',
  });
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0].line, 2);
  assert.equal(result.violations[0].token, 'claudecodeui-server');

  const allowlistedFile = scanLegacyEntrypointText({
    file: 'tasks/gap-cloudpit-service-identity-verification.md',
    text: 'claudecodeui-server\n',
    allowlistedFile: true,
  });
  assert.equal(allowlistedFile.violations.length, 0);
  assert.equal(allowlistedFile.allowlistHits, 1);
});
