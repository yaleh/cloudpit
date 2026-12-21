# Evidence records

This directory holds verification evidence: the readings, ledgers and screenshots a task cites
as proof that its acceptance criteria were actually exercised. It is a dated record, not a
source directory and not a scratch pad.

## Naming

An entry is named after the task that declares it:

- `docs/evidence/<task-id>/` — a directory, when the task owns several artifacts (a run ledger
  plus screenshots, or one directory per acceptance arm);
- `docs/evidence/<task-id>.json` (or `.md`, `.txt`) — a single artifact for that task.

`<task-id>` is the stem of `tasks/<task-id>.md`. Anything that cannot be named that way is
frozen in [`legacy-paths.txt`](./legacy-paths.txt) and is never renamed: task records and
evidence JSON cite these paths, so the path is part of the record (see
[the docs index](../README.md#internal-records)).

## Runs and the `latest` pointer

A harness that runs repeatedly writes one immutable record per run, labelled with its
`ACCEPTANCE_RUN_LABEL` or a UTC stamp plus pid (`run-<stamp>-<pid>.json`, with the same label
in its screenshot names). `latest.json` is a pointer to the most recent complete run, promoted
atomically; it is never edited by hand. A run that cannot name itself (`<label>.failed.json`)
does not promote.

Do not hand-copy screenshots over a canonical name. If a fresh capture is wanted, it is a new
labelled run; the old record stays.

## What belongs here

- readings captured from a real run against a named tree (fingerprint + scenario ledger);
- screenshots that are evidence for a task's UI arm;
- acceptance notes that say what was operated and what was observed.

Not here: session scratch (`tmp/`), generated product screenshots (`docs/screenshots/`), or a
file that no task cites. `npm run check:tree` enforces the naming rule for new entries and
fails on tracked machine-local paths.
