# Chat and composer

*Sending turns, reading the transcript, and the controls around the input box.*

## 这个功能是什么（What this is）

The **Chat** tab is the conversation with one agent. A transcript is a sequence of rows: your
messages (`U`), the assistant's prose, collapsible **Thinking** rows, tool rows (for example
**Grep**, **Edit**, **$** for a shell command), plan rows, and red **Error** rows. Token counts and
elapsed times appear beside the rows that carry them.

The **composer** is the input box at the bottom. Its footer holds the controls that apply to the
next turn: attachments, the model chip, the permission menu, scheduling, voice, and the send/stop
button.

## 怎么用（How to use it）

**Send a message.** Type into the box whose placeholder is
*"Type / for commands, @ for files, or ask Claude anything..."* (`Claude` is replaced by the active
provider).

| Key | Action |
| --- | --- |
| **Enter** | Send |
| **Shift+Enter** | New line |
| **Tab** | Cycle the permission mode |
| **/** at the start | Slash-command list |
| **@** | File references |

The hint line under the box states the same contract:
*"Enter to send • Shift+Enter for new line • Tab to change modes • / for slash commands"*. If you
prefer **Ctrl+Enter** to send, turn on **Settings → This device → Send by Ctrl+Enter**; the hint
then reads `Ctrl+Enter to send`.

**Attach context.** The paperclip is **Attach files**; images are attached from the same area
(**Attach images**). The `@` mention list inserts files by path.

**Pick a model and permission mode.** The model chip (for example `claude-sonnet-5-5`) opens the
model picker and the reasoning-effort menu. The hand-shaped control beside it opens
**"How should Claude actions be approved?"** with the modes the active provider supports — for
Claude: **Default Mode**, **Auto Mode**, **Accept Edits**, **Bypass Permissions**, **Plan Mode**.
The same modes are reachable with Tab.

**Queue a message while a turn runs.** With a turn in flight, Enter queues instead of sending; the
hint reads *"Enter to queue your next message"* (or *"Enter to update queued message"*). The queued
row says **Queued** and **Will send when this finishes**, with **Edit queued message** and
**Delete queued message** actions, plus **Withdraw** for a resident session's pending turn.

**Stop a turn.** The send button becomes **Stop**; **Esc** also stops. A resident process can also
be stopped from its status dock (**Stop Generation**, **Stop task**, **Move to background**).

**Schedule a message.** **Schedule this message** opens **Send later** with **In 15 minutes**,
**In an hour**, **In 8 hours**, **Tomorrow**, or **Or pick a time**. A scheduled row reads
**Scheduled for …** and can be cancelled.

**Use reply suggestions.** **Suggest** (*"Suggest replies from the conversation so far"*) proposes
drafts in **Frequent inputs**; **Suggest from selection** uses quoted text, shown as a
`Quote: …` chip. If the suggestion service fails, the notice **Reply suggestions unavailable**
names a reason (misconfigured, upstream error, rate limited, paused after repeated failures) and
offers **Retry** or **Ignore for now**. The same service is covered in
[Settings and diagnostics](./settings-and-diagnostics.md).

**Polish a draft.** The **✦ Polish** chip rewrites the current draft; **Apply to draft** accepts it,
**Polish again** retries.

**Read and manage the transcript.** Copy a message as Markdown or text (**Copy message**,
**Copy as markdown**, **Copy as text**). **Read aloud** speaks an assistant message when voice is
configured. Long histories offer **Load earlier messages**, **Load all messages**, and a
**Showing N of M messages** reading; **Scroll to bottom** returns to the live end.
**Export chat** downloads the conversation.

**Edit an earlier turn.** Editing a sent message opens **Replacing an earlier message** (the note
says *"files the agent already changed are not reverted"*) or **Sending as a new message**, which
keeps the original and continues from a copy.

**Approvals.** A tool that needs permission raises **Grant permission for `<tool>`**; approving
answers **Adds … to Allowed Tools.** and asks you to retry.

![A conversation with thinking rows, tool rows and the composer](../screenshots/chat-hero.png)

![The same conversation in the dark theme](../screenshots/chat-dark.png)

## 常见问题（Common questions）

**The turn failed with "Not logged in · Please run /login".**
The agent account is not connected. Fix it in **Settings → Agents**, then send again; the session
and its draft remain. See [Providers and models](./providers-and-models.md).

**Where did my draft go?**
Drafts are kept per session. A failed send leaves the text in the box; **Clear input** discards it
deliberately.

**Why can I not type while the agent works?**
You can. Enter queues the text; the queued row is shown above the composer until the current turn
finishes.

**What is the difference between the model chip and the permission menu?**
The chip chooses model and reasoning effort; the hand-shaped control chooses how tool calls are
approved. Both apply to the session from the next turn.

## 相关（Related）

- [Providers and models](./providers-and-models.md) — providers, models and effort levels.
- [Resident sessions](./resident-sessions.md) — queued turns and the process status dock.
- [Voice](./voice.md) — dictation and read-aloud.
- [Workspace tabs](./workspace-tabs.md) — Files, Source Control, Shell and the rest.
