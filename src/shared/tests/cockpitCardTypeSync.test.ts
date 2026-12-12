import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, it } from 'vitest';

/**
 * Cockpit card contract type sync (AC-422).
 *
 * The card shapes are stated twice by hand — once in `server/shared/types.ts`
 * for the server compiler, once in `src/shared/types.ts` for the bundle, because
 * the two tsconfigs do not share a program (the same seam
 * `wireContractTypeSync.test.ts` covers for the rest of the hand-copied wire).
 * This criterion reads BOTH ends and reds as soon as either side gains or loses
 * a literal-union member or an object field, so a provider added to one side of
 * the contract cannot silently reach a browser that does not know it.
 *
 * The precedent is `wireContractTypeSync.test.ts`: the client declaration is
 * located by type name under `src/**` (tests excluded), so moving a type between
 * files does not red this criterion; the server declarations are read from
 * `server/shared/types.ts`, which is where they are authored.
 *
 * The files are read through `process.cwd()`: Vitest serves this module through
 * Vite, where `import.meta.url` is a dev-server URL rather than a `file:` one.
 */

const repoRoot = process.cwd();
const srcRoot = path.join(repoRoot, 'src');
// The card/brief shapes moved out of the root barrel by
// gap-routine-architecture-analysis-server-shared-god-package: `server/shared/types.ts`
// is now a re-export barrel and the declarations are authored under
// `server/shared/types/`. Read the whole directory so a later split of the card
// vocabulary between files cannot turn the server side of this comparison vacuous.
const SERVER_TYPES_DIR = path.join(repoRoot, 'server', 'shared', 'types');
const readServerSource = (): string =>
  readdirSync(SERVER_TYPES_DIR)
    .filter((entry) => entry.endsWith('.ts') && !entry.endsWith('.test.ts'))
    .sort()
    .map((entry) => readFileSync(path.join(SERVER_TYPES_DIR, entry), 'utf8'))
    .join('\n');

/** Reads one exported literal union's members out of a source string. */
const readLiteralUnionFromSource = (source: string, typeName: string): string[] => {
  const declaration = new RegExp(
    `export type ${typeName}\\s*(?:<[^>]*>)?\\s*=\\s*([^;]+);`,
  ).exec(source);
  assert.ok(declaration, `${typeName} must be declared as a literal union`);
  const members = [...declaration[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.ok(members.length > 0, `${typeName} must be a non-empty literal union`);
  return [...new Set(members)].sort();
};

/**
 * Reads one exported union of TYPE NAMES (not string literals) out of a source string.
 *
 * `CockpitBriefBlock` is `RadarBlock | TableBlock | …`: its members are type names, so the
 * literal reader above would read nothing and the non-vacuous check would fail. This reader
 * keeps the same contract — both ends must name the same members — for that shape.
 */
const readTypeNameUnionFromSource = (source: string, typeName: string): string[] => {
  const declaration = new RegExp(`export type ${typeName}\\s*=\\s*([^;]+);`).exec(source);
  assert.ok(declaration, `${typeName} must be declared as a type-name union`);
  const members = [...declaration[1].matchAll(/([A-Za-z_$][\w$]*)/g)]
    .map((match) => match[1])
    .filter((member) => member !== typeName);
  assert.ok(members.length > 0, `${typeName} must be a non-empty type-name union`);
  return [...new Set(members)].sort();
};

/** Returns the body of the first `{ … }` starting at `startIndex`, braces balanced. */
const readBalancedBraces = (source: string, startIndex: number): string => {
  assert.equal(source[startIndex], '{', 'balanced-brace read must start at an opening brace');
  let depth = 0;
  for (let index = startIndex; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(startIndex + 1, index);
    }
  }
  throw new Error('unbalanced braces in declaration');
};

/** Reads one exported object type's top-level field names out of a source string. */
const readObjectKeysFromSource = (source: string, typeName: string): string[] => {
  const declaration = new RegExp(
    `export type ${typeName}\\s*(?:<[^>]*>)?\\s*=\\s*\\{`,
  ).exec(source);
  assert.ok(declaration, `${typeName} must be declared as an object type`);
  const body = readBalancedBraces(source, declaration.index + declaration[0].length - 1);
  const keys: string[] = [];
  let depth = 0;
  for (const line of body.split('\n')) {
    // Only top-level members count: a nested object literal's own fields are not
    // fields of this wire shape.
    if (depth === 0) {
      const member = /^\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)(\?)?\s*:/.exec(line);
      if (member) keys.push(member[2] ? `${member[1]}?` : member[1]);
    }
    for (const char of line) {
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
    }
  }
  assert.ok(keys.length > 0, `${typeName} must be a non-empty object type`);
  return [...new Set(keys)].sort();
};

