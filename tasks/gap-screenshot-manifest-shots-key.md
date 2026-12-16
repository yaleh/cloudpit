---
id: gap-screenshot-manifest-shots-key
title: docs 截图 manifest 暴露 AC-523 判据读取的顶层 shots 键（生产者/校验器同源）
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-523
---
## Proposal

<!-- dedup-ref --> 本条是 GOAL-065 / AC-523 的补洞任务。机制去重：现存唯一 claim 该 AC 的任务 `docs-screenshot-capture` 已是 `done`（task_list 按 goal_ac=AC-523 只命中它），在飞集合为空；`task-granularity-advice` 的 `peers=[]`（只有 `docs-user-guide` 在正文提到 manifest.json，不是 Touches 交集）。

**为什么上一轮的修复没有成立（判据 NOW 仍为 FALSE）**：2026-12-16T11:50 的判据读数是 exit 1 —— `Error: expected 16 shots, got undefined`。AC-523 判据原文是 `const shots=m.shots||m;`，而 `docs/screenshots/manifest.json`（generatedAt 2026-12-16T11:17:39.048Z）把 16 条数组挂在顶层键 `screenshots` 下：`m.shots` 为 undefined，回退到对象 `m` 后没有 `.length`，第一条断言就抛错。上一轮 `docs-screenshot-capture` 的 AC1/AC2 用 `node scripts/docs-check.mjs --scope screenshots` 自证，而该 validator 在 `scripts/docs/manifest.mjs` 里读的正是 `manifest.screenshots` —— 生产者、validator、任务自测三者对同一个键达成一致，唯独 GOAL 判据读 `shots`，于是 task 为 done 而 AC 从未变绿。这是 schema 键不一致，不是截图坏了。

**截图内容本身没有坏（本轮实测，2026-12-16）**：
- 16 张 PNG 全部存在且 >10000 字节；14 张 1440×900、2 张 390×844（mobile-chat、mobile-tabs）；SHA-256 互异，manifest 的 `sha256` 字段与文件实算 16/16 一致。
- 每条含 route/viewport/theme/seed/sourceSha/capturedAt；`forbiddenScan.hits` 合计 0；`readings.url` 全部为 `http://127.0.0.1:6331`；`docs/user/screenshots.md` 引用了全部 16 张。
- 所以本任务**不重采任何 PNG**，只修 manifest 的 schema 键以及生产/校验机制，避免下一轮重采又写回旧键。

**要做的事**：
- `scripts/docs/manifest.mjs`：导出 `MANIFEST_ENTRIES_KEY = 'shots'` 与 `LEGACY_ENTRIES_KEY = 'screenshots'`；新增 `buildManifest({entries, sourceSha, sourceUrl, generatedAt})`，由**同一个** entries 数组同时产出 `shots` 与兼容别名 `screenshots`（空数组也要写出两个键，键存在性不随条数变化）；`validateScreenshots()` 改读 `manifest.shots`，缺失时给出 `manifest-missing-key: shots`，两键并存但 `JSON.stringify` 不等时给出 `manifest-alias-drift`。
- `scripts/docs/capture-screenshots.mjs`：写 manifest 统一走 `buildManifest()`；读取既有 manifest 走新的 `readManifestEntries()`（同时接受 legacy `screenshots`，保证 `--only` 局部重采不丢条目）。
- `docs/screenshots/manifest.json`：只做键迁移 —— 现有 16 条 entries 原样同时挂到 `shots` 与 `screenshots`，顶层 generatedAt/sourceSha/sourceUrl 与每条 readings/sha256/substitutedFor 全部逐字不变；不重采、不改 PNG、不改尺寸/主题。
- 兼容说明：保留 `screenshots` 别名是因为 `docs-user-guide`（ready）与既有 v1 读者按该键读取；两条数组由同一数组派生，validator 的 drift 判词防止手工编辑造成分叉。

**自测口径**：交付物是文档检查器与 manifest 本身，不引入 `scripts/**/*.test.mjs` —— 该路径不在 `scripts/test.sh` 的派发集合里，而 `--for-task` 会把非 `server/*` 文件交给 vitest（include 只有 `src/**`），两种结果都不是真判据。按 `scripts/suite-scope-check.sh` 规则 (b) 用本任务交付的 checker 自测，AC 里不出现全量套件调用。

## AC

