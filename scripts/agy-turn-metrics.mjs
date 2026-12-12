#!/usr/bin/env node
/**
 * Per-turn metrics for an agy (Antigravity CLI) conversation transcript
 * (`gap-agy-acp-turn-step-budget`).
 *
 * WHY. The cost of an agy turn is not wall-clock silence: the per-turn baseline showed a maximum
 * step gap of 13–64 s, i.e. every turn was making progress the whole time. What pushed turns into
 * the wall was the NUMBER of steps and tool calls. This script turns that finding into a reading
 * anyone can recompute from a transcript instead of a one-off manual grep.
 *
 * INPUT. `transcript.jsonl` as written by agy under
 * `<brain>/<conversation>/.system_generated/logs/transcript.jsonl`. Relevant fields per record:
 * `type`, `status`, `created_at`, `input_tokens`, `tool_calls`.
 *
 * TURN MODEL. A turn starts at every `USER_INPUT` record and runs until the next one (or EOF).
 * `steps` counts the records in that span EXCLUDING the `USER_INPUT` record itself — the baseline
 * table was computed this way (e.g. a 77-record first turn is 76 steps).
 *
 * FIELD DEFINITIONS (they reproduce the filing-time baseline table exactly):
 *   · steps            records after the turn's USER_INPUT record
 *   · toolCalls        completed tool calls — agy writes exactly one `GENERIC` record per
 *                      executed call (PLANNER_RESPONSE records carry the requests); a call that
 *                      is issued but never answered (e.g. the transcript was cut mid-turn) has no
 *                      result record and is therefore not counted
 *   · compactions      `CHECKPOINT` records
 *   · peakInputTokens  max `input_tokens` in the turn (0 when no model record carries it)
 *   · runningAtEnd     records still in `RUNNING` status
 *   · maxStepGapMs     largest gap between consecutive record `created_at` values in the turn
 *
 * JSON MEDIANS use the upper median (`sorted[floor(n/2)]`), which is what the filing-time table
 * reports for 14 turns (steps 184, toolCalls 90).
 *
 * USAGE
 *   node scripts/agy-turn-metrics.mjs --transcript <transcript.jsonl> [--json]
 *   node scripts/agy-turn-metrics.mjs --transcript <transcript.jsonl> --until <ISO-8601>
 *
 * `--until` keeps only records whose `created_at` is `<=` the given instant. It exists because a
 * live transcript keeps growing: the filing-time baseline of this task was measured at
 * 2026-12-08T23:55:44Z while turn 14 was still running, and the file was extended afterwards.
 *
 * The `--json` document has no timestamps and a fixed key order, so two runs over the same input
 * are byte-identical.
 *
 * EXIT CODES
 *   0 — metrics computed
 *   1 — transcript missing/unreadable (the message names the path)
 *   2 — usage error, or a line that is not a JSON record
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

const USAGE =
  'usage: node scripts/agy-turn-metrics.mjs --transcript <transcript.jsonl> [--json] [--until <ISO-8601>]';

const USER_INPUT_TYPE = 'USER_INPUT';
const TOOL_RESULT_TYPE = 'GENERIC';
const COMPACTION_TYPE = 'CHECKPOINT';
const RUNNING_STATUS = 'RUNNING';

/**
 * @typedef {{
 *   step_index?: number,
 *   type?: string,
 *   status?: string,
 *   created_at?: string,
 *   input_tokens?: number,
 * }} TranscriptRecord
 */

/**
 * @typedef {{
 *   index: number,
 *   steps: number,
 *   toolCalls: number,
 *   compactions: number,
 *   peakInputTokens: number,
 *   runningAtEnd: number,
 *   maxStepGapMs: number,
 * }} TurnMetrics
 */

/**
 * @typedef {{
 *   transcript: string,
 *   json: boolean,
 *   until: number | null,
 * }} CliOptions
 */

/**
 * @param {string[]} argv
 * @returns {CliOptions}
 */
