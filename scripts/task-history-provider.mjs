#!/usr/bin/env node
/**
 * task-history-provider.mjs — the OFFLINE command-provider adapter (test/replay only).
 *
 * THSR-006 retired this adapter from production: report generation now runs in the server
 * process through the shared inference layer. The command-provider contract remains because
 * the offline replay fixtures (`scripts/__fixtures__/task-history/recorded-model`) and the
 * script tests drive it; nothing in the server spawns this file.
 *
 * The report generator (`scripts/task-history-report.mjs`) spawns a provider command with the
 * JSON prompt on stdin and requires ONE JSON object on stdout. This adapter is that command for
 * an installed agent CLI: it reads the prompt, asks the CLI for the JSON answer, extracts the
 * object (a model may wrap it in prose or a fenced block) and writes ONLY the JSON.
 *
 * WHICH CLI. `codex exec` by default, because it is the installed agent CLI this host can drive
 * non-interactively. `TASK_HISTORY_PROVIDER_CLI` overrides the executable and
 * `TASK_HISTORY_PROVIDER_MODEL` names the model. `TASK_HISTORY_PROVIDER_COMMAND` is a JSON array
 * that replaces the WHOLE command; the tests point it at a fake so no criterion depends on a
 * live model or the network.
 *
 * NO IMPLICIT CALL, NO UNVALIDATED WRITE. The adapter invents no default model: without a usable
 * CLI it exits non-zero and the orchestrator installs a failed run. It never writes a report or a
 * task; the generator's schema validation is still the gate the response must pass.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXTRACTION_SHAPE = '{"schema":"task-history-semantic-extraction/v1","batchId":<request batchId>,"tasks":[{"taskId":<string>,"themeKeys":[<string>],"claimedStatus":<string|null>,"development":{"expectation":<string>,"interpretation":<string>,"currentBoundary":<string>,"evidenceRefs":[{"taskId":<string>,"section":<string>}]},"claims":[],"openItems":[]}]}';
export const SYNTHESIS_SHAPE = '{"schema":"task-history-theme-synthesis/v1","themes":[{"key":<string>,"title":<string>,"summary":<string>,"taskIds":[<string>],"relationship":<string>,"domainCompletion":"complete"|"incomplete","domainCompletionReason":<string>,"mechanicalBasis":{"kind":"label"|"dependency-edge"|"none","value":<string|null>},"evidenceRefs":[{"taskId":<string>,"section":<string>}]}],"timeline":[{"taskId":<string>,"themeKey":<string>,"expectation":<string>,"interpretation":<string>,"currentBoundary":<string>,"evidenceRefs":[{"taskId":<string>,"section":<string>}]}]}';

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Pulls the first JSON object out of a model's text. Whole output, a fenced block and the first
 * balanced `{…}` span are tried in that order; anything else is `null`.
 * @param {string} raw
 * @returns {string | null}
 */
export function extractJson(raw) {
  const text = raw.trim();
  /** @type {string[]} */
  const candidates = [text];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced !== null && typeof fenced[1] === 'string') candidates.push(fenced[1].trim());
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (isRecord(parsed)) return JSON.stringify(parsed);
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/**
 * The instruction the CLI receives. The request itself is embedded so the model sees the exact
 * frozen material the generator sent; the response shape is stated explicitly because the
 * provider contract carries a schema NAME, not a JSON Schema document.
 * @param {Record<string, unknown>} prompt
 * @returns {string}
 */
export function buildInstruction(prompt) {
  const shape = prompt.pass === 'task-extraction' ? EXTRACTION_SHAPE : SYNTHESIS_SHAPE;
  return [
    `You are the ${String(prompt.pass)} pass of a task-history semantic report.`,
    'Answer with ONE JSON object and nothing else — no prose, no markdown fence.',
    `Required shape: ${shape}`,
    'Cite only task ids and section names present in the request. Do not invent evidence.',
    'Request:',
    JSON.stringify(prompt),
  ].join('\n');
}

/**
 * The argv for the installed CLI. A full `TASK_HISTORY_PROVIDER_COMMAND` override wins; otherwise
 * `codex exec` reads the instruction from stdin and writes its final message to `lastMessagePath`.
 * @param {string} lastMessagePath
 * @returns {string[]}
 */
export function providerCommand(lastMessagePath) {
  const override = process.env.TASK_HISTORY_PROVIDER_COMMAND;
  if (typeof override === 'string' && override.trim() !== '') {
    const parsed = JSON.parse(override);
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.some((entry) => typeof entry !== 'string')) {
      throw new Error('TASK_HISTORY_PROVIDER_COMMAND must be a non-empty JSON string array');
    }
    return /** @type {string[]} */ (parsed);
  }
  const cli = process.env.TASK_HISTORY_PROVIDER_CLI ?? '/home/yale/.nvm/versions/node/v24.21.0/bin/codex';
  const model = process.env.TASK_HISTORY_PROVIDER_MODEL;
  return [
    cli,
    'exec',
    '--ephemeral',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '--color',
    'never',
    ...(typeof model === 'string' && model !== '' ? ['-m', model] : []),
    '-o',
    lastMessagePath,
  ];
}

/**
 * Runs the CLI and returns its final message text. The instruction goes on stdin so a large
 * frozen batch never collides with argv limits.
 * @param {string[]} command
 * @param {string} instruction
 * @returns {string}
 */
export function callCli(command, instruction) {
  const [executable, ...args] = command;
  if (executable === undefined || executable === '') throw new Error('provider command is empty');
  const result = spawnSync(executable, args, {
    input: instruction,
    encoding: 'utf8',
    timeout: Number(process.env.TASK_HISTORY_PROVIDER_TIMEOUT_MS ?? 300_000),
    maxBuffer: 64 * 1024 * 1024,
    cwd: process.cwd(),
  });
  if (result.error !== undefined) throw new Error(`provider CLI failed to start: ${result.error.message}`);
  if (result.status !== 0) {
    const stderr = typeof result.stderr === 'string' ? result.stderr.slice(0, 4000) : '';
    throw new Error(`provider CLI exited ${String(result.status)}: ${stderr}`);
  }
  return typeof result.stdout === 'string' ? result.stdout : '';
}

/**
 * CLI entry point (exported so the test drives the real stdin/stdout path without a subprocess).
 * @returns {number}
 */
export function main() {
  let directory = '';
  try {
    const raw = fs.readFileSync(0, 'utf8');
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed)) throw new Error('prompt must be a JSON object');
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'task-history-provider-'));
    const lastMessagePath = path.join(directory, 'last-message.json');
    const command = providerCommand(lastMessagePath);
    const stdout = callCli(command, buildInstruction(parsed));
    const fromFile = fs.existsSync(lastMessagePath) ? fs.readFileSync(lastMessagePath, 'utf8') : '';
    const answer = extractJson(fromFile.trim() !== '' ? fromFile : stdout);
    if (answer === null) throw new Error('provider returned no JSON object');
    process.stdout.write(`${answer}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`task-history-provider: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    if (directory !== '') fs.rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}
