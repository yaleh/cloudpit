/**
 * Criterion file for the shared Pitlane hub-address model
 * (gap-remote-access-hub-url-config).
 *
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/cloud/tests/hub-url.test.ts
 *
 * One origin, one contract: `<origin>/api/connector`. The normalizer accepts an
 * origin or the full base, tolerates one trailing slash, permits plain `http:`
 * only on loopback, and REJECTS every other path instead of rewriting it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PitlaneHubUrlError,
  normalizePitlaneHubUrl,
  tryNormalizePitlaneHubUrl,
} from '../hub-url.js';
import { resolveHubBaseUrl } from '../../cli/index.js';

test('an origin becomes the canonical /api/connector base', () => {
  assert.deepEqual(normalizePitlaneHubUrl('https://dev.cloudpit.dev'), {
    hubUrl: 'https://dev.cloudpit.dev/api/connector',
    hubOrigin: 'https://dev.cloudpit.dev',
  });
  assert.equal(
    normalizePitlaneHubUrl('https://dev.cloudpit.dev/').hubUrl,
    'https://dev.cloudpit.dev/api/connector',
    'one trailing slash is normalized',
  );
  assert.equal(
    normalizePitlaneHubUrl('https://dev.cloudpit.dev/api/connector').hubUrl,
    'https://dev.cloudpit.dev/api/connector',
    'the full base is accepted unchanged',
  );
  assert.equal(
    normalizePitlaneHubUrl('https://dev.cloudpit.dev/api/connector/').hubUrl,
    'https://dev.cloudpit.dev/api/connector',
    'a trailing slash on the full base is normalized',
  );
  assert.equal(
    normalizePitlaneHubUrl('https://hub.cloudpit.dev:8443').hubUrl,
    'https://hub.cloudpit.dev:8443/api/connector',
    'an explicit https port is preserved in the origin',
  );
});

test('plain http is accepted only on a loopback host', () => {
  for (const origin of ['http://127.0.0.1:8788', 'http://localhost:8788', 'http://[::1]:8788']) {
    assert.equal(
      normalizePitlaneHubUrl(`${origin}`).hubUrl,
      `${origin}/api/connector`,
      `${origin} is a local Pitlane dev origin`,
    );
  }
  assert.equal(
    normalizePitlaneHubUrl('http://127.0.0.1:8788/api/connector').hubOrigin,
    'http://127.0.0.1:8788',
  );
  assert.throws(
    () => normalizePitlaneHubUrl('http://dev.cloudpit.dev'),
    PitlaneHubUrlError,
    'plain http is refused for a non-loopback host',
  );
});

test('an arbitrary connector path is rejected, never rewritten', () => {
  for (const raw of [
    'https://dev.cloudpit.dev/api/conector',
    'https://dev.cloudpit.dev/api',
    'https://dev.cloudpit.dev/connector',
  ]) {
    assert.throws(() => normalizePitlaneHubUrl(raw), PitlaneHubUrlError, raw);
  }
});

test('ftp, userinfo, query, hash, whitespace and overlong values are rejected', () => {
  assert.throws(() => normalizePitlaneHubUrl('ftp://dev.cloudpit.dev'), PitlaneHubUrlError);
  assert.throws(() => normalizePitlaneHubUrl('file:///tmp/hub'), PitlaneHubUrlError);
  assert.throws(() => normalizePitlaneHubUrl('https://user:secret@dev.cloudpit.dev'), PitlaneHubUrlError);
  assert.throws(() => normalizePitlaneHubUrl('https://user@dev.cloudpit.dev'), PitlaneHubUrlError);
  assert.throws(() => normalizePitlaneHubUrl('https://dev.cloudpit.dev?token=1'), PitlaneHubUrlError);
  assert.throws(() => normalizePitlaneHubUrl('https://dev.cloudpit.dev#frag'), PitlaneHubUrlError);
  assert.throws(() => normalizePitlaneHubUrl('https://dev.cloudpit.dev /api/connector'), PitlaneHubUrlError);
  assert.throws(() => normalizePitlaneHubUrl('not a url'), PitlaneHubUrlError);
  assert.throws(() => normalizePitlaneHubUrl(''), PitlaneHubUrlError);
  assert.throws(() => normalizePitlaneHubUrl('   '), PitlaneHubUrlError);
  assert.throws(
    () => normalizePitlaneHubUrl(`https://dev.cloudpit.dev/${'a'.repeat(2048)}`),
    PitlaneHubUrlError,
    'an overlong URL is refused',
  );
});

test('the non-throwing wrapper records the problem and returns null', () => {
  const problems: string[] = [];
  assert.equal(tryNormalizePitlaneHubUrl('https://dev.cloudpit.dev/api/nope', problems), null);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /api\/connector/);

  const clean: string[] = [];
  assert.deepEqual(tryNormalizePitlaneHubUrl('https://dev.cloudpit.dev', clean), {
    hubUrl: 'https://dev.cloudpit.dev/api/connector',
    hubOrigin: 'https://dev.cloudpit.dev',
  });
  assert.deepEqual(clean, []);
});

test('the CLI re-export reads the same model', () => {
  assert.equal(resolveHubBaseUrl('https://dev.cloudpit.dev'), 'https://dev.cloudpit.dev/api/connector');
  assert.equal(resolveHubBaseUrl('https://dev.cloudpit.dev/'), 'https://dev.cloudpit.dev/api/connector');
  assert.equal(
    resolveHubBaseUrl('https://dev.cloudpit.dev/api/connector'),
    normalizePitlaneHubUrl('https://dev.cloudpit.dev/api/connector').hubUrl,
  );
  assert.throws(() => resolveHubBaseUrl('https://dev.cloudpit.dev/api/nope'), /api\/connector/);
});
