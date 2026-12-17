#!/usr/bin/env node
/**
 * Freeze a reproducible real-voice validation corpus from the local CloudPit voice store.
 *
 * The repo keeps only a hash-only manifest. Raw audio, the derived references and the three
 * context packs are written under VOICE_VALIDATION_DATA_DIR (outside the repo, mode 0700).
 *
 * Selection is deterministic: records are read sorted by file name, the relay provider is the
 * only source, quotas are filled rarest-stratum-first with a stable (ts desc, id asc) order, and
 * the manifest is emitted with samples sorted by (ts asc, id asc). Re-running on the same source
 * directory therefore reproduces the same sample ids and sha256 values.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, chmodSync, copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const SOURCE_PROVIDER = 'dashscope-omni-relay';

// Rarest-first quotas. A stratum may fill fewer than its quota; the total stays in 40..50.
export const STRATA = [
  { tag: 'quiet-noise', quota: 2, order: 'quiet' },
  { tag: 'self-correction', quota: 5 },
  { tag: 'identifier-dense', quota: 6 },
  { tag: 'long-dictation', quota: 10 },
  { tag: 'medium', quota: 12 },
  { tag: 'code-switch', quota: 5 },
  { tag: 'short-instruction', quota: 8 },
];

export const CONTEXT_SPECS = [
  { tier: 'no-context', file: 'contexts/no-context.json' },
  { tier: 'oracle-hotwords', file: 'contexts/oracle-hotwords.json' },
  { tier: 'project-index-hotwords', file: 'contexts/project-index-hotwords.json' },
];

const IDENTIFIER_RE = /\b(quay|MCP|AC-\d+|ADR-\d+|GOAL-\d+|DIR-\d+|fan-in|worktree|SendMessage|Claude|Codex|CodeBuddy|agy|DSH|SenseVoice|VAD|CER|WER|CloudCLI|cloudcli|CloudPit|cloudpit|dashscope|omni|provider|server|client|e2e|webm|wav|goal|task|branch|commit|driver|JSONL|API|UI|PC|EOF|CLI|LLM|GPU|CPU)\b/gi;
const SELF_CORRECTION_RE = /(不对|不是[^，。]{0,6}(是|，)|我是说|改成|更正|错了|应该是|应当是|重新说|划掉|说的是)/;

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** Parse a PCM WAV: duration comes from the data chunk size / fmt byteRate. */
export function parseWavInfo(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE file');
  }
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      byteRate = buf.readUInt32LE(offset + 16);
      const bits = buf.readUInt16LE(offset + 22);
      const channels = buf.readUInt16LE(offset + 10);
      if (bits !== 16 || channels < 1) throw new Error(`unsupported WAV format (bits=${bits} channels=${channels})`);
    } else if (id === 'data') {
      const dataSize = Math.min(size, buf.length - (offset + 8));
      if (!byteRate) throw new Error('WAV data chunk precedes fmt chunk');
      return { durationSec: Number((dataSize / byteRate).toFixed(3)), dataOffset: offset + 8, dataSize, byteRate };
    }
    offset += 8 + size + (size & 1);
  }
  throw new Error('WAV has no data chunk');
}

/** Deterministic stride-sampled level reading, used only to classify quiet/low-SNR clips. */
export function audioLevels(buf, info) {
  let sum = 0;
  let n = 0;
  let peak = 0;
  for (let p = info.dataOffset; p + 1 < info.dataOffset + info.dataSize && p + 1 < buf.length; p += 80) {
    const v = buf.readInt16LE(p) / 32768;
    sum += v * v;
    n += 1;
    peak = Math.max(peak, Math.abs(v));
  }
  return { rms: Number(Math.sqrt(sum / Math.max(n, 1)).toFixed(4)), peak: Number(peak.toFixed(3)) };
}

