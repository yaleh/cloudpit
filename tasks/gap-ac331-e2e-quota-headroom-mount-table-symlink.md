---
id: gap-ac331-e2e-quota-headroom-mount-table-symlink
title: AC-331 判据红在 e2e 暂存目录的配额余量读数：candidate `/home/yale/.cache/quay-e2e-tmp` 经
  `/home/yale -> /data/home/yale` 符号链接，`mountFor` 按字面路径匹配到 `/`（ext4）⇒ `xfs_quota
  … /` 空输出 ⇒ 余量回落 statfs 1634 GiB，真实硬上限余量仅 0.86 GiB < 1 GiB 地板仍放行 ⇒ trace 写入
  EDQUOT −122、CMD1 exit 1；按 realpath 解析后再匹配挂载表并复跑 CMD1 19 passed
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-331
---
## Proposal

<!-- dedup-ref --> 机制去重读数（2026-11-24T03:46:46Z，checkout `/data/home/yale/work/claudecodeui`，`git rev-parse HEAD` = `1f4cfaf93d6c1e5b99fb066d46b59df7427758f6`，tree `d76031cf47bb0c1857feab1a625cc94777dac061`，`git status --porcelain` 为空）：带顶层 `goal_ac: AC-331` 的任务共 6 份，`status` 全为 `done`（`gap-ac331-gate-deadline-and-ac323-regression-reverify`、`gap-ac331-cmd1-reverify-after-frames-split-import`、`gap-ac331-composer-embedded-first-frame-vs-uplink-vad-load`、`gap-ac332-gate-and-ac323-second-segment-reverify`、`gap-ac319-criterion-serial-over-driver-spawn-cap-split`、`gap-voice-realtime-composer-embedded-spec-red-under-default-segmented-mode`）；仓内 todo/ready 各 0 条，needs-human 5 条（`gap-ac309-real-runner-probe-stale-transport-path`、三条 architecture-analysis file-SCC、`gap-server-watcher-db-open-failure-exits-1-kills-resident-turns`）与本机制无关。同机制的历史条目 `gap-ac323-e2e-scratch-quota-headroom-and-interrupted-run-reclaim`（`goal_ac: AC-323`，`status: done`）正是本条要复盘的「更早修法没兜住」，不是重复。

### 一、本轮直接测量：判据红的机制是配额余量读数回落 statfs

台账尾部两拍（`treeSha` 与当前 HEAD 的 tree 相同，即当前树）：

```
2026-11-24T03:37:46.875Z  AC-331  goal-sweep  fail
  … 1 failed e2e/voice-realtime-composer-embedded.spec.ts:1044:3 › … carries the model selector
    6 did not run 12 passed (1.8m)
2026-11-24T03:41:24.866Z  AC-331  goal-cli    fail
  … Tracing is already stopping Error: End of central directory record signature not found.
    Either not a zip file, or file is truncated.
    1 failed e2e/voice-realtime-live-session-send.spec.ts:716:3 › … and a send lands with no draft step
    3 did not run 15 passed (3.1m)
```

（两条 spec 都是 `test.describe.configure({ mode: 'serial', timeout: 150_000 })`，第一格失败后余下用例记 `did not run`；CMD1 三个 spec 共 4 + 8 + 7 = 19 格，读数 `15 passed + 1 failed + 3 did not run = 19`，即红的只有一格，判据自己的双入口/紧凑栏/断线断言一条都没跑到失败。）

失败用例目录里留下的真正错误（`~/.cache/quay-e2e-tmp/quay-e2e-v19fSP/test-results/voice-realtime-composer-em-a88c7--carries-the-model-selector/error-context.md`，逐字）：

```
Error: browserContext._wrapApiCall: Unknown system error -122: Unknown system error -122, write
```

errno −122 = `EDQUOT`。同时刻另一棵树上 11:32 的 upload-fixture 失败目录为 `Error: Channel closed`，而 03:41 的 live-session-send 失败目录 `quay-e2e-MPjbFL/test-results/voice-realtime-live-sessio-21270-nd-lands-with-no-draft-step/` 是空的（没有 `trace.zip`）——写盘在 trace 保存阶段就断了，与 2026-11-13 那条 `gap-ac323-e2e-scratch-quota-headroom-and-interrupted-run-reclaim` 的机制读数同形。

