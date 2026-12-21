#!/usr/bin/env node
/**
 * Criterion for task `gap-github-community-decisions-and-issue-template` (P2).
 *
 * This file is the executable reading of the task's AC. It parses the two committed artifacts
 * (`.github/ISSUE_TEMPLATE/config.yml` and `docs/evidence/github-identity/p2-decisions.json`) with
 * the same validators the false-form arms use, so a checker that always passed would fail here.
 *
 * The validators are the production reading of the contract:
 *   - `validateConfig` asserts `blank_issues_enabled === false`, the Documentation + Security
 *     contact links exist as https URLs, no `cloudcli.ai` appears anywhere, and the Discussions
 *     link is present iff the decisions record says Discussions are enabled.
 *   - `validateDecisions` asserts the exact key set (`fork`/`discussions`/`projects`/`profile`/
 *     `defaultBranch`), each entry's `decision`/`reason`/`readback`/`confirmedBy`/`confirmedAt`,
 *     that unconfirmed entries stay `pending-human` with null confirmation, and that `fork` is
 *     `keep`.
 *
 * False-form arms (each mutates a clone and asserts the SAME validator turns red):
 *   AC1 — missing Documentation contact link, an illegal `decision` value, and a `cloudcli.ai`
 *         URL each produce a violation.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parse as parseYaml } from 'yaml';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// `scripts/` -> repository root is one level up.
const ROOT = path.resolve(HERE, '..');
const CONFIG_REL = '.github/ISSUE_TEMPLATE/config.yml';
const DECISIONS_REL = 'docs/evidence/github-identity/p2-decisions.json';

const DECISION_KEYS = ['fork', 'discussions', 'projects', 'profile', 'defaultBranch'];
const ALLOWED_DECISIONS = new Set(['keep', 'enable', 'disable', 'pending-human']);
const DOCUMENTATION_URL = 'https://github.com/yaleh/cloudpit#readme';
const SECURITY_URL = 'https://github.com/yaleh/cloudpit/security/advisories/new';
const DISCUSSIONS_URL = 'https://github.com/yaleh/cloudpit/discussions';
const FORBIDDEN_HOST = 'cloudcli.ai';

/** @param {string} rel @returns {string} */
function read(rel) {
  return readFileSync(path.join(ROOT, rel), 'utf8');
}

/** @param {string} [text] @returns {unknown} */
function loadConfig(text = read(CONFIG_REL)) {
  return parseYaml(text);
}

/** @param {string} [text] @returns {unknown} */
function loadDecisions(text = read(DECISIONS_REL)) {
  return JSON.parse(text);
}

/**
 * The production config reading. Returns every violation; empty means valid.
 * @param {unknown} config
 * @param {unknown} decisions
 * @returns {string[]}
 */
function validateConfig(config, decisions) {
  /** @type {string[]} */
  const errors = [];
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    return ['config.yml must parse to a mapping'];
  }
  const record = /** @type {Record<string, unknown>} */ (config);
  if (record.blank_issues_enabled !== false) {
    errors.push('blank_issues_enabled must be false');
  }

  const rawLinks = Array.isArray(record.contact_links) ? record.contact_links : [];
  if (rawLinks.length === 0) errors.push('contact_links must be a non-empty list');
  /** @type {string[]} */
  const urls = [];
  rawLinks.forEach((link, index) => {
    if (link === null || typeof link !== 'object' || Array.isArray(link)) {
      errors.push(`contact_links[${index}] must be a mapping`);
      return;
    }
    const entry = /** @type {Record<string, unknown>} */ (link);
    if (typeof entry.name !== 'string' || entry.name.trim() === '') {
      errors.push(`contact_links[${index}].name missing`);
    }
    if (typeof entry.url !== 'string' || !/^https:\/\/\S+$/.test(entry.url)) {
      errors.push(`contact_links[${index}].url must be an https URL`);
    } else {
      urls.push(entry.url);
    }
    if (typeof entry.about !== 'string' || entry.about.trim() === '') {
      errors.push(`contact_links[${index}].about missing`);
    }
  });

  if (!urls.includes(DOCUMENTATION_URL)) {
    errors.push(`missing Documentation contact link ${DOCUMENTATION_URL}`);
  }
  if (!urls.includes(SECURITY_URL)) {
    errors.push(`missing Security contact link ${SECURITY_URL}`);
  }

  if (JSON.stringify(record).includes(FORBIDDEN_HOST)) {
    errors.push(`forbidden host ${FORBIDDEN_HOST} must not appear in config.yml`);
  }

  const discussionsEnabled =
    decisions !== null &&
    typeof decisions === 'object' &&
    /** @type {any} */ (decisions).discussions?.decision === 'enable';
  if (discussionsEnabled && !urls.includes(DISCUSSIONS_URL)) {
    errors.push('Discussions enabled but no Discussions contact link present');
  }
  if (!discussionsEnabled && urls.includes(DISCUSSIONS_URL)) {
    errors.push('Discussions contact link present but decision is not "enable"');
  }

  return errors;
}

/**
 * The production decisions reading. Returns every violation; empty means valid.
 * @param {unknown} decisions
 * @returns {string[]}
 */
