#!/usr/bin/env node
/**
 * provider-test-manifest.mjs — the single declaration of the provider/lifecycle e2e
 * assets a Playwright selection needs.
 *
 * WHY THIS EXISTS. Every provider/lifecycle criterion (the Codex resident faces, the
 * agy permission/provider-select faces, …) used to be wired inline in
 * `playwright.config.ts`: a `const X_SPEC = 'x.spec.ts'`, a selection boolean, the
 * seeded workspace/session ids, a fake transport launcher, the readings channel and a
 * PATH shim. Adding one criterion therefore meant editing four separate regions of a
 * 4.5k-line config, and each edit was a fresh chance to wire the server's environment
 * and the spec's environment to different paths. The pins that the sibling
 * `scripts/reseal-change-impact-pins.mjs` seals are the *other* half of the same
 * problem: a new criterion file also appends a duration-baseline row, which used to be
 * hand-written.
 *
 * This module is the one place the assets are declared. `playwright.config.ts` imports
 * it and derives EVERY selection consequence from the entries the invocation selected:
 * the seeding, the server environment, the spec environment and the PATH prefixes. The
 * config never names a spec itself, so adding a provider/lifecycle criterion is:
 *
 *   1. write `e2e/<name>.spec.ts`;
 *   2. add one entry below.
 *
 * No `playwright.config.ts` edit. `server/shared/tests/provider-test-manifest.test.ts` pins that
 * property (it asserts the config carries no provider spec literal and that the fake
 * transport's `process.env` reads are all injected here).
 *
 * SHAPE. An entry is self-contained data plus the three seeding hooks the config calls
 * with the run's throwaway `dataDir`:
 *
 *   spec / provider / assets   what the criterion is and the checked-in support files
 *                              it drives (the fake transport is a real file, not a fake
 *                              of one);
 *   seed(dataDir)              writes the workspace, the seeded session, the PATH shim
 *                              and clears the readings a previous run left behind;
 *   serverEnv(dataDir)         the SERVER process's environment for this selection;
 *   specEnv(dataDir)           the environment published to the spec process;
 *   pathPrefixes(dataDir)      directories to put at the head of the server's PATH.
 *
 * The hooks take `dataDir` rather than closing over it because this module is imported
 * by the config before the run's data directory exists.
 *
 * @typedef {object} ProviderTestEntry
 * @property {string} id Stable id used in reports.
 * @property {string} provider The provider id the criterion works under.
 * @property {string} spec The `e2e/*.spec.ts` file this entry registers.
 * @property {string[]} assets Repo-relative checked-in support files the criterion drives.
 * @property {(dataDir: string) => void} seed Writes the fixtures the selection's server boots against.
 * @property {(dataDir: string) => Record<string, string>} serverEnv The server process's environment.
 * @property {(dataDir: string) => Record<string, string>} specEnv The environment published to the spec.
 * @property {(dataDir: string) => string[]} pathPrefixes Directories to prepend to the server's PATH.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repository root, derived from this module's own location (never a hard-coded host path). */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The Codex resident criterion's seeded workspace directory (under the run's data dir). */
const CODEX_RESIDENT_WORKSPACE_DIR = 'codex-resident-workspace';
/** A disk-discovered Codex session is keyed by its provider id in both columns; this is that id. */
const CODEX_RESIDENT_SEEDED_SESSION_ID = 'e2e-codex-resident-shell';
/** The stand-in's own channel back to the spec: every frame and the queue depth. */
const CODEX_FAKE_READINGS_FILE = 'codex-fake-readings.json';
/** Where the PATH shim records the argv the terminal launched it with. */
const CODEX_FAKE_SHELL_LOG_FILE = 'codex-fake-shell.log';
/** The directory that holds the `codex` shim; `npm_config_prefix` points at it. */
const CODEX_FAKE_SHELL_DIR = 'codex-fake-bin';
/**
 * How long the stand-in holds a turn whose command carries the marker.
 *
 * The held turn is the FIRST command of the file: the withdraw leg needs it still in
 * flight while it queues and withdraws a second command, so the hold has to outlast
 * onboarding, the switch press and the pill leg that run before it. 20s covers those
 * and stays well inside the file's 55s ceiling, because nothing waits on the turn's
 * completion — the withdrawal removes the queue's own row.
 */
