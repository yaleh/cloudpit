/**
 * Relative-link resolution and the README contract for `scripts/docs-check.mjs`.
 *
 * WHY IT EXISTS. The root README is the project's landing page and the first thing a reader sees.
 * Two failure modes are mechanical and worth catching before a human notices: a relative link or
 * image that points at a path that is not there, and product copy that drifts away from the code
 * it describes (a provider table missing a registered agent, a settings or workspace list that no
 * longer matches the tab strips). This module owns both readings for `--scope readme`; the general
 * link resolver (`runLinks`) is shared with `--scope links`.
 *
 * The fact pins are read from the code on every run, not stored in this file: the provider ids come
 * from the `LLMProvider` union and the registry, the settings ids from `SettingsSidebar.tsx`, and
 * the workspace tab ids from `WorkspaceTabs.tsx`. A new provider or tab therefore reds the check
 * until the README says it too.
 */

import fs from 'node:fs';
import path from 'node:path';

import { isExternalTarget, listMarkdownReferences, readPngHeader } from './images.mjs';

/** @typedef {{ file: string, line: number, target: string, reason: string }} Finding */
/** @typedef {{ level: number, text: string, line: number }} Heading */
/** @typedef {{ problems: string[], sections: number, providers: number, settings: number, surfaces: number, images: number, links: number }} ReadmeReport */

/**
 * The README's 13 sections: the hero block (an H1, either Markdown or HTML) plus these H2 headings
 * in this order. `Hero screenshot` is the second section; the hero itself carries the title, the
 * one-line promise and the entry links.
 */
export const README_SECTIONS = [
  'Hero screenshot',
  'Why Cloudpit',
  'Quick start',
  'Supported agents',
  'Feature tour',
  'Workspace surfaces',
  'Configuration & data',
  'Security',
  'Development',
  'Releasing',
  'FAQ',
  'Relationship to upstream',
];

/** Provider runtime id → the display name the README's agent table uses. */
const PROVIDER_LABELS = {
  claude: 'Claude',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  codebuddy: 'CodeBuddy',
  dsh: 'DeepSeek',
  agy: 'Antigravity',
};

/**
 * Workspace tab id → the label the README's workspace-surfaces table uses. The ids are read from
 * `WorkspaceTabs.tsx`; this map is the translation the README has to keep in step with it.
 */
const WORKSPACE_SURFACE_LABELS = {
  chat: 'Chat',
  quay: 'Quay',
  architecture: 'Architecture',
  files: 'Files',
  git: 'Source Control',
  browser: 'Browser',
  tasks: 'Tasks',
  shell: 'Shell',
};

/** Settings tab id → the label the README's settings sentence uses. Ids come from `SettingsSidebar.tsx`. */
const SETTINGS_SURFACE_LABELS = {
  agents: 'Agents',
  appearance: 'Appearance',
  thisDevice: 'This device',
  git: 'Git',
  api: 'API & Tokens',
  voice: 'Voice',
  tasks: 'Tasks',
  inference: 'Inference',
  cockpit: 'Cockpit',
  browser: 'Browser',
  plugins: 'Plugins',
  notifications: 'Notifications',
  about: 'About',
  diagnostics: 'Diagnostics',
};

/** Old narrative that must not come back into the landing page. */
const FORBIDDEN_README_TEXT = ['2,200 non-merge', '930 changed files', 'Claude Code UI'];

/**
 * Drift-prone quantities: commit and changed-file counts, churn totals, and raw commit ids. Version
 * tags and product counts (seven agents, a port number) are not in this list.
 */
const DRIFT_PATTERNS = [
  { name: 'commit-count', pattern: /\b\d[\d,]*\s+(?:non-merge\s+)?commits?\b/i },
  { name: 'changed-file-count', pattern: /\b\d[\d,]*\s+(?:changed\s+)?files?\b/i },
  { name: 'churn-total', pattern: /\babout\s+\+?\d+k\s*\/\s*[−-]?\d+k\b/i },
  { name: 'commit-id', pattern: /(?:commit|sha)\s+`?[0-9a-f]{7,40}`?/i },
  { name: 'backticked-commit-id', pattern: /`[0-9a-f]{7,40}`/ },
];

/** The fork attribution the upstream licence terms require; the only place `siteboon` may appear. */
const FORK_ATTRIBUTION = /fork of\s+\[?siteboon\/claudecodeui/i;

/** Every Markdown file the link scopes own: the root README plus `docs/**`. */
/** @param {string} root @returns {string[]} */
export function collectMarkdownFiles(root) {
  /** @type {string[]} */
  const files = [];
  const readme = path.join(root, 'README.md');
  if (fs.existsSync(readme)) files.push(readme);
  /** @param {string} directory */
  const walk = (directory) => {
    let entries = [];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(entryPath);
      else if (entry.isFile() && entry.name.endsWith('.md')) files.push(entryPath);
    }
  };
  walk(path.join(root, 'docs'));
  return files;
}

