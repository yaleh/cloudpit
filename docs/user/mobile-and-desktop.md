# Mobile and desktop

*How the same workspace rearranges itself on a phone, and what the desktop app adds.*

## 这个功能是什么（What this is）

Cloudpit is one web application with two layouts. The browser decides between them from its width;
there is no separate mobile app and no mobile-only feature set.

| Area | Desktop (wide) | Phone (narrow) |
| --- | --- | --- |
| Sidebar | Fixed column with **Projects** / **Conversations** tabs | Drawer, opened with **Open menu** and closed with **Close sidebar** |
| Workspace views | Full pill bar; tabs that do not fit move to **More views** | One header row showing the active view, opening a picker with every view |
| Settings | Sidebar of sections | Horizontal pill bar |
| Cockpit | A column beside the conversation at 900 px and wider | An overlay over the conversation, or the standalone page when no conversation is under it |
| Composer | Compact icon controls | Larger touch targets; the phone layout keeps the mic a real touch target |

The phone captures in this guide are **390×844**; the desktop captures are **1440×900**. Both are
the same seeded demo instance, not two products.

## 怎么用（How to use it）

**On a phone, open a project.** Tap **Open menu**, choose a project, then tap a conversation or
**New Session**. The sidebar closes when a conversation opens; **Close sidebar** dismisses it
without changing the conversation.

**Switch a workspace view.** The header row shows the active view. Tap it to open the picker, which
lists every view the project offers — **Chat**, **Quay**, **Architecture**, **Files**,
**Source Control**, **Browser**, **Tasks**, **Shell** — plus enabled plugin views. The picker is the
only way to reach the views that the wide strip would show as tabs.

**Read a long answer.** The transcript keeps the same row structure on a phone: user rows,
assistant prose, **Thinking** folds and tool rows. **Load earlier messages** and **Load all
messages** work the same way; on a narrow screen **Load all messages** warns that scrolling may be
slower.

**Use the cockpit from a phone.** The session header's cockpit button opens the cards as an overlay.
The dedicated **Phone remote** (`/cockpit/remote`) is the input half of the cockpit hub: direction
pad, zoom, back, pin, confirm/cancel, **Hold to talk** and a text field. Scan the code the stage
shows, or open **Open the remote**. The remote's microphone needs HTTPS or localhost; typing and the
direction pad still work otherwise.

**Use the desktop app.** Cloudpit Desktop is an optional native shell that keeps the UI available
from the tray. It ships from the project's GitHub Releases and installs on Windows only — there is
no macOS or Linux build. Choose **Local Cloudpit** in the app to use your running local server or
let it start one; the first run downloads a matching local-server runtime.

![A conversation at 390×844](../screenshots/mobile-chat.png)

![The Files view on a phone, with the scrollable workspace strip](../screenshots/mobile-tabs.png)

![The phone remote for the cockpit stage](../screenshots/cockpit-remote.png)

## 常见问题（Common questions）

**Why is a view missing from the phone picker?**
The picker lists what the project offers. **Quay** needs `.quay/config.yml`, **Architecture** needs
an analysis index, **Browser** and **Tasks** need their integrations enabled. See
[Workspace tabs](./workspace-tabs.md).

**Why can I not reach Shell on a resident session, even on desktop?**
The tab is disabled for resident sessions on every layout. Close resident mode to use it; see
[Resident sessions](./resident-sessions.md).

**Can I install it on my phone's home screen?**
The app ships a web manifest and is installable as a PWA in browsers that support it. The desktop
app is separate and Windows-only.

**Do the layouts have different settings?**
No. Device-scoped settings (theme, send key, voice shortcuts) are per browser, so a phone and a
desktop can differ; everything else is per account and is the same wherever you sign in.

## 相关（Related）

- [Workspace and sessions](./workspace-and-sessions.md) — the sidebar on both layouts.
- [Workspace tabs](./workspace-tabs.md) — the full view list.
- [Cockpit](./cockpit.md) — the column, the overlay and the remote.
- [Getting started](./getting-started.md) — running the server the app connects to.
