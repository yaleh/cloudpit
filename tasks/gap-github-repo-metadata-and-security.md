---
id: gap-github-repo-metadata-and-security
title: GitHub P1：About description/website/topics、社交预览、SECURITY.md 与 Dependabot
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

GitHub 仓库的公开元数据仍沿用上游或默认值，应用代码本身已经不是 CloudCLI：

- `description` 与 `siteboon/claudecodeui` 的 description 逐字相同，仍以 `CloudCLI (aka Claude Code UI)` 为主语。
- `homepage` = `https://cloudcli.ai`，是上游商业站点，不是本 fork 的官网。
- `topics` 为空数组。
- Social preview 使用 GitHub 自动生成的默认卡片（`usesCustomOpenGraphImage=false`）。
- `SECURITY.md` 不存在，`isSecurityPolicyEnabled=false`。
- Dependabot alerts 关闭（`GET /repos/yaleh/cloudpit/vulnerability-alerts` 返回 404），且没有 `.github/dependabot.yml`。

本任务只改 GitHub 元数据与新增安全/预览资产，不改应用代码、不改 release workflow、不改已有 Release。

### 目标值

- `description`：`Cloudpit — a self-hosted web UI for seven AI coding agents: Claude Code, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek and Antigravity. A fork of CloudCLI UI (siteboon/claudecodeui).`
- `homepage`：`https://www.npmjs.com/package/@yalehwang/cloudpit`
- `topics`（18 个）：`claude-code` `codex` `cursor-cli` `opencode` `codebuddy` `deepseek` `antigravity` `ai-coding-agents` `coding-agent` `self-hosted` `web-ui` `mobile-ide` `resident-sessions` `electron` `react` `typescript` `nodejs` `agpl`
- `docs/screenshots/social-preview.png`：1280×640 PNG，内容取自现有 Cloudpit 截图，不能包含真实 home 路径、`yale` 登录名或 live 项目名。
- `SECURITY.md`：支持的版本（3.x）、通过 GitHub Private Vulnerability Reporting 报告、不要开公开 issue、报告中不要放 secrets、响应预期。
- `.github/dependabot.yml`：`npm` 与 `github-actions` 两个 ecosystem，weekly，目录 `/`。
- 开启 Dependabot alerts：`PUT /repos/yaleh/cloudpit/vulnerability-alerts`（当前 automated security fixes 与 private vulnerability reporting 已是开启状态，不要关闭）。

### 执行边界

本任务包含 GitHub 仓库设置的外向写操作。执行者必须使用有 repo admin 权限的 `yaleh` 账号，并在写入前后用 `gh api` 读回；不要用网页猜测状态。Social preview 没有 REST API，只能由人在仓库 Settings → Social preview 上传，这一条单独标 `（待外部）`。

### 判据承载

新增 `scripts/github-repo-metadata-check.mjs`（可执行 + 可导入）与 `scripts/github-repo-metadata-check.test.mjs`：

- 本地模式校验 `SECURITY.md` 关键行、Dependabot YAML 的两个 ecosystem、social-preview PNG 的 1280×640 与 PNG 头。
- `--repo yaleh/cloudpit --check` 模式用 `gh api` 读回 description / homepage / topics / vulnerability-alerts，逐项比对。
- 测试文件对每个本地断言做一次 false-form（缺失文件、少一个 ecosystem、错误尺寸、旧 description），证明检查器不是一律放行。

## Plan

1. 新增 `scripts/github-repo-metadata-check.mjs`：导出 `EXPECTED_DESCRIPTION`、`EXPECTED_HOMEPAGE`、`EXPECTED_TOPICS`、`readLocalMetadata(root)`、`checkLocalMetadata(root)`、`checkLiveMetadata(repo, runGh)`、`run({root, repo})`；`main()` 支持 `--root`、`--repo`、`--check`、`--json`。
2. 新增 `scripts/github-repo-metadata-check.test.mjs`：用临时目录 / 合成输入覆盖正臂与 false-form；live 部分用注入的 `runGh` stub，测试不依赖网络。
3. 生成 `docs/screenshots/social-preview.png`（1280×640）。优先从 `docs/screenshots/chat-hero.png`（1440×900）或 `chat-dark.png` 裁切/重采样，保持 Cloudpit 品牌；不要新增 manifest slug（现有 16 个截图清单是固定集合）。
4. 新增 `SECURITY.md` 与 `.github/dependabot.yml`。
5. 执行 GitHub 写入：`gh repo edit yaleh/cloudpit --description ... --homepage ... --add-topic ...`；然后 `gh api -X PUT repos/yaleh/cloudpit/vulnerability-alerts`。
6. 运行 `node scripts/github-repo-metadata-check.mjs --repo yaleh/cloudpit --check` 读回，贴出 description / homepage / topics 计数 / `vulnerability_alerts` 读数。
7. 记录需要人完成的两项：Social preview 上传（网页）与 `SECURITY.md` 合入默认分支后 `isSecurityPolicyEnabled` 变为 true。