/** Resolves a Markdown target against its file (and repo-root-relative `/…` targets). */
/** @param {string} root @param {string} filePath @param {string} target @returns {string} */
export function resolveTarget(root, filePath, target) {
  const withoutFragment = target.split('#')[0];
  const unwrapped = withoutFragment.replace(/^<(.*)>$/, '$1');
  return unwrapped.startsWith('/')
    ? path.join(root, unwrapped.slice(1))
    : path.resolve(path.dirname(filePath), decodeURIComponent(unwrapped));
}

/** @param {string} root @returns {Finding[]} */
export function runLinks(root) {
  /** @type {Finding[]} */
  const findings = [];
  for (const filePath of collectMarkdownFiles(root)) {
    const markdown = fs.readFileSync(filePath, 'utf8');
    for (const reference of listMarkdownReferences(markdown)) {
      if (reference.image || isExternalTarget(reference.target)) continue;
      const resolved = resolveTarget(root, filePath, reference.target);
      if (!fs.existsSync(resolved)) {
        findings.push({ file: filePath, line: reference.line, target: reference.target, reason: 'missing-link-target' });
      }
    }
  }
  return findings;
}

/** @param {string} text @returns {string} */
function slugify(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

/** @param {string} slug @returns {string} */
function collapseHyphens(slug) {
  return slug.replace(/-{2,}/g, '-');
}

/**
 * HTML-syntax references the landing page needs because Markdown does not render inside a raw
 * `<div>` block: `<a href>` for the entry links and `<img>`/`<source>` for the hero `<picture>`.
 * Markdown image and link syntax is read by `images.mjs`; this covers the HTML half.
 */
/** @param {string} markdown @returns {{ target: string, line: number, image: boolean }[]} */
function listHtmlReferences(markdown) {
  /** @type {{ target: string, line: number, image: boolean }[]} */
  const references = [];
  /** @param {RegExp} pattern @param {boolean} image */
  const collect = (pattern, image) => {
    let match;
    while ((match = pattern.exec(markdown)) !== null) {
      const before = markdown.slice(0, match.index);
      const line = before.split('\n').length;
      const raw = match[1].trim();
      const target = image ? raw.split(',')[0].trim().split(/\s+/)[0] : raw;
      references.push({ target, line, image });
    }
  };
  collect(/<a\b[^>]*?\bhref\s*=\s*"([^"]+)"/gi, false);
  collect(/<(?:img|source)\b[^>]*?\b(?:src|srcset)\s*=\s*"([^"]+)"/gi, true);
  return references;
}

/** @param {string} markdown @returns {Heading[]} */
function parseHeadings(markdown) {
  /** @type {Heading[]} */
  const headings = [];
  let fenced = false;
  const lines = markdown.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const match = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (match) headings.push({ level: match[1].length, text: match[2], line: index + 1 });
  }
  return headings;
}

/**
 * The text of one H2 section, from its heading to the next H2 (or end of file). The view that
 * scopes a table or a list to the section that owns it.
 */
/** @param {string} markdown @param {string} heading @returns {string} */
function sectionBody(markdown, heading) {
  const lines = markdown.split('\n');
  /** @type {number} */
  let start = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^##\s+(.*?)\s*#*\s*$/.exec(lines[index]);
    if (match && match[1] === heading) {
      start = index + 1;
      break;
    }
  }
  if (start === -1) return '';
  const body = [];
  for (let index = start; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index])) break;
    body.push(lines[index]);
  }
  return body.join('\n');
}

/** @param {string} file @param {string} source @param {RegExp} pattern @returns {string[]} */
function uniqueMatches(file, source, pattern) {
  /** @type {string[]} */
  const values = [];
  let match;
  while ((match = pattern.exec(source)) !== null) {
    if (!values.includes(match[1])) values.push(match[1]);
  }
  return values;
}

/** Reads the README's hero H1, Markdown or HTML. @param {string} markdown @returns {boolean} */
function hasHero(markdown) {
  return /^#\s+Cloudpit\s*$/m.test(markdown) || /<h1[^>]*>\s*Cloudpit\s*<\/h1>/i.test(markdown);
}

/**
 * The provider ids the code declares: the `LLMProvider` union is the product list, and the registry
 * must register exactly those. Two sources so a union entry without an implementation is a finding
 * rather than a silently shorter README table.
 */
