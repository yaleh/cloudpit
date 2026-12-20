<!-- cloudpit-translation-banner -->
> **英文 [README](../README.md) 的翻译。** `source-commit: 9d70b0b4878fa2b48e5097cdfcd17cf1b3e940e6` · `source-date: 2026-12-16` · 安装：`npx @yalehwang/cloudpit`。

<div align="center">
  <h1>Cloudpit</h1>
  <p><b>面向七个 AI 编码智能体的自托管 Web 界面。</b><br>
  在智能体工作的机器上运行它，然后从桌面浏览器或手机使用你的项目、会话和智能体配置。</p>
  <p>
    <a href="https://github.com/yaleh/cloudpit/releases">发布</a> ·
    <a href="https://github.com/yaleh/cloudpit/issues">问题</a> ·
    <a href="./README.md">文档</a> ·
    <a href="../CONTRIBUTING.md">参与贡献</a>
  </p>
  <p><sub><a href="../README.md">English</a> · <a href="./README.ru.md">Русский</a> · <a href="./README.de.md">Deutsch</a> · <a href="./README.ko.md">한국어</a> · <b>简体中文</b> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.tr.md">Türkçe</a></sub></p>
</div>

## 主视觉截图

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./screenshots/chat-dark.png">
    <img src="./screenshots/chat-hero.png" alt="带有思考行、工具行和输入框的 Cloudpit 对话" width="1200">
  </picture>
</p>

<p align="center">
  <img src="./screenshots/mobile-chat.png" alt="同一对话在手机上的样子" width="260">
</p>

本页和各指南中的每张图片都来自一个正在运行、相互隔离的演示实例。包含每张截图拍摄路由和主题的
完整集合位于[截图画廊](./user/screenshots.md)。

## 为什么选择 Cloudpit

Cloudpit 在你已经在用的编码智能体之上加了一层 Web 界面。它会发现机器上已有的项目和会话，保留
智能体自身的设置和凭据，并补上终端给不了你的部分：

- **七个智能体，一个工作区。** Claude Code、Codex、Cursor、OpenCode、CodeBuddy、DeepSeek 和
  Antigravity 共享同一份会话列表、模型选择器和对话记录。
- **常驻会话。** 让智能体进程在轮次之间保持存活，而不是每条消息都付一次启动成本，并配有状态
  栏、空闲上限和能触达进程的输入。
- **超越聊天。** 文件与源代码管理、浏览器会话、任务看板、架构图和诊断都是同一会话中的标签页。
- **随处可用。** 布局会适配手机，服务器也可以放在你自己的反向代理和 TLS 之后。
- **从设计上自托管。** 项目文件、智能体凭据和对话记录留在智能体原本存放它们的地方；
  Cloudpit 只是为它们建立索引，而不是占有它们。

## 快速开始

需要 **Node.js 22 或更高版本**，以及至少一个已安装并登录的编码智能体 CLI。

```bash
npx @yalehwang/cloudpit
```

或全局安装并长期保留：

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

打开 `http://localhost:3001`。首次启动会创建唯一的账户，然后运行一段简短的引导向导，用于设置
你的 Git 身份和可选的智能体登录。已有的项目和会话会被自动发现——无需导入任何东西。

