/**
 * The root README's structural and vocabulary contract, kept apart from the validator so both
 * `links.mjs` and future checks read the same section list and label maps.
 */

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
export const PROVIDER_LABELS = {
  claude: 'Claude',
  codex: 'Codex',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  codebuddy: 'CodeBuddy',
  dsh: 'DeepSeek',
  agy: 'Antigravity',
};

/** Workspace tab id → the label the README's workspace-surfaces table uses. */
export const WORKSPACE_SURFACE_LABELS = {
  chat: 'Chat',
  quay: 'Quay',
  architecture: 'Architecture',
  files: 'Files',
  git: 'Source Control',
  browser: 'Browser',
  tasks: 'Tasks',
  shell: 'Shell',
};

/** Settings tab id → the label the README's settings sentence uses. */
export const SETTINGS_SURFACE_LABELS = {
  agents: 'Agents',
  appearance: 'Appearance',
  thisDevice: 'This device',
  account: 'Account',
  git: 'Git',
  api: 'API & Tokens',
  remoteAccess: 'Remote Access',
  voice: 'Voice',
  tasks: 'Tasks',
  inference: 'Inference',
  cockpit: 'Cockpit',
  browser: 'Browser',
  plugins: 'Plugins',
  notifications: 'Notifications',
  about: 'About',
  diagnostics: 'Diagnostics',
  sharedInstanceUsers: 'Users & Roles',
};

/** Old narrative that must not come back into the landing page. */
export const FORBIDDEN_README_TEXT = ['2,200 non-merge', '930 changed files', 'Claude Code UI'];

/** Drift-prone quantities: commit and changed-file counts, churn totals, and raw commit ids. */
export const DRIFT_PATTERNS = [
  { name: 'commit-count', pattern: /\b\d[\d,]*\s+(?:non-merge\s+)?commits?\b/i },
  { name: 'changed-file-count', pattern: /\b\d[\d,]*\s+(?:changed\s+)?files?\b/i },
  { name: 'churn-total', pattern: /\babout\s+\+?\d+k\s*\/\s*[−-]?\d+k\b/i },
  { name: 'commit-id', pattern: /(?:commit|sha)\s+`?[0-9a-f]{7,40}`?/i },
  { name: 'backticked-commit-id', pattern: /`[0-9a-f]{7,40}`/ },
];

/** The fork attribution the upstream licence terms require; the only place `siteboon` may appear. */
export const FORK_ATTRIBUTION = /fork of\s+\[?siteboon\/claudecodeui/i;
