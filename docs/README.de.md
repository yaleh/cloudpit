<!-- cloudpit-translation-banner -->
> **Übersetzung der englischen [README](../README.md).** `source-commit: 9d70b0b4878fa2b48e5097cdfcd17cf1b3e940e6` · `source-date: 2026-12-16` · Installation: `npx @yalehwang/cloudpit`.

<div align="center">
  <h1>Cloudpit</h1>
  <p><b>Eine selbst gehostete Weboberfläche für sieben KI-Coding-Agents.</b><br>
  Betreibe sie auf der Maschine, auf der deine Agents arbeiten, und nutze deine Projekte, Sitzungen
  und die Agent-Konfiguration von einem Desktop-Browser oder einem Telefon aus.</p>
  <p>
    <a href="https://github.com/yaleh/cloudpit/releases">Releases</a> ·
    <a href="https://github.com/yaleh/cloudpit/issues">Issues</a> ·
    <a href="./README.md">Dokumentation</a> ·
    <a href="../CONTRIBUTING.md">Mitwirken</a>
  </p>
  <p><sub><a href="../README.md">English</a> · <a href="./README.ru.md">Русский</a> · <b>Deutsch</b> · <a href="./README.ko.md">한국어</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.tr.md">Türkçe</a></sub></p>
</div>

## Screenshot der Startseite

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./screenshots/chat-dark.png">
    <img src="./screenshots/chat-hero.png" alt="Eine Cloudpit-Unterhaltung mit Denkzeilen, Werkzeugzeilen und dem Composer" width="1200">
  </picture>
</p>

<p align="center">
  <img src="./screenshots/mobile-chat.png" alt="Dieselbe Unterhaltung auf einem Telefon" width="260">
</p>

Jedes Bild auf dieser Seite und in den Anleitungen stammt von einer laufenden isolierten Demo-Instanz.
Die vollständige Auswahl, mit der Route und dem Theme jedes Screenshots, steht in der
[Screenshot-Galerie](./user/screenshots.md).

## Warum Cloudpit

Cloudpit legt eine Weboberfläche über die Coding-Agents, die du bereits nutzt. Es entdeckt die
Projekte und Unterhaltungen, die schon auf der Maschine liegen, behält die Einstellungen und
Zugangsdaten der Agents bei und ergänzt das, was dir ein Terminal nicht gibt:

- **Sieben Agents, ein Arbeitsbereich.** Claude Code, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek
  und Antigravity teilen sich dieselbe Sitzungsliste, denselben Modellwähler und dasselbe
  Transkript.
- **Residente Sitzungen.** Halte einen Agent-Prozess zwischen den Zügen am Leben, statt bei jeder
  Nachricht den Start zu bezahlen – mit Statusleiste, Leerlauf-Obergrenze und einer Eingabe, die den
  Prozess tatsächlich erreicht.
- **Ansichten jenseits des Chats.** Dateien und Quellcodeverwaltung, Browser-Sitzungen,
  Aufgabenbretter, ein Architektur-Graph und Diagnose sind Tabs in derselben Sitzung.
- **Von überall nutzbar.** Das Layout passt sich an ein Telefon an, und der Server kann hinter deinem
  eigenen Reverse-Proxy und TLS sitzen.
- **Von Grund auf selbst gehostet.** Projektdateien, Agent-Zugangsdaten und Transkripte bleiben dort,
  wo die Agents sie ohnehin ablegen; Cloudpit indexiert sie, statt sie zu besitzen.

## Schnellstart

Erfordert **Node.js 22 oder neuer** sowie mindestens eine installierte und angemeldete
Coding-Agent-CLI.

```bash
npx @yalehwang/cloudpit
```

Oder global installieren und dauerhaft vorhalten:

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

Öffne `http://localhost:3001`. Der erste Start legt das einzige Konto an und führt dann einen kurzen
Einrichtungsassistenten für deine Git-Identität und optionale Agent-Anmeldungen aus. Vorhandene
Projekte und Sitzungen werden automatisch erkannt – es gibt nichts zu importieren.

