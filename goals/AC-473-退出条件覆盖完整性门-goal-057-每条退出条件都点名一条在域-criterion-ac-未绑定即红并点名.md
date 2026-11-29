---
id: AC-473
title: 退出条件覆盖完整性门：GOAL-057 每条退出条件都点名一条在域 criterion AC，未绑定即红并点名
status: active
kind: criterion
goal: GOAL-057
criterion: "node -e 'const {execFileSync}=require(\"child_process\");const
  run=(a)=>execFileSync(\"git\",a,{encoding:\"utf8\"});const
  names=run([\"-c\",\"core.quotePath=false\",\"ls-tree\",\"--name-only\",\"deve\
  lop\",\"goals/\"]).trim().split(\"\\n\").filter(Boolean);const
  gf=names.find(n=>/^goals\\/GOAL-057-.*\\.md$/.test(n));if(!gf){console.error(\
  \"missing GOAL-057 record on develop\");process.exit(1)}const
  body=run([\"show\",\"develop:\"+gf]);const sec=body.match(/(?:^|\\n)##
  退出条件\\n([\\s\\S]*?)(?=\\n## |\\s*$)/);if(!sec){console.error(\"missing ## 退出条件
  in \"+gf);process.exit(1)}const legs=[];for(const raw of
  sec[1].split(\"\\n\")){const
  l=raw.trim();if(!l)continue;if(/^\\d+\\.\\s/.test(l))legs.push(l);else
  if(legs.length)legs[legs.length-1]+=\"
  \"+l}if(legs.length<2){console.error(\"expected multiple exit-condition legs,
  parsed \"+legs.length);process.exit(1)}const
  acNames=names.filter(n=>/^goals\\/AC-\\d+-/.test(n));const bad=[];const
  seen=[];for(const leg of legs){const n=leg.match(/^(\\d+)\\./)[1];const
  ids=[...new
  Set([...leg.matchAll(/AC-(\\d+)/g)].map(m=>\"AC-\"+m[1]))];if(!ids.length){ba\
  d.push(\"leg \"+n+\" names no AC\");continue}for(const id of
  ids){seen.push(id);const
  f=acNames.find(x=>x.startsWith(\"goals/\"+id+\"-\"));if(!f){bad.push(\"leg
  \"+n+\" names \"+id+\" but its record is missing on develop\");continue}const
  t=run([\"show\",\"develop:\"+f]);const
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
expect: "在 goal/GOAL-057 的判据 worktree 运行。读取 develop 上的 goals/GOAL-057-*.md 的 `##
  退出条件`，每条编号条目必须点名至少一个 `AC-<n>`；被点名的 AC 必须存在于 develop 的 goals/、`goal:
  GOAL-057`、`kind: criterion`、`status ∈ {active, achieved,
  needs-human}`。任一未绑定/不存在/出域/跨 goal ⇒ 逐条打印 `UNBOUND: ...` 并非零退出；全部绑定时打印全部 leg→AC
  绑定并退出 0。红先行：当前 legs 2–6 均未点名 AC，实测退出 1、5 条 UNBOUND。取假形态：任一条不点名、点名不存在、点名他
  goal、点名 draft/superseded/retired 均红。"
origin: 人 yale 2026-11-29：退出条件已绑定到 AC-472/474/475/476/477/478/479；激活覆盖完整性门。
activatedAt: 2026-11-29T15:38:37.342Z
statusLog:
  - at: 2026-11-29T15:38:37.342Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-11-29T15:38:37.342Z
---
