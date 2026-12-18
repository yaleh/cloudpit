import { useEffect, useRef } from 'react';

import { Markdown, MessageCopyControl } from '@/modules/chat';
import {
  useDiscussionLanes,
  type DiscussionLaneInput,
  type DiscussionLaneMessage,
  type DiscussionLaneSendDecision,
} from '@/modules/discussions/hooks/useDiscussionLanes';

/**
 * The narrow-first main/discussion switcher.
 *
 * The base form is deliberately a SINGLE content area: both lines are listed on
 * top with their source anchor and the latest transcript line, and switching
 * shows one of them in the body. Wide side-by-side is a later enhancement, not
 * this module's default, so there is no layout branch to get wrong.
 *
 * The transcript itself is the shipped one: each message is rendered by
 * `Markdown` and carries the shipped `MessageCopyControl`, so a discussion looks
 * and copies exactly like the main transcript instead of growing a second
 * renderer. The discussion remains read-only — it has no draft input and no send
 * affordance, and the controller resolves any submit against its own lane.
 */
export type DiscussionLaneSwitcherProps = {
  lanes: readonly DiscussionLaneInput[];
  initialLaneId?: string;
  /** Override the `matchMedia` reading (used by the app shell and by tests). */
  narrow?: boolean;
  /** Called for the main line's submit; a discussion never reaches here. */
  onSend?: (decision: DiscussionLaneSendDecision, text: string) => void;
  onActiveLaneChange?: (laneId: string) => void;
};

function latestMessage(messages: readonly DiscussionLaneMessage[]): DiscussionLaneMessage | null {
  return messages.length > 0 ? messages[messages.length - 1] : null;
}

function previewText(message: DiscussionLaneMessage | null): string {
  if (!message) return 'No messages yet';
  const flat = message.content.replace(/\s+/g, ' ').trim();
  return flat.length > 120 ? `${flat.slice(0, 117)}...` : flat;
}

