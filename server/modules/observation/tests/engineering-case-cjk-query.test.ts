/**
 * CJK / full-width query normalization for the engineering case index (GOAL-073).
 *
 * The retrieval fixture that came with AC-556 held zero CJK characters, so its recall reading
 * only covered English sanitized data. This criterion pins the comparison form the production
 * `queryEngineeringCases` now uses on BOTH sides:
 *
 *   · full-width Latin, full-width punctuation and CJK/ASCII dash variants fold to one reading;
 *   · doubled spaces and mixed-case ASCII fold to the same reading;
 *   · a Chinese title/value substring still matches;
 *   · two distinct sources are never merged by normalization (storage identity is raw bytes);
 *   · a normalizer change cannot alter a stored `caseKey` or `fingerprint` — they are derived
 *     from the source addresses/projection, never through this comparison form.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import {
  createEngineeringCaseIndex,
  deriveEngineeringCaseKey,
  queryEngineeringCases,
  type EngineeringCaseQueryHit,
} from '../index.js';
import {
  fingerprintEngineeringCaseSource,
  type EngineeringCaseSourceSnapshot,
} from '../engineering-case-adapters.js';
import { normalizeEngineeringCaseQueryText } from '../engineering-case-query-normalize.js';

const FIXED_NOW = 1_797_000_000_000;
const CREATED: string[] = [];

after(() => {
  for (const directory of CREATED) fs.rmSync(directory, { recursive: true, force: true });
});

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'engcase-cjk-'));
  CREATED.push(directory);
  return directory;
}

/** One sanitized Chinese task-shaped source; titles/summaries are plain structured readings. */
function chineseTask(ref: string, title: string, taskId = ref): EngineeringCaseSourceSnapshot {
  return {
    source: { kind: 'quay-task', ref },
    kind: 'verified_solution',
    title,
    revision: `task:done:${FIXED_NOW}`,
    observedAt: FIXED_NOW,
    summary: { taskId, status: 'done', labels: ['检索', '融合'], goalAc: 'AC-556' },
    evidenceRefs: [{ kind: 'task', ref: taskId }],
  };
}

function makeIndex(sources: EngineeringCaseSourceSnapshot[]): {
  directory: string;
  index: ReturnType<typeof createEngineeringCaseIndex>;
} {
  const directory = tempDirectory();
  const index = createEngineeringCaseIndex({ directory, now: () => FIXED_NOW });
  index.ingestAll(sources);
  return { directory, index };
}

function caseKeys(hits: EngineeringCaseQueryHit[]): string[] {
  return hits.map((hit) => hit.caseKey);
}

test('full-width Latin/punctuation, dash variants, doubled spaces and mixed case share one reading', () => {
  const ref = 'gap-cjk-retrieval-融合索引';
  const source = chineseTask(ref, '工程案例：CJK 检索—融合索引');
  const { index } = makeIndex([source]);
  const [stored] = index.list();

  const variants = [
    '工程案例:cjk 检索-融合索引',
    '工程案例：ＣＪＫ 检索—融合索引',
    '  工程案例:CJK   检索–融合索引  ',
    '工程案例：ＣＪＫ\u3000检索－融合索引',
    '工程案例：Ｃｊｋ\t检索‐融合索引',
  ];
  const canonical = normalizeEngineeringCaseQueryText('工程案例：CJK 检索—融合索引');
  for (const text of variants) {
    assert.equal(normalizeEngineeringCaseQueryText(text), canonical, `variant must fold to the same reading: ${text}`);
    const hits = index.query({ text, mode: 'substring' });
    assert.deepEqual(caseKeys(hits), [stored.caseKey], `substring ${JSON.stringify(text)} must find the case`);
  }

  assert.deepEqual(caseKeys(index.query({ text: '工程案例：ＣＪＫ 检索—融合索引', mode: 'exact' })), [stored.caseKey]);
  assert.deepEqual(caseKeys(index.query({ text: '工程案例：ＣＪＫ', mode: 'prefix' })), [stored.caseKey]);
  // Case folding still has to work in the other direction: a lowercase ASCII query reads the title.
  assert.deepEqual(caseKeys(index.query({ text: 'cjk 检索', mode: 'substring' })), [stored.caseKey]);
});

