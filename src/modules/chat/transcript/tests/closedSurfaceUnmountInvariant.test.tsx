/**
 * The transcript's closed disclosures all obey one invariant: closed means the
 * body is not in the document.
 *
 * WHY THIS FILE EXISTS. `gap-chat-closed-collapsible-body-readable-text` fixed
 * the shared `CollapsibleContent`, which used to keep `{children}` mounted and
 * hide them with `grid-rows-[0fr]` / `overflow-hidden`. That paints nothing but
 * leaves the text in `textContent`, in snapshots and in the accessibility tree —
 * so a folded raw-parameter block stayed copyable and screen-readable. The same
 * class of leak existed in the other folds the transcript draws: a native
 * `<details>` (compaction summary, Monitor events, error details) hides its body
 * with the UA's own rendering while the DOM keeps every word, and a component can
 * always regrow the old shape by mounting a body under a zero-height utility.
 *
 * WHAT IS HELD HERE, in three layers:
 *
 *   1. an inventory test — the disclosure surfaces of `src/modules/chat/transcript`
 *      and the transcript's tool renderers are listed in
 *      `closedSurfaceInventory.ts`, each with the source evidence of its unmount
 *      branch. A component in scope that grows a disclosure signal (`aria-expanded`,
 *      `<details`, `CollapsibleContent`, `TranscriptDetails`, a zero-height
 *      hide utility) without an inventory entry fails the scan, so the next fold
 *      cannot be added unregistered.
 *   2. product-component tests — each surface is rendered from the shipped
 *      component, closed; its body marker is asserted absent from `textContent`
 *      (or its body node absent), opened, asserted present, closed again,
 *      asserted gone again. The reading is the DOM the user gets, not a call
 *      tally.
 *   3. the false arms — a deliberately bad component (`overflow-hidden` +
 *      `grid-rows-[0fr]` with the children still mounted) must fail the same
 *      contract, and a plain non-disclosure row must not be flagged by the
 *      scanner. Without both, "it passes" could mean "the contract checks
 *      nothing" or "everything with `overflow-hidden` is flagged".
 *
 * jsdom lays nothing out, so geometry is not the witness here: a zero-height
 * mounted body is detected by the text it still carries, which is exactly the
 * defect. The real-browser traversal (DOM text readings + screenshots) is the
 * task's separate evidence pass.
 *
 * Run: bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { act, fireEvent, render } from '@testing-library/react';
import i18next from 'i18next';
import { useState } from 'react';
import { initReactI18next } from 'react-i18next';
import { describe, it, vi } from 'vitest';

// Type-only module aliases, so the hoisted mock factory can name the module's type without a
// runtime import.
import type * as SessionHostsModule from '@/shared/hooks/useSessionHosts';
import enChat from '@/modules/i18n/locales/en/chat.json';
import type { ChatMessage, SessionHostsSnapshot, ToolGroupItem, WorkSegment } from '@/shared/types';
import { TRANSCRIPT_CLOSED_SURFACES } from '@/modules/chat/transcript/closedSurfaceInventory';
import { TranscriptDetails } from '@/modules/chat/transcript/TranscriptDetails';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import WorkSegmentRecord from '@/modules/chat/transcript/WorkSegmentRecord';
import { MemoryCitations } from '@/modules/chat/transcript/MemoryCitations';
import ResidentSessionBadge from '@/modules/chat/transcript/ResidentSessionBadge';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/modules/chat/transcript/Reasoning';
import ToolGroupContainer from '@/modules/chat/transcript/ToolGroupContainer';
import { CollapsibleSection } from '@/modules/chat/tools/CollapsibleSection';
import { CollapsibleDisplay } from '@/modules/chat/tools/CollapsibleDisplay';
import { PlanDisplay } from '@/modules/chat/tools/PlanDisplay';
import { SubagentPanel } from '@/modules/chat/tools/SubagentPanel';
import { BashCommandDisplay } from '@/modules/chat/tools/BashCommandDisplay';
import { ToolErrorDisplay } from '@/modules/chat/tools/ToolErrorDisplay';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/shared/ui';

vi.mock('@/shared/api', () => ({
  api: { providers: { sessionTokenUsage: () => Promise.resolve({ ok: false, json: async () => ({}) }) } },
}));

/**
 * The resident badge reads its snapshot from `useSessionHosts`; the rest of that
 * module (the pure `find*` / `readResidentProcessState` readings) stays real.
 */