本仓库还提供两条可选的打包路径：实验性的 Docker 沙箱运行器
（`npx @yalehwang/cloudpit sandbox ~/my-project`，参见 [docker/](../docker/)），以及来自
[GitHub Releases](https://github.com/yaleh/cloudpit/releases) 的 Windows 桌面托盘应用。

若要长期安装，请遵循[部署](./admin/deployment.md)、
[配置](./reference/configuration.md)和
[数据与备份](./admin/data-and-backup.md)。

## 支持的智能体

Cloudpit 随附七个提供方运行时。会话属于启动它的智能体，每个智能体的 CLI 都保留自己的凭据、
配置和对话记录目录。

| 智能体 | 运行时 ID | 生命周期 | 备注 |
| --- | --- | --- | --- |
| Claude | `claude` | 每次运行或常驻 | Claude Code CLI；默认智能体 |
| Codex | `codex` | 每次运行或常驻 | OpenAI Codex CLI |
| Cursor | `cursor` | 仅每次运行 | Cursor CLI |
| OpenCode | `opencode` | 仅每次运行 | OpenCode CLI |
| CodeBuddy | `codebuddy` | 仅常驻 | 只读界面加一个常驻 ACP 主机 |
| DeepSeek | `dsh` | 仅常驻 | 一个共享的 DSH 主机 |
| Antigravity | `agy` | 仅常驻 | Antigravity CLI 目录 |

推理级别、权限模式、模型目录以及每个智能体的登录流程各不相同；
[提供方与模型指南](./user/providers-and-models.md)包含完整的能力矩阵，
[提供方参考](./reference/providers.md)保留稳定副本。

## 功能导览

| 领域 | 你会得到什么 | 指南 |
| --- | --- | --- |
| 聊天与输入框 | 带思考行和工具行的流式对话记录、附件、回复建议以及感知权限的输入框 | [聊天与输入框](./user/chat-and-composer.md) |
| 常驻会话 | 每个会话一个长期存活的智能体进程，配有状态栏和空闲上限 | [常驻会话](./user/resident-sessions.md) |
| 语音 | 通过可配置的识别器进行听写，包括实时采集路径 | [语音](./user/voice.md) |
| 文件与源代码管理 | 项目树、代码编辑器、Git 状态、分支、历史和工作树 | [工作区标签页](./user/workspace-tabs.md) |
| 浏览器 | 由智能体驱动、带实时视图和控件的浏览器会话 | [工作区标签页](./user/workspace-tabs.md) |
| 任务 | 可选的 TaskMaster 集成 | [工作区标签页](./user/workspace-tabs.md) |
| 插件 | 第三方标签页、后端服务和集成 | [设置与诊断](./user/settings-and-diagnostics.md) |
| 推理 | 为并非编码会话的 LLM 支撑功能提供一个共享端点和一个固定配置文件 | [提供方与模型](./user/providers-and-models.md) |
| Cockpit | 面向正在运行工作的机群级关注视图 | [Cockpit](./user/cockpit.md) |
| Quay | 项目的任务看板以及工作流经的状态 | [Quay](./user/quay.md) |
| 架构 | 会话的文件和实体图 | [架构](./user/architecture.md) |
| 诊断 | 功能健康、日志和近期故障 | [设置与诊断](./user/settings-and-diagnostics.md) |

## 工作区界面

在会话内部，标签栏显示以下视图：

| 界面 | 显示内容 | 出现条件 |
| --- | --- | --- |
| 聊天 | 对话；始终排在最前 | 始终 |
| Quay | 项目的任务看板 | 项目含有 `.quay/config.yml` |
| 架构 | 文件和实体图 | 项目有 ArchGuard 分析索引 |
| 文件 | 项目树和代码编辑器 | 始终 |
| 源代码管理 | Git 状态、分支、历史和工作树 | 始终 |
| 浏览器 | 智能体打开的浏览器会话 | 设置中启用了浏览器 |
| 任务 | TaskMaster 任务 | 设置中启用了 TaskMaster |
| Shell | 项目目录中的终端 | 始终；常驻会话中禁用 |
| 插件标签页 | 每个已启用插件的自有视图 | 插件已安装并启用 |

设置共有 14 个分区：智能体、外观、此设备、Git、API 与令牌、语音、任务、推理、Cockpit、
浏览器、插件、通知、关于和诊断。
[设置与诊断](./user/settings-and-diagnostics.md)逐一介绍了它们。

## 配置与数据

服务器读取 `SERVER_PORT`（默认 `3001`）、`HOST`（默认 `0.0.0.0`；设为 `127.0.0.1` 可保持在
本地）、`DATABASE_PATH`、`CLOUDPIT_HOME` 以及各提供方专用的主目录。
[配置参考](./reference/configuration.md)列出了完整的集合、默认值和优先级规则。

持久状态位于 `~/.cloudpit` 下，若设置了 `$CLOUDPIT_HOME` 则位于其下。`auth.db` 保存账户、项目
和会话索引、设置、OAuth 令牌和观察状态，并与附件和语音数据放在一起。服务器策略是
`~/.config/cloudpit/server.settings.json` 处的独立文件。

项目文件和智能体对话记录**不**归 Cloudpit 所有：它们留在智能体自己的目录中，会话索引只是指向
它们。完整布局、应备份的内容以及还原如何工作，请参见
[数据与备份](./admin/data-and-backup.md)。

## 安全

Cloudpit 是一个**单用户、自托管**应用。第一次注册会创建唯一的账户；之后每个请求都限定在该账户
的令牌之下。

- **绑定与认证。** 默认的 `HOST=0.0.0.0` 让网络中的手机可以连接。若不需要，请设置
  `HOST=127.0.0.1`，并在对外暴露端口之前，在前面放一个带 TLS 的反向代理。参见
  [认证与访问](./admin/auth-and-access.md)和[部署](./admin/deployment.md)。
- **智能体凭据留在智能体处。** 登录会写入每个提供方自己的凭据存储；Cloudpit 不代理账户。
  Cloudpit 自身的 API 密钥和个人访问令牌位于**设置 → API 与令牌**。
- **常驻会话共享服务器的信任边界。** 常驻智能体进程以服务器的操作系统用户身份运行。只对你信任
  的项目和机器启用常驻模式。
- **保持数据根目录私有。** `auth.db` 包含账户、API 密钥和 OAuth 令牌；像对待任何其他凭据存储
  一样备份并限制它的访问。

关于状态布局，请参见[数据与备份](./admin/data-and-backup.md)；关于加固安装，请参见
[部署](./admin/deployment.md)。

## 开发

```bash
npm install
npm run dev        # :3001 上的服务器加上 Vite 开发服务器
npm run build      # 客户端包和服务器构建
npm test           # 服务器和脚本测试套件
npm run typecheck  # 根、服务器和脚本的 TypeScript 项目
```

服务器和脚本是 TypeScript（或 `scripts/` 下经过严格检查的 JavaScript），配有 React/Vite
客户端。开发工作以任务、目标和决策记录的形式追踪在 `tasks/`、`goals/` 和 `adr/` 下。先从
[CONTRIBUTING.md](../CONTRIBUTING.md)开始，然后是[文档索引](./README.md)和
[聊天运行时架构](./architecture/README.md)。

文档检查是普通的 Node 脚本，例如
`node scripts/docs-check.mjs --scope readme` 和
`node scripts/docs-check.mjs --scope screenshots`。

## 发布

发布由 `.github/workflows/` 中两个手动触发的工作流从 `develop` 切出：

1. **Release** —— 用 release-it 提升版本，更新 [CHANGELOG.md](../CHANGELOG.md)，打上
   `vX.Y.Z` 标签，创建 GitHub Release，并将 `@yalehwang/cloudpit` 发布到 npm。
2. **Desktop Release** —— 为该标签构建 Windows 托盘应用和本地服务器运行时，并将它们附加到
   发布中。

发布历史位于 [CHANGELOG.md](../CHANGELOG.md) 和
[GitHub Releases](https://github.com/yaleh/cloudpit/releases)。

## 常见问题

<details>
<summary>我还需要单独的 AI 订阅吗？</summary>

是的。Cloudpit 是界面，不是模型。你需要自带 Claude、Codex、Cursor、OpenCode、CodeBuddy、
DeepSeek 或 Antigravity 的智能体账户或 API 访问权限。

</details>

<details>
<summary>可以在手机上使用吗？</summary>

可以。在你的机器上运行服务器，然后从手机打开 `http://<你的 IP>:3001`。布局会切换为紧凑的
头部、底部的视图选择器和手机尺寸的输入框。

</details>

<details>
<summary>Cloudpit 会保留我自己的一份对话副本吗？</summary>

它保留的是索引，而不是第二份对话记录。项目和会话从智能体自己的目录中发现；删除 Cloudpit 的
数据库并不会删除那些对话记录。

</details>

<details>
<summary>我在界面中的更改会影响我的智能体设置吗？</summary>

会。你在界面中更改的 MCP 服务器、权限和提供方设置会写入智能体原生读取的同一份配置，反之亦然。

</details>

<details>
<summary>我应该在哪里报告缺陷？</summary>

在 [github.com/yaleh/cloudpit/issues](https://github.com/yaleh/cloudpit/issues) 提交问题。
请附上发布版本、涉及的提供方以及服务器日志中的相关行。

</details>

## 与上游的关系

Cloudpit 是 [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui) 的一个分支，以
[`@yalehwang/cloudpit`](https://www.npmjs.com/package/@yalehwang/cloudpit) 发布到 npm。该分支
在 `v1.37.3` 处与上游分道扬镳，此后发展出自己的提供方、会话运行时和工作区界面。分家之后的上游
工作不会自动合并，`@cloudcli-ai` 这个 npm 作用域以及由它构建的 Docker 镜像属于上游，而不是本
仓库。分支特有的历史位于 [CHANGELOG.md](../CHANGELOG.md) 和
[GitHub Releases](https://github.com/yaleh/cloudpit/releases)。

---

GNU Affero General Public License v3.0 或更高版本（AGPL-3.0-or-later）——完整文本（包括第 7 条
下的附加条款）请参见 [LICENSE](../LICENSE)。

- [Shared Instance security model](./security/shared-instance.md) · [operations runbook](./operations/shared-instance.md)