test('a Chinese title/value substring still matches through the normalized comparison', () => {
  const ref = 'gap-cjk-retrieval-融合索引';
  const { index } = makeIndex([chineseTask(ref, '工程案例：CJK 检索—融合索引')]);

  assert.equal(index.query({ text: '检索', mode: 'substring' }).length, 1);
  assert.equal(index.query({ text: '融合索引', mode: 'substring' }).length, 1);
  // Raw CJK punctuation in the query reads the same way as its folded form.
  assert.equal(index.query({ text: '工程案例：', mode: 'substring' }).length, 1);
  assert.equal(index.query({ text: '工程案例:', mode: 'substring' }).length, 1);
  // A structured filter value is normalized the same way (task id, not only free text).
  assert.equal(index.query({ task: 'gap-cjk-retrieval-融合索引' }).length, 1);
  // The pure read surface itself (the benchmark's and the MCP tool's door) sees the same reading.
  const direct = queryEngineeringCases(index.list(), { text: '工程案例：ＣＪＫ', mode: 'substring' }, {
    availableSources: index.listCursors().map((cursor) => cursor.source),
  });
  assert.equal(direct.length, 1);
});

test('two distinct sources are never merged by normalization', () => {
  const wide = chineseTask('gap-twin-全角ＡＢＣ', 'Ｃａｓｅ　Ｉｎｄｅｘ 双胞胎');
  const narrow = chineseTask('gap-twin-halfwidth-abc', 'Case Index 双胞胎');
  const { index } = makeIndex([wide, narrow]);
  const stored = index.list();

  assert.equal(stored.length, 2, 'two source addresses stay two cases');
  assert.equal(new Set(stored.map((entry) => entry.caseKey)).size, 2, 'normalized titles must not collapse the case keys');
  assert.deepEqual(stored.map((entry) => entry.title).sort(), ['Case Index 双胞胎', 'Ｃａｓｅ　Ｉｎｄｅｘ 双胞胎'].sort());

  const hits = index.query({ text: 'case index 双胞胎', mode: 'substring' });
  assert.equal(hits.length, 2, 'both cases match the folded query');
  assert.equal(new Set(caseKeys(hits)).size, 2);
  // The stored address is the raw source address, never a normalized spelling.
  assert.deepEqual(hits.flatMap((hit) => hit.sourceRefs.map((source) => source.ref)).sort(), ['gap-twin-halfwidth-abc', 'gap-twin-全角ＡＢＣ']);
});

test('stored caseKeys and fingerprints are raw-source identity, unchanged by query normalization', () => {
  const ref = 'gap-cjk-retrieval-融合索引';
  const source = chineseTask(ref, '工程案例：CJK 检索—融合索引');
  const { directory, index } = makeIndex([source]);
  const [stored] = index.list();
  const address = `quay-task:${ref}`;
  const expectedKey = `engcase:${createHash('sha256').update(`verified_solution\n${address}`).digest('hex').slice(0, 32)}`;

  assert.equal(stored.caseKey, expectedKey, 'the case key is a hash of the RAW kind + address');
  assert.equal(deriveEngineeringCaseKey({ kind: stored.kind, sourceRefs: stored.sourceRefs }), stored.caseKey);
  const rawFingerprint = fingerprintEngineeringCaseSource(source);
  assert.equal(stored.sourceFingerprint, rawFingerprint);
  assert.equal(stored.sourceRefs[0].fingerprint, rawFingerprint, 'the stored source fingerprint is the raw projection');
  // If the normalizer ever leaked into storage, folding the title would no longer move the hash.
  assert.notEqual(
    fingerprintEngineeringCaseSource({ ...source, title: normalizeEngineeringCaseQueryText(source.title) }),
    rawFingerprint,
    'the fingerprint must be computed from raw source bytes, not the query comparison form',
  );

  const before = {
    rows: JSON.stringify(index.list()),
    cursors: JSON.stringify(index.listCursors()),
    cases: fs.readFileSync(path.join(directory, 'cases.jsonl'), 'utf8'),
    cursor: fs.readFileSync(path.join(directory, 'cursor.json'), 'utf8'),
  };
  for (const text of ['工程案例：ＣＪＫ 检索—融合索引', '  工程案例:CJK   检索-融合索引  ', '融合索引', '工程案例：']) {
    index.query({ text, mode: 'substring' });
    index.query({ text, mode: 'prefix' });
  }
  assert.equal(JSON.stringify(index.list()), before.rows, 'queries must not rewrite stored rows');
  assert.equal(JSON.stringify(index.listCursors()), before.cursors, 'queries must not move cursors');
  assert.equal(fs.readFileSync(path.join(directory, 'cases.jsonl'), 'utf8'), before.cases);
  assert.equal(fs.readFileSync(path.join(directory, 'cursor.json'), 'utf8'), before.cursor);
});
