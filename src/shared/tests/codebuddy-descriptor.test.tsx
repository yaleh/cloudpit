/**
 * codebuddy — the frontend provider surface.
 *
 * Three statements this criterion pins, all through the shipped exports the
 * app itself renders (no local copies):
 *
 *   1. the descriptor row exists, resolves by id, and names the provider;
 *   2. the shared logo table resolves codebuddy to a mark with the CodeBuddy
 *      accessible name;
 *   3. the model library draws NO custom-model form for a provider whose
 *      descriptor says `supportsCustomModels:false` — with a positive control
 *      (claude, `true`) in the same harness, so the assertion cannot pass by
 *      the form never rendering at all.
 *
 * The logo half of the criterion (AC1/AC2/AC3/AC6 of
 * `gap-codebuddy-official-logo`) rides the same file: the shipped mark is the
 * vendor's official `vendor/assets/icon.png` copied into the repository, and the
 * readings below are the asset bytes, the evidence record, and the component
 * `LLMProviderLogo` actually resolves to — never a local copy of the mark. The
 * named predicates are also fed the pre-change hand-drawn markup and a mutated
 * filtering stand-in, so a revert cannot keep the criteria green.
 *
 * The locale key enumeration lives in the server criterion
 * (`server/modules/providers/tests/codebuddy-frontend.test.ts`), which reads
 * all 12 packs without needing the client transform.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cleanup, render, within } from '@testing-library/react';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, test, vi } from 'vitest';

import { ModelLibraryPanel } from '@/modules/model-library';
import { PROVIDER_DESCRIPTORS, PROVIDER_ORDER, resolveProviderDescriptor } from '@/shared/constants';
import { LLMProviderLogo } from '@/shared/ui';
import CodebuddyLogo from '@/shared/ui/logos/CodebuddyLogo';
import { resolveProviderLogo } from '@/shared/ui/logos/providerLogos';
import type {
  LLMProvider,
  ProviderModelActions,
  ProviderModelsDefinition,
} from '@/shared/types';

vi.mock('react-i18next', async (importOriginal) => {
  const [enCommon, enSettings, enChat] = await Promise.all([
    import('@/modules/i18n/locales/en/common.json'),
    import('@/modules/i18n/locales/en/settings.json'),
    import('@/modules/i18n/locales/en/chat.json'),
  ]);
  const tables: Record<string, unknown> = {
    common: enCommon.default,
    settings: enSettings.default,
    chat: enChat.default,
  };
  const resolve = (namespace: string, key: string, options?: Record<string, unknown>): string => {
    const [head, ...rest] = key.split(':');
    const scoped = rest.length > 0 ? head : namespace;
    const path = (rest.length > 0 ? rest.join(':') : key).split('.');
    let value: unknown = tables[scoped];
    for (const segment of path) {
      value = (value as Record<string, unknown> | undefined)?.[segment];
    }
    return typeof value === 'string'
      ? value.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? ''))
      : key;
  };
  return {
    ...(await importOriginal() as object),
    useTranslation: (namespace = 'common') => ({
      t: (key: string, options?: Record<string, unknown>) => resolve(namespace, key, options),
    }),
  };
});

const CATALOG: ProviderModelsDefinition = {
  OPTIONS: [
    { value: 'hy4std', label: 'Hy4', isCustom: false },
    { value: 'glm-5.4', label: 'GLM-5.4', isCustom: false },
  ],
  DEFAULT: 'hy4std',
};

const actions = {
  create: vi.fn(async () => {}),
  duplicate: vi.fn(async () => {}),
  update: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
} as unknown as ProviderModelActions;

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../..');
const EVIDENCE_PATH = path.join(REPO_ROOT, 'docs/evidence/gap-codebuddy-official-logo.json');
const COMPONENT_PATH = path.join(REPO_ROOT, 'src/shared/ui/logos/CodebuddyLogo.tsx');
const OFFICIAL_ASSET_PATH = 'src/shared/ui/logos/codebuddy-official.png';
const OFFICIAL_ASSET_ABSOLUTE = path.join(REPO_ROOT, OFFICIAL_ASSET_PATH);
const SOURCE_PACKAGE = '@tencent-ai/codebuddy-code';
const SOURCE_PACKAGE_VERSION = '2.190.0';
const SOURCE_PATH = 'vendor/assets/icon.png';

type LogoEvidence = {
  asset: {
    assetPath: string;
    kind: string;
    sha256: string;
    bytes: number;
    intrinsic: { width: number; height: number };
    provenance: {
      retrievedAt: string;
      selectedBranch: string;
      sourcePackage: string;
      sourcePackageVersion: string;
      sourcePath: string;
      brandCentreAssetUrl: string;
      fallbackReason: string;
    };
  };
};

const readEvidence = (): LogoEvidence =>
  JSON.parse(fs.readFileSync(EVIDENCE_PATH, 'utf8')) as LogoEvidence;

const sha256 = (bytes: Buffer | string): string =>
  createHash('sha256').update(bytes).digest('hex');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * A PNG asset is "real and unfiltered" when it carries the PNG signature, a
 * usable 24-bit IHDR dimensions pair, and non-zero bytes. Named so the negative
 * control can feed the pre-change hand-drawn SVG source and require a throw.
 */
