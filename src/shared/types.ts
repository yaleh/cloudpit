/**
 * The shared type surface. Each domain lives in its own leaf module under `types/` and is
 * re-exported here, so every existing `import type … from '@/shared/types'` keeps working
 * unchanged. Declarations that read a sibling type-only leaf in this directory
 * (`replySuggestionsType`, `diagnosticsType`) stay here: moving them under `types/` would
 * make that leaf import back into `src/shared` and close a directory cycle.
 */
import type { ReplySuggestionsFailure } from '@/shared/replySuggestionsType';

export * from '@/shared/types/providerModels';
export * from '@/shared/types/providerApprovals';
export * from '@/shared/types/projectsSessions';
export * from '@/shared/types/quay';
export * from '@/shared/types/uiFrames';
export * from '@/shared/types/sessionActivity';
export * from '@/shared/types/chatMessages';
export * from '@/shared/types/sessionHosts';
export * from '@/shared/types/chatComposer';
export * from '@/shared/types/filesAndGit';
export * from '@/shared/types/mcpPlugins';
export * from '@/shared/types/workspace';
export * from '@/shared/types/settings';
export * from '@/shared/types/sidebar';
export * from '@/shared/types/skillsTasks';
export * from '@/shared/types/cockpitHub';
export * from '@/shared/types/cockpitCards';
export * from '@/shared/types/cockpitBrief';

//----------------- COMPOSER CHIP STRIP ------------

/**
 * Where one composer chip came from.
 *
 * The three built-in sources are fixed by the strip's order. The trailing
 * `string & {}` keeps those literals autocompleted while letting a source be
 * registered from data alone (the accept contract's synthetic source does this),
 * because the accept entry looks every source up in
 * `SUGGESTION_CHIP_ACCEPT_SOURCES` rather than branching on the name.
 */
export type SuggestionChipSource = 'quoted' | 'model' | 'habit' | (string & {});

/**
 * One chip after the three sources have been merged, deduplicated and ordered.
 *
 * Used by the composer's chip strip and by the accept-descriptor record that
 * decides how each source's acceptance behaves.
 */
export type SuggestionChip = {
  /** Stable React key and option-id suffix: `<source>-<index>`. */
  id: string;
  /** The complete text a click fills into the draft — never the truncated label. */
  text: string;
  /** The source id that selects this chip's accept descriptor. */
  source: SuggestionChipSource;
  /** Index within its own source; the model index is what `picked` reports. */
  index: number;
};

/**
 * The composer chip strip's whole state and callbacks, produced once by the chip
 * hook and handed to `ChatComposer` as a single prop.
 *
 * It exists so the composer takes one object instead of a dozen separate chip
 * props: the strip's visibility, keyboard selection, listbox id, merged chips,
 * the single accept callback, and the Suggest control's enabled/loading/request
 * plus the expansion row all travel together. Consumers are `ChatComposer` and
 * `ChatInterface`.
 */
export type ComposerChipStrip = {
  /** Every display condition holds and at least one chip exists. */
  visible: boolean;
  /** The chip the keyboard is on, or null. Mirrored into `aria-activedescendant`. */
  selectedIndex: number | null;
  /** The listbox id from the chip hook; each option id is derived from it. */
  listId: string;
  /** The merged strip (quoted > model > habit). */
  chips: readonly SuggestionChip[];
  /** The one acceptance entry: fills the chip's text, never sends. */
  onAccept: (chip: SuggestionChip) => void;
  /** Whether the reply-suggestions feature is on and has a message to draw from. */
  suggestionsEnabled: boolean;
  /**
   * Whether a live transcript selection exists — the same reading that draws the
   * quoted chip. `ChatComposer` marks the Suggest control with it while the draft is
   * empty, so a press visibly means "draw around the selected passage". Optional so a
   * hand-built strip stub reads as "no selection" rather than needing a new field.
   */
  hasTranscriptSelection?: boolean;
  /** A Suggest draw is in flight. */
  suggestionsLoading: boolean;
  /** Asks for a whole new batch; resolves false when the draw failed. */
  onRequestSuggestions: () => void | Promise<boolean>;
  /**
   * The failed model draw this session is showing, or null. The composer renders
   * the inline notice from it; a success clears it in the controller.
   */
  suggestionFailure?: ReplySuggestionsFailure | null;
  /** True once the person dismissed the notice for this session; the row hides. */
  suggestionFailureDismissed?: boolean;
  /** How many consecutive failures the current episode has seen. */
  suggestionFailureCount?: number;
  /** Hides the failure notice for the rest of this session (the episode is kept). */
  onDismissSuggestionFailure?: () => void;
  /** The expansion experiment's variant/response chips for the draft in the box. */
  expansionChips: readonly string[];
  /** Accepts one variant/response chip: replaces the body, keeping a `> quote` prefix. */
  onAcceptExpansionChip: (text: string, index: number) => void;
};

//----------------- REPLY SUGGESTIONS ------------
// Wire types live in a type-only leaf beside the API readers (see that file); this barrel
// re-exports them so existing `@/shared/types` imports are unchanged.

export type {
  ReplySuggestionsEventInput,
  ReplySuggestionsEventName,
  ReplySuggestionsExpansionSource,
  ReplySuggestionsFailure,
  ReplySuggestionsFailureCategory,
  ReplySuggestionsLastFailure,
  ReplySuggestionsRequest,
  ReplySuggestionsResult,
  ReplySuggestionsState,
  ReplySuggestionsStatus,
  ReplySuggestionsSuggestResponse,
} from '@/shared/replySuggestionsType';

//----------------- DIAGNOSTICS ------------
// The Settings diagnostics read model lives in its own type-only leaf for the same
// reason the reply-suggestions wire does; this barrel re-exports it unchanged.
export type {
  DiagnosticsFailure,
  DiagnosticsFeature,
  DiagnosticsFailuresResponse,
  DiagnosticsFeaturesResponse,
  DiagnosticsFeatureState,
  LogLine,
  LogLineLevel,
  LogSource,
  LogSourcesResponse,
  LogsResponse,
  LogWindow,
} from '@/shared/diagnosticsType';
