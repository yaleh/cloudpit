import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  appendJsonlRow,
  epochMsFromIso,
  errorMessage,
  isRecord,
  parseJsonObjectRecord,
  readJsonlRows,
} from '@/shared/utils.js';

/**
 * The shared helpers the observation, architecture, quay, liaison, settings,
 * session-hosts and voice-realtime modules now import instead of carrying their
 * own copy.
 *
 * The readings below are the ones the copies disagreed about: `isRecord` must
 * reject arrays and `null` (both answer `typeof === 'object'`), `errorMessage`
 * must keep an `Error`'s own message — including an empty one — while a
 * caller-supplied fallback is what blank messages and non-`Error` throws resolve
 * to, `parseJsonObjectRecord` must treat every non-object JSON value as an
 * ordinary empty reading rather than a throw, and `epochMsFromIso` is the ISO →
 * epoch-ms coercion the project-truth and session-mentions readers each carried;
 * absent, blank and unparseable values must all answer `null` rather than `NaN`
 * or a guess.
 */

test('parseJsonObjectRecord accepts a JSON object and returns null for every other shape', () => {
  assert.deepEqual(parseJsonObjectRecord('{"a":1}'), { a: 1 });

  assert.equal(parseJsonObjectRecord('[]'), null, 'an array is not a record');
  assert.equal(parseJsonObjectRecord('[1,2]'), null, 'a populated array is not a record');
  assert.equal(parseJsonObjectRecord('null'), null, 'JSON null is not a record');
  assert.equal(parseJsonObjectRecord('"text"'), null, 'a JSON string is not a record');
  assert.equal(parseJsonObjectRecord('42'), null, 'a JSON number is not a record');
  assert.equal(parseJsonObjectRecord('true'), null, 'a JSON boolean is not a record');
  assert.equal(parseJsonObjectRecord('not json'), null, 'invalid JSON is an empty reading, not a throw');
  assert.equal(parseJsonObjectRecord(''), null, 'empty text is an empty reading');
});

test('readJsonlRows reads appended rows, treats a missing file as empty, and names the first corrupt line', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-jsonl-'));
  try {
    const filePath = path.join(directory, 'nested', 'store.jsonl');

    assert.deepEqual(readJsonlRows(filePath, 'demo store'), [], 'a missing file is an empty store');

    appendJsonlRow(filePath, { kind: 'one' });
    appendJsonlRow(filePath, { kind: 'two' });
    assert.deepEqual(
      readJsonlRows(filePath, 'demo store'),
      [{ kind: 'one' }, { kind: 'two' }],
      'append creates the directory and the rows read back in order',
    );

    fs.writeFileSync(filePath, '{"a":1}\n\n{"b":2}\n', 'utf8');
    assert.deepEqual(readJsonlRows(filePath, 'demo store'), [{ a: 1 }, { b: 2 }], 'blank lines are skipped');

    fs.writeFileSync(filePath, '{"ok":1}\nnot json\n{"later":2}\n', 'utf8');
    assert.throws(
      () => readJsonlRows(filePath, 'demo store'),
      /demo store is corrupt: .*store\.jsonl:2 is not JSON/,
      'the first unreadable line is named, not skipped',
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('epochMsFromIso names an instant, and answers null for absent or unparseable values', () => {
  assert.equal(epochMsFromIso('2026-10-25T09:05:00.000Z'), Date.UTC(2026, 9, 25, 9, 5, 0));
  assert.equal(epochMsFromIso('2026-10-25'), Date.UTC(2026, 9, 25));

  assert.equal(epochMsFromIso(null), null);
  assert.equal(epochMsFromIso(undefined), null);
  assert.equal(epochMsFromIso(''), null, 'blank names no instant');
  assert.equal(epochMsFromIso('not-a-date'), null, 'unparseable names no instant');
});

test('isRecord accepts object-shaped values and rejects arrays, null and primitives', () => {
  assert.equal(isRecord({}), true);
  assert.equal(isRecord({ nested: { ok: true } }), true);

  assert.equal(isRecord([]), false, 'an array is not a record');
  assert.equal(isRecord(['x']), false, 'a populated array is not a record');
  assert.equal(isRecord(null), false);
  assert.equal(isRecord(undefined), false);
  assert.equal(isRecord('text'), false);
  assert.equal(isRecord(42), false);
  assert.equal(isRecord(true), false);

  class Thing {
    readonly kind = 'thing';
  }
  assert.equal(isRecord(new Thing()), true, 'a class instance is object-shaped');
});

test('errorMessage keeps an Error message and stringifies other throws', () => {
  assert.equal(errorMessage(new Error('boom')), 'boom');
  assert.equal(errorMessage('boom'), 'boom');
  assert.equal(errorMessage(7), '7');

  assert.equal(errorMessage(new Error('')), '', 'without a fallback the raw reading is kept');
  assert.equal(errorMessage(new Error('   ')), '   ', 'whitespace is not rewritten without a fallback');
});

test('errorMessage uses the caller fallback for blank messages and non-Error throws', () => {
  assert.equal(errorMessage(new Error('boom'), 'fallback'), 'boom', 'a real message still wins');
  assert.equal(errorMessage(new Error(''), 'fallback'), 'fallback');
  assert.equal(errorMessage(new Error('   '), 'fallback'), 'fallback', 'a whitespace-only message is blank');
  assert.equal(errorMessage('boom', 'fallback'), 'fallback', 'a non-Error throw uses the fallback');
  assert.equal(errorMessage(null, 'fallback'), 'fallback');
});
