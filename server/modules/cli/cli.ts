#!/usr/bin/env node

// `cloudpit --version` is an install-verification read: it must answer with the
// version alone. Importing the environment bootstrap would report a missing
// `.env` on stderr (`../../load-env.js`), and building the composition root
// would evaluate the database module and create/attach the database
// (`Database journal mode: wal` on stderr plus a `~/.cloudpit` directory).
// This module therefore loads only `node:` builtins up front; everything else
// is imported below, after argv has decided the process is not a version probe.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Mirrors `parseCliArguments` in cli.service.ts: a subcommand that owns its
// remaining arguments swallows every later flag, so `cloudpit connector
// --version` is the connector's identity probe, NOT the top-level version.
const CLI_SUBCOMMANDS_WITH_OWN_ARGUMENTS = new Set([
  'sandbox',
  'migrate-assets',
  'connector',
  'passwd',
]);

function isTopLevelVersionProbe(argumentsList: readonly string[]): boolean {
  for (let argumentIndex = 0; argumentIndex < argumentsList.length; argumentIndex += 1) {
    const argument = argumentsList[argumentIndex];
    if (argument === '--version' || argument === '-v') return true;
    if (argument === '--port' || argument === '-p' || argument === '--database-path') {
      // The top-level parser consumes the option's value; a `-v` there is a
      // value, not the version flag.
      argumentIndex += 1;
    } else if (!argument.startsWith('-') && CLI_SUBCOMMANDS_WITH_OWN_ARGUMENTS.has(argument)) {
      return false;
    }
  }
  return false;
}

/** Reads the shipped package version without evaluating any app module graph. */
function readPackageVersion(): string {
  let currentDirectory = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const packageJsonPath = path.join(currentDirectory, 'package.json');
    if (fs.existsSync(packageJsonPath)) {
      const { version } = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
        version?: unknown;
      };
      if (typeof version !== 'string' || version.length === 0) {
        throw new Error(`package.json at ${packageJsonPath} has no version`);
      }
      return version;
    }
    const parentDirectory = path.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) {
      throw new Error('Could not locate package.json for the CLI version');
    }
    currentDirectory = parentDirectory;
  }
}

async function runCli(): Promise<number> {
  const argumentsList = process.argv.slice(2);
  if (isTopLevelVersionProbe(argumentsList)) {
    process.stdout.write(`${readPackageVersion()}\n`);
    return 0;
  }

  // The CLI can reach shared environment constants through its composition
  // root, so finish the root environment bootstrap before loading that import
  // graph.
  // eslint-disable-next-line boundaries/no-unknown
  await import('../../load-env.js');
  const { createCliApplication } = await import('./index.js');
  return createCliApplication().run(argumentsList);
}

runCli().then((exitCode) => {
  process.exitCode = exitCode;
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error('\n❌ Error:', message);
  process.exitCode = 1;
});