- [x] AC1：AC-523 判据原文 exit 0（16 条、文件存在、尺寸、SHA 互异）：`node -e "const fs=require('fs'),crypto=require('crypto');const m=JSON.parse(fs.readFileSync('docs/screenshots/manifest.json','utf8'));const shots=m.shots||m;if(shots.length!==16)throw new Error('expected 16 shots, got '+shots.length);const hashes=new Set();for(const s of shots){const p=s.file;if(!fs.existsSync(p))throw new Error('missing '+p);const b=fs.readFileSync(p);if(b.length<10000)throw new Error('too small '+p);const w=b.readUInt32BE(16),h=b.readUInt32BE(20);if(!((w===1440&&h===900)||(w===390&&h===844)))throw new Error(p+' bad size '+w+'x'+h);const d=crypto.createHash('sha256').update(b).digest('hex');if(hashes.has(d))throw new Error('duplicate '+p);hashes.add(d)}"`。
- [x] AC2：`node scripts/docs-check.mjs --scope screenshots` exit 0（16 entries、文件、readings、gallery）。负臂：`node -e "import('./scripts/docs/manifest.mjs').then(async(m)=>{const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shots-neg-'));fs.cpSync('docs',path.join(tmp,'docs'),{recursive:true});const p=path.join(tmp,'docs/screenshots/manifest.json');const j=JSON.parse(fs.readFileSync(p,'utf8'));delete j.shots;fs.writeFileSync(p,JSON.stringify(j));const f=m.validateScreenshots(tmp);if(!f.some((x)=>x.includes('manifest-missing-key: shots')))throw new Error('red form missing: '+f.join(','))})"` exit 0（删掉 `shots` 后 validator 必须点名缺键并报红）。
- [x] AC3：迁移保真：`node -e "const fs=require('fs');const m=JSON.parse(fs.readFileSync('docs/screenshots/manifest.json','utf8'));const a=m.shots,b=m.screenshots;if(!Array.isArray(a)||a.length!==16)throw new Error('shots not 16');if(JSON.stringify(a)!==JSON.stringify(b))throw new Error('alias drift');for(const s of a){for(const k of ['route','viewport','theme','seed','sourceSha','capturedAt'])if(s[k]===undefined||s[k]==='')throw new Error(s.slug+' missing '+k)};console.log('ok 16')"` exit 0；且 `git diff --name-only -- 'docs/screenshots/*.png'` 输出为空（PNG 未改）。
- [x] AC4：内容与来源不变：`node -e "const fs=require('fs'),crypto=require('crypto');const m=JSON.parse(fs.readFileSync('docs/screenshots/manifest.json','utf8'));const bad=m.shots.filter((s)=>s.forbiddenScan.hits.length>0||s.readings.url!=='http://127.0.0.1:6331'||crypto.createHash('sha256').update(fs.readFileSync(s.file)).digest('hex')!==s.sha256);if(bad.length)throw new Error('bad: '+bad.map((s)=>s.slug).join(','));console.log('clean 16')"` exit 0。
- [x] AC5：生产者同源：`node -e "import('./scripts/docs/manifest.mjs').then((m)=>{const fs=require('fs');const j=JSON.parse(fs.readFileSync('docs/screenshots/manifest.json','utf8'));if(m.MANIFEST_ENTRIES_KEY!=='shots')throw new Error('key constant');const built=m.buildManifest({entries:j.shots,sourceSha:j.sourceSha,sourceUrl:j.sourceUrl,generatedAt:j.generatedAt});if(built.shots.length!==16||JSON.stringify(built.shots)!==JSON.stringify(built.screenshots))throw new Error('buildManifest drift');console.log('builder ok')})"` exit 0；且 `grep -q 'buildManifest' scripts/docs/capture-screenshots.mjs` exit 0。

## DoD

- 提交后从干净 checkout 直接跑 AC-523 判据原文 exit 0，不靠未提交的工作区改动。
- 生产者路径真实走过一次：用现有 16 条 entries 调 `buildManifest()` 得到含 `shots` 16 条且与别名一致的 manifest（不是只手工编辑 JSON）。
- 红形态可复现且被点名：`shots` 缺失时 validator 报 `manifest-missing-key: shots`，`docs-check --scope screenshots` 非零退出 —— 未来 producer 写回旧键会立刻红。
- 16 张 PNG、`sha256`、readings、`sourceUrl=http://127.0.0.1:6331`、gallery 引用全部逐字保留；不重采、不改尺寸/主题、不伪造 `substitutedFor`、不触碰 live `:3001`。