const readFile = (file: string): string => readFileSync(file, 'utf8');

/** Finds the single non-test `src/**` file declaring `export type <typeName> = …`. */
const findClientDeclaration = (typeName: string): string => {
  const declaration = new RegExp(`export type ${typeName}\\s*(?:<[^>]*>)?\\s*=`);

  const walk = (directory: string): string[] => {
    const found: string[] = [];
    for (const entry of readdirSync(directory)) {
      const full = path.join(directory, entry);
      if (statSync(full).isDirectory()) {
        if (entry === 'tests') continue;
        found.push(...walk(full));
      } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
        if (declaration.test(readFile(full))) found.push(full);
      }
    }
    return found;
  };

  const matches = walk(srcRoot);
  assert.equal(
    matches.length,
    1,
    `${typeName} must be declared in exactly one non-test src file, found: ${matches.join(', ')}`,
  );
  return matches[0];
};

/** One row of the comparison table. */
type SyncRow = {
  /** Type name on the client side. The server side uses the same name. */
  readonly typeName: string;
  /** Which reading applies: a literal union, a type-name union, or an object's field set. */
  readonly reader: 'union' | 'typeNames' | 'object';
};

const ROWS: readonly SyncRow[] = [
  { typeName: 'CockpitCardKind', reader: 'union' },
  // The small-visualization vocabulary: the kind the descriptor table names and the reading
  // payload a provider attaches to a card. Both ends must agree or a provider's shape draws
  // nothing in a browser that cannot name it.
  { typeName: 'CockpitCardVizKind', reader: 'union' },
  { typeName: 'CockpitCardVizOutcome', reader: 'union' },
  { typeName: 'CockpitCardVizAttempt', reader: 'object' },
  { typeName: 'CockpitCardViz', reader: 'object' },
  { typeName: 'CockpitCardState', reader: 'union' },
  // The feedback receipt lifecycle: the provider's acknowledgement, the overlay Cloudpit keeps
  // while awaiting it, and the notice a kept/rejected receipt leaves behind. A browser that
  // does not know a disposition cannot render it, so both ends must agree.
  { typeName: 'CockpitCardReceiptDisposition', reader: 'union' },
  { typeName: 'CockpitCardReceipt', reader: 'object' },
  { typeName: 'CockpitCardFeedbackOutcome', reader: 'object' },
  { typeName: 'CockpitCardFeedback', reader: 'object' },
  { typeName: 'CockpitCardFeedbackNotice', reader: 'object' },
  { typeName: 'CockpitCardOptionSource', reader: 'union' },
  { typeName: 'CockpitCard', reader: 'object' },
  { typeName: 'CockpitCardOption', reader: 'object' },
  { typeName: 'CockpitCardFact', reader: 'object' },
  { typeName: 'CockpitCardTag', reader: 'object' },
  { typeName: 'CockpitCardAction', reader: 'object' },
  { typeName: 'CockpitCardSubject', reader: 'object' },
  { typeName: 'CockpitCardContentRef', reader: 'object' },
  { typeName: 'CockpitFixtureSubject', reader: 'object' },
  { typeName: 'CockpitCardOwnReply', reader: 'object' },
  { typeName: 'CockpitCardConversation', reader: 'object' },
  { typeName: 'CockpitCardNotify', reader: 'object' },
  // The provider's own last-read account, reported beside `cards` and rendered as a DEGRADED
  // wall (a failed provider must not read as a healthy empty page). A browser that drops a field
  // would lose the reason or the truncation reading, so both ends must agree.
  { typeName: 'CockpitCardProviderDiagnostic', reader: 'object' },
  // The molten short-loop decision block (ADR-016 / GOAL-012): the task spec that
  // `crystallize-task` would write, the action the loop judged, and the decision block itself.
  // A browser that cannot name a field would drop it from the card it renders, so both ends
  // must agree field for field.
  { typeName: 'CockpitMoltenTaskSpec', reader: 'object' },
  { typeName: 'CockpitMoltenAction', reader: 'object' },
  { typeName: 'CockpitMoltenDecision', reader: 'object' },
  // The brief read's wire shape (AC-431): the status/reason envelope, the flattened brief
  // document, and every preset block the renderer table is keyed by.
  { typeName: 'CockpitBriefStatus', reader: 'union' },
  { typeName: 'CockpitBriefBlockType', reader: 'union' },
  { typeName: 'CockpitBriefAxisBasis', reader: 'union' },
  { typeName: 'CockpitBriefTimelineState', reader: 'union' },
  { typeName: 'CockpitBriefGraphNodeState', reader: 'union' },
  { typeName: 'CockpitBriefCalloutTone', reader: 'union' },
  { typeName: 'CockpitBriefFailure', reader: 'object' },
  { typeName: 'CockpitBriefTokens', reader: 'object' },
  { typeName: 'CockpitBriefConsequence', reader: 'object' },
  { typeName: 'CockpitBriefOption', reader: 'object' },
  { typeName: 'CockpitBriefRecommendation', reader: 'object' },
  { typeName: 'CockpitBriefEvidence', reader: 'object' },
  { typeName: 'CockpitBriefRadarAxis', reader: 'object' },
  { typeName: 'CockpitBriefRadarSeries', reader: 'object' },
  { typeName: 'CockpitBriefRadarBlock', reader: 'object' },
  { typeName: 'CockpitBriefCompareTableRow', reader: 'object' },
  { typeName: 'CockpitBriefCompareTableBlock', reader: 'object' },
  { typeName: 'CockpitBriefDiffstatFile', reader: 'object' },
  { typeName: 'CockpitBriefDiffstatBlock', reader: 'object' },
  { typeName: 'CockpitBriefChecklistItem', reader: 'object' },
  { typeName: 'CockpitBriefChecklistBlock', reader: 'object' },
  { typeName: 'CockpitBriefTimelineEvent', reader: 'object' },
  { typeName: 'CockpitBriefTimelineBlock', reader: 'object' },
  { typeName: 'CockpitBriefGraphNode', reader: 'object' },
  { typeName: 'CockpitBriefGraphEdge', reader: 'object' },
  { typeName: 'CockpitBriefGraphBlock', reader: 'object' },
  { typeName: 'CockpitBriefCalloutBlock', reader: 'object' },
  { typeName: 'CockpitBriefBlock', reader: 'typeNames' },
  { typeName: 'CockpitBriefResponse', reader: 'object' },
];

