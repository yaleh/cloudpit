# Resident sessions

*Keep one agent process alive between turns, and understand what that changes.*

## 这个功能是什么（What this is）

A **resident** session keeps a provider process running after a turn finishes. The next message is
delivered to the same live process instead of starting a new one, which preserves the agent's
in-memory state and makes queued turns possible.

Resident mode is a lifecycle, not a second kind of conversation. The session, its transcript and
its place in the sidebar are the same; the row gains a **Resident** badge and the workspace gains a
process status dock.

The trade is real: a resident process runs unattended with **Bypass Permissions**, so tool calls
execute without asking for as long as the session lives. The switch carries a notice titled
**Before you turn on resident mode** with two statements:

- *"A resident session keeps a process alive between turns and runs it with bypassPermissions: tool
  calls are executed without asking you first for as long as the session lives."*
- *"Trust boundary: that process belongs to your Unix user. Any other process running as the same
  Unix user can reach it and drive this session."*

## 怎么用（How to use it）

**Start resident.** On a new session, the switch **Keep this session running (resident)** sits
directly under the model card. Turn it on before the first send. Providers that support both
lifecycles default to resident for Claude and Codex; the switch is the only place the mode is
chosen at creation time.

**Convert an existing session.** In the session row's `⋯` menu, choose **Convert to resident**
(*"Keep the session running between turns."*). The server may refuse while a turn is in flight; the
row reports that and the session stays per-run.

**Read the status dock.** The sidebar row's badge names the lifecycle state in its accessible name:
**Resident session, not running**, **Resident session, idle**, or **Resident session, running**. In
the session header the **Resident** badge is the details control — its title reads
**Resident session (process running): show details**, or *process not running* / *process exited* /
*state unknown*. The panel it opens shows the provider **ADDRESS**, the diagnostic identifiers, and
the controls **Copy address**, **Start** (when no process is live) or **Restart** (after the process
exited), **Close resident process**, and **Force close**.

When no process is live the address reads **—** and the panel names the reason, for example *"No
live process is running for this session."*

**Send while busy.** A message sent during a turn is queued. The pending row says *"Will be handled
after this answer finishes"*, then **Started processing**; **Withdraw** removes it before it is
handled. This is different from an ordinary per-run queue: the resident host keeps the input stream
open.

**Leave resident mode.** **Close resident mode** in the session menu lets the session stop when the
page closes and re-enables the **Shell** tab. A resident session's **Shell** tab stays visible but
disabled, with the title *"Shell is unavailable for resident sessions. Close resident mode to use
it."* — the terminal would otherwise attach to the very process resident mode exists to keep under
the app's control.

**Limit idle time.** The server's resident idle ceiling defaults to 24 hours. Operators can override
it with `SESSION_HOST_RESIDENT_IDLE_TIMEOUT_MS` (milliseconds) before starting the server. It bounds
how long an idle resident process is kept alive; it does not change the session's resident mode or
erase its transcript. A process that has closed can be started again from the status dock.

**Know the provider support.** Claude and Codex offer both lifecycles; Cursor and OpenCode are
per-run; CodeBuddy, DeepSeek and Antigravity are resident-only. DeepSeek multiplexes one host
process; the others own one host per session. See [Providers and models](./providers-and-models.md).

![A live Claude resident session with its process-running badge](../screenshots/resident-running.png)

## 常见问题（Common questions）

**Why does the badge say "not running"?**
Resident says how the session is meant to live, not that a process is alive now. A fresh server, a
closed process or a missing credential leaves the row resident and not running; **Start** or
**Restart** is the next step.

**Is a resident session less safe?**
It is unattended by design. Bypass permissions apply to its tool calls, and any process running as
the same Unix user can reach the host. Use it for trusted workspaces and close it when you are
done.

**Why can I not use the Shell tab?**
The Shell tab is disabled for resident sessions, by design. Close resident mode to use it.

**What happens if the host dies mid-turn?**
The dock reports the exit; the transcript keeps what was written, and **Restart** starts a new host
for the same session. Queued turns that were not handled are not replayed silently.

**Can I fork a resident session?**
Yes. **Fork session** copies the conversation into a new session (*"Continue from a copy, leaving
this one untouched."*). The copy starts with its own lifecycle.

## 相关（Related）

- [Providers and models](./providers-and-models.md) — which providers support resident mode.
- [Chat and composer](./chat-and-composer.md) — queued messages, stop controls and the transcript.
- [Workspace tabs](./workspace-tabs.md) — the Shell tab and its resident closure.
- [Workspace and sessions](./workspace-and-sessions.md) — the session menu.