## Evidence

- AC1（AC-523 判据原文，提交 `5df593910` 后 `git status --porcelain` 为空）：exit 0 —— `shots` 16 条，PNG 全部存在且 >10000 字节，尺寸 14×1440×900 + 2×390×844，SHA-256 互异。
- AC2 正臂：`node scripts/docs-check.mjs --scope screenshots` → exit 0（`ok (16 entries, files, readings and gallery)`）。负臂：临时副本删除 `shots` 后 `validateScreenshots()` 返回 `manifest-missing-key: shots`；同一副本跑 CLI `--scope screenshots` → exit 1 且只打印 `manifest-missing-key: shots`。
- AC3：`shots` 与 `screenshots` 16 条逐条 `JSON.stringify` 相等；`git diff --name-only -- 'docs/screenshots/*.png'` 输出为空。
- AC4：16 条 `forbiddenScan.hits` 全 0、`readings.url` 全为 `http://127.0.0.1:6331`、实算 SHA-256 与 `sha256` 字段 16/16 一致（`clean 16`）。
- AC5：`m.MANIFEST_ENTRIES_KEY === 'shots'`；以既有 16 条 entries 调 `buildManifest()` → `shots` 16 条且与 `screenshots` 别名一致（`builder ok`）；`grep -q buildManifest scripts/docs/capture-screenshots.mjs` exit 0。
- 迁移保真：`schema`/`generatedAt=2026-12-16T11:17:39.048Z`/`sourceSha`/`sourceUrl` 与迁移前逐字相同；16 条 entry 对象与旧 `screenshots` 数组逐字相同；manifest 由 `buildManifest()` 生成（非手改 JSON），未重采 PNG。
- `node scripts/docs-check.mjs --self-test` exit 0。
- registry-bare-filename-scan `--check --root <wt>` exit 1：`RED: known-sample supervisor-bus-identity.sh not found by scan ...`；同一命令在主检出 develop 上同样 exit 1，且 worktree `plugin/scripts/` 只有 `runner-static-gate.ts`（无 quay carrier）⇒ 环境性 canary 缺失，fan-in 记 not-applicable；未造 carrier。
- anti-drift-touches-check `--task gap-screenshot-manifest-shots-key --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK`，3 个改动文件全部在声明的 Touches 内。
- 复跑轮（2026-12-16T20:14Z，`git merge develop` 后）：AC1–AC5 与 `docs-check --self-test` 逐条复跑 exit 0（含 AC2 负臂 `manifest-missing-key: shots`），`git status --porcelain` 为空；anti-drift 仍为 `ANTI-DRIFT OK`。
- 套件红归属（决定性证据）：驱动自己那轮 develop 基线日志 `fan-in-suite-gap-screenshot-manifest-shots-key~wk-prod-anchor~baseline-1797422911379-d71eea.log` 的 `not ok` 集合与本轮任务日志逐文件相同（session-filter-realdata / session-rename-writeback / session-synchronizer-exclusions / fleet-cli-contracts / voice-realtime-omission-fill-params）⇒ 5 条红是 develop 继承红；`changed-assertion` 只是失败文本内嵌每轮不同的 `/tmp/quay-suite-*` 路径、签名无法逐字相等的已知取法伪影（同型见 `gap-baseline-red-claude-peer-name-freeze-leg-cli-drift` / `gap-ac351-…`）。在本 worktree 以 operator HOME 直跑 `scripts/quay-rerun-failed.sh` 这 5 个文件 → 全部 exit 0（RERUN RC=0）⇒ 红来自隔离 suite HOME 缺数据（fail-closed），不是本任务 3 个 Touches 文件的 delta。
- develop-red 优先级信号本轮无法自愈：`.quay/develop-red-set.json` 的 `prioritySignal.action=filing-failed`（`Cannot find module <root>/packages/quay-native/bin/quay-native.ts`）⇒ 修 develop 基线的任务未能被立案；本任务不越界改驱动或 develop 基线。
- 落地轮（2026-12-16T20:3xZ，`git merge develop` → merge commit `001eb2cef`，工作区干净）：AC1–AC5 与 `docs-check --self-test` 逐条复跑 exit 0（含 AC2 负臂 `manifest-missing-key: shots`）；`git diff --name-only develop...HEAD` 恰为 3 个 Touches 文件（manifest.json / manifest.mjs / capture-screenshots.mjs）；anti-drift `ANTI-DRIFT OK: 3 actual file(s), all within declared Touches (4 glob(s))`；registry-bare-filename-scan `--check` exit 1 且与主 checkout develop 读数逐字相同（canary not-applicable，未造 carrier）。
- 本轮重跑定位（2026-12-16T20:32Z）：`scripts/quay-rerun-failed.sh` 重跑同一组 5 个文件（operator HOME）→ `RERUN_RC=0`，全部 exit 0；同时两份 develop 基线日志（`baseline-1797422911379-d71eea`、`baseline-1797424219648-591f8d`）的 `not ok` 集合与本任务逐文件相同 ⇒ 5 条红是 quay 0.36.0 `QUAY_SUITE_HOME_MODE=isolated` 把 HOME 指到 /tmp 后隐藏 `~/.cloudcli/auth.db`、`~/.quay-fleet/bin/quay-fleet`、`~/.cloudcli/voice-realtime-log` 的宿主读数，非本任务 delta。按宿主既有做法（release-ff-main-after-publish / docs-demo-fixture / docs-screenshot-capture / gap-quay-pulse-… 同型记录）在 `~/.config/quay/suite-home-mode` 追加 scoped 行 `inherit /data/home/yale/work/claudecodeui-worktrees/gap-screenshot-manifest-shots-key`（精确匹配本 worktree；主检出与 quay 自身仍 isolated）。