export function DiscussionLaneSwitcher({
  lanes,
  initialLaneId,
  narrow,
  onSend,
  onActiveLaneChange,
}: DiscussionLaneSwitcherProps) {
  const { controller, snapshot } = useDiscussionLanes({ lanes, initialLaneId, narrow });
  const activeLane = snapshot.lanes.find((lane) => lane.id === snapshot.activeLaneId) ?? snapshot.lanes[0] ?? null;
  const previewRef = useRef<HTMLDivElement | null>(null);
  const activeLaneId = activeLane?.id ?? null;
  const activeExpanded = activeLane?.expanded ?? false;
  const activeScrollTop = activeLane?.scrollTop ?? 0;

  // Restore the lane's own reading position when it becomes the visible line.
  // The state is the same value the last scroll event recorded, so writing it
  // back is a no-op while the user is scrolling that lane.
  useEffect(() => {
    const element = previewRef.current;
    if (element) {
      element.scrollTop = activeScrollTop;
    }
  }, [activeLaneId, activeExpanded, activeScrollTop]);

  const activate = (laneId: string) => {
    if (laneId === snapshot.activeLaneId) return;
    controller.setActiveLane(laneId);
    onActiveLaneChange?.(laneId);
  };

  const back = () => {
    controller.goBack();
    onActiveLaneChange?.(controller.getSnapshot().activeLaneId);
  };

  if (!activeLane) {
    return <section data-testid="discussion-lane-switcher" data-empty="true" />;
  }

  const handleSend = () => {
    onSend?.(controller.resolveSend(activeLane.id), activeLane.draft);
  };

  return (
    <section
      data-testid="discussion-lane-switcher"
      data-narrow={snapshot.narrow ? 'true' : 'false'}
      data-active-lane={snapshot.activeLaneId}
      className="flex min-h-0 flex-col gap-3"
    >
      <ul data-testid="discussion-lane-rows" className="flex flex-col gap-1">
        {snapshot.lanes.map((lane) => {
          const isActive = lane.id === snapshot.activeLaneId;
          return (
            <li key={lane.id}>
              <button
                type="button"
                data-testid={`lane-row-${lane.id}`}
                data-kind={lane.kind}
                data-active={isActive ? 'true' : 'false'}
                aria-pressed={isActive}
                onClick={() => activate(lane.id)}
                className={`flex w-full flex-col items-start gap-1 rounded-lg border px-3 py-2 text-left transition-colors ${
                  isActive ? 'border-foreground/30 bg-accent' : 'border-border hover:bg-accent/50'
                }`}
              >
                <span className="flex w-full items-center gap-2">
                  <span data-testid={`lane-title-${lane.id}`} className="text-sm font-medium text-foreground">
                    {lane.title}
                  </span>
                  {lane.anchorLabel ? (
                    <span
                      data-testid={`lane-anchor-${lane.id}`}
                      className="truncate text-xs text-muted-foreground"
                    >
                      {lane.anchorLabel}
                    </span>
                  ) : null}
                  {lane.readOnly ? (
                    <span
                      data-testid={`lane-readonly-badge-${lane.id}`}
                      className="ml-auto rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"
                    >
                      Read-only
                    </span>
                  ) : null}
                </span>
                <span
                  data-testid={`lane-latest-${lane.id}`}
                  className="block w-full truncate text-xs text-muted-foreground"
                >
                  {previewText(latestMessage(lane.messages))}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <div
        data-testid={`lane-content-${activeLane.id}`}
        data-kind={activeLane.kind}
        className="flex min-h-0 flex-1 flex-col gap-2 rounded-lg border border-border p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <h2 data-testid="lane-content-title" className="truncate text-sm font-semibold text-foreground">
              {activeLane.title}
            </h2>
            {activeLane.anchorLabel ? (
              <span data-testid="lane-content-anchor" className="truncate text-xs text-muted-foreground">
                {activeLane.anchorLabel}
              </span>
            ) : null}
          </div>
          {snapshot.canGoBack ? (
            <button
              type="button"
              data-testid="lane-back"
              onClick={back}
              aria-label="Back to the previous lane"
              className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              Back
            </button>
          ) : null}
        </div>

        <div
          ref={previewRef}
          data-testid={`lane-preview-${activeLane.id}`}
          data-expanded={activeLane.expanded ? 'true' : 'false'}
          onScroll={(event) => controller.setScroll(activeLane.id, event.currentTarget.scrollTop)}
          className={
            activeLane.expanded
              ? 'min-h-0 flex-1 overflow-y-auto'
              : 'max-h-24 overflow-hidden'
          }
        >
          {activeLane.messages.length === 0 ? (
            <p data-testid="lane-preview-empty" className="text-xs text-muted-foreground">
              No messages yet.
            </p>
          ) : (
            activeLane.messages.map((message) => (
              <article
                key={message.id}
                data-testid={`lane-message-${message.id}`}
                data-role={message.role}
                className="border-b border-border/60 py-2 last:border-b-0"
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {message.role}
                  </span>
                  <MessageCopyControl content={message.content} messageType={message.role} />
                </div>
                <Markdown
                  className={
                    message.role === 'assistant'
                      ? 'prose prose-sm max-w-none text-foreground'
                      : 'prose prose-sm max-w-none text-muted-foreground'
                  }
                >
                  {message.content}
                </Markdown>
              </article>
            ))
          )}
        </div>

        <button
          type="button"
          data-testid={`lane-expand-${activeLane.id}`}
          aria-expanded={activeLane.expanded}
          onClick={() => controller.toggleExpanded(activeLane.id)}
          className="self-start rounded px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {activeLane.expanded ? 'Collapse preview' : 'Expand preview'}
        </button>

        {activeLane.kind === 'main' ? (
          <div className="flex flex-col gap-2">
            <textarea
              data-testid="lane-draft-input"
              value={activeLane.draft}
              onChange={(event) => controller.setDraft(activeLane.id, event.target.value)}
              placeholder="Write a message"
              rows={2}
              className="w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-foreground/40"
            />
            <button
              type="button"
              data-testid="lane-send"
              onClick={handleSend}
              disabled={activeLane.draft.trim().length === 0}
              className="self-end rounded-md bg-foreground px-3 py-1.5 text-xs font-medium text-background disabled:opacity-40"
            >
              Send
            </button>
          </div>
        ) : (
          <p data-testid="lane-readonly-notice" className="text-xs text-muted-foreground">
            This discussion is read-only. Copy any conclusion you want to keep.
          </p>
        )}
      </div>
    </section>
  );
}

export default DiscussionLaneSwitcher;