/** Reads one row's type from an arbitrary source string (used for both ends). */
const readFromSource = (reader: SyncRow['reader'], source: string, typeName: string): string[] => {
  if (reader === 'union') return readLiteralUnionFromSource(source, typeName);
  if (reader === 'typeNames') return readTypeNameUnionFromSource(source, typeName);
  return readObjectKeysFromSource(source, typeName);
};

const readClient = (row: SyncRow): string[] =>
  readFromSource(row.reader, readFile(findClientDeclaration(row.typeName)), row.typeName);

const readServer = (row: SyncRow): string[] =>
  readFromSource(row.reader, readServerSource(), row.typeName);

/**
 * The difference between the two ends, spelled so a failure names the src side,
 * the type, and the exact member/field that is missing or extra.
 */
function describeDrift(row: SyncRow, client: string[], server: string[]): string {
  const srcOnly = client.filter((member) => !server.includes(member));
  const serverOnly = server.filter((member) => !client.includes(member));
  return (
    `${row.typeName}: src/shared/types.ts and server/shared/types/ must name the same ` +
    `${row.reader === 'object' ? 'fields' : 'members'}; ` +
    `src-only: [${srcOnly.join(', ')}]; server-only: [${serverOnly.join(', ')}]`
  );
}

describe('cockpit card type sync', () => {
  it('every row reads a non-empty declaration on both ends, so no comparison is vacuous', () => {
    for (const row of ROWS) {
      assert.ok(
        readClient(row).length > 0,
        `${row.typeName} must read a non-empty declaration under src/`,
      );
      assert.ok(
        readServer(row).length > 0,
        `${row.typeName} must read a non-empty declaration under server/shared/types/`,
      );
    }
  });

  it('(a) every union row (literal or type-name) names the same members on both ends', () => {
    for (const row of ROWS.filter((candidate) => candidate.reader !== 'object')) {
      const client = readClient(row);
      const server = readServer(row);
      assert.deepEqual(client, server, describeDrift(row, client, server));
    }
  });

  it('(b) every object row names the same top-level fields on both ends', () => {
    for (const row of ROWS.filter((candidate) => candidate.reader === 'object')) {
      const client = readClient(row);
      const server = readServer(row);
      assert.deepEqual(client, server, describeDrift(row, client, server));
    }
  });

  it('contentRevision is an OPTIONAL field of the card and of the feedback on both ends', () => {
    // The comparison above passes when a field is deleted from BOTH ends at once, so the two
    // shapes this task adds it to are also pinned by name. Optional-ness is part of the pin: a
    // required field would read `contentRevision` (no `?`), and an old stored overlay or a card
    // with no locally resolved summary must still type-check.
    for (const typeName of ['CockpitCard', 'CockpitCardFeedback']) {
      const row = ROWS.find((candidate) => candidate.typeName === typeName);
      assert.ok(row, `${typeName} must be in the comparison table`);
      assert.ok(
        readClient(row).includes('contentRevision?'),
        `${typeName} must declare \`contentRevision?\` under src/`,
      );
      assert.ok(
        readServer(row).includes('contentRevision?'),
        `${typeName} must declare \`contentRevision?\` under server/shared/types/`,
      );
    }
  });

  it('the provider diagnostic carries the same nine fields on both ends, with the right optionality', () => {
    // The generic object comparison passes when a field is deleted from BOTH ends at once, so
    // the shape the card wall's degraded state reads is also pinned by name. The last three are
    // optional on purpose: only a salvaged (cut) reading states them.
    const row = ROWS.find((candidate) => candidate.typeName === 'CockpitCardProviderDiagnostic');
    assert.ok(row, 'CockpitCardProviderDiagnostic must be in the comparison table');
    const expected = [
      'cached',
      'cards',
      'completeLines?',
      'ok',
      'provider',
      'reason',
      'skippedLines',
      'truncated?',
      'truncatedTailBytes?',
    ];
    assert.deepEqual(readClient(row), expected, 'src/shared/types.ts must declare the nine fields');
    assert.deepEqual(readServer(row), expected, 'server/shared/types/ must declare the nine fields');
  });

  it('false-form: deleting `expired` on the src side names the src file and the literal', () => {
    // The declaration moved with the shared-types domain split, so locate it by name rather
    // than pinning `src/shared/types.ts` (now a re-export barrel).
    const srcTypes = readFile(findClientDeclaration('CockpitCardState'));
    const mutated = srcTypes.replace(
      "export type CockpitCardState = 'open' | 'resolved' | 'expired';",
      "export type CockpitCardState = 'open' | 'resolved';",
    );
    assert.notEqual(mutated, srcTypes, 'the state-union mutation must apply to the in-memory copy');

    const row = ROWS.find((candidate) => candidate.typeName === 'CockpitCardState');
    assert.ok(row, 'CockpitCardState must be in the comparison table');
    const client = readFromSource('union', mutated, 'CockpitCardState');
    const server = readServer(row);
    assert.notDeepEqual(client, server, 'deleting a src-side literal must fail the comparison');

    const message = describeDrift(row, client, server);
    assert.match(message, /src\/shared\/types\.ts/, 'the failure message must name the src file');
    assert.match(message, /expired/, 'the failure message must name the deleted literal');
  });

  it('false-form: deleting `fallback` from the brief status union names the src file and the literal', () => {
    // Same reason as the card-state false form: locate the declaration by name.
    const srcTypes = readFile(findClientDeclaration('CockpitBriefStatus'));
    const mutated = srcTypes.replace(
      "export type CockpitBriefStatus = 'generated' | 'fallback';",
      "export type CockpitBriefStatus = 'generated';",
    );
    assert.notEqual(mutated, srcTypes, 'the brief-status mutation must apply to the in-memory copy');

    const row = ROWS.find((candidate) => candidate.typeName === 'CockpitBriefStatus');
    assert.ok(row, 'CockpitBriefStatus must be in the comparison table');
    const client = readFromSource('union', mutated, 'CockpitBriefStatus');
    const server = readServer(row);
    assert.notDeepEqual(client, server, 'deleting a src-side brief status member must fail');

    const message = describeDrift(row, client, server);
    assert.match(message, /src\/shared\/types\.ts/, 'the failure message must name the src file');
    assert.match(message, /fallback/, 'the failure message must name the deleted literal');
  });

  it('false-form: adding a server-side field names the field', () => {
    const serverTypes = readServerSource();
    const mutated = serverTypes.replace(
      'export type CockpitCard = {\n',
      'export type CockpitCard = {\n  urgent: boolean;\n',
    );
    assert.notEqual(mutated, serverTypes, 'the object mutation must apply to the in-memory copy');

    const row = ROWS.find((candidate) => candidate.typeName === 'CockpitCard');
    assert.ok(row, 'CockpitCard must be in the comparison table');
    const client = readClient(row);
    const server = readFromSource('object', mutated, 'CockpitCard');
    assert.notDeepEqual(client, server, 'adding a server-side field must fail the comparison');
    assert.match(describeDrift(row, client, server), /urgent/, 'the failure message must name the added field');
  });
});
