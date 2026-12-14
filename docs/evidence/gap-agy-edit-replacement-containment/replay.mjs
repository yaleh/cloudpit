#!/usr/bin/env node
/**
 * Read-only offline replay of the real failed edit-and-resend
 * (`b6c3712b-6422-4f64-8de8-d4a5236e2079`, anchor step 679).
 *
 * Uses the journal's own `oldText` / `replacementText` and the real step 679
 * `step_payload`, then calls `rewriteProtobufText` entirely in memory. The real
 * store is never written: the conversation DB is byte-copied to a temp dir and
 * opened readonly there, and the three real files are hashed before and after
 * the replay to prove they are byte-identical.
 *
 * This script never prints the journal texts or its JWT; it prints only counts,
 * sha256 readings, and the leaf readback verdict.
 *
 * Usage:
 *   npx tsx --tsconfig server/tsconfig.json \
 *     docs/evidence/gap-agy-edit-replacement-containment/replay.mjs
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import {
  conversationPaths,
  parsePb,
  sha256,
} from '@/modules/providers/list/agy/sessions/agy-session-history-edit.formats.js';
import { rewriteProtobufText } from '@/modules/providers/list/agy/sessions/agy-session-history-edit.protobuf.js';

const CONVERSATION_ID = 'b6c3712b-6422-4f64-8de8-d4a5236e2079';
const cliRoot = process.env.AGY_CLI_ROOT ?? path.join(os.homedir(), '.gemini', 'antigravity-cli');
const paths = conversationPaths({ cliRoot }, CONVERSATION_ID);

const fileSha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const watched = [paths.convDb, paths.full, paths.compact, paths.journal];
const before = Object.fromEntries(watched.map((file) => [path.relative(cliRoot, file), fileSha(file)]));

const journal = JSON.parse(fs.readFileSync(paths.journal, 'utf8'));
assert.equal(journal.state, 'rolled-back', 'the real journal must still be rolled-back');
assert.equal(journal.anchorStepIndex, 679, 'the replay targets the measured anchor');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-edit-replay-'));
let row;
let leavesEqualReplacement = 0;
try {
  for (const suffix of ['', '-wal', '-shm']) {
    const source = `${paths.convDb}${suffix}`;
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(temp, `store.db${suffix}`));
  }
  const copy = path.join(temp, 'store.db');
  assert.equal(
    sha256(fs.readFileSync(copy)),
    before[path.relative(cliRoot, paths.convDb)],
    'the temp copy is byte-identical to the real conversation DB',
  );
  const db = new Database(copy, { readonly: true, fileMustExist: true });
  try {
    row = db.prepare('select * from steps where idx = ?').get(journal.anchorStepIndex);
  } finally {
    db.close();
  }
  assert.ok(row && Buffer.isBuffer(row.step_payload), 'step 679 must expose a blob step_payload');

  const fromBytes = Buffer.from(journal.oldText, 'utf8');
  const toBytes = Buffer.from(journal.replacementText, 'utf8');
  assert.ok(row.step_payload.includes(fromBytes), 'the real payload carries the old text');

  const payload = Buffer.from(row.step_payload);
  const rewritten = rewriteProtobufText(payload, fromBytes, toBytes);
  assert.ok(rewritten, 'rewriteProtobufText must accept the real containment replacement');
  assert.ok(parsePb(rewritten), 'the rewritten payload must reparse as protobuf');

  const leaves = [];
  const collect = (buffer) => {
    for (const field of parsePb(buffer) ?? []) {
      if (field.wire !== 2 || !field.sub) continue;
      if (parsePb(field.sub)) collect(field.sub);
      else leaves.push(field.sub.toString('utf8'));
    }
  };
  collect(rewritten);
  leavesEqualReplacement = leaves.filter((leaf) => leaf === journal.replacementText).length;
  assert.equal(leavesEqualReplacement, 2, 'both affected leaves must read back as the replacement text');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

const after = Object.fromEntries(watched.map((file) => [path.relative(cliRoot, file), fileSha(file)]));
assert.deepEqual(after, before, 'the real conversation DB, transcript and journal must be byte-identical after the replay');

process.stdout.write(`${JSON.stringify({
  conversationId: CONVERSATION_ID,
  anchorStepIndex: journal.anchorStepIndex,
  journalState: journal.state,
  oldTextBytes: Buffer.byteLength(journal.oldText),
  replacementTextBytes: Buffer.byteLength(journal.replacementText),
  replacementStartsWithOld: journal.replacementText.startsWith(journal.oldText),
  payloadBytes: row.step_payload.length,
  payloadSha256: sha256(Buffer.from(row.step_payload)),
  rewrittenSha256: sha256(rewriteProtobufText(Buffer.from(row.step_payload), Buffer.from(journal.oldText, 'utf8'), Buffer.from(journal.replacementText, 'utf8'))),
  leavesEqualReplacement,
  reparses: true,
  beforeSha256: before,
  afterSha256: after,
  byteIdentical: true,
  writerEntryPointsCalled: false,
}, null, 2)}\n`);
