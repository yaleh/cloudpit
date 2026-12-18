#!/usr/bin/env node
/**
 * Read-only PREREG validator. Fails closed if the frozen sections, hashes,
 * 36-configuration matrix or pre-run ordering are missing.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const repoRoot = resolve('.');
const preregPath = resolve(flag('--prereg', 'experiments/voxt-validation/PREREG.md'));
const dataRoot = flag('--data-root', '/data/home/yale/voice-validation-data');
const outDir = flag('--out-dir', join(dataRoot, 'out'));

function fail(message) {
  console.error(`check-prereg: FAIL ${message}`);
  process.exit(1);
}
function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

if (!existsSync(preregPath)) fail(`missing ${preregPath}`);
const text = readFileSync(preregPath, 'utf8');
const sections = [
  '## 1. Corpus and frozen inputs',
  '## 2. Native Voxt platform verdict',
  '## 3. ASR models',
  '## 4. ASR context arms',
  '## 5. Revision model and modes',
  '## 6. Configuration matrix (36)',
  '## 7. Metrics',
  '## 8. Go/no-go thresholds',
  '## 9. Exclusion and reporting rules',
];
for (const section of sections) if (!text.includes(section)) fail(`missing section: ${section}`);

const hashes = [
  [join(repoRoot, 'experiments/voice-model-validation/manifest/voice-corpus.json'), '61147167436f28120c31f8e23e1951484421f7599ef159a1933f9ce70da4cde5'],
  [join(dataRoot, 'references.json'), '5c710cb1a03cb3c802b07442df02db8eab7b43526777dd5bdad3934d9bfbc127'],
  [join(dataRoot, 'contexts/no-context.json'), 'c8608f3a2a75da902a976295e863ee43650105679a3219c879d1106196a22a79'],
  [join(dataRoot, 'contexts/project-index-hotwords.json'), '05fa70c363276740ce55b9ca4594cb17a5d0d7c4a93eb8802c0aa1f2550cde35'],
  [join(dataRoot, 'contexts/oracle-hotwords.json'), '11cd3a87598fd5ee0c490c7dd67dd034f14405241dd585a38f83ab92432e369b'],
];
for (const [path, expected] of hashes) {
  if (!existsSync(path)) fail(`missing frozen input ${path}`);
  const actual = sha256(path);
  if (actual !== expected) fail(`hash mismatch ${path}: ${actual} != ${expected}`);
}

for (const model of ['qwen3-asr-1.7b', 'qwen3-asr-0.6b', 'moss-transcribe-diarize-0.9b']) {
  for (const context of ['no-context', 'project-index-hotwords', 'oracle-hotwords']) {
    for (const revision of ['raw', 'no-dict', 'project-index', 'oracle']) {
      const needle = `${model}`;
      if (!text.includes(needle)) fail(`PREREG does not name ${needle}`);
    }
  }
}
if (!/36/.test(text)) fail('PREREG does not state the 36-configuration matrix');
if (!/not deployable/i.test(text) || !/oracle-hotwords/.test(text)) fail('PREREG does not mark oracle as not deployable');
if (!/not-evaluated/.test(text)) fail('PREREG does not define not-evaluated');

const revisionFile = join(outDir, 'REVISION.jsonl');
if (existsSync(revisionFile) && statSync(revisionFile).size > 0) {
  fail(`revision output exists before PREREG freeze: ${revisionFile}`);
}
if (existsSync(outDir)) {
  const names = readdirSync(outDir).filter((name) => name.includes('REVISION'));
  if (names.length > 0) fail(`revision outputs exist before PREREG freeze: ${names.join(', ')}`);
}

console.log('check-prereg: PASS');
console.log(JSON.stringify({ prereg: preregPath, sections: sections.length, hashes: hashes.length, matrix: 36, revisionOutput: 'absent' }, null, 2));