function validateDecisions(decisions) {
  /** @type {string[]} */
  const errors = [];
  if (decisions === null || typeof decisions !== 'object' || Array.isArray(decisions)) {
    return ['p2-decisions.json must parse to an object'];
  }
  const record = /** @type {Record<string, unknown>} */ (decisions);
  const gotKeys = Object.keys(record).sort();
  const expectedKeys = [...DECISION_KEYS].sort();
  if (JSON.stringify(gotKeys) !== JSON.stringify(expectedKeys)) {
    errors.push(`decisions key set must be exactly ${expectedKeys.join(',')} (got ${gotKeys.join(',')})`);
  }

  for (const key of DECISION_KEYS) {
    const entry = record[key];
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`decisions.${key} missing`);
      continue;
    }
    const fields = /** @type {Record<string, unknown>} */ (entry);
    if (typeof fields.decision !== 'string' || !ALLOWED_DECISIONS.has(fields.decision)) {
      errors.push(`decisions.${key}.decision illegal: ${String(fields.decision)}`);
    }
    if (typeof fields.reason !== 'string' || fields.reason.trim() === '') {
      errors.push(`decisions.${key}.reason missing`);
    }
    if (typeof fields.readback !== 'string' || fields.readback.trim() === '') {
      errors.push(`decisions.${key}.readback missing`);
    }
    if (!('confirmedBy' in fields)) errors.push(`decisions.${key}.confirmedBy missing`);
    if (!('confirmedAt' in fields)) errors.push(`decisions.${key}.confirmedAt missing`);
    if (fields.decision === 'pending-human') {
      if (fields.confirmedBy !== null) errors.push(`decisions.${key} pending-human must have confirmedBy=null`);
      if (fields.confirmedAt !== null) errors.push(`decisions.${key} pending-human must have confirmedAt=null`);
    } else if (typeof fields.confirmedBy !== 'string' || fields.confirmedBy.trim() === '') {
      errors.push(`decisions.${key} decided entry needs a confirmedBy`);
    }
  }

  const fork = record.fork;
  if (fork === null || typeof fork !== 'object' || /** @type {any} */ (fork).decision !== 'keep') {
    errors.push('decisions.fork.decision must be "keep"');
  }

  return errors;
}

/**
 * Deep clone a parsed JSON/JS structure for a false-form arm.
 * @param {unknown} value
 * @returns {unknown}
 */
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test('positive: config.yml and decisions JSON pass the production validators', () => {
  const config = loadConfig();
  const decisions = loadDecisions();
  assert.deepEqual(validateConfig(config, decisions), [], 'config.yml must be valid');
  assert.deepEqual(validateDecisions(decisions), [], 'p2-decisions.json must be valid');
});

test('positive: blank_issues_enabled is false and the two required links are present', () => {
  const config = /** @type {Record<string, any>} */ (loadConfig());
  assert.equal(config.blank_issues_enabled, false);
  const urls = config.contact_links.map((/** @type {any} */ link) => link.url);
  assert.ok(urls.includes(DOCUMENTATION_URL), 'Documentation link present');
  assert.ok(urls.includes(SECURITY_URL), 'Security link present');
  assert.ok(!JSON.stringify(config).includes(FORBIDDEN_HOST), 'no cloudcli.ai in config');
});

test('positive: fork decision is keep (AC4) and unconfirmed items stay pending-human', () => {
  const decisions = /** @type {Record<string, any>} */ (loadDecisions());
  assert.equal(decisions.fork.decision, 'keep');
  for (const key of ['discussions', 'projects', 'profile', 'defaultBranch']) {
    assert.equal(decisions[key].decision, 'pending-human', `${key} awaits human confirmation`);
    assert.equal(decisions[key].confirmedBy, null);
    assert.equal(decisions[key].confirmedAt, null);
  }
});

test('false-form: removing the Documentation contact link reds validateConfig', () => {
  const decisions = loadDecisions();
  const config = /** @type {Record<string, any>} */ (clone(loadConfig()));
  config.contact_links = config.contact_links.filter((/** @type {any} */ link) => link.url !== DOCUMENTATION_URL);
  const errors = validateConfig(config, decisions);
  assert.ok(
    errors.some((message) => message.includes('Documentation contact link')),
    `expected a missing-Documentation violation, got: ${JSON.stringify(errors)}`,
  );
});

test('false-form: an illegal decision value reds validateDecisions', () => {
  const decisions = /** @type {Record<string, any>} */ (clone(loadDecisions()));
  decisions.discussions.decision = 'maybe';
  const errors = validateDecisions(decisions);
  assert.ok(
    errors.some((message) => message.includes('decisions.discussions.decision illegal')),
    `expected an illegal-decision violation, got: ${JSON.stringify(errors)}`,
  );
});

test('false-form: a cloudcli.ai URL reds validateConfig', () => {
  const decisions = loadDecisions();
  const config = /** @type {Record<string, any>} */ (clone(loadConfig()));
  config.contact_links.push({ name: 'Old site', url: 'https://cloudcli.ai', about: 'Legacy upstream site' });
  const errors = validateConfig(config, decisions);
  assert.ok(
    errors.some((message) => message.includes(`forbidden host ${FORBIDDEN_HOST}`)),
    `expected a forbidden-host violation, got: ${JSON.stringify(errors)}`,
  );
});

test('false-form: dropping a pending-human key reds validateDecisions', () => {
  const decisions = /** @type {Record<string, any>} */ (clone(loadDecisions()));
  delete decisions.profile;
  const errors = validateDecisions(decisions);
  assert.ok(
    errors.some((message) => message.includes('decisions key set must be exactly')),
    `expected a key-set violation, got: ${JSON.stringify(errors)}`,
  );
});
