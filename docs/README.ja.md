<!-- cloudpit-translation-banner -->
> **英語版 [README](../README.md) の翻訳です。** `source-commit: 9d70b0b4878fa2b48e5097cdfcd17cf1b3e940e6` · `source-date: 2026-12-16` · インストール: `npx @yalehwang/cloudpit`.

<div align="center">
  <h1>Cloudpit</h1>
  <p><b>7 つの AI コーディングエージェントのためのセルフホスト型 Web インターフェース。</b><br>
  エージェントが動くマシン上で動かし、プロジェクト、セッション、エージェント設定をデスクトップ
  ブラウザまたはスマートフォンから使えます。</p>
  <p>
    <a href="https://github.com/yaleh/cloudpit/releases">リリース</a> ·
    <a href="https://github.com/yaleh/cloudpit/issues">Issue</a> ·
    <a href="./README.md">ドキュメント</a> ·
    <a href="../CONTRIBUTING.md">コントリビューション</a>
  </p>
  <p><sub><a href="../README.md">English</a> · <a href="./README.ru.md">Русский</a> · <a href="./README.de.md">Deutsch</a> · <a href="./README.ko.md">한국어</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <b>日本語</b> · <a href="./README.tr.md">Türkçe</a></sub></p>
</div>

## ヒーロー画面

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./screenshots/chat-dark.png">
    <img src="./screenshots/chat-hero.png" alt="思考行、ツール行、コンポーザーを備えた Cloudpit の会話" width="1200">
  </picture>
</p>

<p align="center">
  <img src="./screenshots/mobile-chat.png" alt="同じ会話をスマートフォンで表示したもの" width="260">
</p>

このページと各ガイドに載っている画像はすべて、稼働中の隔離デモインスタンスから取得したものです。
各スクリーンショットの撮影ルートとテーマを含む完全な一覧は
[スクリーンショットギャラリー](./user/screenshots.md) にあります。

## Cloudpit を選ぶ理由

Cloudpit は、すでに使っているコーディングエージェントの上に 1 つの Web UI をかぶせます。マシン
上にすでにあるプロジェクトと会話を検出し、エージェント自身の設定と認証情報をそのまま使い、
ターミナルでは得られないものを追加します。

- **7 つのエージェント、1 つのワークスペース。** Claude Code、Codex、Cursor、OpenCode、
  CodeBuddy、DeepSeek、Antigravity が同じセッション一覧、モデルピッカー、トランスクリプトを
  共有します。
- **常駐セッション。** メッセージごとに起動コストを払う代わりに、ターン間でエージェント
  プロセスを生かし続けます。ステータスバー、アイドル上限、プロセスに届く入力を備えます。
- **チャット以外のビュー。** ファイルとソース管理、ブラウザセッション、タスクボード、アーキテクチャ
  グラフ、診断は同じセッション内のタブです。
- **どこからでも使える。** レイアウトはスマートフォンに適応し、サーバーは自前のリバースプロキシと
  TLS の背後に置けます。
- **設計からセルフホスト。** プロジェクトファイル、エージェントの認証情報、トランスクリプトは
  エージェントがすでに置いている場所に残ります。Cloudpit はそれらを所有せず、インデックスを
  作るだけです。

## クイックスタート

**Node.js 22 以降**と、インストールしてログイン済みのコーディングエージェント CLI が少なくとも
1 つ必要です。

```bash
npx @yalehwang/cloudpit
```

またはグローバルにインストールして常備します。

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

`http://localhost:3001` を開きます。初回起動時に唯一のアカウントを作成し、続いて Git の
アイデンティティと任意のエージェントログインのための短いオンボーディングウィザードを実行します。
既存のプロジェクトとセッションは自動的に検出されます。インポートするものはありません。

