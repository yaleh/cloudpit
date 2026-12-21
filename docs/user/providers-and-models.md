# Providers and models

*The seven coding agents, what each can do, and how to choose a model.*

## 这个功能是什么（What this is）

A **provider** is one coding-agent runtime. Cloudpit ships seven, and every session belongs to
exactly one of them:

| Provider | Runtime id | Lifecycle | Permission modes | Images / files | Reasoning effort |
| --- | --- | --- | --- | --- | --- |
| **Claude** | `claude` | per-run and resident (resident by default) | Default, Auto, Accept Edits, Bypass Permissions, Plan | yes / yes | low, medium, high, xhigh, max |
| **Codex** | `codex` | per-run and resident (resident by default) | Default, Accept Edits, Bypass Permissions | yes / yes | low … max |
| **Cursor** | `cursor` | per-run only | Default, Accept Edits, Bypass Permissions, Plan | yes / yes | — |
| **OpenCode** | `opencode` | per-run only | Default, Accept Edits, Bypass Permissions, Plan | yes / yes | none … thinking |
| **CodeBuddy** | `codebuddy` | resident only | Default, Accept Edits, Plan, Auto, Don't Ask, Bypass Permissions, Full Access | yes / yes | — |
| **DeepSeek** | `dsh` | resident only (one shared host) | Default | no / no | off, low, high, max |
| **Antigravity** | `agy` | resident only | Default, Accept Edits, Bypass Permissions, Plan | no / no | — |

*Resident* means the provider can keep one process alive between turns; see
[Resident sessions](./resident-sessions.md). The table is the product's declared capability
matrix, not a menu of optional plugins — a mode that is not listed is not offered for that
provider.

Models come from the provider's own catalog plus, where supported, custom rows. The settings
dialog's **Agents** section calls the shipped rows the **BUILT-IN MODELS** library, and every model
picker reads the same list.

## 怎么用（How to use it）

**Connect an agent.** Open **Settings → Agents**. Each of the seven providers has a card with its
**Connection Status** and a **Login** / **Re-login** button. A card reports **Connected**,
**Not connected**, or the provider's own error. Logins are per provider and are stored in that
provider's own credential store; Cloudpit does not proxy the account.

The first-run wizard's **Connect Your AI Agents** step offers the same logins; the agents step is
optional and can be skipped.

**Choose a provider for a session.** The New Session surface is titled **Choose Your AI
Assistant**. Its card shows the active provider and model (`Claude · Default (recommended)`);
clicking it opens the model picker:

- **Choose a model**, with **Search models...**, **Built-in and custom models in one list**.
- **Add model** and **Manage models** for a provider that supports custom rows.
- **Default (recommended)** keeps the provider's own default.

The provider cannot be changed after the first turn; start a new session for a different agent.

**Choose reasoning effort.** The composer's model menu also carries **Reasoning** levels. The
levels offered are the ones in the table above; a provider with no effort support does not show
the control.

**Share one endpoint across features.** **Settings → Inference** is a single provider and two fixed
profiles — **Reply suggestions** and **Task history report** — used by every LLM-backed feature
that is not a coding session. It has its own protocol (**Anthropic Messages** or
**OpenAI-compatible**), **Base URL**, write-only token, and per-profile model, decoding and call
budgets. It is separate from the agent credentials on the **Agents** page.

![Settings → Agents: the built-in model library](../screenshots/agents-settings.png)

![The New Session provider card and its model picker](../screenshots/new-session.png)

![Live CodeBuddy sessions in the same project alongside active fleet work](../screenshots/provider-sessions.png)

![Settings → Inference: one provider, two fixed profiles](../screenshots/inference-profiles.png)

## 常见问题（Common questions）

**Why does my session say "Not logged in · Please run /login"?**
That is Claude's own message: the account behind the `claude` CLI is not authenticated for the
server's user. Use **Settings → Agents → Login**. The session is created before the turn runs, so
it stays in the sidebar after a failed first send.

**Why can I not turn resident mode off (or on)?**
Only providers with a `resident` lifecycle offer the switch. Cursor and OpenCode are per-run; a
resident session is the only mode for CodeBuddy, DeepSeek and Antigravity.

**Do custom models change the provider?**
No. A custom model row adds a model and its endpoint binding to a provider that supports custom
models. Antigravity's model list is its own CLI catalog, and CodeBuddy reads its user-level
`models.json` (editable under **Settings → Agents → CodeBuddy models.json**).

**Where are API keys for the app itself, as opposed to agent logins?**
**Settings → API & Tokens** holds Cloudpit API keys, personal access tokens for the MCP gateway,
connected apps and OAuth clients. Agent credentials live on the **Agents** page. Operator-level
configuration is covered in [Configuration](../reference/configuration.md).

## 相关（Related）

- [Chat and composer](./chat-and-composer.md) — model chip, permission menu and session behavior.
- [Resident sessions](./resident-sessions.md) — which providers keep a process alive.
- [Settings and diagnostics](./settings-and-diagnostics.md) — the Agents, Inference and API tabs.
- [Adding a coding agent](../coding-agent-integration-guide.md) — the extension path for a new provider.
- [Providers reference](../reference/providers.md) — the capability matrix as reference material.