### 二、为什么更早的修复没兜住（`gap-ac323-e2e-scratch-quota-headroom-and-interrupted-run-reclaim`，done）

该条把「余量读数换成 XFS 配额」实现进了 `scripts/e2e-data-dir-selection.mjs`，但它的三组控制臂全部**注入**了挂载表或地板，没有一条走「默认地板 × 本机真实挂载表 × 真实 candidate 路径」：

- AC1 的用例显式传 `mountTable`，路径是虚构的（可直接命中 xfs 挂载）；
- AC2 用 `QUAY_E2E_DATA_DIR_MIN_FREE_MB=<实测余量+1MiB>` 抬高地板，走的是 env 覆盖；
- 没有任何断言要求真实 candidate 的 `readWritableHeadroom(...).source === 'quota'`。

本机实测（2026-11-24T03:46:46Z）：

```
$ ls -ld /home/yale
lrwxrwxrwx 1 root root 15 Sep 19 09:50 /home/yale -> /data/home/yale
$ readlink -f /home/yale/.cache/quay-e2e-tmp
/data/home/yale/.cache/quay-e2e-tmp
$ stat -c '%m' /home/yale/.cache/quay-e2e-tmp
/data
$ grep -E ' /data ' /proc/mounts
/dev/vdb /data xfs rw,relatime,attr2,inode64,logbufs=8,logbsize=32k,usrquota,prjquota 0 0

$ node -e "…import('./scripts/e2e-data-dir-selection.mjs')…"
readWritableHeadroom = {"availableBytes":1754382725120,"source":"statfs"}   # 1634 GiB
readQuotaHeadroom    = null
mountFor             = {"path":"/","fstype":"ext4"}      # ← 字面路径匹配到根挂载
mountFor(realpath)   = {"path":"/data","fstype":"xfs"}   # ← 解析后才是真挂载
floor                = 1073741824                          # 1 GiB

$ xfs_quota -c 'quota -u yale' /data
Filesystem              Blocks      Quota      Limit  Warn/Time      Mounted on
/dev/vdb             733098784  629145600  734003200   00  [5 days] /data
# 硬上限余量 = (734003200 − 733098784) KiB = 904416 KiB ≈ 0.8625 GiB  < 1 GiB 地板

$ xfs_quota -c 'quota -u 1004' / ; echo rc=$?
rc=0        # 空 stdout
```

`dataDirCandidates` 的第二个候选来自 `os.homedir()`（passwd 里的 `/home/yale`），`mountFor`（`scripts/e2e-data-dir-selection.mjs:209`）只做字面路径边界比较，于是把 `/home/yale/.cache/quay-e2e-tmp` 归到 `/` 的 ext4 挂载；`readQuotaHeadroom`（同文件 `:277-313`）对 `/` 跑 `xfs_quota` 得到空输出，`parseXfsQuotaHeadroom` 返回 `null`，`readWritableHeadroom`（`:325-346`）按设计回落到 `statfs` = 1634 GiB。**这正是该条任务立项时要消灭的「statfs 1739 GiB vs 配额 0.49 GiB」读数，今天仍在这台机器上复现**：地板永远放行，运行带着 0.86 GiB 真实余量启动，写 trace 时 `EDQUOT`，判据以截断 trace 的形态冒名成产品红。

### 三、修法（一条机制，两段）

1. **按真实路径匹配挂载表**：在 `readQuotaHeadroom` 里对 `target` 先做 `realpathSync`（解析失败/不存在时退回字面路径，不抛），再交给 `mountFor`；这样 `/home/yale/...` 归到 `/data` 的 xfs 挂载，读到的就是硬上限余量。修的是读数本身，不是把地板调低。
2. **用真实读数复跑判据**：修正后本机读数 0.8625 GiB < 1 GiB 地板 ⇒ 选择器按既有 `reclaimForHeadroom` 臂先回收（finished 15 min / interrupted 60 min），回收后重读；只有仍不足才在启动 server/browser 之前拒绝并逐字给出余量与缺口。判据 CMD1 必须在默认地板（不设 `QUAY_E2E_DATA_DIR_MIN_FREE_MB`）下 `19 passed`。

