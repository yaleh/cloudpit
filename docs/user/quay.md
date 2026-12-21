# Quay

*The task board inside a project: states, evidence, the driver, and the session's own tasks.*

## 这个功能是什么（What this is）

Quay is Cloudpit's task store and work driver. The **Quay** workspace tab reads one project's board
through that project's quay CLI and shows it beside the conversation:

| Section | Reading |
| --- | --- |
| Status band | **Driver running** / **Driver idle** / **Driver stale** / **Not configured** / **Driver status unavailable**, plus ready, needs-human and in-flight counts and the suite state |
| **LOOP PULSE** | A packed, five-lane Gantt view of worker runs, with live windows from 1h to 24h and history windows of 7d or 30d |
| **TESTS** | The project's test command state and recent suite runs |
| **FAN-IN** | The merge/fan-in state |
| **THIS SESSION** | Tasks and goals this conversation created or mentioned |
| **TASK LEDGER** | The task list with each task's status and acceptance-criteria reading |
| **STAGE GOALS** | The project's goals and their achieved AC counts |
| **IN FLIGHT** | Tasks currently being worked |
| **DRIVER** | Worker driver state, last record and configuration issues |
| **ADRS** | Architecture decision records |

Task states shown in the board are the store's own: **todo**, **ready**, **needs human**,
in progress, **done**, **superseded**. A task's AC line reads **AC N/M achieved**,
**awaiting adjudication**, or **no AC linked** — the panel reports evidence state, not a guess.

The tab is offered only when the project carries `.quay/config.yml`. The cockpit's fleet view reads
the same store across projects; see [Cockpit](./cockpit.md).

## 怎么用（How to use it）

**Turn it on for a project.** Run the project's Quay setup (for example `/quay:init`), which writes
`.quay/config.yml` and pins the project-scoped CLI. Reopen the project; the **Quay** tab appears
after the next project read.

**Read the board.** Open the **Quay** tab. The status band answers whether a worker driver is
running before you look at individual tasks. A stale or unavailable driver is a reading, not an
error page: the panel still renders what it could read and names what it could not.

**Start from the conversation.** Tasks and goals mentioned in the session are grouped under
**THIS SESSION**; tasks created by a session appear in **Tasks started in this session**, with
their stage (**Filed**, **Ready**, **In progress**, **Merged, pending release**, **Built, pending
restart**, **Live**, **Blocked**, **Needs a person**, **Superseded**). Selecting a task opens its
detail or sends its id into the conversation, depending on the surface.

**Read the run timeline.** **LOOP PULSE** packs overlapping worker runs into five lanes. Choose a
live window (**1h**, **3h**, **6h**, **12h**, or **24h**) or a history window (**7d** or **30d**).
Hover a run bar for its task, state, duration and timestamps. The adjacent **TESTS** strip shows
recent suite outcomes on the same time axis. Empty windows, unavailable run data and plugin
compatibility errors are shown as distinct states; none should be read as a populated run history.

**Use the pulse panel.** The session header's pulse control opens **Loop pulse**: task and goal
counts, in-flight work, the run timeline and the test timeline. It is a read of the same store, not
a second board.

**Drive work.** The cockpit is where a fleet-level decision is made; the Quay tab is where a
project's tasks are inspected. Both read through the project's quay CLI. The driver's own verbs
(`task list`, `goal list`, `adr list`, `driver status`, `config validate`) are the ones the panel
calls.

**If the CLI is missing.** The panel shows one line per failed read, for example
*"no quay CLI for this project: quay is missing and no "quay" is on PATH. Run /quay:init in this
project to install a project-scoped CLI."* Fix the CLI entrypoint or install the plugin, then
refresh the panel.

![A live Quay board with worker-run Gantt lanes and test history](../screenshots/quay-panel.png)

## 常见问题（Common questions）

**Why is a task "ready" but not "done"?**
A task reaches done only when its acceptance criteria and definition of done carry passed evidence.
Merging code is not completion; the panel shows the AC reading beside the state so the difference is
visible.

**What does "awaiting adjudication" mean?**
The task's ACs reached a reading, but the goal-level adjudication has not happened yet. It is not a
failure and not a done state.

**The panel says the driver is stale.**
The worker driver has not written a record within its round interval. Check the **DRIVER** section's
last record and configuration issues; a stale driver does not change task states.

**Why does the tab offer nothing?**
The project has no `.quay/config.yml`, or the server cannot resolve a quay CLI. Run the setup, then
reopen the project.

## 相关（Related）

- [Cockpit](./cockpit.md) — fleet-level attention, decisions and the phone remote.
- [Workspace tabs](./workspace-tabs.md) — where the Quay tab sits in the strip.
- [Architecture](./architecture.md) — the graph view beside it.
- [Quay panel screenshots](./screenshots.md) — the captured board.