## AC

- [x] `node --test scripts/github-repo-metadata-check.test.mjs` 退出 0，正臂通过且每个 false-form 都让对应检查变红（缺失 SECURITY.md、Dependabot 缺 `github-actions`、PNG 非 1280×640、旧 description 各至少一条）。
- [x] `node scripts/github-repo-metadata-check.mjs --root . --check` 退出 0，输出 `security_md=true dependabot_ecosystems=2 social_preview=1280x640`。
- [x] `node scripts/github-repo-metadata-check.mjs --repo yaleh/cloudpit --check` 退出 0，输出逐项读数：`description=exact`、`homepage=exact`、`topics=18`、`vulnerability_alerts=enabled`。
- [x] `gh api repos/yaleh/cloudpit --jq '{description,homepage,topics}'` 与目标值逐字一致；`topics` 至少包含上述 18 个 slug，且没有旧品牌 topic。
- [x] `gh api -i repos/yaleh/cloudpit/vulnerability-alerts` 返回 HTTP 204；`.github/dependabot.yml` 的 `npm` 与 `github-actions` 均存在。
- [ ] 由人在 GitHub Settings → Social preview 上传 `docs/screenshots/social-preview.png`，`gh api repos/yaleh/cloudpit --jq '.usesCustomOpenGraphImage'` 读回 `true`（待外部）
- [ ] `SECURITY.md` 合入默认分支后 `gh api repos/yaleh/cloudpit --jq '.isSecurityPolicyEnabled'` 读回 `true`（待外部）
- [x] anti-drift：`git diff --name-only develop...HEAD` 只列出 `## Touches` 声明的文件；GitHub 元数据写入不在仓库 diff 内，由上面的 `gh api` 读回承载。

## DoD

- GitHub About 段显示新的 Cloudpit description、npm homepage 与 18 个 topics；搜索引擎/Open Graph 自动卡片使用同一 description。
- Social preview 由人上传为 1280×640 的 Cloudpit 图，`usesCustomOpenGraphImage=true`；不再显示默认 GitHub 卡片。
- `SECURITY.md` 在 GitHub Security 页可见，private vulnerability reporting 可用；Dependabot alerts 已开启，`.github/dependabot.yml` 能让 npm 与 github-actions 更新进入 PR。
- 真实读回（`gh api`）证明以上状态，不以「文件已写」或「命令已跑」代替 GitHub 实际状态。

## Touches

- SECURITY.md (new)
- .github/dependabot.yml (new)
- docs/screenshots/social-preview.png (new)
- scripts/github-repo-metadata-check.mjs (new)
- scripts/github-repo-metadata-check.test.mjs (new)
- scripts/docs/facts.mjs
- scripts/brand-allowlist-check.mjs
- tasks/gap-github-repo-metadata-and-security.md

## 验证记录

- 实现提交：`257a66752`（分支 `task/gap-github-repo-metadata-and-security`）。`node --test scripts/github-repo-metadata-check.test.mjs` → 11 pass / 0 fail；`node scripts/github-repo-metadata-check.mjs --root . --check` → `security_md=true dependabot_ecosystems=2 social_preview=1280x640`（exit 0）。
- 写入后真实读回：`node scripts/github-repo-metadata-check.mjs --repo yaleh/cloudpit --check` → `description=exact homepage=exact topics=18 vulnerability_alerts=enabled`（exit 0）；`gh api repos/yaleh/cloudpit --jq '{description,homepage,topics}'` 与目标值逐字一致，topics 恰为 18 个且无旧品牌 topic；`gh api -i repos/yaleh/cloudpit/vulnerability-alerts` → `HTTP/2.0 204 No Content`。写入前同一检查器读回 `description=mismatch homepage=mismatch topics=0 vulnerability_alerts=disabled`（red-first）。
- `npm run docs:check`、`node scripts/docs-check.mjs --self-test`、`npm run typecheck`、`node scripts/brand-allowlist-check.mjs` 与其 11 项 criterion 全绿。`social-preview.png` 为 1280x640，裁自 `chat-hero.png` 并叠加 Cloudpit 字标，不含 `/home/`、`yale` 或 live 项目名。
- 待人工：Settings → Social preview 上传（REST 无接口），上传前 `usesCustomOpenGraphImage` 读回 `null`；`SECURITY.md` 需合入默认分支（`develop`）后 `isSecurityPolicyEnabled` 才会由 `null` 变 `true`。两项按 `（待外部）` 保持未勾。
该轴仍暗,理由:本任务只新增 GitHub 元数据检查脚本、SECURITY.md、Dependabot 配置与社交预览图，未改 src/ 或 server/ 的模块关系与领域数据能力，L_D/L_G 无新读数。