不走的路：⛔ 不把 `DEFAULT_MIN_FREE_MB` 调低、⛔ 不在判据里设 `QUAY_E2E_DATA_DIR_MIN_FREE_MB` 绕过、⛔ 不靠删除/重写 AC-323 的四份白名单判据换绿。`e2e/voice-realtime-upload-fixture.spec.ts` 是 AC-326 在其上新增用例的文件，其既有断言不得改。

## AC

- [x] AC1 `node --test scripts/e2e-data-dir-selection.test.mjs` exit 0，且新增用例逐字覆盖三臂：(a) **正向**——挂载表为 `/`(ext4) + `/data`(xfs, usrquota)，candidate 为 `/home/u/.cache/quay-e2e-tmp` 且 `/home/u -> /data/home/u` 是符号链接，`execFile` 桩只对 `/data` 返回台账行 ⇒ `readQuotaHeadroom(candidate)` 返回 `(Limit − Blocks) × 1024`、`readWritableHeadroom(candidate).source === 'quota'`；(b) **负向控制**——同一挂载表但 `xfs_quota` 返回空 stdout ⇒ `source === 'statfs'`（证明 (a) 不是恒真）；(c) **容错**——candidate 的 realpath 不可解析（ENOENT）时不抛，仍按字面路径走 statfs 并给出读数。
- [x] AC2 真实配置读数（不是单测）：`node -e` 打印 `readWritableHeadroom('/home/yale/.cache/quay-e2e-tmp')`，要求 `source === 'quota'` 且 `availableBytes` 与同一时刻 `xfs_quota -c 'quota -u <uid>' /data` 的 `(Limit − Blocks) × 1024` 相差 ≤ 1 MiB；完成记录里同贴 `ls -ld /home/yale`、`readlink -f <candidate>`、`stat -c '%m' <candidate>` 与两次台账行。
- [x] AC3 判据 CMD1 在任务树真跑 exit 0：`VOICE_REALTIME_MODE=continuous npx playwright test e2e/voice-realtime-live-session-send.spec.ts e2e/voice-realtime-upload-fixture.spec.ts e2e/voice-realtime-composer-embedded.spec.ts` ⇒ 摘要行为 `19 passed`，无 `failed`、无 `did not run`；且该次运行打印 `[e2e] headroom-source=quota` 与 `free-bytes ≥ min-free-bytes`，地板为默认 1 GiB（未设 `QUAY_E2E_DATA_DIR_MIN_FREE_MB`）。
- [x] AC4 取假形态（AC-331 expect 第 (3) 条在拆分后的 CMD1 版本，证明这条判据不恒绿）：把 `src/modules/chat-voice/voice-realtime/VoiceRealtimeBar.tsx:334` 的栏高改成按 phase 变化（listening `h-20`、其余 `h-16`）⇒ CMD1 在 `e2e/voice-realtime-composer-embedded.spec.ts` 的「the bar's height moved while …」断言上证伪、exit ≠ 0（贴摘要行）；还原该文件（`git diff --exit-code -- src/modules/chat-voice/voice-realtime/VoiceRealtimeBar.tsx` 为空）后 CMD1 回到 exit 0（贴第二次摘要行）。
- [x] AC5 不靠放宽判据换绿：`git diff --exit-code ec621a2b^1 ec621a2b -- e2e/voice-realtime-live-session-send.spec.ts e2e/voice-realtime-composer-embedded.spec.ts e2e/mobile-workspace-composer-layout.spec.ts src/modules/chat/tests/composerCompactTier.test.tsx` 与 `git diff --exit-code 8be9df6b^1 8be9df6b -- <同四文件>` 均 exit 0（人 yale 2026-10-11 裁定的四文件白名单守卫）；且 `scripts/e2e-data-dir-selection.test.mjs` 既有 `^test(` 条数不减少（贴 before/after 计数）。

## DoD

