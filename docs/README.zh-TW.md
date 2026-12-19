<!-- cloudpit-translation-banner -->
> **英文 [README](../README.md) 的翻譯。** `source-commit: 9d70b0b4878fa2b48e5097cdfcd17cf1b3e940e6` · `source-date: 2026-12-16` · 安裝：`npx @yalehwang/cloudpit`。

<div align="center">
  <h1>Cloudpit</h1>
  <p><b>面向七個 AI 編碼代理的自架式 Web 介面。</b><br>
  在代理工作的機器上執行它，然後從桌面瀏覽器或手機使用你的專案、工作階段和代理設定。</p>
  <p>
    <a href="https://github.com/yaleh/cloudpit/releases">發行</a> ·
    <a href="https://github.com/yaleh/cloudpit/issues">問題</a> ·
    <a href="./README.md">文件</a> ·
    <a href="../CONTRIBUTING.md">參與貢獻</a>
  </p>
  <p><sub><a href="../README.md">English</a> · <a href="./README.ru.md">Русский</a> · <a href="./README.de.md">Deutsch</a> · <a href="./README.ko.md">한국어</a> · <a href="./README.zh-CN.md">简体中文</a> · <b>繁體中文</b> · <a href="./README.ja.md">日本語</a> · <a href="./README.tr.md">Türkçe</a></sub></p>
</div>

## 主視覺截圖

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./screenshots/chat-dark.png">
    <img src="./screenshots/chat-hero.png" alt="帶有思考列、工具列和輸入框的 Cloudpit 對話" width="1200">
  </picture>
</p>

<p align="center">
  <img src="./screenshots/mobile-chat.png" alt="同一段對話在手機上的樣貌" width="260">
</p>

本頁和各指南中的每張圖片都來自一個正在執行、彼此隔離的示範執行個體。包含每張截圖拍攝路由和
主題的完整集合位於[截圖藝廊](./user/screenshots.md)。

## 為什麼選擇 Cloudpit

Cloudpit 在你已經在用的編碼代理之上加了一層 Web 介面。它會探索機器上既有的專案和工作階段，
保留代理自身的設定和憑證，並補上終端機給不了你的部分：

- **七個代理，一個工作區。** Claude Code、Codex、Cursor、OpenCode、CodeBuddy、DeepSeek 和
  Antigravity 共用同一份工作階段清單、模型選擇器和對話記錄。
- **常駐工作階段。** 讓代理程序在輪次之間保持存活，而不是每則訊息都付一次啟動成本，並配有
  狀態列、閒置上限和能觸及程序的輸入。
- **超越聊天。** 檔案與原始碼控制、瀏覽器工作階段、任務看板、架構圖和診斷都是同一工作階段中
  的分頁。
- **隨處可用。** 版面會配合手機調整，伺服器也可以放在你自己的反向代理和 TLS 之後。
- **從設計上自架。** 專案檔案、代理憑證和對話記錄留在代理原本存放它們的地方；Cloudpit 只是
  為它們建立索引，而不是擁有它們。

## 快速開始

需要 **Node.js 22 或更新版本**，以及至少一個已安裝並登入的編碼代理 CLI。

```bash
npx @yalehwang/cloudpit
```

或全域安裝並長期保留：

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

開啟 `http://localhost:3001`。首次啟動會建立唯一的帳戶，接著執行一段簡短的導引精靈，用於設定
你的 Git 身分和可選的代理登入。既有的專案和工作階段會被自動探索——不需要匯入任何東西。

