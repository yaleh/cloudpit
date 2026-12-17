#!/usr/bin/env node
/**
 * Fail-closed freeze check for the voice validation preregistration.
 *
 * It asserts that PREREG.md carries the frozen samples / arms / metrics / thresholds, that the
 * external corpus still matches the hashes it pins, and that no model output predates the freeze
 * (the freeze time is the PREREG commit time; an untracked PREREG falls back to mtime and says so).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const CONTEXT_TIERS = ['no-context', 'oracle-hotwords', 'project-index-hotwords'];
const REQUIRED_SECTIONS = [
  { id: 'corpus', keywords: ['语料', 'corpus'], min: 40 },
  { id: 'samples', keywords: ['样本', 'sample'], min: 40 },
  { id: 'arms', keywords: ['臂', 'arm'], min: 40 },
  { id: 'metrics', keywords: ['指标', 'metric'], min: 40 },
  { id: 'thresholds', keywords: ['门槛', 'threshold'], min: 40 },
  { id: 'exclusions', keywords: ['排除', 'exclusion'], min: 20 },
  { id: 'not-evaluated', keywords: ['not-evaluated', 'not evaluated'], min: 20 },
];

export function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function parsePrereg(text) {
  const sections = [];
  const lines = text.split('\n');
  let current = null;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      current = { heading: line.slice(3).trim(), body: [] };
      sections.push(current);
    } else if (current) current.body.push(line);
  }
  for (const section of sections) section.body = section.body.join('\n').trim();
  const block = text.match(/<!-- sample-ids:begin -->([\s\S]*?)<!-- sample-ids:end -->/);
  const sampleIds = [...new Set((block?.[1] || '').match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) || [])];
  const corpusId = (text.match(/corpusId:\s*`?(voice-corpus-[0-9a-f]{16})`?/) || [])[1] || null;
  const contexts = [
    ...text.matchAll(/^\|\s*(no-context|oracle-hotwords|project-index-hotwords)\s*\|\s*([^|\s]+)\s*\|\s*([0-9a-f]{64})\s*\|$/gm),
  ].map((m) => ({ tier: m[1], file: m[2], sha256: m[3] }));
  return { sections, sampleIds, corpusId, contexts };
}

export function validatePrereg(text) {
  const parsed = parsePrereg(text);
  const errors = [];
  for (const required of REQUIRED_SECTIONS) {
    const section = parsed.sections.find((s) => required.keywords.some((k) => s.heading.toLowerCase().includes(k)));
    if (!section) errors.push(`PREREG is missing the ${required.id} section`);
    else if (section.body.replace(/\s+/g, '').length < required.min) {
      errors.push(`PREREG section ${required.id} is empty or too short (${required.min} chars minimum)`);
    }
  }
  if (!parsed.corpusId) errors.push('PREREG has no corpusId (voice-corpus-<16 hex>)');
  if (parsed.sampleIds.length < 40) errors.push(`PREREG frozen sample list has ${parsed.sampleIds.length} ids; at least 40 required`);
  for (const tier of CONTEXT_TIERS) {
    const row = parsed.contexts.find((c) => c.tier === tier);
    if (!row) errors.push(`PREREG is missing the ${tier} context row (tier | file | sha256)`);
    else if (!row.file.startsWith(`contexts/${tier}.json`)) errors.push(`${tier} row must point at contexts/${tier}.json`);
  }
  return { ok: errors.length === 0, errors, parsed };
}

/** Freeze seconds = the PREREG's git commit time; an untracked file falls back to mtime. */
export function freezeInfo(preregAbs) {
  const dir = dirname(preregAbs);
  const top = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (top.status === 0) {
    const root = top.stdout.trim();
    const rel = preregAbs.startsWith(`${root}/`) ? preregAbs.slice(root.length + 1) : preregAbs;
    const log = spawnSync('git', ['-C', root, 'log', '-1', '--format=%ct', '--', rel], { encoding: 'utf8' });
    const sec = Number((log.stdout || '').trim());
    if (log.status === 0 && Number.isInteger(sec) && sec > 0) return { sec, source: 'git' };
  }
  return { sec: Math.floor(statSync(preregAbs).mtimeMs / 1000), source: 'file-mtime' };
}

export function findOutputs(outRoot) {
  if (!existsSync(outRoot)) return [];
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) found.push({ file: full, mtimeSec: Math.floor(statSync(full).mtimeMs / 1000) });
    }
  };
  walk(outRoot);
  return found.sort((a, b) => a.file.localeCompare(b.file));
}

export function findPrecedingOutputs(outRoot, freezeSec) {
  return findOutputs(outRoot).filter((entry) => entry.mtimeSec < freezeSec);
}

