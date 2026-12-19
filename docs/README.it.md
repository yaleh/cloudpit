<!-- cloudpit-translation-banner -->
> **Sincronizzazione della traduzione** — Questa traduzione segue il [README in inglese](../README.md) (`source-commit: 9d70b0b48`, `source-date: 2026-12-16`). I comandi di installazione, la tabella degli agenti e i riferimenti alle schermate seguono la versione inglese.

<div align="center">
  <h1>Cloudpit</h1>
  <p><b>Un'interfaccia web self-hosted per sette agenti di programmazione IA.</b><br>
  Eseguila sulla macchina dove lavorano i tuoi agenti, poi usa progetti, sessioni e
  configurazione degli agenti da un browser desktop o da un telefono.</p>
  <p>
    <a href="https://github.com/yaleh/cloudpit/releases">Release</a> ·
    <a href="https://github.com/yaleh/cloudpit/issues">Problemi</a> ·
    <a href="./README.md">Documentazione</a> ·
    <a href="../CONTRIBUTING.md">Contribuire</a>
  </p>
  <p><sub><a href="../README.md">English</a> · <a href="./README.ru.md">Русский</a> · <a href="./README.de.md">Deutsch</a> · <a href="./README.ko.md">한국어</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./README.zh-TW.md">繁體中文</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.tr.md">Türkçe</a> · <a href="./README.es.md">Español</a> · <a href="./README.fr.md">Français</a> · <a href="./README.id.md">Bahasa Indonesia</a> · <b>Italiano</b></sub></p>
</div>

## Schermata principale

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./screenshots/chat-dark.png">
    <img src="./screenshots/chat-hero.png" alt="Una conversazione Cloudpit con righe di ragionamento, righe degli strumenti e il compositore" width="1200">
  </picture>
</p>

<p align="center">
  <img src="./screenshots/mobile-chat.png" alt="La stessa conversazione su un telefono" width="260">
</p>

Tutte le immagini di questa pagina e delle guide provengono da un'istanza demo isolata in esecuzione. Il set completo, con la rotta e il tema di ogni schermata, è nella [galleria delle schermate](./user/screenshots.md).

## Perché Cloudpit

Cloudpit mette una sola interfaccia web sopra agli agenti di programmazione che già usi. Scopre i progetti e le conversazioni già presenti sulla macchina, conserva impostazioni e credenziali proprie di ogni agente e aggiunge ciò che un terminale non offre:

- **Sette agenti, un solo spazio di lavoro.** Claude Code, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek e Antigravity condividono lo stesso elenco di sessioni, selettore di modelli e transcript.
- **Sessioni residenti.** Mantieni vivo un processo dell'agente tra un turno e l'altro invece di pagare l'avvio a ogni messaggio, con barra di stato, limite di inattività e input che raggiunge il processo.
- **Viste oltre la chat.** File e controllo versione, sessioni browser, bacheche delle attività, grafo dell'architettura e diagnostica sono schede della stessa sessione.
- **Usalo da qualsiasi luogo.** Il layout si adatta al telefono e il server può stare dietro il tuo reverse proxy con TLS.
- **Self-hosted per concezione.** File di progetto, credenziali degli agenti e transcript restano dove gli agenti li tengono già; Cloudpit li indicizza invece di possederli.

## Avvio rapido

Richiede **Node.js 22 o successivo**, più almeno una CLI di agente di programmazione installata e con accesso effettuato.

```bash
npx @yalehwang/cloudpit
```

Oppure installalo globalmente per tenerlo a disposizione:

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

Apri `http://localhost:3001`. Il primo avvio crea l'unico account, poi esegue una breve procedura guidata per la tua identità git e gli accessi opzionali agli agenti. Progetti e sessioni esistenti vengono scoperti automaticamente: non c'è nulla da importare.

Da questo repository partono due percorsi di pacchettizzazione opzionali: il runner sperimentale per sandbox Docker (`npx @yalehwang/cloudpit sandbox ~/my-project`, vedi [docker/](../docker/)) e l'app desktop per Windows con tray di sistema da [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

Per un'installazione persistente, segui [Deployment](./admin/deployment.md), [Configurazione](./reference/configuration.md) e [Dati e backup](./admin/data-and-backup.md).

## Agenti supportati

Cloudpit include sette runtime di provider. Una sessione appartiene all'agente che l'ha avviata e la CLI di ogni agente conserva credenziali, configurazione e directory dei transcript propri.

| Agente | Id del runtime | Ciclo di vita | Note |
| --- | --- | --- | --- |
| Claude | `claude` | per esecuzione o residente | CLI Claude Code; l'agente predefinito |
| Codex | `codex` | per esecuzione o residente | CLI OpenAI Codex |
| Cursor | `cursor` | solo per esecuzione | CLI Cursor |
| OpenCode | `opencode` | solo per esecuzione | CLI OpenCode |
| CodeBuddy | `codebuddy` | solo residente | superficie in sola lettura più un host ACP residente |
| DeepSeek | `dsh` | solo residente | un unico host DSH condiviso |
| Antigravity | `agy` | solo residente | catalogo della CLI Antigravity |

