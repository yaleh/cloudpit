/**
 * Why the panel's canvas is empty — a pure, view-scoped explanation.
 *
 * The empty state used to name the session's UNRESOLVED file seeds as the reason
 * nothing was drawn. Those are session-level facts: they say the transcript
 * mentioned files the merged analysis index does not carry, not why THIS view
 * lost its nodes. On the reported session the default element filter hid 107
 * functions (5 of them mentioned by the session) and the analysis was fine —
 * naming an unrelated session-level "cache miss" made the blank canvas look like
 * a broken analysis.
 *
 * This module classifies the VIEW-level cause, in priority order:
 *
 *   filter-hidden → relation-hidden → isolated-hidden → detail-cut →
 *   seeds-unresolved → no-seeds → granularity-empty
 *
 * The first three read the same `hidden` reading the readout already states, so
 * the empty state and the expanded readout can never disagree. `seeds-unresolved`
 * and `no-seeds` are the honest fallback when the filter removed nothing; the
 * unresolved names remain available as a `sessionNote` SUBSET, never as the
 * primary cause whenever a view-level cause exists.
 *
 * Pure: no React, no DOM, no translation runtime. The caller passes localized
 * labels; the defaults here are the English readings the unit test pins.
 */
import {
  ARCHITECTURE_DEFAULT_FILTER,
  ARCHITECTURE_ELEMENT_KINDS,
  filtersEqual,
  type ArchitectureElementRelationFilter,
  type ArchitectureFilterHidden,
} from '@/modules/architecture/dom/readout/elementRelationFilter';
import type { ArchitectureEntityKind } from '@/modules/architecture/dom/rendererContract';

/** The granularity the empty canvas is showing. */
export type EmptyStateGranularity = 'file' | 'entity';

/** The view-level reason the canvas has nothing to draw. */
export type EmptyStateCauseKind =
  | 'filter-hidden'
  | 'relation-hidden'
  | 'isolated-hidden'
  | 'detail-cut'
  | 'seeds-unresolved'
  | 'no-seeds'
  | 'granularity-empty';

/** The one-click recovery the empty state offers, as data the view renders. */
export type EmptyStateAction =
  | {
      readonly kind: 'show-mentioned';
      readonly count: number;
      readonly mentionedKinds: readonly ArchitectureEntityKind[];
    }
  | { readonly kind: 'show-all' }
  | { readonly kind: 'reset-filters' }
  | { readonly kind: 'switch-granularity'; readonly to: EmptyStateGranularity; readonly count: number };

/** The classifier's answer: cause, view-scoped primary reading, actions, secondary note. */
export type EmptyStateCauseResult = {
  readonly kind: EmptyStateCauseKind;
  /** The view-level reading; `null` when the base title already says everything. */
  readonly primary: string | null;
  readonly actions: readonly EmptyStateAction[];
  /** Session-level reading (names the analysis could not place), empty when none. */
  readonly sessionNote: string;
};

/**
 * Localized labels. Every field is optional so the classifier's English defaults
 * are the unit-test reading and a caller only overrides what it translates.
 */
export type EmptyStateCauseLabels = {
  readonly kindLabel?: (kind: ArchitectureEntityKind) => string;
  readonly mentionedInKind?: (count: number) => string;
  readonly relationTypeLabel?: (relationType: string) => string;
  readonly relationPart?: (count: number, kindLabel: string) => string;
  readonly isolatedPart?: (count: number) => string;
  readonly detailCut?: (count: number) => string;
  readonly seedsUnresolved?: string;
  readonly sessionNote?: (names: string) => string;
  readonly more?: (count: number) => string;
  /** How many names the session note lists before folding the rest into a count. */
  readonly unresolvedLimit?: number;
};

/** The classifier's input: the readings `ArchitecturePanel` already holds. */
export type EmptyStateCauseInput = {
  readonly drawnEmpty: boolean;
  readonly hasSeeds: boolean;
  readonly granularity: EmptyStateGranularity;
  readonly hidden: ArchitectureFilterHidden;
  readonly detailReading?: { readonly shown: number; readonly totalInScope: number };
  readonly alternateTotal?: number;
  readonly unresolved: {
    readonly files: readonly string[];
    readonly identifiers: readonly string[];
  };
  /** The selection in force; decides whether "Reset filters" is a real recovery. */
  readonly filter?: ArchitectureElementRelationFilter;
  readonly labels?: EmptyStateCauseLabels;
};

