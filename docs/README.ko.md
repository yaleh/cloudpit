<!-- cloudpit-translation-banner -->
> **영어 [README](../README.md)의 번역입니다.** `source-commit: 9d70b0b4878fa2b48e5097cdfcd17cf1b3e940e6` · `source-date: 2026-12-16` · 설치: `npx @yalehwang/cloudpit`.

<div align="center">
  <h1>Cloudpit</h1>
  <p><b>일곱 개의 AI 코딩 에이전트를 위한 셀프 호스팅 웹 인터페이스.</b><br>
  에이전트가 동작하는 머신에서 실행하고, 프로젝트와 세션, 에이전트 구성을 데스크톱 브라우저나
  휴대폰에서 사용하세요.</p>
  <p>
    <a href="https://github.com/yaleh/cloudpit/releases">릴리스</a> ·
    <a href="https://github.com/yaleh/cloudpit/issues">이슈</a> ·
    <a href="./README.md">문서</a> ·
    <a href="../CONTRIBUTING.md">기여하기</a>
  </p>
  <p><sub><a href="../README.md">English</a> · <a href="./README.ru.md">Русский</a> · <a href="./README.de.md">Deutsch</a> · <b>한국어</b> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.tr.md">Türkçe</a></sub></p>
</div>

## 히어로 스크린샷

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./screenshots/chat-dark.png">
    <img src="./screenshots/chat-hero.png" alt="사고 행과 도구 행, 컴포저가 있는 Cloudpit 대화" width="1200">
  </picture>
</p>

<p align="center">
  <img src="./screenshots/mobile-chat.png" alt="같은 대화를 휴대폰에서 본 모습" width="260">
</p>

이 페이지와 각 가이드의 모든 이미지는 실행 중인 격리 데모 인스턴스에서 가져온 것입니다. 각
스크린샷의 촬영 경로와 테마를 포함한 전체 목록은
[스크린샷 갤러리](./user/screenshots.md)에 있습니다.

## Cloudpit을 선택하는 이유

Cloudpit은 이미 사용 중인 코딩 에이전트 위에 하나의 웹 UI를 얹습니다. 머신에 이미 있는 프로젝트와
대화를 발견하고, 에이전트 자체의 설정과 자격 증명을 그대로 사용하며, 터미널이 주지 않는 부분을
더합니다.

- **일곱 에이전트, 하나의 워크스페이스.** Claude Code, Codex, Cursor, OpenCode, CodeBuddy,
  DeepSeek, Antigravity가 같은 세션 목록, 모델 선택기, 트랜스크립트를 공유합니다.
- **상주 세션.** 메시지마다 시작 비용을 치르는 대신 턴 사이에 에이전트 프로세스를 살려 둡니다.
  상태 표시줄, 유휴 상한, 프로세스에 닿는 입력을 갖춥니다.
- **채팅 너머의 뷰.** 파일과 소스 제어, 브라우저 세션, 작업 보드, 아키텍처 그래프, 진단이 같은
  세션의 탭입니다.
- **어디서나 사용.** 레이아웃이 휴대폰에 맞춰지고, 서버는 자체 리버스 프록시와 TLS 뒤에 둘 수
  있습니다.
- **처음부터 셀프 호스팅.** 프로젝트 파일, 에이전트 자격 증명, 트랜스크립트는 에이전트가 이미
  두는 곳에 남습니다. Cloudpit은 그것을 소유하지 않고 인덱싱합니다.

## 빠른 시작

**Node.js 22 이상**과, 설치되어 로그인된 코딩 에이전트 CLI가 최소 하나 필요합니다.

```bash
npx @yalehwang/cloudpit
```

또는 전역으로 설치해 두고 계속 사용하세요.

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

`http://localhost:3001`을 엽니다. 첫 실행 시 유일한 계정을 만들고, 이어서 Git 신원과 선택적
에이전트 로그인을 위한 짧은 온보딩 마법사를 실행합니다. 기존 프로젝트와 세션은 자동으로
발견됩니다. 가져올 것은 없습니다.

