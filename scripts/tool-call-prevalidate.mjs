#!/usr/bin/env node
/**
 * Pre-submission validator for agent tool calls (`gap-agent-tool-call-prevalidation`).
 *
 * WHY. The harness's JSON Schema for `run_command` / `edit_file` lives outside this repository,
 * so it cannot be changed here. What CAN be done here is the step the harness makes an agent
 * repeat the hard way: before a call is submitted, validate its shape locally and print the same
 * rejection text the harness would print. An agent that runs this first never spends a round trip
 * learning that it spelled `toolSummary` as `ToolSummary`, nested one `edit_file` Target inside
 * another, or wrote a whole file to an existing path without `Overwrite: true`.
 *
 * The two families do not share a cause, so they are checked separately:
 *
 *   1. PARAMETER NAMES (`run_command`) — the harness schema is fixed at
 *      `CommandLine` / `WaitMsBeforeAsync` / `toolSummary`. Required-but-missing and unknown
 *      (case-sensitive) keys are reported with the harness's own wording; unknown names are kept
 *      in payload order, exactly as the harness prints them.
 *   2. EDIT TARGETS (`edit_file`) — these need the file's real text, so `--root <repo>` is read
 *      from disk. Three things are judged per call:
 *        · one edit's Target nested inside another's Target (reported with the inner edit's line)
 *        · a Target that is not a verbatim substring of the current file text (whitespace counts)
 *        · a whole-file write onto an existing path without `Overwrite: true`
 *
 * USAGE
 *   node scripts/tool-call-prevalidate.mjs --root <repo> --call-file <cases.json> --case <id>
 *   node scripts/tool-call-prevalidate.mjs --root <repo> --call-file <cases.json> --all
 *   node scripts/tool-call-prevalidate.mjs --root <repo> --call-file <single-call.json>
 *
 * The call file is either a `{ "cases": [ ... ] }` document (each case carrying `id`, `tool`,
 * `arguments`, `expect: "accept"|"reject"` and, for reject cases, the harness `harnessError` text
 * it must reproduce) or a single `{ "tool", "arguments" }` call for day-to-day use.
 *
 * EXIT CODES
 *   0 — the case is accepted (a reject case run via --all also exits 0 when its reproduced text
 *       equals the recorded harness text; --all is the "all fixtures behave" reading)
 *   1 — the call is rejected (per-case mode), or --all found a mismatch
 *   2 — usage/IO error (unknown case, unreadable call file)
 *
 * Every reject case prints its recorded harness text and the reproduced text side by side on
 * stdout, so the equality is visible rather than asserted only inside the test. The reproduced
 * rejection text itself goes to stderr, byte-for-byte (modulo the trailing newline).
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const USAGE =
  'usage: node scripts/tool-call-prevalidate.mjs --root <repo> --call-file <cases.json> [--case <id> | --all]';

/** @type {string[]} */
const RUN_COMMAND_REQUIRED = ['CommandLine', 'toolSummary'];

/** @type {string[]} */
const RUN_COMMAND_ALLOWED = ['CommandLine', 'WaitMsBeforeAsync', 'toolSummary'];

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate a `run_command` argument object against the harness's fixed field set.
 * @param {unknown} value
 * @returns {string[]}
 */
function validateRunCommand(value) {
  if (!isRecord(value)) {
    return ['- arguments must be an object'];
  }
  const keys = Object.keys(value);
  /** @type {string[]} */
  const problems = [];
  for (const required of RUN_COMMAND_REQUIRED) {
    if (!keys.includes(required)) {
      problems.push(`- missing property '${required}'`);
    }
  }
  // Unknown names stay in payload order: the harness prints them the way they were written.
  const unknown = keys.filter((key) => !RUN_COMMAND_ALLOWED.includes(key));
  if (unknown.length > 0) {
    const named = unknown.map((key) => `'${key}'`).join(', ');
    problems.push(`- additional properties ${named} not allowed`);
  }
  return problems;
}