const assertPngAsset = (
  bytes: Buffer,
): { width: number; height: number; sha256: string } => {
  assert.ok(bytes.length > 0, 'the asset is not empty');
  assert.ok(
    bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE),
    'the asset starts with the PNG signature',
  );
  assert.equal(bytes.toString('latin1', 12, 16), 'IHDR', 'the first PNG chunk is IHDR');
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  assert.ok(width > 0 && height > 0, 'the PNG declares non-zero intrinsic dimensions');
  return { width, height, sha256: sha256(bytes) };
};

/**
 * The official-mark predicate. It is a named function so the negative control
 * can feed it the pre-change hand-drawn markup and require a throw: a predicate
 * that cannot fail is no evidence at all.
 */
const assertOfficialCodebuddyMarkup = (markup: string): void => {
  assert.match(markup, /<img\b/, 'the codebuddy mark is an image element');
  assert.match(markup, /codebuddy-official\.png/, 'the mark loads the local official asset');
  assert.match(markup, /alt="CodeBuddy"/, 'the accessible name is CodeBuddy');
  assert.match(markup, /aria-label="CodeBuddy"/, 'the accessible name is explicit');
  assert.match(markup, /object-contain/, 'the mark is letterboxed, not stretched');
  assert.doesNotMatch(markup, /<rect\b/, 'no hand-drawn tile remains');
  assert.doesNotMatch(markup, /M7\.2 8\.4/, 'no hand-drawn caret path remains');
  assert.doesNotMatch(markup, /currentColor/, 'the mark is not a currentColor stand-in');
  assert.doesNotMatch(markup, /fill-foreground|stroke-background/, 'no recolouring class remains');
  assert.doesNotMatch(markup, /filter|invert\(|brightness\(/i, 'the artwork is not filtered');
};

/**
 * The implementation-source predicate: the shipped component must reference the
 * asset, must not carry the old recolouring classes / hand-drawn shapes, and must
 * not apply a CSS colour filter. The negative control feeds a one-line mutation.
 */
const assertUnrecolouredSource = (source: string): void => {
  assert.match(source, /codebuddy-official\.png/, 'the component imports the official asset');
  assert.doesNotMatch(source, /fill-foreground|stroke-background|currentColor/);
  assert.doesNotMatch(
    source,
    /filter\s*:|invert\(|brightness\(|hue-rotate|grayscale|sepia/,
    'the implementation applies no colour-altering filter / currentColor stand-in',
  );
  assert.doesNotMatch(source, /<svg\b|<rect\b|<path\b/, 'no hand-drawn shapes remain');
};

/**
 * Markup hashes captured from `LLMProviderLogo` at the task's base commit
 * (`05de616d2`, recorded in the evidence JSON as `verification.baseCommit`),
 * BEFORE `CodebuddyLogo` was touched. Every provider except codebuddy must keep
 * rendering exactly this markup; a logo swap is one edit in a shared registry
 * away from changing a neighbour's identity.
 */
const PRE_CHANGE_BASELINE: Record<string, { chars: number; sha256: string }> = {
  claude: { chars: 2381, sha256: 'b5f7b17623f26a18b980eed9d7571dfc0bc6e63e70c84ad0eb6e4066034c4896' },
  codex: { chars: 2634, sha256: '06823caaedb6ecb06f180220acd1afd603387fccc6dc1d06c55e29a494f8479e' },
  cursor: { chars: 552, sha256: '3ba6f8c5bd9a37bfd593750c6a97079125079a8dc5a4fba24bcd75542576227b' },
  opencode: { chars: 387, sha256: '1949bd2c31b279878a90ad417c55e16dc95d1edd22be872525acdd2b2aa44c91' },
  agy: { chars: 161, sha256: '06de085a4a58924c1625c36ce3c8dbabeba9026b043010d27bb9a40bfe990eda' },
  dsh: { chars: 438, sha256: 'eade0633992171cff76d10eeda2db58e7b9f21a139c426ca49f8675f02dc6cbd' },
};

/** The pre-change hand-drawn mark, rendered at the base commit and kept as an isolated fixture. */
const OLD_HAND_DRAWN_MARKUP =
  '<svg viewBox="0 0 24 24" role="img" aria-label="CodeBuddy" class="w-5 h-5" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="2.5" y="2.5" width="19" height="19" rx="4" class="fill-foreground"></rect><path d="M7.2 8.4 10.8 12l-3.6 3.6M12.6 15.6h4.2" class="stroke-background" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"></path></svg>';

/** A one-line mutation of the shipped component that reintroduces recolouring. */
const FILTER_MUTATION_SOURCE = [
  "import url from '@/shared/ui/logos/codebuddy-official.png';",
  'const Mutated = ({ className = "w-5 h-5" }) => (',
  '  <img src={url} alt="CodeBuddy" role="img" aria-label="CodeBuddy"',
  '    className="object-contain fill-foreground" style={{ filter: "invert(1)" }} />',
  ');',
].join('\n');

const markFor = (provider: string): string =>
  renderToStaticMarkup(React.createElement(LLMProviderLogo, { provider }));

afterEach(() => {
  cleanup();
});

test('(a) PROVIDER_ORDER and the descriptor table carry codebuddy', () => {
  assert.deepEqual([...PROVIDER_ORDER], ['claude', 'codex', 'cursor', 'opencode', 'codebuddy', 'agy', 'dsh']);

  const descriptor = PROVIDER_DESCRIPTORS.codebuddy;
  assert.equal(descriptor.displayName, 'CodeBuddy');
  assert.equal(descriptor.messageLabelKey, 'messageTypes.codebuddy');
  assert.equal(descriptor.residentUiPolicy.shell, 'closed');
  assert.equal(descriptor.residentUiPolicy.notice, 'shown');
  assert.equal(descriptor.supportsCustomModels, false);
  // The dedicated panel manages CodeBuddy's own user-level models.json; the generic
  // library still draws no custom-model form (`supportsCustomModels` above).
  assert.equal(descriptor.modelConfigKind, 'codebuddy-models');

  assert.equal(resolveProviderDescriptor('codebuddy'), descriptor, 'one row, no second copy');
  assert.equal(resolveProviderDescriptor('__unknown__'), undefined);
});

test('(a2) every ordered provider resolves to one descriptor row, and the models-panel seam is data', () => {
  // Parameterized over the table the app actually renders: a provider added later
  // is covered by this loop, not by a bespoke sibling assertion. The models panel
  // is chosen from `modelConfigKind`, so this pins the field's closed vocabulary
  // and that exactly ONE provider claims the CodeBuddy-owned models panel.
  const KINDS: ReadonlyArray<string> = ['env', 'codex-provider', 'codebuddy-models', 'none'];
  for (const id of PROVIDER_ORDER) {
    const descriptor = PROVIDER_DESCRIPTORS[id];
    assert.ok(descriptor, `${id}: a descriptor row exists`);
    assert.equal(resolveProviderDescriptor(id), descriptor, `${id}: resolved by id to the same row`);
    assert.equal(typeof descriptor.displayName, 'string');
    assert.ok(descriptor.displayName.length > 0, `${id}: has a display name`);
    assert.ok(
      KINDS.includes(descriptor.modelConfigKind),
      `${id}: modelConfigKind "${descriptor.modelConfigKind}" is one of the declared kinds`,
    );
    assert.equal(typeof descriptor.supportsCustomModels, 'boolean', `${id}: custom-model support is stated`);
  }

  const dedicated = PROVIDER_ORDER.filter(
    (id) => PROVIDER_DESCRIPTORS[id].modelConfigKind === 'codebuddy-models',
  );
  assert.deepEqual(dedicated, ['codebuddy'], 'the provider-owned models.json panel is one descriptor row');
  assert.equal(
    PROVIDER_DESCRIPTORS.codebuddy.supportsCustomModels,
    false,
    'the generic library does not also draw a custom-model form for that provider',
  );
});

test('(b) the shared logo table resolves codebuddy to the official mark', () => {
  assert.ok(resolveProviderLogo('codebuddy'), 'codebuddy must have a logo row');

  const view = render(React.createElement(LLMProviderLogo, { provider: 'codebuddy' }));
  const image = view.getByRole('img', { name: 'CodeBuddy' });
  assert.ok(image instanceof HTMLImageElement, 'the mark is the shipped official image asset');
  assert.match(image.className, /\bobject-contain\b/, 'the image is letterboxed');
  assert.match(image.getAttribute('src') ?? '', /codebuddy-official\.png/);
  assert.equal(view.container.querySelectorAll('[role="img"]').length, 1, 'exactly one named mark');
});

test('(c) no custom-model form is drawn for a provider that declares none', () => {
  const coded = render(
    React.createElement(ModelLibraryPanel, {
      initialProvider: 'codebuddy' as LLMProvider,
      providerModelCatalog: { codebuddy: CATALOG },
      actions,
      hideProviderTabs: true,
    }),
  );

  // The measured runtime catalog is still listed — this is not a blank panel.
  assert.ok(coded.getByText('Hy4'), 'the built-in model from the runtime catalog is listed');
  assert.ok(coded.getByText('GLM-5.4'));
  // …but the form whose submit the server would answer 409 is absent.
  assert.equal(coded.queryByLabelText('Model ID'), null);
  assert.equal(coded.queryByText('Add a custom model'), null);

  cleanup();

  // Positive control: the same harness with a provider that DOES accept custom
  // rows draws the form, so the negative assertion above is not vacuous.
  const claude = render(
    React.createElement(ModelLibraryPanel, {
      initialProvider: 'claude' as LLMProvider,
      providerModelCatalog: { claude: CATALOG },
      actions,
      hideProviderTabs: true,
    }),
  );
  assert.ok(claude.getByLabelText('Model ID'), 'claude renders the custom-model form');
  assert.ok(claude.getByText('Add a custom model'));
});

test('AC1: the shipped codebuddy asset is the recorded official PNG', () => {
  const evidence = readEvidence();
  const asset = evidence.asset;

  assert.equal(asset.assetPath, OFFICIAL_ASSET_PATH, 'evidence names the shipped asset');
  assert.equal(asset.kind, 'png', 'the selected branch is the PNG fallback');
  assert.equal(asset.provenance.selectedBranch, 'png-fallback');
  assert.equal(asset.provenance.sourcePackage, SOURCE_PACKAGE, 'the vendor CLI package is named');
  assert.equal(
    asset.provenance.sourcePackageVersion,
    SOURCE_PACKAGE_VERSION,
    'the vendor CLI version is pinned',
  );
  assert.equal(asset.provenance.sourcePath, SOURCE_PATH, 'the in-package source path is recorded');
  assert.match(
    asset.provenance.brandCentreAssetUrl,
    /codebuddy-icon\.svg/,
    'the unreachable brand-centre URL is recorded as the attempted primary source',
  );
  assert.ok(asset.provenance.fallbackReason.length > 20, 'the fallback reason is recorded');
  assert.match(
    asset.provenance.retrievedAt,
    /^\d{4}-\d{2}-\d{2}$/,
    'the retrieval date is recorded',
  );

  const bytes = fs.readFileSync(OFFICIAL_ASSET_ABSOLUTE);
  const read = assertPngAsset(bytes);
  assert.equal(read.sha256, asset.sha256, 'evidence sha256 matches the shipped bytes');
  assert.equal(read.width, asset.intrinsic.width, 'evidence width matches the PNG IHDR');
  assert.equal(read.height, asset.intrinsic.height, 'evidence height matches the PNG IHDR');
  assert.equal(read.width, 150);
  assert.equal(read.height, 150);
  assert.equal(bytes.length, asset.bytes, 'evidence byte count matches the shipped file');
  assert.equal(
    asset.sha256,
    '3628c1891ff84443439bb1905b81a816367b3e994e9de4ee4a3baeb0bc9ab314',
    'the bytes are the vendor package icon.png, byte-for-byte',
  );

  // Negative control: the asset predicate must reject the pre-change hand-drawn
  // SVG source, so an implementation that ships no official asset cannot pass.
  assert.throws(
    () => assertPngAsset(Buffer.from(OLD_HAND_DRAWN_MARKUP, 'utf8')),
    'the PNG predicate fails on the old hand-drawn SVG fixture',
  );
});

test('AC2: codebuddy resolves to the official asset; other providers are byte-identical', () => {
  const viaShared = markFor('codebuddy');
  const viaComponent = renderToStaticMarkup(React.createElement(CodebuddyLogo));

  assertOfficialCodebuddyMarkup(viaShared);
  assert.equal(viaShared, viaComponent, 'the shared entry renders the direct component unchanged');

  const src = viaShared.match(/src="([^"]+)"/)?.[1] ?? '';
  assert.match(src, /codebuddy-official\.png/, 'the img src is the shipped asset');

  // Negative control: the official-mark predicate rejects the pre-change markup.
  // The fixture hash is pinned so it cannot drift away from the real old render.
  assert.equal(
    sha256(OLD_HAND_DRAWN_MARKUP),
    '516f3abdd2c805b549a25794771ccdf3ac3683341c161d975847461105aabae2',
    'the isolated fixture is the mark the base commit actually rendered',
  );
  assert.throws(
    () => assertOfficialCodebuddyMarkup(OLD_HAND_DRAWN_MARKUP),
    'the official-mark predicate fails on the old hand-drawn fixture',
  );

  for (const [provider, baseline] of Object.entries(PRE_CHANGE_BASELINE)) {
    const markup = markFor(provider);
    assert.equal(
      markup.length,
      baseline.chars,
      `${provider}: rendered markup changed length after the codebuddy swap`,
    );
    assert.equal(
      sha256(markup),
      baseline.sha256,
      `${provider}: rendered markup differs from the pre-change baseline`,
    );
  }

  // debug and unknown ids fall through to the same branches as before.
  const debugMarkup = markFor('debug');
  assert.match(debugMarkup, /aria-label="Debug Agent"/);
  assert.doesNotMatch(debugMarkup, /codebuddy-official\.png/);

  const unknownMarkup = markFor('__unknown__');
  assert.match(unknownMarkup, /aria-label="Claude"/);
  assert.doesNotMatch(unknownMarkup, /codebuddy-official\.png/);
});

test('AC3: sizes pass through, contain is enforced, one CodeBuddy img role', () => {
  const componentSource = fs.readFileSync(COMPONENT_PATH, 'utf8');
  assertUnrecolouredSource(componentSource);

  const defaultRender = render(React.createElement(CodebuddyLogo));
  const defaultImage = within(defaultRender.container).getByRole('img', { name: 'CodeBuddy' });
  assert.ok(defaultImage instanceof HTMLImageElement);
  assert.match(defaultImage.className, /\bw-5 h-5\b/, 'default size class is preserved');
  assert.match(defaultImage.className, /\bobject-contain\b/, 'contain is enforced');
  assert.doesNotMatch(defaultImage.className, /fill-foreground|stroke-background/);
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
    const rendered = render(React.createElement(CodebuddyLogo, { className }));
    const image = within(rendered.container).getByRole('img', { name: 'CodeBuddy' });
    const sizePattern = new RegExp(`\\b${className.replace(/ /g, '\\s+')}\\b`);
    assert.match(image.className, sizePattern, `${label}: caller className passes through`);
    assert.match(image.className, /\bobject-contain\b/, `${label}: contain is enforced`);
    assert.equal(image.getAttribute('aria-describedby'), null);
    assert.equal(image.getAttribute('aria-label'), 'CodeBuddy');
    assert.equal(
      within(rendered.container).getAllByRole('img', { name: 'CodeBuddy' }).length,
      1,
      `${label}: exactly one accessible CodeBuddy image`,
    );
    rendered.unmount();
  }
});

test('AC6: the mutation fixtures that must redden the predicates do redden them', () => {
  // Reverting to the old tile + caret glyph must fail AC1 (no PNG asset) and
  // AC2 (not the official mark).
  assert.throws(() => assertPngAsset(Buffer.from(OLD_HAND_DRAWN_MARKUP, 'utf8')));
  assert.throws(() => assertOfficialCodebuddyMarkup(OLD_HAND_DRAWN_MARKUP));

  // Reintroducing the recolouring classes / a CSS filter must fail AC3 (source
  // predicate). The shipped source, by contrast, passes.
  assert.throws(() => assertUnrecolouredSource(FILTER_MUTATION_SOURCE));
  assertUnrecolouredSource(fs.readFileSync(COMPONENT_PATH, 'utf8'));

  // …and, if a filtered implementation were rendered, the markup predicate
  // would reject the added style/class tokens as well.
  const filteredMarkup = renderToStaticMarkup(
    React.createElement('img', {
      src: '/codebuddy-official.png',
      alt: 'CodeBuddy',
      role: 'img',
      'aria-label': 'CodeBuddy',
      className: 'object-contain fill-foreground',
      style: { filter: 'invert(1)' },
    }),
  );
  assert.throws(() => assertOfficialCodebuddyMarkup(filteredMarkup));
});
