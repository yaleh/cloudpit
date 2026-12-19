/**
 * Run isolation for the transcript-browsing acceptance ledger (GOAL-069 / AC-546).
 *
 * Every invocation writes its own `<label>.json` and its own labelled screenshots. Only a
 * COMPLETE run — all four scenarios recorded — may atomically promote `latest.json`. An
 * early-stage crash (module load / seed / `beforeAll` fingerprint) writes
 * `<label>.failed.json` carrying the stage it died in and must NOT overwrite the last
 * complete ledger: a 0.6s crash that writes an empty `scenarios: {}` used to clobber a
 * green four-scenario ledger, which left every red/green reading unattributable to the run
 * that produced it.
 *
 * `planEvidenceWrite` is deliberately pure (no fs, no clock, no globals) so the promotion
 * rule is a control reading the spec can self-check inside the real criterion run, rather
 * than prose that only the next incident can falsify.
 */
import fs from 'node:fs';
import path from 'node:path';

/** The four scenarios this acceptance must record for a run to be promotable. */
export const REQUIRED_SCENARIO_KEYS = [
  'topEdge',
  'persistentFailure',
  'reloadAndReactivation',
  'outlineJump',
] as const;

export const LATEST_NAME = 'latest.json';

export type LedgerShape = { scenarios?: Record<string, unknown> } & Record<string, unknown>;

export type EvidencePlan = {
  kind: 'complete' | 'incomplete';
  /** file name inside the evidence directory */
  targetName: string;
  /** whether this run is allowed to replace latest.json */
  promoteLatest: boolean;
  /** scenario keys the ledger did not record */
  missingScenarioKeys: string[];
};

/**
 * A label that cannot collide with a sibling run: the invocation's `ACCEPTANCE_RUN_LABEL`
 * when present, otherwise a UTC stamp plus the pid (so two consecutive bare runs never
 * write the same files).
 */
export const resolveRunLabel = (
  raw: string | undefined,
  now: Date = new Date(),
  pid: number = process.pid,
): string => {
  const trimmed = (raw ?? '').trim();
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const fallback = `run-${stamp}-${pid}`;
  const candidate = trimmed.length > 0 ? trimmed : fallback;
  const sanitized = candidate.replace(/[^a-zA-Z0-9._-]/g, '_');
  return sanitized.length > 0 ? sanitized : fallback;
};

/** The promotion rule, as a pure function: no fs, no clock, no globals. */
export const planEvidenceWrite = (label: string, ledger: LedgerShape): EvidencePlan => {
  const scenarios = ledger.scenarios ?? {};
  const missingScenarioKeys = REQUIRED_SCENARIO_KEYS.filter((key) => !(key in scenarios));
  const complete = missingScenarioKeys.length === 0;
  return {
    kind: complete ? 'complete' : 'incomplete',
    targetName: complete ? `${label}.json` : `${label}.failed.json`,
    promoteLatest: complete,
    missingScenarioKeys: [...missingScenarioKeys],
  };
};

export const buildEvidenceBody = (ledger: LedgerShape): string => `${JSON.stringify(ledger, null, 2)}\n`;

/** Write through a sibling temp file and rename, so a killed run cannot leave half a ledger. */
const writeAtomic = (file: string, body: string): void => {
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, body);
  fs.renameSync(temporary, file);
};

/**
 * Apply the promotion rule to one run. Returns the plan that was applied so the caller can
 * log it into the criterion's own output.
 */
export const writeEvidenceRun = (evidenceDir: string, label: string, ledger: LedgerShape): EvidencePlan => {
  fs.mkdirSync(evidenceDir, { recursive: true });
  const plan = planEvidenceWrite(label, ledger);
  const body = buildEvidenceBody(ledger);
  writeAtomic(path.join(evidenceDir, plan.targetName), body);
  if (plan.promoteLatest && plan.targetName !== LATEST_NAME) {
    writeAtomic(path.join(evidenceDir, LATEST_NAME), body);
  }
  return plan;
};
