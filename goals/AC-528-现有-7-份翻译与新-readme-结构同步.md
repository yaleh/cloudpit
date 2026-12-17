---
id: AC-528
title: 现有 7 份翻译与新 README 结构同步
status: achieved
kind: criterion
goal: GOAL-065
criterion: node -e "const fs=require('fs');const
  files=['de','ja','ko','ru','tr','zh-CN','zh-TW'].map(l=>'docs/README.'+l+'.md');const
  miss=files.filter(f=>!fs.existsSync(f));if(miss.length)throw new
  Error('missing '+miss.join(','));for(const f of files){const
  s=fs.readFileSync(f,'utf8');if(/follows the upstream README|following the
  upstream/i.test(s))throw new Error(f+' keeps upstream
  narrative');if(!/README\.md/.test(s))throw new Error(f+' missing english
  link')}"
expect: exit 0：de/ja/ko/ru/tr/zh-CN/zh-TW 7 份文件存在；移除 follows upstream README
  旧叙事，改为同步 commit 横幅；标题层级/数量、图片引用、链接集合与英文 README 结构一致；不再出现三 CLI 时代句子或过期截图路径；抽 2
  份做人工可读性复核并在 Notes 记录局限。
origin: 现有翻译最后触碰 2026-11-02，每份开头明确写跟随 upstream README，内容仍是旧三 CLI 版本；应用已有 12 个
  locale，翻译必须与新 README 对齐。
activatedAt: 2026-12-16T08:16:19.120Z
statusLog:
  - at: 2026-12-16T08:16:19.120Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-16T14:08:52.463Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-16T08:16:19.120Z
---