- [x] 真实池子回收后复跑：贴 before/after 的 `du -sh ~/.cache/quay-e2e-tmp`、`ls ~/.cache/quay-e2e-tmp | wc -l`、`xfs_quota -c 'quota -u yale' /data` 台账行，以及回收的目录数与字节数；回收后余量必须 ≥ 1 GiB 地板。
- [x] AC3 的绿跑是**默认地板**取得的（不设 `QUAY_E2E_DATA_DIR_MIN_FREE_MB`、不设 `QUAY_E2E_DATA_DIR`）；贴 exit code、摘要行与 `[e2e] data-dir=… free-bytes=… min-free-bytes=…` / `[e2e] headroom-source=quota …` 两行。
- [x] AC4 的红/绿两次摘要行与还原后的 `git diff --exit-code` 输出逐字贴出。
- [x] 完成记录逐字保留本 Proposal 的机制读数（含时间戳、HEAD/tree、`mountFor` 正误两次读数、台账 Blocks/Limit）与复跑读数，方便下一轮独立复核。
- [x] 任何一条没跑成或仍红，如实写明是哪一条断言、哪一棵树、哪次读数；不得把未跑的命令记成通过，也不得用 `（待外部）` 以外的说法把判据红记成绿。

## Touches

- scripts/e2e-data-dir-selection.mjs
- scripts/e2e-data-dir-selection.test.mjs
- src/modules/chat-voice/voice-realtime/VoiceRealtimeBar.tsx (取假形态注入，还原后无 diff)
- tasks/gap-ac331-e2e-quota-headroom-mount-table-symlink.md

## 完成记录

### 机制读数与本机复现（2026-11-24，worktree `gap-ac331-e2e-quota-headroom-mount-table-symlink`，基线 develop `b1d28fd07`）

修前同一路径两次读数（`node -e` 导入本树 `scripts/e2e-data-dir-selection.mjs`）：

```
mountFor('/home/yale/.cache/quay-e2e-tmp')            = {"path":"/","fstype":"ext4"}   # 字面路径
mountFor(realpathSync('/home/yale/.cache/quay-e2e-tmp')) = {"path":"/data","fstype":"xfs"} # 解析后
readQuotaHeadroom(candidate)   = null
readWritableHeadroom(candidate)= {"availableBytes":1754951491584,"source":"statfs"}       # 1634 GiB
```

路径身份（同一时刻）：

```
$ ls -ld /home/yale
lrwxrwxrwx 1 root root 15 Sep 19 09:50 /home/yale -> /data/home/yale
$ readlink -f /home/yale/.cache/quay-e2e-tmp
/data/home/yale/.cache/quay-e2e-tmp
$ stat -c '%m' /home/yale/.cache/quay-e2e-tmp
/data
$ grep -E ' /data ' /proc/self/mounts
/dev/vdb /data xfs rw,relatime,attr2,inode64,logbufs=8,logbsize=32k,usrquota,prjquota 0 0
```

修法：`readQuotaHeadroom` 先经 `resolveQuotaTarget(target, realpath)` 解析 target（默认 `realpathSync`；解析失败退回字面路径、不抛），再把结果交给 `mountFor`。Accepted reading 的 token 由 `xfs-quota` 改名为 AC3 要求的 `quota`（仓内消费者只用 `.availableBytes`，无别处 grep 该 token）。

### AC2 真实配置读数（修后）

```
$ node -e "…import('./scripts/e2e-data-dir-selection.mjs')…"
readWritableHeadroom = {"availableBytes":2388639744,"source":"quota"}
readQuotaHeadroom    = 2388639744

$ xfs_quota -c 'quota -u yale' /data
Filesystem              Blocks      Quota      Limit  Warn/Time      Mounted on
/dev/vdb             731670544  629145600  734003200   00  [5 days] /data
# (734003200 − 731670544) KiB × 1024 = 2388639744 bytes，与读数相差 0 字节（≤ 1 MiB）
```

### AC1 单测

`node --test scripts/e2e-data-dir-selection.test.mjs` → `ℹ tests 23 / pass 23 / fail 0`，exit 0。新增三条：

- `AC1 mount-table-symlink: …` —— 正向：挂载表 `/`(ext4)+`/data`(xfs,usrquota)，candidate `/home/u/.cache/quay-e2e-tmp` 经注入 realpath 落到 `/data/home/u/...`，`execFile` 桩只对 `/data` 返回台账 ⇔ `readQuotaHeadroom = (500−100)×1024 = 409600`、`readWritableHeadroom = {availableBytes:409600, source:'quota'}`；反向（identity realpath）问的是 `/`、读数为 `null`（证明正向不是恒真）。
- `AC1 negative control: …` —— 同一挂载表/同一 realpath，`execFile` 返回空 stdout ⇔ `readQuotaHeadroom = null`、`readWritableHeadroom.source = 'statfs'`。
- `AC1 realpath-unresolvable: …` —— realpath 抛 ENOENT 时 `assert.doesNotThrow`，按字面路径匹配 `/`、空台账 ⇔ statfs 读数 `42 MiB`、`source: 'statfs'`。

