import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  DEPENDABOT_FILE,
  EXPECTED_DESCRIPTION,
  EXPECTED_HOMEPAGE,
  EXPECTED_TOPICS,
  SECURITY_FILE,
  SOCIAL_PREVIEW_FILE,
  checkLiveMetadata,
  checkLocalMetadata,
  readPngSize,
} from './github-repo-metadata-check.mjs';

const SECURITY_TEXT = `# Security Policy

## Supported Versions

Cloudpit 3.x receives security fixes.

## Reporting a Vulnerability

Use GitHub Private Vulnerability Reporting. Do not open a public issue, and never paste a
secret, token or transcript into a report.
`;

const DEPENDABOT_TEXT = `version: 2
updates:
  - package-ecosystem: "npm"
    directory: "/"
    schedule:
      interval: "weekly"
  - package-ecosystem: "github-actions"
    directory: "/"
    schedule:
      interval: "weekly"
`;

/** A minimal PNG carrying only the signature and the IHDR dimensions the checker reads. */
/** @param {number} width @param {number} height @returns {Buffer} */
function pngBytes(width, height) {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes[24] = 8;
  bytes[25] = 6;
  return bytes;
}

/** @param {import('node:test').TestContext} t @param {{ security?: string | null, dependabot?: string | null, preview?: Buffer | null }} [overrides] */
function fixture(t, overrides = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'github-repo-metadata-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {
    [SECURITY_FILE]: overrides.security === null ? null : (overrides.security ?? SECURITY_TEXT),
    [DEPENDABOT_FILE]: overrides.dependabot === null ? null : (overrides.dependabot ?? DEPENDABOT_TEXT),
    [SOCIAL_PREVIEW_FILE]: overrides.preview === null ? null : (overrides.preview ?? pngBytes(1280, 640)),
  };
  for (const [relative, contents] of Object.entries(files)) {
    if (contents === null) continue;
    const absolute = path.join(root, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, contents);
  }
  return root;
}

/** @param {{ description?: string, homepage?: string, topics?: string[], alertsStatus?: number }} input @returns {(args: string[]) => { status: number, stdout: string, stderr: string }} */
function repoPayload({ description = EXPECTED_DESCRIPTION, homepage = EXPECTED_HOMEPAGE, topics = EXPECTED_TOPICS, alertsStatus = 204 } = {}) {
  const payload = { description, homepage, topics };
  return (args) => {
    if (args[0] === 'api' && args[1] === '-i') {
      return { status: alertsStatus === 204 ? 0 : 1, stdout: `HTTP/2.0 ${alertsStatus} ${alertsStatus === 204 ? 'No Content' : 'Not Found'}\n`, stderr: '' };
    }
    return { status: 0, stdout: JSON.stringify(payload), stderr: '' };
  };
}

test('local metadata: the shipping-shaped fixture passes with the exact readings line', (t) => {
  const result = checkLocalMetadata(fixture(t));
  assert.equal(result.ok, true, result.findings.join('\n'));
  assert.deepEqual(result.findings, []);
  assert.equal(result.line, 'security_md=true dependabot_ecosystems=2 social_preview=1280x640');
  assert.deepEqual(result.readings, { security_md: true, dependabot_ecosystems: 2, social_preview: '1280x640' });
});

test('false form: a missing SECURITY.md reds the security arm only', (t) => {
  const result = checkLocalMetadata(fixture(t, { security: null }));
  assert.equal(result.ok, false);
  assert.ok(result.findings.includes(`security-md-missing-file: ${SECURITY_FILE}`), result.findings.join('\n'));
  assert.equal(result.readings.security_md, false);
  assert.equal(result.readings.dependabot_ecosystems, 2);
});

test('false form: a SECURITY.md without the reporting policy reds by phrase', (t) => {
  const result = checkLocalMetadata(fixture(t, { security: '# Security Policy\n\n3.x only.\n' }));
  assert.equal(result.ok, false);
  assert.ok(result.findings.includes('security-md-missing-phrase: private-vulnerability-reporting'), result.findings.join('\n'));
  assert.ok(result.findings.includes('security-md-missing-phrase: no-public-issue'), result.findings.join('\n'));
});

