---
id: gap-brand-allowlist-ac4-pack-buffer
title: AC-451 判据 AC4 自红：npm pack --json 超出 execFileSync 默认 1 MiB 缓冲（ENOBUFS），真实
  tarball 臂需恢复可跑
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-451
---
## Proposal

AC-451 判据在 2026-12-12 直接复跑仍红：`npx tsx --tsconfig server/tsconfig.json --test scripts/brand-allowlist-check.test.mjs` 输出 `tests 11 / pass 10 / fail 1`，唯一红臂是 AC4，错误 `Error: spawnSync npm ENOBUFS`，位置 `scripts/brand-allowlist-check.test.mjs:180`。

机制（是判据夹具的缓冲上限，不是品牌回归）：AC4 用 `execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', <tmp>], { cwd: ROOT, encoding: 'utf8' })` 取打包结果，但没有传 `maxBuffer`；Node `execFileSync` 默认上限是 1 MiB（1,048,576 字节）。`npm pack --json` 会把整份打包文件清单写到 stdout，当前树实测 **1,067,639 字节**，超过默认上限 ⇒ `ENOBUFS`，npm 进程被 SIGTERM 掉，JSON 还没解析。tarball 本身仍然正确：`yalehwang-cloudpit-3.1.0.tgz`，`package/package.json` 的 `bin` 为 `{"cloudpit":"dist-server/server/modules/cli/cli.js"}`、`name` 为 `@yalehwang/cloudpit`。把 `maxBuffer: 128 * 1024 * 1024` 临时套到同一调用后，判据 **11/11 全绿、退出 0**（2026-12-12 实测；验证后工作树已还原）。其余 10 臂（可见面值、分发身份、allowlist 正负臂、注入 false-form、旧包名更新路径、文档面）本来就是绿的。

早先修复为何没兜住：AC4 由 `gap-cloudpit-visible-identity-flip`（done，承载 AC-451）落地，写入时 `npm pack --json` 输出还在 1 MiB 以下，默认 buffer 够用；此后打包面（`dist/`、`dist-server/`、`scripts/` 等）文件数增长，清单越过 1 MiB，判据变成对自身夹具上限红。品牌保证没有回退，是判据恢复红。`gap-goal-054-ac451-ac452-false-form-legs-unverified-by-criterion`（done）扩展的是 false-form 扫描面，与本机制无关。

<!-- dedup-ref -->机制去重：`task-granularity-advice --touches scripts/brand-allowlist-check.test.mjs` 的 `peers[]` 为空；任务库里没有 `goal_ac: AC-451` 的在飞任务（todo/ready/needs-human 均为空，两个 AC-451 任务均已 done）。

修法（执行者可择一，验收不变）：
(a) 给 `npm pack --json` 调用一个显式大方 `maxBuffer`（≥ 64 MiB，建议 128 MiB，或由打包面规模推导）；若 `tar -xOf` 读回的打包清单也有增长风险，同样显式给上限。
(b) 不再缓冲整份清单：跑 `npm pack --ignore-scripts --pack-destination <tmp>`（不带 `--json`），从目标目录取唯一 `*.tgz`，再 `tar -xOf` 读 `package/package.json`；tarball 名、bin、合成拒绝的断言保持原样。
⛔ 不得删弱任何断言，也不得把 AC4 改成只读仓库根 `package.json`：AC4 的价值就是真实打包产物的 bin 面。改动范围只到 `scripts/brand-allowlist-check.test.mjs`（以及本任务文件），不碰品牌生产面。

## 验证记录

