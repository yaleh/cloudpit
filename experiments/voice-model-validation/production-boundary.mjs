#!/usr/bin/env node
/**
 * Production / media boundary readings for GOAL-066 (AC-531).
 *
 * The boundary has two surfaces, judged differently on purpose:
 *
 *   - committed surface (`git diff <baseRef> HEAD -- <pathspecs>`): the real gate.
 *     A path here means THIS branch added a production-path or media change on top
 *     of the base. Fail closed with a named reason.
 *   - uncommitted surface (`git diff HEAD -- <pathspecs>` plus untracked files):
 *     disclosure only. A shared checkout can be dirtied by a concurrent session's
 *     work-in-progress; that work is not part of this goal and must not turn the
 *     criterion red. It is named on the ok line instead.
 *
 * Node built-ins only.
 */
import { execFileSync } from 'node:child_process';

export const PRODUCTION_PATHS = ['server', 'src', 'shared', 'package.json'];
export const MEDIA_PATHSPECS = ['*.wav', '*.mp3', '*.gguf', '*.safetensors', '*.bin'];

function asPathList(value) {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => String(entry).trim()).filter((entry) => entry !== '');
}

function gitLines(args, cwd, label, surface) {
  let output;
  try {
    output = execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  } catch (error) {
    throw new Error(`${label} boundary read failed on the ${surface} surface: ${error.message}`);
  }
  return output === '' ? [] : output.split('\n');
}

/**
 * Pure verdict over the two surfaces.
 *
 * `committed` is the gate: a non-empty list throws a named Error. `uncommitted`
 * is disclosure: returned as a comma-joined string, or `null` when there is
 * nothing to disclose.
 */
export function classifyBoundary({ committed, uncommitted, label }) {
  const committedPaths = asPathList(committed);
  if (committedPaths.length > 0) {
    throw new Error(`${label} changed on committed history: ${committedPaths.join(', ')}`);
  }
  const uncommittedPaths = asPathList(uncommitted);
  return uncommittedPaths.length > 0 ? uncommittedPaths.join(', ') : null;
}

/**
 * Read both surfaces for `pathspecs` relative to `baseRef` (default develop).
 * Git failures are rethrown as named errors — fail closed, never silently empty.
 */
export function readBoundary({ cwd, baseRef = 'develop', pathspecs, label = 'boundary' }) {
  if (!Array.isArray(pathspecs) || pathspecs.length === 0) {
    throw new Error(`${label} boundary read needs at least one pathspec`);
  }
  const committed = gitLines(['diff', '--name-only', baseRef, 'HEAD', '--', ...pathspecs], cwd, label, 'committed');
  const tracked = gitLines(['diff', '--name-only', 'HEAD', '--', ...pathspecs], cwd, label, 'uncommitted');
  const untracked = gitLines(['ls-files', '--others', '--exclude-standard', '--', ...pathspecs], cwd, label, 'untracked');
  const uncommitted = [...new Set([...tracked, ...untracked])].sort();
  return { committed, uncommitted };
}
