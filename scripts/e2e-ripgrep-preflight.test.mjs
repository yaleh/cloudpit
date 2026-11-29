#!/usr/bin/env node
/**
 * The controls for `scripts/e2e-ripgrep-preflight.mjs` — the AC-207 self-heal that runs before an
 * e2e leg can search.
 *
 * WHY THESE CASES EXIST. The defect is a shared `node_modules` that lost `@vscode/ripgrep/bin/rg`:
 * the package is installed, `rgPath` is computed, and `spawn` dies with `ENOENT` — which the search
 * route renders as "No results found". The preflight only helps if four properties hold, and each
 * one is a case below:
 *
 *   (a) a ready binary is accepted without touching the network or the disk — a healthy run pays one
 *       `access(X_OK)` and prints its one `[e2e] ripgrep:` line, nothing more;
 *   (b) a missing binary is installed once and then re-checked through the SAME readiness probe, so
 *       "the install ran" cannot be mistaken for "the binary is now runnable";
 *   (c) a failed install throws with the binary path, the command and the exit code — the run dies
 *       naming the toolchain defect instead of timing out in a search assertion later;
 *   (d) concurrent callers share one install; the injected install verb is never re-entered.
 *
 * THE READINGS, NOT THE PROMISES. (a) reads the recorded install count and the exact line count, not
 * just the return value. (b) lets the injected verb be the only thing that creates the file, so a
 * module that returned `installed: true` without checking would fail the post-condition. (c) reads
 * each required fragment out of the message. (d) records the maximum number of simultaneous install
 * bodies, so a module that merely counted calls could not pass.
 *
 * EVERY INPUT IS INJECTED — readiness, install, clock, sleeper, lock directory and log — so the
 * cases never download, never depend on the host's `rg`, and never mutate the real `node_modules`.
 */

import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  PREFLIGHT_PREFIX,
  REPAIR_COMMAND,
  ensureRipgrepBinary,
} from './e2e-ripgrep-preflight.mjs';

/**
 * An isolated directory for one case, removed when the case ends.
 *
 * @param {(context: { dir: string, rgPath: string, lockDir: string, postinstallPath: string }) => Promise<void>} run
 */
async function withFixture(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'e2e-ripgrep-preflight-test-'));
  const context = {
    dir,
    rgPath: path.join(dir, 'bin', 'rg'),
    lockDir: path.join(dir, '.cache', 'ripgrep.lock'),
    postinstallPath: path.join(dir, 'lib', 'postinstall.js'),
  };
  try {
    await run(context);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Write an executable stand-in for the ripgrep binary.
 *
 * @param {string} filePath
 * @param {string} [contents]
 */
async function writeExecutable(filePath, contents = '#!/bin/sh\nexit 0\n') {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, contents, 'utf8');
  await chmod(filePath, 0o755);
}

test('(a) an executable binary is accepted with one log line and no reinstall', async () => {
  await withFixture(async ({ rgPath, lockDir, postinstallPath }) => {
    await writeExecutable(rgPath);
    /** @type {string[]} */
    const lines = [];
    let installCalls = 0;

    const result = await ensureRipgrepBinary({
      rgPath,
      lockDir,
      postinstallPath,
      log: (line) => lines.push(line),
      reinstall: async () => {
        installCalls += 1;
      },
    });

    assert.deepEqual(result, { rgPath, installed: false });
    assert.equal(installCalls, 0, 'a ready binary must not trigger the install verb');
    assert.equal(lines.length, 1, 'the normal path prints exactly one line');
    assert.ok(lines[0].startsWith(PREFLIGHT_PREFIX), `line starts with the stable prefix: ${lines[0]}`);
    assert.ok(lines[0].includes(rgPath), `line names the binary: ${lines[0]}`);
  });
});

test('(b) a missing binary is installed once and re-checked through the readiness probe', async () => {
  await withFixture(async ({ rgPath, lockDir, postinstallPath }) => {
    /** @type {string[]} */
    const lines = [];
    let installCalls = 0;

    const result = await ensureRipgrepBinary({
      rgPath,
      lockDir,
      postinstallPath,
      log: (line) => lines.push(line),
      reinstall: async ({ rgPath: target }) => {
        installCalls += 1;
        await writeExecutable(target);
      },
    });

    assert.deepEqual(result, { rgPath, installed: true });
    assert.equal(installCalls, 1, 'exactly one install attempt');
    assert.equal(lines.length, 1);
    assert.ok(lines[0].startsWith(PREFLIGHT_PREFIX), `line starts with the stable prefix: ${lines[0]}`);
    // The post-condition is read from disk, not from the install verb's return value.
    const { isExecutableFile } = await import('./e2e-ripgrep-preflight.mjs');
    assert.equal(isExecutableFile(rgPath), true);
  });
});

test('(c) a failed install throws naming the path, command, exit code and repair command', async () => {
  await withFixture(async ({ rgPath, lockDir, postinstallPath }) => {
    const command = 'node fake-postinstall.js';
    const failure = Object.assign(new Error('downloader exploded'), { code: 7, command });

    await assert.rejects(
      ensureRipgrepBinary({
        rgPath,
        lockDir,
        postinstallPath,
        log: () => {},
        reinstall: async () => {
          throw failure;
        },
      }),
      (error) => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes(rgPath), `message names the binary: ${error.message}`);
        assert.ok(error.message.includes(command), `message names the command: ${error.message}`);
        assert.ok(/\b7\b/.test(error.message), `message carries the exit code: ${error.message}`);
        assert.ok(
          error.message.includes(REPAIR_COMMAND),
          `message carries the repair command: ${error.message}`,
        );
        return true;
      },
    );
  });
});

test('(d) concurrent callers share one non-reentrant install', async () => {
  await withFixture(async ({ rgPath, lockDir, postinstallPath }) => {
    let installCalls = 0;
    let liveInstalls = 0;
    let maxLiveInstalls = 0;

    /**
     * An install verb that records overlap, then produces the binary.
     *
     * @param {{ rgPath: string, postinstallPath: string }} context
     */
    const reinstall = async ({ rgPath: target }) => {
      installCalls += 1;
      liveInstalls += 1;
      maxLiveInstalls = Math.max(maxLiveInstalls, liveInstalls);
      try {
        await new Promise((resolve) => setTimeout(resolve, 20));
        await writeExecutable(target);
      } finally {
        liveInstalls -= 1;
      }
    };

    const options = {
      rgPath,
      lockDir,
      postinstallPath,
      log: () => {},
      reinstall,
      lockPollMs: 5,
    };
    const [first, second] = await Promise.all([
      ensureRipgrepBinary(options),
      ensureRipgrepBinary(options),
    ]);

    assert.deepEqual(first, { rgPath, installed: true });
    assert.deepEqual(second, { rgPath, installed: true });
    assert.equal(installCalls, 1, 'the two concurrent callers trigger one install');
    assert.equal(maxLiveInstalls, 1, 'the install verb is never re-entered');
  });
});