test('false form: Dependabot without github-actions reds that ecosystem', (t) => {
  const dependabot = DEPENDABOT_TEXT.replace(/  - package-ecosystem: "github-actions"[\s\S]*$/, '');
  const result = checkLocalMetadata(fixture(t, { dependabot }));
  assert.equal(result.ok, false);
  assert.ok(result.findings.includes('dependabot-missing-ecosystem: github-actions'), result.findings.join('\n'));
  assert.equal(result.readings.dependabot_ecosystems, 1);
});

test('false form: a wrong-sized social preview reds the dimension arm', (t) => {
  const result = checkLocalMetadata(fixture(t, { preview: pngBytes(1200, 630) }));
  assert.equal(result.ok, false);
  assert.ok(result.findings.includes('social-preview-dimensions: 1200x630, expected 1280x640'), result.findings.join('\n'));
  assert.equal(result.readings.social_preview, '1200x630');
});

test('false form: a non-PNG preview is not accepted as a social card', (t) => {
  const result = checkLocalMetadata(fixture(t, { preview: Buffer.from('this is a png, trust me') }));
  assert.equal(result.ok, false);
  assert.ok(result.findings.includes(`social-preview-missing-or-not-png: ${SOCIAL_PREVIEW_FILE}`), result.findings.join('\n'));
  assert.equal(readPngSize(Buffer.from('not a png')), null);
});

test('live metadata: the expected About panel and 204 alerts pass', () => {
  const result = checkLiveMetadata('yaleh/cloudpit', repoPayload());
  assert.equal(result.ok, true, result.findings.join('\n'));
  assert.ok(result.readings);
  assert.equal(result.line, 'description=exact homepage=exact topics=18 vulnerability_alerts=enabled');
  assert.deepEqual(result.readings, { description: 'exact', homepage: 'exact', topics: 18, vulnerability_alerts: 'enabled' });
});

test('false form: the upstream description reds the description arm', () => {
  const result = checkLiveMetadata(
    'yaleh/cloudpit',
    repoPayload({ description: 'Use Claude Code, OpenCode, Cursor CLI, and Codex on mobile and web with CloudCLI.' }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.readings);
  assert.ok(result.findings.includes('description-mismatch'), result.findings.join('\n'));
  assert.equal(result.readings.description, 'mismatch');
  assert.equal(result.readings.homepage, 'exact');
});

test('false form: the upstream homepage and a legacy topic red their arms', () => {
  const result = checkLiveMetadata(
    'yaleh/cloudpit',
    repoPayload({ homepage: 'https://cloudcli.ai', topics: [...EXPECTED_TOPICS.slice(0, 17), 'cloudcli'] }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.readings);
  assert.ok(result.findings.includes('homepage-mismatch'), result.findings.join('\n'));
  assert.ok(result.findings.includes('topic-missing: agpl'), result.findings.join('\n'));
  assert.ok(result.findings.includes('topic-legacy: cloudcli'), result.findings.join('\n'));
  assert.equal(result.readings.topics, 17);
  assert.equal(result.readings.homepage, 'mismatch');
});

test('false form: 404 vulnerability alerts red the alerts arm', () => {
  const result = checkLiveMetadata('yaleh/cloudpit', repoPayload({ alertsStatus: 404 }));
  assert.equal(result.ok, false);
  assert.ok(result.readings);
  assert.ok(result.findings.includes('vulnerability-alerts-not-enabled: HTTP 404'), result.findings.join('\n'));
  assert.equal(result.readings.vulnerability_alerts, 'disabled');
});

test('false form: an unreadable repo document is a finding, not a pass', () => {
  const runGh = () => ({ status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' });
  const result = checkLiveMetadata('yaleh/cloudpit', runGh);
  assert.equal(result.ok, false);
  assert.ok(result.findings.some((finding) => finding.startsWith('gh-unavailable:') || finding === 'repo-read-unparseable: repos/yaleh/cloudpit'), result.findings.join('\n'));
});