このリポジトリからは 2 つの任意のパッケージング経路が提供されます。実験的な Docker サンドボックス
ランナー（`npx @yalehwang/cloudpit sandbox ~/my-project`、[docker/](../docker/) を参照）と、
[GitHub Releases](https://github.com/yaleh/cloudpit/releases) の Windows デスクトップトレイアプリです。

永続的にインストールするには、[デプロイ](./admin/deployment.md)、
[設定](./reference/configuration.md)、
[データとバックアップ](./admin/data-and-backup.md) に従ってください。

## 対応エージェント

Cloudpit は 7 つのプロバイダーランタイムを同梱します。セッションはそれを開始したエージェントに
属し、各エージェントの CLI は独自の認証情報、設定、トランスクリプトディレクトリを保ちます。

| エージェント | ランタイム ID | ライフサイクル | 備考 |
| --- | --- | --- | --- |
| Claude | `claude` | 実行ごとまたは常駐 | Claude Code CLI。既定のエージェント |
| Codex | `codex` | 実行ごとまたは常駐 | OpenAI Codex CLI |
| Cursor | `cursor` | 実行ごとのみ | Cursor CLI |
| OpenCode | `opencode` | 実行ごとのみ | OpenCode CLI |
| CodeBuddy | `codebuddy` | 常駐のみ | 読み取り専用の画面と常駐 ACP ホスト |
| DeepSeek | `dsh` | 常駐のみ | 共有の DSH ホスト 1 つ |
| Antigravity | `agy` | 常駐のみ | Antigravity CLI カタログ |

推論レベル、権限モード、モデルカタログ、エージェントごとのログイン手順は異なります。完全な
機能マトリクスは[プロバイダーとモデルのガイド](./user/providers-and-models.md)に、安定版の
記述は[プロバイダーリファレンス](./reference/providers.md)にあります。

## 機能ツアー

| 領域 | 得られるもの | ガイド |
| --- | --- | --- |
| チャットとコンポーザー | 思考行とツール行を備えたストリーミングトランスクリプト、添付、返信候補、権限を考慮したコンポーザー | [チャットとコンポーザー](./user/chat-and-composer.md) |
| 常駐セッション | セッションごとに 1 つの長寿命エージェントプロセス。ステータスバーとアイドル上限付き | [常駐セッション](./user/resident-sessions.md) |
| 音声 | 設定可能な認識エンジンによるディクテーション。リアルタイム取り込み経路を含む | [音声](./user/voice.md) |
| ファイルとソース管理 | プロジェクトツリー、コードエディター、Git ステータス、ブランチ、履歴、ワークツリー | [ワークスペースタブ](./user/workspace-tabs.md) |
| ブラウザ | ライブビューと操作を備えた、エージェント駆動のブラウザセッション | [ワークスペースタブ](./user/workspace-tabs.md) |
| タスク | 任意の TaskMaster 連携 | [ワークスペースタブ](./user/workspace-tabs.md) |
| プラグイン | サードパーティのタブ、バックエンドサービス、連携 | [設定と診断](./user/settings-and-diagnostics.md) |
| 推論 | コーディングセッションではない LLM 機能のための、共有エンドポイント 1 つと固定プロファイル 2 つ | [プロバイダーとモデル](./user/providers-and-models.md) |
| Cockpit | 稼働中の作業を見るフリートレベルの注意ビュー | [Cockpit](./user/cockpit.md) |
| Quay | プロジェクトのタスクボードと、作業が通る状態 | [Quay](./user/quay.md) |
| アーキテクチャ | セッションのファイルとエンティティのグラフ | [アーキテクチャ](./user/architecture.md) |
| 診断 | 機能の状態、ログ、最近の失敗 | [設定と診断](./user/settings-and-diagnostics.md) |

## ワークスペースの画面

セッション内では、タブストリップに次のビューが並びます。

| 画面 | 表示内容 | 表示条件 |
| --- | --- | --- |
| チャット | 会話。常に先頭 | 常に |
| Quay | プロジェクトのタスクボード | プロジェクトに `.quay/config.yml` がある |
| アーキテクチャ | ファイルとエンティティのグラフ | プロジェクトに ArchGuard 分析インデックスがある |
| ファイル | プロジェクトツリーとコードエディター | 常に |
| ソース管理 | Git ステータス、ブランチ、履歴、ワークツリー | 常に |
| ブラウザ | エージェントが開いたブラウザセッション | 設定でブラウザが有効 |
| タスク | TaskMaster のタスク | 設定で TaskMaster が有効 |
| シェル | プロジェクトディレクトリのターミナル | 常に。常駐セッションでは無効 |
| プラグインタブ | 有効なプラグインごとの独自ビュー | プラグインがインストールされ有効 |

設定には 14 のセクションがあります。エージェント、外観、このデバイス、Git、API とトークン、
音声、タスク、推論、Cockpit、ブラウザ、プラグイン、通知、About、診断です。
[設定と診断](./user/settings-and-diagnostics.md)がそれぞれを扱います。

## 設定とデータ

サーバーは `SERVER_PORT`（既定 `3001`）、`HOST`（既定 `0.0.0.0`。ローカルに留めるには
`127.0.0.1` を設定）、`DATABASE_PATH`、`CLOUDPIT_HOME`、およびプロバイダー固有のホーム
ディレクトリを読みます。[設定リファレンス](./reference/configuration.md)に完全な一覧、既定値、
優先順位の規則があります。

永続的な状態は `~/.cloudpit` の下、または設定されていれば `$CLOUDPIT_HOME` の下にあります。
`auth.db` はアカウント、プロジェクトとセッションのインデックス、設定、OAuth トークン、監視
状態を、添付ファイルや音声データと並べて保持します。サーバーポリシーは
`~/.config/cloudpit/server.settings.json` という別ファイルです。

プロジェクトファイルとエージェントのトランスクリプトは Cloudpit が所有するものでは**ありません**。
それらはエージェント自身のディレクトリに残り、セッションインデックスはそれらを指すだけです。
完全なレイアウト、バックアップすべきもの、復元の流れは
[データとバックアップ](./admin/data-and-backup.md)を参照してください。

## セキュリティ

Cloudpit は**シングルユーザー・セルフホスト**のアプリケーションです。最初の登録が唯一の
アカウントを作成し、以降のすべてのリクエストはそのアカウントのトークンにスコープされます。

- **バインドと認証。** 既定の `HOST=0.0.0.0` により、ネットワーク上のスマートフォンが接続できます。
  不要なら `HOST=127.0.0.1` を設定し、ポートを公開する前に TLS 付きのリバースプロキシを前に
  置いてください。[認証とアクセス](./admin/auth-and-access.md)と
  [デプロイ](./admin/deployment.md)を参照してください。
- **エージェントの認証情報はエージェントのもの。** ログインは各プロバイダー自身の認証情報
  ストアに書き込まれ、Cloudpit はアカウントを代理しません。Cloudpit 自身の API キーと
  パーソナルアクセストークンは**設定 → API とトークン**にあります。
- **常駐セッションはサーバーの信頼境界を共有します。** 常駐エージェントプロセスはサーバーの
  オペレーティングシステムユーザーとして実行されます。信頼できるプロジェクトとマシンでのみ
  常駐モードを有効にしてください。
- **データルートを非公開に保つ。** `auth.db` はアカウント、API キー、OAuth トークンを含みます。
  他の認証情報ストアと同様にバックアップし、アクセスを制限してください。

状態のレイアウトは[データとバックアップ](./admin/data-and-backup.md)を、堅牢化した
インストールは[デプロイ](./admin/deployment.md)を参照してください。

## 開発

```bash
npm install
npm run dev        # :3001 のサーバーと Vite 開発サーバー
npm run build      # クライアントバンドルとサーバービルド
npm test           # サーバーとスクリプトのテストスイート
npm run typecheck  # ルート、サーバー、スクリプトの TypeScript プロジェクト
```

サーバーとスクリプトは TypeScript（または `scripts/` 配下の厳格に検査された JavaScript）で、
React/Vite クライアントを伴います。開発作業は `tasks/`、`goals/`、`adr/` 配下のタスク・目標・
決定の記録として追跡されます。まず [CONTRIBUTING.md](../CONTRIBUTING.md)、次に
[ドキュメントインデックス](./README.md)、そして
[チャットランタイムのアーキテクチャ](./architecture/README.md)から始めてください。

ドキュメントチェックは素の Node スクリプトです。たとえば
`node scripts/docs-check.mjs --scope readme` と
`node scripts/docs-check.mjs --scope screenshots` です。

## リリース

リリースは `.github/workflows/` の 2 つの手動トリガーワークフローによって `develop` から
切られます。

1. **Release** — release-it でバージョンを上げ、[CHANGELOG.md](../CHANGELOG.md) を更新し、
   `vX.Y.Z` をタグ付けし、GitHub リリースを作成して `@yalehwang/cloudpit` を npm に公開します。
2. **Desktop Release** — そのタグ向けに Windows トレイアプリとローカルサーバーランタイムを
   ビルドし、リリースに添付します。

リリース履歴は [CHANGELOG.md](../CHANGELOG.md) と
[GitHub Releases](https://github.com/yaleh/cloudpit/releases) にあります。

## よくある質問

<details>
<summary>AI サブスクリプションも別途必要ですか？</summary>

はい。Cloudpit はインターフェースであり、モデルではありません。Claude、Codex、Cursor、OpenCode、
CodeBuddy、DeepSeek、Antigravity のいずれかのエージェントアカウントまたは API アクセスを
ご自身で用意してください。

</details>

<details>
<summary>スマートフォンで使えますか？</summary>

はい。サーバーを自分のマシンで動かし、スマートフォンから `http://<あなたのIP>:3001` を開きます。
レイアウトはコンパクトなヘッダー、下部のビュー選択、スマートフォンサイズのコンポーザーに
切り替わります。

</details>

<details>
<summary>Cloudpit は会話の独自コピーを保持しますか？</summary>

保持するのはインデックスであり、2 つ目のトランスクリプトではありません。プロジェクトと
セッションはエージェント自身のディレクトリから検出され、Cloudpit のデータベースを削除しても
それらのトランスクリプトは削除されません。

</details>

<details>
<summary>UI での変更はエージェントの設定に影響しますか？</summary>

はい。UI で変更した MCP サーバー、権限、プロバイダー設定は、エージェントがネイティブに読む
同じ設定に書き込まれ、その逆も同様です。

</details>

<details>
<summary>バグはどこに報告しますか？</summary>

[github.com/yaleh/cloudpit/issues](https://github.com/yaleh/cloudpit/issues) で Issue を
開いてください。リリースバージョン、関係するプロバイダー、サーバーログの該当行を添えてください。

</details>

## 上流との関係

Cloudpit は [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui) のフォークで、
[`@yalehwang/cloudpit`](https://www.npmjs.com/package/@yalehwang/cloudpit) として npm に
公開されています。フォークは `v1.37.3` で上流から分岐し、それ以来独自のプロバイダー、セッション
ランタイム、ワークスペース画面を育ててきました。分岐後の上流の作業は自動的にマージされず、
`@cloudcli-ai` の npm スコープとそこからビルドされる Docker イメージは上流のものであり、
このリポジトリのものではありません。フォーク固有の履歴は
[CHANGELOG.md](../CHANGELOG.md) と
[GitHub Releases](https://github.com/yaleh/cloudpit/releases) にあります。

---

GNU Affero General Public License v3.0 またはそれ以降（AGPL-3.0-or-later）— 第 7 条の追加条項
を含む全文は [LICENSE](../LICENSE) を参照してください。

- [Shared Instance security model](./security/shared-instance.md) · [operations runbook](./operations/shared-instance.md)
