# Getting started

*Install Cloudpit, complete the first-run setup, and open your first session.*

## 这个功能是什么（What this is）

Cloudpit is a self-hosted web interface for AI coding agents. One server process serves the
browser UI on `http://localhost:3001`, discovers the projects and conversations already on the
machine, and drives the agent CLIs you have logged in to.

The first launch has two parts: an **onboarding wizard** that records your git identity and lets
you connect agent accounts, and the **Fleet overview** that becomes the landing page afterwards.
Nothing in the wizard contacts a model; it only prepares the account the sessions will use.

## 怎么用（How to use it）

**1. Run the server.** Node.js 22 or newer is required.

```bash
npx @yalehwang/cloudpit
# or, installed for regular use:
npm install -g @yalehwang/cloudpit
cloudpit
```

Open `http://localhost:3001`. Existing sessions are discovered automatically; you do not import
them. For a persistent install behind a proxy, see [Deployment](../admin/deployment.md).

**2. Complete the wizard.** On a fresh account the wizard opens with two steps:

| Step | What it asks for | Where it is saved |
| --- | --- | --- |
| **Git Configuration** | **Git Name** and **Git Email** (both marked **Required**) | `git config --global user.name` / `user.email` |
| **Connect Your AI Agents** | A **Login** for each agent you want to use; every one is optional | The agent's own credential store |

Use **Next** / **Previous** to move between steps and **Complete Setup** on the last one. The
agents step says *"You can configure these later in Settings."* — you can finish the wizard with no
agent connected and connect one afterwards in **Settings → Agents**.

![The first-run onboarding wizard](../screenshots/onboarding.png)

**3. Land on the Fleet overview.** The home page reads *"Everything in flight across your
projects, without opening one."* and lists the fleet's running sessions, recently ended sessions
and task counts. The left sidebar lists every discovered project with its session count.

![The Fleet overview after onboarding](../screenshots/home-overview.png)

**4. Add a project.** Click the **Create new project** button in the sidebar's **Projects** tab (its
tooltip is *"Create new project"*). The **Create New Project** wizard asks three steps — **Type**,
**Configure**, **Confirm**:

1. **Existing Workspace** (a directory that is already on the server) or **New Workspace**
   (create one, optionally cloning a repository).
2. **Workspace Path**, plus **GitHub URL (Optional)** for a clone. **GitHub Authentication** is
   only needed for private repositories.
3. Review the path and clone source, then confirm.

**5. Start a session.** Select the project and click **New Session**. The empty state is titled
**Choose Your AI Assistant**: pick a provider and model on the card (for example
`Claude · Default (recommended)`), optionally switch on **Keep this session running (resident)**,
and type in the composer. The first send creates the session and adds it under the project.

![The New Session state: provider card, resident switch and composer](../screenshots/new-session.png)

If the agent account is not connected yet, the turn answers with the agent's own message — for
Claude, *"Not logged in · Please run /login"* — and the session still exists. Connect the account
in **Settings → Agents**, then send again.

## 常见问题（Common questions）

**Does Cloudpit need its own database of conversations?**
No. It discovers the transcript files the agent CLIs already write under your home directory and
indexes them. Deleting Cloudpit's database does not delete those transcripts.

**Can I use more than one agent?**
Yes. All seven providers are available side by side, and a session belongs to the provider it was
started with. See [Providers and models](./providers-and-models.md).

**The wizard did not appear.**
It runs once per account (`has_completed_onboarding`). An account that has finished it goes
straight to the Fleet overview; the same settings stay editable under **Settings**.

**Which port does it use?**
`3001` by default. The admin guide covers changing it, running under systemd and reverse proxies:
[Deployment](../admin/deployment.md) and [Configuration](../reference/configuration.md).

## 相关（Related）

- [Workspace and sessions](./workspace-and-sessions.md) — projects, conversations and the sidebar.
- [Chat and composer](./chat-and-composer.md) — sending a first message.
- [Providers and models](./providers-and-models.md) — the seven agents and their logins.
- [Settings and diagnostics](./settings-and-diagnostics.md) — where the wizard's fields live later.
- [Deployment](../admin/deployment.md) — a persistent install.