Livelli di ragionamento, modalità di autorizzazione, cataloghi di modelli e flusso di accesso variano da agente a agente; la [guida ai provider e ai modelli](./user/providers-and-models.md) contiene la matrice completa delle capacità e il [riferimento ai provider](./reference/providers.md) ne conserva la copia stabile.

## Panoramica delle funzionalità

| Area | Cosa ottieni | Guida |
| --- | --- | --- |
| Chat e compositore | Transcript in streaming con righe di ragionamento e degli strumenti, allegati, suggerimenti di risposta e un compositore consapevole dei permessi | [Chat e compositore](./user/chat-and-composer.md) |
| Sessioni residenti | Un processo dell'agente di lunga durata per sessione, con barra di stato e limite di inattività | [Sessioni residenti](./user/resident-sessions.md) |
| Voce | Dettatura tramite un riconoscitore configurabile, incluso il percorso di cattura in tempo reale | [Voce](./user/voice.md) |
| File e controllo versione | Albero del progetto, editor di codice, stato git, rami, cronologia e worktree | [Schede dello spazio di lavoro](./user/workspace-tabs.md) |
| Browser | Sessioni browser guidate dagli agenti, con vista dal vivo e controlli | [Schede dello spazio di lavoro](./user/workspace-tabs.md) |
| Attività | L'integrazione opzionale TaskMaster | [Schede dello spazio di lavoro](./user/workspace-tabs.md) |
| Plugin | Schede, servizi backend e integrazioni di terze parti | [Impostazioni e diagnostica](./user/settings-and-diagnostics.md) |
| Inferenza | Un endpoint condiviso e due profili fissi per le funzioni basate su LLM che non sono sessioni di programmazione | [Provider e modelli](./user/providers-and-models.md) |
| Cockpit | La vista di attenzione a livello di flotta per il lavoro in corso | [Cockpit](./user/cockpit.md) |
| Quay | La bacheca delle attività di un progetto e gli stati attraverso cui passa il lavoro | [Quay](./user/quay.md) |
| Architettura | Un grafo di file ed entità per la sessione | [Architettura](./user/architecture.md) |
| Diagnostica | Salute delle funzionalità, log e guasti recenti | [Impostazioni e diagnostica](./user/settings-and-diagnostics.md) |

## Superfici dell'area di lavoro

Dentro una sessione la barra delle schede mostra queste viste:

| Superficie | Cosa mostra | Compare quando |
| --- | --- | --- |
| Chat | La conversazione; sempre per prima | Sempre |
| Quay | La bacheca delle attività del progetto | Il progetto ha `.quay/config.yml` |
| Architettura | Il grafo di file ed entità | Il progetto ha un indice di analisi ArchGuard |
| File | L'albero del progetto e l'editor di codice | Sempre |
| Controllo versione | Stato git, rami, cronologia e worktree | Sempre |
| Browser | Sessioni browser aperte dagli agenti | Il browser è abilitato nelle impostazioni |
| Attività | Attività TaskMaster | TaskMaster è abilitato nelle impostazioni |
| Shell | Un terminale nella directory del progetto | Sempre; disabilitata per le sessioni residenti |
| Schede dei plugin | La vista propria di ogni plugin abilitato | Il plugin è installato e abilitato |

Le impostazioni hanno 14 sezioni: Agenti, Aspetto, Questo dispositivo, Git, API e token, Voce, Attività, Inferenza, Cockpit, Browser, Plugin, Notifiche, Informazioni e Diagnostica. [Impostazioni e diagnostica](./user/settings-and-diagnostics.md) le illustra tutte.

## Configurazione e dati

Il server legge `SERVER_PORT` (predefinito `3001`), `HOST` (predefinito `0.0.0.0`; usa `127.0.0.1` per restare in locale), `DATABASE_PATH`, `CLOUDPIT_HOME` e le directory home specifiche di ogni provider. Il [riferimento alla configurazione](./reference/configuration.md) elenca l'insieme completo, i valori predefiniti e le regole di precedenza.

Lo stato durevole vive sotto `~/.cloudpit`, oppure in `$CLOUDPIT_HOME` quando è impostato. `auth.db` contiene l'account, l'indice di progetti e sessioni, le impostazioni, i token OAuth e lo stato di osservazione, accanto ad allegati e dati vocali. La policy del server è un file separato in `~/.config/cloudpit/server.settings.json`.

I file di progetto e i transcript degli agenti **non** appartengono a Cloudpit: restano nelle directory proprie degli agenti e l'indice delle sessioni si limita a puntarvi. Vedi [Dati e backup](./admin/data-and-backup.md) per la struttura completa, cosa salvare e come funziona un ripristino.

## Sicurezza

Cloudpit è un'applicazione **monoutente e self-hosted**. La prima registrazione crea l'unico account; ogni richiesta successiva è limitata al token di quell'account.

