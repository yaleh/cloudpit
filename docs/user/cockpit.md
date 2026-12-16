# Cockpit

*The attention view over your projects: what needs a decision, what is in flight, and a remote for the stage.*

## 这个功能是什么（What this is）

Cockpit is a fleet-level surface, not a conversation view. It reads the projects registered with
**quay-fleet** and turns them into an attention queue:

- a **project strip** and an **All projects** fleet view;
- a **Board** / stage view that zooms into one project's cards;
- the **Cards** view (`/cockpit?view=cards`) — the decision queue with one card per item that needs
  you;
- the **Observation wall** (`?view=wall`) — pinned and auto-surfaced sessions, projects and
  architecture views, with OK / Needs attention / Failing / Not evaluated states;
- **Initiatives** (`?view=initiatives`) — active initiatives, their charters and blocking edges;
- a **Decision queue** for rulings and spot-checks;
- a **Deployment** reading for the instance.

The cockpit is also a controller: you can focus a project or card, speak or type a phrase, and send
a message to a conversation from the stage.

## 怎么用（How to use it）

**Open it.** Use the **Sessions / Cockpit** switch at the top of the sidebar. From inside a
conversation, the gauge button in the session header opens the cockpit column and carries a red
badge with the number of open cards (*"N project items need you"*). The standalone page is
`/cockpit`.

**Read the queue.** The **Cards** view lists what needs a ruling. A card carries its subject,
summary and options; selecting an option and confirming sends the choice. A card can also be
dismissed (**Dismiss**, then **Confirm**) or opened in a conversation.

**Focus and send.** Move the focus with the arrow keys, **Enter** to zoom in and **Backspace** to go
back. The input accepts a phrase such as *"the second one"*, *"zoom in"* or *"back"*; **Run** executes
it and **Not recognised: "…". No guess was made.** is shown rather than a guess. **Hold Space to
talk, or type a phrase** when dictation is available. A send previews its target
(*"→ project / session: text"*, with **Pinned target conversation** or **Not pinned — using the
last-opened conversation**) and asks for **Send** / **Cancel**.

**Pin a target.** **Pin as target conversation** makes the current conversation the destination for
stage-sent messages; the preview then says **Pinned target conversation**.

**Use the phone remote.** **Open the remote** (or scan the code shown by the stage) opens
`/cockpit/remote` on a phone: a direction pad, zoom in/out, back, pin, confirm/cancel, **Hold to
talk** and a text field. The header reads **Phone remote** and the connection state **Connected** /
**Disconnected**. The microphone on the remote needs HTTPS or localhost; typing and the direction
pad still work otherwise.

**Use the observation wall.** Pin a session or project to keep it on the wall. A tile reports its
state, what changed since you last looked, the five-layer reading, tests and diffs, and links to the
architecture tab when the tile has a conversation. The wall caps itself at 12 tiles and says how many
more are hidden.

**Deployment.** The **Deployment** reading answers whether the running instance is current, and
offers **Build and restart** after showing the commits that would take effect. This is the operator
surface for the instance, not for a project.

![Cockpit Cards over the demo fleet](../screenshots/cockpit-stage.png)

![The phone remote: direction pad, hold-to-talk and send](../screenshots/cockpit-remote.png)

## 常见问题（Common questions）

**Cockpit says "quay-fleet was not found on this server".**
The fleet registry binary is missing: *"set QUAY_FLEET_BIN so projects can be registered."* Set it
for the server and refresh, then register projects with `quay-fleet registry add <path>`. The
cockpit reads only registered projects.

**Why is a project "not configured" or "driver unavailable"?**
The project's quay driver is not running (or has no configuration). Start the project's driver and
refresh; **Not configured** means the project has no quay configuration at all.

**Where is the cockpit on a narrow screen?**
Below 900 px the PC column has no room. The same header button opens the cards as an overlay over
the conversation, or the standalone `/cockpit` page when no conversation is under it.

**Does a stage message start a new session?**
No. It is delivered to the target conversation as a message. If there is no target, the stage says
*"“…” has no target conversation to route to."* instead of creating one.

## 相关（Related）

- [Quay](./quay.md) — the per-project task board.
- [Architecture](./architecture.md) — the graph the observation tiles open.
- [Mobile and desktop](./mobile-and-desktop.md) — the column/overlay layout split.
- [Quay panel screenshot gallery](./screenshots.md) — every captured surface.