const CODEX_FAKE_HOLD_MS = 20_000;
const CODEX_FAKE_HOLD_MARKER = 'hold-the-turn';
/** The shim's own sleep: long enough for the terminal to draw its line, short enough not to leak a process. */
const CODEX_FAKE_SHELL_SLEEP_SECONDS = 3;

/** The checked-in stand-in the connection spawns instead of the pinned `codex app-server`. */
const CODEX_FAKE_APP_SERVER = 'e2e/support/codex-fake-app-server.mjs';

/**
 * The `codex` the Shell terminal resolves for this selection.
 *
 * It records the argv it was launched with and prints a distinctive first line, so the
 * spec reads the launch command from the terminal's own command rather than from a copy
 * of the facet's return value. `$0` ends in `/codex` and `$*` is empty for the shipped
 * facet; the reverted facet hands it `resume <thread id>`.
 */
const CODEX_FAKE_SHELL_SOURCE = [
  '#!/usr/bin/env bash',
  'log="${CODEX_FAKE_SHELL_LOG:-}"',
  'if [ -n "$log" ]; then printf \'argv0=%s args=[%s] cwd=%s\\n\' "$0" "$*" "$PWD" >> "$log"; fi',
  'printf \'codex-fake-shim launched argv=[%s]\\n\' "$*"',
  `sleep ${CODEX_FAKE_SHELL_SLEEP_SECONDS}`,
  '',
].join('\n');

/**
 * The run-owned paths this criterion uses, all under the run's throwaway data dir.
 * @param {string} dataDir
 */
const codexResidentPaths = (dataDir) => ({
  workspace: path.join(dataDir, CODEX_RESIDENT_WORKSPACE_DIR),
  readings: path.join(dataDir, CODEX_FAKE_READINGS_FILE),
  shellLog: path.join(dataDir, CODEX_FAKE_SHELL_LOG_FILE),
  shellDir: path.join(dataDir, CODEX_FAKE_SHELL_DIR),
  launcher: path.join(REPO_ROOT, CODEX_FAKE_APP_SERVER),
});

/**
 * The provider/lifecycle e2e criteria a selection can name.
 *
 * Append an entry to migrate another criterion. The order is the report order only.
 * @type {ProviderTestEntry[]}
 */