/** @param {string} root @returns {{ union: string[], registry: string[] }} */
function readProviderIds(root) {
  const unionFile = path.join(root, 'server', 'shared', 'types', 'provider-message.ts');
  const registryFile = path.join(root, 'server', 'modules', 'providers', 'provider.registry.ts');
  const unionSource = fs.existsSync(unionFile) ? fs.readFileSync(unionFile, 'utf8') : '';
  const registrySource = fs.existsSync(registryFile) ? fs.readFileSync(registryFile, 'utf8') : '';
  const unionMatch = /export type LLMProvider = ([^;]+);/.exec(unionSource);
  const unionText = unionMatch ? unionMatch[1] : '';
  const union = uniqueMatches(unionFile, unionText, /'([a-z][a-z0-9]*)'/g);
  const registry = uniqueMatches(
    registryFile,
    registrySource,
    /^\s{2}([a-z][a-z0-9]*):\s*new\s+[A-Z]\w*Provider\(/gm,
  );
  return { union, registry };
}

/** @param {string} root @returns {string[]} */
function readSettingsIds(root) {
  const file = path.join(root, 'src', 'modules', 'settings', 'SettingsSidebar.tsx');
  if (!fs.existsSync(file)) return [];
  return uniqueMatches(file, fs.readFileSync(file, 'utf8'), /\{\s*id:\s*'([A-Za-z]+)'/g);
}

/** @param {string} root @returns {string[]} */
function readWorkspaceIds(root) {
  const file = path.join(root, 'src', 'modules', 'project-workspace', 'WorkspaceTabs.tsx');
  if (!fs.existsSync(file)) return [];
  return uniqueMatches(file, fs.readFileSync(file, 'utf8'), /\{\s*id:\s*'([a-z][A-Za-z]*)'/g);
}

/** @param {string[]} ids @param {Record<string, string>} labels @param {string} body @param {string} subject @param {string[]} problems */
function checkLabels(ids, labels, body, subject, problems) {
  for (const id of ids) {
    const label = labels[id];
    if (label === undefined) {
      problems.push(`README: ${subject} id "${id}" exists in code but has no README label; update scripts/docs/links.mjs and the README`);
    } else if (!body.includes(label)) {
      problems.push(`README: ${subject} "${label}" (id ${id}) is listed in code but missing from the README`);
    }
  }
  for (const id of Object.keys(labels)) {
    if (!ids.includes(id)) {
      problems.push(`README: ${subject} "${labels[id]}" (id ${id}) is no longer in the code; remove it from the README and scripts/docs/links.mjs`);
    }
  }
}

/**
 * Validates the root README against the product's code facts. Returns one entry per problem; an
 * empty array is the green reading.
 */
/** @param {string} root @returns {ReadmeReport} */
export function validateReadme(root) {
  /** @type {string[]} */
  const problems = [];
  const readmePath = path.join(root, 'README.md');
  const report = { problems, sections: 0, providers: 0, settings: 0, surfaces: 0, images: 0, links: 0 };
  if (!fs.existsSync(readmePath)) {
    problems.push('README.md: missing');
    return report;
  }
  const markdown = fs.readFileSync(readmePath, 'utf8');
  const headings = parseHeadings(markdown);
  const hero = hasHero(markdown);
  if (!hero) problems.push('README.md: missing the hero H1 "Cloudpit"');
  const sectionHeadings = headings.filter((heading) => heading.level === 2).map((heading) => heading.text);
  report.sections = (hero ? 1 : 0) + sectionHeadings.length;
  if (report.sections !== README_SECTIONS.length + 1) {
    problems.push(`README.md: expected 13 sections (hero + ${README_SECTIONS.length} H2), found ${report.sections}`);
  }
  if (sectionHeadings.join('\n') !== README_SECTIONS.join('\n')) {
    problems.push(`README.md: section sequence is ${JSON.stringify(sectionHeadings)}, expected ${JSON.stringify(README_SECTIONS)}`);
  }

  for (const forbidden of FORBIDDEN_README_TEXT) {
    if (markdown.includes(forbidden)) problems.push(`README.md: forbidden old-narrative text ${JSON.stringify(forbidden)}`);
  }
  const lines = markdown.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    if (/siteboon/i.test(lines[index]) && !FORK_ATTRIBUTION.test(lines[index])) {
      problems.push(`README.md:${index + 1}: "siteboon" outside the fork attribution line`);
    }
  }
  for (const { name, pattern } of DRIFT_PATTERNS) {
    const match = pattern.exec(markdown);
    if (match) problems.push(`README.md: drift-prone ${name} ${JSON.stringify(match[0])}`);
  }

  const { union, registry } = readProviderIds(root);
  const unionSet = [...union].sort().join(',');
  const registrySet = [...registry].sort().join(',');
  if (union.length === 0 || registry.length === 0) {
    problems.push('README.md: could not read the provider list from the code');
  } else if (unionSet !== registrySet) {
    problems.push(`README.md: provider union (${unionSet}) and registry (${registrySet}) disagree`);
  }
  report.providers = registry.length;
  const agentSection = sectionBody(markdown, 'Supported agents');
  if (!/^\|\s*-{3,}/m.test(agentSection)) problems.push('README.md: Supported agents is not a Markdown table');
  for (const id of registry) {
    if (!agentSection.includes(`\`${id}\``)) {
      problems.push(`README.md: Supported agents is missing runtime id \`${id}\``);
    }
  }
  checkLabels(registry, PROVIDER_LABELS, agentSection, 'Supported agents', problems);

  const settingsIds = readSettingsIds(root);
  report.settings = settingsIds.length;
  const settingsMatch = /Settings has (\d+) sections/.exec(markdown);
  if (!settingsMatch) problems.push('README.md: missing the settings section count sentence "Settings has N sections"');
  else if (Number(settingsMatch[1]) !== settingsIds.length) {
    problems.push(`README.md: says ${settingsMatch[1]} settings sections, code declares ${settingsIds.length}`);
  }
  const settingsParagraph = settingsMatch === null ? '' : markdown.slice(settingsMatch.index).split('\n\n')[0];
  checkLabels(settingsIds, SETTINGS_SURFACE_LABELS, settingsParagraph, 'settings tab', problems);

  const workspaceIds = readWorkspaceIds(root);
  report.surfaces = workspaceIds.length;
  const surfaceSection = sectionBody(markdown, 'Workspace surfaces');
  if (!/^\|\s*-{3,}/m.test(surfaceSection)) problems.push('README.md: Workspace surfaces is not a Markdown table');
  checkLabels(workspaceIds, WORKSPACE_SURFACE_LABELS, surfaceSection, 'workspace tab', problems);

  if (markdown.includes('public/screenshots/')) problems.push('README.md: references the retired public/screenshots/ path');
  const references = [...listMarkdownReferences(markdown), ...listHtmlReferences(markdown)];
  for (const reference of references) {
    if (reference.image) {
      report.images += 1;
      if (isExternalTarget(reference.target)) {
        problems.push(`README.md:${reference.line}: image must be a relative docs/screenshots/ path, got ${reference.target}`);
        continue;
      }
      const normalized = path.posix.normalize(reference.target.replace(/^\.\//, ''));
      if (!normalized.startsWith('docs/screenshots/')) {
        problems.push(`README.md:${reference.line}: image ${reference.target} is outside docs/screenshots/`);
        continue;
      }
      const resolved = resolveTarget(root, readmePath, reference.target);
      if (!fs.existsSync(resolved)) {
        problems.push(`README.md:${reference.line}: missing image ${reference.target}`);
        continue;
      }
      const header = readPngHeader(fs.readFileSync(resolved));
      if (header === null) problems.push(`README.md:${reference.line}: ${reference.target} is not a PNG`);
      else if (header.bytes === 0) problems.push(`README.md:${reference.line}: ${reference.target} is empty`);
      continue;
    }
    report.links += 1;
    if (isExternalTarget(reference.target)) continue;
    if (reference.target.startsWith('#')) {
      const anchors = headings.flatMap((heading) => [slugify(heading.text), collapseHyphens(slugify(heading.text))]);
      if (!anchors.includes(reference.target.slice(1))) {
        problems.push(`README.md:${reference.line}: anchor ${reference.target} matches no heading`);
      }
      continue;
    }
    const resolved = resolveTarget(root, readmePath, reference.target);
    if (!fs.existsSync(resolved)) {
      problems.push(`README.md:${reference.line}: missing link target ${reference.target}`);
      continue;
    }
    const fragment = reference.target.split('#')[1];
    if (fragment && resolved.endsWith('.md')) {
      const targetHeadings = parseHeadings(fs.readFileSync(resolved, 'utf8'));
      const anchors = targetHeadings.flatMap((heading) => [slugify(heading.text), collapseHyphens(slugify(heading.text))]);
      if (!anchors.includes(fragment)) {
        problems.push(`README.md:${reference.line}: anchor ${reference.target} matches no heading`);
      }
    }
  }

  if (!/<picture[\s>]/i.test(markdown)) problems.push('README.md: hero screenshot needs a <picture> element');
  if (!/prefers-color-scheme:\s*dark/i.test(markdown)) {
    problems.push('README.md: the <picture> element needs a prefers-color-scheme: dark source');
  }
  for (const required of ['chat-hero.png', 'chat-dark.png', 'mobile-chat.png']) {
    if (!markdown.includes(`docs/screenshots/${required}`)) {
      problems.push(`README.md: hero screenshot set is missing docs/screenshots/${required}`);
    }
  }

  return report;
}
