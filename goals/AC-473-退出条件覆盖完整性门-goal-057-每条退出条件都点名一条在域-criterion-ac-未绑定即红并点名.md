---
id: AC-473
title: 退出条件覆盖完整性门：GOAL-057 每条退出条件都点名一条在域 criterion AC，未绑定即红并点名
status: achieved
kind: criterion
goal: GOAL-057
criterion: "node -e 'const
  fs=require(\"fs\"),path=require(\"path\"),{execFileSync}=require(\"child_proc\
  ess\");const
  wt=execFileSync(\"git\",[\"worktree\",\"list\",\"--porcelain\"],{encoding:\"u\
  tf8\"}).split(\"\\n\").find(l=>l.startsWith(\"worktree
  \")).slice(9).trim();const dir=path.join(wt,\"goals\");const
  names=fs.readdirSync(dir);const
  gf=names.find(n=>/^GOAL-057-.*\\.md$/.test(n));if(!gf){console.error(\"missing
  GOAL-057 record in \"+dir);process.exit(1)}const
  body=fs.readFileSync(path.join(dir,gf),\"utf8\");const
  sec=body.match(/(?:^|\\n)## 退出条件\\n([\\s\\S]*?)(?=\\n##
  |\\s*$)/);if(!sec){console.error(\"missing ## 退出条件 in
  \"+gf);process.exit(1)}const legs=[];for(const raw of
  sec[1].split(\"\\n\")){const
  l=raw.trim();if(!l)continue;if(/^\\d+\\.\\s/.test(l))legs.push(l);else
  if(legs.length)legs[legs.length-1]+=\"
  \"+l}if(legs.length<2){console.error(\"expected multiple exit-condition legs,
  parsed \"+legs.length);process.exit(1)}const
  acNames=names.filter(n=>/^AC-\\d+-/.test(n));const bad=[];const
  seen=[];for(const leg of legs){const n=leg.match(/^(\\d+)\\./)[1];const
  ids=[...new
  Set([...leg.matchAll(/AC-(\\d+)/g)].map(m=>\"AC-\"+m[1]))];if(!ids.length){ba\
  d.push(\"leg \"+n+\" names no AC\");continue}for(const id of
  ids){seen.push(id);const
  f=acNames.find(x=>x.startsWith(id+\"-\"));if(!f){bad.push(\"leg \"+n+\" names
  \"+id+\" but its record is missing in \"+dir);continue}const
  t=fs.readFileSync(path.join(dir,f),\"utf8\");const
  goal=(t.match(/^goal:\\s*(\\S+)/m)||[])[1];const
  kind=(t.match(/^kind:\\s*(\\S+)/m)||[])[1];const
  st=(t.match(/^status:\\s*(\\S+)/m)||[])[1];if(goal!==\"GOAL-057\")bad.push(\"\
  leg \"+n+\" names \"+id+\" whose goal is \"+goal);else
  if(kind!==\"criterion\")bad.push(\"leg \"+n+\" names \"+id+\" whose kind is
  \"+kind);else
  if(![\"active\",\"achieved\",\"needs-human\"].includes(st))bad.push(\"leg
  \"+n+\" names \"+id+\" whose status is \"+st)}}if(bad.length){for(const b of
  bad)console.error(\"UNBOUND: \"+b);console.error(\"exit-condition coverage
  incomplete: \"+bad.length+\" problem(s) across \"+legs.length+\"
  legs\");process.exit(1)}console.log(\"all \"+legs.length+\" exit-condition
  legs name an in-scope criterion AC: \"+[...new Set(seen)].join(\",\"))'"
expect: "在 goal/GOAL-057 的判据 worktree 运行。通过 `git worktree list` 的首个 worktree
  定位主检出，读取主检出 `goals/GOAL-057-*.md` 的 `## 退出条件`（goal 记录写在主检出 store；goal
  分支可能不含该元数据）。每条编号条目必须点名至少一个 `AC-<n>`；被点名的 AC 必须存在于主检出 `goals/`、`goal:
  GOAL-057`、`kind: criterion`、`status ∈ {active, achieved,
  needs-human}`。任一未绑定/不存在/出域/跨 goal ⇒ 逐条打印 `UNBOUND: ...` 并非零退出；全部绑定时打印全部 leg→AC
  绑定并退出 0。当前 6 条退出条件已绑定 AC-472/474/475/476/477/478/479，实测退出
  0。取假形态：任一条不点名、点名不存在、点名他 goal、点名 draft/superseded/retired 均红。"
origin: 人 yale 2026-11-29：退出条件已绑定；覆盖门改为读取主检出 canonical goal store，避免 goal 分支缺少
  goal 元数据导致假红。
activatedAt: 2026-11-29T15:38:37.342Z
statusLog:
  - at: 2026-11-29T15:38:37.342Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-11-29T15:39:55.297Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-11-29T15:38:37.342Z
---
