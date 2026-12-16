# Architecture

*The file and entity graph for a conversation, and how to send a piece of it back to chat.*

## 这个功能是什么（What this is）

The **Architecture** view draws the project's code as a graph: packages, files, classes,
interfaces, enums, functions and entities, with the relations between them (inheritance,
implementation, dependency, call, composition, aggregation). It exists to answer "what does this
conversation touch, and what is around it?" without leaving the session.

Two graph kinds are offered:

- **File graph** — packages and files.
- **Entity graph** — the entities inside them, with a **Class diagram** view.

The view is built from an analysis index at `.archguard/query/manifest.json`. A project without
that index does not offer the tab.

## 怎么用（How to use it）

**Open it.** Select a session whose project has been analyzed, then click the **Architecture** tab.
The standalone page has the same view at `/session/<session-id>/architecture`; it opens in its own
tab from **Open in new tab** and offers **Back to session**.

**Read the graph.** The canvas shows the session's mentions and their neighbours. Hover a node for
its file and in/out relation counts; click a node to expand its next hop. The package tree on the
left names the packages in scope, and the status line reads **Showing N · M related**. A selected
node is announced as *"…, function, package …, N outgoing, M incoming"* by the accessible name.

**Change the scope.** **Decrease scope** / **Increase scope** change the hops; the **Core**,
**Common** and **All** controls change detail; **Filter** reports what it is hiding
(**Hiding N**) and **Adjusted** lists manual adjustments, stored per session.

**Keep the analysis current.** The footer says **Analysis: …** (for example `yesterday`) and
**Refresh analysis** re-runs it. The reading also says how many names mentioned in the session were
not found in the analyzed source graph — `0` means every mention resolved.

**Select and send.** Select one or more nodes; the tray reads **N selected · Send to chat ▴**. It
can **Attach the selected subgraph's PlantUML** with a scope of **Selected only** or
**With +1 neighbour**, shows an approximate token volume and refuses when the attachment is too
large. **Put in the input and switch to chat** writes the reference pack into the conversation's
composer; **Copy PlantUML** copies the graph. **Export .mmd** exports the diagram source.

**Fullscreen and text.** **Fullscreen** expands the canvas; **Text** switches to a textual reading
for copying or narrow screens. Zoom in/out and **Fit to view** are beside the canvas.

![The standalone architecture page for a demo session](../screenshots/architecture.png)

## 常见问题（Common questions）

**Why does the tab say "Select a session to see the architecture of the files it touched."?**
The view is per session. On the standalone route, open it from a conversation, or the page has no
session to read.

**Why is the graph empty?**
The project has no analysis index, or the session mentions files outside the analyzed scope. Check
the footer's unresolved-name count and **Refresh analysis**.

**What is the difference between the File graph and the Entity graph?**
The File graph groups by package and file; the Entity graph draws the declarations inside them and
is the one that offers **Class diagram**.

**Does sending a subgraph change the code?**
No. It writes a text reference into the chat input. Nothing in the repository is edited.

## 相关（Related）

- [Workspace tabs](./workspace-tabs.md) — where the Architecture tab sits.
- [Quay](./quay.md) — the project-level task board beside it.
- [Cockpit](./cockpit.md) — the observation wall's architecture previews.
- [Chat and composer](./chat-and-composer.md) — where a selected subgraph is sent.
