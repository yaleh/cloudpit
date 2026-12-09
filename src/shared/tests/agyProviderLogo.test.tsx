import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cleanup, render, within } from '@testing-library/react';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, test } from 'vitest';

import { LLMProviderLogo } from '@/shared/ui';
import AgyLogo from '@/shared/ui/logos/AgyLogo';

/**
 * The Antigravity provider mark.
 *
 * The task replaces a hand-drawn circle-plus-"A" with the official Google
 * Antigravity product icon, delivered as a repository-local image asset. The
 * readings below are taken from the shipped artefacts — the asset file on disk,
 * the evidence JSON that records where it came from, and the component the
 * shared `LLMProviderLogo` resolves to — not from a local copy of any of them.
 * A criterion that re-declared the mark would stay green with the product
 * reverted, which is the failure mode this file exists to catch.
 *
 * Nothing here is mocked: `LLMProviderLogo` resolves `agy` through the shipped
 * `PROVIDER_LOGOS` table, so the negative control for the other providers and
 * the positive control for the official asset both ride the real registry.
 */

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../..');
const EVIDENCE_PATH = path.join(REPO_ROOT, 'docs/evidence/gap-agy-provider-official-logo.json');
const OFFICIAL_ASSET_PATH = 'src/shared/ui/logos/antigravity-official.svg';
const OFFICIAL_ASSET_ABSOLUTE = path.join(REPO_ROOT, OFFICIAL_ASSET_PATH);
const PRESS_PAGE = 'https://antigravity.google/press/';
const ASSET_URL =
  'https://antigravity.google/assets/image/brand/antigravity-icon__full-color.svg';

type EvidenceAsset = {
  assetPath: string;
  kind: string;
  sha256: string;
  intrinsic: { width: number; height: number; viewBox: string };
  provenance: {
    pressPage: string;
    assetUrl: string;
    retrievedAt: string;
    independentGraphic: boolean;
  };
};

type Evidence = { asset: EvidenceAsset };

const readEvidence = (): Evidence =>
  JSON.parse(fs.readFileSync(EVIDENCE_PATH, 'utf8')) as Evidence;

const readAssetBytes = (): Buffer => fs.readFileSync(OFFICIAL_ASSET_ABSOLUTE);

const sha256 = (bytes: Buffer | string): string =>
  createHash('sha256').update(bytes).digest('hex');

const markFor = (provider: string): string =>
  renderToStaticMarkup(React.createElement(LLMProviderLogo, { provider }));

/**
 * Markup hashes captured from `LLMProviderLogo` at the task's base commit,
 * BEFORE `AgyLogo` was touched (recorded in the evidence JSON as
 * `verification.baseCommit`). Every provider except `agy` must keep rendering
 * exactly this markup; the criterion exists because a logo swap is one edit in a
 * shared registry away from changing a neighbour's identity.
 */
const PRE_CHANGE_BASELINE: Record<string, { chars: number; sha256: string }> = {
  claude: { chars: 2381, sha256: 'b5f7b17623f26a18b980eed9d7571dfc0bc6e63e70c84ad0eb6e4066034c4896' },
  cursor: { chars: 552, sha256: '3ba6f8c5bd9a37bfd593750c6a97079125079a8dc5a4fba24bcd75542576227b' },
  codex: { chars: 2634, sha256: '06823caaedb6ecb06f180220acd1afd603387fccc6dc1d06c55e29a494f8479e' },
  opencode: { chars: 387, sha256: '1949bd2c31b279878a90ad417c55e16dc95d1edd22be872525acdd2b2aa44c91' },
};

/** The pre-change hand-drawn mark, kept as an isolated negative-control fixture. */
const OLD_HAND_DRAWN_MARKUP = [
  '<svg viewBox="0 0 24 24" role="img" aria-label="Antigravity" class="w-5 h-5"',
  ' fill="none" stroke="currentColor" stroke-width="1.6"',
  ' stroke-linecap="round" stroke-linejoin="round"',
  ' xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="12" r="9"></circle>',
  '<path d="M8.5 15.5 12 7l3.5 8.5"></path><path d="M9.9 13h4.2"></path>',
  '<circle cx="17.5" cy="6.5" r="1.3" fill="currentColor" stroke="none"></circle></svg>',
].join('');