- AC1 交付树（worktree `gap-brand-allowlist-ac4-pack-buffer`）判据：`npx tsx --tsconfig server/tsconfig.json --test scripts/brand-allowlist-check.test.mjs` → 退出码 0；计数器 `ℹ tests 11` / `ℹ pass 11` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 0` / `ℹ todo 0`（duration_ms 14195.41665）。
- 修复前同一命令在主检出（AC-451 判据实际执行树）：退出码 1；`ℹ tests 11` / `ℹ pass 10` / `ℹ fail 1`，唯一红臂 AC4：`Error: spawnSync npm ENOBUFS`（`code: 'ENOBUFS'`）。
- AC4 机制 A/B（同一主检出树；`--pack-destination` 均写 /tmp，未改主检出）：旧形状（无 `maxBuffer`）→ `old-default-buffer: FAIL code=ENOBUFS status=null signal=SIGTERM first_line=spawnSync npm ENOBUFS`；修复形状（`maxBuffer: 128 MiB`）→ `fixed-128MiB: OK stdout_bytes=1067639 tarball=yalehwang-cloudpit-3.1.0.tgz`。旁证：干净 worktree 的 manifest 仅 226,919 字节，红因是清单规模越过默认上限而不是品牌面。
- AC2/DoD 真实 tarball 读数：`tarball=yalehwang-cloudpit-3.1.0.tgz`；`package.name=@yalehwang/cloudpit`；`package.bin={"cloudpit":"dist-server/server/modules/cli/cli.js"}`；`checkPackedManifest(real tarball)=[]`；合成 `{ bin: { cloudcli: 'dist-server/server/modules/cli/cli.js' } }` → `synthetic_rejection_count=1`，`synthetic_rejection_message=the packed manifest must expose exactly the "cloudpit" bin, found ["cloudcli"]`。
- AC3 grep：`grep -nE "maxBuffer|pack-destination" scripts/brand-allowlist-check.test.mjs` → `182:      ['pack', '--ignore-scripts', '--json', '--pack-destination', packDirectory],` 与 `190:        maxBuffer: 128 * 1024 * 1024,`。
- AC5/DoD diff：`git diff --stat develop...HEAD` → `scripts/brand-allowlist-check.test.mjs | 10 +++++++++-`，`1 file changed, 9 insertions(+), 1 deletion(-)`；只改 pack 调用的 options（新增显式 `maxBuffer` 与注释），AC4 四条断言（tarball 命名、`bin` deepEqual、`checkPackedManifest` 空、合成 `cloudcli` 拒绝）一行未删，判据 `tests` 仍为 11。
- AC6 anti-drift：`git diff --name-only develop...HEAD` → 仅 `scripts/brand-allowlist-check.test.mjs`，无 Touches 之外文件；任务文件经 task_write 落 store 分支，故不在该三点 diff 内。

## ADR-007 暗轴

该轴仍暗,理由:本任务只给判据夹具的 execFileSync 调用补显式缓冲上限，未触碰模块依赖或架构面，无 L_D/L_G 读数。

## AC

- [x] AC1 判据真实通过：`npx tsx --tsconfig server/tsconfig.json --test scripts/brand-allowlist-check.test.mjs` 退出 0，输出含 `tests 11`、`pass 11`、`fail 0`（贴完整计数器行与退出码）。
- [x] AC2 AC4 仍验证真实 tarball：贴出判据输出/源码证据，证明 `npm pack` 真实产出 `yalehwang-cloudpit-*.tgz`、读回 `package/package.json` 的 `bin` 键 `deepEqual ['cloudpit']`、`checkPackedManifest(packedManifest)` 返回 `[]`，且合成 `{ bin: { cloudcli: ... } }` 被拒并点名 `cloudcli`。
- [x] AC3 1 MiB 默认上限依赖已消除：`grep -nE "maxBuffer|pack-destination" scripts/brand-allowlist-check.test.mjs` 显示 pack 调用带显式 `maxBuffer` ≥ 64 MiB，或已改为不带 `--json`、从目标目录发现 tarball 的路径（贴 grep 读数）。
- [x] AC4 假形态（机制证明）：用旧调用形状（无 `maxBuffer` 的 `execFileSync('npm', ['pack', '--ignore-scripts', '--json', ...])`）在当前树复现 `ENOBUFS`；同一树上的修复后调用成功。两次读数都贴出；采用方案 (b) 时同样要贴旧形状复现，以证明红因不在品牌面。
- [x] AC5 断言未削弱：`git diff scripts/brand-allowlist-check.test.mjs` 显示只改 pack 调用/发现路径（及必要 buffer/错误处理），AC4 的四条断言（tarball 命名、`bin` deepEqual、`checkPackedManifest` 空、合成 `cloudcli` 拒绝）一行未删，判据 `tests` 数仍为 11。
- [x] AC6 anti-drift：`git diff --name-only develop...HEAD` 只列出 `## Touches` 的文件（任务文件按 task_write 落点说明），品牌生产面零改动。

## DoD

- 贴出交付树上判据命令的完整 `tests` / `pass` / `fail` 行与退出码，不是只声称通过。
- 贴出 `npm pack` 产出的 tarball 文件名、`tar -xOf <tarball> package/package.json` 的 `bin`/`name` 片段，以及合成 `cloudcli` bin 被拒的消息。
- 贴出旧调用形状 `ENOBUFS` 的错误读数与修复后同一树的成功读数，证明修的是夹具上限而不是品牌面。
- 贴出 `grep -nE "maxBuffer|pack-destination" scripts/brand-allowlist-check.test.mjs` 与 `git diff --stat`，说明改动只在判据文件内。
- anti-drift：`git diff --name-only develop...HEAD` 只列出 Touches；不新增模块目录；不跑全量 suite（本任务只跑这一条有界判据）。

## Touches

- scripts/brand-allowlist-check.test.mjs
- tasks/gap-brand-allowlist-ac4-pack-buffer.md
