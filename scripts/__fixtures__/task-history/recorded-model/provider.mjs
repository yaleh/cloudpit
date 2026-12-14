#!/usr/bin/env node
/**
 * provider.mjs — the recorded model provider for the task-history semantic report fixture.
 *
 * This is a PROVIDER ADAPTER, not the pipeline: `scripts/task-history-report.mjs` spawns it
 * exactly the way it would spawn a real model CLI (JSON prompt on stdin, JSON response on
 * stdout), and records the raw response in the run record. The semantics it returns are pinned
 * in `semantics.json` so the frozen experiment cases are reproducible offline.
 *
 * Two passes are served:
 *   task-extraction   per-batch: expectation / interpretation / current-boundary / open items
 *   theme-synthesis   global: theme membership + evidence refs + the development timeline
 *
 * Variants:
 *   (default)   the pinned baseline semantics
 *   b           different wording for the same input (reportHash changes, mechanical facts do not)
 *   conflict    an adversarial model claim that contradicts the frozen status, to prove the
 *               generator records `mechanical-wins` and never rewrites the mechanical fact
 *
 * Usage:
 *   node provider.mjs --semantics <semantics.json> [--variant <name>] < prompt.json
 */

import fs from 'node:fs';

/**
 * @param {string[]} argv
 * @returns {{ semantics: string, variant: string }}
 */
function parseArgs(argv) {
  let semantics = '';
  let variant = 'baseline';
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--semantics') {
      semantics = argv[index + 1] ?? '';
      index += 1;
    } else if (token === '--variant') {
      variant = argv[index + 1] ?? 'baseline';
      index += 1;
    } else {
      throw new Error(`unknown argument ${token}`);
    }
  }
  if (semantics === '') throw new Error('--semantics is required');
  return { semantics, variant };
}

/**
 * @typedef {Object} RecordedTask
 * @property {string} themeKey
 * @property {string} expectation
 * @property {string} interpretation
 * @property {string} currentBoundary
 * @property {string[]} [evidenceSections]
 * @property {Array<{ category: string, status: string, question: string, reason: string|null, evidenceSections: string[] }>} [openItems]
 */

/**
 * @typedef {Object} RecordedTheme
 * @property {string} title
 * @property {string} summary
 * @property {string} relationship
 * @property {"complete"|"incomplete"} domainCompletion
 * @property {string} domainCompletionReason
 * @property {{ kind: "label"|"dependency-edge"|"none", value: string|null }} mechanicalBasis
 */

/**
 * @typedef {Object} Semantics
 * @property {Record<string, RecordedTheme>} themes
 * @property {Record<string, RecordedTask>} tasks
 * @property {{ b?: { themeSummarySuffix?: string, interpretationSuffix?: string }, conflict?: { claimStatus?: Record<string, string> } }} [variants]
 */

/**
 * @param {string} text
 * @param {string} suffix
 * @returns {string}
 */
function withSuffix(text, suffix) {
  return typeof suffix === 'string' && suffix !== '' ? `${text}${suffix}` : text;
}

/**
 * @param {string} taskId
 * @param {string[]} sections
 * @returns {{ taskId: string, section: string }[]}
 */
function refs(taskId, sections) {
  return sections.map((section) => ({ taskId, section }));
}

/**
 * @param {Semantics} semantics
 * @param {string} variant
 * @returns {{ interpretationSuffix: string, themeSummarySuffix: string, claimStatus: Record<string, string> }}
 */
function variantConfig(semantics, variant) {
  const b = semantics.variants?.b ?? {};
  const conflict = semantics.variants?.conflict ?? {};
  return {
    interpretationSuffix: variant === 'b' ? (b.interpretationSuffix ?? '') : '',
    themeSummarySuffix: variant === 'b' ? (b.themeSummarySuffix ?? '') : '',
    claimStatus: variant === 'conflict' ? (conflict.claimStatus ?? {}) : {},
  };
}

/**
 * @param {Semantics} semantics
 * @param {Record<string, unknown>} prompt
 * @param {{ interpretationSuffix: string, themeSummarySuffix: string, claimStatus: Record<string, string> }} variant
 * @returns {Record<string, unknown>}
 */
