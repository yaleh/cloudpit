# Disk retention

This checkout accumulates machine-local state that git deliberately ignores. It is not part of
the product, but it competes for the same disk as the repository and the worktrees. The rule is
the same one the tree check enforces: every path has one owner, and local state has a retention
policy rather than growing forever.

## Ownership

| Path | Owner | Can be regenerated? | Retention |
| --- | --- | --- | --- |
| `tmp/` | sessions and acceptance runs | usually (scratch) | 14 days unless cited by a task/evidence/doc |
| `.archguard/cache/`, `.archguard/output/`, `query.backup-*` | ArchGuard refresh | yes | 7 days, never while a refresh/query runs |
| `.playwright-mcp/` | Playwright MCP browser profile | yes | 7 days, never while the MCP process runs |
| `.deploy-backups/` | deployment snapshots | no | keep the newest; older than 30 days may go |
| `.quay/*.jsonl`, `.quay/suite-logs/` | quay drivers | no (append-only readings) | archive + truncate only while quiescent; never rename |
| `server.log` | the running server / systemd unit | no | archive + truncate; move to journald/logrotate for a durable fix |
| `/data/home/yale/work/<clone>-*` (siblings) | ad-hoc clone/criterion runs | yes | manual; verify no process uses the directory first |
| `experiments/*/.venv`, downloaded data | experiment owners | yes, from the pinned notes | remove the environment; archive the data |

`.quay` is shared through hard links by the worktrees, and `server.log` is shared the same way by
older clone directories. Deleting one name frees nothing until every link is gone; only an
**in-place truncation** (`: > file`) releases the space for all of them. That is why the sweep
below does not touch either path.

## Quiescence gate

Never clean state while a driver is using it. The gate is:

```bash
pgrep -af 'full-suite-runner|worker-driver|suite-load-sampler|driver-anchor|promotion-driver' \
  | grep claudecodeui
```

An empty output means the quay side is idle. For ArchGuard and Playwright, check
`pgrep -af 'archguard|playwright-mcp'`. `retention-sweep.mjs --apply` refuses to run while a
quay driver for this checkout is alive; the rest is the operator's check.

## What the sweep handles

```bash
npm run retention:dry                 # print DELETE/KEEP rows, sizes and ages
node scripts/retention-sweep.mjs --apply
```

It only touches `tmp/`, `.archguard/{cache,output,query.backup-*}`, `.playwright-mcp/` and
`.deploy-backups/`. A `tmp/` entry cited anywhere in `tasks/`, `goals/` or `docs/` is kept: the
citation is the record that the path mattered. An entry that is both uncited and older than 14
days is a DELETE candidate. The newest deployment snapshot is always kept.

`--apply` is still a deliberate operator action, not a timer effect. Run the dry run, read the
rows, then apply in the same quiescent window.

## What stays manual

```bash
# .quay append-only readings: archive first, then truncate in place (shared inodes survive)
tar -czf /data/archive/quay-$(date -u +%FT%TZ).tgz .quay/*.jsonl
: > .quay/goal-round.jsonl            # repeat per audit ledger; keep measure-history for trends

# server.log: the same in-place truncation
cp server.log /data/archive/server-$(date -u +%FT%TZ).log
: > server.log

# .quay/suite-logs is per-run scratch; keep a month
find .quay/suite-logs -mindepth 1 -maxdepth 1 -mtime +30 -exec rm -rf {} +

# sibling clones / criterion copies: verify no cwd or open fd first
for d in /data/home/yale/work/.claudecodeui-envfree-* \
         /data/home/yale/work/voice-capture-false-forms-* \
         /data/home/yale/work/.voice-capture-process-check-*; do
  [ -d "$d" ] && lsof +D "$d" >/dev/null 2>&1 && echo "in use: $d" || du -sh "$d"
done
```

For worktrees, use `git worktree remove` and never `rm -rf`: a registered worktree carries git
metadata. `*-clientroot-cache` directories are content-addressed render caches and can be removed
when no run is active.

## Durable fixes (upstream)

`quay` ships a carrier-retention mechanism (`plugin/scripts/carrier-retention.ts`): six
`*-round` carriers, archive-by-move with optional gzip, readers that fall back through the
archived carrier, default disabled. Quay's own workspace enables it (`.quay/config.yml`,
8 MiB live window + gzip); this checkout's `.quay/config.yml` has no `retention:` block, so
the mechanism is present but the policy is not applied here. Enabling that block is the first
step; the six-carrier coverage gap below is the second.

Not covered by those six carriers: `measure-history.jsonl`, `gate-events.jsonl`,
`checker-cost.jsonl`, `quality-round.jsonl`, `arch-review-round.jsonl`,
`promotion-outcome.jsonl`, `worker-outcome.jsonl`, and the per-run suite-load/log files. For
those, archive + in-place truncate stays manual until the carriers are extended. `suite-logs`
retention is host-side (quay has no such path), as is `server.log`:
`scripts/install-server-unit.sh` fixes it at the checkout root; moving the default to journald
or `/var/log/cloudpit` plus logrotate is a deployment change.

The hard links across worktrees are this workspace's provisioning, **not** a quay mechanism:
quay's own `.quay/goal-round.jsonl` has link count 1, while this checkout's has 26. A
per-checkout `du` therefore misattributes shared inodes; never read it as quay state.