function parseArgs(argv) {
  /** @type {string | null} */
  let transcript = null;
  let json = false;
  /** @type {number | null} */
  let until = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--transcript') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        usageError('--transcript needs a path');
      }
      transcript = value;
      i += 1;
    } else if (arg.startsWith('--transcript=')) {
      transcript = arg.slice('--transcript='.length);
    } else if (arg === '--until') {
      const value = argv[i + 1];
      if (value === undefined) usageError('--until needs an ISO-8601 instant');
      until = parseUntil(value);
      i += 1;
    } else if (arg.startsWith('--until=')) {
      until = parseUntil(arg.slice('--until='.length));
    } else if (arg === '--help' || arg === '-h') {
      process.stdout.write(`${USAGE}\n`);
      process.exit(0);
    } else {
      usageError(`unknown argument: ${arg}`);
    }
  }

  if (transcript === null || transcript.length === 0) usageError('--transcript is required');
  return { transcript, json, until };
}

/**
 * @param {string} value
 * @returns {number}
 */
function parseUntil(value) {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) usageError(`--until is not a parseable ISO-8601 instant: ${value}`);
  return parsed;
}

/**
 * @param {string} message
 * @returns {never}
 */
function usageError(message) {
  process.stderr.write(`agy-turn-metrics: ${message}\n${USAGE}\n`);
  process.exit(2);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read the transcript. Only a missing/unreadable file is an IO error (exit 1); a syntactically
 * broken line is a usage error (exit 2) because the input is not a transcript at all.
 * @param {string} file
 * @returns {TranscriptRecord[]}
 */
function readRecords(file) {
  /** @type {string} */
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`agy-turn-metrics: cannot read transcript ${file}: ${message}\n`);
    process.exit(1);
  }

  /** @type {TranscriptRecord[]} */
  const records = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim().length === 0) continue;
    /** @type {unknown} */
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(
        `agy-turn-metrics: ${file}: line ${i + 1} is not a JSON record: ${message}\n`,
      );
      process.exit(2);
    }
    if (!isRecord(parsed)) {
      process.stderr.write(`agy-turn-metrics: ${file}: line ${i + 1} is not a JSON object\n`);
      process.exit(2);
    }
    // Keep the four fields the metrics read; everything else (content, thinking, …) is payload.
    records.push({
      step_index: typeof parsed.step_index === 'number' ? parsed.step_index : undefined,
      type: typeof parsed.type === 'string' ? parsed.type : undefined,
      status: typeof parsed.status === 'string' ? parsed.status : undefined,
      created_at: typeof parsed.created_at === 'string' ? parsed.created_at : undefined,
      input_tokens: typeof parsed.input_tokens === 'number' ? parsed.input_tokens : undefined,
    });
  }
  return records;
}

/**
 * @param {TranscriptRecord} record
 * @returns {boolean}
 */
function isUserInput(record) {
  return record.type === USER_INPUT_TYPE;
}

/**
 * Split a transcript at USER_INPUT records. Records before the first USER_INPUT have no turn and
 * are dropped (agy always opens a conversation with one, so this only guards odd inputs).
 * @param {TranscriptRecord[]} records
 * @returns {TranscriptRecord[][]}
 */
function splitTurns(records) {
  /** @type {TranscriptRecord[][]} */
  const turns = [];
  /** @type {TranscriptRecord[] | null} */
  let current = null;
  for (const record of records) {
    if (isUserInput(record)) {
      current = [record];
      turns.push(current);
    } else if (current !== null) {
      current.push(record);
    }
  }
  return turns;
}

/**
 * @param {TranscriptRecord[]} turn records of one turn, INCLUDING its USER_INPUT record
 * @param {number} index 1-based turn number
 * @returns {TurnMetrics}
 */
function measureTurn(turn, index) {
  const body = turn.slice(1); // `steps` excludes the USER_INPUT record
  let toolCalls = 0;
  let compactions = 0;
  let peakInputTokens = 0;
  let runningAtEnd = 0;
  for (const record of body) {
    if (record.type === TOOL_RESULT_TYPE) toolCalls += 1;
    if (record.type === COMPACTION_TYPE) compactions += 1;
    if (typeof record.input_tokens === 'number' && record.input_tokens > peakInputTokens) {
      peakInputTokens = record.input_tokens;
    }
    if (record.status === RUNNING_STATUS) runningAtEnd += 1;
  }

  let maxStepGapMs = 0;
  for (let i = 1; i < turn.length; i += 1) {
    const previous = turn[i - 1].created_at;
    const current = turn[i].created_at;
    if (previous === undefined || current === undefined) continue;
    const gap = Date.parse(current) - Date.parse(previous);
    if (!Number.isNaN(gap) && gap > maxStepGapMs) maxStepGapMs = gap;
  }

  return {
    index,
    steps: body.length,
    toolCalls,
    compactions,
    peakInputTokens,
    runningAtEnd,
    maxStepGapMs,
  };
}

