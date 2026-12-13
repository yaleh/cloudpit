import type { ProviderModelsDefinition } from '@/shared/types.js';

/**
 * The test-only provider's id.
 *
 * Deliberately NOT a member of the `LLMProvider` union: the union is the
 * product's declaration of the providers a user can select, and this one exists
 * only so a change-impact criterion can add a provider and measure how far the
 * edit spreads. Keeping it out of the union is what makes "production does not
 * show it" a fact about the type, not a filter someone has to remember.
 */
export const FAKE_PROVIDER_ID = 'fake';

/**
 * The descriptor row a test fixture registry would carry for this provider.
 *
 * The product's descriptor table lives in the frontend (`src/shared/constants`)
 * and is keyed by `LLMProvider`, so registering the fixture there would either
 * widen the union or add a production UI entry. The row therefore lives with
 * the fixture and states `testOnly` itself: it is the row an eventual
 * registry-driven descriptor seam would consume, and nothing in the product
 * reads it today.
 */
export type FakeProviderDescriptor = {
  id: typeof FAKE_PROVIDER_ID;
  displayName: string;
  messageLabelKey: string;
  /** Never rendered by a production surface; this row is reachable from tests only. */
  testOnly: true;
};

export const FAKE_PROVIDER_DESCRIPTOR: FakeProviderDescriptor = {
  id: FAKE_PROVIDER_ID,
  displayName: 'Fake',
  messageLabelKey: 'messageTypes.fake',
  testOnly: true,
};

/** Static catalog: reading it never consults a CLI, a file or the network. */
export const FAKE_PREDEFINED_MODELS: ProviderModelsDefinition = {
  OPTIONS: [
    {
      value: 'fake-standard',
      label: 'Fake Standard',
      description: 'Static fixture model; no CLI or network is consulted.',
    },
    {
      value: 'fake-fast',
      label: 'Fake Fast',
      description: 'Second static fixture row, so ordering and lookup are exercised.',
    },
  ],
  DEFAULT: 'fake-standard',
};

/**
 * One raw transcript row in the fixture's own dialect.
 *
 * The fixture owns its row shape so `normalizeMessage` has something real to
 * read: the contract test drives the raw row through the same entry point a
 * provider dialect uses, rather than asserting against the normalized output it
 * handed itself.
 */
export type FakeTranscriptRow = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
};

/** The fixture conversation `fetchHistory` serves; two turns, no tool rows. */
export const FAKE_TRANSCRIPT_ROWS: readonly FakeTranscriptRow[] = [
  {
    id: 'fake-row-1',
    role: 'user',
    text: 'Fixture prompt',
    timestamp: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'fake-row-2',
    role: 'assistant',
    text: 'Fixture answer',
    timestamp: '2026-01-01T00:00:05.000Z',
  },
];

/** Reads an unknown value as a fixture row, or `null` for anything else. */
export function readFakeTranscriptRow(raw: unknown): FakeTranscriptRow | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }

  const record = raw as Record<string, unknown>;
  const { id, role, text, timestamp } = record;
  if (typeof id !== 'string' || (role !== 'user' && role !== 'assistant')) {
    return null;
  }
  if (typeof text !== 'string' || typeof timestamp !== 'string') {
    return null;
  }

  return { id, role, text, timestamp };
}