/** The shipped "…and N more" tail for a capped name list. */
const DEFAULT_UNRESOLVED_LIMIT = 5;

/** English plural of one element kind, matching the readout's lower-case nouns. */
function defaultKindLabel(kind: ArchitectureEntityKind): string {
  switch (kind) {
    case 'class':
      return 'classes';
    case 'interface':
      return 'interfaces';
    case 'enum':
      return 'enums';
    case 'abstract':
      return 'abstract classes';
    case 'function':
      return 'functions';
    default:
      return 'others';
  }
}

/** The one English reading the readout and the empty state share, unless overridden. */
function defaultMentionedInKind(count: number): string {
  return `${count} mentioned in this session`;
}

/** The default relation noun: the raw type, which the panel already prints. */
function defaultRelationTypeLabel(relationType: string): string {
  return relationType;
}

/** The default relation part: `54 call relations`. */
function defaultRelationPart(count: number, kindLabel: string): string {
  return `${count} ${kindLabel} relations`;
}

/** The default isolated-node part. */
function defaultIsolatedPart(count: number): string {
  return `${count} isolated nodes`;
}

/** The default detail-cut reading. */
function defaultDetailCut(count: number): string {
  return `${count} hidden by the detail level`;
}

/** The default "…and N more" tail. */
function defaultMore(count: number): string {
  return `…and ${count} more`;
}

/** The default session-note sentence (scope-accurate: a source-graph gap, not a cache-miss claim). */
function defaultSessionNote(names: string): string {
  return `Files and names mentioned in this session are not part of the analyzed source graph: ${names}`;
}

/**
 * The hidden KIND parts, one string per kind: `107 functions` plus, for a kind
 * the session mentioned, `(5 mentioned in this session)`.
 *
 * This is the SINGLE formatter: `architecturePanelReadout.tsx` passes its
 * localized `kindLabel`/`mentionedInKind` and this classifier uses the English
 * defaults, so the empty state and the expanded readout cannot drift.
 */
export function formatHiddenKindParts(
  hidden: ArchitectureFilterHidden,
  labels?: Pick<EmptyStateCauseLabels, 'kindLabel' | 'mentionedInKind'>,
): string[] {
  const kindLabel = labels?.kindLabel ?? defaultKindLabel;
  const mentionedInKind = labels?.mentionedInKind ?? defaultMentionedInKind;
  const mentionedByKind = hidden.mentionedByKind ?? {};
  return Object.entries(hidden.byKind)
    .filter(([, count]) => (count ?? 0) > 0)
    .map(([kind, count]) => {
      const label = `${String(count)} ${kindLabel(kind as ArchitectureEntityKind)}`;
      const mentioned = mentionedByKind[kind as ArchitectureEntityKind] ?? 0;
      if (mentioned <= 0) return label;
      return `${label} (${mentionedInKind(mentioned)})`;
    });
}

/** The hidden RELATION parts, one string per relation type: `54 call relations`. */
export function formatHiddenRelationParts(
  hidden: ArchitectureFilterHidden,
  labels?: Pick<EmptyStateCauseLabels, 'relationTypeLabel' | 'relationPart'>,
): string[] {
  const relationTypeLabel = labels?.relationTypeLabel ?? defaultRelationTypeLabel;
  const relationPart = labels?.relationPart ?? defaultRelationPart;
  return Object.entries(hidden.byRelation)
    .filter(([, count]) => count > 0)
    .map(([type, count]) => relationPart(count, relationTypeLabel(type)));
}

/** The hidden kinds the session directly mentioned, in the element-axis order. */
export function mentionedKindsOf(hidden: ArchitectureFilterHidden): ArchitectureEntityKind[] {
  return ARCHITECTURE_ELEMENT_KINDS.filter(
    (kind) => (hidden.mentionedByKind?.[kind] ?? 0) > 0,
  );
}

/** How many hidden entities the session named, across every kind. */
export function mentionedTotalOf(hidden: ArchitectureFilterHidden): number {
  return mentionedKindsOf(hidden).reduce(
    (total, kind) => total + (hidden.mentionedByKind?.[kind] ?? 0),
    0,
  );
}

/** Whether any kind was hidden (ignoring a relation/isolated-only cut). */
function hidesKind(hidden: ArchitectureFilterHidden): boolean {
  return Object.values(hidden.byKind).some((count) => (count ?? 0) > 0);
}

