import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import spawn from 'cross-spawn';

import type { CliApplication, CliPackageMetadata } from '@/shared/types.js';
import { findApplicationRoot, getModuleDirectory } from '@/shared/utils.js';
import { resolveDataRoots } from '@/shared/data-root.js';

import { createCliService } from './cli.service.js';
import { createConnectorCommand } from './connector.command.js';
import { createConnectorInstallCommand } from './connector-install.command.js';
import { createNodeAssetMigrationFileSystem } from './asset-migration-files.js';
import { createAssetMigrationService } from './asset-migration.service.js';
import { createAppAssetPathStore } from './asset-migration-store.js';
import { createPasswordCommand } from './password.command.js';
import { createSecretReader, createStdinSecretReader } from './password-prompt.js';
import { createSandboxCommandService } from './sandbox.service.js';

/**
 * Creates the production CLI application for the executable entrypoint. This is
 * the CLI module's single composition root: it reads package metadata and wires
 * all concrete Node filesystem, subprocess, environment, clock, and module-start
 * adapters before passing them into otherwise isolated services.
 */
export function createCliApplication(): CliApplication {
  const applicationRoot = findApplicationRoot(getModuleDirectory(import.meta.url));
  const packageMetadataJson = JSON.parse(
    fs.readFileSync(path.join(applicationRoot, 'package.json'), 'utf8'),
  ) as { version: string; homepage?: string; bugs?: { url?: string } };
  const packageMetadata: CliPackageMetadata = {
    version: packageMetadataJson.version,
    homepage: packageMetadataJson.homepage,
    bugsUrl: packageMetadataJson.bugs?.url,
  };
  const fileSystem = {
    pathExists: (filePath: string) => fs.existsSync(filePath),
    getFileStats: (filePath: string) => {
      const stats = fs.statSync(filePath);
      return { size: stats.size, modifiedAt: stats.mtime };
    },
  };
  const output = {
    log: (message?: string) => console.log(message),
    error: (message?: string) => console.error(message),
  };
  const homeDirectory = os.homedir();
  const dataRoots = resolveDataRoots({ homeDir: homeDirectory });
  const sandboxService = createSandboxCommandService({
    homeDirectory,
    fileSystem,
    output,
    runSandboxCommand: (argumentsList, inheritOutput = false) => {
      const result = execFileSync('sbx', argumentsList, {
        encoding: 'utf8',
        stdio: inheritOutput ? 'inherit' : 'pipe',
      });
      return result || '';
    },
    spawnDetachedSandbox: (argumentsList) => {
      const childProcess = spawn('sbx', argumentsList, {
        detached: true,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      childProcess.unref();
    },
    wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  });
  // Protocol lines (DEVICE_AUTHORIZATION:, --version identity JSON, installer
  // result JSON) are machine-read, so write them raw: the root timestamped
  // console wrapper must not prefix them.
  const protocolOutput = {
    log: (message = '') => process.stdout.write(`${message}\n`),
    error: (message = '') => process.stderr.write(`${message}\n`),
  };

  // The password command opens the database only when it actually runs, so
  // `cloudpit help`/`status` never create one. The stores and credential use
  // cases are the shipped shared-instance ones (PW-02) — no second hasher,
  // verifier or session-version write lives in the CLI.
  const passwordService = createPasswordCommand({
    output,
    createServices: async (databasePath) => {
      const {
        closeConnection,
        createDatabaseModule,
        getDatabasePath,
        userDb,
      } = await import('../database/index.js');
      if (databasePath) {
        // The CLI composition graph evaluates the auth module (and with it the
        // configured database) before argv is dispatched. An explicit
        // `--database-path` drops that connection and installs the operator's file
        // through the database module's own composition entry — never by writing
        // the environment, which load-env owns.
        closeConnection();
      }
      await createDatabaseModule({
        databasePath: databasePath ?? getDatabasePath(),
      }).initialize();
      const {
        createAccountService,
        createAccountCredentials,
        createPasswordChangeService,
        createSessionService,
      } = await import('../auth/index.js');
      const accounts = createAccountService({ accounts: userDb });
      const credentials = createAccountCredentials({ accounts, store: userDb });
      const sessions = createSessionService({
        accounts,
        // The reset use case never issues a cookie for the CLI, but it takes the
        // same session service shape as the Web/API composition.
        secret: process.env.SHARED_INSTANCE_SESSION_SECRET ?? 'cloudpit-cli-password-change',
      });
      const passwordChange = createPasswordChangeService({ credentials, sessions, accounts });
      return {
        credentials,
        passwordChange,
        findUserIdByUsername: (username: string) => userDb.findAccountByUsername(username)?.id ?? null,
        listActiveUsernames: () => userDb
          .listAccounts()
          .filter((account) => account.status === 'active')
          .map((account) => account.username),
      };
    },
    readSecret: createSecretReader({ input: process.stdin, output: process.stdout }),
    readSecretFromStdin: createStdinSecretReader(process.stdin),
  });

  return createCliService({
    applicationRoot,
    defaultDatabasePath: dataRoots.authDatabasePath,
    homeDirectory,
    packageMetadata,
    environment: process.env,
    fileSystem,
    output,
    sandboxService,
    assetMigrationService: createAssetMigrationService({
      environment: process.env,
      homeDirectory,
      fileSystem: createNodeAssetMigrationFileSystem(),
      pathStore: createAppAssetPathStore({
        // The server may have been started with an explicit database; the command
        // must rewrite that same store, not the default one.
        databasePath: process.env.DATABASE_PATH || dataRoots.authDatabasePath,
        jsonFilePaths: [
          dataRoots.settingsPath,
          dataRoots.cockpitCardFeedbackPath,
          path.join(dataRoots.voiceDataDir, 'manifest.json'),
        ],
      }),
      output,
    }),
    connectorService: createConnectorCommand({
      output: protocolOutput,
      environment: process.env,
      version: packageMetadata.version,
      applicationRoot,
    }),
    cloudflaredInstallerService: createConnectorInstallCommand({
      output: protocolOutput,
      environment: process.env,
    }),
    passwordService,
    getLatestPackageVersion: async () => {
      // Yield first so the default `start` command can begin loading the server
      // before this best-effort npm registry check runs.
      await new Promise<void>((resolve) => setImmediate(resolve));
      return execSync(
        'npm show @yalehwang/cloudpit version',
        { encoding: 'utf8' },
      ).trim();
    },
    updateGlobalPackage: () => {
      execSync('npm update -g @yalehwang/cloudpit', { stdio: 'inherit' });
    },
    startServer: async () => {
      // The server executable is an entrypoint rather than a feature module,
      // so it has no barrel contract to import through.
      // eslint-disable-next-line boundaries/no-unknown
      await import('../../index.js');
    },
    startBrowserUseMcp: async () => {
      // The stdio entry is this module's own subcommand implementation, so it is imported
      // directly rather than through another feature module's barrel.
      await import('./browser-use-mcp.js');
    },
  });
}