이 저장소에서는 두 가지 선택적 패키징 경로가 제공됩니다. 실험적인 Docker 샌드박스 러너
(`npx @yalehwang/cloudpit sandbox ~/my-project`, [docker/](../docker/) 참고)와
[GitHub Releases](https://github.com/yaleh/cloudpit/releases)의 Windows 데스크톱 트레이 앱입니다.

지속적으로 설치하려면 [배포](./admin/deployment.md),
[구성](./reference/configuration.md),
[데이터와 백업](./admin/data-and-backup.md)을 따르세요.

## 지원하는 에이전트

Cloudpit은 일곱 개의 프로바이더 런타임을 함께 제공합니다. 세션은 그것을 시작한 에이전트에
속하며, 각 에이전트의 CLI는 자체 자격 증명, 구성, 트랜스크립트 디렉터리를 유지합니다.

| 에이전트 | 런타임 ID | 수명 주기 | 비고 |
| --- | --- | --- | --- |
| Claude | `claude` | 실행별 또는 상주 | Claude Code CLI. 기본 에이전트 |
| Codex | `codex` | 실행별 또는 상주 | OpenAI Codex CLI |
| Cursor | `cursor` | 실행별만 | Cursor CLI |
| OpenCode | `opencode` | 실행별만 | OpenCode CLI |
| CodeBuddy | `codebuddy` | 상주만 | 읽기 전용 화면과 상주 ACP 호스트 |
| DeepSeek | `dsh` | 상주만 | 공유 DSH 호스트 하나 |
| Antigravity | `agy` | 상주만 | Antigravity CLI 카탈로그 |

추론 수준, 권한 모드, 모델 카탈로그, 에이전트별 로그인 흐름은 다릅니다. 전체 기능 매트릭스는
[프로바이더와 모델 가이드](./user/providers-and-models.md)에, 안정적인 사본은
[프로바이더 레퍼런스](./reference/providers.md)에 있습니다.

## 기능 둘러보기

| 영역 | 제공되는 것 | 가이드 |
| --- | --- | --- |
| 채팅과 컴포저 | 사고 행과 도구 행이 있는 스트리밍 트랜스크립트, 첨부, 답장 제안, 권한을 인지하는 컴포저 | [채팅과 컴포저](./user/chat-and-composer.md) |
| 상주 세션 | 세션마다 하나의 장수명 에이전트 프로세스, 상태 표시줄과 유휴 상한 포함 | [상주 세션](./user/resident-sessions.md) |
| 음성 | 구성 가능한 인식기를 통한 받아쓰기, 실시간 캡처 경로 포함 | [음성](./user/voice.md) |
| 파일과 소스 제어 | 프로젝트 트리, 코드 편집기, Git 상태, 브랜치, 기록, 워크트리 | [워크스페이스 탭](./user/workspace-tabs.md) |
| 브라우저 | 라이브 뷰와 제어가 있는 에이전트 주도 브라우저 세션 | [워크스페이스 탭](./user/workspace-tabs.md) |
| 작업 | 선택적 TaskMaster 통합 | [워크스페이스 탭](./user/workspace-tabs.md) |
| 플러그인 | 서드파티 탭, 백엔드 서비스, 통합 | [설정과 진단](./user/settings-and-diagnostics.md) |
| 추론 | 코딩 세션이 아닌 LLM 기반 기능을 위한 공유 엔드포인트 하나와 고정 프로필 둘 | [프로바이더와 모델](./user/providers-and-models.md) |
| Cockpit | 실행 중인 작업을 보는 플릿 수준의 주의 뷰 | [Cockpit](./user/cockpit.md) |
| Quay | 프로젝트의 작업 보드와 작업이 거치는 상태 | [Quay](./user/quay.md) |
| 아키텍처 | 세션의 파일과 엔터티 그래프 | [아키텍처](./user/architecture.md) |
| 진단 | 기능 상태, 로그, 최근 실패 | [설정과 진단](./user/settings-and-diagnostics.md) |

## 워크스페이스 화면

세션 안에서 탭 스트립은 다음 뷰를 보여 줍니다.

| 화면 | 보여 주는 것 | 나타나는 조건 |
| --- | --- | --- |
| 채팅 | 대화. 항상 맨 앞 | 항상 |
| Quay | 프로젝트의 작업 보드 | 프로젝트에 `.quay/config.yml`이 있음 |
| 아키텍처 | 파일과 엔터티 그래프 | 프로젝트에 ArchGuard 분석 인덱스가 있음 |
| 파일 | 프로젝트 트리와 코드 편집기 | 항상 |
| 소스 제어 | Git 상태, 브랜치, 기록, 워크트리 | 항상 |
| 브라우저 | 에이전트가 연 브라우저 세션 | 설정에서 브라우저가 활성화됨 |
| 작업 | TaskMaster 작업 | 설정에서 TaskMaster가 활성화됨 |
| 셸 | 프로젝트 디렉터리의 터미널 | 항상. 상주 세션에서는 비활성화 |
| 플러그인 탭 | 활성화된 각 플러그인의 자체 뷰 | 플러그인이 설치되고 활성화됨 |

설정에는 14개 섹션이 있습니다. 에이전트, 모양, 이 기기, Git, API 및 토큰, 음성, 작업, 추론,
Cockpit, 브라우저, 플러그인, 알림, About, 진단입니다.
[설정과 진단](./user/settings-and-diagnostics.md)이 각각을 다룹니다.

## 구성 및 데이터

서버는 `SERVER_PORT`(기본 `3001`), `HOST`(기본 `0.0.0.0`. 로컬에 두려면 `127.0.0.1` 설정),
`DATABASE_PATH`, `CLOUDPIT_HOME`, 그리고 프로바이더별 홈 디렉터리를 읽습니다.
[구성 레퍼런스](./reference/configuration.md)에 전체 목록, 기본값, 우선순위 규칙이 있습니다.

지속 상태는 `~/.cloudpit` 아래에, 설정되어 있으면 `$CLOUDPIT_HOME` 아래에 있습니다. `auth.db`는
계정, 프로젝트와 세션 인덱스, 설정, OAuth 토큰, 관찰 상태를 첨부 파일과 음성 데이터 곁에
보관합니다. 서버 정책은 `~/.config/cloudpit/server.settings.json`이라는 별도 파일입니다.

프로젝트 파일과 에이전트 트랜스크립트는 Cloudpit이 소유하는 것이 **아닙니다**. 그것들은
에이전트 자체 디렉터리에 남고, 세션 인덱스는 그것을 가리킬 뿐입니다. 전체 레이아웃과 백업할
대상, 복원 방식은 [데이터와 백업](./admin/data-and-backup.md)을 참고하세요.

## 보안

Cloudpit은 **단일 사용자, 셀프 호스팅** 애플리케이션입니다. 첫 등록이 유일한 계정을 만들고,
이후의 모든 요청은 그 계정의 토큰에 범위가 정해집니다.

- **바인딩과 인증.** 기본 `HOST=0.0.0.0`이므로 네트워크의 휴대폰이 연결할 수 있습니다.
  필요 없다면 `HOST=127.0.0.1`을 설정하고, 포트를 노출하기 전에 TLS를 갖춘 리버스 프록시를
  앞에 두세요. [인증과 접근](./admin/auth-and-access.md)과
  [배포](./admin/deployment.md)를 참고하세요.
- **에이전트 자격 증명은 에이전트에 남습니다.** 로그인은 각 프로바이더 자체 자격 증명 저장소에
  기록되며, Cloudpit은 계정을 대리하지 않습니다. Cloudpit 자체의 API 키와 개인 액세스 토큰은
  **설정 → API 및 토큰**에 있습니다.
- **상주 세션은 서버의 신뢰 경계를 공유합니다.** 상주 에이전트 프로세스는 서버의 운영 체제
  사용자로 실행됩니다. 신뢰하는 프로젝트와 머신에서만 상주 모드를 활성화하세요.
- **데이터 루트를 비공개로 유지하세요.** `auth.db`에는 계정, API 키, OAuth 토큰이 들어 있습니다.
  다른 자격 증명 저장소처럼 백업하고 접근을 제한하세요.

상태 레이아웃은 [데이터와 백업](./admin/data-and-backup.md)을, 강화된 설치는
[배포](./admin/deployment.md)를 참고하세요.

## 개발

```bash
npm install
npm run dev        # :3001 서버와 Vite 개발 서버
npm run build      # 클라이언트 번들 및 서버 빌드
npm test           # 서버 및 스크립트 테스트 스위트
npm run typecheck  # 루트, 서버, 스크립트 TypeScript 프로젝트
```

서버와 스크립트는 TypeScript(또는 `scripts/` 아래의 엄격하게 검사되는 JavaScript)이며 React/Vite
클라이언트를 갖춥니다. 개발 작업은 `tasks/`, `goals/`, `adr/` 아래의 작업, 목표, 결정 기록으로
추적됩니다. [CONTRIBUTING.md](../CONTRIBUTING.md)로 시작한 다음
[문서 인덱스](./README.md)와
[채팅 런타임 아키텍처](./architecture/README.md)를 보세요.

문서 검사는 순수 Node 스크립트입니다. 예를 들어
`node scripts/docs-check.mjs --scope readme`와
`node scripts/docs-check.mjs --scope screenshots`입니다.

## 릴리스

릴리스는 `.github/workflows/`의 수동으로 트리거되는 두 워크플로로 `develop`에서 잘립니다.

1. **Release** — release-it으로 버전을 올리고, [CHANGELOG.md](../CHANGELOG.md)를 갱신하고,
   `vX.Y.Z`를 태그하고, GitHub 릴리스를 만들고, `@yalehwang/cloudpit`을 npm에 공개합니다.
2. **Desktop Release** — 해당 태그의 Windows 트레이 앱과 로컬 서버 런타임을 빌드해 릴리스에
   첨부합니다.

릴리스 기록은 [CHANGELOG.md](../CHANGELOG.md)와
[GitHub Releases](https://github.com/yaleh/cloudpit/releases)에 있습니다.

## 자주 묻는 질문

<details>
<summary>AI 구독도 따로 필요합니까?</summary>

예. Cloudpit은 인터페이스이고 모델이 아닙니다. Claude, Codex, Cursor, OpenCode, CodeBuddy,
DeepSeek, Antigravity 중 하나의 에이전트 계정이나 API 액세스를 직접 준비하세요.

</details>

<details>
<summary>휴대폰에서 사용할 수 있습니까?</summary>

예. 서버를 자신의 머신에서 실행하고 휴대폰에서 `http://<내 IP>:3001`을 엽니다. 레이아웃은
간결한 헤더, 하단 뷰 선택기, 휴대폰 크기 컴포저로 바뀝니다.

</details>

<details>
<summary>Cloudpit은 대화의 자체 사본을 보관합니까?</summary>

사본이 아니라 인덱스를 보관합니다. 프로젝트와 세션은 에이전트 자체 디렉터리에서 발견되며,
Cloudpit 데이터베이스를 삭제해도 그 트랜스크립트는 삭제되지 않습니다.

</details>

<details>
<summary>UI에서 바꾼 것이 에이전트 설정에 영향을 줍니까?</summary>

예. UI에서 변경한 MCP 서버, 권한, 프로바이더 설정은 에이전트가 네이티브로 읽는 같은 구성에
기록되며, 그 반대도 마찬가지입니다.

</details>

<details>
<summary>버그는 어디에 보고합니까?</summary>

[github.com/yaleh/cloudpit/issues](https://github.com/yaleh/cloudpit/issues)에 이슈를
열어 주세요. 릴리스 버전, 관련 프로바이더, 서버 로그의 해당 줄을 포함하세요.

</details>

## 업스트림과의 관계

Cloudpit은 [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui)의 포크이며
[`@yalehwang/cloudpit`](https://www.npmjs.com/package/@yalehwang/cloudpit)로 npm에
공개되었습니다. 포크는 `v1.37.3`에서 업스트림과 갈라졌고, 그 이후 자체 프로바이더, 세션
런타임, 워크스페이스 화면을 키워 왔습니다. 분기 이후의 업스트림 작업은 자동으로 병합되지
않으며, `@cloudcli-ai` npm 스코프와 그로부터 빌드된 Docker 이미지는 업스트림의 것이지 이
저장소의 것이 아닙니다. 포크 고유의 기록은 [CHANGELOG.md](../CHANGELOG.md)와
[GitHub Releases](https://github.com/yaleh/cloudpit/releases)에 있습니다.

---

GNU Affero General Public License v3.0 이상(AGPL-3.0-or-later) — 제7조의 추가 조건을 포함한
전문은 [LICENSE](../LICENSE)를 참고하세요.

- [Shared Instance security model](./security/shared-instance.md) · [operations runbook](./operations/shared-instance.md)