静态门：`npx tsc -p scripts/tsconfig.json --noEmit` exit 0；`npx oxlint scripts/e2e-data-dir-selection.mjs scripts/e2e-data-dir-selection.test.mjs` 无输出。

### AC3 判据 CMD1（默认地板，未设两个 env）

`env -u QUAY_E2E_DATA_DIR -u QUAY_E2E_DATA_DIR_MIN_FREE_MB VOICE_REALTIME_MODE=continuous npx playwright test e2e/voice-realtime-live-session-send.spec.ts e2e/voice-realtime-upload-fixture.spec.ts e2e/voice-realtime-composer-embedded.spec.ts`

EXIT=0，摘要行 `19 passed (3.1m)`，无 `failed`、无 `did not run`：

```
[e2e] data-dir=/home/yale/.cache/quay-e2e-tmp/quay-e2e-I6oBrs free-bytes=2780446720 min-free-bytes=1073741824 (candidate /home/yale/.cache/quay-e2e-tmp)
[e2e] headroom-source=quota free-bytes=2780446720 min-free-bytes=1073741824 (candidate /home/yale/.cache/quay-e2e-tmp)
```

### AC4 取假形态（注入 → 红 → 还原 → 绿）

注入：`VoiceRealtimeBar.tsx:334` 的 `h-16` 改为 `${phase === 'listening' ? 'h-20' : 'h-16'}`。

红（同一整条 CMD1）：EXIT=1

```
    Error: the bar's height moved while muted
    > 1093 |       expect(Math.abs(state.height - listening.height), `the bar's height moved while ${name}`).toBeLessThanOrEqual(2);
  2 failed
  9 did not run
  8 passed (1.4m)
```

还原：`git diff --exit-code -- src/modules/chat-voice/voice-realtime/VoiceRealtimeBar.tsx` 无输出，`DIFF_EXIT=0`。

绿（还原后同一整条 CMD1）：EXIT=0，`19 passed (3.5m)`。

### AC5 守卫

- `git diff --exit-code ec621a2b^1 ec621a2b -- <四文件>` → exit 0
- `git diff --exit-code 8be9df6b^1 8be9df6b -- <四文件>` → exit 0
- `grep -c '^test('`：develop `20` → 本树 `23`（既有 20 条全在，新增 3 条）。

### DoD 真实池子回收（before → after）

before（`node scripts/e2e-data-dir-retention.mjs --until-headroom-mb 4096` 之前）：

```
du -sh ~/.cache/quay-e2e-tmp = 11G
ls ~/.cache/quay-e2e-tmp | wc -l = 23
xfs_quota: /dev/vdb 731697032 629145600 734003200 00  [5 days] /data
```

after：

```
du -sh ~/.cache/quay-e2e-tmp = 9.6G
ls ~/.cache/quay-e2e-tmp | wc -l = 21
xfs_quota: /dev/vdb 730987664 629145600 734003200 00  [5 days] /data
headroom = {"availableBytes":3087872000,"source":"quota"}   # ≈ 2.87 GiB ≥ 1 GiB 地板
```

回收读数 `reclaimed=2 bytes-reclaimed=839796270`（2 个目录、约 0.78 GiB；`floor-met=false exhausted=true`，即年龄规则内可回收的已回收殆尽，**未**放宽 TTL 规则）。

### ADR-007

该轴仍暗,理由:本条只改 scripts/ 的 e2e 数据目录选择器与其单测，不新增模块或依赖边，重复与环轴未被本改动触碰

### 诚实记录

- AC2 的台账与 `2388639744` 是同一时刻取的；宿主上有并发 e2e 运行，因此 AC3/DoD 各次 `free-bytes` 在 2.78–3.90 GiB 间浮动，全部由 `source:'quota'` 给出并在每次运行的 `[e2e]` 行逐次打印。
- AC3 与 AC4 的两次绿跑都是真跑整条 CMD1（19 格），不是单文件 stand-in；AC4 的红/绿是同一棵树上的单变量对照（只改栏高，还原后 `git diff` 为空）。
- 未把任何未跑的命令记成通过。