const residentHarness = vi.hoisted(() => ({ snapshot: null as unknown as SessionHostsSnapshot }));

vi.mock('@/shared/hooks/useSessionHosts', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionHostsModule>();
  return {
    ...actual,
    useSessionHosts: () => ({
      snapshot: residentHarness.snapshot,
      error: null,
      loading: false,
      refresh: async () => {},
      start: async () => {},
      close: async () => {},
      forceClose: async () => {},
    }),
  };
});

/** The badge's panel is a portal; its content is replaced with a single marker, so the disclosure's mount is what is read. */
vi.mock('@/modules/chat/transcript/ResidentStatusBar', async () => {
  const React = await import('react');
  return { default: () => React.createElement('div', null, 'CLOSED-SURFACE-RESIDENT-PANEL-BODY') };
});

await i18next.use(initReactI18next).init({
  lng: 'en',
  // Off on purpose: a key that never reached the bundle must render as the key
  // (a red) rather than be masked by English copy.
  fallbackLng: false,
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: enChat } },
  interpolation: { escapeValue: false },
});

const ROOT = process.cwd();
const INVENTORY_FILE = 'src/modules/chat/transcript/closedSurfaceInventory.ts';
const SCAN_DIRS = ['src/modules/chat/transcript', 'src/modules/chat/tools'];
const SCAN_FILES = ['src/shared/ui/Collapsible.tsx'];

/** A disclosure signal: something that makes a component a candidate closed surface. */
const SIGNALS: Array<{ id: string; pattern: RegExp }> = [
  { id: 'aria-expanded', pattern: /\baria-expanded\b/ },
  { id: 'details-element', pattern: /<details\b/ },
  { id: 'CollapsibleContent', pattern: /\bCollapsibleContent\b/ },
  { id: 'TranscriptDetails', pattern: /\bTranscriptDetails\b/ },
  // The bypass shape: the old defect's zero-height hide utility.
  { id: 'zero-height-hide', pattern: /grid-rows-\[0fr\]|max-h-0(?![.\w])/ },
];

/** Removes comments so a sentence *about* `grid-rows-[0fr]` is not read as a use of it. */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

/** The signal ids a source file exhibits. Pure, so the false arms can drive it with fixture text. */
function disclosureSignals(source: string): string[] {
  const code = stripComments(source);
  return SIGNALS.filter((signal) => signal.pattern.test(code)).map((signal) => signal.id);
}

function listScannedFiles(): string[] {
  const files: string[] = [];
  const walk = (relativeDir: string) => {
    for (const entry of readdirSync(path.join(ROOT, relativeDir), { withFileTypes: true })) {
      const relative = path.join(relativeDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'tests' || entry.name === '__tests__') continue;
        walk(relative);
      } else if (entry.isFile() && relative.endsWith('.tsx') && !relative.endsWith('.test.tsx')) {
        files.push(relative);
      }
    }
  };
  for (const dir of SCAN_DIRS) walk(dir);
  return [...files, ...SCAN_FILES];
}

const readSource = (relative: string): string => readFileSync(path.join(ROOT, relative), 'utf8');

/* ────────────────────────────────────────────────────────────────────────────
 * 1. Inventory: every signal is registered, and every entry's evidence is real
 * ──────────────────────────────────────────────────────────────────────────── */

