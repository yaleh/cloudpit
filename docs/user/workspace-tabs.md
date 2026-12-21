# Workspace tabs

*The strip of views inside a session: Chat, Quay, Architecture, Files, Source Control, Browser, Tasks, Shell, and plugins.*

## 这个功能是什么（What this is）

A workspace is one session's set of views. The tab strip runs across the top of the session and
each tab is a view onto the same project:

| Tab | What it shows | Appears when |
| --- | --- | --- |
| **Chat** | The conversation (always first) | Always |
| **Quay** | The project's task board panel | The project has `.quay/config.yml` |
| **Architecture** | The file/entity graph for the session | The project has `.archguard/query/manifest.json` |
| **Files** | The project tree and the code editor | Always |
| **Source Control** | Git status, branches, history and worktrees | Always |
| **Browser** | Browser sessions opened by agents | Browser is enabled in settings |
| **Tasks** | TaskMaster tasks | TaskMaster integration is enabled |
| **Shell** | An interactive terminal in the project directory | Always; disabled for resident sessions |
| plugin tabs | Each enabled plugin's own view | The plugin is installed and enabled |

**Quay** and **Architecture** sit immediately after Chat because they are the session's
project-level views; then come the file/history views; **Shell** is last among the built-ins so the
terminal never splits the session's views; plugins follow a divider.

## 怎么用（How to use it）

**Switch views.** On a desktop layout, click a tab in the strip. The active tab always spells its
name; when the strip is tight, other tabs shrink to icons and their names move into a tooltip. Tabs
that no longer fit move into the **More views** overflow menu, where every one is named.

**On a phone**, the strip becomes a single header row: it shows the active workspace and opens a
bottom picker listing every view, plugins included.

**Files.** The **Files** tab opens **Project Files**: the project tree on the left and the code
editor on the right. Expand a folder, click a file to open it. Binary files get a preview panel
instead of the editor.

**Source Control.** The Git view has status and changes, branches, commit history, and worktrees.
Stage and commit from here; the panel's own tabs are **Changes**, **Commits**, **Branches** and
**Worktrees**.

**Shell.** The **Shell** tab starts an interactive terminal in the project directory. It is closed
to resident sessions: the tab stays visible but disabled, with the title *"Shell is unavailable for
resident sessions. Close resident mode to use it."* This is deliberate — a terminal onto a resident
host would hand you the process the mode keeps under the app's control.

**Browser.** The **Browser** tab lists the browser sessions agents opened, with a live screenshot,
**Full screen**, **Stop session** and **Delete session**. If the runtime is not installed the view
says **Runtime setup required** and offers **Install Runtime**; **Open Browser settings** goes to
**Settings → Browser**.

**Tasks.** The **Tasks** tab is the TaskMaster integration. If the CLI is missing, the view says
**TaskMaster AI CLI Not Installed** and shows the install command
`npm install -g task-master-ai`; the same page explains the restart and `task-master init` steps.
**Settings → Tasks** carries **Enable TaskMaster Integration**.

**Plugins.** Installed and enabled plugins add tabs after the built-in group, separated by a
divider. Manage them in **Settings → Plugins**; a plugin can add a tab, backend services and
integrations.

![The Files view: the side tab strip and the project tree](../screenshots/workspace-tabs.png)

![The Files view on a phone, with the active-view header and bottom view picker](../screenshots/mobile-tabs.png)

## 常见问题（Common questions）

**Why is there no Quay tab?**
The tab is offered only for a project that carries `.quay/config.yml`. Run the project's Quay setup
(for example `/quay:init`) and reopen the project; the tab appears on the next project read.

**Why is there no Architecture tab?**
It needs an analysis index at `.archguard/query/manifest.json`. Until the project has been
analyzed, the view is not offered.

**Why did my tabs disappear into a menu?**
The strip measures the available room and moves tabs that do not fit into **More views**. The
choice is per layout, not a setting.

**Why is Shell greyed out?**
The session is resident. **Close resident mode** in the session menu re-enables it. See
[Resident sessions](./resident-sessions.md).

## 相关（Related）

- [Quay](./quay.md) — the task board inside the Quay tab.
- [Architecture](./architecture.md) — reading the graph view.
- [Cockpit](./cockpit.md) — the fleet-level attention view, a separate page.
- [Workspace and sessions](./workspace-and-sessions.md) — projects and conversations.
- [Mobile and desktop](./mobile-and-desktop.md) — how the strip changes by layout.