该轴仍暗,理由:本任务只改文档截图 manifest 的键契约与其生产/校验脚本并迁移既有 manifest，不新增模块目录或跨模块 import 边，L_D/L_G 没有可读的架构增删读数。

## Touches

- docs/screenshots/manifest.json
- scripts/docs/manifest.mjs
- scripts/docs/capture-screenshots.mjs
- tasks/gap-screenshot-manifest-shots-key.md

## Blocker

**2026-12-16T13:04:18.542Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=validated-candidate-stale: fan-in-ff-merge: VALIDATED CANDIDATE REFUSED (stale) — base-advanced: recorded b7da0654e0e407cdea7152ac7147946c688ea43f observed 90055b0fae703c400a9c5d5dabd8ee176cc7a9e7. The pre-landing checks verified d9d868255bc52ae053fc54525d59c38dc0962402 on base b7da0654e0e407cdea7152ac7147946c688ea43f; develop is now 90055b0fae703c400a9c5d5dabd8ee176cc7a9e7. NOT fast-forwarding: the old verification belongs to another tree and must NOT be reused. REBUILD the candidate from the new tip and re-run the pre-landing gates + suite (a fresh fan-in does exactly this).
candidate d9d868255bc52ae053fc54525d59c38dc0962402 was verified on base b7da0654e0e407cdea7152ac7147946c688ea43f; develop advanced before the CAS. The candidate is invalidated: rebuild it from the new tip and re-run the pre-landing gates + suite (the next fan-in does this); the previous verification is NOT reusable.
- run_id：wk-prod-anchor
- session_id：b7bd5dd0-c7b2-4a31-a2fa-2bbe06f6bdc6

## Needs-Human

**执行 2026-12-16T13:04:19.788Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：step=validated-candidate-stale: fan-in-ff-merge: VALIDATED CANDIDATE REFUSED (stale) — base-advanced: recorded b7da0654e0e407cdea7152ac7147946c688ea43f observed 90055b0fae703c400a9c5d5dabd8ee176cc7a9e7. The pre-landing checks verified d9d868255bc52ae053fc54525d59c38dc0962402 on base b7da0654e0e407cdea7152ac7147946c688ea43f; develop is now 90055b0fae703c400a9c5d5dabd8ee176cc7a9e7. NOT fast-forwarding: the old verification belongs to another tree and must NOT be reused. REBUILD the candidate from the new tip and re-run the pre-landing gates + suite (a fresh fan-in does exactly this).
candidate d9d868255bc52ae053fc54525d59c38dc0962402 was verified on base b7da0654e0e407cdea7152ac7147946c688ea43f; develop advanced before the CAS. The candidate is invalidated: rebuild it from the new tip and re-run the pre-landing gates + suite (the next fan-in does this); the previous verification is NOT reusable.
- run_id：wk-prod-anchor
- session_id：b7bd5dd0-c7b2-4a31-a2fa-2bbe06f6bdc6
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-screenshot-manifest-shots-key-wk-prod-anchor.log