describe('the transcript disclosure inventory', () => {
  it('lists every disclosure signal in scope — a new fold without an entry fails', () => {
    const registered = new Set(TRANSCRIPT_CLOSED_SURFACES.flatMap((surface) => surface.files));
    const unregistered: string[] = [];

    for (const file of listScannedFiles()) {
      if (file === INVENTORY_FILE) continue;
      const signals = disclosureSignals(readSource(file));
      if (signals.length > 0 && !registered.has(file)) {
        unregistered.push(`${file}: ${signals.join(', ')}`);
      }
    }

    assert.deepEqual(
      unregistered,
      [],
      `these transcript components grew a closed surface without an entry in ${INVENTORY_FILE}:\n${unregistered.join('\n')}`,
    );
  });

  it("each entry's source still carries the unmount branch it claims", () => {
    for (const surface of TRANSCRIPT_CLOSED_SURFACES) {
      assert.ok(surface.files.length > 0, `${surface.id} must name at least one source file`);
      for (const file of surface.files) {
        const source = readSource(file);
        for (const evidence of surface.unmountEvidence) {
          assert.ok(
            source.includes(evidence),
            `${surface.id}: ${file} no longer contains ${JSON.stringify(evidence)} — the closed body may be mounted again`,
          );
        }
      }
    }
  });

  it('no in-scope component hides a mounted body with a zero-height utility', () => {
    const offenders = listScannedFiles().filter((file) => {
      if (file === 'src/shared/ui/Collapsible.tsx') {
        // The shared primitive is the one legal use: its body is nulled, the utility only animates.
        return false;
      }
      return disclosureSignals(readSource(file)).includes('zero-height-hide');
    });

    assert.deepEqual(offenders, [], `zero-height hiding is the closed-surface bypass; use unmount instead:\n${offenders.join('\n')}`);
  });

  it('entry ids are unique and strategies are from the closed set', () => {
    const ids = TRANSCRIPT_CLOSED_SURFACES.map((surface) => surface.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate inventory id: ${ids.join(', ')}`);
    const known = new Set(['shared-primitive-unmount', 'conditional-render', 'native-details-controlled']);
    for (const surface of TRANSCRIPT_CLOSED_SURFACES) {
      assert.ok(known.has(surface.strategy), `${surface.id} has unknown strategy ${surface.strategy}`);
    }
  });
});

/* ────────────────────────────────────────────────────────────────────────────
 * 2. The runtime contract
 * ──────────────────────────────────────────────────────────────────────────── */

type ContractTarget = {
  root: HTMLElement;
  marker: string;
  /** When set, the body is read by this node's presence instead of by marker text (a header preview carries the same text). */
  bodySelector?: string;
};

function assertClosedBodyAbsent({ root, marker, bodySelector }: ContractTarget, where: string): void {
  if (bodySelector) {
    assert.equal(root.querySelector(bodySelector), null, `${where}: the closed body node ${bodySelector} is still mounted`);
    return;
  }
  assert.ok(
    !(root.textContent ?? '').includes(marker),
    `${where}: closed text still carries ${JSON.stringify(marker)}: ${JSON.stringify((root.textContent ?? '').slice(0, 300))}`,
  );
}

function assertOpenBodyPresent({ root, marker, bodySelector }: ContractTarget, where: string): void {
  if (bodySelector) {
    assert.ok(root.querySelector(bodySelector), `${where}: the opened body node ${bodySelector} is not mounted`);
    return;
  }
  assert.ok(
    (root.textContent ?? '').includes(marker),
    `${where}: opened text does not carry ${JSON.stringify(marker)}: ${JSON.stringify((root.textContent ?? '').slice(0, 300))}`,
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * 3. Product-component arms, one per surface
 * ──────────────────────────────────────────────────────────────────────────── */

const MARKERS = {
  shared: 'CLOSED-BODY-MARKER-SHARED-COLLAPSIBLE',
  reasoning: 'CLOSED-BODY-MARKER-REASONING',
  workSegment: 'CLOSED-BODY-MARKER-WORK-SEGMENT',
  toolGroup: 'CLOSED-BODY-MARKER-TOOL-GROUP',
  collapsibleSection: 'CLOSED-BODY-MARKER-COLLAPSIBLE-SECTION',
  collapsibleDisplay: 'CLOSED-BODY-MARKER-COLLAPSIBLE-DISPLAY',
  planDisplay: 'CLOSED-BODY-MARKER-PLAN-DISPLAY',
  subagent: 'CLOSED-BODY-MARKER-SUBAGENT-PROMPT',
  bash: 'CLOSED-BODY-MARKER-BASH-OUTPUT',
  toolError: 'CLOSED-BODY-MARKER-TOOL-ERROR',
  memory: 'CLOSED-BODY-MARKER-MEMORY-SOURCE',
  resident: 'CLOSED-SURFACE-RESIDENT-PANEL-BODY',
  transcriptDetails: 'CLOSED-BODY-MARKER-TRANSCRIPT-DETAILS',
  compact: 'CLOSED-BODY-MARKER-COMPACTION',
  monitor: 'CLOSED-BODY-MARKER-MONITOR-EVENT',
  errorDetails: 'CLOSED-BODY-MARKER-ERROR-DETAIL',
} as const;

const baseMessage = {
  type: 'assistant',
  content: '',
  timestamp: '2026-12-09T00:00:00.000Z',
} as unknown as ChatMessage;

const segment: WorkSegment = {
  _isWorkSegment: true,
  key: 'closed-surface-segment',
  messages: [{ ...baseMessage, content: 'member', isThinking: true } as ChatMessage],
  preview: '',
};

const group: ToolGroupItem = {
  _isGroup: true,
  toolName: 'Bash',
  messages: [
    {
      ...baseMessage,
      type: 'assistant',
      isToolUse: true,
      toolName: 'Bash',
      toolId: 'closed-surface-group-tool',
      toolInput: JSON.stringify({ command: MARKERS.toolGroup }),
      toolStatus: 'completed',
    } as ChatMessage,
  ],
  timestamp: '2026-12-09T00:00:00.000Z',
  preview: '',
};

const residentSessionId = 'closed-surface-resident-session';
residentHarness.snapshot = {
  hosts: [
    {
      hostId: 'closed-surface-host',
      provider: 'claude',
      mode: 'resident',
      state: 'idle',
      pid: 4242,
      startedAt: Date.now() - 60_000,
      closeReason: null,
      closeDetail: '',
      bindings: [
        {
          appSessionId: residentSessionId,
          providerSessionId: 'closed-surface-provider-session',
          state: 'idle',
          leases: [],
          lastActivityAt: Date.now(),
          peerName: 'resident@closed-surface',
        },
      ],
    },
  ],
  sessions: [
    {
      appSessionId: residentSessionId,
      provider: 'claude',
      lifecycleMode: 'resident',
      running: false,
      reason: null,
    },
  ],
} as unknown as SessionHostsSnapshot;

/** Toggles a native `<details>` the way the browser reports it (jsdom does not toggle on a summary click). */
const toggleDetails = (details: HTMLDetailsElement): void => {
  details.open = !details.open;
  fireEvent(details, new Event('toggle'));
};

type ProductSurface = {
  id: string;
  marker: string;
  render: () => { root: HTMLElement; toggle: () => void };
  bodySelector?: string;
};

const productSurfaces: ProductSurface[] = [
  {
    id: 'shared-collapsible-content',
    marker: MARKERS.shared,
    render: () => {
      const view = render(
        <Collapsible>
          <CollapsibleTrigger>toggle shared</CollapsibleTrigger>
          <CollapsibleContent>
            <pre>{MARKERS.shared}</pre>
          </CollapsibleContent>
        </Collapsible>,
      );
      return { root: view.container, toggle: () => fireEvent.click(view.getByText('toggle shared')) };
    },
  },
  {
    id: 'reasoning-content',
    marker: MARKERS.reasoning,
    render: () => {
      const view = render(
        <Reasoning>
          <ReasoningTrigger />
          <ReasoningContent>
            <span>{MARKERS.reasoning}</span>
          </ReasoningContent>
        </Reasoning>,
      );
      return { root: view.container, toggle: () => fireEvent.click(view.getByRole('button')) };
    },
  },
  {
    id: 'work-segment-record',
    marker: MARKERS.workSegment,
    render: () => {
      const Harness = () => {
        const [expanded, setExpanded] = useState(false);
        return (
          <WorkSegmentRecord
            segment={segment}
            expanded={expanded}
            onToggle={setExpanded}
            renderMember={() => <span>{MARKERS.workSegment}</span>}
          />
        );
      };
      const view = render(<Harness />);
      return { root: view.container, toggle: () => fireEvent.click(view.container.querySelector('button') as Element) };
    },
  },
  {
    id: 'tool-group-container',
    marker: MARKERS.toolGroup,
    render: () => {
      const view = render(
        <ToolGroupContainer
          group={group}
          prevMessage={null}
          createDiff={() => []}
          getMessageKey={() => 'member'}
          provider="agy"
        />,
      );
      return { root: view.container, toggle: () => fireEvent.click(view.container.querySelector('button') as Element) };
    },
  },
  {
    id: 'collapsible-section',
    marker: MARKERS.collapsibleSection,
    render: () => {
      const view = render(
        <CollapsibleSection title="section">
          <span>{MARKERS.collapsibleSection}</span>
        </CollapsibleSection>,
      );
      return { root: view.container, toggle: () => fireEvent.click(view.container.querySelector('button') as Element) };
    },
  },
  {
    id: 'collapsible-display',
    marker: MARKERS.collapsibleDisplay,
    render: () => {
      const view = render(
        <CollapsibleDisplay toolName="Read" title="file" toolCategory="search">
          <span>{MARKERS.collapsibleDisplay}</span>
        </CollapsibleDisplay>,
      );
      return { root: view.container, toggle: () => fireEvent.click(view.container.querySelector('button') as Element) };
    },
  },
  {
    id: 'plan-display',
    marker: MARKERS.planDisplay,
    render: () => {
      const view = render(
        <PlanDisplay title="Plan" content={MARKERS.planDisplay} toolName="ExitPlanMode" />,
      );
      return { root: view.container, toggle: () => fireEvent.click(view.getByRole('button')) };
    },
  },
  {
    id: 'subagent-panel',
    marker: MARKERS.subagent,
    render: () => {
      const view = render(
        <SubagentPanel
          toolInput={JSON.stringify({
            subagent_type: 'Explore',
            description: 'explore the tree',
            prompt: MARKERS.subagent,
          })}
          createDiff={() => []}
        />,
      );
      return { root: view.container, toggle: () => fireEvent.click(view.container.querySelector('button') as Element) };
    },
  },
  {
    id: 'bash-command-display',
    marker: MARKERS.bash,
    render: () => {
      const view = render(<BashCommandDisplay command="echo hi" output={MARKERS.bash} />);
      return { root: view.container, toggle: () => fireEvent.click(view.container.querySelector('[role="button"]') as Element) };
    },
  },
  {
    id: 'tool-error-display',
    marker: MARKERS.toolError,
    // The closed header IS a one-line preview of the same sentence, so the body
    // is read by its node. The marker cannot distinguish them by design.
    bodySelector: '[data-tool-error-body]',
    render: () => {
      const view = render(<ToolErrorDisplay label="Error" content={MARKERS.toolError} />);
      return { root: view.container, toggle: () => fireEvent.click(view.container.querySelector('[role="button"]') as Element) };
    },
  },
  {
    id: 'memory-citations',
    marker: MARKERS.memory,
    render: () => {
      const view = render(<MemoryCitations citations={[{ source: MARKERS.memory, note: 'used here' }]} />);
      return { root: view.container, toggle: () => fireEvent.click(view.getByRole('button')) };
    },
  },
  {
    id: 'resident-session-badge',
    marker: MARKERS.resident,
    render: () => {
      render(<ResidentSessionBadge sessionId={residentSessionId} />);
      return {
        root: document.body,
        toggle: () => fireEvent.click(document.querySelector('[data-resident-badge]') as Element),
      };
    },
  },
  {
    id: 'transcript-details',
    marker: MARKERS.transcriptDetails,
    render: () => {
      const view = render(
        <TranscriptDetails summary="details">
          <span>{MARKERS.transcriptDetails}</span>
        </TranscriptDetails>,
      );
      return {
        root: view.container,
        toggle: () => toggleDetails(view.container.querySelector('details') as HTMLDetailsElement),
      };
    },
  },
  {
    id: 'message-compaction-summary',
    marker: MARKERS.compact,
    render: () => {
      const message = {
        ...baseMessage,
        type: 'assistant',
        content: '',
        compact: { phase: 'done' },
        compactSummary: MARKERS.compact,
      } as unknown as ChatMessage;
      const view = render(<MessageComponent message={message} prevMessage={null} createDiff={() => []} provider="agy" />);
      return {
        root: view.container,
        toggle: () => toggleDetails(view.container.querySelector('details') as HTMLDetailsElement),
      };
    },
  },
  {
    id: 'message-monitor-events',
    marker: MARKERS.monitor,
    render: () => {
      const message = {
        ...baseMessage,
        type: 'assistant',
        content: '',
        isMonitorCollapse: true,
        monitorTaskId: 'closed-surface-monitor',
        monitorDescription: 'watching the queue',
        monitorEventCount: 1,
        monitorEvents: [MARKERS.monitor],
        monitorStatus: 'completed',
      } as unknown as ChatMessage;
      const view = render(<MessageComponent message={message} prevMessage={null} createDiff={() => []} provider="agy" />);
      return {
        root: view.container,
        toggle: () => toggleDetails(view.container.querySelector('details') as HTMLDetailsElement),
      };
    },
  },
  {
    id: 'message-error-details',
    marker: MARKERS.errorDetails,
    render: () => {
      const message = {
        ...baseMessage,
        type: 'error',
        content: 'the request failed',
        errorCode: 'E_CLOSED_SURFACE',
        errorStatusCode: 500,
        errorDetails: { machine: MARKERS.errorDetails },
      } as unknown as ChatMessage;
      const view = render(<MessageComponent message={message} prevMessage={null} createDiff={() => []} provider="agy" />);
      return {
        root: view.container,
        toggle: () => toggleDetails(view.container.querySelector('details') as HTMLDetailsElement),
      };
    },
  },
];

describe('every transcript closed surface unmounts its body and restores it on reopen', () => {
  for (const surface of productSurfaces) {
    it(`${surface.id}: closed -> absent, open -> present, closed again -> absent`, () => {
      const { root, toggle } = surface.render();
      const target = { root, marker: surface.marker, bodySelector: surface.bodySelector };

      assertClosedBodyAbsent(target, `${surface.id} (closed)`);

      act(() => toggle());
      assertOpenBodyPresent(target, `${surface.id} (open)`);

      act(() => toggle());
      assertClosedBodyAbsent(target, `${surface.id} (closed again)`);
    });
  }
});

/* ────────────────────────────────────────────────────────────────────────────
 * 4. The false arms
 * ──────────────────────────────────────────────────────────────────────────── */

describe('the invariant is not vacuous and not over-broad', () => {
  it('rejects a zero-height mounted body (the old CollapsibleContent shape)', () => {
    const BadFold = () => (
      <div className="grid-rows-[0fr] overflow-hidden" style={{ maxHeight: 0 }}>
        <span>{MARKERS.shared}</span>
      </div>
    );
    const view = render(<BadFold />);

    assert.throws(
      () => assertClosedBodyAbsent({ root: view.container, marker: MARKERS.shared }, 'bad fold'),
      /closed text still carries/,
      'the contract must fail a body that is merely hidden, or it proves nothing',
    );
  });

  it('the scanner flags the zero-height bypass and does not flag a plain row', () => {
    const bypass = `
      export function Bad() {
        return <div className="grid-rows-[0fr] overflow-hidden"><span>SECRET</span></div>;
      }`;
    const plainRow = `
      export function Row({ label }: { label: string }) {
        return <div className="overflow-hidden rounded-lg"><span>{label}</span></div>;
      }`;

    assert.ok(disclosureSignals(bypass).includes('zero-height-hide'), 'a zero-height mounted body is the bypass the scan exists for');
    assert.deepEqual(
      disclosureSignals(plainRow),
      [],
      'a non-disclosure row with no hidden body must not be reported as a failed disclosure',
    );
  });
});