/** Whether any relation was hidden. */
function hidesRelation(hidden: ArchitectureFilterHidden): boolean {
  return Object.values(hidden.byRelation).some((count) => count > 0);
}

/** Whether the filter reading removed anything at all. */
function hidesAnything(hidden: ArchitectureFilterHidden): boolean {
  return hidesKind(hidden) || hidesRelation(hidden) || hidden.isolated > 0;
}

/** The capped, joined session-level name list. */
function formatSessionNote(
  unresolved: EmptyStateCauseInput['unresolved'],
  labels?: EmptyStateCauseLabels,
): string {
  const names = [...unresolved.files, ...unresolved.identifiers];
  if (names.length === 0) return '';
  const limit = labels?.unresolvedLimit ?? DEFAULT_UNRESOLVED_LIMIT;
  const shown = names.slice(0, limit);
  const rest = names.length - shown.length;
  const more = labels?.more ?? defaultMore;
  const list = rest === 0 ? shown.join(', ') : `${shown.join(', ')} ${more(rest)}`;
  const sentence = labels?.sessionNote ?? defaultSessionNote;
  return sentence(list);
}

/**
 * Classify why the drawn graph is empty.
 *
 * The order is the contract: a view-level cut is always the primary cause when
 * one exists, so a session-level unresolved hint can never masquerade as the
 * reason the graph is blank. A file view has no element kinds, so it never
 * reads `byKind` (that would print an entity-kind sentence over a file graph).
 */
export function classifyEmptyStateCause(input: EmptyStateCauseInput): EmptyStateCauseResult {
  const { hidden, granularity, labels } = input;
  const filter = input.filter ?? ARCHITECTURE_DEFAULT_FILTER;
  const alternateTotal = input.alternateTotal ?? 0;
  const unresolved = input.unresolved;
  const sessionNote = formatSessionNote(unresolved, labels);

  const actions: EmptyStateAction[] = [];
  if (granularity === 'entity') {
    const mentionedKinds = mentionedKindsOf(hidden);
    if (mentionedKinds.length > 0) {
      actions.push({ kind: 'show-mentioned', count: mentionedTotalOf(hidden), mentionedKinds });
    }
  }
  if (hidesAnything(hidden)) actions.push({ kind: 'show-all' });
  // "Reset filters" is a no-op when the selection already IS the shipped
  // default; offering it there would be a control that changes nothing.
  if (!filtersEqual(filter, ARCHITECTURE_DEFAULT_FILTER)) actions.push({ kind: 'reset-filters' });
  if (alternateTotal > 0) {
    actions.push({
      kind: 'switch-granularity',
      to: granularity === 'entity' ? 'file' : 'entity',
      count: alternateTotal,
    });
  }

  if (granularity === 'entity' && hidesKind(hidden)) {
    return {
      kind: 'filter-hidden',
      primary: formatHiddenKindParts(hidden, labels).join(' · '),
      actions,
      sessionNote,
    };
  }
  if (hidesRelation(hidden)) {
    return {
      kind: 'relation-hidden',
      primary: formatHiddenRelationParts(hidden, labels).join(' · '),
      actions,
      sessionNote,
    };
  }
  if (hidden.isolated > 0) {
    const isolatedPart = labels?.isolatedPart ?? defaultIsolatedPart;
    return { kind: 'isolated-hidden', primary: isolatedPart(hidden.isolated), actions, sessionNote };
  }
  const detailReading = input.detailReading;
  if (detailReading !== undefined && detailReading.totalInScope > detailReading.shown) {
    const detailCut = labels?.detailCut ?? defaultDetailCut;
    return {
      kind: 'detail-cut',
      primary: detailCut(detailReading.totalInScope - detailReading.shown),
      actions,
      sessionNote,
    };
  }
  if (unresolved.files.length + unresolved.identifiers.length > 0) {
    return {
      kind: 'seeds-unresolved',
      primary: labels?.seedsUnresolved
        ?? 'The files and names this session mentioned are not part of the analyzed source graph.',
      actions,
      sessionNote,
    };
  }
  if (!input.hasSeeds) {
    return { kind: 'no-seeds', primary: null, actions, sessionNote };
  }
  return { kind: 'granularity-empty', primary: null, actions, sessionNote };
}
