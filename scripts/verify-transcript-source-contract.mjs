/**
 * Transcript source-availability contract — operator check.
 *
 * This does not re-implement the contract: it loads the SAME module the read
 * path composes (`server/modules/providers/services/sessions/transcript-source-availability.ts`)
 * and measures it. A check written here and a check in the suite would be two
 * implementations of one contract, which is the failure the seam exists to stop.
 *
 * `--negative-controls` runs the distinctness matrix the acceptance criterion
 * names: a legitimate empty page must remain distinct — by state AND error
 * category — from a missing source, an unreadable source, a partial (in-flight)
 * source, and an unsupported (capability-less) source. The matrix is driven
 * through the REAL filesystem probe for the file-backed rows, so it also proves
 * the probe, not only the pure resolver.
 *
 * Exits non-zero when any reading disagrees, when a state is missing from the
 * closed vocabulary, or when a "distinct" pair is not actually distinct.
 *
 * RUNNABLE AS `node scripts/verify-transcript-source-contract.mjs --negative-controls`.
 * The measured module is TypeScript, so this file RE-EXECUTES ITSELF under tsx
 * (carrying its arguments and exit status) rather than documenting a loader the
 * caller has to remember — a criterion that names a command must satisfy that
 * command. The marker env stops the second pass from re-executing again.
 */
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TSX_MARKER = 'TRANSCRIPT_SOURCE_CONTRACT_UNDER_TSX';
const MODULE_PATH = join(
  REPO_ROOT,
  'server/modules/providers/services/sessions/transcript-source-availability.ts',
);

/** @type {Array<{ label: string, ok: boolean }>} */
const results = [];

/**
 * @param {string} label
 * @param {boolean} ok
 * @param {string} [detail]
 */