export const PROVIDER_TEST_MANIFEST = [
  {
    id: 'codex-resident',
    provider: 'codex',
    spec: 'codex-resident-ui.spec.ts',
    assets: [CODEX_FAKE_APP_SERVER],
    /**
     * Seeds the Codex session the Shell leg opens, the project it belongs to, and the
     * PATH shim the terminal launches.
     *
     * Written before the server boots because the Codex synchronizer scans
     * `~/.codex/sessions` once at start-up and then watches with `ignoreInitial`: a
     * rollout written while the test runs would be broadcast as a `session_upserted`
     * and read as "needs attention". The rollout's first record is the session_meta
     * the synchronizer parses, and it names the workspace as `cwd` so the sidebar
     * files the session under this criterion's own project.
     */
    seed(dataDir) {
      const paths = codexResidentPaths(dataDir);
      fs.mkdirSync(paths.workspace, { recursive: true });
      const sessionsDir = path.join(dataDir, '.codex', 'sessions', '2026', '10', '30');
      fs.mkdirSync(sessionsDir, { recursive: true });
      const timestamp = new Date().toISOString();
      const meta = {
        timestamp,
        type: 'session_meta',
        payload: {
          id: CODEX_RESIDENT_SEEDED_SESSION_ID,
          cwd: paths.workspace,
          source: 'cli',
          thread_source: 'user',
        },
      };
      fs.writeFileSync(
        path.join(sessionsDir, `rollout-2026-10-30T00-00-00-${CODEX_RESIDENT_SEEDED_SESSION_ID}.jsonl`),
        `${JSON.stringify(meta)}\n`,
        'utf8',
      );
      fs.writeFileSync(
        path.join(dataDir, '.codex', 'session_index.jsonl'),
        `${JSON.stringify({ id: CODEX_RESIDENT_SEEDED_SESSION_ID, thread_name: 'codex-resident-shell' })}\n`,
        'utf8',
      );

      fs.mkdirSync(paths.shellDir, { recursive: true });
      const shim = path.join(paths.shellDir, 'codex');
      fs.writeFileSync(shim, CODEX_FAKE_SHELL_SOURCE, { encoding: 'utf8', mode: 0o755 });
      // Clear the two files a previous run of this selection left behind: a stale queue
      // depth is not this run's truth.
      fs.rmSync(paths.shellLog, { force: true });
      fs.rmSync(paths.readings, { force: true });
    },
    /**
     * The launcher override replaces the pinned `@openai/codex/bin/codex.js` the
     * connection would spawn; the two reading paths are the stand-in's own channel back
     * to the spec; the PATH shim is what the terminal will actually run, put first by
     * `npm_config_prefix` (the entry the shell service moves to the head of PATH).
     */
    serverEnv(dataDir) {
      const paths = codexResidentPaths(dataDir);
      return {
        CODEX_APP_SERVER_LAUNCHER: paths.launcher,
        CODEX_FAKE_READINGS: paths.readings,
        CODEX_FAKE_HOLD_MS: String(CODEX_FAKE_HOLD_MS),
        CODEX_FAKE_HOLD_MARKER,
        CODEX_FAKE_SHELL_LOG: paths.shellLog,
        npm_config_prefix: paths.shellDir,
      };
    },
    /** The paths the spec rewrites between arms; the server reads the SAME paths from its environment. */
    specEnv(dataDir) {
      const paths = codexResidentPaths(dataDir);
      return {
        QUAY_E2E_CODEX_READINGS: paths.readings,
        QUAY_E2E_CODEX_SHELL_LOG: paths.shellLog,
        QUAY_E2E_CODEX_WORKSPACE: paths.workspace,
        QUAY_E2E_CODEX_SEEDED_SESSION_ID: CODEX_RESIDENT_SEEDED_SESSION_ID,
        QUAY_E2E_CODEX_HOLD_MS: String(CODEX_FAKE_HOLD_MS),
        QUAY_E2E_CODEX_HOLD_MARKER: CODEX_FAKE_HOLD_MARKER,
      };
    },
    pathPrefixes(dataDir) {
      return [codexResidentPaths(dataDir).shellDir];
    },
  },
];

/**
 * The manifest entries the invocation selected, in manifest order.
 *
 * This is the ONE selection seam `playwright.config.ts` reads. It takes the spec names
 * the invocation named (or the full-tree fallback) rather than reading `process.argv`
 * itself, so the config keeps owning "what did this run select" and this module keeps
 * owning "what does a selection need".
 * @param {readonly string[]} specFiles
 * @returns {ProviderTestEntry[]}
 */
export function selectedProviderEntries(specFiles) {
  const selected = new Set(specFiles);
  return PROVIDER_TEST_MANIFEST.filter((entry) => selected.has(entry.spec));
}

/**
 * The manifest entry for one spec, or `undefined` when the spec is not a
 * provider/lifecycle criterion.
 * @param {string} spec
 * @returns {ProviderTestEntry | undefined}
 */
export function providerEntryForSpec(spec) {
  return PROVIDER_TEST_MANIFEST.find((entry) => entry.spec === spec);
}
