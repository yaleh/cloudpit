import type {
  CliApplication,
  CliEnvironment,
  CliFileSystem,
  CliOutput,
  CliPackageMetadata,
  SandboxCommandService,
} from '@/shared/types.js';
import { terminalTextStyles } from '@/shared/utils.js';

import { showHelp, showStatus } from './cli-help.js';

type CliServiceDependencies = {
  applicationRoot: string;
  defaultDatabasePath: string;
  homeDirectory: string;
  packageMetadata: CliPackageMetadata;
  environment: CliEnvironment;
  fileSystem: CliFileSystem;
  output: CliOutput;
  sandboxService: SandboxCommandService;
  /**
   * The `migrate-assets` subcommand. It is a separate command object like the
   * sandbox service so tests can stub the filesystem-heavy migration instead of
   * running it.
   */
  assetMigrationService: {
    execute(argumentsList: string[]): Promise<number>;
  };
  connectorService?: { execute(argumentsList: string[]): Promise<number> };
  cloudflaredInstallerService?: { execute(argumentsList: string[]): Promise<number> };
  /**
   * The `passwd` subcommand. Built by the composition root over the shipped
   * credential services; injected so the criterion can drive it against a temp DB.
   */
  passwordService?: { execute(argumentsList: string[]): Promise<number> };
  getLatestPackageVersion(): Promise<string>;
  updateGlobalPackage(): void;
  startServer(): Promise<void>;
  startBrowserUseMcp(): Promise<void>;
};

type ParsedCliArguments = {
  command: string;
  options: {
    serverPort?: string;
    databasePath?: string;
  };
  remainingArguments: string[];
};

function parseCliArguments(argumentsList: string[]): ParsedCliArguments {
  const parsedArguments: ParsedCliArguments = {
    command: 'start',
    options: {},
    remainingArguments: [],
  };

  for (let argumentIndex = 0; argumentIndex < argumentsList.length; argumentIndex += 1) {
    const argument = argumentsList[argumentIndex];
    if (argument === '--port' || argument === '-p') {
      parsedArguments.options.serverPort = argumentsList[++argumentIndex];
    } else if (argument.startsWith('--port=')) {
      parsedArguments.options.serverPort = argument.slice('--port='.length);
    } else if (argument === '--database-path') {
      parsedArguments.options.databasePath = argumentsList[++argumentIndex];
    } else if (argument.startsWith('--database-path=')) {
      parsedArguments.options.databasePath = argument.slice('--database-path='.length);
    } else if (argument === '--help' || argument === '-h') {
      parsedArguments.command = 'help';
    } else if (argument === '--version' || argument === '-v') {
      parsedArguments.command = 'version';
    } else if (!argument.startsWith('-')) {
      parsedArguments.command = argument;
      // Subcommands that own their remaining arguments (flags such as
      // `--dry-run` or `-p` belong to them, not to the top-level parser).
      if (argument === 'sandbox' || argument === 'migrate-assets' || argument === 'connector' || argument === 'passwd') {
        parsedArguments.remainingArguments = argumentsList.slice(argumentIndex + 1);
        break;
      }
    }
  }

  return parsedArguments;
}

function isNewerVersion(candidateVersion: string, currentVersion: string): boolean {
  const candidateParts = candidateVersion.split('.').map(Number);
  const currentParts = currentVersion.split('.').map(Number);
  for (let partIndex = 0; partIndex < 3; partIndex += 1) {
    if (candidateParts[partIndex] > currentParts[partIndex]) return true;
    if (candidateParts[partIndex] < currentParts[partIndex]) return false;
  }
  return false;
}

/**
 * Creates the top-level CLI command service used by the CLI composition root
 * and unit tests. Every filesystem, subprocess, environment, output, and
 * cross-module startup dependency is explicit and required.
 */
