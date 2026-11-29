# Isolated acceptance environment — probe evidence

- task: `gap-isolated-acceptance-environment`
- generated: 2026-11-29T11:54:18.362Z
- candidate: `a71f1c1da9cdb37839b1ccac911cd4fbfdc4c329` (tree `2b828c5c79f637fffcf23508dffa2c986825c544`)
- worktree: `/data/home/yale/work/claudecodeui-worktrees/gap-isolated-acceptance-environment`

## Instance

- unit: `cloudpit-acceptance-66cef373ca274a71.service`
- url: http://127.0.0.1:16409 (port 16409)
- pid: 2544065 (procStart 80504587)
- InvocationID: `4c3e2962656f483a961d07fc8d417aa3`
- cgroup: `/user.slice/user-1004.slice/user@1004.service/app.slice/cloudpit-acceptance-66cef373ca274a71.service`
- resources read back: MemoryMax=2147483648, MemorySwapMax=0, CPUQuotaPerSecUSec=2000000, TasksMax=512
- build sha: `a71f1c1da9cdb37839b1ccac911cd4fbfdc4c329`

## Production (read-only)

- unit: `claudecodeui-server.service` at http://127.0.0.1:3001
- before/during/after health: 200/200/200 (build `6033818f79aa283c2946f6b5f4946fabe914f3fd`)
- identity stable: true
- stop/restart/write calls: 0/0/0

## Cycles, persistence, rebuild

- cycles completed: 2
- restart preserved user/project/session: true/true/true
- browser after restart: true
- snapshot-safe rebuild: `a71f1c1da9cdb37839b1ccac911cd4fbfdc4c329` → `9722fba73ad105cd4ca06c481a8623569634c0d9` (health `9722fba73ad105cd4ca06c481a8623569634c0d9`), state preserved: true
- idempotent second stop: exit 0, idempotent=true

## Browser

- real chromium login through the standard form: true
- project opened: true; session opened: true; conversation visible: true
- screenshots: `docs/evidence/isolated-acceptance-environment/cycle1-after-login.png`, `docs/evidence/isolated-acceptance-environment/cycle1-session.png`

## Fault arms

- `after-spawn`: exit 1; residuals {"ownedResidualProcesses":0,"ownedResidualScopes":0,"ownedResidualListeners":0}; sentinel unchanged true
- `after-auth`: exit 1; residuals {"ownedResidualProcesses":0,"ownedResidualScopes":0,"ownedResidualListeners":0}; sentinel unchanged true
- `auth-failure`: exit 1; residuals {"ownedResidualProcesses":0,"ownedResidualScopes":0,"ownedResidualListeners":0}; sentinel unchanged true
- `port-conflict`: exit 1; residuals {"ownedResidualProcesses":0,"ownedResidualScopes":0,"ownedResidualListeners":0}; sentinel unchanged true

## Re-run

```bash
cd /data/home/yale/work/claudecodeui-worktrees/gap-isolated-acceptance-environment
ACCEPTANCE_PRODUCTION_URL=<production health URL> \
ACCEPTANCE_PRODUCTION_UNIT=<production unit> \
bash scripts/with-memory-cap.sh node scripts/verify-acceptance-instance.mjs \
  --worktree . --out tmp/isolated-acceptance-environment --json
```

Then re-read the evidence without starting anything:

```bash
node scripts/verify-acceptance-instance.mjs --check-evidence docs/evidence/isolated-acceptance-environment.json --json
```

Content digest: `a5ff19d5dec79a763f8d48fad83f6a9f34b5cbac1082ca289f5783ed760c1ca0`