function mode(path) {
  return statSync(path).mode & 0o777;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1];
  for (const required of ['prereg', 'out-root']) if (!args[required]) throw new Error(`missing --${required}`);
  return args;
}

export function run(argv) {
  const args = parseArgs(argv);
  const preregAbs = resolve(args.prereg);
  const outRoot = resolve(args['out-root']);
  const dataRoot = resolve(args['data-root'] || dirname(outRoot));
  const errors = [];
  const text = readFileSync(preregAbs, 'utf8');
  const verdict = validatePrereg(text);
  errors.push(...verdict.errors);
  const { parsed } = verdict;

  const manifestPath = join(dirname(preregAbs), 'manifest', 'voice-corpus.json');
  let manifest = null;
  if (!existsSync(manifestPath)) errors.push(`missing manifest ${manifestPath}`);
  else {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (manifest.corpusId !== parsed.corpusId) errors.push(`corpusId mismatch: PREREG ${parsed.corpusId} vs manifest ${manifest.corpusId}`);
    const manifestIds = (manifest.samples || []).map((s) => s.id);
    if (manifestIds.length !== parsed.sampleIds.length) errors.push(`sample count mismatch: PREREG ${parsed.sampleIds.length} vs manifest ${manifestIds.length}`);
    for (const id of parsed.sampleIds) if (!manifestIds.includes(id)) errors.push(`sample ${id} is in PREREG but not in the manifest`);
    for (const sample of manifest.samples || []) {
      if (!/^[0-9a-f]{64}$/.test(String(sample.sha256))) errors.push(`sample ${sample.id} has no sha256`);
      if (!(sample.durationSec > 0)) errors.push(`sample ${sample.id} has no duration`);
      if (!Array.isArray(sample.tags) || sample.tags.length === 0) errors.push(`sample ${sample.id} has no tags`);
    }
  }

  if (!existsSync(dataRoot)) errors.push(`external data root is missing: ${dataRoot}`);
  else if (mode(dataRoot) !== 0o700) errors.push(`data root ${dataRoot} mode is ${mode(dataRoot).toString(8)}; expected 700`);
  const referencesPath = join(dataRoot, 'references.json');
  if (!existsSync(referencesPath)) errors.push(`missing ${referencesPath}`);
  else {
    const references = JSON.parse(readFileSync(referencesPath, 'utf8'));
    if (references.corpusId !== parsed.corpusId) errors.push('references.json corpusId does not match PREREG');
    for (const id of parsed.sampleIds) {
      const entry = references.entries?.[id];
      if (!entry) errors.push(`references.json has no entry for ${id}`);
      else if (typeof entry.verbatim !== 'string' || entry.verbatim === '' || typeof entry.intent !== 'string' || entry.intent === '') {
        errors.push(`references.json entry ${id} is missing verbatim/intent`);
      }
    }
    if (mode(referencesPath) !== 0o600) errors.push(`references.json mode is ${mode(referencesPath).toString(8)}; expected 600`);
  }

  for (const row of parsed.contexts) {
    const path = join(dataRoot, row.file);
    if (!existsSync(path)) errors.push(`missing context pack ${path}`);
    else if (sha256File(path) !== row.sha256) errors.push(`context pack ${row.file} no longer matches the PREREG hash`);
    else if (mode(path) !== 0o600) errors.push(`${row.file} mode is ${mode(path).toString(8)}; expected 600`);
  }

  for (const sample of manifest?.samples || []) {
    const path = join(dataRoot, sample.audio);
    if (!existsSync(path)) errors.push(`missing frozen audio ${path}`);
    else if (sha256File(path) !== sample.sha256) errors.push(`frozen audio ${sample.id} no longer matches its sha256`);
    else if (mode(path) !== 0o600) errors.push(`frozen audio ${sample.id} mode is ${mode(path).toString(8)}; expected 600`);
  }

  const freeze = freezeInfo(preregAbs);
  const outputs = findOutputs(outRoot);
  const preceding = findPrecedingOutputs(outRoot, freeze.sec);
  for (const entry of preceding) errors.push(`model output predates the PREREG freeze (${freeze.source}): ${entry.file}`);
  if (outputs.length === 0) process.stdout.write('no model output yet\n');

  const summary = {
    ok: errors.length === 0,
    corpusId: parsed.corpusId,
    samples: parsed.sampleIds.length,
    freeze,
    contexts: parsed.contexts.length,
    modelOutputs: outputs.length,
    dataRoot,
    outRoot,
    errors,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (errors.length > 0) {
    process.stderr.write(`check-prereg: FAIL\n${errors.map((e) => ` - ${e}`).join('\n')}\n`);
    process.exitCode = 1;
  }
  return summary;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`check-prereg: ${error.message}\n`);
    process.exit(1);
  }
}