export function createCliService(dependencies: CliServiceDependencies): CliApplication {
  const checkForUpdates = async (silent = false): Promise<boolean> => {
    try {
      const latestVersion = await dependencies.getLatestPackageVersion();
      const currentVersion = dependencies.packageMetadata.version;
      if (isNewerVersion(latestVersion, currentVersion)) {
        dependencies.output.log(`\n${terminalTextStyles.warn('[UPDATE]')} New version available: ${terminalTextStyles.bright(latestVersion)} (current: ${currentVersion})`);
        dependencies.output.log(`         Run ${terminalTextStyles.bright('cloudpit update')} to update\n`);
        return true;
      }
      if (!silent) {
        dependencies.output.log(`${terminalTextStyles.ok('[OK]')} You are on the latest version (${currentVersion})`);
      }
      return false;
    } catch {
      if (!silent) {
        dependencies.output.log(`${terminalTextStyles.warn('[WARN]')} Could not check for updates`);
      }
      return false;
    }
  };

  const updatePackage = async (): Promise<void> => {
    dependencies.output.log(`${terminalTextStyles.info('[INFO]')} Checking for updates...`);
    const hasUpdate = await checkForUpdates(true);
    if (!hasUpdate) {
      dependencies.output.log(`${terminalTextStyles.ok('[OK]')} Already on the latest version (${dependencies.packageMetadata.version})`);
      return;
    }

    try {
      dependencies.output.log(`${terminalTextStyles.info('[INFO]')} Updating ${dependencies.packageMetadata.version}...`);
      dependencies.updateGlobalPackage();
      dependencies.output.log(`${terminalTextStyles.ok('[OK]')} Update complete! Restart cloudpit to use the new version.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      dependencies.output.error(`${terminalTextStyles.error('[ERROR]')} Update failed: ${message}`);
      dependencies.output.log(`${terminalTextStyles.tip('[TIP]')} Try running manually: npm update -g @yalehwang/cloudpit`);
    }
  };

  return {
    async run(argumentsList) {
      const parsedArguments = parseCliArguments(argumentsList);
      if (parsedArguments.options.serverPort) {
        dependencies.environment.SERVER_PORT = parsedArguments.options.serverPort;
      } else if (!dependencies.environment.SERVER_PORT && dependencies.environment.PORT) {
        dependencies.environment.SERVER_PORT = dependencies.environment.PORT;
      }
      if (parsedArguments.options.databasePath) {
        dependencies.environment.DATABASE_PATH = parsedArguments.options.databasePath;
      }

      switch (parsedArguments.command) {
        case 'start':
          void checkForUpdates(true);
          await dependencies.startServer();
          return 0;
        case 'sandbox':
          return dependencies.sandboxService.execute(parsedArguments.remainingArguments);
        case 'migrate-assets':
          return dependencies.assetMigrationService.execute(parsedArguments.remainingArguments);
        case 'passwd':
          if (!dependencies.passwordService) {
            dependencies.output.error('\n❌ The passwd command is not wired in this build.');
            return 1;
          }
          return dependencies.passwordService.execute(parsedArguments.remainingArguments);
        case 'connector': {
          const [subcommand, ...subcommandArguments] = parsedArguments.remainingArguments;
          if (subcommand === 'install-cloudflared' && dependencies.cloudflaredInstallerService) {
            return dependencies.cloudflaredInstallerService.execute(subcommandArguments);
          }
          if (!dependencies.connectorService) {
            dependencies.output.error('\n❌ The connector command is not wired in this build.');
            return 1;
          }
          return dependencies.connectorService.execute(parsedArguments.remainingArguments);
        }
        case 'browser-use-mcp':
          await dependencies.startBrowserUseMcp();
          return 0;
        case 'status':
        case 'info':
          showStatus(dependencies);
          return 0;
        case 'help':
          showHelp(dependencies);
          return 0;
        case 'version':
          dependencies.output.log(dependencies.packageMetadata.version);
          return 0;
        case 'update':
          await updatePackage();
          return 0;
        default:
          dependencies.output.error(`\n❌ Unknown command: ${parsedArguments.command}`);
          dependencies.output.log('   Run "cloudpit help" for usage information.\n');
          return 1;
      }
    },
  };
}