/**
 * @typedef {{ start: number, end: number }} Range
 */

/**
 * @param {unknown[]} edits
 * @param {string} rawPath
 * @param {string} root
 * @returns {string[]}
 */
function validateEdits(edits, rawPath, root) {
  const fullPath = path.resolve(root, rawPath);
  if (!existsSync(fullPath)) {
    return [`- edit 1: target file not found under --root: ${rawPath}`];
  }
  const content = readFileSync(fullPath, 'utf8');
  /** @type {(Range|null)[]} */
  const ranges = edits.map((edit) => {
    const target = isRecord(edit) && typeof edit.Target === 'string' ? edit.Target : '';
    if (target === '') {
      return null;
    }
    const start = content.indexOf(target);
    return start === -1 ? null : { start, end: start + target.length };
  });

  /** @type {string[]} */
  const nested = [];
  for (let inner = 0; inner < ranges.length; inner += 1) {
    const innerRange = ranges[inner];
    if (!innerRange) {
      continue;
    }
    for (let outer = 0; outer < ranges.length; outer += 1) {
      if (inner === outer) {
        continue;
      }
      const outerRange = ranges[outer];
      if (!outerRange) {
        continue;
      }
      const innerLength = innerRange.end - innerRange.start;
      const outerLength = outerRange.end - outerRange.start;
      if (
        innerRange.start >= outerRange.start &&
        innerRange.end <= outerRange.end &&
        innerLength < outerLength
      ) {
        const line = content.slice(0, innerRange.start).split('\n').length;
        nested.push(
          `- edit ${inner + 1}'s Target is inside edit ${outer + 1}'s Target (line ${line}); ` +
            `make edit ${inner + 1}'s change in edit ${outer + 1}'s Replacement and remove edit ${inner + 1}`,
        );
        break;
      }
    }
  }

  /** @type {string[]} */
  const missing = [];
  ranges.forEach((range, index) => {
    if (!range) {
      missing.push(
        `- edit ${index + 1}: target content not found in the file; ` +
          'the Target must exactly match existing file text, including whitespace',
      );
    }
  });

  /** @type {string[]} */
  const problems = [];
  if (nested.length > 0) {
    problems.push('no edits were applied; fix these and send all the edits again:');
    problems.push(...nested);
  }
  problems.push(...missing);
  return problems;
}

/**
 * @param {string} rawPath
 * @param {unknown} overwrite
 * @param {string} root
 * @returns {string[]}
 */
function validateWholeFile(rawPath, overwrite, root) {
  const fullPath = path.resolve(root, rawPath);
  if (existsSync(fullPath) && overwrite !== true) {
    return [
      `${rawPath} already exists. To overwrite it, retry with Overwrite=true. ` +
        'To edit it, view its contents first and use a code edit tool. ' +
        'Otherwise, choose a different file name',
    ];
  }
  return [];
}

/**
 * @param {unknown} value
 * @param {string} root
 * @returns {string[]}
 */
function validateEditFile(value, root) {
  if (!isRecord(value)) {
    return ['- arguments must be an object'];
  }
  const rawPath = typeof value.path === 'string' ? value.path : '';
  if (rawPath === '') {
    return ['- path is required'];
  }
  if (Array.isArray(value.edits)) {
    return validateEdits(value.edits, rawPath, root);
  }
  if ('FileContent' in value || 'Content' in value) {
    return validateWholeFile(rawPath, value.Overwrite, root);
  }
  return ['- no edits or FileContent provided'];
}

/**
 * @param {unknown} tool
 * @param {unknown} args
 * @param {string} root
 * @returns {string[]}
 */
function validateCall(tool, args, root) {
  if (tool === 'run_command') {
    return validateRunCommand(args);
  }
  if (tool === 'edit_file') {
    return validateEditFile(args, root);
  }
  return [`- unknown tool '${String(tool)}'`];
}

/**
 * @param {string[]} problems
 * @returns {string}
 */
