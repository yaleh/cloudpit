# Settings and diagnostics

*The settings dialog's sections, the device-versus-account split, and the health surfaces.*

## 这个功能是什么（What this is）

**Settings** is one dialog with a section per concern. On a desktop it is a grouped, scrollable
sidebar on the left — Agents & models, Personal, Identity & access, Tools & extensions and System;
below the `md` breakpoint it becomes a trigger naming the current section, which opens the same
grouped list as a dialog. Settings that live on the account
(agent logins, inference, plugins) are stored by the server; a few settings are explicitly
**This device** and stay in the browser.

The dialog currently has **seventeen** sections. That is the live reading of the sidebar's
`data-settings-tab` entries on the isolated demo instance (2026-12-20), and it is the list below.
**Users & Roles** is multi-user only — a shared instance's Owner surface: a single-user install
(the escape hatch, an explicit `SHARED_INSTANCE=0`) does not show it, so that dialog has 16 sections.

| Section | What it holds |
| --- | --- |
| **Agents** | A connection card for each of the seven providers, the **BUILT-IN MODELS** library, and provider-specific surfaces (**CodeBuddy models.json**, **DeepSeek Harness profile**, Antigravity's Gemini-compatible endpoint and service profiles) |
| **Inference** | One shared provider and the two fixed profiles (**Reply suggestions**, **Task history report**) |
| **Voice** | Voice input, Live Voice and local voice data; see [Voice](./voice.md) |
| **Cockpit** | **New conversation**: the model and reasoning effort a cockpit-created conversation starts with |
| **Appearance** | Dark mode, the display **Language**, project sorting, and code-editor options (word wrap, minimap, line numbers, font size) |
| **This device** | Theme, **Send by Ctrl+Enter**, and the voice shortcuts; saved in this browser only |
| **Notifications** | Browser push, desktop notifications, the finish/approval sound, and event types |
| **Account** | The signed-in username and role, and **Change password** (self-service, both single-user and shared-instance modes) |
| **Git** | **Git Configuration**: the name and email written to `git config --global` |
| **API & Tokens** | Cloudpit API keys, personal access tokens, the **Cloudpit MCP** gateway, connected apps and OAuth clients |
| **Remote Access** | The tunnel and the address this instance is shared on, and the connection state it reports |
| **Users & Roles** | The accounts on a shared instance: role, status, password reset and session revocation (an Owner only; multi-user only — absent in single-user mode) |
| **Browser** | The agent-browser runtime and the settings that let agents open monitored sessions |
| **Tasks** | **Enable TaskMaster Integration** and the CLI setup state |
| **Plugins** | Install, update, enable and remove plugins |
| **About** | Version and update state |
| **Diagnostics** | **Diagnostics & Logs**: feature health, recent failures, the redacted bundle and the log drawer |

**Languages.** The display-language selector offers twelve: English, Français, Español, 한국어,
简体中文, 繁體中文, 日本語, Русский, Deutsch, Türkçe, Italiano and Bahasa Indonesia. The user guides
are English-only; the interface is translated.

## 怎么用（How to use it）

**Open settings.** Click **Settings** at the bottom of the sidebar (or the settings entry in the
workspace menu). A save confirms with **Settings saved successfully!** and the dialog stays open.

**Know what is device-local.** **This device** answers the question "does this change what my
account uses elsewhere?" — it does not. The theme, the send key and the voice shortcuts are stored
in this browser. The same values are reachable from **Appearance** and the workspace menu; they are
one store, not copies.

**Configure an agent.** **Agents → Login** (or **Re-login**) opens the provider's own flow. The card
reports **Connection Status**, **Connected**, **Not connected**, or the provider's error. Custom
models live in the model library; CodeBuddy's user-level `models.json` has its own section with a
single-operator warning, because it writes to the operating-system user's home.

**Point LLM-backed features at an endpoint.** **Inference** is not a coding session: it is the one
provider (**Anthropic Messages** or **OpenAI-compatible**) and two profiles used by reply
suggestions and the task-history report. **Test connection** answers with the model and latency, or
a named failure. A saved token is write-only and is never shown again.

**Change your password.** **Account** → **Change password** proves the current password and writes
the new one. A wrong current password is answered inline and does NOT sign you out. On a shared
instance the current browser is re-signed (other devices are refused on their next request); an
Owner resets another account from **Users & Roles**, which forces that account to log in again.

**Read feature health.** **Diagnostics** shows **Feature health** with each registered feature's
state — **Ready**, **Degraded**, **Off**, **Misconfigured** — its configuration source, and its
last success/failure. **Recent failures** lists time, feature, error code, upstream status,
duration and request ID. **Copy diagnostics bundle** copies a redacted bundle: no keys and no
message bodies. **View logs** opens the **Logs** drawer with **Sources** (Server, Reply
suggestions, Sessions, Voice, Other), **Level**, a request-id filter, **Follow**, **Load earlier**
and the retention note — logs are kept in the current process only, and persistent logs are in
`journalctl`.

**Turn on the draft-polish debug log** only when diagnosing reply suggestions: it writes the
current draft, recent context and candidate text to a local file, is off by default, and rotates as
its only retention policy.

![Settings → Agents: the built-in model library](../screenshots/agents-settings.png)

![Settings → Inference: the shared provider and two profiles](../screenshots/inference-profiles.png)

![Settings → Diagnostics & Logs: feature health and recent failures](../screenshots/diagnostics.png)

## 常见问题（Common questions）

**Where did the old "Account" settings go?**
Account-shaped settings are in the section that owns them: the language is under **Appearance**,
credentials under **Agents**, tokens under **API & Tokens**, and the theme/send key under
**This device**. **Account** itself holds only the signed-in identity and the self-service
password change; an Owner also resets other accounts from **Users & Roles**.

**Why is a feature "Off" rather than "Misconfigured"?**
**Off** means the feature is deliberately disabled; **Misconfigured** means it is enabled but a
required setting is missing. The card's configuration row names the file or endpoint it read.

**Where are the server's own logs?**
The dialog's drawer holds the current process's recent lines. Persistent logs are the server's
journal (`journalctl`) — see [Diagnostics](../admin/diagnostics.md) and
[Deployment](../admin/deployment.md).

**Is the diagnostics bundle safe to share?**
It is redacted on the server, but review it before posting it publicly; it still describes your
features and failure timing. The admin guide lists what to collect: [Diagnostics](../admin/diagnostics.md).

## 相关（Related）

- [Providers and models](./providers-and-models.md) — the Agents and Inference sections in depth.
- [Voice](./voice.md) — the Voice section.
- [Architecture](../architecture/README.md) — the stable technical documentation set.
- [Diagnostics](../admin/diagnostics.md) — operator-level health and logs.
- [Configuration](../reference/configuration.md) — environment variables and settings files.