Zwei optionale Paketierungswege kommen aus diesem Repository: der experimentelle
Docker-Sandbox-Runner (`npx @yalehwang/cloudpit sandbox ~/my-project`, siehe [docker/](../docker/))
und die Windows-Desktop-Tray-App von [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

Für eine dauerhafte Installation folge [Deployment](./admin/deployment.md),
[Konfiguration](./reference/configuration.md) und
[Daten und Backup](./admin/data-and-backup.md).

## Unterstützte Agents

Cloudpit liefert sieben Provider-Runtimes. Eine Sitzung gehört dem Agent, der sie gestartet hat, und
die CLI jedes Agents behält ihre eigenen Zugangsdaten, Konfiguration und ihr eigenes
Transkript-Verzeichnis.

| Agent | Runtime-ID | Lebenszyklus | Hinweise |
| --- | --- | --- | --- |
| Claude | `claude` | pro Lauf oder resident | Claude Code CLI; der Standard-Agent |
| Codex | `codex` | pro Lauf oder resident | OpenAI Codex CLI |
| Cursor | `cursor` | nur pro Lauf | Cursor CLI |
| OpenCode | `opencode` | nur pro Lauf | OpenCode CLI |
| CodeBuddy | `codebuddy` | nur resident | schreibgeschützte Oberfläche plus ein residenter ACP-Host |
| DeepSeek | `dsh` | nur resident | ein gemeinsamer DSH-Host |
| Antigravity | `agy` | nur resident | Antigravity-CLI-Katalog |

Reasoning-Stufen, Berechtigungsmodi, Modellkataloge und der Anmeldeablauf pro Agent unterscheiden
sich; der [Leitfaden zu Providern und Modellen](./user/providers-and-models.md) enthält die
vollständige Fähigkeitsmatrix, und die [Provider-Referenz](./reference/providers.md) hält die
stabile Fassung.

## Funktionsübersicht

| Bereich | Was du bekommst | Anleitung |
| --- | --- | --- |
| Chat und Composer | Streaming-Transkripte mit Denk- und Werkzeugzeilen, Anhänge, Antwortvorschläge und ein berechtigungsbewusster Composer | [Chat und Composer](./user/chat-and-composer.md) |
| Residente Sitzungen | Ein langlebiger Agent-Prozess pro Sitzung, mit Statusleiste und Leerlauf-Obergrenze | [Residente Sitzungen](./user/resident-sessions.md) |
| Stimme | Diktat über einen konfigurierbaren Erkennungsdienst, einschließlich des Echtzeit-Aufzeichnungswegs | [Stimme](./user/voice.md) |
| Dateien und Quellcodeverwaltung | Projektbaum, Code-Editor, Git-Status, Branches, Historie und Worktrees | [Arbeitsbereich-Tabs](./user/workspace-tabs.md) |
| Browser | Agent-gesteuerte Browser-Sitzungen mit Live-Ansicht und Steuerung | [Arbeitsbereich-Tabs](./user/workspace-tabs.md) |
| Aufgaben | Die optionale TaskMaster-Integration | [Arbeitsbereich-Tabs](./user/workspace-tabs.md) |
| Plugins | Tabs, Backend-Dienste und Integrationen von Drittanbietern | [Einstellungen und Diagnose](./user/settings-and-diagnostics.md) |
| Inferenz | Ein gemeinsamer Endpunkt und zwei feste Profile für die LLM-gestützten Funktionen, die keine Coding-Sitzungen sind | [Provider und Modelle](./user/providers-and-models.md) |
| Cockpit | Die flottenweite Aufmerksamkeitsansicht für laufende Arbeit | [Cockpit](./user/cockpit.md) |
| Quay | Das Aufgabenbrett eines Projekts und die Zustände, die Arbeit durchläuft | [Quay](./user/quay.md) |
| Architektur | Ein Datei- und Entitätsgraph für die Sitzung | [Architektur](./user/architecture.md) |
| Diagnose | Funktionszustand, Protokolle und aktuelle Fehler | [Einstellungen und Diagnose](./user/settings-and-diagnostics.md) |

## Arbeitsbereich-Oberflächen

Innerhalb einer Sitzung zeigt die Tableiste diese Ansichten:

| Oberfläche | Was sie zeigt | Erscheint, wenn |
| --- | --- | --- |
| Chat | Die Unterhaltung; immer zuerst | Immer |
| Quay | Das Aufgabenbrett des Projekts | Das Projekt besitzt `.quay/config.yml` |
| Architektur | Den Datei- und Entitätsgraphen | Das Projekt besitzt einen ArchGuard-Analyseindex |
| Dateien | Den Projektbaum und den Code-Editor | Immer |
| Quellcodeverwaltung | Git-Status, Branches, Historie und Worktrees | Immer |
| Browser | Von Agents geöffnete Browser-Sitzungen | Browser ist in den Einstellungen aktiviert |
| Aufgaben | TaskMaster-Aufgaben | TaskMaster ist in den Einstellungen aktiviert |
| Shell | Ein Terminal im Projektverzeichnis | Immer; für residente Sitzungen deaktiviert |
| Plugin-Tabs | Die eigene Ansicht jedes aktivierten Plugins | Das Plugin ist installiert und aktiviert |

Die Einstellungen haben 14 Bereiche: Agents, Erscheinungsbild, Dieses Gerät, Git, API & Token,
Stimme, Aufgaben, Inferenz, Cockpit, Browser, Plugins, Benachrichtigungen, Über und Diagnose.
[Einstellungen und Diagnose](./user/settings-and-diagnostics.md) behandelt jeden einzelnen.

## Konfiguration & Daten

Der Server liest `SERVER_PORT` (Standard `3001`), `HOST` (Standard `0.0.0.0`; setze
`127.0.0.1`, um lokal zu bleiben), `DATABASE_PATH`, `CLOUDPIT_HOME` und die providerspezifischen
Home-Verzeichnisse. Die [Konfigurationsreferenz](./reference/configuration.md) listet die
vollständige Menge, ihre Standardwerte und die Vorrangregeln auf.

Dauerhafter Zustand liegt unter `~/.cloudpit`, oder unter `$CLOUDPIT_HOME`, wenn gesetzt. `auth.db`
enthält das Konto, den Projekt- und Sitzungsindex, Einstellungen, OAuth-Token und den
Beobachtungszustand – neben Anhängen und Sprachdaten. Die Server-Richtlinie ist eine eigene Datei
unter `~/.config/cloudpit/server.settings.json`.

Projektdateien und Agent-Transkripte gehören **nicht** Cloudpit: Sie bleiben in den eigenen
Verzeichnissen der Agents, und der Sitzungsindex verweist nur auf sie. Siehe
[Daten und Backup](./admin/data-and-backup.md) für das vollständige Layout, was zu sichern ist und
wie eine Wiederherstellung abläuft.

## Sicherheit

Cloudpit ist eine **einbenutzerfähige, selbst gehostete** Anwendung. Die erste Registrierung legt
das einzige Konto an; jede spätere Anfrage ist an das Token dieses Kontos gebunden.

- **Binden und authentifizieren.** `HOST=0.0.0.0` ist der Standard, damit ein Telefon in deinem
  Netzwerk sich verbinden kann. Setze `HOST=127.0.0.1`, wenn du das nicht brauchst, und stelle
  einen Reverse-Proxy mit TLS davor, bevor du den Port freigibst. Siehe
  [Authentifizierung und Zugriff](./admin/auth-and-access.md) und
  [Deployment](./admin/deployment.md).
- **Agent-Zugangsdaten bleiben bei den Agents.** Anmeldungen werden im eigenen Credential-Store
  jedes Providers gespeichert; Cloudpit vermittelt das Konto nicht. Die eigenen API-Schlüssel und
  persönlichen Zugangstoken von Cloudpit liegen in **Einstellungen → API & Token**.
- **Residente Sitzungen teilen die Vertrauensgrenze des Servers.** Ein residenter Agent-Prozess
  läuft als Betriebssystembenutzer des Servers. Aktiviere den residenten Modus nur für Projekte und
  Maschinen, denen du vertraust.
- **Halte das Datenverzeichnis privat.** `auth.db` enthält das Konto, API-Schlüssel und
  OAuth-Token; sichere es und beschränke den Zugriff wie jeden anderen Credential-Store.

Siehe [Daten und Backup](./admin/data-and-backup.md) für das Zustandslayout und
[Deployment](./admin/deployment.md) für eine gehärtete Installation.

## Entwicklung

```bash
npm install
npm run dev        # Server auf :3001 plus den Vite-Dev-Server
npm run build      # Client-Bundle und Server-Build
npm test           # Server- und Skript-Testsuiten
npm run typecheck  # TypeScript-Projekte für Root, Server und Skripte
```

Der Server und die Skripte sind TypeScript (oder streng geprüftes JavaScript unter `scripts/`) mit
einem React/Vite-Client. Entwicklungsarbeit wird als Aufgaben-, Ziel- und Entscheidungsdatensätze
unter `tasks/`, `goals/` und `adr/` geführt. Beginne mit [CONTRIBUTING.md](../CONTRIBUTING.md),
dann dem [Dokumentationsindex](./README.md) und der
[Chat-Runtime-Architektur](./architecture/README.md).

Dokumentationsprüfungen sind einfache Node-Skripte, zum Beispiel
`node scripts/docs-check.mjs --scope readme` und
`node scripts/docs-check.mjs --scope screenshots`.

## Veröffentlichung

Releases werden aus `develop` von zwei manuell ausgelösten Workflows unter `.github/workflows/`
geschnitten:

1. **Release** — erhöht die Version mit release-it, aktualisiert [CHANGELOG.md](../CHANGELOG.md),
   setzt das Tag `vX.Y.Z`, erstellt das GitHub-Release und veröffentlicht
   `@yalehwang/cloudpit` auf npm.
2. **Desktop Release** — baut die Windows-Tray-App und die lokale Server-Runtime für dieses Tag und
   hängt sie an das Release an.

Die Release-Historie lebt in [CHANGELOG.md](../CHANGELOG.md) und auf
[GitHub Releases](https://github.com/yaleh/cloudpit/releases).

## Häufig gestellte Fragen

<details>
<summary>Brauche ich zusätzlich ein KI-Abonnement?</summary>

Ja. Cloudpit ist die Oberfläche, nicht das Modell. Du bringst dein eigenes Agent-Konto oder deinen
API-Zugang für Claude, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek oder Antigravity mit.

</details>

<details>
<summary>Kann ich es auf meinem Telefon nutzen?</summary>

Ja. Betreibe den Server auf deiner Maschine und öffne `http://<deine-ip>:3001` vom Telefon aus. Das
Layout wechselt zu einer kompakten Kopfzeile, einer unteren Ansichtsauswahl und einem
telefongroßen Composer.

</details>

<details>
<summary>Behält Cloudpit eine eigene Kopie meiner Unterhaltungen?</summary>

Es behält einen Index, nicht ein zweites Transkript. Projekte und Sitzungen werden aus den eigenen
Verzeichnissen der Agents entdeckt; das Löschen der Cloudpit-Datenbank löscht diese Transkripte
nicht.

</details>

<details>
<summary>Wirken sich Änderungen in der UI auf mein Agent-Setup aus?</summary>

Ja. MCP-Server, Berechtigungen und Provider-Einstellungen, die du in der UI änderst, werden in
dieselbe Konfiguration geschrieben, die die Agents nativ lesen – und umgekehrt.

</details>

<details>
<summary>Wo melde ich einen Fehler?</summary>

Eröffne ein Issue unter [github.com/yaleh/cloudpit/issues](https://github.com/yaleh/cloudpit/issues).
Gib die Release-Version, den beteiligten Provider und die relevanten Zeilen aus dem Server-Protokoll
an.

</details>

## Verhältnis zu Upstream

Cloudpit ist ein Fork von [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui), auf
npm als [`@yalehwang/cloudpit`](https://www.npmjs.com/package/@yalehwang/cloudpit) veröffentlicht.
Der Fork hat sich bei `v1.37.3` von Upstream abgespalten und seitdem eigene Provider, eigene
Sitzungs-Runtime und eigene Arbeitsbereich-Oberflächen entwickelt. Upstream-Arbeit nach der
Abspaltung wird nicht automatisch zusammengeführt, und der npm-Scope `@cloudcli-ai` sowie die daraus
gebauten Docker-Images gehören Upstream, nicht diesem Repository. Forkspezifische Historie lebt in
[CHANGELOG.md](../CHANGELOG.md) und auf
[GitHub Releases](https://github.com/yaleh/cloudpit/releases).

---

GNU Affero General Public License v3.0 oder später (AGPL-3.0-or-later) — siehe [LICENSE](../LICENSE)
für den vollständigen Text einschließlich der zusätzlichen Bedingungen nach Abschnitt 7.

- [Shared Instance security model](./security/shared-instance.md) · [operations runbook](./operations/shared-instance.md)