function render(problems) {
  return problems.join('\n');
}

/**
 * Run one fixture case and print the pair. The returned `ok` is the fixture reading: an accept
 * case has no problems, a reject case has problems and reproduces the harness text exactly.
 * @param {Record<string, unknown>} testCase
 * @param {string} root
 * @returns {{ ok: boolean, rejected: boolean, problems: string[] }}
 */
function runCase(testCase, root) {
  const problems = validateCall(testCase.tool, testCase.arguments, root);
  const expect = testCase.expect === 'accept' ? 'accept' : 'reject';
  const harnessError = typeof testCase.harnessError === 'string' ? testCase.harnessError : '';
  const id = typeof testCase.id === 'string' ? testCase.id : 'call';

  if (expect === 'accept') {
    console.log(`case ${id}: ${problems.length === 0 ? 'accepted' : 'unexpected rejection'}`);
    return { ok: problems.length === 0, rejected: problems.length > 0, problems };
  }

  const observed = render(problems);
  const equal = problems.length > 0 && observed === harnessError;
  console.log(`case ${id}: rejected`);
  console.log('  harness original:');
  for (const line of harnessError.split('\n')) {
    console.log(`    ${line}`);
  }
  console.log('  console output:');
  for (const line of observed.split('\n')) {
    console.log(`    ${line}`);
  }
  console.log(`  verdict: ${equal ? 'equal' : 'DIFFERENT'}`);
  if (problems.length > 0) {
    process.stderr.write(`${observed}\n`);
  }
  return { ok: equal, rejected: problems.length > 0, problems };
}

/**
 * @param {string[]} argv
 * @returns {{ root: string, callFile: string, caseId: string | null, all: boolean }}
 */
function parseArgs(argv) {
  /** @type {{ root: string, callFile: string, caseId: string | null, all: boolean }} */
  const options = { root: process.cwd(), callFile: '', caseId: null, all: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--root') {
      options.root = argv[(index += 1)];
    } else if (arg === '--call-file') {
      options.callFile = argv[(index += 1)];
    } else if (arg === '--case') {
      options.caseId = argv[(index += 1)];
    } else if (arg === '--all') {
      options.all = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else {
      console.error(`unknown argument: ${arg}\n${USAGE}`);
      process.exit(2);
    }
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.callFile) {
    console.error(USAGE);
    process.exit(2);
  }

  /** @type {any} */
  let document_;
  try {
    document_ = JSON.parse(readFileSync(path.resolve(options.callFile), 'utf8'));
  } catch (error) {
    console.error(`cannot read call file ${options.callFile}: ${String(error)}`);
    process.exit(2);
  }

  if (Array.isArray(document_.cases)) {
    /** @type {any[]} */
    const cases = document_.cases;
    if (options.all) {
      let allOk = true;
      for (const testCase of cases) {
        const outcome = runCase(testCase, options.root);
        allOk = allOk && outcome.ok;
      }
      process.exit(allOk ? 0 : 1);
    }
    if (!options.caseId) {
      console.error(`--case <id> is required when the call file has a cases array\n${USAGE}`);
      process.exit(2);
    }
    const found = cases.find((testCase) => testCase.id === options.caseId);
    if (!found) {
      console.error(`unknown case: ${options.caseId}`);
      process.exit(2);
    }
    const outcome = runCase(found, options.root);
    const expectAccept = found.expect === 'accept';
    if (expectAccept) {
      process.exit(outcome.problems.length === 0 ? 0 : 1);
    }
    // A rejected call exits 1; an expected rejection the checker missed exits 2.
    process.exit(outcome.rejected ? 1 : 2);
  }

  // A single top-level call (day-to-day use): accepted => exit 0, rejected => exit 1.
  const problems = validateCall(document_.tool, document_.arguments, options.root);
  if (problems.length === 0) {
    console.log('call accepted');
    process.exit(0);
  }
  process.stderr.write(`${render(problems)}\n`);
  process.exit(1);
}

main();
