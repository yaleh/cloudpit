#!/usr/bin/env node
/**
 * Contract coverage lint.
 *
 * Asserts:
 *  - every error code in the OpenAPI `Error.error` enum has exactly one
 *    fixture entry in fixtures/errors.json;
 *  - every fixture has the required envelope fields and matching `error`;
 *  - every error code has a `// case: <code>` case in smoke.mjs.
 *
 *   node contract-lint.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const openapiPath = path.join(here, 'openapi.yaml');
const fixturesPath = path.join(here, 'fixtures', 'errors.json');
const smokePath = path.join(here, 'smoke.mjs');

const problems = [];

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    problems.push(`cannot read ${file}: ${error.message}`);
    return '';
  }
}

const openapi = read(openapiPath);
const fixturesText = read(fixturesPath);
const smoke = read(smokePath);

let fixtures = {};
try {
  fixtures = JSON.parse(fixturesText);
} catch (error) {
  problems.push(`fixtures/errors.json is not valid JSON: ${error.message}`);
}

function extractOpenApiErrorCodes(text) {
  const errorIndex = text.indexOf('\n    Error:\n');
  if (errorIndex < 0) return [];
  const enumIndex = text.indexOf('\n          enum:\n', errorIndex);
  if (enumIndex < 0) return [];
  const codes = [];
  for (const line of text.slice(enumIndex + 1).split('\n')) {
    const match = /^\s*-\s*([a-z_]+)\s*$/.exec(line);
    if (match) {
      codes.push(match[1]);
      continue;
    }
    if (codes.length > 0) break;
  }
  return codes;
}

const openapiCodes = extractOpenApiErrorCodes(openapi);
const fixtureCodes = Object.keys(fixtures);
const smokeCases = new Set([...smoke.matchAll(/\/\/ case: ([a-z_]+)/g)].map((match) => match[1]));

if (openapiCodes.length === 0) {
  problems.push('could not extract Error.error enum from openapi.yaml');
}

const openapiSet = new Set(openapiCodes);
const fixtureSet = new Set(fixtureCodes);

for (const code of openapiSet) {
  if (!fixtureSet.has(code)) problems.push(`missing fixture for error code: ${code}`);
}
for (const code of fixtureSet) {
  if (!openapiSet.has(code)) problems.push(`fixture has error code not in OpenAPI enum: ${code}`);
  if (!smokeCases.has(code)) problems.push(`missing smoke case marker (// case: ${code})`);
}

for (const [code, envelope] of Object.entries(fixtures)) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    problems.push(`fixture ${code} is not an object`);
    continue;
  }
  if (envelope.error !== code) problems.push(`fixture ${code} has error=${JSON.stringify(envelope.error)}`);
  if (typeof envelope.errorDescription !== 'string' || envelope.errorDescription.length === 0) {
    problems.push(`fixture ${code} is missing errorDescription`);
  }
  if (typeof envelope.requestId !== 'string' || envelope.requestId.length === 0) {
    problems.push(`fixture ${code} is missing requestId`);
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`[contract-lint] ${problem}`);
  console.error(`[contract-lint] FAIL (${problems.length} problem${problems.length === 1 ? '' : 's'})`);
  process.exit(1);
}

console.log(`[contract-lint] OK: ${openapiCodes.length} error codes, ${fixtureCodes.length} fixtures, ${smokeCases.size} smoke cases.`);
