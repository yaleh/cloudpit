#!/usr/bin/env node
// Release shim for `cloudpit connector`.
//
// The Pitlane harness invokes the released connector as:
//   node ~/.local/share/cloudpit/connector/connector.mjs --config <path> --hub <origin>
//
// Install it with the app root recorded beside it:
//   install -Dm755 scripts/connector.mjs ~/.local/share/cloudpit/connector/connector.mjs
//   printf '%s\n' "$PWD" > ~/.local/share/cloudpit/connector/app-root
// (or set CLOUDPIT_APP_ROOT). The shim runs the built CLI when present,
// otherwise the TypeScript source through tsx, forwarding stdio and signals.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHIM_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * @param {string} filePath
 * @returns {string | null}
 */
function readPointer(filePath) {
  try {
    const value = readFileSync(filePath, 'utf8').trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

/** @returns {string | null} */
function resolveAppRoot() {
  const fromEnvironment = process.env.CLOUDPIT_APP_ROOT;
  if (typeof fromEnvironment === 'string' && fromEnvironment.trim().length > 0) {
    return fromEnvironment.trim();
  }
  const pointed = readPointer(path.join(SHIM_DIR, 'app-root'));
  if (pointed) return pointed;
  const parent = path.resolve(SHIM_DIR, '..');
  if (
    existsSync(path.join(parent, 'server', 'modules', 'cli', 'cli.ts'))
    || existsSync(path.join(parent, 'dist-server', 'server', 'modules', 'cli', 'cli.js'))
  ) {
    return parent;
  }
  return null;
}

/**
 * @param {string} appRoot
 * @param {string[]} args
 * @returns {{ command: string, argv: string[], cwd: string }}
 */
function buildChildCommand(appRoot, args) {
  const builtCli = path.join(appRoot, 'dist-server', 'server', 'modules', 'cli', 'cli.js');
  if (existsSync(builtCli)) {
    return { command: process.execPath, argv: [builtCli, 'connector', ...args], cwd: appRoot };
  }
  const sourceCli = path.join(appRoot, 'server', 'modules', 'cli', 'cli.ts');
  const tsxCli = path.join(appRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const tsconfig = path.join(appRoot, 'server', 'tsconfig.json');
  if (existsSync(sourceCli) && existsSync(tsxCli)) {
    return {
      command: process.execPath,
      argv: [tsxCli, '--tsconfig', tsconfig, sourceCli, 'connector', ...args],
      cwd: appRoot,
    };
  }
  return { command: 'cloudpit', argv: ['connector', ...args], cwd: appRoot };
}

const appRoot = resolveAppRoot();
if (!appRoot) {
  console.error('connector shim: cannot locate the Cloudpit application root; set CLOUDPIT_APP_ROOT or write an app-root file beside connector.mjs.');
  process.exit(2);
}

const childSpec = buildChildCommand(appRoot, process.argv.slice(2));
const child = spawn(childSpec.command, childSpec.argv, {
  cwd: childSpec.cwd,
  stdio: 'inherit',
});

/**
 * @param {NodeJS.Signals} signal
 */
function forwardSignal(signal) {
  try {
    child.kill(signal);
  } catch {
    // Child already exited; nothing to forward.
  }
}
process.on('SIGTERM', () => forwardSignal('SIGTERM'));
process.on('SIGINT', () => forwardSignal('SIGINT'));

child.on('error', (error) => {
  console.error(`connector shim: failed to launch connector: ${error.message}`);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