export function classifySample(text, levels = { rms: 1, peak: 1 }) {
  const t = String(text ?? '').trim();
  const len = t.replace(/[\s\p{P}]/gu, '').length;
  const tags = [];
  if (levels.rms <= 0.007 && levels.peak <= 0.12) tags.push('quiet-noise');
  if (SELF_CORRECTION_RE.test(t)) tags.push('self-correction');
  if (/[\u3400-\u9fff]/u.test(t) && /[A-Za-z]{3,}/.test(t)) tags.push('code-switch');
  const ids = new Set((t.match(IDENTIFIER_RE) || []).map((x) => x.toLowerCase()));
  if (ids.size >= 2) tags.push('identifier-dense');
  if (len > 100) tags.push('long-dictation');
  else if (len > 30) tags.push('medium');
  else tags.push('short-instruction');
  return tags;
}

export function extractIdentifiers(...texts) {
  const seen = new Map();
  for (const text of texts) {
    for (const hit of String(text ?? '').match(IDENTIFIER_RE) || []) {
      if (!seen.has(hit.toLowerCase())) seen.set(hit.toLowerCase(), hit);
    }
  }
  return [...seen.values()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

export function loadVoiceRecords(voiceDataDir, provider = SOURCE_PROVIDER) {
  const excluded = { nonRelay: 0, noFinalText: 0, unreadable: 0 };
  const records = [];
  for (const name of readdirSync(voiceDataDir).filter((f) => f.endsWith('.json')).sort()) {
    let raw;
    try {
      raw = JSON.parse(readFileSync(join(voiceDataDir, name), 'utf8'));
    } catch {
      excluded.unreadable += 1;
      continue;
    }
    if (raw.providerId !== provider) {
      excluded.nonRelay += 1;
      continue;
    }
    if (typeof raw.finalText !== 'string' || raw.finalText.trim() === '') {
      excluded.noFinalText += 1;
      continue;
    }
    const seg = raw.segments?.[0];
    const wavPath = seg?.audioFile ? join(voiceDataDir, seg.audioFile) : null;
    if (!wavPath || !existsSync(wavPath)) {
      excluded.unreadable += 1;
      continue;
    }
    const buf = readFileSync(wavPath);
    const info = parseWavInfo(buf);
    const levels = audioLevels(buf, info);
    const heard = String(seg.text ?? '');
    records.push({
      id: raw.recordId,
      ts: raw.ts,
      providerId: raw.providerId,
      wavPath,
      heard,
      intent: raw.finalText,
      labels: Array.isArray(raw.labels) ? raw.labels : [],
      sha256: sha256Hex(buf),
      bytes: buf.length,
      durationSec: info.durationSec,
      levels,
      tags: classifySample(heard, levels),
    });
  }
  return { records, excluded };
}

export function selectSamples(records) {
  const used = new Set();
  const chosen = [];
  for (const spec of STRATA) {
    const pool = records.filter((r) => !used.has(r.id) && r.tags.includes(spec.tag));
    pool.sort((a, b) =>
      spec.order === 'quiet'
        ? a.levels.rms - b.levels.rms || b.ts - a.ts || a.id.localeCompare(b.id)
        : b.ts - a.ts || a.id.localeCompare(b.id),
    );
    for (const record of pool.slice(0, spec.quota)) {
      used.add(record.id);
      chosen.push({ ...record, stratum: spec.tag });
    }
  }
  return chosen.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
}

export function buildManifest(samples, { excluded = {}, candidates = samples.length } = {}) {
  const entries = samples.map((s) => ({
    id: s.id,
    audio: `audio/${s.id}.wav`,
    sha256: s.sha256,
    bytes: s.bytes,
    durationSec: s.durationSec,
    providerId: s.providerId,
    ts: s.ts,
    stratum: s.stratum,
    tags: [...s.tags].sort(),
  }));
  const corpusId = `voice-corpus-${sha256Hex(Buffer.from(JSON.stringify(entries))).slice(0, 16)}`;
  return {
    schemaVersion: 1,
    corpusId,
    source: {
      kind: 'cloudpit-voice-data',
      provider: SOURCE_PROVIDER,
      rawAudio: 'outside-repo (VOICE_VALIDATION_DATA_DIR/audio)',
      references: 'outside-repo (VOICE_VALIDATION_DATA_DIR/references.json)',
      note: 'hash-only: this manifest never carries transcript text',
    },
    selection: {
      candidates,
      selected: entries.length,
      excluded,
      strata: STRATA.map(({ tag, quota }) => ({ tag, quota })),
      ordering: 'rarest-stratum-first; then ts desc, id asc; manifest sorted by ts asc, id asc',
    },
    contexts: CONTEXT_SPECS,
    modelsManifest: 'manifest/models.json',
    samples: entries,
  };
}

function normalizedLevenshtein(a, b) {
  const x = [...a];
  const y = [...b];
  let prev = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= y.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  const max = Math.max(x.length, y.length) || 1;
  return Number((1 - prev[y.length] / max).toFixed(3));
}

/** references.json lives outside the repo. It keeps the two layers apart on purpose. */
export function buildReferences(samples, corpusId) {
  const entries = {};
  const secondPassIds = [];
  samples.forEach((s, index) => {
    const verbatim = s.heard.trim();
    const intent = s.intent.trim();
    const entry = {
      sampleId: s.id,
      verbatim,
      verbatimKind: 'baseline-asr-of-record (not an independent verbatim gold)',
      intent,
      intentKind: 'relay-rewrite final text (semantic intent, not verbatim)',
      identifiersVerbatim: extractIdentifiers(verbatim),
      identifiersIntent: extractIdentifiers(intent),
      labels: s.labels,
    };
    if (index % 5 === 0) {
      const similarity = normalizedLevenshtein(verbatim.replace(/\s+/g, ''), intent.replace(/\s+/g, ''));
      entry.secondPass = {
        method: 'cross-layer-diff (baseline-asr vs relay-intent); not a human re-transcription',
        similarity,
        flaggedForHuman: similarity < 0.5,
      };
      secondPassIds.push(s.id);
    }
    entries[s.id] = entry;
  });
  return {
    schemaVersion: 1,
    corpusId,
    note: 'No human verbatim gold exists for this window; the two text layers are kept separate.',
    secondPass: {
      sampleIds: secondPassIds,
      share: Number((secondPassIds.length / samples.length).toFixed(3)),
      method: '20% deterministic subset (sorted index % 5 === 0), cross-layer diff',
    },
    entries,
  };
}

export function buildOracleHotwords(samples) {
  const freq = new Map();
  for (const s of samples) {
    for (const id of extractIdentifiers(s.heard, s.intent)) {
      const key = id.toLowerCase();
      freq.set(key, (freq.get(key) || 0) + 1);
    }
  }
  const hotwords = [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 64)
    .map(([word]) => word);
  return { tier: 'oracle-hotwords', generatedFrom: 'references (verbatim + intent)', hotwords };
}

export function buildProjectIndexHotwords(repoRoot) {
  const git = (args) => spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8' });
  const files = (git(['ls-files']).stdout || '').split('\n').filter(Boolean);
  const tasks = readdirSync(join(repoRoot, 'tasks')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
  const goals = readdirSync(join(repoRoot, 'goals')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
  const branches = (git(['branch', '--format=%(refname:short)']).stdout || '')
    .split('\n')
    .filter((b) => b.startsWith('task/'))
    .map((b) => b.slice(5));
  const corpus = [files.join(' '), tasks.join(' '), goals.join(' '), branches.join(' ')].join(' ');
  const seen = new Map();
  const counts = new Map();
  for (const hit of corpus.match(IDENTIFIER_RE) || []) {
    const key = hit.toLowerCase();
    if (!seen.has(key)) seen.set(key, hit);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const hotwords = [...seen.entries()]
    .sort((a, b) => counts.get(b[0]) - counts.get(a[0]) || a[0].localeCompare(b[0]))
    .slice(0, 40)
    .map(([, word]) => word);
  const ids = [];
  for (const task of tasks) {
    const id = (task.match(/^(gap-[a-z0-9-]{4,60})/) || [])[0];
    if (id) ids.push(id);
  }
  for (const goal of goals) {
    const id = (goal.match(/^(?:GOAL|AC|ADR|DIR)-\d+/) || [])[0];
    if (id) ids.push(id);
  }
  const out = new Set(hotwords);
  for (const word of [...ids.sort(), ...branches.sort()]) {
    if (out.size >= 64) break;
    out.add(word);
  }
  return {
    tier: 'project-index-hotwords',
    generatedFrom: 'git ls-files + tasks/*.md + goals/*.md + task/* branches at freeze time',
    projectRoot: '<repo at freeze time>',
    hotwords: [...out],
  };
}

function writeJson(path, value, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode });
  chmodSync(path, mode);
}

/** Validate the authored model manifest: real hashes, absolute external paths, nothing in-repo. */
export function validateModelsManifest(manifest, { repoRoot, modelsDir } = {}) {
  const errors = [];
  const dir = modelsDir || manifest.modelsDir;
  const root = repoRoot || resolve(dirname(new URL(import.meta.url).pathname), '..', '..');
  if (typeof dir !== 'string' || !isAbsolute(dir)) errors.push('modelsDir must be an absolute path');
  if (!Array.isArray(manifest.models) || manifest.models.length === 0) errors.push('models[] must be non-empty');
  const inside = (parent, child) => {
    const rel = relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  };
  for (const model of manifest.models || []) {
    for (const key of ['id', 'hfRepo', 'revision', 'license', 'runtime']) {
      if (typeof model[key] !== 'string' || model[key].trim() === '') errors.push(`${model.id || '?'}: missing ${key}`);
    }
    if (!Array.isArray(model.files) || model.files.length === 0) errors.push(`${model.id}: files[] must be non-empty`);
    for (const file of model.files || []) {
      if (typeof file.filename !== 'string' || file.filename === '') errors.push(`${model.id}: missing filename`);
      if (!/^[0-9a-f]{64}$/.test(String(file.sha256))) errors.push(`${model.id}/${file.filename}: sha256 must be 64 hex`);
      if (!Number.isInteger(file.bytes) || file.bytes <= 0) errors.push(`${model.id}/${file.filename}: bytes must be positive`);
      if (!isAbsolute(String(file.externalPath))) errors.push(`${model.id}/${file.filename}: externalPath must be absolute`);
      else {
        if (inside(root, file.externalPath)) errors.push(`${model.id}/${file.filename}: externalPath is inside the repo`);
        if (dir && !inside(dir, file.externalPath)) errors.push(`${model.id}/${file.filename}: externalPath is outside modelsDir`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1];
  }
  for (const required of ['voice-data', 'manifest', 'data-root']) {
    if (!args[required]) throw new Error(`missing --${required}`);
  }
  return args;
}

export function run(argv) {
  const args = parseArgs(argv);
  const voiceDataDir = resolve(args['voice-data'].replace(/^~(?=\/)/, process.env.HOME || '~'));
  const dataRoot = resolve(args['data-root']);
  const manifestPath = resolve(args.manifest);
  const { records, excluded } = loadVoiceRecords(voiceDataDir);
  const samples = selectSamples(records);
  if (samples.length < 40 || samples.length > 50) {
    throw new Error(`selected ${samples.length} samples; PREREG requires 40..50`);
  }
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  chmodSync(dataRoot, 0o700);
  const audioDir = join(dataRoot, 'audio');
  mkdirSync(audioDir, { recursive: true, mode: 0o700 });
  chmodSync(audioDir, 0o700);
  for (const s of samples) {
    const target = join(audioDir, `${s.id}.wav`);
    copyFileSync(s.wavPath, target);
    chmodSync(target, 0o600);
  }
  const contextsDir = join(dataRoot, 'contexts');
  const projectRoot = resolve(dirname(new URL(import.meta.url).pathname), '..', '..');
  writeJson(join(contextsDir, 'no-context.json'), { tier: 'no-context', hotwords: [] });
  writeJson(join(contextsDir, 'oracle-hotwords.json'), buildOracleHotwords(samples));
  writeJson(join(contextsDir, 'project-index-hotwords.json'), buildProjectIndexHotwords(projectRoot));
  const manifest = buildManifest(samples, { excluded, candidates: records.length });
  writeJson(join(dataRoot, 'references.json'), buildReferences(samples, manifest.corpusId));
  writeJson(manifestPath, manifest, 0o644);
  const summary = {
    ok: true,
    corpusId: manifest.corpusId,
    samples: samples.length,
    candidates: records.length,
    excluded,
    dataRoot,
    manifest: manifestPath,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`select-corpus: ${error.message}\n`);
    process.exit(1);
  }
}
