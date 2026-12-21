import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  ALLOW_SCRIPTS_FLAG,
  NATIVE_MODULE_VERIFICATION_FAILED,
  buildNpmInstallCommand,
  createSystemUpdateService,
  nativeModuleSmokeCommand,
  parseNpmVersion,
  readBuildInfo,
  supportsAllowScripts,
} from '../system.service.js';

// Each case needs a real filesystem tree; a fresh temp root keeps the record location
// (`<appRoot>/dist-server/build-info.json`) unambiguous and leaves the repository untouched.
function withTempAppRoot(run: (appRoot: string) => void): void {
  const appRoot = mkdtempSync(path.join(tmpdir(), 'read-build-info-'));
  try {
    run(appRoot);
  } finally {
    rmSync(appRoot, { recursive: true, force: true });
  }
}

type SystemUpdateDependencies = Parameters<typeof createSystemUpdateService>[0];

function createDependencies(
  overrides: Partial<SystemUpdateDependencies> = {},
): SystemUpdateDependencies {
  return {
    appRoot: '/app/cloudcli',
    homeDirectory: '/home/cloudcli',
    installMode: 'git',
    isPlatform: false,
    environment: { TEST_ENVIRONMENT: 'true' },
    runShellCommand: async () => ({ exitCode: 0, output: 'updated', errorOutput: '' }),
    logInfo: () => undefined,
    logError: () => undefined,
    ...overrides,
  };
}

test('git installations update from the application root', async () => {
  const calls: unknown[][] = [];
  const dependencies = createDependencies({
    runShellCommand: async (command, workingDirectory, environment) => {
      calls.push([command, workingDirectory, environment]);
      return { exitCode: 0, output: 'git update complete', errorOutput: '' };
    },
  });
  const service = createSystemUpdateService(dependencies);

  const result = await service.updateSystem();

  assert.deepEqual(calls, [[
    'git checkout main && git pull && npm install',
    '/app/cloudcli',
    dependencies.environment,
  ]]);
  assert.deepEqual(result, {
    success: true,
    output: 'git update complete',
    message: 'Update completed. Please restart the server to apply changes.',
  });
});

test('global npm installations probe npm, then install and verify native modules from the user home directory', async () => {
  const calls: unknown[][] = [];
  const dependencies = createDependencies({
    installMode: 'npm',
    runShellCommand: async (command, workingDirectory, environment) => {
      calls.push([command, workingDirectory, environment]);
      if (command === 'npm --version') {
        return { exitCode: 0, output: '11.19.0\n', errorOutput: '' };
      }
      if (command.startsWith('npm install -g')) {
        return { exitCode: 0, output: '', errorOutput: '' };
      }
      return { exitCode: 0, output: 'native modules ok', errorOutput: '' };
    },
  });
  const service = createSystemUpdateService(dependencies);

  const result = await service.updateSystem();

  assert.deepEqual(calls, [
    ['npm --version', '/home/cloudcli', dependencies.environment],
    [
      'npm install -g @yalehwang/cloudpit@latest --allow-scripts=node-pty,better-sqlite3,bcrypt',
      '/home/cloudcli',
      dependencies.environment,
    ],
    [nativeModuleSmokeCommand(), '/home/cloudcli', dependencies.environment],
  ]);
  assert.deepEqual(result, {
    success: true,
    output: 'Update completed successfully',
    message: 'Update completed. Please restart the server to apply changes.',
  });
});

test('npm older than 11.5 keeps the original global install command', async () => {
  const commands: string[] = [];
  const dependencies = createDependencies({
    installMode: 'npm',
    runShellCommand: async (command) => {
      commands.push(command);
      if (command === 'npm --version') {
        return { exitCode: 0, output: '10.9.2', errorOutput: '' };
      }
      return { exitCode: 0, output: '', errorOutput: '' };
    },
  });

  await createSystemUpdateService(dependencies).updateSystem();

  assert.deepEqual(commands, [
    'npm --version',
    'npm install -g @yalehwang/cloudpit@latest',
    nativeModuleSmokeCommand(),
  ]);
});

test('an unreadable npm version falls back to the original global install command', async () => {
  const commands: string[] = [];
  const dependencies = createDependencies({
    installMode: 'npm',
    runShellCommand: async (command) => {
      commands.push(command);
      if (command === 'npm --version') {
        return { exitCode: 1, output: '', errorOutput: 'npm: failed' };
      }
      return { exitCode: 0, output: '', errorOutput: '' };
    },
  });

  const result = await createSystemUpdateService(dependencies).updateSystem();

  assert.equal(commands[1], 'npm install -g @yalehwang/cloudpit@latest');
  assert.equal(result.success, true);
});

test('a skipped native addon build returns a named failure instead of silent success', async () => {
  const dependencies = createDependencies({
    installMode: 'npm',
    runShellCommand: async (command) => {
      if (command === 'npm --version') {
        return { exitCode: 0, output: '11.19.0', errorOutput: '' };
      }
      if (command.startsWith('npm install -g')) {
        return { exitCode: 0, output: 'installed', errorOutput: '' };
      }
      return { exitCode: 1, output: '', errorOutput: "Error: Cannot find module 'better-sqlite3'" };
    },
  });

  const result = await createSystemUpdateService(dependencies).updateSystem();

  if (result.success) {
    assert.fail('a failed native module smoke must not report success');
  }
  assert.equal(result.errorCode, NATIVE_MODULE_VERIFICATION_FAILED);
  assert.match(result.error, /Native module verification failed/);
  assert.equal(result.output, 'installed');
  assert.match(result.errorOutput, /better-sqlite3/);
});

