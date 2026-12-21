import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// `cloudpit --version` is the install-verification read. The criterion drives the
// real CLI entrypoint in a child process whose HOME is an empty temporary
// directory, so the assertions are about observable process behaviour (stdout,
// stderr, files on disk), not about which function the module chose to call.

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const applicationRoot = path.resolve(testDirectory, '..', '..', '..', '..');
const cliEntryPoint = path.join(applicationRoot, 'server', 'modules', 'cli', 'cli.ts');
const serverTsconfig = path.join(applicationRoot, 'server', 'tsconfig.json');
const tsxExecutable = path.join(applicationRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const packageVersion = (
  JSON.parse(readFileSync(path.join(applicationRoot, 'package.json'), 'utf8')) as {
    version: string;
  }
).version;

type CliChildResult = {
  status: number | null;
  stdout: string;
  stderr: string;
};

function withTemporaryHome<T>(run: (homeDirectory: string) => T): T {
  const homeDirectory = mkdtempSync(path.join(os.tmpdir(), 'cloudpit-cli-version-'));
  try {
    return run(homeDirectory);
  } finally {
    rmSync(homeDirectory, { recursive: true, force: true });
  }
}

function spawnCli(argumentsList: string[], homeDirectory: string): CliChildResult {
  const environment = { ...process.env };
  // The parent suite (or a developer shell) may point these at a real data root;
  // the child must only ever see the empty HOME handed to it.
  for (const key of ['DATABASE_PATH', 'CLOUDPIT_HOME', 'VITE_IS_PLATFORM']) {
    delete environment[key];
  }
  environment.HOME = homeDirectory;
  if ('USERPROFILE' in environment) environment.USERPROFILE = homeDirectory;

  const child = spawnSync(
    process.execPath,
    ['--no-warnings', tsxExecutable, '--tsconfig', serverTsconfig, cliEntryPoint, ...argumentsList],
    { cwd: applicationRoot, encoding: 'utf8', env: environment, timeout: 90_000 },
  );
  assert.equal(child.error, undefined, `Could not spawn the CLI child: ${child.error?.message}`);
  assert.equal(
    child.status,
    0,
    `CLI child exited ${child.status} for ${JSON.stringify(argumentsList)}\n` +
      `stdout:\n${child.stdout}\nstderr:\n${child.stderr}`,
  );
  return { status: child.status, stdout: child.stdout, stderr: child.stderr };
}

/** Every path the child created under its HOME, as a sorted list of absolute paths. */
function listHomeContents(homeDirectory: string): string[] {
  if (!existsSync(homeDirectory)) return [];
  const contents: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory)) {
      const entryPath = path.join(directory, entry);
      contents.push(entryPath);
      if (statSync(entryPath).isDirectory()) walk(entryPath);
    }
  };
  walk(homeDirectory);
  return contents.sort();
}

function assertCleanVersionRead(result: CliChildResult): void {
  // Only the version line: no timestamp prefix (the environment bootstrap was
  // never imported, so the timestamped console was never installed) and no
  // "Created database directory" preamble.
  assert.equal(result.stdout, `${packageVersion}\n`);
  // stderr must not carry the two signals the pre-fix CLI emitted.
  assert.doesNotMatch(result.stderr, /No \.env file found/);
  assert.doesNotMatch(result.stderr, /Database journal mode/);
}

test('cloudpit --version prints only the version and touches no database', () => {
  withTemporaryHome((homeDirectory) => {
    const result = spawnCli(['--version'], homeDirectory);
    assertCleanVersionRead(result);
    // AC2: the version read is side-effect free — no ~/.cloudpit, no auth.db, nothing.
    assert.deepEqual(
      listHomeContents(homeDirectory),
      [],
      '`cloudpit --version` must not create any file under HOME',
    );
  });
});

test('-v is equivalent to --version', () => {
  withTemporaryHome((homeDirectory) => {
    assertCleanVersionRead(spawnCli(['-v'], homeDirectory));
  });
});

test('a non-version command still takes the original application path', () => {
  withTemporaryHome((homeDirectory) => {
    const result = spawnCli(['help'], homeDirectory);
    // `help` short-circuiting would print only the version; the usage banner
    // proves the composition root ran as before.
    assert.match(result.stdout, /Usage:/);
    assert.match(result.stdout, /cloudpit \[command\] \[options\]/);
  });
});
