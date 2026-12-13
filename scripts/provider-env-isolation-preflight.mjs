#!/usr/bin/env node
/**
 * provider-env-isolation-preflight.mjs — regression guard for the entrypoints
 * that boot a Cloudpit instance capable of spawning provider CLIs.
 *
 * A temporary project must never make the operator's real provider stores grow:
 * a server whose HOME is the real user's home writes `~/.claude`, `~/.codex`
 * and `~/.local/share` transcripts, and the live watcher then indexes those
 * throw-away projects permanently. Every such entrypoint therefore has to name
 * an isolated HOME, CODEX_HOME, CLAUDE_CONFIG_DIR and XDG_CONFIG_HOME.
 *
 * This is a STATIC preflight: it reads the entrypoints and reports whether each
 * one names all four roots and whether any of them is assigned the real home
 * (`os.homedir()`, `process.env.HOME`, `$HOME`, a literal /home/...). It exits
 * 1 on the first missing/unsafe reading so a regression fails the criterion.
 *
 * Usage: node scripts/provider-env-isolation-preflight.mjs [--root <repo>]
 * Exit: 0 = every entrypoint isolated; 1 = at least one reading absent/unsafe.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const rootArgIndex = args.indexOf('--root');
const ROOT = rootArgIndex >= 0 && args[rootArgIndex + 1]
  ? path.resolve(args[rootArgIndex + 1])
  : path.resolve(SCRIPT_DIR, '..');

const ENTRYPOINTS = [
  'scripts/acceptance-instance.mjs',
  'scripts/mcp-smoke.mjs',
  'scripts/isolated-instance.sh',
  'playwright.config.ts',
];

const REQUIRED_KEYS = ['HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME'];

/** Assignments that point a provider root at the operator's real home. */
const REAL_HOME_PATTERNS = [
  /\b(?:HOME|CODEX_HOME|CLAUDE_CONFIG_DIR|XDG_CONFIG_HOME)\s*[:=]\s*os\.homedir\s*\(/,
  /\b(?:HOME|CODEX_HOME|CLAUDE_CONFIG_DIR|XDG_CONFIG_HOME)\s*[:=]\s*process\.env\.HOME\b/,
  /\b(?:HOME|CODEX_HOME|CLAUDE_CONFIG_DIR|XDG_CONFIG_HOME)\s*[:=]\s*"\$HOME"/,
  /\b(?:HOME|CODEX_HOME|CLAUDE_CONFIG_DIR|XDG_CONFIG_HOME)\s*:\s*['"]\/home\//,
];

let failed = false;
for (const relativePath of ENTRYPOINTS) {
  const absolutePath = path.join(ROOT, relativePath);
  let source = '';
  try {
    source = readFileSync(absolutePath, 'utf8');
  } catch (error) {
    console.error(`provider-env-isolation: unreadable ${relativePath}: ${error instanceof Error ? error.message : String(error)}`);
    failed = true;
    continue;
  }

  const missing = REQUIRED_KEYS.filter((key) => !new RegExp(`\\b${key}\\b\\s*[:=]`).test(source));
  const unsafe = REAL_HOME_PATTERNS.some((pattern) => pattern.test(source));
  const reading = `file=${relativePath} home=${missing.includes('HOME') ? 'absent' : 'isolated'} ` +
    `codex=${missing.includes('CODEX_HOME') ? 'absent' : 'isolated'} ` +
    `claude=${missing.includes('CLAUDE_CONFIG_DIR') ? 'absent' : 'isolated'} ` +
    `xdg=${missing.includes('XDG_CONFIG_HOME') ? 'absent' : 'isolated'} ` +
    `real-home=${unsafe ? 'yes' : 'no'}`;
  console.log(`provider-env-isolation: ${reading}`);

  if (missing.length > 0 || unsafe) {
    console.error(
      `provider-env-isolation: ${relativePath} is not isolated ` +
      `(missing=${missing.join(',') || 'none'}, real-home=${unsafe})`,
    );
    failed = true;
  }
}

if (failed) process.exitCode = 1;
else console.log('provider-env-isolation: PASS');