/**
 * Upper median: the element at `floor(n / 2)` of the ascending sort, so it does not require
 * interpolating between two distinct turn readings. Empty input yields null.
 * @param {number[]} values
 * @returns {number | null}
 */
function upperMedian(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * @param {TranscriptRecord[]} records
 * @param {number | null} until epoch ms, or null for the whole file
 * @returns {TranscriptRecord[]}
 */
function applyUntil(records, until) {
  if (until === null) return records;
  return records.filter((record) => {
    if (record.created_at === undefined) return true;
    const at = Date.parse(record.created_at);
    return Number.isNaN(at) || at <= until;
  });
}

/**
 * @param {TurnMetrics[]} turns
 */
function summarize(turns) {
  const steps = turns.map((turn) => turn.steps);
  const toolCalls = turns.map((turn) => turn.toolCalls);
  let totalSteps = 0;
  let totalToolCalls = 0;
  let totalCompactions = 0;
  let totalRunningAtEnd = 0;
  let peakInputTokens = 0;
  for (const turn of turns) {
    totalSteps += turn.steps;
    totalToolCalls += turn.toolCalls;
    totalCompactions += turn.compactions;
    totalRunningAtEnd += turn.runningAtEnd;
    if (turn.peakInputTokens > peakInputTokens) peakInputTokens = turn.peakInputTokens;
  }
  return {
    totals: {
      turns: turns.length,
      steps: totalSteps,
      toolCalls: totalToolCalls,
      compactions: totalCompactions,
      runningAtEnd: totalRunningAtEnd,
      peakInputTokens,
    },
    medians: {
      steps: upperMedian(steps),
      toolCalls: upperMedian(toolCalls),
    },
  };
}

/**
 * @param {TurnMetrics[]} turns
 * @param {{ totals: Record<string, number | null>, medians: Record<string, number | null> }} summary
 * @returns {string}
 */
function renderText(turns, summary) {
  const header = ['turn', 'steps', 'toolCalls', 'compactions', 'peakInput', 'runningEnd', 'maxGapMs'];
  const rows = turns.map((turn) => [
    String(turn.index),
    String(turn.steps),
    String(turn.toolCalls),
    String(turn.compactions),
    String(turn.peakInputTokens),
    String(turn.runningAtEnd),
    String(turn.maxStepGapMs),
  ]);
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column].length)),
  );
  const format = (/** @type {string[]} */ cells) =>
    cells.map((cell, column) => cell.padStart(widths[column])).join('  ');
  const lines = [format(header), ...rows.map(format), ''];
  lines.push(
    `turns=${summary.totals.turns} steps=${summary.totals.steps} toolCalls=${summary.totals.toolCalls} ` +
      `compactions=${summary.totals.compactions} runningAtEnd=${summary.totals.runningAtEnd} ` +
      `peakInputTokens=${summary.totals.peakInputTokens}`,
  );
  lines.push(`medians steps=${String(summary.medians.steps)} toolCalls=${String(summary.medians.toolCalls)}`);
  return `${lines.join('\n')}\n`;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const records = applyUntil(readRecords(options.transcript), options.until);
  const turns = splitTurns(records).map((turn, index) => measureTurn(turn, index + 1));
  const summary = summarize(turns);

  if (options.json) {
    // Fixed key order, no timestamps: the same transcript must produce the same bytes.
    const document = {
      turns,
      totals: summary.totals,
      medians: summary.medians,
    };
    process.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
    return;
  }

  process.stdout.write(`transcript: ${path.resolve(options.transcript)}\n`);
  process.stdout.write(renderText(turns, summary));
}

main();