test('native modules that load after the install return success', async () => {
  const dependencies = createDependencies({
    installMode: 'npm',
    runShellCommand: async (command) => {
      if (command === 'npm --version') {
        return { exitCode: 0, output: '11.19.0', errorOutput: '' };
      }
      if (command.startsWith('npm install -g')) {
        return { exitCode: 0, output: 'installed', errorOutput: '' };
      }
      return { exitCode: 0, output: 'native modules ok', errorOutput: '' };
    },
  });

  const result = await createSystemUpdateService(dependencies).updateSystem();

  assert.deepEqual(result, {
    success: true,
    output: 'installed',
    message: 'Update completed. Please restart the server to apply changes.',
  });
});

test('buildNpmInstallCommand adds --allow-scripts only for npm 11.5 and newer', () => {
  const base = 'npm install -g @yalehwang/cloudpit@latest';
  assert.equal(buildNpmInstallCommand(null), base);
  assert.equal(buildNpmInstallCommand({ major: 11, minor: 4 }), base);
  assert.equal(buildNpmInstallCommand({ major: 10, minor: 9 }), base);
  assert.equal(buildNpmInstallCommand({ major: 11, minor: 5 }), `${base} ${ALLOW_SCRIPTS_FLAG}`);
  assert.equal(buildNpmInstallCommand({ major: 12, minor: 0 }), `${base} ${ALLOW_SCRIPTS_FLAG}`);
});

test('parseNpmVersion accepts dotted versions and rejects anything else', () => {
  assert.deepEqual(parseNpmVersion('11.19.0\n'), { major: 11, minor: 19 });
  assert.deepEqual(parseNpmVersion('10.9.2'), { major: 10, minor: 9 });
  assert.equal(parseNpmVersion('v11.5.0'), null);
  assert.equal(parseNpmVersion('not a version'), null);
  assert.equal(parseNpmVersion(''), null);
});

test('supportsAllowScripts gates on npm 11.5', () => {
  assert.equal(supportsAllowScripts(null), false);
  assert.equal(supportsAllowScripts({ major: 11, minor: 4 }), false);
  assert.equal(supportsAllowScripts({ major: 11, minor: 5 }), true);
  assert.equal(supportsAllowScripts({ major: 12, minor: 0 }), true);
});

test('the native module smoke loads every native addon from the global npm root', () => {
  const command = nativeModuleSmokeCommand();
  assert.match(command, /npm root -g/);
  for (const name of ['node-pty', 'better-sqlite3', 'bcrypt']) {
    assert.ok(command.includes(`'${name}'`), `smoke command names ${name}`);
  }
});

test('platform installations use the platform workflow regardless of install mode', async () => {
  const calls: unknown[][] = [];
  const dependencies = createDependencies({
    installMode: 'npm',
    isPlatform: true,
    runShellCommand: async (command, workingDirectory, environment) => {
      calls.push([command, workingDirectory, environment]);
      return { exitCode: 0, output: 'platform update complete', errorOutput: '' };
    },
  });
  const service = createSystemUpdateService(dependencies);

  await service.updateSystem();

  assert.deepEqual(calls, [[
    'npm run update:platform',
    '/app/cloudcli',
    dependencies.environment,
  ]]);
});

test('failed update commands retain stdout and stderr for the existing API contract', async () => {
  const service = createSystemUpdateService(createDependencies({
    runShellCommand: async () => ({
      exitCode: 1,
      output: 'installing',
      errorOutput: 'npm failed',
    }),
  }));

  assert.deepEqual(await service.updateSystem(), {
    success: false,
    error: 'Update command failed',
    output: 'installing',
    errorOutput: 'npm failed',
  });
});

test('process startup errors retain their message for the existing API contract', async () => {
  const service = createSystemUpdateService(createDependencies({
    runShellCommand: async () => {
      throw new Error('spawn sh failed');
    },
  }));

  assert.deepEqual(await service.updateSystem(), {
    success: false,
    error: 'spawn sh failed',
  });
});

test('readBuildInfo reads the record scripts/write-build-info.mjs writes under dist-server', () => {
  withTempAppRoot((appRoot) => {
    const record = { gitSha: 'a'.repeat(40), builtAt: '2026-10-11T00:00:00.000Z' };
    mkdirSync(path.join(appRoot, 'dist-server'), { recursive: true });
    writeFileSync(path.join(appRoot, 'dist-server', 'build-info.json'), JSON.stringify(record));

    assert.deepEqual(readBuildInfo(appRoot), record);
  });
});

test('readBuildInfo reports nulls when no build record exists (a tsx dev instance never writes one)', () => {
  withTempAppRoot((appRoot) => {
    assert.deepEqual(readBuildInfo(appRoot), { gitSha: null, builtAt: null });
  });
});

test('readBuildInfo reports nulls for a malformed build record instead of throwing', () => {
  withTempAppRoot((appRoot) => {
    mkdirSync(path.join(appRoot, 'dist-server'), { recursive: true });
    writeFileSync(path.join(appRoot, 'dist-server', 'build-info.json'), '{ not json');

    assert.deepEqual(readBuildInfo(appRoot), { gitSha: null, builtAt: null });
  });
});