- **Ascolta e autentica.** `HOST=0.0.0.0` è il valore predefinito perché un telefono sulla tua rete possa connettersi. Imposta `HOST=127.0.0.1` quando non ti serve e metti davanti un reverse proxy con TLS prima di esporre la porta. Vedi [Autenticazione e accesso](./admin/auth-and-access.md) e [Deployment](./admin/deployment.md).
- **Le credenziali degli agenti restano con gli agenti.** Gli accessi vengono scritti nell'archivio di credenziali proprio di ogni provider; Cloudpit non fa da proxy per l'account. Le chiavi API e i token di accesso personale di Cloudpit vivono in **Impostazioni → API e token**.
- **Le sessioni residenti condividono il confine di fiducia del server.** Un processo dell'agente residente gira con l'utente di sistema del server. Abilita la modalità residente solo per progetti e macchine di cui ti fidi.
- **Mantieni privata la radice dei dati.** `auth.db` contiene l'account, le chiavi API e i token OAuth; salvalo e proteggilo come qualsiasi altro archivio di credenziali.

Vedi [Dati e backup](./admin/data-and-backup.md) per la struttura dello stato e [Deployment](./admin/deployment.md) per un'installazione rafforzata.

## Sviluppo

```bash
npm install
npm run dev        # server su :3001 più il server di sviluppo Vite
npm run build      # bundle del client e build del server
npm test           # suite di test del server e degli script
npm run typecheck  # progetti TypeScript root, server e script
```

Il server e gli script sono in TypeScript (o JavaScript con controllo rigoroso sotto `scripts/`) con un client React/Vite. Il lavoro di sviluppo è tracciato come attività, obiettivi e decisioni in `tasks/`, `goals/` e `adr/`. Inizia da [CONTRIBUTING.md](../CONTRIBUTING.md), poi l'[indice della documentazione](./README.md) e l'[architettura del runtime della chat](./architecture/README.md).

I controlli della documentazione sono semplici script Node, ad esempio `node scripts/docs-check.mjs --scope readme` e `node scripts/docs-check.mjs --scope screenshots`.

## Rilascio delle versioni

Le release sono generate da `develop` da due workflow attivati manualmente in `.github/workflows/`:

1. **Release** — incrementa la versione con release-it, aggiorna [CHANGELOG.md](../CHANGELOG.md), crea il tag `vX.Y.Z`, crea la GitHub Release e pubblica `@yalehwang/cloudpit` su npm.
2. **Desktop Release** — compila l'app desktop per Windows con tray di sistema e il runtime del server locale per quel tag, e li allega alla release.

La cronologia delle release vive in [CHANGELOG.md](../CHANGELOG.md) e su [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

## Domande frequenti

<details>
<summary>Serve anche un abbonamento a un'IA?</summary>

Sì. Cloudpit è l'interfaccia, non il modello. Porti il tuo account agente o il tuo accesso API per Claude, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek o Antigravity.

</details>

<details>
<summary>Posso usarlo sul telefono?</summary>

Sì. Esegui il server sulla tua macchina e apri `http://<il-tuo-ip>:3001` dal telefono. Il layout passa a un'intestazione compatta, a un selettore di viste in basso e a un compositore delle dimensioni di un telefono.

</details>

<details>
<summary>Cloudpit conserva una propria copia delle mie conversazioni?</summary>

Conserva un indice, non un secondo transcript. Progetti e sessioni vengono scoperti dalle directory proprie degli agenti; eliminare il database di Cloudpit non elimina quei transcript.

</details>

<details>
<summary>Le modifiche fatte nell'interfaccia influenzano la configurazione dei miei agenti?</summary>

Sì. Server MCP, permessi e impostazioni dei provider che modifichi nell'interfaccia vengono scritti nella stessa configurazione che gli agenti leggono nativamente, e vale anche il contrario.

</details>

<details>
<summary>Dove segnalo un bug?</summary>

Apri una issue su [github.com/yaleh/cloudpit/issues](https://github.com/yaleh/cloudpit/issues). Includi la versione della release, il provider coinvolto e le righe pertinenti del log del server.

</details>

## Relazione con il progetto originale

Cloudpit è un fork di [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui), pubblicato su npm come [`@yalehwang/cloudpit`](https://www.npmjs.com/package/@yalehwang/cloudpit). Il fork si è separato dal progetto originale a `v1.37.3` e da allora ha sviluppato provider, runtime delle sessioni e superfici dell'area di lavoro propri. Il lavoro del progetto originale successivo alla separazione non viene unito automaticamente, e lo scope npm `@cloudcli-ai` e le immagini Docker costruite da esso appartengono al progetto originale, non a questo repository. La cronologia specifica del fork vive in [CHANGELOG.md](../CHANGELOG.md) e su [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

---

GNU Affero General Public License v3.0 o successiva (AGPL-3.0-or-later) — vedi [LICENSE](../LICENSE) per il testo completo, incluse le condizioni aggiuntive della Sezione 7.

- [Shared Instance security model](./security/shared-instance.md) · [operations runbook](./operations/shared-instance.md)
