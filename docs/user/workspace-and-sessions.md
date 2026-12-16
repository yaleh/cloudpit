# Workspace and sessions

*Projects, conversations, and the sidebar that moves between them.*

## 这个功能是什么（What this is）

A **project** is a directory on the server. A **session** is one conversation inside a project,
bound to one provider and stored as that provider's own transcript.

The sidebar has two views, switched by the **Projects** and **Conversations** tabs at its top.
**Projects** groups every session under its directory; **Conversations** is the flat, most-recent
list. The header search box and the **Ctrl+K** command palette search projects, sessions, files and
commits from one place.

Each project row carries a count of its sessions and small warning/status marks; expanding a row
shows **New Session** and the project's conversations, newest first, with relative times such as
`1d`.

## 怎么用（How to use it）

**Create a project.** In the **Projects** tab click the **Create new project** button. The **Create
New Project** wizard has three steps:

| Step | Choice | Detail |
| --- | --- | --- |
| **Type** | **Existing Workspace** | A directory already on the server: enter its **Workspace Path**. |
| | **New Workspace** | A path to create, optionally with a **GitHub URL (Optional)** to clone. |
| **Configure** | Path, clone URL, **GitHub Authentication (Optional)** | Tokens are only needed for private repositories; stored tokens can be picked instead of pasting one. |
| **Confirm** | **Review Your Configuration** | Shows the path, clone source and authentication before creating. |

**Open a session.** Click the project, then a conversation row, or click **New Session** to start a
new one. The session's title is shown above the workspace tabs; the project name sits beneath it.
A session deep link has the shape `/session/<session-id>`.

**Start a conversation.** The New Session surface is titled **Choose Your AI Assistant**. Its card
names the provider and model (`Claude · Default (recommended)`); click it to change either. Type in
the composer and press Enter.

**Manage a session.** The `⋯` button on a session row (its accessible name is
**Session options for …**) opens:

| Action | What it does |
| --- | --- |
| **Rename session** | Changes the title in the sidebar and the workspace header. |
| **Convert to resident** | Keeps the session running between turns; see [Resident sessions](./resident-sessions.md). |
| **Fork session** | *"Continue from a copy, leaving this one untouched."* |
| **Hide similar** | *"Opens the filter with a rule for sessions like this"*. |
| **Archive or delete session** | Moves the session out of the active list, or deletes it permanently. |

A resident session replaces **Convert to resident** with **Close resident mode**. The row's `⋯`
menu is also where a project's **Project options for …** menu lives — rename, remove, and the
cleanup entry.

**Switch workspaces.** The workspace tabs across the top switch between the conversation and the
project views: **Chat**, then the project-level **Quay** and **Architecture** tabs when the project
has the files they need, then **Files**, **Source Control**, **Browser**, **Tasks** and **Shell**.
See [Workspace tabs](./workspace-tabs.md).

**Search and filter.** **Ctrl+K** opens the command palette. The projects list has a
**Search projects...** box, and **Running sessions** / **Archive only** filter the sidebar to those
groups.

![The landing overview: projects in the sidebar and fleet readings on the right](../screenshots/home-overview.png)

![Starting a conversation in a project: provider card, resident switch, composer](../screenshots/new-session.png)

## 常见问题（Common questions）

**Where did my projects come from?**
Cloudpit scans the agent transcript stores under your home directory and derives one project per
directory. The first launch does not need an import step.

**What happens to the files when I delete a session?**
Deleting removes the session from Cloudpit. Renaming changes Cloudpit's own record; the agent's
transcript is not rewritten into a new file.

**Can two sessions use different providers?**
Yes. The provider is chosen per session at creation time and shown on the composer's model chip.
See [Providers and models](./providers-and-models.md).

**Why is there no Quay or Architecture tab on some projects?**
They are offered only when the project is configured for them: `.quay/config.yml` for Quay and an
`.archguard/query/manifest.json` for Architecture. See [Workspace tabs](./workspace-tabs.md).

## 相关（Related）

- [Getting started](./getting-started.md) — install and the first-run wizard.
- [Chat and composer](./chat-and-composer.md) — everything inside a conversation.
- [Resident sessions](./resident-sessions.md) — keeping a session alive between turns.
- [Workspace tabs](./workspace-tabs.md) — the other views in a workspace.
