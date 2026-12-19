import path from 'node:path';

import type {
  CliEnvironment,
  CliFileSystem,
  CliOutput,
  CliPackageMetadata,
} from '@/shared/types.js';
import { terminalTextStyles } from '@/shared/utils.js';

export type CliTextDependencies = {
  applicationRoot: string;
  defaultDatabasePath: string;
  homeDirectory: string;
  packageMetadata: CliPackageMetadata;
  environment: CliEnvironment;
  fileSystem: Pick<CliFileSystem, 'pathExists' | 'getFileStats'>;
  output: CliOutput;
};

export function showStatus(dependencies: CliTextDependencies): void {
  const { environment, fileSystem, output } = dependencies;
  const databasePath = environment.DATABASE_PATH || dependencies.defaultDatabasePath;
  const databaseExists = fileSystem.pathExists(databasePath);
  const claudeProjectsPath = path.join(dependencies.homeDirectory, '.claude', 'projects');
  const environmentFilePath = path.join(dependencies.applicationRoot, '.env');

  output.log(`\n${terminalTextStyles.bright('Cloudpit - Status')}\n`);
  output.log(terminalTextStyles.dim('═'.repeat(60)));
  output.log(`\n${terminalTextStyles.info('[INFO]')} Version: ${terminalTextStyles.bright(dependencies.packageMetadata.version)}`);
  output.log(`\n${terminalTextStyles.info('[INFO]')} Installation Directory:`);
  output.log(`       ${terminalTextStyles.dim(dependencies.applicationRoot)}`);
  output.log(`\n${terminalTextStyles.info('[INFO]')} Database Location:`);
  output.log(`       ${terminalTextStyles.dim(databasePath)}`);
  output.log(`       Status: ${databaseExists
    ? terminalTextStyles.ok('[OK] Exists')
    : terminalTextStyles.warn('[WARN] Not created yet (will be created on first run)')}`);

  if (databaseExists) {
    const databaseStats = fileSystem.getFileStats(databasePath);
    output.log(`       Size: ${terminalTextStyles.dim(`${(databaseStats.size / 1024).toFixed(2)} KB`)}`);
    output.log(`       Modified: ${terminalTextStyles.dim(databaseStats.modifiedAt.toLocaleString())}`);
  }

  output.log(`\n${terminalTextStyles.info('[INFO]')} Configuration:`);
  output.log(`       SERVER_PORT: ${terminalTextStyles.bright(environment.SERVER_PORT || environment.PORT || '3001')} ${terminalTextStyles.dim(environment.SERVER_PORT || environment.PORT ? '' : '(default)')}`);
  output.log(`       DATABASE_PATH: ${terminalTextStyles.dim(environment.DATABASE_PATH || '(using default location)')}`);
  output.log(`       CLAUDE_CLI_PATH: ${terminalTextStyles.dim(environment.CLAUDE_CLI_PATH || 'claude (default)')}`);
  output.log(`       CONTEXT_WINDOW: ${terminalTextStyles.dim(environment.CONTEXT_WINDOW || '160000 (default)')}`);
  output.log(`\n${terminalTextStyles.info('[INFO]')} Claude Projects Folder:`);
  output.log(`       ${terminalTextStyles.dim(claudeProjectsPath)}`);
  output.log(`       Status: ${fileSystem.pathExists(claudeProjectsPath)
    ? terminalTextStyles.ok('[OK] Exists')
    : terminalTextStyles.warn('[WARN] Not found')}`);
  output.log(`\n${terminalTextStyles.info('[INFO]')} Configuration File:`);
  output.log(`       ${terminalTextStyles.dim(environmentFilePath)}`);
  output.log(`       Status: ${fileSystem.pathExists(environmentFilePath)
    ? terminalTextStyles.ok('[OK] Exists')
    : terminalTextStyles.warn('[WARN] Not found (using defaults)')}`);
  output.log(`\n${terminalTextStyles.dim('═'.repeat(60))}`);
  output.log(`\n${terminalTextStyles.tip('[TIP]')} Hints:`);
  output.log(`      ${terminalTextStyles.dim('>')} Use ${terminalTextStyles.bright('cloudpit --port 8080')} to run on a custom port`);
  output.log(`      ${terminalTextStyles.dim('>')} Use ${terminalTextStyles.bright('cloudpit --database-path /path/to/db')} for custom database`);
  output.log(`      ${terminalTextStyles.dim('>')} Run ${terminalTextStyles.bright('cloudpit help')} for all options`);
  output.log(`      ${terminalTextStyles.dim('>')} Access the UI at http://localhost:${environment.SERVER_PORT || environment.PORT || '3001'}\n`);
}

export function showHelp(
  dependencies: Pick<CliTextDependencies, 'packageMetadata' | 'output'>,
): void {
  dependencies.output.log(`
╔═══════════════════════════════════════════════════════════════╗
║                 Cloudpit - Command Line Tool                  ║
╚═══════════════════════════════════════════════════════════════╝

Usage:
  cloudpit [command] [options]

Commands:
  start            Start the Cloudpit server (default)
  sandbox          Manage Docker sandbox environments
  migrate-assets   Copy legacy ~/.cloudcli/assets into the Cloudpit root
  connector        Run the Remote Access connector (device flow, tunnel, heartbeat)
  browser-use-mcp  Run Browser MCP stdio server
  passwd           Change a password locally (self-service or --reset recovery)
  status           Show configuration and data locations
  update           Update to the latest version
  help             Show this help information
  version          Show version information

Options:
  -p, --port <port>           Set server port (default: 3001)
  --database-path <path>      Set custom database location
  -h, --help                  Show this help information
  -v, --version               Show version information

Examples:
  $ cloudpit                       # Start with defaults
  $ cloudpit --port 8080           # Start on port 8080
  $ cloudpit sandbox ~/my-project  # Run in a Docker sandbox
  $ cloudpit connector --config ~/.config/cloudpit/connector.json --hub https://dev.cloudpit.dev
  $ cloudpit passwd                # Change your own password (prompt, no echo)
  $ cloudpit passwd --user alice --reset   # Owner-style reset from this machine
  $ cloudpit status                # Show configuration

Passwords are never accepted on the command line (argv is visible in process
lists and shell history). "cloudpit passwd" prompts on the terminal without echo;
automation pipes the value to "cloudpit passwd --user <name> --reset --password-stdin".

Environment Variables:
  SERVER_PORT         Set server port (default: 3001)
  PORT                Set server port (default: 3001) (LEGACY)
  DATABASE_PATH       Set custom database location
  CLAUDE_CLI_PATH     Set custom Claude CLI path
  CONTEXT_WINDOW      Set context window size (default: 160000)

Documentation:
  ${dependencies.packageMetadata.homepage || 'https://github.com/yaleh/cloudpit'}

Report Issues:
  ${dependencies.packageMetadata.bugsUrl || 'https://github.com/yaleh/cloudpit/issues'}
`);
}