本儲存庫還提供兩條可選的封裝路徑：實驗性的 Docker 沙箱執行器
（`npx @yalehwang/cloudpit sandbox ~/my-project`，參見 [docker/](../docker/)），以及來自
[GitHub Releases](https://github.com/yaleh/cloudpit/releases) 的 Windows 桌面托盤應用程式。

若要長期安裝，請遵循[部署](./admin/deployment.md)、
[設定](./reference/configuration.md)和
[資料與備份](./admin/data-and-backup.md)。

## 支援的代理

Cloudpit 隨附七個供應商執行階段。工作階段屬於啟動它的代理，每個代理的 CLI 都保留自己的
憑證、設定和對話記錄目錄。

| 代理 | 執行階段 ID | 生命週期 | 備註 |
| --- | --- | --- | --- |
| Claude | `claude` | 每次執行或常駐 | Claude Code CLI；預設代理 |
| Codex | `codex` | 每次執行或常駐 | OpenAI Codex CLI |
| Cursor | `cursor` | 僅每次執行 | Cursor CLI |
| OpenCode | `opencode` | 僅每次執行 | OpenCode CLI |
| CodeBuddy | `codebuddy` | 僅常駐 | 唯讀介面加一個常駐 ACP 主機 |
| DeepSeek | `dsh` | 僅常駐 | 一個共用的 DSH 主機 |
| Antigravity | `agy` | 僅常駐 | Antigravity CLI 目錄 |

推理層級、權限模式、模型目錄以及每個代理的登入流程各不相同；
[供應商與模型指南](./user/providers-and-models.md)包含完整的能力矩陣，
[供應商參考](./reference/providers.md)保留穩定副本。

## 功能導覽

| 領域 | 你會得到什麼 | 指南 |
| --- | --- | --- |
| 聊天與輸入框 | 帶思考列和工具列的串流對話記錄、附件、回覆建議以及感知權限的輸入框 | [聊天與輸入框](./user/chat-and-composer.md) |
| 常駐工作階段 | 每個工作階段一個長期存活的代理程序，配有狀態列和閒置上限 | [常駐工作階段](./user/resident-sessions.md) |
| 語音 | 透過可設定的辨識器進行聽寫，包括即時擷取路徑 | [語音](./user/voice.md) |
| 檔案與原始碼控制 | 專案樹、程式碼編輯器、Git 狀態、分支、歷史和工作樹 | [工作區分頁](./user/workspace-tabs.md) |
| 瀏覽器 | 由代理驅動、帶即時檢視和控件的瀏覽器工作階段 | [工作區分頁](./user/workspace-tabs.md) |
| 任務 | 可選的 TaskMaster 整合 | [工作區分頁](./user/workspace-tabs.md) |
| 外掛 | 第三方分頁、後端服務和整合 | [設定與診斷](./user/settings-and-diagnostics.md) |
| 推理 | 為並非編碼工作階段的 LLM 支撐功能提供一個共用端點和一個固定設定檔 | [供應商與模型](./user/providers-and-models.md) |
| Cockpit | 面向正在執行工作的機群層級關注檢視 | [Cockpit](./user/cockpit.md) |
| Quay | 專案的任務看板以及工作流經的狀態 | [Quay](./user/quay.md) |
| 架構 | 工作階段的檔案和實體圖 | [架構](./user/architecture.md) |
| 診斷 | 功能健康、日誌和近期故障 | [設定與診斷](./user/settings-and-diagnostics.md) |

## 工作區介面

在工作階段內部，分頁列顯示下列檢視：

| 介面 | 顯示內容 | 出現條件 |
| --- | --- | --- |
| 聊天 | 對話；永遠排在最前 | 永遠 |
| Quay | 專案的任務看板 | 專案含有 `.quay/config.yml` |
| 架構 | 檔案和實體圖 | 專案有 ArchGuard 分析索引 |
| 檔案 | 專案樹和程式碼編輯器 | 永遠 |
| 原始碼控制 | Git 狀態、分支、歷史和工作樹 | 永遠 |
| 瀏覽器 | 代理開啟的瀏覽器工作階段 | 設定中啟用了瀏覽器 |
| 任務 | TaskMaster 任務 | 設定中啟用了 TaskMaster |
| Shell | 專案目錄中的終端機 | 永遠；常駐工作階段中停用 |
| 外掛分頁 | 每個已啟用外掛的自有檢視 | 外掛已安裝並啟用 |

設定共有 14 個區段：代理、外觀、此裝置、Git、API 與權杖、語音、任務、推理、Cockpit、瀏覽器、
外掛、通知、關於和診斷。
[設定與診斷](./user/settings-and-diagnostics.md)逐一介紹了它們。

## 設定與資料

伺服器讀取 `SERVER_PORT`（預設 `3001`）、`HOST`（預設 `0.0.0.0`；設為 `127.0.0.1` 可保持在
本機）、`DATABASE_PATH`、`CLOUDPIT_HOME` 以及各供應商專用的主目錄。
[設定參考](./reference/configuration.md)列出了完整的集合、預設值和優先順序規則。

持久狀態位於 `~/.cloudpit` 下，若設定了 `$CLOUDPIT_HOME` 則位於其下。`auth.db` 保存帳戶、
專案和工作階段索引、設定、OAuth 權杖和觀察狀態，並與附件和語音資料放在一起。伺服器原則是
`~/.config/cloudpit/server.settings.json` 處的獨立檔案。

專案檔案和代理對話記錄**不**歸 Cloudpit 所有：它們留在代理自己的目錄中，工作階段索引只是指向
它們。完整配置、應備份的內容以及還原如何運作，請參見
[資料與備份](./admin/data-and-backup.md)。

## 安全性

Cloudpit 是一個**單一使用者、自架式**應用程式。第一次註冊會建立唯一的帳戶；之後每個請求都
限定在該帳戶的權杖之下。

- **繫結與驗證。** 預設的 `HOST=0.0.0.0` 讓網路中的手機可以連線。若不需要，請設定
  `HOST=127.0.0.1`，並在對外暴露連接埠之前，在前面放一個帶 TLS 的反向代理。參見
  [驗證與存取](./admin/auth-and-access.md)和[部署](./admin/deployment.md)。
- **代理憑證留在代理處。** 登入會寫入每個供應商自己的憑證存放區；Cloudpit 不代理帳戶。
  Cloudpit 自身的 API 金鑰和個人存取權杖位於**設定 → API 與權杖**。
- **常駐工作階段共用伺服器的信任邊界。** 常駐代理程序以伺服器的作業系統使用者身分執行。只對
  你信任的專案和機器啟用常駐模式。
- **保持資料根目錄私有。** `auth.db` 包含帳戶、API 金鑰和 OAuth 權杖；像對待任何其他憑證
  存放區一樣備份並限制它的存取。

關於狀態配置，請參見[資料與備份](./admin/data-and-backup.md)；關於強化安裝，請參見
[部署](./admin/deployment.md)。

## 開發

```bash
npm install
npm run dev        # :3001 上的伺服器加上 Vite 開發伺服器
npm run build      # 用戶端套件和伺服器建置
npm test           # 伺服器和指令碼測試套件
npm run typecheck  # 根、伺服器和指令碼的 TypeScript 專案
```

伺服器和指令碼是 TypeScript（或 `scripts/` 底下經過嚴格檢查的 JavaScript），配有 React/Vite
用戶端。開發工作以任務、目標和決策記錄的形式追蹤在 `tasks/`、`goals/` 和 `adr/` 底下。先從
[CONTRIBUTING.md](../CONTRIBUTING.md)開始，然後是[文件索引](./README.md)和
[聊天執行階段架構](./architecture/README.md)。

文件檢查是單純的 Node 指令碼，例如
`node scripts/docs-check.mjs --scope readme` 和
`node scripts/docs-check.mjs --scope screenshots`。

## 發行

發行由 `.github/workflows/` 中兩個手動觸發的工作流程從 `develop` 切出：

1. **Release** —— 用 release-it 提升版本，更新 [CHANGELOG.md](../CHANGELOG.md)，標上
   `vX.Y.Z` 標籤，建立 GitHub Release，並將 `@yalehwang/cloudpit` 發佈到 npm。
2. **Desktop Release** —— 為該標籤建置 Windows 托盤應用程式和本機伺服器執行階段，並將它們
   附加到發行中。

發行歷史位於 [CHANGELOG.md](../CHANGELOG.md) 和
[GitHub Releases](https://github.com/yaleh/cloudpit/releases)。

## 常見問題

<details>
<summary>我還需要另外的 AI 訂閱嗎？</summary>

是的。Cloudpit 是介面，不是模型。你需要自備 Claude、Codex、Cursor、OpenCode、CodeBuddy、
DeepSeek 或 Antigravity 的代理帳戶或 API 存取權。

</details>

<details>
<summary>可以在手機上使用嗎？</summary>

可以。在你自己的機器上執行伺服器，然後從手機開啟 `http://<你的 IP>:3001`。版面會切換為精簡的
標頭、底部的檢視選擇器和手機尺寸的輸入框。

</details>

<details>
<summary>Cloudpit 會保留我自己的一份對話副本嗎？</summary>

它保留的是索引，而不是第二份對話記錄。專案和工作階段從代理自己的目錄中探索；刪除 Cloudpit 的
資料庫並不會刪除那些對話記錄。

</details>

<details>
<summary>我在介面中的變更會影響我的代理設定嗎？</summary>

會。你在介面中變更的 MCP 伺服器、權限和供應商設定會寫入代理原生讀取的同一份設定，反之亦然。

</details>

<details>
<summary>我應該在哪裡回報瑕疵？</summary>

在 [github.com/yaleh/cloudpit/issues](https://github.com/yaleh/cloudpit/issues) 提出問題。
請附上發行版本、涉及的供應商以及伺服器日誌中的相關行。

</details>

## 與上游的關係

Cloudpit 是 [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui) 的一個分支，以
[`@yalehwang/cloudpit`](https://www.npmjs.com/package/@yalehwang/cloudpit) 發佈到 npm。該分支
在 `v1.37.3` 處與上游分道揚鑣，此後發展出自己的供應商、工作階段執行階段和工作區介面。分家之後
的上游工作不會自動合併，`@cloudcli-ai` 這個 npm 範圍以及由它建置的 Docker 映像屬於上游，而不是
本儲存庫。分支特有的歷史位於 [CHANGELOG.md](../CHANGELOG.md) 和
[GitHub Releases](https://github.com/yaleh/cloudpit/releases)。

---

GNU Affero General Public License v3.0 或更新版本（AGPL-3.0-or-later）——完整文字（包括第 7 條
下的附加條款）請參見 [LICENSE](../LICENSE)。

- [Shared Instance security model](./security/shared-instance.md) · [operations runbook](./operations/shared-instance.md)