function extractionResponse(semantics, prompt, variant) {
  const tasks = /** @type {Array<Record<string, unknown>>} */ (prompt.tasks);
  return {
    schema: 'task-history-semantic-extraction/v1',
    batchId: String(prompt.batchId),
    tasks: tasks.map((task) => {
      const taskId = String(task.taskId);
      const recorded = semantics.tasks[taskId];
      if (recorded === undefined) throw new Error(`no recorded semantics for ${taskId}`);
      return {
        taskId,
        themeKeys: [recorded.themeKey],
        claimedStatus: variant.claimStatus[taskId] ?? null,
        development: {
          expectation: recorded.expectation,
          interpretation: withSuffix(recorded.interpretation, variant.interpretationSuffix),
          currentBoundary: recorded.currentBoundary,
          evidenceRefs: refs(taskId, recorded.evidenceSections ?? []),
        },
        claims: [],
        openItems: (recorded.openItems ?? []).map((item) => ({
          category: item.category,
          status: item.status,
          question: item.question,
          taskIds: [taskId],
          reason: item.reason,
          evidenceRefs: refs(taskId, item.evidenceSections),
        })),
      };
    }),
  };
}

/**
 * @param {Semantics} semantics
 * @param {Record<string, unknown>} prompt
 * @param {{ interpretationSuffix: string, themeSummarySuffix: string, claimStatus: Record<string, string> }} variant
 * @returns {Record<string, unknown>}
 */
function synthesisResponse(semantics, prompt, variant) {
  const extractions = /** @type {Array<Record<string, unknown>>} */ (prompt.extractions);
  /** @type {Array<{ taskId: string, themeKey: string, development: Record<string, unknown> }>} */
  const extracted = [];
  for (const extraction of extractions) {
    for (const task of /** @type {Array<Record<string, unknown>>} */ (extraction.tasks)) {
      const taskId = String(task.taskId);
      const recorded = semantics.tasks[taskId];
      if (recorded === undefined) throw new Error(`no recorded semantics for ${taskId}`);
      extracted.push({
        taskId,
        themeKey: recorded.themeKey,
        development: /** @type {Record<string, unknown>} */ (task.development),
      });
    }
  }
  extracted.sort((a, b) => (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0));

  const themeKeys = [...new Set(extracted.map((entry) => entry.themeKey))].sort();
  const themes = themeKeys.map((key) => {
    const recorded = semantics.themes[key];
    if (recorded === undefined) throw new Error(`no recorded theme for ${key}`);
    const members = extracted.filter((entry) => entry.themeKey === key);
    /** @type {Map<string, { taskId: string, section: string }>} */
    const evidence = new Map();
    for (const member of members) {
      const refsList = /** @type {{ taskId: string, section: string }[]} */ (member.development.evidenceRefs ?? []);
      for (const ref of refsList) evidence.set(`${ref.taskId}#${ref.section}`, ref);
    }
    return {
      key,
      title: recorded.title,
      summary: withSuffix(recorded.summary, variant.themeSummarySuffix),
      taskIds: members.map((member) => member.taskId).sort(),
      relationship: recorded.relationship,
      domainCompletion: recorded.domainCompletion,
      domainCompletionReason: recorded.domainCompletionReason,
      mechanicalBasis: recorded.mechanicalBasis,
      evidenceRefs: [...evidence.values()],
    };
  });

  const timeline = extracted.map((entry) => ({
    taskId: entry.taskId,
    themeKey: entry.themeKey,
    expectation: String(entry.development.expectation),
    interpretation: String(entry.development.interpretation),
    currentBoundary: String(entry.development.currentBoundary),
    evidenceRefs: /** @type {{ taskId: string, section: string }[]} */ (entry.development.evidenceRefs ?? []),
  }));

  return { schema: 'task-history-theme-synthesis/v1', themes, timeline };
}

function main() {
  const { semantics: semanticsPath, variant } = parseArgs(process.argv.slice(2));
  /** @type {Semantics} */
  const semantics = JSON.parse(fs.readFileSync(semanticsPath, 'utf8'));
  const prompt = JSON.parse(fs.readFileSync(0, 'utf8'));
  const config = variantConfig(semantics, variant);
  const response = prompt.pass === 'task-extraction'
    ? extractionResponse(semantics, prompt, config)
    : prompt.pass === 'theme-synthesis'
      ? synthesisResponse(semantics, prompt, config)
      : (() => { throw new Error(`unknown pass ${String(prompt.pass)}`); })();
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

main();