function check(label, ok, detail = '') {
  results.push({ label, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
}

/** @param {string[]} argv */
function parseArgs(argv) {
  let negativeControls = false;
  for (const arg of argv) {
    if (arg === '--negative-controls') negativeControls = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return { negativeControls };
}

/**
 * State plus the sorted error categories: the identity a client actually sees.
 * @param {any} availability
 * @returns {string}
 */
function signature(availability) {
  const categories = availability.readErrors
    .map((/** @type {{ category: string }} */ error) => error.category)
    .sort()
    .join(',');
  return `${availability.state}:${categories}`;
}

/** @param {Record<string, unknown>} [overrides] */
function reading(overrides = {}) {
  return {
    identity: {
      provider: 'claude',
      providerSessionId: 'native-1',
      transcriptPath: '/tmp/native-1.jsonl',
      fileBacked: true,
    },
    capability: 'present',
    file: { status: 'present' },
    read: { status: 'ok', messageCount: 3 },
    running: false,
    ...overrides,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  let contract;
  try {
    contract = await import(pathToFileURL(MODULE_PATH).href);
  } catch (error) {
    throw new Error(`${MODULE_PATH} could not be loaded (${error instanceof Error ? error.message : String(error)})`);
  }

  const {
    TRANSCRIPT_SOURCE_STATES,
    resolveTranscriptSourceAvailability,
    probeTranscriptSourceFile,
  } = contract;

  // --- the seven closed states are each reachable, with a stable error set ---
  const fixtures = [
    ['available', reading()],
    ['loading', reading({ running: true, read: { status: 'ok', messageCount: 0 } })],
    ['partial', reading({ running: true, read: { status: 'ok', messageCount: 2 } })],
    ['stale', reading({ stale: true })],
    ['missing', reading({ file: { status: 'absent', code: 'ENOENT' } })],
    ['unavailable', reading({ capability: 'missing' })],
    ['unknown', reading({ identity: { provider: 'claude', providerSessionId: null, transcriptPath: null, fileBacked: true } })],
  ];
  const seen = new Set();
  for (const [expected, input] of fixtures) {
    const availability = resolveTranscriptSourceAvailability(input);
    seen.add(availability.state);
    check(`state ${expected}`, availability.state === expected, `got ${availability.state}`);
  }
  check(
    'all seven states reachable',
    seen.size === TRANSCRIPT_SOURCE_STATES.length
      && [...TRANSCRIPT_SOURCE_STATES].every((state) => seen.has(state)),
    `reachable=${[...seen].sort().join(',')}`,
  );

  // --- the real filesystem probe, then classified through the same resolver ---
  const directory = await mkdtemp(join(os.tmpdir(), 'transcript-source-verify-'));
  const present = join(directory, 'present.jsonl');
  const absent = join(directory, 'absent.jsonl');
  const asDirectory = join(directory, 'as-directory');
  try {
    await writeFile(present, '', 'utf8');
    await mkdir(asDirectory);

    const presentProbe = await probeTranscriptSourceFile(present);
    const absentProbe = await probeTranscriptSourceFile(absent);
    const dirProbe = await probeTranscriptSourceFile(asDirectory);

    const legitimateEmpty = resolveTranscriptSourceAvailability(
      reading({ file: presentProbe, read: { status: 'ok', messageCount: 0 } }),
    );
    const missing = resolveTranscriptSourceAvailability(
      reading({ file: absentProbe, read: { status: 'ok', messageCount: 0 } }),
    );
    const unreadable = resolveTranscriptSourceAvailability(
      reading({ file: dirProbe, read: { status: 'ok', messageCount: 0 } }),
    );

    await chmod(present, 0o000);
    const deniedProbe = await probeTranscriptSourceFile(present);
    const denied = resolveTranscriptSourceAvailability(
      reading({ file: deniedProbe, read: { status: 'ok', messageCount: 0 } }),
    );
    await chmod(present, 0o600);

    check('probe: empty file is present', presentProbe.status === 'present');
    check('probe: missing path is absent', absentProbe.status === 'absent', absentProbe.code ?? '');
    check('probe: directory is not-a-file', dirProbe.status === 'not-file', dirProbe.code ?? '');
    check('probe: mode-000 file is unreadable', deniedProbe.status === 'unreadable', deniedProbe.code ?? '');
    check(
      'a directory source is unavailable, not empty',
      unreadable.state === 'unavailable' && unreadable.emptyIsAuthoritative === false,
      signature(unreadable),
    );

    check(
      'legitimate empty page is authoritative and available',
      legitimateEmpty.state === 'available' && legitimateEmpty.emptyIsAuthoritative === true,
      signature(legitimateEmpty),
    );
    check(
      'missing / unreadable never look like an empty transcript',
      missing.emptyIsAuthoritative === false && denied.emptyIsAuthoritative === false,
      `missing=${signature(missing)} unreadable=${signature(denied)}`,
    );

    if (options.negativeControls) {
      const partial = resolveTranscriptSourceAvailability(
        reading({ file: presentProbe, running: true, read: { status: 'ok', messageCount: 2 } }),
      );
      const unsupported = resolveTranscriptSourceAvailability(reading({ capability: 'missing' }));

      const controls = [
        ['missing', missing],
        ['unreadable', denied],
        ['partial', partial],
        ['unsupported', unsupported],
      ];
      const baseSignature = signature(legitimateEmpty);
      for (const [label, availability] of controls) {
        const controlSignature = signature(availability);
        check(
          `negative control: legitimate empty ≠ ${label}`,
          controlSignature !== baseSignature && availability.emptyIsAuthoritative === false,
          `control=${controlSignature} vs empty=${baseSignature}`,
        );
      }

      // The controls must also be distinct from EACH OTHER, not just from the
      // empty page — otherwise "distinct from unsupported" would be satisfied by
      // a state that merely happens to differ from empty.
      const signatures = controls.map(([label, availability]) => [label, signature(availability)]);
      for (let left = 0; left < signatures.length; left += 1) {
        for (let right = left + 1; right < signatures.length; right += 1) {
          check(
            `negative control: ${signatures[left][0]} ≠ ${signatures[right][0]}`,
            signatures[left][1] !== signatures[right][1],
            `${signatures[left][1]} vs ${signatures[right][1]}`,
          );
        }
      }
    }
  } finally {
    await chmod(present, 0o600).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }

  const failed = results.filter((result) => !result.ok);
  console.log(
    `transcript-source-contract: ${results.length - failed.length}/${results.length} checks passed`
      + `${options.negativeControls ? ' (negative-controls)' : ''}`,
  );
  process.exitCode = failed.length === 0 ? 0 : 1;
}

/** Re-runs this file under tsx, carrying arguments and exit status. */
function reexecUnderTsx() {
  let cli;
  try {
    cli = createRequire(import.meta.url).resolve('tsx/cli');
  } catch (error) {
    console.error(
      `verify-transcript-source-contract: tsx could not be resolved (${error instanceof Error ? error.message : String(error)})`,
    );
    return 1;
  }

  const child = spawnSync(
    process.execPath,
    [cli, '--tsconfig', join(REPO_ROOT, 'server/tsconfig.json'), fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    { stdio: 'inherit', env: { ...process.env, [TSX_MARKER]: '1' } },
  );
  if (child.error !== undefined) {
    console.error(`verify-transcript-source-contract: could not run under tsx (${child.error.message})`);
    return 1;
  }
  return child.status ?? 1;
}

if (process.env[TSX_MARKER] === '1') {
  main().catch((error) => {
    console.error(`verify-transcript-source-contract: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
} else {
  process.exitCode = reexecUnderTsx();
}