/**
 * The official-asset predicate. It is a named function so the negative control
 * can feed it the old hand-drawn markup and require a throw: the criterion is
 * "the shipped mark is the official asset", and a predicate that cannot fail is
 * no evidence at all.
 */
const assertOfficialAgyMarkup = (markup: string): void => {
  assert.match(markup, /<img\b/, 'the agy mark is an image element');
  assert.match(markup, /antigravity-official\.svg/, 'the mark loads the local official asset');
  assert.match(markup, /alt="Antigravity"/, 'the accessible name is Antigravity');
  assert.doesNotMatch(markup, /<circle\b/, 'no hand-drawn circle remains');
  assert.doesNotMatch(markup, /currentColor/, 'the mark is not a currentColor stand-in');
};

afterEach(() => {
  cleanup();
});

test('AC1: the shipped asset is the official SVG, matching the evidence record', () => {
  const evidence = readEvidence();
  const asset = evidence.asset;

  assert.equal(asset.assetPath, OFFICIAL_ASSET_PATH, 'evidence names the shipped asset');
  assert.equal(asset.kind, 'svg', 'the selected branch is the official SVG');

  const bytes = readAssetBytes();
  const text = bytes.toString('utf8');
  assert.ok(bytes.length > 0, 'the asset is not empty');
  assert.match(text, /^<svg\b/, 'the asset is a real SVG document');
  assert.match(text, /<\/svg>\s*$/, 'the SVG document is closed');
  assert.equal(sha256(bytes), asset.sha256, 'evidence sha256 matches the shipped bytes');

  const attr = (name: string): string | undefined =>
    text.match(new RegExp(`\\b${name}="([^"]+)"`))?.[1];
  assert.equal(attr('viewBox'), asset.intrinsic.viewBox, 'evidence viewBox matches the file');
  assert.equal(Number(attr('width')), asset.intrinsic.width, 'evidence width matches the file');
  assert.equal(Number(attr('height')), asset.intrinsic.height, 'evidence height matches the file');

  assert.equal(asset.provenance.pressPage, PRESS_PAGE, 'the official press page is recorded');
  assert.equal(asset.provenance.assetUrl, ASSET_URL, 'the exact asset URL is recorded');
  assert.match(asset.provenance.retrievedAt, /^\d{4}-\d{2}-\d{2}$/, 'the retrieval date is recorded');
  assert.equal(asset.provenance.independentGraphic, true, 'the asset is the standalone icon');

  // The icon is self-contained: no scripts, no remote references, no embedded
  // raster, no wordmark text. Only the SVG namespace URI is an absolute URL.
  assert.doesNotMatch(text, /<script\b/i, 'no script in the asset');
  assert.doesNotMatch(text, /<image\b/i, 'no raster image embedded in the asset');
  assert.doesNotMatch(text, /<text\b/i, 'the asset is the icon, not a wordmark');
  assert.doesNotMatch(
    text,
    /<\w+[^>]*\b(?:href|src)\s*=\s*["'](?:https?:)?\/\//i,
    'no external/remote reference (only the xmlns namespace URI may be absolute)',
  );
  assert.match(text, /#[0-9A-Fa-f]{6}/, 'the official colours are present in the artwork');
  assert.doesNotMatch(text, /currentColor/, 'the official artwork is not a currentColor stand-in');
  assert.doesNotMatch(
    text,
    /<(?:feColorMatrix|feComponentTransfer)\b|invert\(|brightness\(|hue-rotate/i,
    'no recolouring filter primitive',
  );
});

test('AC2: agy resolves to the official asset through the shared entry', () => {
  const viaShared = markFor('agy');
  const viaComponent = renderToStaticMarkup(React.createElement(AgyLogo));

  assertOfficialAgyMarkup(viaShared);
  assert.equal(viaShared, viaComponent, 'the shared entry renders the direct component unchanged');

  // The mark is an image that actually points at the shipped file, not merely
  // an <img> tag with an unrelated source.
  const src = viaShared.match(/src="([^"]+)"/)?.[1] ?? '';
  assert.ok(src.length > 0, 'the image carries a src');
  assert.match(src, /antigravity-official\.svg/, 'the src is the shipped asset');

  // Negative control: the same predicate must reject the old hand-drawn mark,
  // so a reverted implementation cannot pass this criterion.
  assert.throws(
    () => assertOfficialAgyMarkup(OLD_HAND_DRAWN_MARKUP),
    'the official-asset predicate fails on the old hand-drawn fixture',
  );

});

test('AC2: every non-agy provider keeps its pre-change markup', () => {
  for (const [provider, baseline] of Object.entries(PRE_CHANGE_BASELINE)) {
    const markup = markFor(provider);
    assert.equal(
      markup.length,
      baseline.chars,
      `${provider}: rendered markup changed length after the agy swap`,
    );
    assert.equal(
      sha256(markup),
      baseline.sha256,
      `${provider}: rendered markup differs from the pre-change baseline`,
    );
  }

  // debug and unknown ids fall through to the same branches as before: the
  // debug agent keeps its beaker, an unrecognised id keeps Claude's mark.
  const debugMarkup = markFor('debug');
  assert.match(debugMarkup, /aria-label="Debug Agent"/);
  assert.doesNotMatch(debugMarkup, /antigravity-official\.svg/);

  const unknownMarkup = markFor('__unknown__');
  assert.match(unknownMarkup, /aria-label="Claude"/);
  assert.doesNotMatch(unknownMarkup, /antigravity-official\.svg/);
});

test('AC3: sizes pass through, contain is enforced, one Antigravity img role', () => {
  const componentSource = fs.readFileSync(
    path.join(REPO_ROOT, 'src/shared/ui/logos/AgyLogo.tsx'),
    'utf8',
  );

  // The implementation is a real asset reference, not a recolouring CSS filter
  // or a re-drawn currentColor substitute.
  assert.match(componentSource, /antigravity-official\.svg/);
  assert.doesNotMatch(
    componentSource,
    /currentColor|filter\s*:|invert\(|brightness\(|hue-rotate|grayscale|sepia/,
    'the implementation applies no colour-altering filter / currentColor stand-in',
  );
  assert.doesNotMatch(componentSource, /<svg\b|<circle\b/, 'no hand-drawn shapes remain');

  const defaultRender = render(React.createElement(AgyLogo));
  const defaultImage = within(defaultRender.container).getByRole('img', { name: 'Antigravity' });
  assert.ok(defaultImage instanceof HTMLImageElement);
  assert.match(defaultImage.className, /\bw-5 h-5\b/, 'default size class is preserved');
  assert.match(defaultImage.className, /\bobject-contain\b/, 'contain is enforced');
  assert.equal(
    defaultRender.container.querySelectorAll('[role="img"]').length,
    1,
    'exactly one img role, named once',
  );
  defaultRender.unmount();

  const sizes: ReadonlyArray<readonly [string, string]> = [
    ['12px', 'h-3 w-3'],
    ['14px', 'h-3.5 w-3.5'],
    ['16px', 'h-4 w-4'],
    ['20px', 'h-5 w-5'],
    ['24px', 'h-6 w-6'],
  ];
  for (const [label, className] of sizes) {
    const rendered = render(React.createElement(AgyLogo, { className }));
    const image = within(rendered.container).getByRole('img', { name: 'Antigravity' });
    const sizePattern = new RegExp(`\\b${className.replace(/ /g, '\\s+')}\\b`);
    assert.match(image.className, sizePattern);
    assert.match(image.className, /\bobject-contain\b/);
    assert.equal(image.getAttribute('aria-describedby'), null);
    assert.equal(
      within(rendered.container).getAllByRole('img', { name: 'Antigravity' }).length,
      1,
      `${label}: exactly one accessible Antigravity image`,
    );
    rendered.unmount();
  }
});
